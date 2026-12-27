// The Bond envelope: structure from the engine, no scores, relational timing, entitlement gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBondEnvelope, classifyChannel, compositeCenters, BOND_RULES, RULES, BOND_CONTEXTS, entitlementsFor,
  computePerson, carriesBirthDetails, decodeShareUrl, peakScore
} from '../index.js';
import { engineConnections } from '../bond.js';
import { HD_CHANNELS } from '../engine.js';
import { BIRTHS, byId, bond, keysIn, CORPUS } from './helpers/fixtures.js';

const PAID = { relationalTimeline: true };
const PAIRS = BIRTHS.map((b, i) => [b, BIRTHS[(i + 3) % BIRTHS.length]]);

test('channel types follow from who holds which gate', () => {
  assert.equal(classifyChannel(true, false, false, true), 'electromagnetic:both');
  assert.equal(classifyChannel(false, true, true, false), 'electromagnetic:both');
  assert.equal(classifyChannel(true, true, true, true), 'companionship:both');
  assert.equal(classifyChannel(true, true, true, false), 'compromise:a');
  assert.equal(classifyChannel(false, true, true, true), 'compromise:b');
  assert.equal(classifyChannel(true, true, false, false), 'dominance:a');
  assert.equal(classifyChannel(false, false, true, true), 'dominance:b');
  assert.equal(classifyChannel(true, false, true, false), 'none', 'the same half twice completes nothing');
  assert.equal(classifyChannel(true, false, false, false), 'none');
  assert.equal(compositeCenters(new Set([34]), new Set([20])).size, 2);
  assert.equal(compositeCenters(new Set([34]), new Set([57])).size, 2);
  assert.equal(compositeCenters(new Set([34]), new Set([1])).size, 0);
});

test('structure for two exact births is the engine\'s own comparison', () => {
  const [a, b] = [byId('exact-nyc'), byId('exact-tromso')];
  const e = bond(a, b);
  const ca = computePerson(a.person), cb = computePerson(b.person);
  const eng = engineConnections(ca.natal.nominalCharts.hd, cb.natal.nominalCharts.hd);
  assert.equal(e.data.structure.definition.definedTogether, eng.definedTogether);
  assert.equal(e.data.structure.definition.id, 'bond.hd.9-0');
  assert.deepEqual(
    e.data.structure.channels.map((c) => `${c.gates.join('-')}=${c.type}:${c.held}`).sort(),
    [...eng.map].map(([k, v]) => `${k}=${v}`).sort());
  for (const c of e.data.structure.channels) {
    assert.equal(c.id, c.type === 'electromagnetic' ? `hd.channel.${c.gates.join('-')}.em` : `natal.hd.channel.${c.gates.join('-')}`);
    assert.equal(c.editorialId, `bond.hd.${c.type}`);
    assert.ok(HD_CHANNELS.some((h) => [...h.gates].sort((x, y) => x - y).join() === c.gates.join()));
  }
});

test('all four contexts: the same structure, a different id, context copy and link', () => {
  const [a, b] = [byId('exact-nyc'), byId('exact-sydney')];
  const built = BOND_CONTEXTS.map((context) => bond(a, b, { context, corpus: CORPUS, detail: 'standard' }));
  assert.deepEqual(BOND_CONTEXTS, ['romantic', 'friend', 'family', 'cofounder']);
  assert.equal(new Set(built.map((e) => e.id)).size, 4);
  for (const e of built) {
    assert.equal(e.kind, 'bond');
    assert.deepEqual(e.data.structure, built[0].data.structure, 'context never changes a fact');
    assert.deepEqual(e.data.snapshot, built[0].data.snapshot);
    assert.match(e.links.human, new RegExp(`ctx=${e.data.context}$`));
    const d = decodeShareUrl(e.links.json);
    assert.deepEqual([d.a.date, d.b.date, d.context], [a.person.date, b.person.date, e.data.context]);
  }
  const anyEntry = (e) => Object.values(e.editorial)[0];
  assert.match(anyEntry(built[2]).question, /^Family question/);
  assert.match(anyEntry(built[3]).question, /^Work question/);
  assert.match(anyEntry(built[0]).question, /^What would you write/, 'no context variant written: the base question');
  assert.equal(bond(a, b).data.context, 'friend', 'friend is the default');
  assert.throws(() => buildBondEnvelope({ a: a.person, b: b.person, now: a.now, context: 'rival' }), RangeError);
});

test('no compatibility score, points, verdict or tier label anywhere, for every pairing', () => {
  const banned = /score|points|verdict|rating|percent|compatib|grade|tier|label/i;
  for (const [a, b] of PAIRS) {
    for (const o of [{}, { entitlements: PAID, detail: 'full', corpus: CORPUS }]) {
      const e = bond(a, b, o);
      const keys = [...keysIn(e.data)].filter((k) => banned.test(k));
      assert.deepEqual(keys, [], `${a.id}+${b.id}`);
      const text = JSON.stringify({ ...e.data, rules: null });
      assert.ok(!/\b(excellent|good match|poor|challenging match|soulmate|\d+\s*%|\d+\s*\/\s*36)\b/i.test(text), `${a.id}+${b.id}: no verdict words`);
      assert.deepEqual(e.data.rules, [...RULES, ...BOND_RULES]);
      if (e.data.structure.vedic) assert.deepEqual(Object.keys(e.data.structure.vedic), ['a', 'b', 'signDistance', 'sensitivity'], 'the two Moons and their distance; none of the engine\'s points');
    }
  }
  assert.match(BOND_RULES[0], /no compatibility score/);
});

test('synastry: at most three aspects, tightest first, among the six bodies', () => {
  for (const [a, b] of PAIRS) {
    const s = bond(a, b).data.structure.synastry;
    assert.ok(s.length <= 3);
    assert.deepEqual(s.map((x) => x.orbDeg), s.map((x) => x.orbDeg).sort((x, y) => x - y));
    for (const x of s) {
      assert.match(x.id, /^bond\.syn\.(sun|moon|mercury|venus|mars|saturn)\.(conjunction|hard|soft)\.(sun|moon|mercury|venus|mars|saturn)$/);
      assert.ok(['invariant', 'timeSensitive'].includes(x.sensitivity));
    }
  }
});

test('Gene Keys comparison: shared keys with their spectrum, Programming Partner pairs, shared Codon Rings by name', () => {
  const gk = bond(byId('exact-nyc'), byId('exact-tromso')).data.structure.geneKeys;
  assert.ok(gk.sharedKeys.length >= 1 && gk.sharedRings.length >= 1);
  for (const k of gk.sharedKeys) { assert.equal(typeof k.key, 'number'); assert.equal(k.editorialId, `hexagram.${k.key}`); assert.deepEqual(Object.keys(k.spectrum), ['shadow', 'gift', 'siddhi']); }
  for (const r of gk.sharedRings) assert.match(r.name, /^Ring of /);
  for (const r of gk.sharedRings) assert.deepEqual(Object.keys(r), ['ring', 'name', 'aminoAcid', 'keysA', 'keysB', 'sensitivity']);
  for (const p of gk.partners) assert.notEqual(p.keyA, p.keyB);
});

test('snapshot: both-active, one-active or both-quiet, from each person\'s own Right Now', () => {
  const states = new Set();
  for (const [a, b] of [[byId('exact-tromso'), byId('exact-sydney')], [byId('exact-nyc'), byId('exact-tromso')], [byId('exact-nyc'), byId('approx-tokyo-midnight')]]) {
    const e = buildBondEnvelope({ a: a.person, b: b.person, now: '2026-12-16T09:00:00Z' });
    states.add(e.data.snapshot.state);
    const count = [e.data.snapshot.a, e.data.snapshot.b].filter(Boolean).length;
    assert.equal(e.data.snapshot.state, ['both-quiet', 'one-active', 'both-active'][count]);
  }
  assert.ok(states.has('both-active') && states.has('one-active'));
  const none = buildBondEnvelope({ a: byId('exact-nyc').person, b: byId('exact-tromso').person, now: '2026-12-16T09:00:00Z', includeTiming: false });
  assert.equal(none.data.snapshot, null);
});

test('the overlap timeline is built only with the relationalTimeline entitlement', () => {
  const [a, b] = [byId('exact-nyc'), byId('exact-tromso')];
  const free = bond(a, b, { entitlements: entitlementsFor({ plan: 'free' }, {}) });
  assert.equal(free.data.timeline, undefined);
  assert.deepEqual(free.data.entitlement, { timeline: false });
  assert.equal(bond(a, b).data.timeline, undefined, 'no entitlements passed (a public route): no timeline');
  assert.equal(bond(a, b, { entitlements: { relationalTimeline: 'yes' } }).data.timeline, undefined, 'only true opens it');
  const beta = bond(a, b, { entitlements: entitlementsFor({ plan: 'free' }, { PERSONAL_OPEN_BETA: 'true' }) });
  assert.deepEqual(beta.data.entitlement, { timeline: true });
  assert.ok(beta.data.timeline.total > 0);
  assert.deepEqual(free.data.structure, beta.data.structure, 'the gate changes nothing else');
  assert.notEqual(free.id, beta.id, 'the id names what was computed: a cache keyed on it can never hand the timeline to a free account');
});

test('overlaps: two chapters that each reach the line, inside both windows, with causes counted honestly', () => {
  const [a, b] = [byId('exact-nyc'), byId('exact-tromso')];
  const e = bond(a, b, { entitlements: PAID, detail: 'full' });
  const ca = computePerson(a.person, { asOf: e.asOf, timing: 'full' }).timing.chapters;
  const cb = computePerson(b.person, { asOf: e.asOf, timing: 'full' }).timing.chapters;
  const A = new Map(ca.map((c) => [c.id, c])), B = new Map(cb.map((c) => [c.id, c]));
  assert.equal(e.data.timeline.overlaps.length, e.data.timeline.total);
  for (const o of e.data.timeline.overlaps) {
    const x = A.get(o.a), y = B.get(o.b);
    assert.ok(x && y, o.id);
    assert.ok(peakScore(x) >= 0.45 && peakScore(y) >= 0.45);
    assert.equal(o.start, x.start > y.start ? x.start : y.start);
    assert.equal(o.end, x.end < y.end ? x.end : y.end);
    assert.ok(o.start <= o.end && o.peak >= o.start && o.peak <= o.end, `${o.id}: the peak is inside the overlap`);
    assert.equal(o.distinctCauses, x.cause === y.cause ? 1 : 2);
    assert.equal(o.id, `ov:${o.a.slice(3)}+${o.b.slice(3)}`);
  }
  assert.ok(e.data.timeline.overlaps.some((o) => o.distinctCauses === 1), 'the same planet over both charts is one cause, and says so');
  const summary = bond(a, b, { entitlements: PAID });
  assert.ok(summary.data.timeline.overlaps.length <= 10);
  assert.ok(summary.data.timeline.overlaps.every((o) => o.end >= summary.asOf), 'summary lists what is still ahead');
  assert.equal(summary.data.timeline.total, e.data.timeline.total);
});

test('deterministic, private when asked, and one uncertainty block per person', () => {
  for (const [a, b] of PAIRS.slice(0, 5)) {
    const o = { a: a.person, b: b.person, now: a.now, context: 'family', entitlements: PAID };
    assert.equal(JSON.stringify(buildBondEnvelope(o)), JSON.stringify(buildBondEnvelope(o)), `${a.id}+${b.id}`);
    const e = bond(a, b);
    assert.equal(e.subject.length, 2); assert.equal(e.uncertainty.length, 2); assert.equal(e.frames.length, 2);
    const priv = bond(a, b, { includeBirth: false, neutralNames: true });
    assert.deepEqual(priv.subject, [{ ref: e.subject[0].ref }, { ref: e.subject[1].ref }]);
    for (const url of Object.values(priv.links)) assert.equal(carriesBirthDetails(url), false);
    const blob = JSON.stringify(priv);
    for (const p of [a.person, b.person]) if (p.name) assert.ok(!blob.includes(p.name), `${p.name} appears nowhere`);
    assert.match(priv.data.limits[0].note, /^Person A's birth time/);
  }
  const ab = bond(byId('exact-nyc'), byId('exact-tromso')), ba = bond(byId('exact-tromso'), byId('exact-nyc'));
  assert.notEqual(ab.id, ba.id, 'a and b are ordered');
  assert.deepEqual(ab.data.structure.channels.map((c) => c.id), ba.data.structure.channels.map((c) => c.id));
});

test('an unknown birth time: links that depend on it are left out and counted, never guessed', () => {
  const e = bond(byId('exact-nyc'), byId('unknown-mumbai'));
  const both = e.data.limits.find((l) => l.who === 'both');
  assert.ok(both && /left out: (it depends|they depend) on a birth time that is unknown/.test(both.note));
  for (const c of e.data.structure.channels) assert.equal(c.sensitivity, 'invariant', 'only links that hold at every hour of the day are stated');
  const def = e.data.structure.definition;
  if (def.id === null) { assert.equal(def.definedTogether, null); assert.equal(def.range.length, 2); assert.ok(def.range[0] < def.range[1]); }
  const two = bond(byId('unknown-mumbai'), byId('unknown-no-place'));
  assert.equal(two.data.limits[0].certainty, 'unknown'); assert.equal(two.data.limits[1].certainty, 'unknown');
  for (const s of two.data.structure.synastry) { assert.notEqual(s.a, 'moon'); assert.notEqual(s.b, 'moon'); assert.equal(s.orbIs, 'widest across the day'); }
});
