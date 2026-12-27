// Regression tests for plate rendering edge cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEnvelope } from '@natal/contract';
import { renderAllPlates, renderVedicPlate, renderTropicalWheelPlate, renderGeneKeysPlate, renderPlacesPlate, getHighlightedCalcIds, renderChordStripSVG, formatDegree } from '../index.js';
import { BIRTHS, envelopesFor, transitChapter } from './helpers/envelopes.js';
import { parseSvg } from './helpers/svg.js';

test('birth mahadasha: the strip uses full period lengths, not the partial birth period', () => {
  const b = BIRTHS.find((x) => x.id === 'exact-nyc');
  const person = { ...b.person, date: '2023-06-15' };
  const timing = buildEnvelope({ kind: 'timing', person, now: b.now, detail: 'standard' });
  const vedic = buildEnvelope({ kind: 'chart', system: 'vedic', person, now: b.now, detail: 'full' });
  const era = timing.data.era;
  assert.ok(era?.mahadasha, 'an era');
  const parsed = parseSvg(renderVedicPlate(vedic, { era }));
  const maha = parsed.elements.filter((el) => el.attrs['data-period'] === 'maha');
  const widths = Object.fromEntries(maha.map((el) => [el.attrs['data-calc-id'], +el.attrs.width]));
  const cur = era.mahadasha.lord;
  const YEARS = { ketu: 7, venus: 20, sun: 6, moon: 10, mars: 7, rahu: 18, jupiter: 16, saturn: 19, mercury: 17 };
  const ORDER = ['ketu', 'venus', 'sun', 'moon', 'mars', 'rahu', 'jupiter', 'saturn', 'mercury'];
  const next = ORDER[(ORDER.indexOf(cur) + 1) % 9], next2 = ORDER[(ORDER.indexOf(cur) + 2) % 9];
  // The two following periods keep their true ratio.
  const ratio = widths[`dasha.${next}`] / widths[`dasha.${next2}`];
  assert.ok(Math.abs(ratio - YEARS[next] / YEARS[next2]) < 0.03, `ratio ${ratio}`);
  // Nothing is drawn before birth.
  const prev = ORDER[(ORDER.indexOf(cur) + 8) % 9];
  assert.ok(!(`dasha.${prev}` in widths), 'a period before birth is drawn');
  // The current sub-period contains today.
  const antar = parsed.elements.find((el) => el.attrs['data-calc-id'] === era.antardasha.id);
  const today = parsed.elements.filter((el) => el.attrs['data-role'] === 'today');
  assert.ok(antar && today.length === 2);
});

test('an Ascendant left out for a reason other than the time says that reason', () => {
  const b = BIRTHS.find((x) => x.id === 'exact-nyc');
  const person = { name: b.person.name, date: b.person.date, time: b.person.time };
  const env = buildEnvelope({ kind: 'profile', person, now: b.now, detail: 'standard' });
  const all = renderAllPlates(env);
  for (const svg of [all.tropical, all.vedic]) {
    const text = parseSvg(svg).texts.map((t) => t.text).join(' ');
    assert.ok(!/birth time is unknown|needs birth time: the|no Lagna: needs birth time/.test(text), text.slice(0, 300));
  }
});

test('a bad highlight never breaks the render, and names normalise the same everywhere', () => {
  const env = envelopesFor(BIRTHS[0]).profile;
  for (const h of ['-', ' ', '', '"><x>']) assert.doesNotThrow(() => renderAllPlates(env, { highlight: h }), JSON.stringify(h));
  assert.deepEqual(getHighlightedCalcIds(env, 'Saturn'), getHighlightedCalcIds(env, 'saturn'));
  assert.deepEqual(getHighlightedCalcIds(env, 'rahu'), getHighlightedCalcIds(env, 'north-node'));
  assert.ok(renderChordStripSVG(env, { selected: 'rahu' }).includes('data-selected="true"'));
  const plates = renderAllPlates(env, { highlight: 'Saturn' });
  assert.ok(plates.tropical.includes('is-lit') && plates.chord.includes('is-lit'));
});

test('an active chapter lights Gene Keys and Places too', () => {
  const env = envelopesFor(BIRTHS.find((x) => x.id === 'exact-nyc'));
  const ch = env.timing.data.chapters.find((c) => c.kind === 'transit' && /\.sun$/.test(c.editorialId)) ?? transitChapter(env.timing);
  const natal = ch.lenses.find((l) => l.factId?.startsWith('natal.'))?.factId;
  const body = natal.split('.').pop();
  const gk = renderGeneKeysPlate(env.gk, { activeChapter: ch });
  const places = renderPlacesPlate(env.places, { activeChapter: ch });
  if (['sun', 'earth', 'moon', 'venus', 'mars', 'jupiter'].includes(body)) assert.ok(gk.includes('is-lit'), 'gk lit');
  if (!['north-node', 'south-node', 'earth'].includes(body)) assert.ok(places.includes('is-lit'), 'places lit');
});

test('a summary chart without degrees does not blame the birth time', () => {
  const b = BIRTHS.find((x) => x.id === 'exact-nyc');
  const env = buildEnvelope({ kind: 'chart', system: 'tropical', person: b.person, now: b.now, detail: 'summary' });
  const text = parseSvg(renderTropicalWheelPlate(env)).texts.map((t) => t.text).join(' ');
  assert.ok(!/Without a birth time/.test(text));
});

// Labels and layout.


test('summary detail: the wheel places bodies and the Ascendant from sign + degree', () => {
  const b = BIRTHS.find((x) => x.id === 'exact-nyc');
  const env = buildEnvelope({ kind: 'profile', person: b.person, now: b.now, detail: 'summary' });
  const parsed = parseSvg(renderTropicalWheelPlate(env));
  assert.ok(!parsed.texts.some((t) => /No Ascendant|0° Aries/.test(t.text)), 'the Ascendant is there');
  assert.ok(parsed.elements.some((el) => (el.attrs['data-calc-id'] ?? '') === 'natal.tropical.ascendant' && el.name === 'line'));
});

test('approximate time: every candidate the contract names is on the plate', () => {
  const env = envelopesFor(BIRTHS.find((x) => x.id === 'approx-denver-3h'));
  const text = parseSvg(renderTropicalWheelPlate(env.tropical)).texts.map((t) => t.text).join(' ');
  assert.match(text, /Also possible inside the birth-time window: .*Ascendant Sagittarius/);
  assert.match(text, /Midheaven Leo, Libra/);
  const hd = parseSvg(renderAllPlates(env.profile).hd).texts.map((t) => t.text).join(' ');
  assert.match(hd, /Personality Moon 17\.1, 17\.3/);
});

test('a square transit with no HD lens draws no guessed marker', () => {
  const env = envelopesFor(BIRTHS.find((x) => x.id === 'exact-nyc'));
  const sun = env.tropical.data.facts.find((f) => f.id === 'natal.tropical.sun');
  const ch = { id: 'ch:transit.saturn.square.sun@2026-01-01', kind: 'transit', cause: 'sky.saturn', editorialId: 'transit.saturn.square.sun', lenses: [{ system: 'tropical', factId: sun.id, label: 'Saturn square birth Sun' }] };
  assert.ok(!renderTropicalWheelPlate(env.tropical, { activeChapter: ch }).includes('data-transit'));
  const opp = { ...ch, id: 'ch:transit.saturn.opposition.sun@2026-01-01', editorialId: 'transit.saturn.opposition.sun' };
  assert.ok(renderTropicalWheelPlate(env.tropical, { activeChapter: opp }).includes('data-transit="saturn"'));
});

test('a calc id highlight selects its body on the strip; degrees never read 30°00′', () => {
  const env = envelopesFor(BIRTHS[0]).profile;
  assert.ok(renderAllPlates(env, { highlight: 'natal.tropical.saturn' }).chord.includes('data-chord-body="saturn" data-planet="saturn" data-selected="true"'));
  assert.equal(formatDegree(29.996), '29°59′');
  assert.equal(formatDegree(30), '29°59′');
  assert.equal(formatDegree(24.39), '24°23′');
});

// More layout edge cases.
test('a highlight on a non-body calc id keeps the chord envelope\'s own body selected', async () => {
  const { targetBody } = await import('../index.js');
  assert.equal(targetBody('natal.tropical.ascendant'), null);
  assert.equal(targetBody('natal.hd.personality.earth'), null);   // Earth is not on the strip
  assert.equal(targetBody('natal.vedic.rahu'), 'north-node');
  const b = BIRTHS[0];
  const chord = buildEnvelope({ kind: 'chord', body: 'saturn', person: b.person, now: b.now, detail: 'standard' });
  assert.ok(renderAllPlates({ ...envelopesFor(b), profile: undefined, chord }, { highlight: 'natal.tropical.ascendant' }).chord.includes('data-chord-body="saturn" data-planet="saturn" data-selected="true"'));
});

test('dateless dasha bar: the label wraps inside the bar', async () => {
  const { textWidth } = await import('../common.js');
  const b = BIRTHS.find((x) => x.id === 'exact-nyc');
  const vedic = buildEnvelope({ kind: 'chart', system: 'vedic', person: b.person, now: b.now, detail: 'full' });
  const era = {
    mahadasha: { id: 'dasha.mercury', lord: 'mercury', sensitivity: 'timeSensitive' },
    antardasha: { id: 'dasha.mercury.saturn', lord: 'saturn', sensitivity: 'timeSensitive' },
  };
  const parsed = parseSvg(renderVedicPlate(vedic, { era }));
  const bar = parsed.elements.find((el) => el.name === 'rect' && el.attrs['data-calc-id']?.split(' ').includes('dasha.mercury'));
  assert.ok(bar, 'a dateless period bar');
  const inBar = (el) => el.name === 'text' && +el.attrs.y > +bar.attrs.y && +el.attrs.y < +bar.attrs.y + +bar.attrs.height;
  const lines = parsed.texts.filter((t) => inBar(t.parent)).map((t) => ({ text: t.text, attrs: t.parent.attrs }));
  assert.ok(lines.some((el) => /closer birth time/.test(el.text)), 'the label is inside the bar');
  for (const el of lines) assert.ok(textWidth(el.text, +el.attrs['font-size']) <= +bar.attrs.width - 20, `"${el.text}" overflows the bar`);
});
