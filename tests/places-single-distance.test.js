/**
 * One Places distance: the chart facts (`get_chart`, Ask AI, `.md` exports) and the shared
 * line helper (`check_places`, the map) must name the same distance for every line.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEnvelope, distanceToLineKm, nearestLinesForPlace, renderMarkdown, KM_PER_DEG } from '@natal/contract';

const NOW = '2026-12-21T12:00:00Z';
const BIRTHS = [
  // Near the equator, where rising and setting lines are steepest.
  { name: 'Q', date: '1996-03-24', time: { certainty: 'exact', time: '05:55' }, utcOffset: -5, lat: -0.18, lon: -78.47, place: 'Quito' },
  { name: 'D', date: '1991-05-18', time: { certainty: 'exact', time: '04:20' }, utcOffset: -6, lat: 39.7392, lon: -104.9903, place: 'Denver' },
  { name: 'A', date: '1975-11-02', time: { certainty: 'exact', time: '23:40' }, utcOffset: 13, lat: -36.85, lon: 174.76, place: 'Auckland' },
  { name: 'T', date: '1999-06-21', time: { certainty: 'approximate', window: { start: '03:00', end: '03:15' } }, utcOffset: 2, lat: 69.65, lon: 18.96, place: 'Tromso' }
];

for (const person of BIRTHS) {
  test(`every Places line has one distance (${person.place})`, () => {
    const env = buildEnvelope({ kind: 'chart', system: 'places', person, now: NOW, detail: 'full' });
    const facts = env.data.facts;
    const lines = env.data.geometry.lines;
    const byId = new Map(lines.map((l) => [l.id, l]));
    let checked = 0;
    for (const f of facts) {
      const km = distanceToLineKm(f, byId.get(f.id), person.lat, person.lon);
      if (!Number.isFinite(km)) { assert.equal(f.value.distanceDeg, undefined, f.id); continue; }
      checked++;
      // 0.005° is the rounding of a two-decimal degree.
      assert.ok(Math.abs(f.value.distanceDeg * KM_PER_DEG - km) <= 0.0051 * KM_PER_DEG,
        `${f.id}: fact ${f.value.distanceDeg}° vs line ${(km / KM_PER_DEG).toFixed(2)}°`);
    }
    assert.ok(checked >= 30, `checked ${checked} lines`);
    const { scored } = nearestLinesForPlace(person.lat, person.lon, lines, { facts, maxKm: Infinity });
    for (const s of scored) assert.equal(facts.find((f) => f.id === s.id).value.distanceDeg, s.distanceDeg, s.id);
  });
}

// natalengine 1.8.0 lost the curves that run almost along a meridian (Mars, Mercury and Saturn
// here) and reported only the Sun line near this birth place.
test('Santa Fe 1996: the map, the chart facts and the .md export all name the three rising lines overhead', () => {
  const person = { name: 'X', date: '1996-03-24', time: { certainty: 'exact', time: '05:55' }, utcOffset: -7, lat: 35.69, lon: -105.94, place: 'Santa Fe' };
  const env = buildEnvelope({ kind: 'chart', system: 'places', person, now: NOW, detail: 'full' });
  const { facts, geometry } = env.data;
  const curve = (s) => s.angle === 'asc' || s.angle === 'dsc';

  const near = nearestLinesForPlace(person.lat, person.lon, geometry.lines, { facts, maxKm: 200 }).within.filter(curve);
  assert.deepEqual(near.map((s) => `${s.planet}.${s.angle}`), ['mars.asc', 'mercury.asc', 'saturn.asc']);

  const md = renderMarkdown(env);
  [12, 15, 104].forEach((expected, i) => {
    const { id, distanceKm, lineLabel } = near[i];
    assert.ok(Math.abs(distanceKm - expected) <= 1, `${id}: map says ${distanceKm} km, expected about ${expected}`);
    const { distanceDeg } = facts.find((f) => f.id === id).value;
    assert.ok(Math.abs(distanceDeg * KM_PER_DEG - distanceKm) <= 0.005 * KM_PER_DEG + 0.5, `${id}: fact ${distanceDeg}° vs map ${distanceKm} km`);
    const row = md.split('\n').find((l) => l.includes(lineLabel));
    assert.ok(row?.includes(`${distanceDeg}°`), `${id}: export row ${row}`);
  });
});
