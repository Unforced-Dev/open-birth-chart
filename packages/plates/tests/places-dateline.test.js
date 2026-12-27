// A rising or setting line that crosses the date line (points ordered along the curve,
// 179° then -179°, as natalengine 1.8.2 sends them) runs off one map edge and back in at the other,
// with no stroke across the map; its birth-time band does the same; and the plate, the region names
// and the distance helper share one rule for what is line (any step up to 10° of longitude,
// however steep) and what is a gap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderPlacesPlate } from '../index.js';
import { summarizeHorizonRegions } from '../places.js';
import { parseSvg } from './helpers/svg.js';
import { buildEnvelope, minDistanceToCurveKm } from '@natal/contract';
import { BIRTHS, envelopesFor } from './helpers/envelopes.js';

const exact = BIRTHS.find((b) => b.person.time?.certainty === 'exact');

/** The `[x, y]` vertices of each subpath of an `M…L…(Z)` path. */
function subpaths(d) {
  return d.replaceAll('Z', '').split('M').filter(Boolean).map((s) => s.split('L').map((p) => p.trim().split(/\s+/).map(Number)));
}

/** Render the plate with one line's points (and optionally its band) replaced. */
function renderWith(points, { band = null, kind = 'curve' } = {}) {
  const env = structuredClone(envelopesFor(exact).places);
  const line = env.data.geometry.lines.find((l) => l.type === kind);
  line.points = points;
  if (band) env.data.facts.find((f) => f.id === line.id).value.bandDeg = band;
  const parsed = parseSvg(renderPlacesPlate(env));
  const map = parsed.elements.find((el) => el.attrs['data-role'] === 'map');
  const mx = +map.attrs['data-map-x'], my = +map.attrs['data-map-y'], mapW = +map.attrs['data-map-w'];
  const k = mapW / 360, top = +map.attrs['data-lat-top'];
  const inGroup = (el) => el.name === 'path' && el.parent?.attrs['data-line-id'] === line.id;
  return {
    mx, mapW,
    X: (lon) => mx + (lon + 180) * k,
    Y: (lat) => my + (top - lat) * k,
    stroke: parsed.elements.find((el) => inGroup(el) && el.attrs.class === 'places-line-stroke'),
    bands: parsed.elements.filter((el) => inGroup(el) && el.attrs['data-band'])
  };
}

/** y where the polyline crosses the vertical x, or null. */
function yAt(part, x) {
  for (let i = 1; i < part.length; i++) {
    const [x0, y0] = part[i - 1], [x1, y1] = part[i];
    if ((x0 - x) * (x1 - x) <= 0 && x0 !== x1) return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
  }
  return null;
}

// East to 179°, over the date line to -179°, on westward.
const CROSSING = [];
for (let lon = 151; lon <= 179; lon += 2) CROSSING.push([-40 + (lon - 151), lon]);
for (let lon = -179; lon <= -151; lon += 2) CROSSING.push([-10 + (lon + 179), lon]);

test('a line crossing ±180° runs off one edge and back in at the other, never across the map', () => {
  const { stroke, mx, mapW } = renderWith(CROSSING);
  assert.ok(stroke, 'line drawn');
  const parts = subpaths(stroke.attrs.d);
  assert.equal(parts.length, 2, 'the run, and its copy a world west');
  for (const part of parts) {
    for (let i = 1; i < part.length; i++) {
      assert.ok(Math.abs(part[i][0] - part[i - 1][0]) < mapW / 4, `stroke runs across the map: ${part[i - 1]} → ${part[i]}`);
    }
  }
  const atRight = yAt(parts[0], mx + mapW), atLeft = yAt(parts[1], mx);
  assert.ok(atRight != null, 'reaches the right edge');
  assert.ok(atLeft != null, 'comes back in at the left edge');
  assert.ok(Math.abs(atRight - atLeft) < 0.01, `meets both edges at one height (${atRight} vs ${atLeft})`);
});

test('a curve already split on ±180° is drawn as one run', () => {
  const { stroke } = renderWith([[-20, 176], [-18, 178], [-16, 180], [-16, -180], [-14, -178], [-12, -176]]);
  assert.deepEqual(subpaths(stroke.attrs.d).map((p) => p.length), [6, 6]);
});

test('a jump in longitude or an invalid point is a gap, not a stroke', () => {
  const jump = renderWith([[-70, -80], [-70, -78], [-70, -76], [-70, 54], [-70, 56]]);
  assert.deepEqual(subpaths(jump.stroke.attrs.d).map((s) => s.length), [3, 2]);
  const hole = renderWith([[0, 10], [1, 11], [null, null], [5, 12], [6, 13]]);
  assert.deepEqual(subpaths(hole.stroke.attrs.d).map((s) => s.length), [2, 2]);
});

test('the birth-time band of a line crossing the date line continues on the far edge, once', () => {
  const { bands, X, Y } = renderWith(CROSSING, { band: [-3, 3] });
  assert.equal(bands.length, 1, 'one run, one band');
  const rings = subpaths(bands[0].attrs.d);
  assert.equal(rings.length, 2, 'the band and its copy a world west, no third copy over the west edge');
  // [-12°, 179°] shifted 3° east is 182°, which shows at -178° on the west edge.
  const want = [X(-178), Y(-12)];
  assert.ok(rings.flat().some(([x, y]) => Math.abs(x - want[0]) < 0.02 && Math.abs(y - want[1]) < 0.02), 'band wraps onto the west edge');
});

test('a band that reaches past the edge wraps even when its line stops short of ±180°', () => {
  const { bands, X } = renderWith([[-60, 178.5], [0, 178.5], [60, 178.5]], { band: [-3, 3], kind: 'meridian' });
  const rings = subpaths(bands[0].attrs.d);
  assert.equal(rings.length, 2);
  assert.ok(rings[1].some(([x]) => Math.abs(x - X(-178.5)) < 0.02), 'east band edge 181.5° shows at -178.5°');
});

test('region names follow a steep equatorial step, and not a gap', () => {
  // One 2° step from 60°S to 60°N straight up through Africa (about 20°E).
  assert.match(summarizeHorizonRegions([[-60, 19], [60, 21]]), /Africa/);
  // A 40° jump from the Gulf of Guinea to the Indian Ocean is where a curve restarts: Africa, in between, is not named.
  assert.doesNotMatch(summarizeHorizonRegions([[0, 4], [0, 5], [0, 45], [0, 46]]), /Africa/);
});

test('a line on ±180° draws once: a run ending there, and a meridian lying on it', () => {
  const ending = renderWith([[-20, 176], [-18, 178], [-16, 180]]);
  assert.deepEqual(subpaths(ending.stroke.attrs.d).map((p) => p.length), [3], 'no copy a world west');
  for (const lon of [-180, 180]) {
    const { stroke, X } = renderWith([[-60, lon], [0, lon], [60, lon]], { kind: 'meridian' });
    const parts = subpaths(stroke.attrs.d);
    assert.equal(parts.length, 1, `meridian at ${lon}° drawn`);
    assert.ok(parts[0].every(([x]) => Math.abs(x - X(lon)) < 0.02), `on the ${lon}° edge`);
  }
});

test('a lone point still names its region', () => {
  assert.notEqual(summarizeHorizonRegions([[0, -30]]), 'Polar & open ocean');
  // A run that winds west past -540° still folds onto the map (here: Africa again, a world and a half on).
  assert.match(summarizeHorizonRegions([[0, 20 - 720], [0, 22 - 720]]), /Africa/);
});

// natalengine 1.8.2 sends each rising and setting line west to east, so a line over the date line
// arrives split: it ends at [lat, 180] and goes on from [lat, -180] at the same latitude. Real
// curves from near-equator births (and one in Santa Fe) must draw off one edge and back
// in at the other, never across the map, and measure as one line right at the seam.

const DATE_LINE_BIRTHS = [
  { place: 'Singapore', lat: 1.35, lon: 103.82, utcOffset: 8, date: '1978-01-01', time: '12:12' },
  { place: 'Nairobi', lat: -1.29, lon: 36.82, utcOffset: 3, date: '2013-12-18', time: '01:07' },
  { place: 'Quito', lat: -0.18, lon: -78.47, utcOffset: -5, date: '1985-10-20', time: '03:45' },
  { place: 'Santa Fe', lat: 35.69, lon: -105.94, utcOffset: -7, date: '1996-03-24', time: '05:55' }
];

test('real 1.8.2 lines over the date line: split at ±180°, drawn edge to edge, measured as one line', () => {
  let seams = 0;
  for (const b of DATE_LINE_BIRTHS) {
    const person = { name: 'X', date: b.date, time: { certainty: 'exact', time: b.time }, utcOffset: b.utcOffset, lat: b.lat, lon: b.lon, place: b.place };
    const env = buildEnvelope({ kind: 'chart', system: 'places', person, now: '2026-12-21T12:00:00Z', detail: 'full' });
    const parsed = parseSvg(renderPlacesPlate(env));
    const map = parsed.elements.find((el) => el.attrs['data-role'] === 'map');
    const mx = +map.attrs['data-map-x'], my = +map.attrs['data-map-y'], mapW = +map.attrs['data-map-w'];
    const k = mapW / 360, top = +map.attrs['data-lat-top'];
    for (const line of env.data.geometry.lines.filter((l) => l.type === 'curve')) {
      const p = line.points;
      const at = p.findIndex((q, i) => i && Math.abs(q[1] - p[i - 1][1]) > 180);
      if (at < 0) continue;
      seams++;
      const tag = `${b.place} ${line.id}`;
      // The shape this app reads: one west-to-east run, split by a repeated point on the seam.
      assert.deepEqual([p[at - 1][1], p[at][1]], [180, -180], `${tag}: split exactly on the seam`);
      assert.equal(p[at - 1][0], p[at][0], `${tag}: both halves meet at one latitude`);
      assert.equal(p.filter((q, i) => i && Math.abs(q[1] - p[i - 1][1]) > 180).length, 1, `${tag}: one seam`);
      const seamLat = p[at][0];

      const stroke = parsed.elements.find((el) => el.name === 'path' && el.parent?.attrs['data-line-id'] === line.id && el.attrs.class === 'places-line-stroke');
      assert.ok(stroke, `${tag}: line drawn`);
      const parts = subpaths(stroke.attrs.d);
      for (const part of parts) {
        for (let i = 1; i < part.length; i++) assert.ok(Math.abs(part[i][0] - part[i - 1][0]) < mapW / 4, `${tag}: stroke runs across the map`);
      }
      const right = parts.map((q) => yAt(q, mx + mapW)).find((y) => y != null);
      const left = parts.map((q) => yAt(q, mx)).find((y) => y != null);
      const want = my + (top - seamLat) * k;
      assert.ok(right != null && Math.abs(right - want) < 0.05, `${tag}: leaves the right edge at ${seamLat}°`);
      assert.ok(left != null && Math.abs(left - want) < 0.05, `${tag}: comes back in at the left edge at ${seamLat}°`);

      for (const lon of [180, -180]) assert.ok(minDistanceToCurveKm(seamLat, lon, p) < 0.01, `${tag}: on the line at ${lon}°`);
      for (const lon of [179.8, -179.8]) assert.ok(minDistanceToCurveKm(seamLat, lon, p) < 25, `${tag}: beside the seam at ${lon}°`);
    }
  }
  assert.ok(seams >= 20, `checked ${seams} seams`);
});
