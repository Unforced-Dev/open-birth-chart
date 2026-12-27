/**
 * Timing lenses: the pure sky computations (Gene Keys pulse, Sun schedule, gate shifts,
 * Human Design sky report, sphere resonances) and the lens rules (which lens opens, what each
 * lens puts on the ruler, Vimshottari spans).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildEnvelope, timingOn } from '@natal/contract';
import { periodDates } from '../app/src/lib/human.js';
import fx from '@natal/contract/fixtures/births.json' with { type: 'json' };
import { calculateTransitGates, getProgrammingPartner, CHANNELS } from 'natalengine';

import {
  DAY_MS,
  MINUTE_MS,
  SKY_BODIES,
  noonUtcMs,
  gateAt,
  skyOn,
  gkPulse,
  sunSchedule,
  upcomingGateShifts,
  hdSkyReport,
  gkSpheresOf,
  gkResonances
} from '../app/src/lib/sky-transits.js';
import {
  resolveTimingLens,
  dashaSpans,
  dashaOn,
  rulerOptionsForLens
} from '../app/src/lib/timing-lenses.js';

const NOW_ISO = '2026-12-18T12:00:00Z';
const TODAY = '2026-12-18';
const DATES = ['2026-01-03', '2026-03-20', '2026-06-21', '2026-09-23', '2026-12-18', '2027-07-04'];

test('skyOn matches calculateTransitGates at 12:00 UTC for every body', () => {
  for (const iso of DATES) {
    const ref = calculateTransitGates(iso, 0).gates;
    const sky = skyOn(iso);
    for (const body of SKY_BODIES) {
      assert.equal(sky[body].gate, ref[body].gate, `${iso} ${body} gate`);
      assert.equal(sky[body].line, ref[body].line, `${iso} ${body} line`);
    }
  }
});

test('gkPulse: the Sun window brackets the date, lasts ~5.7 days, and the Earth is the Programming Partner', () => {
  for (const iso of DATES) {
    const p = gkPulse(iso);
    const noon = noonUtcMs(iso);
    assert.ok(p.start <= noon && noon < p.end, `${iso}: window brackets noon`);
    const days = (p.end - p.start) / DAY_MS;
    assert.ok(days > 5.2 && days < 6.1, `${iso}: window ${days} days`);
    // The edges are real gate changes, to the minute
    assert.equal(gateAt('sun', p.start + MINUTE_MS).gate, p.sun.key);
    assert.notEqual(gateAt('sun', p.start - 2 * MINUTE_MS).gate, p.sun.key);
    assert.equal(gateAt('sun', p.end - 2 * MINUTE_MS).gate, p.sun.key);
    assert.notEqual(gateAt('sun', p.end + MINUTE_MS).gate, p.sun.key);
    assert.equal(p.earth.key, getProgrammingPartner(p.sun.key));
    assert.equal(p.earth.key, skyOn(iso).earth.gate);
    assert.equal(p.sun.keyLine, skyOn(iso).sun.keyLine);
    assert.ok(p.sun.spectrum?.gift && p.earth.spectrum?.siddhi, 'spectrum labels attached');
    assert.match(p.sun.ring.name, /^Ring of /);
  }
});

test('sky computations are deterministic for a fixed date', () => {
  assert.deepEqual(gkPulse(TODAY), gkPulse(TODAY));
  assert.deepEqual(sunSchedule(TODAY), sunSchedule(TODAY));
  assert.deepEqual(upcomingGateShifts(TODAY), upcomingGateShifts(TODAY));
});

test('sunSchedule: six back-to-back windows, the first holding the date', () => {
  const s = sunSchedule(TODAY, 6);
  assert.equal(s.length, 6);
  assert.equal(s[0].current, true);
  assert.equal(s[0].sun.key, gkPulse(TODAY).sun.key);
  for (let i = 1; i < s.length; i++) {
    assert.equal(s[i].current, false);
    assert.ok(Math.abs(s[i].start - s[i - 1].end) <= 2 * MINUTE_MS, `window ${i} starts where ${i - 1} ends`);
    assert.notEqual(s[i].sun.key, s[i - 1].sun.key);
    assert.equal(s[i].earth.key, getProgrammingPartner(s[i].sun.key));
  }
  assert.ok(s.at(-1).end - noonUtcMs(TODAY) > 28 * DAY_MS, 'covers about a month');
});

test('upcomingGateShifts: every row is a real gate change inside the next 30 days, no Moon', () => {
  const rows = upcomingGateShifts(TODAY);
  assert.ok(rows.length >= 5);
  const from = noonUtcMs(TODAY);
  for (const r of rows) {
    assert.notEqual(r.body, 'moon');
    assert.notEqual(r.body, 'earth');
    assert.ok(r.at > from && r.at <= from + 30 * DAY_MS);
    assert.equal(gateAt(r.body, r.at - 2 * MINUTE_MS).gate, r.from, `${r.body} before ${r.date}`);
    assert.equal(gateAt(r.body, r.at + MINUTE_MS).gate, r.to, `${r.body} after ${r.date}`);
    if (r.body === 'sun') assert.equal(r.partner, getProgrammingPartner(r.to));
  }
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i].at >= rows[i - 1].at, 'time order');
  assert.ok(rows.some((r) => r.body === 'sun'), 'the Sun changes gate within 30 days');
});

test('hdSkyReport tells a personal completion from a sky channel and finds the centers it defines', () => {
  const sky = skyOn(TODAY);
  const skyGates = new Set(Object.values(sky).map((t) => t.gate));
  // Plant: a channel with exactly one gate in the sky; give the chart the other (hanging) gate.
  const ch = CHANNELS.find((c) => skyGates.has(c.gates[0]) !== skyGates.has(c.gates[1]));
  const hanging = skyGates.has(ch.gates[0]) ? ch.gates[1] : ch.gates[0];
  const natal = { gates: { all: [hanging] }, centers: { definedNames: [] } };
  const report = hdSkyReport(natal, sky);
  const hit = report.personal.find((c) => c.gates[0] === ch.gates[0] && c.gates[1] === ch.gates[1]);
  assert.ok(hit, 'planted personal completion found');
  assert.equal(hit.natalGate, hanging);
  for (const c of ch.centers) assert.ok(report.conditioning.some((x) => x.center === c), `center ${c} conditioned`);
  // Without a chart, nothing is personal
  assert.equal(hdSkyReport(null, sky).personal.length, 0);
  // A channel whole in the birth chart is not a transit channel
  const whole = hdSkyReport({ gates: { all: [...ch.gates] }, centers: { definedNames: [...ch.centers] } }, sky);
  assert.ok(!whole.personal.some((c) => c.gates[0] === ch.gates[0] && c.gates[1] === ch.gates[1]));
});

test('gkResonances finds a planted key match and a Programming Partner match', () => {
  const sky = skyOn(TODAY);
  const marsKey = sky.mars.gate;
  const spheres = [
    { sphere: 'lifeWork', slug: 'life-work', name: "Life's Work", key: marsKey, line: 1, partner: getProgrammingPartner(marsKey) },
    { sphere: 'pearl', slug: 'pearl', name: 'Pearl', key: getProgrammingPartner(sky.saturn.gate), line: 1, partner: sky.saturn.gate },
    { sphere: 'iq', slug: 'iq', name: 'IQ', key: null, line: null, partner: null }
  ];
  const res = gkResonances(spheres, sky);
  assert.ok(res.some((r) => r.body === 'mars' && r.kind === 'key' && r.sphere === 'lifeWork' && r.key === marsKey));
  assert.ok(res.some((r) => r.body === 'saturn' && r.kind === 'partner' && r.sphere === 'pearl'));
  assert.ok(!res.some((r) => r.sphere === 'iq'), 'a withheld sphere never matches');
});

test('gkSpheresOf reads the 11 spheres from a Gene Keys envelope; unknown time withholds keys', () => {
  const exact = buildEnvelope({ kind: 'chart', system: 'gk', person: fx.births[0].person, now: NOW_ISO, asOf: TODAY, detail: 'standard' });
  const s = gkSpheresOf(exact);
  assert.equal(s.length, 11);
  assert.equal(s[0].name, "Life's Work");
  assert.ok(s.every((x) => Number.isInteger(x.key) && x.partner === getProgrammingPartner(x.key)));
  const unknown = fx.births.find((b) => b.person.time?.certainty === 'unknown').person;
  const u = gkSpheresOf(buildEnvelope({ kind: 'chart', system: 'gk', person: unknown, now: NOW_ISO, asOf: TODAY, detail: 'standard' }));
  assert.ok(u.some((x) => x.key == null));
});

test('resolveTimingLens: ?system= first, then the chart last viewed, else All', () => {
  assert.equal(resolveTimingLens({ param: 'hd', lastActive: 'vedic' }), 'hd');
  assert.equal(resolveTimingLens({ param: 'gk' }), 'gene-keys');
  assert.equal(resolveTimingLens({ param: 'human-design' }), 'hd');
  assert.equal(resolveTimingLens({ param: 'nonsense', lastActive: 'vedic' }), 'vedic');
  assert.equal(resolveTimingLens({ lastActive: 'tropical' }), 'astrology');
  assert.equal(resolveTimingLens({ lastActive: 'gk' }), 'gene-keys');
  assert.equal(resolveTimingLens({ lastActive: 'places' }), 'all');
  assert.equal(resolveTimingLens({ lastActive: 'compare' }), 'all');
  assert.equal(resolveTimingLens({}), 'all');
});

test('Vedic Dasha stays off the All and Astrology rulers and leads the Vedic one', () => {
  const mateo = fx.births.find((b) => b.person.name === 'Mateo Okafor').person;
  const env = buildEnvelope({ kind: 'timing', person: mateo, now: NOW_ISO, asOf: TODAY, detail: 'full', scan: 'full' });
  for (const lens of ['all', 'astrology']) {
    const cfg = rulerOptionsForLens(lens, env.data);
    assert.equal(cfg.show, true);
    assert.equal(cfg.era, null);
    assert.equal(cfg.dashaSpans, null);
    assert.ok(cfg.chapters.length > 0 && cfg.chapters.every((c) => c.kind !== 'period'), `${lens}: Western chapters only`);
  }
  for (const lens of ['hd', 'gene-keys']) assert.equal(rulerOptionsForLens(lens, env.data).show, false);
  const v = rulerOptionsForLens('vedic', env.data);
  assert.ok(v.dashaSpans.antar.length >= 3);
  assert.ok(v.chapters.length > 0 && v.chapters.every((c) => c.kind === 'period'));

  // Spans run back to back, inside the computed window, and today's is marked as the era
  const spans = dashaSpans(env.data);
  // Back to back with inclusive ends: each span ends the day before the next starts (review: no shared day)
  const nextDay = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  for (let i = 1; i < spans.antar.length; i++) assert.equal(spans.antar[i].start, nextDay(spans.antar[i - 1].end));
  assert.ok(spans.antar.every((s) => s.endInclusive));
  assert.ok(spans.antar.every((s) => s.start < env.data.range.to));
  const now = dashaOn(spans, TODAY);
  assert.equal(now.antar.lord, env.data.era.antardasha.lord);
  assert.equal(now.antar.era, 'antardasha');
  assert.equal(now.maha.lord, env.data.era.mahadasha.lord);
  // Review r2: era.end is the next period's first day, so a span ending on the era (no later
  // change in the window) holds through the day before it, never the change day itself.
  const eraOnly = { range: env.data.range, chapters: [], era: { mahadasha: { lord: 'moon', start: '2018-05-05', end: '2028-05-04' }, antardasha: { lord: 'venus', start: '2026-03-05', end: '2027-11-03' } } };
  const eo = dashaSpans(eraOnly);
  assert.equal(eo.antar[0].end, '2027-11-02');
  assert.equal(dashaOn(eo, '2027-11-03').antar, null);
  assert.equal(dashaOn(eo, '2027-11-02').antar.lord, 'venus');
  // …and timingOn agrees: on the change day the old era is no longer today's era.
  const endDay = env.data.era.antardasha.end;
  assert.equal(timingOn(env.data, endDay).era, null);
  assert.ok(timingOn(env.data, dayBeforeIso(endDay)).era);
  // …and the words agree: an era's dates end on its last day held; a ruler span (endInclusive) is already there.
  assert.match(periodDates({ start: '2026-03-05', end: '2027-11-03' }), /Nov 2, 2027/);
  assert.match(periodDates({ start: '2026-03-05', end: '2027-11-02', endInclusive: true }), /Nov 2, 2027/);
  // A span with no known next change (open, end = the window's edge) gives no false end date.
  assert.equal(periodDates({ start: '2027-03-05', end: '2027-12-19', endInclusive: true, open: true }), 'From Mar 5, 2027');
  // Unknown birth time: no era, no spans drawn
  const unknown = fx.births.find((b) => b.person.time?.certainty === 'unknown').person;
  const envU = buildEnvelope({ kind: 'timing', person: unknown, now: NOW_ISO, asOf: TODAY, detail: 'full', scan: 'full' });
  if (!envU.data.era) assert.deepEqual(dashaSpans(envU.data), { maha: [], antar: [] });
});

const dayBeforeIso = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);

test('a schedule or shift date jumps to the first day whose noon sky shows the new key or gate', () => {
  for (const p of sunSchedule('2026-12-18', 6).filter((x) => !x.current)) {
    assert.equal(gkPulse(p.jumpIso).sun.key, p.sun.key, `pulse starting ${new Date(p.start).toISOString()}`);
  }
  const shifts = upcomingGateShifts('2026-12-18', { days: 30 });
  assert.ok(shifts.some((r) => new Date(r.at).getUTCHours() >= 12), 'the scan has afternoon changes to test');
  for (const r of shifts) {
    // a fast body may move on again within a day; only check the ones that hold past the next noon
    const next = shifts.find((x) => x.body === r.body && x.at > r.at);
    if (next && next.at <= noonUtcMs(r.jumpIso)) continue;
    assert.equal(gateAt(r.body, noonUtcMs(r.jumpIso)).gate, r.to, `${r.body} → ${r.to} at ${new Date(r.at).toISOString()}`);
  }
});

test('with an unknown birth time, spheres whose key is settled still count for resonances', () => {
  const person = { ...fx.births.find((b) => b.id === 'unknown-mumbai').person };
  const env = buildEnvelope({ kind: 'chart', system: 'gk', person, now: '2026-12-18T12:00:00Z', detail: 'full' });
  const stable = env.data.facts.filter((f) => f.value === null && Number.isInteger(f.stable?.key));
  assert.ok(stable.length >= 1, 'the fixture has withheld values with a settled key');
  const spheres = gkSpheresOf(env);
  for (const f of stable) {
    const s = spheres.find((x) => `natal.gk.${x.slug}` === f.id);
    assert.equal(s.key, f.stable.key, f.id);
    assert.equal(s.partner, getProgrammingPartner(f.stable.key));
  }
});
