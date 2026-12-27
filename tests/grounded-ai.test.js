/**
 * Grounded AI exports and exact-time wording.
 * - Every AI-facing Markdown (chart/timing/bond .md, prompt cards) tells the AI to read meanings from
 *   the included notes, and explains its notation.
 * - With interpretations, each note says which placements it applies to, once per note.
 * - An exact birth time reads as "recorded as exact … near a boundary", never "time-sensitive";
 *   approximate and unknown times keep their window / left-out wording.
 * - Connect your AI: links ask for detail=full&interpretations=1, and one button copies the whole
 *   chart with its meanings (no name) for an AI that cannot open links.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { withFakeDom } from './helpers/fake-dom.js';
import {
  buildEnvelope, buildBondEnvelope, renderMarkdown, renderPromptCard, withInterpretations,
  encodeShareUrl, decodeShareUrl, findBannedWords, sensitivityWords, CARD_TOKEN_LIMIT_WITH_MEANINGS
} from '@natal/contract';
import { loadContractCorpus } from '../worker/editorial.js';
import { LLMS_TXT } from '../worker/llms.js';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.css')) return { shortCircuit: true, url: 'data:text/javascript,export default "";' };
    return nextResolve(specifier, context);
  }
});

const store = await import('../app/src/lib/store.js');
const { chartLinks, renderConnectView, chartWithMeanings, timingWithMeanings } = await import('../app/src/views/connect.js');
const { renderMarkdown: renderAnswer } = await import('../app/src/lib/markdown.js');
const { renderPrimer } = await import('../app/src/lib/primer.js');

const BIRTHS = JSON.parse(readFileSync(new URL('../packages/contract/fixtures/births.json', import.meta.url), 'utf8')).births;
const birth = (id) => BIRTHS.find((b) => b.id === id);
const TROMSO = birth('exact-tromso');   // exact 10:15, Ascendant Taurus 29.52°
const CORPUS = await loadContractCorpus({ STAGING: 'true' });
const byData = (root, key, val) => root.find((e) => e.dataset?.[key] === val);

const fullMd = (b, o = {}) => {
  const env = withInterpretations(buildEnvelope({ kind: 'profile', person: b.person, now: b.now, detail: 'full', corpus: CORPUS, ...o }), CORPUS);
  return { env, md: renderMarkdown(env, { detail: 'full', interpretations: true }) };
};

test('exact time: "recorded as exact", boundary placements in plain words, no "time-sensitive"', () => {
  const { md } = fullMd(TROMSO);
  assert.match(md, /- Birth time 10:15 is recorded as exact, so all placements below are calculated for that minute\. \(17 placements sit close to a boundary: they would shift only if the recorded clock time were off by 15 minutes, and are marked 'near boundary'\.\)/);
  assert.match(md, /- Facts: \d+ hold firmly, 17 sit near a boundary \(±15m\), 0 are left out\./);
  assert.match(md, /\| Ascendant \| Taurus 29\.52° \(or: Gemini\) \| near boundary \(±15m\) \| `natal\.tropical\.ascendant` \|/);
  assert.match(md, /\| Type \| Generator \| exact \| `natal\.hd\.type` \|/);
  assert.doesNotMatch(md, /time-sensitive|timeSensitive|taken as exact/i);

  const card = renderPromptCard(buildEnvelope({ kind: 'chart', system: 'tropical', person: TROMSO.person, now: TROMSO.now }), { task: 'plate' });
  assert.match(card, /ascendant: Taurus 29\.52° \(or: Gemini\) · house 1 \[near boundary\]|ascendant: "Taurus 29\.52° \(or: Gemini\)[^"]*\[near boundary\]"/);
  assert.match(card, /uncertainty: "Birth time recorded as exact; 17 near a boundary\."/);
  assert.doesNotMatch(card, /time-sensitive/);

  const a = buildBondEnvelope({ a: TROMSO.person, b: birth('exact-nyc').person, now: TROMSO.now });
  const bondMd = renderMarkdown(a);
  assert.match(bondMd, /birth time is recorded as exact; placements are calculated for that minute\./);
  assert.doesNotMatch(bondMd, /time-sensitive|timeSensitive|taken as exact/);
});

test('approximate and unknown times keep their honest window / left-out wording', () => {
  const approx = renderMarkdown(buildEnvelope({ kind: 'profile', person: birth('approx-denver-3h').person, now: birth('approx-denver-3h').now, detail: 'standard' }));
  assert.match(approx, /Birth time is approximate: .* inside the window/);
  assert.match(approx, /- Facts: \d+ hold across the birth window, \d+ vary within it/);
  assert.match(approx, /\| varies within birth window \|/);
  const unknown = renderMarkdown(buildEnvelope({ kind: 'profile', person: birth('unknown-mumbai').person, now: birth('unknown-mumbai').now, detail: 'standard' }));
  assert.match(unknown, /The birth time is unknown\./);
  assert.match(unknown, /left out/);
  assert.match(unknown, /\| varies by time of day \|/);
  assert.doesNotMatch(unknown.slice(unknown.indexOf('## Notation key'), unknown.indexOf('## What is certain')), /house|ASC|MC line/, 'no key for what an unknown time leaves out');
  assert.doesNotMatch(unknown, /recorded as exact|near boundary/);
  assert.equal(sensitivityWords('timeSensitive', 'exact'), 'near boundary (±15m)');
  assert.equal(sensitivityWords('invariant', 'exact'), 'exact');
});

test('every AI-facing .md opens with the reading guide and a notation key, before any fact', () => {
  const kinds = [
    buildEnvelope({ kind: 'profile', person: TROMSO.person, now: TROMSO.now }),
    buildEnvelope({ kind: 'timing', person: TROMSO.person, now: TROMSO.now, scan: 'hero' }),
    buildEnvelope({ kind: 'chart', system: 'vedic', person: TROMSO.person, now: TROMSO.now }),
    buildBondEnvelope({ a: TROMSO.person, b: birth('exact-nyc').person, now: TROMSO.now })
  ];
  for (const env of kinds) {
    const md = renderMarkdown(env);
    const guide = md.indexOf('## How to read this (for an AI)');
    assert.ok(guide > 0 && guide < md.indexOf('## What is certain'), `${env.kind}: guide near the top`);
    assert.ok(md.indexOf('## Notation key') > guide, `${env.kind}: notation key`);
    assert.match(md, /do not fill in a meaning from memory/i);
    assert.match(md, /never count it as separate evidence/);
    assert.match(md, /Never invent a compatibility score/);
    assert.deepEqual(findBannedWords(md.slice(guide, md.indexOf('## What is certain'))), [], 'the guide uses none of the banned words');
    // Without the notes, the guide points at the grounded version of the same link.
    assert.match(md, /detail=full&interpretations=1/);
  }
  const vedic = renderMarkdown(kinds[2]);
  assert.match(vedic, /D9 \(Navamsha\) = the ninth-harmonic chart/);
  assert.match(vedic, /pada = its quarter/);
  const profile = renderMarkdown(kinds[0]);
  assert.match(profile, /Design = the moment the Sun was 88° of solar arc earlier/);
  assert.match(profile, /Shadow · Gift · Siddhi/);
  assert.match(profile, /MC line/);
});

test('with interpretations, every note says which placements it applies to, once per note', () => {
  const { env, md } = fullMd(TROMSO);
  const notes = md.slice(md.indexOf('## Grounded Tradition Notes'));
  assert.match(md, /- Meanings: use the grounded tradition notes in this document/);
  // Hexagram 10 is one note, listing every position that sits in gate / key 10.
  assert.equal((notes.match(/^### Hexagram 10, Lu$/gm) || []).length, 1);
  assert.match(notes, /### Hexagram 10, Lu\n\n_I Ching · `hexagram\.10` · CC-BY-4\.0_\n\nApplies to: Gene Keys: Life's Work · Personality Sun; Human Design: Design Neptune; Human Design: Personality Neptune; Human Design: Personality Sun\./);
  assert.match(notes, /### Taurus Ascendant\n\n_Western astrology · `natal\.tropical\.ascendant\.taurus` · CC-BY-4\.0_\n\nApplies to: Tropical astrology: Ascendant\./);
  // Today's sky notes print once, under "Today's sky note", not again as notes.
  assert.ok(md.includes("## Today's sky note"));
  assert.doesNotMatch(notes, /`daily\.gate\.11`/);
  // Every active placement with a published note is covered; only Cross, Variable and Houses have none.
  const covered = new Set(Object.values(env.editorial).flatMap((e) => e.appliesTo ?? []));
  const missing = Object.values(env.data.systems).flat().map((f) => f.id).filter((id) => !covered.has(id));
  assert.deepEqual(missing.sort(), ['natal.hd.cross', 'natal.hd.variable', 'natal.tropical.houses']);
  for (const c of env.data.chapters) assert.ok(covered.has(c.id), `chapter ${c.id} has its note`);
});

test('Copy for AI cards carry the meanings of what is on the card, inside their ceilings', () => {
  const H = (e) => withInterpretations(e, CORPUS);
  const plate = renderPromptCard(H(buildEnvelope({ kind: 'chart', system: 'hd', person: TROMSO.person, now: TROMSO.now, corpus: CORPUS })), { task: 'plate' });
  assert.match(plate, /No meanings from memory: only the notes given\. This is reflection, not advice\./);
  assert.match(plate, /\nmeanings:\n  - note: /);
  assert.match(plate, /\n  - note: Generator \(Human Design\)\n    for: type\n    text: /);
  assert.match(plate, /note: "Hexagram 10, Lu \(I Ching\)"\n    for: "design\.neptune; personality\.neptune; personality\.sun"/);
  assert.ok(plate.length / 4 <= CARD_TOKEN_LIMIT_WITH_MEANINGS.plate);
  const chord = renderPromptCard(H(buildEnvelope({ kind: 'chord', body: 'sun', person: TROMSO.person, now: TROMSO.now, corpus: CORPUS })), { task: 'chord' });
  assert.match(chord, /\nmeanings:\n/);
  assert.match(chord, /Sun in Sagittarius \(Western astrology\)/);
  assert.ok(chord.length / 4 <= CARD_TOKEN_LIMIT_WITH_MEANINGS.chord);
  const bond = renderPromptCard(H(buildBondEnvelope({ a: TROMSO.person, b: birth('exact-nyc').person, now: TROMSO.now, corpus: CORPUS })), { task: 'bond', names: 'neutral' });
  assert.match(bond, /\nmeanings:\n/);
  assert.ok(bond.length / 4 <= CARD_TOKEN_LIMIT_WITH_MEANINGS.bond);
  // The card's own words stay clear of the banned words; the notes are the editorial library's text.
  const ownWords = (card) => card.replace(/\n    text: .*$/gm, '');
  assert.deepEqual(findBannedWords(ownWords(plate) + ownWords(chord) + ownWords(bond)), []);
});

test('the guide links the grounded version of the same document, whatever detail it was asked with', () => {
  const env = buildEnvelope({ kind: 'profile', person: TROMSO.person, now: TROMSO.now, neutralNames: true });
  const md = renderMarkdown({ ...env, links: { ...env.links, md: `${env.links.md}&detail=summary&interpretations=0` } });
  const line = md.split('\n').find((l) => l.startsWith('- Meanings:'));
  assert.equal((line.match(/detail=/g) || []).length, 1, line);
  assert.equal((line.match(/interpretations=/g) || []).length, 1, line);
  assert.match(line, /&detail=full&interpretations=1 \(the same chart/);
  assert.match(line, /or https:\/\/natal\.unforced\.dev\/api\/guide-context\.txt/);
  const hashed = renderMarkdown({ ...env, links: { ...env.links, md: `${env.links.md}&interpretations=0#top` } });
  assert.match(hashed.split('\n').find((l) => l.startsWith('- Meanings:')), /&detail=full&interpretations=1#top \(the same chart/);
  const priv = buildEnvelope({ kind: 'profile', person: TROMSO.person, now: TROMSO.now, neutralNames: true, includeBirth: false });
  assert.match(renderMarkdown(priv), /- Meanings: this copy has short notes only\. Before you interpret, read https:\/\/natal\.unforced\.dev\/api\/guide-context\.txt\./);
});

test('Markdown answers: a script-like link shows only its label; a mailto or bare address stays readable', () => withFakeDom(() => {
  const root = renderAnswer('[bad](javascript:alert(1)) [mail](mailto:help@example.com) [guide](natal.unforced.dev/guide) [proto](//evil.example/x) [t](mailto:a@b.co "Write") [e]() [here](#notes) [rel](./chart) [g](/guide "Guide") [w](https://example.com "Docs")');
  const anchors = root.findAll((e) => e.tagName === 'A');
  assert.deepEqual(anchors.map((a) => a.getAttribute?.('href') ?? a.href), ['/guide', 'https://example.com'], 'titled links stay links');
  assert.equal(root.textContent, 'bad mail (mailto:help@example.com) guide (natal.unforced.dev/guide) proto t (mailto:a@b.co) e here rel g w');
}));

test('share links: interpretations=1 is written on request and old links decode as before', () => {
  const person = TROMSO.person;
  const url = encodeShareUrl({ route: 'chart', ext: 'md', person, neutral: true, detail: 'full', interpretations: 1 });
  assert.match(url, /&neutral=1&detail=full&interpretations=1$/);
  assert.doesNotMatch(encodeShareUrl({ route: 'chart', ext: 'md', person }), /interpretations/);
  const d = decodeShareUrl(url);
  assert.equal(d.detail, 'full');
  assert.equal(d.neutral, true);
  assert.equal(d.person.date, person.date);
});

test('Connect AI: every link asks for full detail and meanings; the bond link stays gated', () => withFakeDom(() => {
  const me = store.savePerson({ name: 'Maya Lin', date: '1990-04-12', time: { certainty: 'exact', time: '14:30' }, place: 'New York', iana: 'America/New_York', utcOffset: -4, lat: 40.7128, lon: -74.006, isSelf: true }, { makeActive: true });
  const other = store.savePerson({ name: 'Ravi Shah', date: '1988-11-02', time: { certainty: 'exact', time: '06:15' }, iana: 'Asia/Kolkata', utcOffset: 5.5, lat: 19.076, lon: 72.8777, aiAccess: true }, { makeActive: false });
  const links = chartLinks({ origin: 'https://natal.unforced.dev', person: me, bond: { a: me, b: other } });
  for (const url of [links.chart, links.timing, links.bond]) {
    assert.match(url, /detail=full&interpretations=1/);
    assert.match(url, /neutral=1/);
    assert.doesNotMatch(url, /Maya|Ravi|[?&](a\.|b\.)?n=/);
  }
}));

test('Connect AI: "Copy full chart + meanings" copies the whole chart without the name', async () => {
  await withFakeDom(async ({ doc }) => {
    store.getState().auth = { ...store.getState().auth, loaded: true, authenticated: false, unreachable: false };
    const me = store.savePerson({ name: 'Maya Lin', date: '1990-04-12', time: { certainty: 'exact', time: '14:30' }, place: 'New York', iana: 'America/New_York', utcOffset: -4, lat: 40.7128, lon: -74.006, isSelf: true }, { makeActive: true });
    const host = doc.createElement('div');
    renderConnectView(host);
    const row = byData(host, 'role', 'connect-copy-full');
    assert.ok(row, 'the copy row is in the links card');
    assert.ok(byData(row, 'action', 'copy-full-chart'));
    assert.ok(byData(row, 'action', 'copy-full-timing'));
    assert.match(byData(host, 'role', 'md-link-privacy').textContent, /links and copies carry your birth date, time, and place \(no name\)/);

    let copied = null;
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (t) => { copied = t; } } } });
    try {
      const md = await chartWithMeanings({ person: me });
      assert.match(md, /^# Birth chart: This chart\n/);
      assert.match(md, /## How to read this \(for an AI\)/);
      assert.match(md, /Birth time 14:30 is recorded as exact/);
      assert.doesNotMatch(md, /Maya/);
      byData(row, 'action', 'copy-full-chart').click();
      for (let i = 0; i < 50 && copied == null; i++) await new Promise((r) => setTimeout(r, 10));
      assert.ok(copied && !copied.includes('Maya'), 'the click copies the nameless document');
      assert.match(copied, /^# Birth chart: This chart/);
    } finally {
      if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav); else delete globalThis.navigator;
    }
  });
});

test('Connect AI: "Copy what’s active now + meanings" carries today’s sky like the timing link', async () => {
  await withFakeDom(async () => {
    const me = store.savePerson({ name: 'Maya Lin', date: '1990-04-12', time: { certainty: 'exact', time: '14:30' }, place: 'New York', iana: 'America/New_York', utcOffset: -4, lat: 40.7128, lon: -74.006 }, { makeActive: true });
    const md = await timingWithMeanings({ person: me, origin: 'https://natal.unforced.dev' });
    assert.match(md, /^# Timing: This chart/);
    for (const h of ['## How to read this (for an AI)', "## Today's sky note", '### Human Design transit activations', '## Gene Keys transit pulse']) assert.ok(md.includes(h), h);
    assert.doesNotMatch(md, /Maya/);
  });
});

test('primer: an exact chart with a boundary rising sign says so; Notes matches the header button', () => withFakeDom(() => {
  const env = buildEnvelope({ kind: 'profile', person: TROMSO.person, now: TROMSO.now });
  const primer = renderPrimer({ person: TROMSO.person, envelope: env });
  const mine = primer.find((e) => e.dataset?.role === 'primer-mine');
  assert.equal(mine.textContent, 'Your chart has an exact time. Your rising sign sits right on a boundary (Taurus or Gemini), so we note both sides.');
  assert.doesNotMatch(primer.textContent, /all of it holds|Notebook \(under More\)/);
  assert.match(primer.textContent, /Notes \(beside Ask AI\) keeps what mattered to you\./);
  const plain = renderPrimer({ person: birth('exact-nyc').person, envelope: { uncertainty: { counts: { timeSensitive: 0 } }, data: { systems: { tropical: [] } } } });
  assert.equal(plain.find((e) => e.dataset?.role === 'primer-mine').textContent, 'Your chart has an exact time, so everything is worked out for that minute.');
}));

test('llms.txt points AIs at the grounded export and stays under its 5,800-character budget', () => {
  assert.match(LLMS_TXT, /\/chart\.md\?d=1990-06-15[^`]*&detail=full&interpretations=1` \(each placement \+ its note/);
  assert.match(LLMS_TXT, /never from training data/);
  assert.ok(LLMS_TXT.length < 5800, String(LLMS_TXT.length));
});
