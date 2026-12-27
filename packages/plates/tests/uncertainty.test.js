// Birth-time uncertainty on the plates: unknown times draw no Ascendant, no
// houses, no Lagna and no Places line; every time-sensitive fact is drawn dashed and carries
// data-time-sensitive="true"; omitted slots say "needs birth time".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderAllPlates, renderTropicalWheelPlate, renderPlacesPlate, renderVedicPlate } from '../index.js';
import { BIRTHS, SYSTEMS, envelopesFor } from './helpers/envelopes.js';
import { parseSvg, calcIds } from './helpers/svg.js';

const unknown = BIRTHS.filter((b) => b.person.time.certainty === 'unknown');
const approxWide = BIRTHS.find((b) => b.id === 'approx-denver-3h');

test('the fixtures include unknown, approximate and exact times', () => {
  assert.equal(unknown.length, 2);
  assert.ok(BIRTHS.some((b) => b.person.time.certainty === 'approximate'));
});

test('unknown time: no Ascendant, Midheaven, houses, Lagna or Places lines on any plate', () => {
  for (const b of unknown) {
    const env = envelopesFor(b);
    for (const source of [env.profile, { ...env, profile: undefined }]) {
      const plates = renderAllPlates(source);
      const wheel = parseSvg(plates.tropical);
      const ids = calcIds(wheel);
      for (const id of ['natal.tropical.ascendant', 'natal.tropical.midheaven', 'natal.tropical.houses']) assert.ok(!ids.has(id), `${b.id}: ${id} drawn`);
      assert.ok(!wheel.elements.some((el) => 'data-house' in el.attrs), `${b.id}: house cusps drawn`);
      assert.ok(wheel.elements.some((el) => el.attrs['data-role'] === 'omitted-note'), `${b.id}: the wheel does not say why`);
      assert.ok(!wheel.elements.some((el) => el.attrs['data-aspect']), `${b.id}: aspects without degrees`);

      const places = parseSvg(plates.places);
      assert.equal(places.elements.filter((el) => el.attrs['data-angle']).length, 0, `${b.id}: Places lines drawn`);
      assert.equal(places.elements.filter((el) => el.attrs['data-crossing']).length, 0);
      assert.ok(places.elements.some((el) => el.attrs['data-role'] === 'empty-state'), `${b.id}: no empty state`);
      assert.ok(places.texts.some((t) => t.text === 'needs birth time'));

      const vedic = parseSvg(plates.vedic);
      assert.ok(!calcIds(vedic).has('natal.vedic.ascendant'), `${b.id}: Lagna drawn`);
      assert.ok(!vedic.elements.some((el) => 'data-house' in el.attrs && el.attrs['data-house']), `${b.id}: house numbers without a Lagna`);
      assert.ok(vedic.texts.some((t) => /needs birth time|no birth place/.test(t.text)), `${b.id}: the Vedic plate does not say why the Lagna is missing`);
    }
  }
});

test('unknown time: the North Indian request falls back to the South Indian square, and says so', () => {
  const env = envelopesFor(unknown[0]);
  const svg = renderVedicPlate(env.vedic, { style: 'north', timing: env.timing });
  const parsed = parseSvg(svg);
  assert.equal(parsed.elements.find((el) => el.attrs['data-role'] === 'chart').attrs['data-style'], 'south');
  assert.ok(parsed.texts.some((t) => /North Indian chart is built on the Lagna/.test(t.text)));
});

test('wide approximate window: houses and Places omitted, the angles drawn dashed', () => {
  const env = envelopesFor(approxWide);
  const wheel = parseSvg(renderTropicalWheelPlate(env.tropical));
  assert.ok(!wheel.elements.some((el) => 'data-house' in el.attrs));
  const asc = wheel.elements.filter((el) => (el.attrs['data-calc-id'] ?? '').split(' ').includes('natal.tropical.ascendant'));
  assert.ok(asc.length > 0 && asc.every((el) => el.attrs['data-time-sensitive'] === 'true'));
  assert.ok(asc.some((el) => el.attrs['stroke-dasharray']), 'the Ascendant axis is dashed');
  const places = parseSvg(renderPlacesPlate(env.places));
  assert.equal(places.elements.filter((el) => el.attrs['data-angle']).length, 0);
  assert.ok(places.texts.some((t) => /within 20 minutes/.test(t.text)));
});

test('every time-sensitive fact is marked data-time-sensitive on its plate, and no invariant fact is', () => {
  let checked = 0;
  for (const b of BIRTHS) {
    const env = envelopesFor(b);
    const plates = renderAllPlates({ ...env, profile: undefined });
    for (const s of SYSTEMS) {
      const parsed = parseSvg(plates[s]);
      const facts = env[s].data.facts;
      for (const f of facts) {
        const els = parsed.elements.filter((el) => (el.attrs['data-calc-id'] ?? '').split(' ')[0] === f.id && (el.attrs['data-calc-id'] ?? '').split(' ').length === 1);
        if (!els.length) continue;
        if (f.sensitivity === 'timeSensitive') {
          assert.ok(els.some((el) => el.attrs['data-time-sensitive'] === 'true'), `${b.id}: ${f.id} is time-sensitive but not marked`);
          checked++;
        } else {
          assert.ok(els.every((el) => el.attrs['data-time-sensitive'] !== 'true'), `${b.id}: ${f.id} is invariant but marked time-sensitive`);
        }
      }
    }
  }
  assert.ok(checked > 50, `checked ${checked} time-sensitive facts`);
});

test('narrow window: Places draws a band, not a single line', () => {
  const env = envelopesFor(BIRTHS.find((b) => b.id === 'approx-london-20m'));
  const parsed = parseSvg(renderPlacesPlate(env.places));
  assert.ok(parsed.elements.filter((el) => el.attrs['data-band']).length >= 10);
  assert.ok(parsed.elements.filter((el) => el.attrs['data-angle']).every((el) => el.attrs['data-time-sensitive'] === 'true'));
});
