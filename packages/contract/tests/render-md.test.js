// The .md export and the prompt cards: honest about uncertainty, deterministic, small.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, renderPromptCard, formatValue, formatFact, formatChapterDates, toYaml, findBannedWords, CARD_TASKS, CARD_TOKEN_LIMIT, RULES, SYSTEMS, buildEnvelope, CONTRACT_VERSION } from '../index.js';
import { BIRTHS, byId, envelope, allKinds, bond, CORPUS } from './helpers/fixtures.js';

const tokens = (s) => Math.ceil(s.length / 4);
const section = (md, title) => { const i = md.indexOf(`## ${title}`); assert.ok(i >= 0, `section "${title}"`); return i; };

test('every kind renders for every fixture, deterministically, and ends with how it was computed', () => {
  for (const b of BIRTHS) {
    for (const e of [...allKinds(b, { corpus: CORPUS, detail: 'standard' }), bond(b, BIRTHS[(BIRTHS.indexOf(b) + 4) % 10], { corpus: CORPUS, entitlements: { relationalTimeline: true } })]) {
      const md = renderMarkdown(e);
      assert.equal(md, renderMarkdown(JSON.parse(JSON.stringify(e))), 'the same bytes from the envelope after a JSON round trip');
      assert.match(md, /^# /);
      // Allow canonical editorial IDs ending in `.undefined` (hd.center.<center>.undefined) while catching unrendered JS undefined.
      const mdSansCenterId = md.replace(/hd\.center\.[a-z-]+\.undefined/g, 'hd.center.<c>.<open>');
      assert.ok(!/undefined|\[object Object\]|NaN/.test(mdSansCenterId), `${b.id} ${e.kind}: no unrendered value\n${mdSansCenterId.match(/.*(undefined|\[object Object\]|NaN).*/)?.[0]}`);
      assert.ok(md.includes(`- natalengine@1.8.2 · astronomy-engine (VSOP87) · contract ${CONTRACT_VERSION} · corpus editorial@test.0`));
      assert.ok(md.includes(`Envelope \`${e.id}\` · as of ${e.asOf}`));
      assert.ok(md.includes(`- JSON: ${e.links.json}`));
      assert.ok(md.endsWith('\n') && !md.includes('\n\n\n'));
    }
  }
});

test('the uncertainty notes come before any fact, on every export', () => {
  for (const b of BIRTHS) {
    for (const e of allKinds(b, { detail: 'standard' })) {
      const md = renderMarkdown(e);
      const notes = section(md, 'What is certain and what is not');
      const firstTable = md.indexOf('| ');
      const rightNow = md.indexOf('## Right now');
      assert.ok(firstTable === -1 || notes < firstTable, `${b.id} ${e.kind}`);
      assert.ok(rightNow === -1 || notes < rightNow);
      for (const n of e.uncertainty.notes) assert.ok(md.includes(`- ${n}`), 'every note is printed in full');
    }
  }
});

test('profile: Right Now or Quiet Sky, lenses named as the same event, the rules, each system', () => {
  const live = renderMarkdown(envelope(byId('exact-tromso'), { corpus: CORPUS, detail: 'standard' }));
  assert.match(live, /## Right now\n\n### Headline for cycle\.neptune\.square\n\n- Fact: Neptune square birth Neptune \(90°\) · 1\.56° from exact on 2026-12-16, closing\n- Dates: 2026-03-04 to 2027-04-23 · peaks 2026-04-28, 2026-09-19, 2027-02-28/);
  assert.match(live, /- Same event in Jyotish notation \(2026-12-16\): Neptune is in sidereal Pisces/);
  assert.match(live, /- Also from the same cause, as separate events: `ch:/);
  assert.match(live, /## What the traditions say/);
  for (const r of RULES) assert.ok(live.includes(`- ${r}`));
  for (const title of ['Human Design', 'Gene Keys', 'Tropical astrology', 'Vedic astrology \\(Jyotish\\)', 'Vedic D9 \\(Navamsha\\)', "Today's sky note", 'Places \\(astrocartography\\)']) assert.ok(new RegExp(`\\n## ${title}`).test(live), title);

  const quiet = renderMarkdown(envelope(byId('exact-ushuaia')));
  assert.match(quiet, /\*\*Quiet Sky\.\*\* No slow planet is close to this chart on the as-of date\.\nNext: `ch:transit\.uranus\.square\.venus@2026-11-17`, from 2026-11-17\.\nLead natal insight: `natal\.hd\.type`\./);
  const noCopy = renderMarkdown(envelope(byId('exact-tromso')));
  assert.match(noCopy, /### Neptune square birth Neptune \(90°\)/, 'no editorial: the fact is the heading');
  assert.match(noCopy, /- We haven't written about this yet\./);
  assert.ok(!noCopy.includes('## What the traditions say'));
});

test('time-sensitive and unknown values read honestly', () => {
  assert.equal(formatFact({ value: null, alternatives: [{ sign: 'Leo' }, { sign: 'Virgo' }] }), 'one of: Leo · Virgo');
  assert.equal(formatFact({ value: null }), 'needs birth time');
  assert.equal(formatFact({ value: { sign: 'Leo', degree: 29.9 }, alternatives: [{ sign: 'Virgo' }] }), 'Leo 29.9° (or: Virgo)');
  assert.equal(formatValue({ gate: 12, line: 3 }), '12.3');
  assert.equal(formatValue({ gate: 12 }), 'gate 12');
  assert.equal(formatValue({ key: 12, line: 3 }), '12.3');
  assert.equal(formatValue({ sign: 'Vrishabha', westernName: 'Taurus', nakshatra: 'Rohini', pada: 2, house: 10 }), 'Vrishabha (Taurus) · Rohini pada 2 · house 10');
  assert.equal(formatValue(null), '');
  const month = { start: '2026-10-03', end: '2027-03-09', peaks: [], datePrecision: 'month', dateSpreadDays: 20 };
  assert.match(formatChapterDates(month), /^about \w+ 2026 to \w+ 2027$/);
  assert.equal(formatChapterDates({ ...month, datePrecision: 'approx', dateSpreadDays: 8, peaks: ['2027-01-14'] }), '2026-10-03 to 2027-03-09 · peak 2027-01-14 (give or take 8 days: the birth time is not exact)');

  const md = renderMarkdown(envelope(byId('unknown-mumbai'), { kind: 'chart', system: 'vedic', detail: 'standard' }));
  // The sensitivity column says it in words for this birth time (JSON keeps 'timeSensitive').
  assert.match(md, /\| Moon \| one of: .+ \| varies by time of day \| `natal\.vedic\.moon` \|/);
  const denver = renderMarkdown(envelope(byId('approx-denver-3h'), { detail: 'standard' }));
  assert.match(denver, /give or take \d+ days: the birth time is not exact/);
  const mumbaiTiming = renderMarkdown(envelope(byId('unknown-mumbai'), { kind: 'timing', scan: 'hero' }));
  assert.match(mumbaiTiming, /## Era \(Vimshottari periods\)\n\n_Left out; see the notes above\._/);
});

test('a table cell cannot be broken by a pipe or a newline in a name', () => {
  const p = { ...byId('exact-nyc').person, name: 'Ada | Lindqvist\nJr' };
  const md = renderMarkdown(buildEnvelope({ kind: 'chord', body: 'sun', person: p, now: '2026-12-16T09:00:00Z' }));
  const md2 = renderMarkdown(bond({ id: 'pipe', person: p, now: '2026-12-16T09:00:00Z' }, byId('exact-tromso')));
  for (const line of md2.split('\n').filter((l) => l.startsWith('| ') && l.includes('compromise'))) assert.equal(line.split(/(?<!\\)\|/).length, 7, line);
  assert.ok(md.startsWith('# One position, five notations: sun: Ada'));
});

test('timing export says which page it is', () => {
  const md = renderMarkdown(envelope(byId('exact-tromso'), { kind: 'timing' }));
  assert.match(md, /## Chapters \(10 of 54\)/);
  assert.match(md, /More: add `cursor=c10\.all\.[a-z0-9]+`\./);
  assert.match(md, /Range: 2025-12-15 to 2027-12-17\. Separate causes active on the as-of date: `/);
});

test('prompt cards: the four tasks, inside their token ceilings, with rules, data and a starter', (t) => {
  assert.deepEqual(CARD_TASKS, ['chapter', 'plate', 'chord', 'bond']);
  const max = { chapter: 0, plate: 0, chord: 0, bond: 0 };
  for (const b of BIRTHS) {
    const cards = {
      chapter: renderPromptCard(envelope(b, { corpus: CORPUS, detail: 'standard' }), { task: 'chapter' }),
      chord: renderPromptCard(envelope(b, { kind: 'chord', body: 'moon' }), { task: 'chord' }),
      bond: renderPromptCard(bond(b, BIRTHS[(BIRTHS.indexOf(b) + 4) % 10]), { task: 'bond' }),
      ...Object.fromEntries(SYSTEMS.map((s) => [`plate:${s}`, renderPromptCard(envelope(b, { kind: 'chart', system: s }), { task: 'plate' })]))
    };
    for (const [name, card] of Object.entries(cards)) {
      const task = name.split(':')[0];
      max[task] = Math.max(max[task], tokens(card));
      assert.ok(tokens(card) <= CARD_TOKEN_LIMIT[task], `${b.id} ${name}: ${tokens(card)} tokens, ceiling ${CARD_TOKEN_LIMIT[task]}`);
      assert.match(card, /^You are helping me reflect on my own birth chart data from natal\.unforced\.dev\.\nRules: use only the values below; anything marked omitted is unknown/);
      assert.match(card, /\n<data>\n[\s\S]+\n<\/data>\n\n\S/);
      assert.match(card, /This is reflection, not advice\./);
      assert.match(card, /Tip: connect Open Birth Chart to your AI once and skip the copying: https:\/\/natal\.unforced\.dev\/connect\n$/);
      assert.ok(card.includes('uncertainty:'), `${b.id} ${name}: the card carries the uncertainty line`);
      assert.deepEqual(findBannedWords(card), [], `${b.id} ${name}`);
      assert.ok(!/undefined|\[object Object\]/.test(card));
      assert.ok(!card.includes(b.person.date), `${b.id} ${name}: no birth date unless asked for`);
    }
  }
  t.diagnostic(`largest card, tokens (chars ÷ 4): ${JSON.stringify(max)}; ceilings ${JSON.stringify(CARD_TOKEN_LIMIT)}`);
});

test('prompt cards: chapter choice, Quiet Sky, names, birth details only on request', () => {
  const e = envelope(byId('exact-tromso'), { corpus: CORPUS, detail: 'standard' });
  const second = e.data.chapters[1];
  assert.ok(renderPromptCard(e, { task: 'chapter', chapterId: second.id }).includes(`id: "${second.id}"`));
  assert.throws(() => renderPromptCard(e, { task: 'chapter', chapterId: 'ch:transit.saturn.square.sun@1999-01-01' }), RangeError);
  assert.throws(() => renderPromptCard(e, { task: 'plate' }), /needs a chart envelope/);
  assert.throws(() => renderPromptCard(e, { task: 'horoscope' }), RangeError);
  assert.match(renderPromptCard(e, { task: 'chapter' }), /reading:\n    tradition: Western astrology\n    headline: Headline for cycle\.neptune\.square/);
  assert.match(renderPromptCard(envelope(byId('exact-tromso')), { task: 'chapter' }), /reading: "not written yet; use the fact only"/);

  const quiet = renderPromptCard(envelope(byId('exact-ushuaia')), { task: 'chapter' });
  assert.match(quiet, /rightNow: "Quiet Sky: no slow planet is close to this chart today"\nnext: "ch:transit\.uranus\.square\.venus@2026-11-17 from 2026-11-17"\nnatalInsight: natal\.hd\.type/);

  const bd = bond(byId('exact-nyc'), byId('unknown-mumbai'));
  const card = renderPromptCard(bd, { task: 'bond' });
  assert.match(card, /people:\n  - Ada\n  - Sam/);
  assert.match(card, /note: There is no compatibility score\. Do not produce one\./);
  assert.match(card, /Help me prepare for a conversation with Sam\. Ask what's going on first\./);
  assert.match(card, /Sam: "Birth time unknown/);
  const neutral = renderPromptCard(bd, { task: 'bond', names: 'neutral' });
  assert.ok(!/Ada|Sam/.test(neutral) && /Person A/.test(neutral) && /conversation with Person B/.test(neutral));

  const withBirth = renderPromptCard(envelope(byId('exact-nyc'), { kind: 'chart', system: 'hd' }), { task: 'plate', includeBirth: true });
  assert.match(withBirth, /birth:\n  date: "1990-06-15"/);
  assert.match(withBirth, /\nSource: https:\/\/natal\.unforced\.dev\/chart\.md\?d=1990-06-15/);
  const priv = renderPromptCard(envelope(byId('exact-nyc'), { kind: 'chart', system: 'hd', includeBirth: false }), { task: 'plate', includeBirth: true });
  assert.ok(!priv.includes('1990-06-15') && !priv.includes('Source:'), 'a private envelope has no birth to include');
});

test('toYaml: strings that could be misread are quoted', () => {
  assert.equal(toYaml({ a: 'plain words', b: '12', c: 'yes', d: 'x: y', e: null, f: [], g: {}, h: [1, 'two'], i: { j: true } }),
    'a: plain words\nb: "12"\nc: "yes"\nd: "x: y"\ne: null\nf: []\ng: {}\nh:\n  - 1\n  - two\ni:\n  j: true');
  assert.equal(toYaml([{ a: 1, b: 2 }]), '- a: 1\n  b: 2');
});
