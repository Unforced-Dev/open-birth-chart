// Pins every natalengine@1.8.2 shape the contract reads. If the engine moves, this
// fails first and says where. engine.js is the only importer; this test goes through it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as engine from '../engine.js';
import { GK_SOURCES } from '../facts.js';
import { classifyChannel, compositeCenters } from '../bond.js';
import { BIRTHS, keysIn } from './helpers/fixtures.js';

const A = ['1990-06-15', 14.5, -4, 40.7128, -74.006];
const B = ['1985-12-21', 10.25, 1, 69.6492, 18.9553];
const hasKeys = (obj, keys, what) => { for (const k of keys) assert.ok(k in obj, `${what} is missing "${k}"`); };

test('the installed engine is exactly 1.8.2', () => {
  const require = createRequire(import.meta.url);
  const pkg = JSON.parse(readFileSync(require.resolve('natalengine').replace(/src\/index\.js$/, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '1.8.2');
  assert.equal(engine.ENGINE, 'natalengine@1.8.2');
});

test('humanDesign: type, authority, profile, gates, centers, channels, variable, meta', () => {
  const hd = engine.humanDesign(A[0], A[1], A[2]);
  hasKeys(hd, ['type', 'authority', 'profile', 'definition', 'incarnationCross', 'centers', 'gates', 'channels', 'variable', 'meta'], 'hd');
  assert.equal(typeof hd.type.name, 'string');
  assert.ok(engine.typeKey(hd.type.name), 'type name maps to an engine key');
  assert.ok(engine.authorityKey(hd.authority.name), 'authority name maps to an engine key');
  assert.match(hd.profile.numbers, /^\d\/\d$/);
  hasKeys(hd.incarnationCross, ['angle', 'gates'], 'cross');
  hasKeys(hd.centers, ['definedNames', 'openNames', 'undefinedNames'], 'centers');
  for (const side of ['personality', 'design']) {
    assert.equal(Object.keys(hd.gates[side]).length, 13);
    hasKeys(hd.gates[side].sun, ['gate', 'line', 'longitude', 'center'], `gates.${side}.sun`);
  }
  assert.ok(Array.isArray(hd.gates.all));
  for (const c of hd.channels) hasKeys(c, ['gates', 'centers', 'name'], 'channel');
  for (const part of ['determination', 'environment', 'motivation', 'perspective']) hasKeys(hd.variable[part], ['arrow', 'color', 'tone'], `variable.${part}`);
  assert.equal(typeof hd.variable.notation, 'string');
  assert.deepEqual(hd.meta.frame, { zodiac: 'tropical', ayanamsa: null, label: 'Tropical', offsetDeg: 0, designInstant: 'tropical-88deg-solar-arc' });
  assert.equal(hd.meta.ephemeris, 'astronomy-engine (VSOP87)');
  assert.equal(hd.meta.nodeType, 'true');
  assert.equal(hd.meta.designSolarArc, 88);
});

test('humanDesign: the sidereal comparison needs a named ayanamsa and reports its frame', () => {
  assert.deepEqual([...engine.AYANAMSA_IDS].sort(), ['fagan-bradley', 'lahiri', 'true-sidereal-midpoint']);
  const hd = engine.humanDesign(A[0], A[1], A[2], 'lahiri');
  assert.equal(hd.meta.frame.zodiac, 'sidereal');
  assert.equal(hd.meta.frame.ayanamsa, 'lahiri');
  assert.equal(hd.meta.frame.offsetAt, 'birth');
  assert.throws(() => engine.humanDesign(A[0], A[1], A[2], 'not-a-frame'), RangeError);
});

test('geneKeys: structure only, labels off, 11 pathways and 3 spokes', () => {
  const hd = engine.humanDesign(A[0], A[1], A[2]);
  const gk = engine.geneKeys(hd);
  assert.equal(gk.meta.labels, false);
  assert.equal(gk.pathways.length, 11);
  assert.equal(gk.spokes.length, 3);
  for (const [sphere, [side, body]] of Object.entries(GK_SOURCES)) {
    const s = gk.spheres[sphere];
    hasKeys(s, ['key', 'line', 'keyLine', 'programmingPartner', 'codonRing', 'url'], `spheres.${sphere}`);
    assert.equal(s.key, hd.gates[side][body].gate, `${sphere} is read from ${side} ${body}`);
    assert.equal(s.line, hd.gates[side][body].line);
    assert.deepEqual(Object.keys(s.codonRing).sort(), ['aminoAcid', 'gates', 'id']);
    assert.equal(engine.partnerOf(s.key), s.programmingPartner);
    assert.deepEqual(engine.ringOf(s.key), s.codonRing);
  }
  const keys = keysIn(gk);
  for (const k of ['shadow', 'gift', 'siddhi', 'spectrum']) assert.ok(!keys.has(k), `labels-off output has no "${k}" key`);
  assert.equal(engine.geneKeys.length, 1, 'the wrapper takes no options: labels cannot be asked for');
});

test('tropical: points, houses only with a place, placidus falls back above the polar circle', () => {
  const a = engine.tropical(...A, 'whole-sign');
  for (const p of [a.sun, a.moon, a.planets.mercury, a.planets.pluto, a.nodes.north]) hasKeys(p, ['sign', 'longitude', 'house', 'retrograde', 'speedDegPerDay'], 'tropical point');
  assert.equal(a.rising.accurate, true);
  hasKeys(a.houses, ['system', 'cusps'], 'houses');
  assert.equal(a.houses.cusps.length, 12);
  hasKeys(a.aspects[0], ['planet1', 'planet2', 'aspect', 'orb', 'applying'], 'aspect');
  assert.deepEqual(a.meta.frame, { zodiac: 'tropical', ayanamsa: null, label: 'Tropical', offsetDeg: 0 });

  const noPlace = engine.tropical(A[0], A[1], A[2]);
  assert.equal(noPlace.houses, null);
  assert.equal(noPlace.midheaven, null);
  assert.equal(noPlace.rising.accurate, false, 'without a place the rising sign is only an estimate; the contract omits it');
  assert.equal(noPlace.sun.house, undefined);

  assert.equal(engine.tropical(...A, 'placidus').houses.system, 'placidus');
  assert.equal(engine.tropical(...B, 'placidus').houses.system, 'whole-sign', 'engine edge case: placidus silently becomes whole-sign at 69.6°N');
});

test('vedic: nine grahas with sign and nakshatra, Lahiri frame, and a clock-read field we never use', () => {
  const v = engine.vedic(...A);
  for (const body of ['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'rahu', 'ketu', 'ascendant']) {
    hasKeys(v.positions[body], ['longitude', 'rashi', 'nakshatra'], `vedic.${body}`);
    hasKeys(v.positions[body].rashi, ['name', 'westernName', 'index', 'degreeInSign'], 'rashi');
    hasKeys(v.positions[body].nakshatra, ['name', 'lord', 'pada', 'degreeInNakshatra'], 'nakshatra');
  }
  assert.equal(v.meta.frame.ayanamsa, 'lahiri');
  assert.equal(v.meta.frame.offsetAt, 'birth');
  assert.ok('current' in v.dasha, 'engine edge case: dasha.current is filled from the clock; the contract reads periods() instead');
});

test('places: 40 lines, meridians with a longitude, curves with points, frame n/a', () => {
  const acg = engine.places(A[0], A[1], A[2]);
  assert.equal(acg.lines.length, 40);
  for (const l of acg.lines) {
    hasKeys(l, ['planet', 'angle', 'type', 'points'], 'line');
    assert.ok(['MC', 'IC', 'ASC', 'DSC'].includes(l.angle));
    if (l.angle === 'MC' || l.angle === 'IC') { assert.equal(l.type, 'meridian'); assert.equal(typeof l.longitude, 'number'); }
    else assert.equal(l.type, 'curve');
  }
  hasKeys(acg.parans[0], ['planet1', 'angle1', 'planet2', 'angle2', 'lat', 'lon'], 'paran');
  assert.equal(acg.meta.frame.zodiac, 'n/a');
});

test('timing: arc fields, period fields, Human Design sky, and a required target date', () => {
  const t = engine.timing(...A, { targetDate: '2026-12-16', daysBefore: 0, daysAfter: 30 });
  assert.ok(t.transitArcs.length > 0);
  for (const arc of t.transitArcs) {
    hasKeys(arc, ['transitPlanet', 'aspect', 'natalPoint', 'startDate', 'endDate', 'exactDates', 'peakDate', 'currentOrbDeg'], 'arc');
    assert.ok(engine.TIMING_PLANETS.includes(arc.transitPlanet));
    assert.ok(engine.TIMING_NATAL_POINTS.includes(arc.natalPoint));
    assert.match(arc.startDate, /^\d{4}-\d{2}-\d{2}T/);
    assert.ok(arc.startDate <= arc.endDate);
  }
  assert.equal(t.meta.orb, 2);
  assert.equal(t.meta.targetUtc, '2026-12-16T12:00:00.000Z', 'a bare date means 12:00 UTC');
  for (const level of ['mahadasha', 'antardasha']) hasKeys(t.dasha[level], ['lord', 'startDate', 'endDate'], `dasha.${level}`);
  assert.ok(Array.isArray(t.dasha.transitions));
  hasKeys(t.hdTransits, ['skyGates', 'electromagneticChannels'], 'hdTransits');
  assert.equal(Object.keys(t.hdTransits.skyGates).length, 13);
  hasKeys(t.hdTransits.skyGates.saturn, ['gate', 'line'], 'skyGates.saturn');
  for (const c of t.hdTransits.electromagneticChannels) hasKeys(c, ['gates', 'centers', 'natalGate', 'transitGate', 'transitPlanet'], 'em channel');
  assert.ok('convergence' in t, 'the engine still returns convergence; the contract ignores it');
  assert.throws(() => engine.timing(...A, { daysBefore: 0, daysAfter: 30 }), TypeError, 'no target date, no clock fallback');
});

test('timing: an open arc is extended to its true start and end from a 31-day scan', () => {
  const hero = engine.timing(...B, { targetDate: '2026-12-16', daysBefore: 0, daysAfter: 30 });
  const long = hero.transitArcs.find((a) => a.transitPlanet === 'neptune' && a.natalPoint === 'neptune');
  assert.ok(long, 'Neptune square Neptune is open for this birth');
  assert.ok(Date.parse(long.endDate) - Date.parse(long.startDate) > 60 * 86400000, 'dates reach well outside the 31-day window');
});

test('periods() equals the dasha block of timing() and marks mahadasha and antardasha changes', () => {
  const v = engine.vedic(...A);
  const birthUtMs = Date.UTC(1990, 5, 15) + (A[1] - A[2]) * 3600000;
  const target = Date.UTC(2026, 11, 16, 12);
  const t = engine.timing(...A, { targetDate: '2026-12-16', daysBefore: 366, daysAfter: 366 });
  const p = engine.periods(v, birthUtMs, target, target - 366 * 86400000, target + 366 * 86400000);
  assert.deepEqual(p, t.dasha);
  const levels = new Set(p.transitions.map((x) => x.level));
  assert.ok(levels.has('antardasha'));
  for (const x of p.transitions) hasKeys(x, ['level', 'date', 'toLord'], 'transition');
  const wide = engine.periods(v, birthUtMs, target, birthUtMs, birthUtMs + 120 * 365.25 * 86400000);
  const maha = wide.transitions.filter((x) => x.level === 'mahadasha');
  assert.ok(maha.length >= 8);
  for (const m of maha) {
    assert.ok(wide.transitions.some((x) => x.level === 'antardasha' && x.date === m.date), 'a mahadasha change is also an antardasha change: one event');
  }
});

test('comparisons: the fields the Bond reads, and the scores it must drop', () => {
  const hdA = engine.humanDesign(A[0], A[1], A[2]), hdB = engine.humanDesign(B[0], B[1], B[2]);
  const ch = engine.compareHD(hdA, hdB);
  hasKeys(ch, ['connectionChart', 'electromagneticPairs', 'stats'], 'compareHD');
  assert.deepEqual(Object.keys(ch.connectionChart.connections).sort(), ['companionship', 'compromise', 'dominance', 'electromagnetic']);
  assert.ok(Array.isArray(ch.connectionChart.compositeCenters));

  const syn = engine.compareTropical(engine.tropical(...A), engine.tropical(...B));
  hasKeys(syn.synastryAspects[0], ['personA', 'personB', 'aspect', 'orb'], 'synastry aspect');
  assert.equal(typeof syn.overallScore, 'number', 'the engine returns a score; bond.js never copies it');
  assert.equal(typeof syn.scoreLabel, 'string');

  const gk = engine.compareGK(engine.geneKeys(hdA), engine.geneKeys(hdB));
  assert.equal(gk.meta.labels, false);
  hasKeys(gk, ['sharedKeys', 'complementaryPairs', 'sharedCodonRings'], 'compareGK');

  const ved = engine.compareVedicMoons(engine.vedic(...A), engine.vedic(...B));
  hasKeys(ved.moonComparison.personA, ['rashi', 'westernSign', 'nakshatra', 'lord'], 'moonComparison');
  assert.equal(typeof ved.kutas.bhakoot.distance, 'number');
  assert.equal(typeof ved.totalPoints, 'number', 'the engine returns points; bond.js never copies them');

  const all = engine.compareAll(
    { astrology: engine.tropical(...A), humanDesign: hdA, geneKeys: engine.geneKeys(hdA), vedic: engine.vedic(...A) },
    { astrology: engine.tropical(...B), humanDesign: hdB, geneKeys: engine.geneKeys(hdB), vedic: engine.vedic(...B) });
  assert.deepEqual(Object.keys(all.comparisons).sort(), ['astrology', 'geneKeys', 'humanDesign', 'vedic']);
});

test("the contract's channel classifier matches the engine's connection chart for every fixture pair", () => {
  const exact = BIRTHS.filter((b) => b.person.time.certainty === 'exact');
  const chart = (b) => {
    const [h, m] = b.person.time.time.split(':').map(Number);
    return engine.humanDesign(b.person.date, h + m / 60, engine.utcOffsetFor(b.person.date, b.person.time.time, b.person.iana));
  };
  let checked = 0;
  for (const x of exact) for (const y of exact) {
    if (x === y) continue;
    const hx = chart(x), hy = chart(y);
    const gx = new Set(hx.gates.all), gy = new Set(hy.gates.all);
    const expected = new Map();
    for (const [type, list] of Object.entries(engine.compareHD(hx, hy).connectionChart.connections)) {
      for (const c of list) expected.set(c.gates.join('-'), `${type}:${c.dominant ? c.dominant.toLowerCase() : 'both'}`);
    }
    for (const ch of engine.HD_CHANNELS) {
      const [g1, g2] = ch.gates;
      assert.equal(classifyChannel(gx.has(g1), gx.has(g2), gy.has(g1), gy.has(g2)), expected.get(`${g1}-${g2}`) ?? 'none', `${x.id} × ${y.id} channel ${g1}-${g2}`);
      checked++;
    }
    assert.equal(compositeCenters(gx, gy).size, engine.compareHD(hx, hy).connectionChart.compositeCenters.length);
  }
  assert.ok(checked >= 36 * 12);
});

test('sky helpers: longitude, gate, line, sidereal sign; offsets from IANA history', () => {
  const ms = Date.UTC(2026, 11, 16, 12);
  const lon = engine.skyLongitude('saturn', ms);
  assert.ok(lon >= 0 && lon < 360);
  const t = engine.timing(...A, { targetDate: '2026-12-16', daysBefore: 0, daysAfter: 30 });
  assert.equal(engine.gateOf(lon), t.hdTransits.skyGates.saturn.gate);
  assert.equal(engine.lineOf(lon), t.hdTransits.skyGates.saturn.line);
  const sid = engine.siderealOf(lon, ms, 'lahiri');
  hasKeys(sid, ['sign', 'westernName', 'signIndex', 'nakshatra', 'offsetDeg'], 'siderealOf');
  assert.equal(engine.utcOffsetFor('1990-06-15', '14:30', 'America/New_York'), -4);
  assert.equal(engine.utcOffsetFor('1975-11-05', '12:00', 'Asia/Kolkata'), 5.5);
  assert.equal(engine.HD_CHANNELS.length, 36);
});

test('the guarded label lists exist only so the wall can recognise a leak', () => {
  const g = engine.guardedLabels();
  assert.equal(g.triads.length, 64);
  assert.ok(g.triads.every((t) => t.length === 3));
  assert.ok(g.ringNames.length >= 21);
});
