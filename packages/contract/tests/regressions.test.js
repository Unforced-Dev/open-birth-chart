// Regression tests: each failed before its fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEnvelope, buildBondEnvelope, renderMarkdown, renderPromptCard, timingOn, decodeShareUrl, normalizePerson,
  findNeutralViolations, findNeutralTextViolations, mergeChapterSamples, SYSTEMS
} from '../index.js';
import { guardedLabels } from '../engine.js';
import { BIRTHS, byId, envelope, bond, CORPUS } from './helpers/fixtures.js';

const NOW = '2026-12-16T09:00:00Z';

test('privacy: includeBirth false leaves no birth time, window, zone, offset, date or place anywhere', () => {
  for (const b of BIRTHS) {
    const p = normalizePerson(b.person);
    const secrets = [p.date, p.place, p.iana, p.name, p.time.time, p.time.window?.start, p.time.window?.end,
      p.lat != null ? String(p.lat) : null, p.lon != null ? String(p.lon) : null].filter(Boolean);
    const o = { includeBirth: false, neutralNames: true };
    const other = BIRTHS[(BIRTHS.indexOf(b) + 5) % 10];
    const all = [
      envelope(b, o), ...SYSTEMS.map((system) => envelope(b, { kind: 'chart', system, detail: 'full', ...o })),
      envelope(b, { kind: 'chord', body: 'sun', ...o }), envelope(b, { kind: 'timing', scan: 'hero', detail: 'full', ...o }),
      bond(b, other, o), bond(other, b, o)
    ];
    for (const e of all) {
      const task = { profile: 'chapter', timing: 'chapter', chart: 'plate', chord: 'chord', bond: 'bond' }[e.kind];
      // "12:00 UTC" is the engine's reading of a bare date in sky labels, not anyone's birth time.
      const clean = (t) => t.replaceAll('12:00 UTC', '');
      const texts = { json: clean(JSON.stringify({ ...e, generatedAt: null })), md: clean(renderMarkdown(e).replace(/generated \S+/, '')), card: clean(renderPromptCard(e, { task, names: 'neutral' })) };
      for (const [where, text] of Object.entries(texts)) {
        for (const s of secrets) assert.ok(!text.includes(s), `${b.id} ${e.kind} ${where}: contains ${JSON.stringify(s)}`);
      }
      for (const u of [e.uncertainty].flat()) {
        assert.deepEqual([u.birthTime.nominal, u.birthTime.window, u.timezone.iana, u.timezone.utcOffset], [null, null, null, null]);
        assert.ok(u.birthTime.certainty && u.notes.length >= 1, 'certainty and the notes are still there');
      }
    }
    // An open envelope still states them, and a card made from it does not unless asked.
    const open = envelope(b, { kind: 'chart', system: 'hd' });
    const card = renderPromptCard(open, { task: 'plate' });
    for (const s of [p.time.time, p.time.window?.start, p.iana, p.date].filter(Boolean)) assert.ok(!card.includes(s), `${b.id}: the default card contains ${s}`);
    if (p.time.certainty === 'exact') assert.equal(open.uncertainty.birthTime.nominal, p.time.time);
  }
});

test('duplicates: chapter ids are unique when two passes are one chapter at another birth-time sample', () => {
  const cases = [
    { date: '1970-12-25', time: { certainty: 'approximate', window: { start: '07:01', end: '07:38' } }, iana: 'America/New_York', lat: 12.26, lon: 159.38 },
    { date: '1989-04-18', time: { certainty: 'unknown' }, iana: 'America/New_York' },
    ...BIRTHS.map((b) => b.person)
  ];
  for (const person of cases) {
    const t = buildEnvelope({ kind: 'timing', person, now: NOW, detail: 'full' });
    const idsSeen = t.data.chapters.map((c) => c.id);
    assert.equal(new Set(idsSeen).size, idsSeen.length, `${person.date}: ${idsSeen.filter((x, i) => idsSeen.indexOf(x) !== i)}`);
    assert.equal(t.page.total, idsSeen.length);
  }
  const autumn = buildEnvelope({ kind: 'timing', person: cases[0], now: NOW, detail: 'full' }).data.chapters
    .filter((c) => c.editorialId === 'transit.saturn.square.mercury' && c.end > '2026-09-01');
  assert.equal(autumn.length, 1, 'the two autumn passes are one chapter, once');
  assert.deepEqual([autumn[0].start, autumn[0].end, autumn[0].peaks, autumn[0].datePrecision], ['2026-09-20', '2027-02-22', ['2026-10-16', '2027-02-02'], 'day'],
    'and a 37-minute window does not blur its dates to a month');
  assert.equal(autumn[0].certain.length, 2, 'certain on each pass, not across the gap between them');
  assert.deepEqual(autumn[0].certain[0], { start: '2026-09-20', end: '2026-11-17' });

  // The rule itself: two midpoint chapters that both match one wider chapter elsewhere become one.
  const ch = (start, end, peak) => ({ editorialId: 'transit.saturn.square.sun', kind: 'transit', point: 'sun', start, end, peaks: [peak], weight: 0.9, cause: 'sky.saturn' });
  const merged = mergeChapterSamples([
    [ch('2026-09-20', '2027-02-22', '2026-10-10')],
    [ch('2026-09-22', '2026-10-30', '2026-10-10'), ch('2026-12-20', '2027-02-20', '2027-01-15')],
    [ch('2026-09-21', '2027-02-21', '2026-10-10')]
  ], { certainty: 'approximate', anglesOmitted: false });
  assert.equal(merged.length, 1);
  assert.deepEqual([merged[0].start, merged[0].end], ['2026-09-20', '2027-02-22']);
  assert.deepEqual(merged[0].peaks, ['2026-10-10', '2027-01-15']);
  assert.equal(merged[0].dateSpreadDays, 2);
  assert.deepEqual(merged[0].certain, [{ start: '2026-09-22', end: '2026-10-30' }, { start: '2026-12-20', end: '2027-02-20' }], 'certain on each pass; nothing between the passes is claimed');
});

test('hero scan: the profile says how far it looked, and marks a start it could not reach', () => {
  for (const b of BIRTHS) {
    const e = envelope(b, { detail: 'full' });
    assert.deepEqual(e.data.scan, { kind: 'hero', from: e.asOf, to: envelope(b, { kind: 'timing', scan: 'hero' }).data.range.to });
    if (e.data.rightNow.quietSky) assert.equal(e.data.rightNow.scannedTo, e.data.scan.to, 'next: null means none before scannedTo');
    else assert.equal(e.data.rightNow.scannedTo, undefined);
    const full = envelope(b, { kind: 'timing', detail: 'full' }).data.chapters;
    for (const c of e.data.chapters) {
      if (c.startOpen) continue;
      const same = full.filter((f) => f.editorialId === c.editorialId && f.start <= c.end && c.start <= f.end);
      assert.equal(same.length, 1, `${b.id} ${c.id}: one chapter of the full scan is the same event`);
    }
  }
  // Tromsø: Pluto square Mars began 2025-12-08, 373 days before the as-of date. The engine follows an
  // open arc back 365 days, so the hero scan can only say "on or before".
  const hero = envelope(byId('exact-tromso'), { detail: 'full' }).data.chapters.find((c) => c.editorialId === 'transit.pluto.square.mars');
  const full = envelope(byId('exact-tromso'), { kind: 'timing', detail: 'full' }).data.chapters.find((c) => c.editorialId === 'transit.pluto.square.mars');
  assert.deepEqual([hero.start, hero.startOpen, full.start, full.startOpen], ['2025-12-16', true, '2025-12-08', undefined]);
  assert.match(renderMarkdown(envelope(byId('exact-tromso'), { detail: 'full' })), /- Dates: on or before 2025-12-16 to 2027-02-25/);
  assert.match(renderMarkdown(envelope(byId('exact-nyc'))), /No next chapter starts by 2027-01-15, as far as this scan looked\./);
});

test('bond id: what is computed is in the id', () => {
  const [a, b] = [byId('exact-nyc').person, byId('exact-tromso').person];
  const free = buildBondEnvelope({ a, b, now: NOW });
  const paid = buildBondEnvelope({ a, b, now: NOW, entitlements: { relationalTimeline: true } });
  const bare = buildBondEnvelope({ a, b, now: NOW, includeTiming: false });
  assert.equal(new Set([free.id, paid.id, bare.id]).size, 3);
  assert.equal(buildBondEnvelope({ a, b, now: NOW, detail: 'full' }).id, free.id, 'detail is a view of the same calculation');
});

test('wall: the shapes that used to slip through', () => {
  const { triads } = guardedLabels();
  const [w1, w2, w3] = triads[0];
  const red = {
    'all capitals in one string': { label: `${w1.toUpperCase()} ${w2.toUpperCase()}` },
    'a list of objects': { items: [{ label: w1 }, { label: w2 }, { label: w3 }] },
    'nested lists': { items: [[w1], [w2], [w3]] },
    'joined by a hyphen': { label: `${w1}-${w2}` },
    'as keys': { [w1]: 1, [w2]: 2 }
  };
  for (const [what, value] of Object.entries(red)) assert.ok(findNeutralViolations(value).length > 0, what);
  assert.ok(findNeutralTextViolations(`- ${w1}\n- ${w2}\n- ${w3}`).length > 0, 'one word to a line');
  assert.ok(findNeutralTextViolations(`${w1}\n\n${w3}`).length > 0, 'with a blank line between');

  // Ordinary English must not make an approved entry throw in production.
  const green = ['Gift yourself time this month.', 'Shadow work is a Jungian term.', 'A gifted listener.', `${w1} is one word, alone.`,
    'What would you give if nobody was keeping count?', 'The rising sign changes about every two hours.'];
  for (const text of green) assert.deepEqual(findNeutralViolations({ tension: text }), [], text);
  assert.deepEqual(findNeutralViolations({ gifted: true, shadowing: 1 }), [], 'keys that only start with the same letters');
  // The structural words themselves are standard terms; only the 64 triads' labels need the credit.
  for (const text of ['From Shadow to Gift', 'the Shadow of this key', 'Shadow: x', 'GIFT']) assert.deepEqual(findNeutralViolations({ t: text }), [], text);
  assert.deepEqual(findNeutralViolations({ shadows: ['x'], giftName: 'x' }), [], 'keys named after the structural words');
  assert.deepEqual(findNeutralTextViolations(renderMarkdown(envelope(byId('exact-tromso'), { corpus: CORPUS, detail: 'full' })), { mask: ['Ingrid Solheim', 'Tromsø, Norway'] }), []);
});

test('timingOn: nothing stale is carried to another day', () => {
  for (const b of [byId('approx-denver-3h'), byId('exact-tromso'), byId('exact-sydney')]) {
    const base = envelope(b, { kind: 'timing', detail: 'full' });
    const then = '2027-01-25';   // 40 days on
    const moved = timingOn(base.data, then);
    const fresh = buildEnvelope({ kind: 'timing', person: b.person, now: b.now, asOf: then, detail: 'full' }).data;
    assert.equal(moved.asOf, then);
    assert.deepEqual(moved.weather, [], "today's sky is not shown for another day");
    if (moved.era) assert.deepEqual([moved.era.mahadasha.id, moved.era.antardasha.id], [fresh.era.mahadasha.id, fresh.era.antardasha.id], `${b.id}: an era that is kept is the right one`);
    const freshById = new Map(fresh.chapters.map((c) => [c.id, c]));
    const chapterIds = new Set(fresh.chapters.map((c) => c.id));
    let compared = 0;
    for (const c of moved.chapters) {
      const f = freshById.get(c.id);
      if (!f) continue;
      const fRelated = f.related.filter((r) => chapterIds.has(r) && moved.chapters.some((m) => m.id === r));
      const mRelated = c.related.filter((r) => chapterIds.has(r));
      assert.deepEqual(mRelated.sort(), fRelated.sort(), `${b.id} ${c.id}: related`);
      compared++;
    }
    assert.ok(compared >= 20);
    assert.equal(timingOn(base.data, base.asOf), base.data, 'the same day is the same data');
  }
  const denver = envelope(byId('approx-denver-3h'), { kind: 'timing', detail: 'full' });
  assert.equal(denver.data.era.antardasha.id, 'dasha.venus.venus');
  assert.equal(timingOn(denver.data, '2027-01-25').era, null, 'the sub-period changed in between, so the old one is not shown');
});

test('two people with one first name, strict URL numbers, range checks, a window ending in a repeated hour', () => {
  const sam = (family, date) => ({ date, name: `Sam ${family}`, time: { certainty: 'exact', time: '10:00' }, utcOffset: 0 });
  const card = renderPromptCard(buildBondEnvelope({ a: sam('Lee', '1990-01-01'), b: sam('Roy', '1991-02-02'), now: NOW }), { task: 'bond' });
  assert.match(card, /people:\n  - Person A\n  - Person B/);
  assert.match(card, /uncertainty:\n  Person A: .+\n  Person B: /);

  for (const bad of ['/chart?d=1990-06-15&lat=0x10&lon=1', '/chart?d=1990-06-15&tz=0b11', '/chart?d=1990-06-15&tz=two', '/chart?d=1990-06-15&lat=1,5&lon=2', '/chart?d=1990-06-15&tc=exact']) {
    assert.throws(() => decodeShareUrl(bad), RangeError, bad);
  }
  assert.equal(decodeShareUrl('/chart?d=1990-06-15&t=14:30&tz=-4.5&lat=.5&lon=-74.006').person.utcOffset, -4.5);
  assert.equal(decodeShareUrl('/chart?d=1990-06-15&lat=+&lon=%20').person.lat, undefined, 'blank coordinates are no coordinates, not 0, 0');
  const loose = decodeShareUrl('/chart?d=1990-06-15&t=14:30&tz=+2&lat= 40.7&lon=-74.').person;   // an unencoded + arrives as a space
  assert.deepEqual([loose.utcOffset, loose.lat, loose.lon], [2, 40.7, -74]);

  const person = byId('exact-nyc').person;
  const timing = (scan) => buildEnvelope({ kind: 'timing', person, now: NOW, scan });
  assert.throws(() => timing({ from: '2027-01-10' }), /must contain the as-of date/);
  assert.throws(() => timing({ from: '2026-12-01', to: '2026-12-10' }), /must contain the as-of date/);
  assert.throws(() => timing({ from: '2024-01-01' }), /at most 366 days/);
  assert.throws(() => timing('week'), RangeError);
  assert.deepEqual(timing({ from: '2026-12-01', to: '2027-01-31' }).data.range, { from: '2026-12-01', to: '2027-01-31' });

  const fallBack = normalizePerson({ date: '2021-11-07', time: { certainty: 'approximate', window: { start: '00:10', end: '01:30' } }, iana: 'America/New_York' });
  assert.equal(fallBack.timezone.ambiguous, true, '01:30 happened twice that night');
});

// ---- second passes, privacy, wall and paging ------------------------------------------------------------------------------

test('certain: a chapter active at every sample is Right Now on its second pass too', () => {
  const person = { date: '1959-11-22', time: { certainty: 'approximate', window: { start: '06:36', end: '18:36' } }, utcOffset: 4, lat: -6.63, lon: -45.14 };
  const t = buildEnvelope({ kind: 'timing', person, now: '2026-04-16T09:00:00Z', detail: 'full' });
  assert.equal(t.data.rightNow.quietSky, undefined);
  const lead = t.data.chapters.find((c) => c.id === t.data.rightNow.chapterId);
  assert.ok(lead.certain.length >= 2 && lead.certain.some((s) => s.start <= t.asOf && t.asOf <= s.end));
  assert.equal(lead.score >= 0.45, true);
});

test('privacy: without birth details no Places line says how far it is from the birth place', () => {
  for (const b of BIRTHS.filter((x) => x.tags.includes('exact'))) {
    const o = { includeBirth: false, neutralNames: true };
    for (const e of [envelope(b, { detail: 'full', ...o }), envelope(b, { kind: 'chart', system: 'places', detail: 'full', ...o }), envelope(b, { kind: 'chord', body: 'sun', ...o }), envelope(b, o)]) {
      assert.ok(!JSON.stringify(e).includes('distanceDeg'), `${b.id} ${e.kind}`);
      assert.ok(!renderMarkdown(e).includes('from the birth place'));
    }
    const open = envelope(b, { kind: 'chart', system: 'places', detail: 'full' });
    assert.ok(JSON.stringify(open).includes('distanceDeg'), 'an open envelope keeps it');
    const card = renderPromptCard(open, { task: 'plate' });
    assert.ok(!card.includes('from the birth place') && card.includes('note: the first 12 of 40 lines'), 'a card carries it only with birth data');
    assert.match(renderPromptCard(open, { task: 'plate', includeBirth: true }), /note: "the 12 lines nearest the birth place, of 40"/);
    // The private summary must not pick its three lines by nearness either.
    const priv = envelope(b, o).data.systems.places.map((f) => f.id);
    assert.deepEqual(priv, [...envelope(b, { kind: 'chart', system: 'places', ...o }).data.facts.map((f) => f.id)].sort().slice(0, 3));
  }
});

test('wall: ordinary prose passes; terms and engine-shaped data do not', () => {
  const { triads } = guardedLabels();
  const prose = ['an offering of fire', 'A string of lights', 'a ring of light around the Moon', 'offspring of union', 'A spring of water',
    'Commitment comes first. Devotion follows.', 'Intuition speaks first. Clarity comes after the wave settles.',
    'Authority here means your own inner sense. Control is not the point.', 'Conflict at home? Peace starts with listening.', 'Stress is high. Stillness helps.'];
  for (const text of prose) assert.deepEqual(findNeutralViolations({ tension: text }), [], text);
  assert.deepEqual(findNeutralViolations({ headline: 'Commitment', tension: 'Devotion is a practice, not a mood.' }), []);
  // Every triad, as two sentences that each open with one of its words: plain English, never a throw.
  for (const t of triads) {
    const [a, b] = [...new Set(t)];
    if (b) assert.deepEqual(findNeutralViolations({ tension: `${a} comes first. ${b} follows.` }), [], `${a} / ${b}`);
  }
  const [w1, w2, w3] = triads[0];
  const red = [
    { low: { label: w1 }, mid: { label: w2 }, high: { label: w3 } }, [{ key: 1, label: w1 }, { key: 1, label: w2 }],
    { t: `**${w1}** / **${w2}**` }, { t: `${w1} and ${w2}` }, { t: `from ${w1} to ${w3}` },
    { t: 'the Ring of Fire' }, { t: 'RING OF FIRE' }, { spectrum: 'x' }, { shadow: w1 }
  ];
  for (const value of red) assert.ok(findNeutralViolations(value).length > 0, JSON.stringify(value).replace(/[a-z]/g, 'x'));
});

test('timing pages: the Right Now chapter travels with every page, so a card can always be made', () => {
  for (const b of BIRTHS) {
    let cursor = null;
    do {
      const e = envelope(b, { kind: 'timing', cursor });
      if (e.data.rightNow.chapterId) {
        assert.equal(e.data.lead.id, e.data.rightNow.chapterId, b.id);
        assert.match(renderPromptCard(e, { task: 'chapter' }), new RegExp(`id: "${e.data.lead.id}"`));
        assert.ok(renderMarkdown(e).includes(`- id: \`${e.data.lead.id}\``));
      } else assert.equal(e.data.lead, null);
      cursor = e.page.cursor;
    } while (cursor);
  }
});

test('R2: scan none or a list is refused; a quiet day reached by Time Travel keeps the natal insight', () => {
  const person = byId('exact-tromso').person;
  assert.throws(() => buildEnvelope({ kind: 'timing', person, now: NOW, scan: 'none' }), RangeError);
  assert.throws(() => buildEnvelope({ kind: 'timing', person, now: NOW, scan: ['2026-01-01'] }), RangeError);
  const base = envelope(byId('exact-tromso'), { kind: 'timing', detail: 'full' });
  assert.equal(base.data.rightNow.quietSky, undefined);
  const quietDay = ['2027-12-17', '2027-11-01', '2027-09-01', '2027-07-01', '2026-01-01'].map((d) => timingOn(base.data, d)).find((t) => t.rightNow.quietSky);
  if (quietDay) assert.equal(quietDay.rightNow.natalInsight, 'natal.hd.type');
  assert.equal(base.data.natalInsight, 'natal.hd.type');
});

// ---- label columns and two-word runs ------------------------------------------------------------------------------

test('wall: a column of labels under neutral keys, two-word runs, and prose that must still pass', () => {
  const { triads } = guardedLabels();
  const [a, b, c] = triads[0];
  const gifts = triads.map((t) => t[1]);
  const red = {
    'bare words as values of one object': { lifeWork: gifts[0], evolution: gifts[1] },
    'bare words under number keys': { 12: gifts[3], 11: gifts[4] },
    'one column of labels in a list of objects': [{ sphere: 'x', label: gifts[0] }, { sphere: 'y', label: gifts[1] }, { sphere: 'z', label: gifts[2] }],
    'one column of labels in an object of objects': { lifeWork: { key: 1, label: gifts[0] }, evolution: { key: 2, label: gifts[1] }, radiance: { key: 3, label: gifts[2] } },
    'six labels in one string': { t: gifts.slice(0, 6).join(', ') },
    "the engine's summary line": { t: `Life: 12.2 (${gifts[0]}), Evolution: 11.2 (${gifts[1]}), Radiance: 3.1 (${gifts[2]})` },
    'two words, a space': { t: `${a} ${b}` }, 'two words, brackets': { t: `${a} (${b})` }, 'two words, a line break': { t: `${a}\n${b}` },
    'becomes': { t: `${a} becomes ${b}` }, 'vs': { t: `${a} vs ${b}` }, 'bullet': { t: `${a} • ${b}` },
    'glued by decoration': { t: `${a}_${b}_${c}` }, 'glued by a star': { t: `${a}*${b}` },
    'Ring Of': { t: 'Ring Of Fire' }
  };
  for (const [what, value] of Object.entries(red)) assert.ok(findNeutralViolations(value).length > 0, what);

  for (const t of triads) {
    const [x, y] = [...new Set(t)];
    if (!y || findNeutralViolations({ t: `${x} is one word.` }).length) continue;   // a triad made of listed coinages throws on one word, rightly
    assert.deepEqual(findNeutralViolations({ t: `${x}, after all, comes first. ${y}, in time, follows.` }), [], 'openers with a comma');
    assert.deepEqual(findNeutralViolations({ headline: `${y} takes time`, tension: `${x} is what this can feel like.` }), [], 'openers in two fields');
    assert.deepEqual(findNeutralTextViolations(`headline: ${y} takes time\ntension: ${x} is what this can feel like.`), [], 'the same two fields as a card prints them');
  }
  assert.deepEqual(findNeutralViolations({ t: '- Gift yourself an hour.' }), []);
});

test('R3: a private Places band does not give the window length; timingOn moves the lead chapter with the day', () => {
  const london = byId('approx-london-20m');
  const open = envelope(london, { kind: 'chart', system: 'places', detail: 'full' });
  const priv = envelope(london, { kind: 'chart', system: 'places', detail: 'full', includeBirth: false });
  assert.ok(JSON.stringify(open).includes('bandDeg') && !JSON.stringify(priv).includes('bandDeg'));
  assert.ok(priv.data.facts.every((f) => f.sensitivity === 'timeSensitive'), 'it still says the lines move with the birth time');

  const base = envelope(byId('exact-tromso'), { kind: 'timing', detail: 'full' });
  for (const day of ['2026-03-01', '2027-06-01', '2027-12-01']) {
    const moved = timingOn(base.data, day);
    assert.equal(moved.lead?.id ?? null, moved.rightNow.chapterId ?? null, day);
    if (moved.lead) assert.equal(moved.lead.phase, moved.chapters.find((c) => c.id === moved.lead.id).phase);
  }
});

test('R3b wall: labelled key-value text, a column of labels in the fact shape, two labels of different keys in one line', () => {
  const { triads } = guardedLabels();
  const [a, b] = triads[0];
  const gifts = triads.map((t) => t[1]);
  assert.ok(findNeutralViolations({ note: `Low: ${a}. Middle: ${b}.` }).length > 0, 'key: value pairs in one string');
  assert.ok(findNeutralViolations({ t: `Keys 15 (${gifts[14]}) and 10 (${gifts[9]}) form a pair.` }).length > 0, 'two labels of different keys');
  const chart = JSON.parse(JSON.stringify(envelope(byId('exact-nyc'), { kind: 'chart', system: 'gk', detail: 'full' })));
  delete chart.attribution;   // a chart with its credit may carry labels; without it, not one column of them
  chart.data.facts.forEach((f, i) => { delete f.value.spectrum; delete f.value.codonRing.name; f.value.label = gifts[i]; });
  assert.ok(findNeutralViolations(chart).length > 0, 'a label on every fact');
  assert.throws(() => renderMarkdown(chart), /Neutrality/);
  assert.ok(findNeutralTextViolations(gifts.slice(0, 5).map((g, i) => `- Sphere ${i}: 12.${i} ${g}`).join('\n')).length > 0, 'the same column as a bullet list');
  assert.ok(findNeutralTextViolations(gifts.slice(0, 5).map((g, i) => `| Sphere ${i} | 12.${i} | ${g} |`).join('\n')).length > 0, 'and as table rows');
  for (const text of [`> ${a} comes first. ${b} follows.`, `1) ${a} helps. 2) ${b} helps more.`, `## ${a} first\n\n${b} follows in time.`]) {
    assert.deepEqual(findNeutralTextViolations(text), [], 'quoted, numbered and headed prose passes');
  }
});
