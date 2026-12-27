// The IP wall: green on everything the contract builds; red on copied prose, on labels
// without the genekeys.com credit, and on GENE_KEY_DESCRIPTIONS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateHumanDesign, calculateGeneKeys, compareGeneKeys } from 'natalengine';
import {
  assertNeutral, assertNeutralText, findNeutralViolations, findNeutralTextViolations, NeutralityError, FORBIDDEN_KEYS, SPECTRUM_KEYS, hasCredit,
  buildEnvelope, renderMarkdown, renderPromptCard, SYSTEMS
} from '../index.js';
import { guardedLabels } from '../engine.js';
import { BIRTHS, byId, envelope, allKinds, bond, keysIn, CORPUS } from './helpers/fixtures.js';

const { triads, ringNames } = guardedLabels();
const clone = (x) => JSON.parse(JSON.stringify(x));
const names = (e) => (Array.isArray(e.subject) ? e.subject : [e.subject]).flatMap((s) => [s.name, s.birth?.place]).filter(Boolean);

// Standard Gene Keys terms, ring names and the 3-word Shadow / Gift / Siddhi labels may
// leave as labels, with the genekeys.com credit. Copied book prose and GENE_KEY_DESCRIPTIONS never do.
const CREDIT = 'Gene Keys terminology © Richard Rudd / Gene Keys Publishing Ltd (https://genekeys.com).';

test('the engine carries the labels the wall watches', () => {
  assert.equal(triads.length, 64);
  assert.ok(triads.every((t) => t.length === 3 && t.every((w) => typeof w === 'string' && w.length > 2)));
  assert.ok(ringNames.length >= 20);
  assert.deepEqual(SPECTRUM_KEYS, ['shadow', 'gift', 'siddhi']);
  assert.ok(FORBIDDEN_KEYS.includes('descriptions'));
});

test('green: every envelope, Markdown export and prompt card for all ten fixtures', () => {
  let envelopes = 0, texts = 0;
  for (const b of BIRTHS) {
    const all = [
      ...allKinds(b, { detail: 'full', corpus: CORPUS }), ...allKinds(b),
      envelope(b, { kind: 'chart', system: 'gk', detail: 'full', compare: 'lahiri' }),
      envelope(b, { kind: 'timing', detail: 'full' }),
      bond(b, BIRTHS[(BIRTHS.indexOf(b) + 1) % 10], { entitlements: { relationalTimeline: true }, detail: 'full', corpus: CORPUS })
    ];
    for (const e of all) {
      assert.deepEqual(findNeutralViolations(e), [], `${b.id} ${e.kind}`);
      envelopes++;
      const md = renderMarkdown(e);
      assert.deepEqual(findNeutralTextViolations(md, { mask: names(e) }), [], `${b.id} ${e.kind} .md`);
      texts++;
      const task = { profile: 'chapter', timing: 'chapter', chart: 'plate', chord: 'chord', bond: 'bond' }[e.kind];
      assert.deepEqual(findNeutralTextViolations(renderPromptCard(e, { task }), { mask: names(e) }), [], `${b.id} ${e.kind} card`);
      texts++;
    }
  }
  assert.ok(envelopes >= 190 && texts >= 380);
});

test('green: Gene Keys facts carry sphere, sequence, spectrum, partner and ring name, with the credit', () => {
  for (const b of BIRTHS) {
    const e = envelope(b, { kind: 'chart', system: 'gk', detail: 'full' });
    const labelled = e.data.facts.some((f) => f.value?.spectrum);
    assert.equal(!!e.attribution, labelled, `${b.id}: the credit goes exactly where labels go`);
    if (!labelled) continue;   // every position withheld (an unknown birth time): no labels, no credit
    assert.equal(e.attribution.geneKeys.url, 'https://genekeys.com');
    assert.ok(hasCredit(e.attribution.geneKeys.text));
    for (const f of e.data.facts) {
      if (f.value === null) { assert.ok(f.alternatives.every((v) => Object.keys(v).every((k) => k === 'key' || k === 'line'))); continue; }
      for (const v of [f.value]) {
        for (const k of Object.keys(v)) assert.ok(['key', 'line', 'keyLine', 'sphereName', 'sequence', 'spectrum', 'codonRing', 'programmingPartner', 'url', 'source'].includes(k), `${b.id} ${f.id}: unexpected field ${k}`);
        assert.ok(["Life's Work", 'Evolution', 'Radiance', 'Purpose', 'Attraction', 'IQ', 'EQ', 'SQ', 'Vocation', 'Culture', 'Pearl'].includes(v.sphereName));
        assert.ok(['Activation Sequence', 'Venus Sequence', 'Pearl Sequence'].includes(v.sequence));
        assert.deepEqual(Object.values(v.spectrum), triads[v.key - 1]);
        assert.ok(ringNames.includes(v.codonRing.name));
      }
    }
    const md = renderMarkdown(e);
    assert.match(md, /Life's Work · Personality Sun/);
    assert.match(md, /Programming Partner \d+/);
    assert.ok(md.includes('Rudd') && md.includes('https://genekeys.com'), 'the .md carries the credit');
    assert.match(renderPromptCard(e, { task: 'plate' }), /Gene Keys labels © Richard Rudd · genekeys\.com/);
  }
  const plain = envelope(byId('exact-nyc'), { kind: 'chart', system: 'hd', detail: 'full' });
  assert.equal(plain.attribution, undefined, 'no Gene Keys labels, no credit line');
});

test('red: copied prose — label words woven into sentences — is refused even with the credit', () => {
  const base = envelope(byId('exact-nyc'), { kind: 'chart', system: 'gk', detail: 'full', corpus: CORPUS });
  const [shadow, gift, siddhi] = triads[0];
  const inject = (fn) => { const e = clone(base); fn(e); return e; };
  const cases = {
    'a sentence in a label': (e) => { e.data.facts[0].label = `When the ${shadow} of this key is met with patience it opens into ${gift}`; },
    'in an editorial entry': (e) => { Object.values(e.editorial)[0].tension = `The path from ${shadow} through ${gift} is a long one for most of us.`; },
    'in an uncertainty note': (e) => { e.uncertainty.notes.push(`Your Shadow here is ${shadow}, and it asks you to slow down.`); },
    'prose stuffed into a spectrum field': (e) => { e.data.facts[0].value.spectrum.gift = `${gift} is what happens when you stop running`; },
    'a spectrum from two different keys': (e) => { e.data.facts[0].value.spectrum = { shadow, gift: triads[1][1], siddhi }; },
    'a spectrum with a fourth field': (e) => { e.data.facts[0].value.spectrum.text = 'x'; },
    'a ring name the engine does not have': (e) => { e.data.facts[0].value.codonRing.name = 'Ring of Whatever'; },
    'a GENE_KEY_DESCRIPTIONS record': (e) => { e.data.geometry = { k: { key: 1, hexagram: 1, programmingPartner: 2, codonRingId: 'lysine' } }; },
    'a descriptions key': (e) => { e.data.facts[0].value.descriptions = {}; },
    'Golden Path': (e) => { e.data.facts[0].label = 'the golden path'; },
    'Hologenetic': (e) => { e.data.facts[0].label = 'your Hologenetic Profile'; }
  };
  for (const [what, fn] of Object.entries(cases)) {
    const bad = inject(fn);
    assert.ok(bad.attribution, 'the credit is there; the wall still refuses');
    assert.throws(() => assertNeutral(bad), NeutralityError, what);
    assert.throws(() => renderMarkdown(bad), NeutralityError, `${what}: the .md export refuses it too`);
    assert.throws(() => renderPromptCard(bad, { task: 'plate' }), NeutralityError, `${what}: and the prompt card`);
  }
  assert.doesNotThrow(() => assertNeutral(base));
  assert.throws(() => assertNeutralText(`${CREDIT}\nThe Shadow of ${shadow} slowly turns into the Gift of ${gift} as you practise.`), NeutralityError);
});

test('red: labels without the credit line, in every shape', () => {
  const base = envelope(byId('exact-nyc'), { kind: 'chart', system: 'gk', detail: 'full' });
  const stripped = clone(base);
  delete stripped.attribution;
  assert.ok(findNeutralViolations(stripped).some((v) => v.rule === 'attribution'), 'facts with spectrum but no credit');
  const hd = calculateHumanDesign('1990-06-15', 14.5, -4);
  const labelled = calculateGeneKeys(hd, { labels: true });
  const { note, labelsCredit, ...uncredited } = labelled;
  assert.ok(hasCredit(note), "the engine's labelled output carries its own credit note");
  assert.ok(findNeutralViolations(uncredited).some((v) => v.rule === 'attribution'), 'without that note it is refused');
  const other = calculateGeneKeys(calculateHumanDesign('1985-12-21', 10.25, 1));
  assert.throws(() => assertNeutral(compareGeneKeys(calculateGeneKeys(hd), other, { labels: true })), NeutralityError, 'a labelled comparison');
  assert.doesNotThrow(() => assertNeutral(calculateGeneKeys(hd)), 'the unlabelled chart passes');
  for (const [i, t] of triads.entries()) {
    const distinct = [...new Set(t)];
    assert.throws(() => assertNeutral({ value: { shadow: t[0], gift: t[1], siddhi: t[2] } }), NeutralityError, `triad ${i + 1} without credit`);
    assert.doesNotThrow(() => assertNeutral({ value: { shadow: t[0], gift: t[1], siddhi: t[2] }, credit: CREDIT }), `triad ${i + 1} with credit`);
    if (distinct.length >= 2) {
      assert.ok(findNeutralViolations({ value: { a: distinct[0], b: distinct[1] } }).length, `triad ${i + 1} as bare siblings`);
      assert.ok(findNeutralTextViolations(`${distinct[0]} → ${distinct.at(-1)}`).length, `triad ${i + 1} as text`);
      assert.deepEqual(findNeutralTextViolations(`${t.join(' · ')}\n${CREDIT}`), [], `triad ${i + 1} as a credited label line`);
    }
  }
  for (const ring of ringNames) {
    assert.throws(() => assertNeutralText(`Key 1 · ${ring}`), NeutralityError, 'ring name without credit');
    assert.doesNotThrow(() => assertNeutralText(`Key 1 · ${ring}\n${CREDIT}`), 'ring name with credit');
  }
});

test('the error says where, not what: it never repeats the leaked words', () => {
  const [shadow, gift] = triads[5];
  try {
    assertNeutral({ data: { facts: [{ value: { a: shadow, b: gift } }] } });
    assert.fail('should have thrown');
  } catch (err) {
    assert.ok(err instanceof NeutralityError);
    assert.equal(err.status, 500);
    assert.equal(err.violations[0].rule, 'attribution');
    assert.ok(!err.message.includes(shadow) && !err.message.includes(gift));
    assert.ok(!JSON.stringify(err.violations).includes(shadow));
  }
  try {
    assertNeutral({ t: `The ${shadow} of this key slowly becomes ${gift} when you rest.`, credit: CREDIT });
    assert.fail('should have thrown');
  } catch (err) {
    assert.equal(err.violations[0].rule, 'prose');
    assert.equal(err.violations[0].path, 't');
    assert.ok(!err.message.includes(shadow));
  }
});

test('ordinary words pass: one triad word alone, lowercase shadow and gift, names and places', () => {
  const [shadow, gift] = triads[0];
  assert.deepEqual(findNeutralViolations({ label: `A year of ${gift.toLowerCase()} and patience` }), []);
  assert.deepEqual(findNeutralViolations({ label: `${gift} is one word of a triad, alone` }), [], 'one capitalised triad word alone is ordinary English');
  assert.deepEqual(findNeutralViolations({ note: 'the shadow of the Moon; a gift for a friend' }), []);
  assert.deepEqual(findNeutralViolations({ label: 'Saturn square birth Sun (90°)', tension: 'What it asks of you.' }), []);
  // A person may be called anything. Names, places and links are theirs, not ours to judge.
  const e = buildEnvelope({ kind: 'profile', person: { ...byId('exact-nyc').person, name: `${shadow} ${gift}`, place: 'Siddhi Nagar, India' }, now: '2026-12-16T09:00:00Z' });
  assert.equal(e.subject.name, `${shadow} ${gift}`);
  assert.doesNotThrow(() => renderMarkdown(e));
  assert.ok(findNeutralViolations(e, { skipKeys: [] }).length > 0, 'without the skip list the same name would trip the wall');
  assert.ok(findNeutralTextViolations(renderMarkdown(e)).length > 0);
  assert.deepEqual(findNeutralTextViolations(renderMarkdown(e), { mask: [e.subject.name, e.subject.birth.place, encodeURIComponent(e.subject.name), encodeURIComponent(e.subject.birth.place)] }), []);
});

test('buildEnvelope itself refuses to return a leaking envelope (a corpus entry with a banned term)', () => {
  const b = byId('exact-nyc');
  const typeId = envelope(b, { detail: 'standard' }).data.systems.hd[0].editorialId;
  const bad = { version: 'editorial@bad', entries: { [typeId]: { id: typeId, status: 'approved', tradition: 'western', headline: 'The golden path', tension: 'x', question: 'y?' } } };
  assert.throws(() => buildEnvelope({ kind: 'profile', person: b.person, now: b.now, corpus: bad, detail: 'standard' }), NeutralityError);
  assert.doesNotThrow(() => buildEnvelope({ kind: 'profile', person: b.person, now: b.now, corpus: bad, detail: 'summary' }), 'summary carries ids only, so there is nothing to leak');
  for (const system of SYSTEMS) assert.doesNotThrow(() => buildEnvelope({ kind: 'chart', system, person: b.person, now: b.now, detail: 'full' }));
});
