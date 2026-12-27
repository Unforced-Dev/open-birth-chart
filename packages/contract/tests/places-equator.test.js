// Near the equator a rising or setting line climbs steeply (a low-declination planet's
// line gains up to ~60° of latitude per degree of longitude), so in natalengine 1.8.1 one 2° step
// of the curve could span more than 45° of latitude. Those steps are real line; the distance helper
// used to skip them, and a birth place beside one measured only to the far-off sample points,
// so the nearest line was missed or misnamed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEnvelope, minDistanceToCurveKm, nearestLinesForPlace, haversineKm } from '@natal/contract';

const NOW = '2026-12-21T12:00:00Z';
const D = Math.PI / 180;
const unit = (lat, lon) => [Math.cos(lat * D) * Math.cos(lon * D), Math.cos(lat * D) * Math.sin(lon * D), Math.sin(lat * D)];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
const wrap180 = (d) => ((((d + 180) % 360) + 360) % 360) - 180;

/**
 * A rising (asc) or setting (dsc) line traced independently of the helper under test.
 * The line is half of the planet's horizon great circle: the half whose hour angle
 * (longitude − MC longitude) is in [-180°, 0°] for asc and [0°, 180°] for dsc, kept within
 * ±80° latitude as the engine draws it. Sampled every 0.02° along the circle (2.2 km apart, so a sample lies within 1.1 km of any point on the line).
 */
function exactLine(points, mcLon, angle) {
  let pole = null, best = 0;
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const c = cross(unit(...points[i]), unit(...points[j]));
      const n = Math.hypot(...c);
      if (n > best) { best = n; pole = c; }
    }
  }
  pole = norm(pole);
  if (Math.abs(wrap180(Math.atan2(pole[1], pole[0]) / D - mcLon)) > 90) pole = pole.map((x) => -x);
  const e1 = norm(cross(pole, [0, 0, 1])), e2 = cross(pole, e1);
  const out = [];
  for (let t = 0; t < 360; t += 0.02) {
    const c = Math.cos(t * D), s = Math.sin(t * D);
    const v = [0, 1, 2].map((k) => e1[k] * c + e2[k] * s);
    const la = Math.asin(v[2]) / D, lo = Math.atan2(v[1], v[0]) / D;
    if (Math.abs(la) > 80) continue;
    const h = wrap180(lo - mcLon);
    if (angle === 'asc' ? h > 0 : h < 0) continue;
    out.push([la, lo]);
  }
  return out;
}

function exactKm(lat, lon, trace) {
  let min = Infinity;
  for (const [la, lo] of trace) min = Math.min(min, haversineKm(lat, lon, la, lo));
  return min;
}

/** Widest great-circle step (degrees) between neighbouring points, the ±180° seam excepted. */
const widestStepDeg = (pts) => Math.max(...pts.slice(1).map((p, i) => (Math.abs(p[1] - pts[i][1]) > 180 ? 0 : haversineKm(...pts[i], ...p) / 111.195)));

// On natalengine 1.8.1 each birth's nearest line ran through a >45° step beside the birth place.
// Before the contract fix the helper measured it from the step's ends (`oldKm`) and named another
// line nearest (`oldNearest`). 1.8.2 fills steep curves by latitude, so those steps are gone (the
// synthetic steep-step test below still guards the helper); the distances stay the same.
const BIRTHS = [
  { place: 'Singapore', lat: 1.35, lon: 103.82, utcOffset: 8, date: '1978-01-01', time: '12:12', nearest: 'natal.places.moon.dsc', km: 255, oldKm: 1369, oldNearest: 'natal.places.jupiter.ic' },
  { place: 'Nairobi', lat: -1.29, lon: 36.82, utcOffset: 3, date: '2013-12-18', time: '01:07', nearest: 'natal.places.mars.asc', km: 74, oldKm: 485, oldNearest: 'natal.places.uranus.dsc' },
  // Worst-case equator test: a birth on Venus ASC's own equator crossing.
  { place: 'Equator 167°E', lat: 0, lon: 167, utcOffset: -7, date: '1931-09-23', time: '12:00', nearest: 'natal.places.venus.asc', km: 1, oldKm: 3574, oldNearest: null },
  { place: 'Quito', lat: -0.18, lon: -78.47, utcOffset: -5, date: '1985-10-20', time: '03:45', nearest: 'natal.places.mars.asc', km: 476, oldKm: 828, oldNearest: 'natal.places.uranus.ic' }
];

for (const b of BIRTHS) {
  test(`${b.place} ${b.date}: the nearest line beside an equator crossing is found and named (1.8.1's steep step)`, () => {
    const person = { name: 'X', date: b.date, time: { certainty: 'exact', time: b.time }, utcOffset: b.utcOffset, lat: b.lat, lon: b.lon, place: b.place };
    const env = buildEnvelope({ kind: 'chart', system: 'places', person, now: NOW, detail: 'full' });
    const { facts, geometry } = env.data;
    const line = geometry.lines.find((l) => l.id === b.nearest);
    assert.ok(widestStepDeg(line.points) <= 2.83, `${b.nearest}: natalengine 1.8.2 keeps neighbouring points within 2° of latitude and of longitude (2.83° on a diagonal), widest ${widestStepDeg(line.points).toFixed(2)}°`);

    const { nearest, within } = nearestLinesForPlace(b.lat, b.lon, geometry.lines, { facts, maxKm: 300, limit: 1 });
    assert.equal(nearest[0].id, b.nearest, `nearest line (before the fix: ${b.oldNearest})`);
    assert.ok(Math.abs(nearest[0].distanceKm - b.km) <= 1, `${b.nearest}: ${nearest[0].distanceKm} km, expected ${b.km} (before the fix: ${b.oldKm})`);
    assert.equal(within.some((s) => s.id === b.nearest), b.km <= 300);

    // Every rising and setting line within 1500 km of the birth place, or of any point every 5°
    // along the equator, measures within 1.5 km of the exact great circle. (Farther off, the nearest
    // point can be a polar end, where the engine's ±80° cut lands between samples.)
    const mc = new Map(facts.filter((f) => f.id.endsWith('.mc')).map((f) => [f.id.split('.')[2], f.value.longitude]));
    const spots = [[b.lat, b.lon], ...Array.from({ length: 72 }, (_, i) => [0, -180 + i * 5])];
    let checked = 0;
    for (const l of geometry.lines.filter((x) => x.type === 'curve')) {
      const [, , planet, angle] = l.id.split('.');
      const trace = exactLine(l.points, mc.get(planet), angle);
      for (const [la, lo] of spots) {
        const exact = exactKm(la, lo, trace);
        if (exact > 1500) continue;
        checked++;
        const got = minDistanceToCurveKm(la, lo, l.points);
        assert.ok(Math.abs(got - exact) <= 1.5, `${l.id} at ${la}, ${lo}: helper ${got.toFixed(1)} km, exact ${exact.toFixed(1)} km`);
      }
    }
    assert.ok(checked >= 100, `checked ${checked} lines`);
  });
}

test('a steep step is measured along its arc, also across the date line', () => {
  // One 2° step of a near-equinox line, from 60°S to 60°N: the equator crossing sits mid-step.
  assert.ok(minDistanceToCurveKm(0, 11, [[-60, 10], [60, 12]]) < 1);
  // The same step straddling the date line, as consecutive points or split at ±180° with the
  // crossing point repeated on both edges (how a curve ordered along its path may arrive).
  assert.ok(minDistanceToCurveKm(0, 180, [[-60, 179], [60, -179]]) < 1);
  assert.ok(minDistanceToCurveKm(0, -180, [[-60, 179], [0, 180], [0, -180], [60, -179]]) < 1);
  assert.ok(minDistanceToCurveKm(30, -179.5, [[-60, 179], [0, 180], [0, -180], [60, -179]]) < 60);
  // A wide jump in longitude is where the curve restarts after a gap: measured to its ends only.
  const far = minDistanceToCurveKm(0, 60, [[-60, 10], [60, 110]]);
  assert.equal(far, Math.min(haversineKm(0, 60, -60, 10), haversineKm(0, 60, 60, 110)));
});
