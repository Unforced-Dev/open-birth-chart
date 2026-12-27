// Birth-time uncertainty: sampling, the fixed omission rules, and the timing rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePerson, normalizeBirthTime, samplePlan, compareSamples, mergeChapterSamples, datePrecision, weaker, wallTimeStatus,
  renderMarkdown, renderPromptCard, SYSTEMS
} from '../index.js';
import { BIRTHS, byId, envelope, allKinds, bond, factsIn, tagged } from './helpers/fixtures.js';

const exact = (time) => ({ certainty: 'exact', time });
const approx = (start, end) => ({ certainty: 'approximate', window: { start, end } });

test('sample plan: exact is the time and ±15 minutes; one timing sample', () => {
  const p = samplePlan('1990-06-15', normalizeBirthTime(exact('14:30')));
  assert.deepEqual(p.natal.map((s) => s.hour), [14.25, 14.5, 14.75]);
  assert.equal(p.nominal, 1);
  assert.deepEqual(p.timing, [1]);
});

test('sample plan: approximate is both ends, the midpoint and every min(15, window/8) minutes; three timing samples', () => {
  const p = samplePlan('1992-10-10', normalizeBirthTime(approx('09:00', '12:00')));
  assert.equal(p.stepMinutes, 15);
  assert.equal(p.natal.length, 13);
  assert.equal(p.natal[0].hour, 9); assert.equal(p.natal.at(-1).hour, 12); assert.equal(p.natal[p.nominal].hour, 10.5);
  assert.deepEqual(p.timing.map((i) => p.natal[i].hour), [9, 10.5, 12]);
  const narrow = samplePlan('2001-03-20', normalizeBirthTime(approx('18:10', '18:30')));
  assert.equal(narrow.stepMinutes, 2.5);
  assert.equal(narrow.natal.length, 9);
});

test('sample plan: a window across midnight starts on the birth date and rolls into the next day', () => {
  const p = samplePlan('1969-07-20', normalizeBirthTime(approx('23:00', '01:00')));
  assert.deepEqual([p.natal[0].date, p.natal[0].hour], ['1969-07-20', 23]);
  assert.deepEqual([p.natal[p.nominal].date, p.natal[p.nominal].hour], ['1969-07-21', 0]);
  assert.deepEqual([p.natal.at(-1).date, p.natal.at(-1).hour], ['1969-07-21', 1]);
  const early = samplePlan('1990-01-01', normalizeBirthTime(exact('00:05')));
  assert.deepEqual([early.natal[0].date, early.natal[0].hour], ['1989-12-31', 23 + 50 / 60], 'exact − 15 min can fall on the day before');
});

test('sample plan: unknown is 97 samples from 00:00 to 23:59 and has no nominal instant', () => {
  const p = samplePlan('1975-11-05', normalizeBirthTime({ certainty: 'unknown' }));
  assert.equal(p.natal.length, 97);
  assert.equal(p.nominal, null);
  assert.equal(p.natal[0].hour, 0); assert.equal(p.natal.at(-1).hour, 1439 / 60);
  assert.deepEqual(p.timing.map((i) => p.natal[i].hour), [0, 12, 1439 / 60]);
});

test('windows must be 10 minutes to 12 hours; bad input is refused, not guessed', () => {
  assert.throws(() => normalizeBirthTime(approx('09:00', '09:05')), RangeError);
  assert.throws(() => normalizeBirthTime(approx('09:00', '22:00')), RangeError);
  assert.throws(() => normalizeBirthTime(exact('25:00')), RangeError);
  assert.throws(() => normalizeBirthTime({ certainty: 'roughly' }), RangeError);
  assert.throws(() => normalizePerson({ date: '1990-02-30' }), RangeError);
  assert.throws(() => normalizePerson({ date: '1990-06-15', lat: 40 }), RangeError);
  assert.throws(() => normalizePerson({ date: '1990-06-15', utcOffset: 15 }), RangeError);
  assert.throws(() => normalizePerson({ date: '1990-06-15', iana: 'Mars/Olympus' }), RangeError);
  assert.equal(normalizePerson({ date: '1990-06-15' }).time.certainty, 'unknown', 'no time given means unknown, never noon');
});

test('time zone: historical offset from IANA, a hand-set offset, assumed UTC, and ambiguous wall times', () => {
  const ny = normalizePerson({ date: '1990-06-15', time: exact('14:30'), iana: 'America/New_York' });
  assert.deepEqual(ny.timezone, { iana: 'America/New_York', utcOffset: -4, source: 'iana-historical', ambiguous: false });
  const hand = normalizePerson({ date: '1990-06-15', time: exact('14:30'), iana: 'America/New_York', utcOffset: -5 });
  assert.equal(hand.timezone.source, 'user-offset');
  assert.equal(hand.utcOffset, -5);
  assert.equal(normalizePerson({ date: '1960-01-01' }).timezone.source, 'assumed-utc');

  assert.equal(wallTimeStatus('2004-10-31', 90, 'America/Chicago'), 'overlap', '01:30 happened twice');
  assert.equal(wallTimeStatus('2004-04-04', 150, 'America/Chicago'), 'gap', '02:30 never happened');
  assert.equal(wallTimeStatus('2004-07-04', 150, 'America/Chicago'), 'ok');
  assert.equal(normalizePerson(byId('exact-chicago-fallback').person).timezone.ambiguous, true);
  const across = normalizePerson({ date: '2004-10-31', time: approx('00:30', '03:30'), iana: 'America/Chicago' });
  assert.equal(across.timezone.ambiguous, true, 'the offset differs between the two ends of the window');
  const e = envelope(byId('exact-chicago-fallback'));
  assert.ok(e.uncertainty.notes.some((n) => /ambiguous/.test(n)), 'the banner says so');
});

test('compareSamples: invariant, time-sensitive with alternatives, and no single value for an unknown time', () => {
  const s = (sign, degree) => ({ shown: { sign }, level: { sign }, value: { sign, degree } });
  assert.deepEqual(compareSamples([s('Leo', 1), s('Leo', 2), s('Leo', 3)], 1), { sensitivity: 'invariant', value: { sign: 'Leo', degree: 2 } });
  assert.deepEqual(compareSamples([s('Leo', 29), s('Leo', 29.9), s('Virgo', 0.2)], 1),
    { sensitivity: 'timeSensitive', value: { sign: 'Leo', degree: 29.9 }, alternatives: [{ sign: 'Virgo' }] });
  assert.deepEqual(compareSamples([s('Leo', 1), s('Leo', 2)], null), { sensitivity: 'invariant', value: { sign: 'Leo' } },
    'unknown time: the level every sample agrees on, never one sample\'s degree');
  assert.deepEqual(compareSamples([s('Leo', 29), s('Virgo', 1)], null),
    { sensitivity: 'timeSensitive', value: null, alternatives: [{ sign: 'Leo' }, { sign: 'Virgo' }] });
  const g = (gate, line) => ({ shown: { gate, line }, value: { gate, line } });
  assert.deepEqual(compareSamples([g(12, 2), g(12, 3)], null).stable, { gate: 12 }, 'the part that holds is named');
  assert.equal(weaker('invariant', 'timeSensitive'), 'timeSensitive');
  assert.equal(weaker('omitted', 'timeSensitive'), 'omitted');
});

// ---- the fixed omission rules, on the fixtures -------------------------------------------------

const ANGLE_IDS = ['natal.tropical.ascendant', 'natal.tropical.midheaven', 'natal.vedic.ascendant', 'natal.tropical.houses'];

test('unknown time: no Ascendant, Midheaven, houses, Places or Moon line in any envelope, export or card', () => {
  for (const b of tagged('unknown')) {
    const kinds = allKinds(b, { detail: 'full' });
    for (const e of kinds) {
      const facts = factsIn(e);
      const idsSeen = new Set(facts.map((f) => f.id));
      for (const id of ANGLE_IDS) assert.ok(!idsSeen.has(id), `${b.id} ${e.kind}: ${id} must be absent`);
      assert.ok(!facts.some((f) => f.id.startsWith('natal.places')), `${b.id}: no Places line`);
      assert.ok(!idsSeen.has('natal.hd.variable'));
      for (const f of facts) {
        const blob = JSON.stringify([f.value, f.alternatives ?? null, f.stable ?? null]);
        assert.ok(!/"house"/.test(blob), `${b.id} ${f.id}: no house`);
        assert.ok(!/"(degree|longitude)"/.test(blob), `${b.id} ${f.id}: no degree or longitude from a sample (noon is never a stand-in)`);
        if ((/^natal\..*\.moon$/.test(f.id) && f.system === 'hd') || f.id === 'natal.gk.attraction') { // the sky's own Moon is not a birth fact
          assert.ok(!/"line"|"keyLine"/.test(blob), `${b.id} ${f.id}: no Moon line`);
        }
        if (f.sensitivity === 'timeSensitive') {
          assert.equal(f.value, null, `${b.id} ${f.id}: a time-sensitive fact has no single value`);
          assert.ok(f.alternatives.length >= 2, 'and lists every candidate');
        }
      }
      for (const c of e.data.chapters ?? []) {
        assert.ok(!/\.(moon|ascendant|midheaven)$/.test(c.editorialId), `${b.id}: no chapter to the Moon or an angle (${c.id})`);
        assert.equal(c.lenses[0].orbDeg, undefined, 'no orb without a birth longitude');
      }
      const md = renderMarkdown(e);
      assert.ok(!/Ascendant \||Midheaven \||Houses \||MC line|ASC line/.test(md), `${b.id} ${e.kind}: the .md shows none of them`);
      assert.ok(/birth time is unknown/.test(md));
    }
    const u = kinds[0].uncertainty;
    assert.equal(u.birthTime.samples, 97);
    assert.equal(u.birthTime.nominal, null);
    for (const id of ['natal.tropical.ascendant', 'natal.tropical.houses', 'natal.hd.variable', 'natal.places']) assert.ok(u.omitted.includes(id), `${id} is listed as omitted`);
    assert.ok(u.notes.some((n) => /Rising sign.*left out/.test(n)));
    assert.ok(u.notes.some((n) => /Moon's line.*left out/.test(n)));
    assert.ok(u.notes.some((n) => /Places lines are left out/.test(n)));
    const card = renderPromptCard(envelope(b, { kind: 'chart', system: 'tropical' }), { task: 'plate' });
    assert.ok(/Left out \(unknown, do not estimate\)/.test(card), 'the card carries the note');
    assert.ok(!/ascendant|houses:/i.test(card.split('<data>')[1].split('uncertainty:')[0]), 'and none of the facts');
  }
});

test('unknown time still gets slow-planet facts and chapters', () => {
  const e = envelope(byId('unknown-mumbai'), { detail: 'standard' });
  const sun = e.data.systems.tropical.find((f) => f.id === 'natal.tropical.sun');
  assert.deepEqual(sun, { id: 'natal.tropical.sun', layer: 'fact', system: 'tropical', label: 'Sun', value: { sign: 'Scorpio' }, sensitivity: 'invariant', editorialId: 'natal.tropical.sun.scorpio' });
  assert.ok(e.data.rightNow.chapterId, 'Neptune square Mars is active for months whatever the hour');
  const moon = e.data.systems.vedic.find((f) => f.id === 'natal.vedic.moon');
  assert.equal(moon.value, null);
  assert.equal(moon.editorialId, undefined, 'no editorial id without one settled value');
});

test('approximate, wide window: values at the midpoint, alternatives listed, houses only if the rising sign holds', () => {
  const b = byId('approx-denver-3h');
  const e = envelope(b, { detail: 'full' });
  assert.equal(e.uncertainty.birthTime.nominal, '10:30');
  const facts = factsIn(allKinds(b, { detail: 'full' }));
  const asc = facts.find((f) => f.id === 'natal.tropical.ascendant');
  assert.ok(asc, 'shown: one or two candidates');
  assert.equal(asc.sensitivity, 'timeSensitive');
  assert.equal(asc.alternatives.length, 1);
  assert.ok(!facts.some((f) => f.id === 'natal.tropical.houses'), 'houses are omitted: the rising sign changes inside the window');
  assert.ok(!facts.some((f) => f.value && typeof f.value === 'object' && 'house' in f.value));
  assert.ok(!facts.some((f) => f.id === 'natal.hd.variable'), 'Variable needs an exact time');
  assert.ok(!facts.some((f) => f.id.startsWith('natal.places')), 'a 3-hour window is wider than 20 minutes');
  const moon = facts.find((f) => f.id === 'natal.hd.personality.moon');
  assert.equal(moon.sensitivity, 'timeSensitive');
  assert.equal(typeof moon.value.line, 'number', 'approximate: the Moon line is given per sample, with candidates');
  assert.ok(e.uncertainty.omitted.includes('natal.tropical.houses'));
  assert.equal(e.uncertainty.counts.omitted, 42);
});

test('approximate, 20-minute window: Places lines are a band', () => {
  const b = byId('approx-london-20m');
  const facts = factsIn(envelope(b, { kind: 'chart', system: 'places', detail: 'full' }));
  assert.equal(facts.length, 40);
  for (const f of facts) {
    assert.equal(f.sensitivity, 'timeSensitive');
    assert.equal(f.value.bandDeg.length, 2);
    assert.ok(f.value.bandDeg[0] > 2 && f.value.bandDeg[0] < 3 && f.value.bandDeg[1] < -2, '10 minutes of time is about 2.5° of longitude, either way');
  }
});

test('exact time: everything computed; Variable always time-sensitive; ±15 minutes flags what would flip', () => {
  for (const b of tagged('exact')) {
    const facts = factsIn(allKinds(b, { detail: 'full' }));
    const idsSeen = new Set(facts.map((f) => f.id));
    for (const id of ANGLE_IDS) assert.ok(idsSeen.has(id), `${b.id}: ${id}`);
    assert.equal(facts.filter((f) => f.id.startsWith('natal.places')).length >= 40, true);
    assert.equal(facts.find((f) => f.id === 'natal.hd.variable').sensitivity, 'timeSensitive');
    for (const f of facts) assert.notEqual(f.value, null, `${b.id} ${f.id}: an exact time always has a value`);
    const e = envelope(b);
    assert.equal(e.uncertainty.counts.omitted, 0);
    assert.equal(e.uncertainty.birthTime.samples, 3);
  }
});

test('no birth place: angles and houses are omitted and the reason is the place', () => {
  const e = envelope(byId('unknown-no-place'));
  assert.ok(e.uncertainty.notes.some((n) => /no birth place was given/.test(n)));
  assert.ok(e.uncertainty.notes.some((n) => /UTC was assumed/.test(n)));
  assert.equal(e.provenance.houseSystem, null);
  const exactNoPlace = envelope({ id: 'x', now: '2026-12-16T09:00:00Z', person: { date: '1990-06-15', time: exact('14:30'), utcOffset: -4 } }, { kind: 'chart', system: 'tropical' });
  assert.ok(!exactNoPlace.data.facts.some((f) => /ascendant|houses|midheaven/.test(f.id)), 'an exact time without a place still has no rising sign');
});

test('every fact carries a sensitivity, and the counts add up', () => {
  for (const b of BIRTHS) {
    const charts = SYSTEMS.map((system) => envelope(b, { kind: 'chart', system, detail: 'full' }));
    const facts = charts.flatMap((e) => e.data.facts);
    for (const f of facts) assert.ok(['invariant', 'timeSensitive'].includes(f.sensitivity), `${b.id} ${f.id}`);
    const u = charts[0].uncertainty;
    assert.equal(u.counts.invariant, facts.filter((f) => f.sensitivity === 'invariant').length, b.id);
    assert.equal(u.counts.timeSensitive, facts.filter((f) => f.sensitivity === 'timeSensitive').length, b.id);
    assert.ok(u.notes.length >= 1 && typeof u.brief === 'string');
  }
});

// ---- timing under uncertainty ------------------------------------------------------------------

const ch = (editorialId, start, end, peaks, extra = {}) => ({ editorialId, kind: 'transit', point: editorialId.split('.').pop(), start, end, peaks, weight: 0.9, cause: 'sky.saturn', ...extra });

test('timing samples: a chapter exists only if present at all three; dates are the widest, peaks from the midpoint', () => {
  const start = [ch('transit.saturn.square.sun', '2026-10-01', '2027-03-01', ['2027-01-10'])];
  const mid = [ch('transit.saturn.square.sun', '2026-10-03', '2027-03-05', ['2027-01-14']), ch('transit.saturn.trine.venus', '2026-11-01', '2026-12-01', ['2026-11-15'])];
  const end = [ch('transit.saturn.square.sun', '2026-10-06', '2027-03-09', ['2027-01-18'])];
  const out = mergeChapterSamples([start, mid, end], { certainty: 'approximate', anglesOmitted: false });
  assert.equal(out.length, 1, 'the trine is missing at two samples, so it is not a chapter');
  assert.deepEqual([out[0].start, out[0].end, out[0].peaks], ['2026-10-01', '2027-03-09', ['2027-01-14']]);
  assert.equal(out[0].dateSpreadDays, 8);
  assert.equal(out[0].datePrecision, 'approx');
  assert.equal(out[0].sensitivity, 'timeSensitive');
  assert.deepEqual(out[0].certain, [{ start: '2026-10-06', end: '2027-03-01' }], 'eligible for Right Now only where all three agree');
});

test('timing samples: precision bands, the Moon, angles and period chapters', () => {
  assert.deepEqual([0, 3, 4, 14, 15].map(datePrecision), ['day', 'day', 'approx', 'approx', 'month']);
  const three = (id, shift, extra) => [0, 1, 2].map((i) => [ch(id, `2026-10-${String(1 + i * shift).padStart(2, '0')}`, `2027-01-${String(1 + i * shift).padStart(2, '0')}`, ['2026-11-20'], extra)]);
  const merge = (samples, certainty, anglesOmitted = false) => mergeChapterSamples(samples, { certainty, anglesOmitted });

  const wide = merge(three('transit.saturn.square.sun', 10), 'approximate')[0];
  assert.equal(wide.datePrecision, 'month');
  assert.deepEqual(wide.peaks, [], 'month precision shows no peaks');

  assert.equal(merge(three('transit.saturn.square.moon', 1), 'unknown').length, 0, 'unknown: never a chapter to the Moon');
  assert.equal(merge(three('transit.saturn.square.moon', 10), 'approximate').length, 0, 'approximate: only if the spread is 14 days or less');
  assert.equal(merge(three('transit.saturn.square.moon', 5), 'approximate').length, 1);
  assert.equal(merge(three('transit.saturn.square.ascendant', 1), 'approximate', true).length, 0, 'no chapter to an omitted angle');
  assert.equal(merge(three('transit.saturn.square.ascendant', 10), 'approximate').length, 0);
  assert.equal(merge(three('dasha.saturn', 10, { kind: 'period', cause: 'period.vimshottari' }), 'approximate').length, 0, 'period chapters need a spread of 14 days or less');
  assert.equal(merge(three('dasha.saturn', 2, { kind: 'period', cause: 'period.vimshottari' }), 'approximate').length, 1);
  assert.equal(merge([[ch('transit.saturn.square.moon', '2026-10-01', '2027-01-01', ['2026-11-20'])]], 'exact').length, 1, 'exact: one sample, everything kept');
});

test('fixtures: chapter dates carry their precision, and the Era is left out when the lord cannot be stated', () => {
  const denver = envelope(byId('approx-denver-3h'));
  const lead = denver.data.chapters[0];
  assert.equal(lead.editorialId, 'transit.pluto.square.mercury');
  assert.equal(lead.datePrecision, 'approx');
  assert.ok(lead.dateSpreadDays > 3 && lead.dateSpreadDays <= 14);
  assert.equal(lead.sensitivity, 'timeSensitive');
  assert.ok(lead.certain.length >= 1 && lead.certain.every((s) => s.start >= lead.start && s.end <= lead.end));

  const mumbai = envelope(byId('unknown-mumbai'), { kind: 'timing', scan: 'hero' });
  assert.equal(mumbai.data.era, null);
  assert.ok(mumbai.uncertainty.omitted.includes('dasha'));
  assert.ok(mumbai.uncertainty.notes.some((n) => /period lord is left out/.test(n)));

  const tokyo = envelope(byId('approx-tokyo-midnight'), { kind: 'timing', scan: 'hero' });
  assert.ok(tokyo.data.era === null || tokyo.data.era.mahadasha.start === null || tokyo.data.era.mahadasha.sensitivity === 'invariant');
});

test('a Bond says whose birth time limits it, and takes the weaker sensitivity', () => {
  const partner = byId('exact-nyc'), parent = byId('unknown-mumbai'), cofounder = byId('approx-denver-3h');
  const withParent = bond(partner, parent);
  const [la, lb] = withParent.data.limits;
  assert.equal(la.certainty, 'exact'); assert.deepEqual(la.fields, []);
  assert.equal(lb.certainty, 'unknown');
  assert.match(lb.note, /Sam Deshmukh's birth time is unknown\. Left out for Sam Deshmukh: rising sign and Midheaven; houses/);
  assert.ok(lb.fields.includes('structure.channels'));
  assert.equal(withParent.uncertainty.length, 2);
  assert.equal(withParent.uncertainty[1].birthTime.certainty, 'unknown');
  for (const s of withParent.data.structure.synastry) assert.notEqual(s.b, 'moon', "the parent's Moon moves 13° in a day: no aspect to it can be stated");

  const withCofounder = bond(partner, cofounder);
  const sensitive = withCofounder.data.structure.channels.filter((c) => c.sensitivity === 'timeSensitive');
  for (const c of sensitive) assert.ok(c.alternatives.length >= 1);
  assert.equal(withCofounder.data.limits[1].certainty, 'approximate');
});
