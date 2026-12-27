// The envelope on all ten fixture births: shape, provenance, determinism, ids, editorial,
// privacy options, paging, size and speed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEnvelope, computePerson, CONTRACT, CONTRACT_VERSION, ENGINE, SYSTEMS, CHORD_BODIES, NO_CORPUS, subjectRef, normalizePerson,
  isCalcId, limits, carriesBirthDetails, decodeShareUrl
} from '../index.js';
import { BIRTHS, byId, envelope, allKinds, factsIn, CORPUS } from './helpers/fixtures.js';

const fresh = (b, o = {}) => buildEnvelope({ kind: 'profile', person: b.person, now: b.now, ...o });
const tokens = (e) => Math.ceil(JSON.stringify(e).length / 4);

test('ten fixtures cover exact, approximate and unknown times, both hemispheres, high latitude and odd time zones', () => {
  assert.equal(BIRTHS.length, 10);
  assert.equal(new Set(BIRTHS.map((b) => b.id)).size, 10);
  for (const tag of ['exact', 'approximate', 'unknown', 'southern', 'high-latitude', 'wraps-midnight', 'no-place', 'half-hour-offset', 'dst-overlap', 'quiet-sky', 'retrograde-passes']) {
    assert.ok(BIRTHS.some((b) => b.tags.includes(tag)), tag);
  }
});

test('every kind of envelope, for every fixture, has the documented shape and full provenance', () => {
  for (const b of BIRTHS) {
    for (const e of allKinds(b)) {
      assert.deepEqual(Object.keys(e).filter((k) => k !== 'page' && k !== 'attribution'),
        ['contract', 'kind', 'id', 'generatedAt', 'asOf', 'provenance', 'subject', 'frames', 'uncertainty', 'data', 'editorial', 'links']);
      assert.equal(e.contract, CONTRACT);
      assert.match(e.id, /^calc_[a-z2-7]{16}$/);
      assert.equal(e.generatedAt, new Date(b.now).toISOString());
      assert.equal(e.asOf, b.now.slice(0, 10));
      assert.deepEqual(e.provenance, {
        engine: ENGINE, ephemeris: 'astronomy-engine (VSOP87)', contract: CONTRACT_VERSION, corpus: NO_CORPUS,
        nodeType: 'true', designSolarArc: 88, houseSystem: e.provenance.houseSystem
      });
      assert.ok([null, 'whole-sign'].includes(e.provenance.houseSystem));
      assert.equal(e.subject.ref, subjectRef(normalizePerson(b.person)));
      assert.deepEqual(Object.keys(e.frames), SYSTEMS);
      assert.equal(e.frames.vedic.ayanamsa, 'lahiri');
      assert.ok(e.frames.vedic.offsetDeg > 22 && e.frames.vedic.offsetDeg < 25);
      assert.equal(e.frames.hd.designInstant, 'tropical-88deg-solar-arc');
      assert.deepEqual(e.editorial, {}, 'no corpus given: no editorial, never invented');
      for (const f of factsIn(e)) {
        assert.equal(f.layer, 'fact');
        assert.ok(f.label && f.system && isCalcId(f.id));
      }
    }
  }
});

test('every envelope is plain JSON: a round trip changes nothing (no Infinity, NaN, undefined or Date)', () => {
  for (const b of BIRTHS) {
    for (const e of [...allKinds(b, { detail: 'full' }), envelope(b, { kind: 'timing', detail: 'full' })]) {
      assert.deepEqual(JSON.parse(JSON.stringify(e)), e, `${b.id} ${e.kind}`);
    }
  }
});

test('deterministic: the same input gives the same bytes; the clock only sets generatedAt', () => {
  for (const b of BIRTHS) {
    for (const o of [{}, { kind: 'timing', scan: 'hero', detail: 'full' }, { kind: 'chart', system: 'vedic', detail: 'full' }]) {
      const one = JSON.stringify(fresh(b, o)), two = JSON.stringify(fresh(b, o));
      assert.equal(one, two, `${b.id} ${JSON.stringify(o)}`);
    }
    const later = fresh(b, { now: b.now.replace('T09:00', 'T21:37') });
    const base = envelope(b);
    assert.notEqual(later.generatedAt, base.generatedAt);
    assert.deepEqual({ ...later, generatedAt: null }, { ...base, generatedAt: null }, `${b.id}: nothing else moves within the day`);
  }
});

test('now is required and nothing falls back to the system clock', () => {
  const b = BIRTHS[0];
  assert.throws(() => buildEnvelope({ kind: 'profile', person: b.person }), TypeError);
  assert.throws(() => buildEnvelope({ kind: 'profile', person: b.person, now: 'yesterday' }), /`now` is required/);
  assert.throws(() => computePerson(b.person, { timing: 'hero' }), TypeError);
  const realNow = Date.now;
  Date.now = () => { throw new Error('the contract read the clock'); };
  try { fresh(b); fresh(b, { kind: 'timing' }); } finally { Date.now = realNow; }
  assert.equal(fresh(b, { now: Date.parse(b.now) }).id, envelope(b).id, 'ms, ISO string and Date are the same instant');
  assert.equal(fresh(b, { now: new Date(b.now) }).id, envelope(b).id);
});

test('the id names the calculation: same at every detail level and for any name; different when the calculation differs', () => {
  const b = byId('exact-sydney');
  const id = envelope(b).id;
  assert.equal(envelope(b, { detail: 'full' }).id, id);
  assert.equal(envelope(b, { corpus: CORPUS }).id === id, false, 'the corpus version is provenance, so it is part of the id');
  assert.equal(fresh({ ...b, person: { ...b.person, name: 'Someone Else', place: 'Elsewhere' } }).id, id, 'names and place labels are not the calculation');
  assert.equal(fresh(b, { neutralNames: true, includeBirth: false }).id, id);
  const others = [
    fresh(b, { asOf: '2026-12-17' }), fresh(b, { houseSystem: 'placidus' }), fresh(b, { compare: 'lahiri' }),
    fresh({ ...b, person: { ...b.person, time: { certainty: 'exact', time: '06:21' } } }),
    envelope(b, { kind: 'chart', system: 'hd' }), envelope(b, { kind: 'chart', system: 'gk' }),
    envelope(b, { kind: 'chord', body: 'moon' }), envelope(b, { kind: 'chord', body: 'sun' }), envelope(b, { kind: 'timing' }), envelope(b, { kind: 'timing', scan: 'hero' })
  ].map((e) => e.id);
  assert.equal(new Set([id, ...others]).size, others.length + 1);
  assert.equal(new Set(BIRTHS.map((x) => envelope(x).id)).size, 10);
});

test('asOf: any day within 366 days of now, and no further', () => {
  const b = byId('exact-nyc');
  assert.equal(fresh(b, { asOf: '2027-12-17' }).asOf, '2027-12-17');
  assert.equal(fresh(b, { asOf: '2025-12-15' }).asOf, '2025-12-15');
  assert.throws(() => fresh(b, { asOf: '2027-12-18' }), RangeError);
  assert.throws(() => fresh(b, { asOf: '16/12/2026' }), RangeError);
  assert.equal(limits.TIME_TRAVEL_DAYS, 366);
});

test('bad requests are refused with a reason', () => {
  const b = byId('exact-nyc');
  assert.throws(() => fresh(b, { kind: 'bond' }), /buildBondEnvelope/);
  assert.throws(() => fresh(b, { kind: 'chart', system: 'numerology' }), RangeError);
  assert.throws(() => fresh(b, { kind: 'chord', body: 'chiron' }), RangeError);
  assert.throws(() => fresh(b, { detail: 'everything' }), RangeError);
  assert.throws(() => fresh(b, { houseSystem: 'koch' }), RangeError);
  assert.throws(() => fresh(b, { kind: 'timing', cursor: 'page-2' }), RangeError);
  assert.throws(() => fresh(b, { compare: 'tropical' }), RangeError);
});

test('profile: summary carries the lead facts of each system; standard carries them all', () => {
  const b = byId('exact-nyc');
  const s = envelope(b).data.systems, full = envelope(b, { detail: 'standard' }).data.systems;
  assert.deepEqual(s.hd.map((f) => f.id), ['natal.hd.type', 'natal.hd.strategy', 'natal.hd.authority', 'natal.hd.profile']);
  assert.deepEqual(s.gk.map((f) => f.id), ['natal.gk.life-work', 'natal.gk.evolution', 'natal.gk.radiance', 'natal.gk.purpose']);
  assert.ok(s.gk.every((f) => f.value?.spectrum?.shadow && f.value?.spectrum?.gift && f.value?.spectrum?.siddhi), 'summary GK carries 3-word spectrum');
  assert.ok(envelope(b).attribution?.geneKeys?.text, 'summary profile carries Gene Keys attribution');
  assert.deepEqual(s.tropical.map((f) => f.id), ['natal.tropical.sun', 'natal.tropical.moon', 'natal.tropical.ascendant']);
  assert.deepEqual(s.vedic.map((f) => f.id.split('.').slice(0, 2).join('.')), ['natal.vedic', 'natal.vedic', 'dasha.' + s.vedic[2].lord]);
  assert.equal(s.places.length, 3);
  assert.ok(full.hd.length > 30 && full.tropical.length >= 13 && full.places.length === 40);
  assert.equal(s.tropical[0].value.longitude, undefined, 'summary drops the finer detail');
  assert.equal(typeof full.tropical[0].value.longitude, 'number');
  assert.equal(envelope(b).data.chapters.every((c) => c.lenses.length === 1), true, 'and keeps only the lead lens');
});

test('chord: one body in every notation, with what differs said plainly', () => {
  for (const b of BIRTHS) {
    for (const body of CHORD_BODIES) {
      const e = envelope(b, { kind: 'chord', body });
      assert.deepEqual(e.data.notations.map((n) => n.system), ['tropical', 'vedic', 'hd', 'gk', 'places']);
      for (const n of e.data.notations) assert.ok(n.fact || n.note, `${b.id} ${body} ${n.system}: a missing notation says why`);
    }
  }
  const saturn = envelope(byId('exact-tromso'), { kind: 'chord', body: 'saturn' }).data;
  assert.equal(saturn.notations[0].fact.value.sign, 'Sagittarius');
  assert.equal(saturn.notations[1].fact.value.westernName, 'Scorpio');
  assert.match(saturn.differs[0], /^Tropical Sagittarius and sidereal Scorpio \(Vrishchika\) differ because they measure from different starting points, 23\.661° apart at birth/);
  const sun = envelope(byId('exact-nyc'), { kind: 'chord', body: 'sun' }).data;
  assert.equal(sun.notations[3].fact.id, 'natal.gk.life-work');
  assert.deepEqual(sun.differs, [], 'a Sun at 24° Gemini is 0° Gemini sidereally: same sign, nothing to explain');
  const uranus = envelope(byId('exact-nyc'), { kind: 'chord', body: 'uranus' }).data;
  assert.equal(uranus.notations[1].fact, null);
  assert.match(uranus.notations[1].note, /Uranus has no place in this chart/);
  const unknown = envelope(byId('unknown-mumbai'), { kind: 'chord', body: 'sun' }).data;
  assert.equal(unknown.tropicalLongitude, null, 'no longitude without a birth time');
  assert.match(unknown.notations[4].note, /left out/);
});

test('sidereal comparison: off by default, labelled when asked for, never a silent swap', () => {
  const b = byId('exact-nyc');
  const plain = envelope(b, { kind: 'chart', system: 'hd', detail: 'standard' });
  assert.equal(plain.data.compare, undefined);
  const cmp = envelope(b, { kind: 'chart', system: 'hd', detail: 'standard', compare: 'lahiri' });
  assert.deepEqual(cmp.data.facts, plain.data.facts, 'the tropical chart is unchanged');
  assert.equal(cmp.frames.hd.zodiac, 'tropical');
  assert.equal(cmp.data.compare.frame.ayanamsa, 'lahiri');
  assert.equal(cmp.data.compare.frame.zodiac, 'sidereal');
  assert.notDeepEqual(cmp.data.compare.facts.find((f) => f.id === 'natal.hd.personality.sun').value, plain.data.facts.find((f) => f.id === 'natal.hd.personality.sun').value);
  assert.match(cmp.links.json, /frame=lahiri/);
  assert.equal(envelope(b, { kind: 'chart', system: 'tropical', compare: 'lahiri' }).data.compare, undefined, 'only HD and Gene Keys have a comparison');
});

test('Placidus where it cannot be computed falls back to whole-sign and says so', () => {
  const tromso = envelope(byId('exact-tromso'), { kind: 'chart', system: 'tropical', houseSystem: 'placidus' });
  assert.equal(tromso.provenance.houseSystem, 'whole-sign');
  assert.ok(tromso.uncertainty.notes.some((n) => /Placidus houses cannot be computed at this latitude/.test(n)));
  assert.equal(envelope(byId('exact-nyc'), { kind: 'chart', system: 'tropical', houseSystem: 'placidus' }).provenance.houseSystem, 'placidus');
});

test('editorial: approved entries by calculation id, trimmed by detail, with the resolution path on each chapter', () => {
  const b = byId('exact-tromso');
  const s = envelope(b, { corpus: CORPUS }), std = envelope(b, { corpus: CORPUS, detail: 'standard' });
  assert.equal(std.provenance.corpus, 'editorial@test.0');
  assert.deepEqual(Object.values(s.editorial)[0], { id: 'natal.hd.type.generator' }, 'summary: ids only');
  const entry = std.editorial['natal.hd.type.generator'];
  assert.deepEqual(Object.keys(entry), ['id', 'headline', 'tension', 'question', 'tradition', 'layer', 'license']);
  assert.equal(entry.layer, 'tradition');
  const lead = std.data.chapters[0];
  assert.deepEqual(lead.resolved, ['cycle.neptune.square']);
  assert.ok(std.editorial['cycle.neptune.square'], 'the entry a chapter resolves to is in the record');
  for (const c of std.data.chapters) for (const r of c.resolved) assert.ok(std.editorial[r], r);

  const drafts = { version: 'editorial@drafts', entries: { 'cycle.neptune.square': { id: 'cycle.neptune.square', status: 'draft', headline: 'not yet' } } };
  const d = envelope(b, { corpus: drafts, detail: 'standard' });
  assert.deepEqual(d.editorial, {}, 'a draft never renders');
  assert.deepEqual(d.data.chapters[0].resolved, []);
});

test('names and birth details can be left out; private links carry only the person ref', () => {
  for (const b of BIRTHS) {
    const open = envelope(b);
    assert.equal(open.subject.birth.date, b.person.date);
    assert.equal(decodeShareUrl(open.links.json).person.date, b.person.date, 'the link reopens the same birth');
    const neutral = envelope(b, { neutralNames: true });
    assert.equal(neutral.subject.name, undefined);
    assert.ok(!/[?&]n=/.test(neutral.links.human) && /neutral=1/.test(neutral.links.human));
    const priv = envelope(b, { includeBirth: false, neutralNames: true });
    assert.deepEqual(priv.subject, { ref: open.subject.ref });
    for (const url of Object.values(priv.links)) assert.equal(carriesBirthDetails(url), false, url);
    const blob = JSON.stringify([priv.subject, priv.links]);
    assert.ok(!blob.includes(b.person.date));
    if (b.person.name) assert.ok(!JSON.stringify(priv).includes(b.person.name), `${b.id}: the name appears nowhere`);
  }
});

test('timing pages: 10, 25 or 100 chapters by detail, with a cursor that walks the whole list once', () => {
  const b = byId('exact-tromso');
  const seen = [];
  let cursor = null, pages = 0, total;
  do {
    const e = envelope(b, { kind: 'timing', cursor });
    assert.equal(e.page.limit, 10);
    total = e.page.total;
    seen.push(...e.data.chapters.map((c) => c.id));
    cursor = e.page.cursor; pages++;
  } while (cursor);
  assert.equal(seen.length, total);
  assert.equal(new Set(seen).size, total);
  assert.equal(pages, Math.ceil(total / 10));
  const all = envelope(b, { kind: 'timing', detail: 'full' });
  assert.deepEqual(all.data.chapters.map((c) => c.id), seen);
  assert.equal(all.page.cursor, null);
  assert.equal(envelope(b, { kind: 'timing', detail: 'standard' }).page.limit, 25);
  assert.deepEqual(all.data.range, { from: '2025-12-15', to: '2027-12-17' });
  assert.equal(envelope(b, { kind: 'timing', cursor: 'c10' }).id, envelope(b, { kind: 'timing' }).id, 'a page is the same calculation');
});

test('the hero scan and the full scan say the same thing about today', () => {
  for (const b of BIRTHS) {
    const hero = envelope(b, { kind: 'timing', scan: 'hero', detail: 'full' }).data;
    const full = envelope(b, { kind: 'timing', detail: 'full' }).data;
    assert.equal(hero.rightNow.quietSky ?? false, full.rightNow.quietSky ?? false, b.id);
    if (hero.rightNow.chapterId) {
      const h = hero.chapters.find((c) => c.id === hero.rightNow.chapterId), f = full.chapters.find((c) => c.id === full.rightNow.chapterId);
      assert.deepEqual([h.editorialId, h.score, h.phase], [f.editorialId, f.score, f.phase], b.id);
    }
    assert.deepEqual(hero.era, full.era, b.id);
    assert.deepEqual(hero.weather, full.weather, b.id);
  }
});

test('size: summary and standard profiles stay inside the measured ceilings', (t) => {
  // Provenance, five frames, uncertainty notes, three link URLs and the eight rules alone are about
  // 1,100 tokens, so the ceilings leave room for them.
  const rows = [];
  for (const b of BIRTHS) {
    const s = tokens(envelope(b)), std = tokens(envelope(b, { detail: 'standard' }));
    rows.push(`${b.id} ${s}/${std}`);
    assert.ok(s <= 2700, `${b.id}: summary is ${s} tokens`);   // includes Strategy, Purpose, GK spectrum + credit
    assert.ok(std <= 10500, `${b.id}: standard is ${std} tokens`);   // raised from 9,500 for direct editorialIds (47.9% -> 97.5% coverage)
    assert.ok(s < std / 2);
  }
  t.diagnostic(`profile tokens summary/standard (chars ÷ 4): ${rows.join(', ')}`);
});

test('speed: a single-birth hero envelope (31-day scan) is well under 300 ms', (t) => {
  for (const b of BIRTHS) fresh(b);   // warm the engine's tables
  // Measured as CPU time, best of 7: the test files run in parallel on a shared machine, and wall
  // time there mostly measures the neighbours. Wall time (best) is reported beside it.
  const rows = [];
  for (const b of BIRTHS) {
    const cpu = [], wall = [];
    for (let i = 0; i < 7; i++) {
      const c0 = process.cpuUsage(), t0 = performance.now();
      fresh(b);
      wall.push(performance.now() - t0);
      const c = process.cpuUsage(c0);
      cpu.push((c.user + c.system) / 1000);
    }
    const best = Math.min(...cpu);
    rows.push(`${b.id} ${best.toFixed(0)}/${Math.min(...wall).toFixed(0)}`);
    assert.ok(best < 300, `${b.id}: ${best.toFixed(1)} ms`);
    if (b.tags.includes('exact')) assert.ok(best < 100, `${b.id}: an exact birth should take a fraction of the budget (${best.toFixed(1)} ms)`);
  }
  t.diagnostic(`hero envelope ms, best of 7, CPU/wall: ${rows.join(', ')}`);
});
