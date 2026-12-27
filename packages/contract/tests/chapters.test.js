// Chapter selection and never-double-count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WEIGHTS, RULES, PERIOD_CAUSE, classifyArc, chaptersFromArcs, chaptersFromPeriods, phaseOn, scoreOn, peakScore,
  selectRightNow, activeCausesOn, topChapters, timingOn, findBannedWords, limits
} from '../index.js';
import { BIRTHS, byId, envelope, tagged, CORPUS } from './helpers/fixtures.js';

const arc = (transitPlanet, aspect, natalPoint, startDate, endDate, exactDates = [], peakDate = startDate) =>
  ({ transitPlanet, aspect, natalPoint, startDate: `${startDate}T12:00:00.000Z`, endDate: `${endDate}T12:00:00.000Z`, exactDates: exactDates.map((d) => `${d}T12:00:00.000Z`), peakDate: `${peakDate}T12:00:00.000Z` });

test('weights: B × P × A from the fixed table; cycles take the 1.2 boost', () => {
  assert.equal(classifyArc(arc('saturn', 'square', 'sun', '2026-01-01', '2026-02-01')).weight, 0.9);
  assert.equal(classifyArc(arc('saturn', 'conjunction', 'sun', '2026-01-01', '2026-02-01')).weight, 1.0);
  assert.equal(classifyArc(arc('jupiter', 'trine', 'mercury', '2026-01-01', '2026-02-01')).weight, 0.294);
  assert.equal(classifyArc(arc('uranus', 'opposition', 'ascendant', '2026-01-01', '2026-02-01')).weight, 0.729);
  const ret = classifyArc(arc('saturn', 'conjunction', 'saturn', '2026-01-01', '2026-02-01'));
  assert.deepEqual([ret.kind, ret.weight], ['cycle', 1.2]);
  assert.equal(classifyArc(arc('northNode', 'opposition', 'northNode', '2026-01-01', '2026-02-01')).weight, 0.84);
  assert.equal(classifyArc(arc('jupiter', 'square', 'jupiter', '2026-01-01', '2026-02-01')), null, 'a self-aspect that is not a listed cycle is dropped');
  assert.equal(classifyArc(arc('mars', 'square', 'sun', '2026-01-01', '2026-02-01')), null, 'fast bodies make no chapters');
  assert.equal(classifyArc(arc('saturn', 'square', 'uranus', '2026-01-01', '2026-02-01')), null, 'outer birth points are not in the table');
  assert.equal(classifyArc(arc('saturn', 'quincunx', 'sun', '2026-01-01', '2026-02-01')), null);
  assert.equal(limits.CHAPTER_THRESHOLD, 0.45);
});

test('retrograde passes closer than 45 days are one chapter with every exact date as a peak', () => {
  const out = chaptersFromArcs([
    arc('saturn', 'square', 'sun', '2026-03-01', '2026-04-20', ['2026-04-01']),
    arc('saturn', 'square', 'sun', '2026-05-30', '2026-08-01', ['2026-07-01']),          // 40 days after the first ends
    arc('saturn', 'square', 'sun', '2026-09-20', '2026-11-01', [], '2026-10-10'),        // 50 days later: its own chapter
    arc('saturn', 'trine', 'venus', '2026-03-05', '2026-04-01', ['2026-03-20'])
  ]);
  const sq = out.filter((c) => c.editorialId === 'transit.saturn.square.sun');
  assert.equal(sq.length, 2);
  assert.deepEqual([sq[0].start, sq[0].end, sq[0].peaks], ['2026-03-01', '2026-08-01', ['2026-04-01', '2026-07-01']]);
  assert.deepEqual(sq[1].peaks, ['2026-10-10'], 'an arc that never becomes exact peaks at its closest approach');
  assert.equal(sq[0].cause, 'sky.saturn');
  assert.equal(out.length, 3);
});

test('fixtures with retrograde loops have multi-peak chapters', () => {
  for (const b of tagged('retrograde-passes')) {
    const t = envelope(b, { kind: 'timing', detail: 'full' });
    assert.ok(t.data.chapters.some((c) => c.peaks.length >= 2), b.id);
  }
});

test('period chapters: 30 days either side; a major-period change is not also counted as a sub-period change', () => {
  const out = chaptersFromPeriods([
    { level: 'mahadasha', date: '2027-01-31T10:00:00.000Z', fromLord: 'Saturn', toLord: 'Mercury' },
    { level: 'antardasha', date: '2027-01-31T10:00:00.000Z', fromLord: 'Jupiter', toLord: 'Mercury', mahadashaLord: 'Mercury' },
    { level: 'antardasha', date: '2026-06-10T10:00:00.000Z', fromLord: 'Rahu', toLord: 'Jupiter', mahadashaLord: 'Saturn' },
    { level: 'pratyantardasha', date: '2026-07-10T10:00:00.000Z', fromLord: 'Rahu', toLord: 'Jupiter' }
  ]);
  assert.equal(out.length, 2);
  assert.deepEqual([out[0].editorialId, out[0].start, out[0].end, out[0].peaks, out[0].weight], ['dasha.mercury', '2027-01-01', '2027-03-02', ['2027-01-31'], 0.85]);
  assert.deepEqual([out[1].editorialId, out[1].weight, out[1].cause], ['dasha.saturn.jupiter', 0.6, PERIOD_CAUSE]);
});

const C = (over) => ({ id: 'ch:x', weight: 0.9, start: '2026-06-01', end: '2026-12-01', peaks: ['2026-09-01'], cause: 'sky.saturn', ...over });

test('phase and score: peak ±14 days is 1.0, approaching and integrating 0.8, starting within 30 days 0.5, otherwise 0', () => {
  const c = C();
  const at = (d) => [phaseOn(c, d), scoreOn(c, d)];
  assert.deepEqual(at('2026-04-30'), ['upcoming', 0]);
  assert.deepEqual(at('2026-05-02'), ['upcoming', 0.45]);
  assert.deepEqual(at('2026-06-01'), ['approaching', 0.72]);
  assert.deepEqual(at('2026-08-17'), ['approaching', 0.72]);
  assert.deepEqual(at('2026-08-18'), ['peak', 0.9]);
  assert.deepEqual(at('2026-09-15'), ['peak', 0.9]);
  assert.deepEqual(at('2026-09-16'), ['integrating', 0.72]);
  assert.deepEqual(at('2026-12-02'), ['past', 0]);
  assert.equal(peakScore(c), 0.9);
  const noPeaks = C({ peaks: [] });
  assert.equal(phaseOn(noPeaks, '2026-07-01'), 'approaching');
  assert.equal(phaseOn(noPeaks, '2026-11-01'), 'integrating');
  assert.equal(peakScore(noPeaks), 0.72, 'month-precise dates never reach the peak multiplier');
});

test('Right Now is the highest score at or above 0.45; ties break on id; Quiet Sky is never padded', () => {
  const strong = C({ id: 'ch:b' }), tie = C({ id: 'ch:a' }), weak = C({ id: 'ch:w', weight: 0.5 });
  assert.deepEqual(selectRightNow([strong, tie, weak], '2026-09-01'), { chapterId: 'ch:a' });
  assert.deepEqual(selectRightNow([weak], '2026-07-01'), { quietSky: true, next: null }, '0.5 × 0.8 = 0.40: under the line, and nothing weaker is shown');
  assert.deepEqual(selectRightNow([weak], '2026-09-01'), { chapterId: 'ch:w' }, 'at its peak the same chapter is 0.50');
  const later = C({ id: 'ch:later', start: '2027-02-01', end: '2027-05-01', peaks: ['2027-03-01'] });
  const laterWeak = C({ id: 'ch:lw', weight: 0.4, start: '2027-01-01', end: '2027-02-01', peaks: ['2027-01-15'] });
  assert.deepEqual(selectRightNow([later, laterWeak], '2026-12-16'), { quietSky: true, next: { chapterId: 'ch:later', start: '2027-02-01' } },
    'next skips a chapter that never reaches the line');
  const unsure = C({ id: 'ch:u', certain: [{ start: '2026-09-10', end: '2026-11-01' }] });
  assert.equal(selectRightNow([unsure], '2026-09-01').quietSky, true, 'not active at every birth-time sample, so not eligible');
  assert.deepEqual(selectRightNow([unsure], '2026-09-10'), { chapterId: 'ch:u' });
  assert.equal(selectRightNow([C({ certain: [] })], '2026-09-01').quietSky, true);
});

test('fixtures: Right Now or Quiet Sky follows the rule on every birth', () => {
  for (const b of BIRTHS) {
    const t = envelope(b, { kind: 'timing', scan: 'hero', detail: 'full' });
    const { rightNow, chapters } = t.data;
    const live = chapters.filter((c) => c.certain.some((s) => s.start <= t.asOf && t.asOf <= s.end) && c.score >= 0.45);
    if (rightNow.quietSky) {
      assert.equal(live.length, 0, `${b.id}: Quiet Sky only when nothing reaches the line`);
      assert.ok(b.tags.includes('quiet-sky'), `${b.id} is tagged quiet-sky`);
      assert.equal(rightNow.natalInsight, 'natal.hd.type');
      if (b.tags.includes('quiet-sky-next')) {
        const n = chapters.find((c) => c.id === rightNow.next.chapterId);
        assert.ok(n.start > t.asOf && rightNow.next.start === n.start);
      }
    } else {
      assert.ok(!b.tags.includes('quiet-sky'), b.id);
      const best = Math.max(...live.map((c) => c.score));
      assert.equal(chapters.find((c) => c.id === rightNow.chapterId).score, best, `${b.id}: the lead has the highest score`);
    }
    for (const c of chapters) {
      assert.equal(c.score, scoreOn(c, t.asOf), `${b.id} ${c.id}: the score can be recomputed from the chapter's own fields`);
      assert.equal(c.phase, phaseOn(c, t.asOf));
    }
  }
  assert.equal(tagged('quiet-sky').length, 4);
});

test('Quiet Sky lead insight falls through HD type → Sun sign → Moon nakshatra by what the corpus has approved', () => {
  const b = byId('exact-nyc');
  const only = (...okIds) => ({ version: 'editorial@t', entries: Object.fromEntries(okIds.map((id) => [id, { id, status: 'approved' }])) });
  const sun = envelope(b, { detail: 'standard' }).data.systems.tropical.find((f) => f.id === 'natal.tropical.sun');
  assert.equal(envelope(b, { corpus: only(sun.editorialId) }).data.rightNow.natalInsight, 'natal.tropical.sun');
  assert.equal(envelope(b, { corpus: CORPUS }).data.rightNow.natalInsight, 'natal.hd.type');
  const unknown = envelope(byId('unknown-no-place'));
  assert.equal(unknown.data.rightNow.natalInsight, 'natal.hd.type', 'this birth keeps one type at every hour of the day');
});

// ---- never double-count --------------------------------------------------------------------------

test('never double-count: lenses and related facts add nothing to a score', () => {
  for (const b of BIRTHS) {
    const t = envelope(b, { kind: 'timing', detail: 'full' });
    for (const c of t.data.chapters) {
      const expected = Math.round(c.weight * ({ peak: 1, approaching: 0.8, integrating: 0.8 }[c.phase] ?? (c.score > 0 ? 0.5 : 0)) * 100) / 100;
      assert.equal(c.score, expected, `${b.id} ${c.id}: score is weight × phase and nothing else`);
      assert.ok(c.score <= 1.2 + 1e-9, 'no score exceeds the largest single weight');
      for (const l of c.lenses) {
        assert.deepEqual(Object.keys(l).filter((k) => !['system', 'factId', 'date', 'label', 'orbDeg', 'applying'].includes(k)), [], 'a lens has no weight, score or dates of its own');
        assert.ok(l.date >= c.start && l.date <= c.end, 'a lens describes a day inside its own chapter');
      }
      assert.ok(!c.related.includes(c.id));
    }
  }
});

test('never double-count: Human Design never ranks; it appears only as a lens or a related fact', () => {
  for (const b of BIRTHS) {
    const t = envelope(b, { kind: 'timing', detail: 'full' });
    for (const c of t.data.chapters) {
      assert.ok(['transit', 'cycle', 'period'].includes(c.kind));
      assert.ok(!/^(hd|natal\.hd|sky)\./.test(c.editorialId), `${b.id}: ${c.editorialId} is not a chapter`);
      if (c.kind !== 'period') {
        assert.deepEqual(c.lenses.map((l) => l.system), ['tropical', 'vedic', 'hd'], 'tropical leads; the others restate');
      } else assert.deepEqual(c.lenses.map((l) => l.system), ['vedic']);
    }
    assert.ok(t.data.weather.every((w) => w.system === 'hd' && w.score === undefined));
  }
});

test('never double-count: activeCauses counts distinct causes, and related lists same-cause events apart', () => {
  const a = C({ id: 'ch:a' }), b = C({ id: 'ch:b', weight: 0.8 }), p = C({ id: 'ch:p', cause: PERIOD_CAUSE }), off = C({ id: 'ch:off', cause: 'sky.pluto', start: '2027-01-01', end: '2027-02-01' });
  assert.deepEqual(activeCausesOn([a, b], '2026-09-01'), ['sky.saturn'], 'two chapters from Saturn are one cause');
  assert.deepEqual(activeCausesOn([a, b, p, off], '2026-09-01'), [PERIOD_CAUSE, 'sky.saturn']);

  let sawShared = false;
  for (const fx of BIRTHS) {
    const t = envelope(fx, { kind: 'timing', detail: 'full' });
    const { chapters, activeCauses } = t.data;
    const active = chapters.filter((c) => c.start <= t.asOf && t.asOf <= c.end);
    assert.deepEqual(activeCauses, [...new Set(active.map((c) => c.cause))].sort(), fx.id);
    assert.ok(activeCauses.length <= active.length);
    if (activeCauses.length < active.length) sawShared = true;
    const byIdMap = new Map(chapters.map((c) => [c.id, c]));
    for (const c of chapters) for (const r of c.related) {
      const other = byIdMap.get(r);
      if (other) assert.equal(other.cause, c.cause, `${fx.id}: a related chapter shares the cause`);
      else assert.ok(t.data.weather.some((w) => w.id === r && w.value.transitBody === c.editorialId.split('.')[1]), `${fx.id}: or is today's channel from the same body`);
    }
  }
  assert.ok(sawShared, 'at least one fixture has two active chapters from one body, counted once');
});

test('the rules travel with every profile and timing response, in plain words', () => {
  assert.equal(RULES.length, 8);
  assert.deepEqual(findBannedWords(RULES.join(' ')), []);
  assert.deepEqual(findBannedWords('The systems agree and this alignment confirms a Convergence.'), ['agree', 'alignment', 'confirms', 'convergence']);
  for (const b of BIRTHS) {
    for (const e of [envelope(b), envelope(b, { kind: 'timing', scan: 'hero' })]) {
      assert.deepEqual(e.data.rules, [...RULES]);
      const labels = (e.data.chapters ?? []).flatMap((c) => c.lenses.map((l) => l.label)).join(' ');
      assert.deepEqual(findBannedWords(labels), [], b.id);
    }
  }
});

test('profile shows at most three chapters, lead first; topChapters leaves out zero scores', () => {
  for (const b of BIRTHS) {
    const e = envelope(b);
    assert.ok(e.data.chapters.length <= 3);
    if (e.data.rightNow.chapterId) assert.equal(e.data.chapters[0].id, e.data.rightNow.chapterId);
    assert.equal(new Set(e.data.chapters.map((c) => c.id)).size, e.data.chapters.length);
  }
  const past = C({ id: 'ch:past', start: '2025-01-01', end: '2025-02-01', peaks: ['2025-01-15'] });
  assert.deepEqual(topChapters([past, C({ id: 'ch:z' }), C({ id: 'ch:y', weight: 1 })], '2026-09-01').map((c) => c.id), ['ch:y', 'ch:z']);
});

test('Time Travel: timingOn re-reads computed timing on another date and matches a fresh build for that date', () => {
  const b = byId('exact-tromso');
  const base = envelope(b, { kind: 'timing', detail: 'full' });
  const then = '2027-06-01';
  const moved = timingOn(base.data, then);
  const fresh = envelope(b, { kind: 'timing', detail: 'full', asOf: then });   // its own ±366-day scan around the new date
  const freshById = new Map(fresh.data.chapters.map((c) => [c.id, c]));
  const shared = moved.chapters.filter((c) => freshById.has(c.id));
  assert.ok(shared.length >= 20, 'the two scans overlap by a year');
  for (const c of shared) assert.deepEqual([c.id, c.phase, c.score], [c.id, freshById.get(c.id).phase, freshById.get(c.id).score]);
  assert.deepEqual(moved.rightNow, fresh.data.rightNow);
  assert.deepEqual(moved.activeCauses, fresh.data.activeCauses);
  assert.notDeepEqual(moved.rightNow, base.data.rightNow, 'six months on, the lead chapter is a different one');
  assert.throws(() => timingOn(base.data, '2029-01-01'), RangeError);
  assert.equal(WEIGHTS.phase.upcomingSoon, 0.5);
});
