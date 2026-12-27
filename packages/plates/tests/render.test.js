// Every plate and the Chord render well-formed SVG for all ten fixture births, from a profile and
// from full charts, and every drawn element names the calc ids the Chord lights.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  renderAllPlates, renderBodygraphPlate, renderGeneKeysPlate, renderTropicalWheelPlate, renderVedicPlate,
  renderPlacesPlate, renderChordStripSVG, chordTargets, getHighlightedCalcIds, describeGaps, spreadAngles
} from '../index.js';
import { buildEnvelope } from '@natal/contract';
import { BIRTHS, SYSTEMS, AYANAMSA_IDS, envelopesFor, transitChapter } from './helpers/envelopes.js';
import { parseSvg, ALLOWED_ELEMENTS, CALC_ID, calcIds } from './helpers/svg.js';

const RENDER = { hd: renderBodygraphPlate, gk: renderGeneKeysPlate, tropical: renderTropicalWheelPlate, vedic: renderVedicPlate, places: renderPlacesPlate };

function checkSvg(svg, label) {
  let parsed;
  assert.doesNotThrow(() => { parsed = parseSvg(svg); }, `${label} is not well-formed`);
  const root = parsed.elements[0];
  assert.equal(root.attrs.xmlns, 'http://www.w3.org/2000/svg', `${label}: xmlns`);
  assert.match(root.attrs.viewBox, /^0 0 \d+(\.\d+)? \d+(\.\d+)?$/, `${label}: viewBox`);
  assert.equal(root.attrs.role, 'img');
  const ids = new Set();
  for (const el of parsed.elements) {
    assert.ok(ALLOWED_ELEMENTS.has(el.name), `${label}: unexpected <${el.name}>`);
    for (const a of Object.keys(el.attrs)) {
      assert.ok(!/^on/i.test(a) && a !== 'style' && !/href$/i.test(a), `${label}: attribute ${a} on <${el.name}>`);
    }
    if (el.attrs.id) { assert.ok(!ids.has(el.attrs.id), `${label}: duplicate id ${el.attrs.id}`); ids.add(el.attrs.id); }
    for (const t of (el.attrs['data-calc-id'] ?? '').split(' ').filter(Boolean)) assert.match(t, CALC_ID, `${label}: calc id ${t}`);
    if ('data-time-sensitive' in el.attrs) assert.equal(el.attrs['data-time-sensitive'], 'true');
  }
  return parsed;
}

test('all five plates and the Chord render well-formed SVG for the ten fixtures (profile and full charts)', () => {
  assert.equal(BIRTHS.length, 10);
  for (const b of BIRTHS) {
    const env = envelopesFor(b);
    const fromProfile = renderAllPlates(env.profile);
    const chapter = transitChapter(env.timing);
    const fromCharts = renderAllPlates({ ...env, profile: undefined, chord: undefined }, { activeChapter: chapter, vedic: { style: 'north' } });
    for (const s of [...SYSTEMS, 'chord']) {
      assert.equal(typeof fromProfile[s], 'string', `${b.id} ${s} from profile`);
      assert.equal(typeof fromCharts[s], 'string', `${b.id} ${s} from charts`);
      checkSvg(fromProfile[s], `${b.id}/${s}/profile`);
      checkSvg(fromCharts[s], `${b.id}/${s}/charts`);
    }
    // All six in one document: element ids never collide.
    const all = [...Object.values(fromProfile)].join('');
    const idList = [...all.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(new Set(idList).size, idList.length, `${b.id}: ids collide across plates`);
  }
});

test('every drawable fact is on its plate with its calc id', () => {
  const skip = new Set(['natal.hd.cross', 'natal.hd.variable', 'natal.hd.strategy']);
  for (const b of BIRTHS) {
    const env = envelopesFor(b);
    for (const s of SYSTEMS) {
      const facts = env[s].data.facts;
      const drawn = calcIds(parseSvg(RENDER[s](env[s], {})));
      for (const f of facts) {
        if (skip.has(f.id)) continue;
        if (f.id === 'natal.tropical.houses' && !f.value) continue;
        assert.ok(drawn.has(f.id), `${b.id}: ${f.id} is not drawn on the ${s} plate`);
      }
      // And nothing invented: every natal id drawn is a fact of this envelope.
      const known = new Set(facts.map((f) => f.id));
      for (const id of drawn) if (id.startsWith('natal.')) assert.ok(known.has(id), `${b.id}: ${s} plate draws ${id}, which is not in the envelope`);
    }
  }
});

test('the Chord: a planet lights its elements on every plate that has it, and the selectors match', () => {
  const b = BIRTHS.find((x) => x.id === 'exact-nyc');
  const env = envelopesFor(b);
  const plates = renderAllPlates(env.profile);
  const parsed = Object.fromEntries(SYSTEMS.map((s) => [s, parseSvg(plates[s])]));
  const matches = (s, selector) => {
    const id = /^\[data-calc-id~="([^"]+)"\]$/.exec(selector)[1];
    return parsed[s].elements.filter((el) => (el.attrs['data-calc-id'] ?? '').split(' ').includes(id)).length;
  };
  for (const body of ['sun', 'moon', 'saturn', 'northNode', 'jupiter', 'pluto']) {
    const targets = chordTargets(env.profile, body);
    for (const s of SYSTEMS) for (const sel of targets[s]) assert.ok(matches(s, sel) > 0, `${body}: ${sel} matches nothing on ${s}`);
    assert.ok(targets.tropical.length && targets.hd.length, `${body} lights tropical and hd`);
  }
  // The Sun reaches all five plates; Pluto has no Gene Keys position and no Vedic place, and says so.
  const sun = chordTargets(env.profile, 'sun');
  for (const s of SYSTEMS) assert.ok(sun[s].length > 0, `sun on ${s}`);
  assert.deepEqual(describeGaps(chordTargets(env.profile, 'pluto')), ['Gene Keys: nothing to light', 'Vedic square: nothing to light']);
  // An outer-planet transit marker (sky.neptune) never targets the Vedic square, which does not draw it,
  // so the gap is reported instead of a selector that silently matches nothing.
  const neptuneCh = { id: 'ch:transit.neptune.square.neptune@2026-03-04', kind: 'transit', cause: 'sky.neptune', editorialId: 'transit.neptune.square.neptune', lenses: [] };
  const nep = chordTargets(env.profile, neptuneCh);
  assert.deepEqual(nep.vedic, []);
  assert.ok(describeGaps(nep).includes('Vedic square: nothing to light'));
  const satCh = { ...neptuneCh, id: 'ch:transit.saturn.square.sun@2026-03-04', cause: 'sky.saturn' };
  assert.ok(chordTargets(env.profile, satCh).vedic.includes('[data-calc-id~="sky.saturn"]'));
  // A calc id from a Why sentence lights the same body everywhere; Rahu answers to the North Node.
  assert.ok(getHighlightedCalcIds(env.profile, 'natal.vedic.rahu').includes('natal.tropical.north-node'));
  assert.ok(getHighlightedCalcIds(env.profile, 'natal.gk.life-work').includes('natal.places.sun.mc'));
  // Unknown or hostile targets resolve to nothing.
  assert.deepEqual(getHighlightedCalcIds(env.profile, '"] , * {x'), []);
  assert.deepEqual(getHighlightedCalcIds(env.profile, 42), []);
});

test('the Chord follows a chapter: the transit marker, the natal point and its aspect line', () => {
  const b = BIRTHS.find((x) => x.id === 'exact-nyc');
  const env = envelopesFor(b);
  const ch = transitChapter(env.timing);
  assert.ok(ch, 'a transit chapter');
  const ids = getHighlightedCalcIds(env.timing, ch.id);
  assert.ok(ids.includes(ch.cause));
  const wheel = parseSvg(renderTropicalWheelPlate(env.tropical, { activeChapter: ch }));
  const marker = wheel.elements.filter((el) => el.attrs['data-transit'] === ch.cause.slice(4));
  assert.ok(marker.length >= 2, 'a transit marker on the wheel');
  assert.ok(wheel.elements.some((el) => el.attrs['data-aspect'] && (el.attrs['data-calc-id'] ?? '').includes(ch.id)), 'the aspect line carries the chapter id');
  assert.ok(marker.every((el) => (el.attrs.class ?? '').includes('is-lit')), 'the active chapter is lit');
  const hd = parseSvg(renderBodygraphPlate(env.hd, { activeChapter: ch }));
  assert.ok(hd.elements.some((el) => el.attrs['data-transit'] && el.attrs['stroke-dasharray']), 'a dashed transit gate on the bodygraph');
});

test('a transit lights the natal point it touches, not the moving body\'s birth position', () => {
  const env = envelopesFor(BIRTHS.find((x) => x.id === 'exact-nyc'));
  const ch = {
    id: 'ch:transit.saturn.trine.ascendant@2026-11-12', kind: 'transit', cause: 'sky.saturn', editorialId: 'transit.saturn.trine.ascendant',
    lenses: [{ system: 'tropical', factId: 'natal.tropical.ascendant' }, { system: 'vedic', factId: 'sky.saturn' }, { system: 'hd', factId: 'sky.saturn' }]
  };
  const ids = getHighlightedCalcIds(env.timing, ch);
  assert.ok(ids.includes('natal.tropical.ascendant') && ids.includes('sky.saturn'));
  assert.deepEqual(ids.filter((id) => id.startsWith('natal.') && id.includes('saturn')), [], 'the birth Saturn is not lit');
  // A natal lens still lights that body everywhere.
  const opp = { ...ch, editorialId: 'transit.jupiter.opposition.saturn', cause: 'sky.jupiter', lenses: [{ system: 'hd', factId: 'natal.hd.personality.saturn' }] };
  assert.ok(getHighlightedCalcIds(env.timing, opp).includes('natal.vedic.saturn'));
});

test('highlight bakes is-lit onto exactly the matching elements', () => {
  const env = envelopesFor(BIRTHS[0]);
  const svg = renderTropicalWheelPlate(env.tropical, { highlight: 'venus' });
  const parsed = parseSvg(svg);
  const lit = parsed.elements.filter((el) => (el.attrs.class ?? '').split(' ').includes('is-lit'));
  assert.ok(lit.length >= 2);
  for (const el of lit) assert.ok((el.attrs['data-calc-id'] ?? '').split(' ').includes('natal.tropical.venus'), `lit element without venus: ${JSON.stringify(el.attrs)}`);
  const plain = parseSvg(renderTropicalWheelPlate(env.tropical, {}));
  assert.equal(plain.elements.filter((el) => (el.attrs.class ?? '').includes('is-lit')).length, 0);
});

test('a sidereal comparison is always labelled, never a silent switch', () => {
  const b = BIRTHS.find((x) => x.id === 'exact-sydney');
  for (const ay of AYANAMSA_IDS) {
    const env = envelopesFor(b, { compare: ay });
    for (const [s, render] of [['hd', renderBodygraphPlate], ['gk', renderGeneKeysPlate]]) {
      const frame = env[s].data.compare.frame;
      const cmp = parseSvg(render(env[s], { frame: 'compare' }));
      const badge = cmp.elements.find((el) => el.attrs['data-frame']);
      assert.equal(badge.attrs['data-frame'], 'sidereal', `${s} ${ay}`);
      assert.equal(badge.attrs['data-ayanamsa'], ay);
      assert.ok(cmp.texts.some((t) => t.text === `Sidereal · ${frame.label}`), `${s} ${ay}: badge text`);
      const std = parseSvg(render(env[s], {}));
      assert.equal(std.elements.find((el) => el.attrs['data-frame']).attrs['data-frame'], 'tropical', `${s} ${ay}: the default stays tropical`);
      // The comparison draws the sidereal gates, which differ from the tropical ones.
      assert.notEqual(render(env[s], { frame: 'compare', idPrefix: 'x' }), render(env[s], { idPrefix: 'x' }));
    }
  }
  const vedic = parseSvg(renderVedicPlate(envelopesFor(b).vedic));
  assert.equal(vedic.elements.find((el) => el.attrs['data-frame']).attrs['data-ayanamsa'], 'lahiri');
});

test('the same envelope renders the same bytes', () => {
  const env = envelopesFor(BIRTHS[3]);
  assert.equal(JSON.stringify(renderAllPlates(env.profile)), JSON.stringify(renderAllPlates(env.profile)));
});

test('private mode and neutral names: no birth place pin, no name', () => {
  const b = BIRTHS[0];
  const env = envelopesFor(b, { includeBirth: false, neutralNames: true });
  const plates = renderAllPlates({ ...env, profile: undefined });
  const all = Object.values(plates).join('');
  assert.ok(!all.includes(b.person.name), 'name leaked');
  assert.ok(!all.includes('New York'), 'place leaked');
  assert.ok(!all.includes('data-pin="birth"'));
  assert.ok(!all.includes('away</text>'), 'distances leaked');
  checkSvg(plates.places, 'private places');
});

test('chord envelopes draw the five notations', () => {
  const b = BIRTHS[0];
  const ch = buildEnvelope({ kind: 'chord', body: 'saturn', person: b.person, now: b.now, detail: 'standard' });
  const parsed = checkSvg(renderChordStripSVG(ch), 'chord');
  assert.ok(parsed.elements.some((el) => el.attrs['data-chord-body'] === 'saturn' && el.attrs['data-selected'] === 'true'));
  for (const id of ['natal.tropical.saturn', 'natal.vedic.saturn', 'natal.hd.personality.saturn']) assert.ok(calcIds(parsed).has(id), id);
  assert.ok(!renderChordStripSVG(ch, { selected: 'nonsense' }).includes('data-selected'));
});

test('spreadAngles keeps neighbours apart and close to their true angles', () => {
  const input = [10, 11, 12, 13, 200, 358, 359];
  const out = spreadAngles(input, 8);
  const sorted = out.map((a, i) => [a, i]).sort((p, q) => p[0] - q[0]);
  for (let k = 0; k < sorted.length; k++) {
    const gap = ((sorted[(k + 1) % sorted.length][0] - sorted[k][0]) + 360) % 360;
    assert.ok(gap >= 8 - 1e-6, `gap ${gap}`);
  }
  assert.equal(out[4], 200);
  for (let i = 0; i < input.length; i++) assert.ok(Math.min(Math.abs(out[i] - input[i]), 360 - Math.abs(out[i] - input[i])) < 30);
});

test('a plate refuses an envelope that does not carry its system', () => {
  const env = envelopesFor(BIRTHS[0]);
  assert.throws(() => renderBodygraphPlate(env.tropical), /no Human Design facts/);
  assert.throws(() => renderPlacesPlate({ contract: 'other' }), /natal\.calc\/1/);
});
