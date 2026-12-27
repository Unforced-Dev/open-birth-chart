/**
 * Tests — Living Timing, Milestone Return Chapters, 64 Daily Gate Micro-Notes,
 * RFC 5545 `/api/timing.ics` & `/api/v1/timing.ics`, BPE Token Estimator, and
 * `worker/readings.js` `started_at` / `status = 'pending'` Stale-Overwrite Guard.
 *
 * Includes explicit break-and-restore proofs on:
 * - `.ics` RFC 5545 escaping & 75-octet folding (CRLF injection & delimiter defense)
 * - `worker/readings.js` stale-overwrite guard (late gateway success & late gateway failure)
 * - Gene Keys IP neutrality filter across new Milestone Return + 64 Daily Gate entries
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import {
  buildEnvelope,
  assertNeutral,
  assertNeutralText,
  NeutralityError,
  chironLongitude,
  chironReturnArcs,
  milestoneFor
} from '@natal/contract';
import { lintEntry, checkIpWall } from '@natal/editorial/lint';
import { validateEntry } from '@natal/editorial/schema';
import { selectCorpus, resolve as resolveEditorialEntry } from '@natal/editorial/resolve';

import { defaultHandler } from '../worker/handler.js';
import { withSecurityHeaders } from '../worker/security.js';
import { loadRawCorpus } from '../worker/editorial.js';
import { escapeIcsText, foldIcsLine, unfoldIcs, renderTimingIcs, handleTimingIcs } from '../worker/ics.js';
import { executeTool, estimateBpeTokens, MCP_COMPACT_TOKEN_CEILING } from '../worker/mcp.js';
import { handleReadings } from '../worker/readings.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FIXED_NOW = '2026-12-16T12:00:00.000Z';
const UTF8 = new TextEncoder();

const runHttp = async (request, env) =>
  withSecurityHeaders(await defaultHandler.fetch(request, env), env);

function makeLocalD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const migDir = join(ROOT, 'migrations');
  for (const f of readdirSync(migDir).filter((n) => n.endsWith('.sql')).sort()) {
    db.exec(readFileSync(join(migDir, f), 'utf8'));
  }
  db.prepare(
    'INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)'
  ).run('u-living', 'Ada Living', 'living@example.test', FIXED_NOW, FIXED_NOW);
  db.prepare('INSERT INTO entitlements (user_id, plan, updated_at) VALUES (?, ?, ?)').run(
    'u-living',
    'personal',
    FIXED_NOW
  );
  db.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES ('u-living', 'p-ingrid', 'Ingrid Solheim', '1985-12-21', '10:15', 0, 69.6492, 18.9553, 1, 'Europe/Oslo', 'Tromsø, Norway', 1, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);
  db.prepare(`
    INSERT INTO obc_person_meta (user_id, person_id, time_certainty, is_self, updated_at)
    VALUES ('u-living', 'p-ingrid', 'exact', 1, ?)
  `).run(FIXED_NOW);
  // Private journal canary that MUST NEVER leak into /api/timing.ics!
  db.prepare(`
    INSERT INTO obc_notes (user_id, id, person_id, anchor_kind, anchor_date, body, author, ai_access, created_at, updated_at)
    VALUES ('u-living', 'note-canary', 'p-ingrid', 'date', '2026-12-16', 'PRIVATE_JOURNAL_CANARY_DO_NOT_LEAK_925', 'person', 0, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);

  return {
    raw: db,
    prepare(sql) {
      const stmt = db.prepare(sql);
      return {
        async first() { return stmt.get() ?? null; },
        async all() { return { results: stmt.all() }; },
        async run() { return stmt.run(); },
        bind(...params) {
          return {
            async first() { return stmt.get(...params) ?? null; },
            async all() { return { results: stmt.all(...params) }; },
            async run() { return stmt.run(...params); }
          };
        }
      };
    }
  };
}

// ---------------------------------------------------------------------------
// 1. Life-Defining Milestone Return Chapters
// ---------------------------------------------------------------------------

test('Milestone Return corpus entries exist, stay status=reviewed, and pass lint + neutrality with 0 warnings', async () => {
  const raw = await loadRawCorpus();
  const requiredMilestoneIds = [
    'cycle.saturn.return-first',
    'cycle.saturn.return-second',
    'cycle.saturn.return',
    'cycle.uranus.opposition',
    'cycle.chiron.return',
    'cycle.jupiter.return',
    'cycle.nodal.return',
    'cycle.nodal.reversal'
  ];

  for (const id of requiredMilestoneIds) {
    const entry = raw.entries[id];
    assert.ok(entry, `Missing milestone editorial entry: ${id}`);
    assert.equal(entry.status, 'reviewed', `${id} must stay status="reviewed" (never approved)`);
    assert.equal(validateEntry(entry).valid, true, `${id} failed schema validation`);
    const lint = lintEntry(entry);
    assert.equal(lint.passed, true, `${id} failed style/IP lint: ${JSON.stringify(lint.errors)}`);
    assert.equal(lint.warnings.length, 0, `${id} has lint warnings: ${JSON.stringify(lint.warnings)}`);
    assertNeutral(entry);
    assertNeutralText([entry.headline, entry.tension, entry.question, entry.fact].join('\n'));
  }

  // Alias cycle.nodal.opposition resolves to cycle.nodal.reversal in staging and stays withheld in prod
  const staging = selectCorpus(raw, { allowReviewed: true });
  const prod = selectCorpus(raw, { allowReviewed: false });
  assert.equal(resolveEditorialEntry('cycle.nodal.opposition', staging).id, 'cycle.nodal.reversal');
  assert.equal(resolveEditorialEntry('cycle.saturn.return-first', prod).entry, null, 'production refuses reviewed');
  assert.equal(resolveEditorialEntry('cycle.chiron.return', prod).entry, null, 'production refuses reviewed');
});

test('Timing engine detects 1st Saturn Return, 2nd Saturn Return, Chiron Return, Uranus Opposition, Jupiter Return, and Nodal cycles with exact peak dates & reflection prompts', async () => {
  const raw = await loadRawCorpus();
  const staging = selectCorpus(raw, { allowReviewed: true });
  const prod = selectCorpus(raw, { allowReviewed: false });

  // 1st Saturn Return: born 1997-04-15 (Saturn ~11 deg Aries); in 2026-06-15 Saturn hits ~12 deg Aries
  const saturn1 = buildEnvelope({
    kind: 'timing',
    person: { date: '1997-04-15', time: { certainty: 'exact', time: '12:00' }, utcOffset: 0, lat: 51.5, lon: -0.1 },
    now: '2026-06-15T12:00:00Z',
    asOf: '2026-06-15',
    detail: 'full',
    scan: 'full',
    corpus: staging
  });
  const s1Chapter = saturn1.data.chapters.find((c) => c.milestone?.id === 'saturn-return-1');
  assert.ok(s1Chapter, 'Expected First Saturn Return chapter for 1997-04-15 in 2026');
  assert.equal(s1Chapter.editorialId, 'cycle.saturn.return-first');
  // The chapter id (a note/reading anchor) keeps the general cycle id from before milestones existed.
  assert.match(s1Chapter.id, /^ch:transit\.saturn\.conjunction\.saturn@\d{4}-\d{2}-\d{2}$/);
  assert.equal(s1Chapter.milestone.ordinal, 1);
  assert.ok(s1Chapter.peaks.length >= 1, 'First Saturn Return must have exact peak dates');
  assert.deepEqual(s1Chapter.resolved, ['cycle.saturn.return-first']);
  assert.equal(saturn1.editorial['cycle.saturn.return-first'].headline, 'First Saturn Return');
  assert.equal(saturn1.editorial['cycle.saturn.return-first'].question, null);

  // 2nd Saturn Return: born 1967-11-15 (Saturn ~6 deg Aries); in 2026-05-15 Saturn returns to ~9 deg Aries
  const saturn2 = buildEnvelope({
    kind: 'timing',
    person: { date: '1967-11-15', time: { certainty: 'exact', time: '12:00' }, utcOffset: 0, lat: 51.5, lon: -0.1 },
    now: '2026-05-15T12:00:00Z',
    asOf: '2026-05-15',
    detail: 'full',
    scan: 'full',
    corpus: staging
  });
  const s2Chapter = saturn2.data.chapters.find((c) => c.milestone?.id === 'saturn-return-2');
  assert.ok(s2Chapter, 'Expected Second Saturn Return chapter for 1967-11-15 in 2026');
  assert.equal(s2Chapter.editorialId, 'cycle.saturn.return-second');
  assert.equal(s2Chapter.milestone.ordinal, 2);
  assert.ok(s2Chapter.peaks.length >= 1);
  assert.equal(saturn2.editorial['cycle.saturn.return-second'].headline, 'Second Saturn Return');

  // Chiron Return: born 1975-11-05 (Chiron ~25.5 deg Aries); in 2026-12-16 Chiron is ~26 deg Aries
  const chironHero = buildEnvelope({
    kind: 'timing',
    person: { date: '1975-11-05', time: { certainty: 'exact', time: '12:00' }, utcOffset: 5.5, lat: 19.076, lon: 72.8777 },
    now: FIXED_NOW,
    asOf: '2026-12-16',
    detail: 'full',
    scan: 'hero',
    corpus: staging
  });
  const chironFull = buildEnvelope({
    kind: 'timing',
    person: { date: '1975-11-05', time: { certainty: 'exact', time: '12:00' }, utcOffset: 5.5, lat: 19.076, lon: 72.8777 },
    now: FIXED_NOW,
    asOf: '2026-12-16',
    detail: 'full',
    scan: 'full',
    corpus: staging
  });
  const chHero = chironHero.data.chapters.find((c) => c.milestone?.id === 'chiron-return');
  assert.ok(chHero, 'Expected active Chiron Return chapter in hero scan for 1975-11-05');
  const chFull = chironFull.data.chapters.find((c) => c.id === chHero.id);
  assert.ok(chFull, 'Expected matching Chiron Return chapter id in full scan for 1975-11-05');
  assert.equal(chHero.id, chFull.id, 'Hero and full scans must compute the exact same Chiron Return chapter id');
  assert.deepEqual(chHero.peaks, chFull.peaks, 'Hero and full scans must agree on Chiron Return exact peak dates');
  assert.equal(chHero.phase, chFull.phase);
  assert.equal(chHero.score, chFull.score);
  assert.ok(chFull.peaks.length >= 1, 'Chiron Return must carry exact peak date(s)');
  assert.deepEqual(chFull.lenses.map((l) => l.system), ['tropical', 'vedic', 'hd']);
  assert.deepEqual(chFull.resolved, ['cycle.chiron.return']);
  assert.equal(chironFull.editorial['cycle.chiron.return'].headline, 'Chiron Return');

  // Production check: Chiron Return resolves 0 entries when allowReviewed is false
  const chironProd = buildEnvelope({
    kind: 'timing',
    person: { date: '1975-11-05', time: { certainty: 'exact', time: '12:00' }, utcOffset: 5.5, lat: 19.076, lon: 72.8777 },
    now: FIXED_NOW,
    asOf: '2026-12-16',
    detail: 'full',
    scan: 'hero',
    corpus: prod
  });
  const chProdChapter = chironProd.data.chapters.find((c) => c.milestone?.id === 'chiron-return');
  assert.ok(chProdChapter);
  assert.deepEqual(chProdChapter.resolved, []);

  // Uranus Opposition (born 1984-06-15, ~age 42), Jupiter Return (born 1991-06-15, ~age 35-36), Nodal Return (born 1989-07-15) & Nodal Opposition (born 1998-09-15)
  assert.equal(
    milestoneFor({ kind: 'cycle', body: 'uranus', aspect: 'opposition', point: 'uranus', start: '2026-06-01', peaks: ['2026-07-01'] }, '1984-06-15').id,
    'uranus-opposition'
  );
  assert.equal(
    milestoneFor({ kind: 'cycle', body: 'jupiter', aspect: 'conjunction', point: 'jupiter', start: '2026-06-01', peaks: ['2026-07-01'] }, '1991-06-15').id,
    'jupiter-return'
  );
  assert.equal(
    milestoneFor({ kind: 'cycle', body: 'north-node', aspect: 'conjunction', point: 'north-node', start: '2026-06-01', peaks: ['2026-07-01'] }, '1989-07-15').id,
    'nodal-return'
  );
  assert.equal(
    milestoneFor({ kind: 'cycle', body: 'north-node', aspect: 'opposition', point: 'north-node', start: '2026-06-01', peaks: ['2026-07-01'] }, '1998-09-15').id,
    'nodal-opposition'
  );

  // Sanity check Chiron ephemeris stays bounded [0, 360) and returns empty quickly when far from return
  const lon2026 = chironLongitude(Date.parse(FIXED_NOW));
  assert.ok(lon2026 >= 20 && lon2026 <= 35, `Expected Chiron in late Aries in Dec 2026, got ${lon2026}`);
  assert.deepEqual(chironReturnArcs(Date.parse('2000-01-01T12:00:00Z'), { from: '2026-01-01', to: '2026-12-31' }), []);
});

// ---------------------------------------------------------------------------
// 2. Deterministic Daily Sun & Moon Gate Micro-Notes (64 gates) + IP Break-and-Restore
// ---------------------------------------------------------------------------

test('All 64 daily.gate.1..64 entries stay status=reviewed, 1 sentence, 0 lint warnings, 0 GK IP leaks; exposed as dailySkyNote on profile envelope', async () => {
  const raw = await loadRawCorpus();
  const staging = selectCorpus(raw, { allowReviewed: true });
  const prod = selectCorpus(raw, { allowReviewed: false });

  for (let gate = 1; gate <= 64; gate++) {
    const id = `daily.gate.${gate}`;
    const entry = raw.entries[id];
    assert.ok(entry, `Missing ${id}`);
    assert.equal(entry.kind, 'daily-gate');
    assert.equal(entry.status, 'reviewed', `${id} must stay status="reviewed"`);
    assert.equal(validateEntry(entry).valid, true, `${id} invalid schema`);
    const lint = lintEntry(entry);
    assert.equal(lint.passed, true, `${id} failed lint: ${JSON.stringify(lint.errors)}`);
    assert.equal(lint.warnings.length, 0, `${id} has warnings: ${JSON.stringify(lint.warnings)}`);
    assert.equal(lint.metrics.tensionSentences, 1, `${id} must be crisp 1-sentence daily note`);
    assertNeutral(entry);
    assertNeutralText([entry.headline, entry.tension, entry.question, entry.fact].join('\n'));
  }

  const person = { date: '1990-06-15', time: { certainty: 'exact', time: '14:30' }, iana: 'America/New_York', lat: 40.7128, lon: -74.006, name: 'Ada' };
  const day1 = buildEnvelope({ kind: 'profile', person, now: '2026-12-16T09:00:00Z', asOf: '2026-12-16', detail: 'summary', corpus: staging });
  const day1Repeat = buildEnvelope({ kind: 'profile', person, now: '2026-12-16T21:00:00Z', asOf: '2026-12-16', detail: 'summary', corpus: staging });
  const day2 = buildEnvelope({ kind: 'profile', person, now: '2026-12-16T09:00:00Z', asOf: '2026-12-18', detail: 'summary', corpus: staging });
  const day1Prod = buildEnvelope({ kind: 'profile', person, now: '2026-12-16T09:00:00Z', asOf: '2026-12-16', detail: 'summary', corpus: prod });

  assert.ok(day1.data.dailySkyNote, 'profile envelope must expose dailySkyNote');
  assert.equal(day1.data.dailySkyNote.asOf, '2026-12-16');
  assert.ok(day1.data.dailySkyNote.sun.gate >= 1 && day1.data.dailySkyNote.sun.gate <= 64);
  assert.ok(day1.data.dailySkyNote.moon.gate >= 1 && day1.data.dailySkyNote.moon.gate <= 64);
  assert.equal(typeof day1.data.dailySkyNote.sun.note, 'string');
  assert.equal(typeof day1.data.dailySkyNote.moon.note, 'string');
  assert.deepEqual(day1.data.dailySkyNote, day1Repeat.data.dailySkyNote, 'dailySkyNote must be deterministic within the day');
  assert.notEqual(day1.data.dailySkyNote.moon.gate, day2.data.dailySkyNote.moon.gate, 'Moon gate shifts across days');

  // Production status gate: reviewed prose is withheld while astronomical gates stay present
  assert.equal(day1Prod.data.dailySkyNote.sun.gate, day1.data.dailySkyNote.sun.gate);
  assert.equal(day1Prod.data.dailySkyNote.sun.note, undefined, 'Prod must not leak reviewed daily gate prose');
  assert.equal(day1Prod.data.dailySkyNote.moon.note, undefined, 'Prod must not leak reviewed daily gate prose');

  // Break-and-restore on IP neutrality filter: inject Gene Keys spectrum word / Siddhi / Ring name
  const gate22 = raw.entries['daily.gate.22'];
  const poisoned = { ...gate22, tension: 'Today opens the Ring of Fire toward Siddhi and Grace.' };
  const ipCheck = checkIpWall(poisoned);
  assert.equal(ipCheck.passed, false, 'Injected GK terms must fail checkIpWall');
  assert.ok(ipCheck.violations.some((v) => v.code === 'IP_GK_OWN_TRIAD'));
  assert.throws(
    () => buildEnvelope({
      kind: 'profile',
      person,
      now: '2026-12-16T09:00:00Z',
      asOf: '2026-12-16',
      corpus: {
        version: 'editorial@poison',
        allowReviewed: true,
        entries: {
          [day1.data.dailySkyNote.sun.editorialId]: {
            ...raw.entries[day1.data.dailySkyNote.sun.editorialId],
            tension: 'Today points straight toward the Golden Path and Siddhi.'
          }
        }
      }
    }),
    NeutralityError,
    'Poisoned dailySkyNote entry must throw NeutralityError inside buildEnvelope'
  );
  // Restore clean entry -> passes
  assert.equal(checkIpWall(gate22).passed, true);
  assertNeutral(day1);
});

// ---------------------------------------------------------------------------
// 3. Personalized Living Calendar Feed (`GET /api/timing.ics` & `/api/v1/timing.ics`)
//    + Break-and-Restore on RFC 5545 Escaping & 75-Octet Folding
// ---------------------------------------------------------------------------

test('RFC 5545 .ics escaping & 75-octet folding break-and-restore proof (CRLF injection, delimiters, UTF-8)', () => {
  const hostile = 'Ada; O\'Brien, PhD \\ Dept\r\nSUMMARY:INJECTED_PROP\nLine two — Tromsø 🌍';
  // Break: unescaped raw text contains a bare CRLF followed by an injected property header
  assert.match(hostile, /\r\nSUMMARY:INJECTED_PROP/, 'Raw hostile string carries CRLF property injection');

  // Restore via escapeIcsText + foldIcsLine
  const escaped = escapeIcsText(hostile);
  assert.ok(!/[\r\n]/.test(escaped), 'Escaped ICS text must contain zero raw CR/LF bytes');
  assert.ok(escaped.includes('\\;'), 'Semicolon must be escaped');
  assert.ok(escaped.includes('\\,'), 'Comma must be escaped');
  assert.ok(escaped.includes('\\\\'), 'Backslash must be escaped');
  assert.ok(escaped.includes('\\nSUMMARY:INJECTED_PROP\\n'), 'Newlines must become literal \\n');

  const folded = foldIcsLine(`SUMMARY:${escaped}`);
  const physicalLines = folded.split('\r\n');
  assert.ok(physicalLines.length >= 2, 'Long line must fold across multiple lines');
  for (let i = 0; i < physicalLines.length; i++) {
    const octets = UTF8.encode(physicalLines[i]).byteLength;
    assert.ok(octets <= 75, `Folded physical line ${i} exceeded 75 UTF-8 octets (${octets}): ${physicalLines[i]}`);
    if (i > 0) assert.ok(physicalLines[i].startsWith(' '), 'Continuation line must start with single SPACE');
    assert.ok(!/^SUMMARY:INJECTED_PROP/.test(physicalLines[i]), 'Injected property must never start a line');
  }
  assert.equal(unfoldIcs(folded), `SUMMARY:${escaped}`, 'Unfolding must recover the exact original line');
});

test('GET /api/timing.ics and /api/v1/timing.ics return valid RFC 5545 feeds for birth params & signed-in saved person with 0 journal or GK leaks', async () => {
  const db = makeLocalD1();
  const env = { DB: db, STAGING: 'true', NOW: FIXED_NOW };

  // 1. Stateless birth query params on both /api/timing.ics and /api/v1/timing.ics
  const qs = 'd=1985-12-21&t=10:15&tz=1&n=Ingrid%3B%20Solheim&place=Tromso&lat=69.6492&lon=18.9553&iana=Europe/Oslo';
  for (const path of ['/api/timing.ics', '/api/v1/timing.ics']) {
    const res = await runHttp(new Request(`https://natal.unforced.dev${path}?${qs}`), env);
    assert.equal(res.status, 200, `${path} returned ${res.status}`);
    assert.equal(res.headers.get('content-type'), 'text/calendar; charset=utf-8');
    const body = await res.text();

    // Strict CRLF line endings everywhere (zero bare LF)
    assert.ok(body.endsWith('\r\n'), `${path} must end with CRLF`);
    assert.equal(body.replace(/\r\n/g, '').includes('\n'), false, `${path} must contain zero bare LF`);
    assert.equal(body.replace(/\r\n/g, '').includes('\r'), false, `${path} must contain zero bare CR`);

    // Every physical line <= 75 UTF-8 octets
    for (const line of body.split('\r\n')) {
      assert.ok(UTF8.encode(line).byteLength <= 75, `Line exceeded 75 octets: ${line}`);
    }

    const unfolded = unfoldIcs(body);
    assert.ok(unfolded.startsWith('BEGIN:VCALENDAR\r\n'));
    assert.ok(unfolded.includes('END:VCALENDAR'));
    assert.ok(unfolded.includes('BEGIN:VEVENT'), 'Must contain upcoming timing events over next 12 months');
    assert.ok(unfolded.includes('DTSTART;VALUE=DATE:'), 'Must emit calm all-day markers');
    assert.ok(unfolded.includes('TRANSP:TRANSPARENT'), 'Markers must stay non-blocking (TRANSPARENT)');
    assert.ok(unfolded.includes('Ingrid\\; Solheim'), 'Name delimiter must be RFC 5545 escaped');
    assert.ok(!unfolded.includes('PRIVATE_JOURNAL_CANARY_DO_NOT_LEAK_925'), 'Zero journal leaks');
    assertNeutralText(unfolded, { mask: ['Ingrid\\; Solheim', 'Ingrid; Solheim', 'Tromso'] });
  }

  // 2. Signed-in saved person (?personId=p-ingrid AND default self person) + zero private journal leaks
  const session = { user: { id: 'u-living', email: 'living@example.test', name: 'Ada Living' } };
  const savedRes = await handleTimingIcs(
    new Request('https://natal.unforced.dev/api/timing.ics?personId=p-ingrid'),
    env,
    session
  );
  assert.equal(savedRes.status, 200);
  assert.equal(savedRes.headers.get('cache-control'), 'private, no-store');
  const savedBody = await savedRes.text();
  const savedUnfolded = unfoldIcs(savedBody);
  assert.ok(savedUnfolded.includes('Ingrid Solheim'));
  assert.ok(savedUnfolded.includes('BEGIN:VEVENT'));
  assert.ok(!savedUnfolded.includes('PRIVATE_JOURNAL_CANARY_DO_NOT_LEAK_925'), 'Private obc_notes must NEVER leak into .ics');
  assertNeutralText(savedUnfolded, { mask: ['Ingrid Solheim', 'Tromsø, Norway'] });

  // 3. Includes Dasha shift marker when a Dasha/Antardasha shift falls inside next 12 months
  const dashaEnv = buildEnvelope({
    kind: 'timing',
    person: { date: '1990-06-15', time: { certainty: 'exact', time: '14:30' }, utcOffset: -4, lat: 40.7128, lon: -74.006, name: 'Ada' },
    now: FIXED_NOW,
    asOf: '2026-12-16',
    detail: 'full',
    scan: { from: '2026-12-16', to: '2027-12-16' }
  });
  const hasPeriodIn12m = dashaEnv.data.chapters.some((c) => c.kind === 'period' && c.peaks[0] >= '2026-12-16' && c.peaks[0] <= '2027-12-16');
  const dashaIcs = unfoldIcs(renderTimingIcs(dashaEnv, { now: FIXED_NOW }));
  if (hasPeriodIn12m) {
    assert.ok(dashaIcs.includes('CATEGORIES:Open Birth Chart,Dasha'), 'Expected Dasha shift VEVENT in 12-month feed');
  }

  // 4. Rejects labels=true (400) and unauthenticated personId (401)
  const labelsBad = await runHttp(new Request(`https://natal.unforced.dev/api/timing.ics?${qs}&labels=true`), env);
  assert.equal(labelsBad.status, 400);
  const unauthSaved = await runHttp(new Request('https://natal.unforced.dev/api/timing.ics?personId=p-ingrid'), env);
  assert.equal(unauthSaved.status, 401);
});

// ---------------------------------------------------------------------------
// 4. BPE-Calibrated Token Estimator (worker/mcp.js)
// ---------------------------------------------------------------------------

test('estimateBpeTokens accurately reflects JSON/English BPE density and compact MCP stays strictly < 2,000 estimated BPE tokens', async () => {
  // Dense minified JSON with dates & IDs must count strictly HIGHER than naive chars/4
  const denseJson = JSON.stringify({
    id: 'ch:transit.saturn.square.sun@2026-10-03',
    start: '2026-10-03',
    end: '2026-12-28',
    peaks: ['2026-11-14', '2026-12-01'],
    score: 0.9,
    timeSensitive: true
  });
  const naive4 = Math.ceil(denseJson.length / 4);
  const realBpe = estimateBpeTokens(denseJson);
  assert.ok(realBpe > naive4, `Expected real BPE (${realBpe}) > naive chars/4 (${naive4}) on dense JSON`);

  // Plain English prose stays realistically calibrated (~1.1–1.5 tokens/word)
  const english = 'The pace narrows and shortcuts stop working, which can feel like meeting a low wall at every turn.';
  const engBpe = estimateBpeTokens(english);
  assert.ok(engBpe >= 18 && engBpe <= 28, `Expected calibrated English BPE count (18–28), got ${engBpe}`);

  // Compact MCP 2-call turn (get_profile(summary) + get_chord(sun, summary)) stays strictly < 2,000 estimated BPE tokens
  const env = { STAGING: 'true', NOW: FIXED_NOW };
  const ctx = { env, userId: 'u-1', scopes: ['charts:read'], origin: 'https://natal.unforced.dev' };
  const tromso = { birthDate: '1985-12-21', birthTime: '10:15', place: 'Tromsø, Norway', lat: 69.6492, lon: 18.9553, iana: 'Europe/Oslo' };

  const profRes = await executeTool('get_profile', { person: tromso, detail: 'summary' }, ctx);
  const chordRes = await executeTool('get_chord', { person: tromso, body: 'sun', detail: 'summary' }, ctx);
  assert.ok(!profRes.isError && !chordRes.isError);

  const profText = profRes.content[0].text;
  const chordText = chordRes.content[0].text;
  const totalRealTokens = estimateBpeTokens(profText) + estimateBpeTokens(chordText);
  assert.ok(
    totalRealTokens < MCP_COMPACT_TOKEN_CEILING,
    `Compact MCP 2-call turn must stay < ${MCP_COMPACT_TOKEN_CEILING} estimated BPE tokens, got ${totalRealTokens}`
  );
  const profObj = JSON.parse(profText);
  assert.ok(profObj.data.dailySkyNote?.sun?.note, 'Compact MCP profile carries dailySkyNote');
});

// ---------------------------------------------------------------------------
// 5. worker/readings.js `started_at` / `status = 'pending'` Stale-Overwrite Guard
//    (Break-and-Restore Proof)
// ---------------------------------------------------------------------------

test('readings.js started_at + status=pending guard prevents late gateway response (done OR markFailed) from overwriting a newer reading row', async () => {
  const db = makeLocalD1();
  const session = { user: { id: 'u-living', email: 'living@example.test', name: 'Ada Living' } };

  const person = {
    birthDate: '1985-12-21',
    birthTime: '10:15',
    place: 'Tromsø, Norway',
    lat: 69.6492,
    lon: 18.9553,
    iana: 'Europe/Oslo',
    utcOffset: 1,
    name: 'Ingrid'
  };

  const timingEnv = buildEnvelope({
    kind: 'timing',
    person: { date: person.birthDate, time: { certainty: 'exact', time: person.birthTime }, lat: person.lat, lon: person.lon, iana: person.iana, utcOffset: person.utcOffset, name: person.name },
    now: FIXED_NOW,
    asOf: '2026-12-16',
    detail: 'standard',
    scan: 'full'
  });
  const ch = timingEnv.data.lead || timingEnv.data.chapters[0];
  const validCite = ch.id;

  const makeValidPayload = (markerText) => ({
    sections: [
      {
        title: "What's active",
        paragraphs: [
          {
            text: `${markerText} As of 2026-12-16 this chapter window runs from ${ch.start} to ${ch.end} in Western astrology tradition, inviting steady attention to what holds up under real pacing without rushing toward a fixed verdict.`,
            cites: [validCite]
          }
        ]
      }
    ],
    questions: [
      'Where does this pacing feel most tangible right now?',
      'What single habit would make this stretch steadier?',
      'What has held steady even while priorities shifted?'
    ],
    dates: [{ date: ch.start, label: 'Chapter window opens', cite: validCite }]
  });

  // Case A: Request A stalls in-flight; Request B reclaims stale row & completes `done`;
  // Request A's late gateway SUCCESS must NOT overwrite Request B's saved reading!
  let releaseReqA;
  const reqAGatewayEntered = new Promise((r) => { releaseReqA = r; });
  let resolveReqAGateway;
  const reqAGatewayGate = new Promise((r) => { resolveReqAGateway = r; });

  const envA = {
    DB: db,
    STAGING: 'true',
    NOW: '2026-12-16T12:00:00.000Z',
    AI_GATEWAY_URL: 'https://gw.test',
    AI_GATEWAY_KEY_DEEP: 'test-key',
    AI_GATEWAY_FETCH: async () => {
      releaseReqA();
      await reqAGatewayGate;
      return Response.json({ answer: JSON.stringify(makeValidPayload('STALE_RESPONSE_FROM_REQUEST_A')) });
    }
  };

  const makePost = (anchorId) => new Request('https://natal.unforced.dev/api/readings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workflow: 'chapter_deep_dive', person, anchorId, asOf: '2026-12-16' })
  });

  const promiseA = handleReadings(makePost(ch.id), envA, session);
  await reqAGatewayEntered;

  // Advance clock 180s (> PENDING_STALE_MS = 140s) so Request B legitimately reclaims the stale row
  const envB = {
    DB: db,
    STAGING: 'true',
    NOW: '2026-12-16T12:03:00.000Z',
    AI_GATEWAY_URL: 'https://gw.test',
    AI_GATEWAY_KEY_DEEP: 'test-key',
    AI_GATEWAY_FETCH: async () =>
      Response.json({ answer: JSON.stringify(makeValidPayload('FRESH_RESPONSE_FROM_REQUEST_B')) })
  };

  const resB = await handleReadings(makePost(ch.id), envB, session);
  assert.equal(resB.status, 201);
  const bodyB = await resB.json();
  assert.match(JSON.stringify(bodyB.reading.body), /FRESH_RESPONSE_FROM_REQUEST_B/);

  // Now let Request A's late gateway response arrive!
  resolveReqAGateway();
  const resA = await promiseA;
  assert.equal(resA.status, 200, 'Late Request A must yield the newer completed reading instead of overwriting');

  const rowAfterA = db.raw.prepare('SELECT status, body_json FROM obc_readings WHERE id = ?').get(bodyB.reading.id);
  assert.equal(rowAfterA.status, 'done');
  assert.match(rowAfterA.body_json, /FRESH_RESPONSE_FROM_REQUEST_B/, 'Newer reading row MUST remain intact');
  assert.doesNotMatch(rowAfterA.body_json, /STALE_RESPONSE_FROM_REQUEST_A/, 'Stale response MUST NOT overwrite newer row');

  // Case B: Late gateway FAILURE (`markFailed`) must NEVER clobber a newer `pending` or `done` row!
  const secondChapter = timingEnv.data.chapters.find((c) => c.id !== ch.id);
  assert.ok(secondChapter);

  let enterFailA;
  const failAEntered = new Promise((r) => { enterFailA = r; });
  let releaseFailA;
  const failAGate = new Promise((r) => { releaseFailA = r; });

  const envFailA = {
    DB: db,
    STAGING: 'true',
    NOW: '2026-12-16T12:10:00.000Z',
    AI_GATEWAY_URL: 'https://gw.test',
    AI_GATEWAY_KEY_DEEP: 'test-key',
    AI_GATEWAY_FETCH: async () => {
      enterFailA();
      await failAGate;
      return new Response(JSON.stringify({ error: 'gateway_resting' }), { status: 503 });
    }
  };
  const promiseFailA = handleReadings(makePost(secondChapter.id), envFailA, session);
  await failAEntered;

  // Request B reclaims after stale window and completes with a valid reading
  const validCite2 = secondChapter.id;
  const envFailB = {
    DB: db,
    STAGING: 'true',
    NOW: '2026-12-16T12:13:00.000Z',
    AI_GATEWAY_URL: 'https://gw.test',
    AI_GATEWAY_KEY_DEEP: 'test-key',
    AI_GATEWAY_FETCH: async () => Response.json({
      answer: JSON.stringify({
        sections: [{ title: "What's active", paragraphs: [{ text: `NEWER_DONE_PROTECTED_FROM_MARK_FAILED As of 2026-12-16 this chapter runs from ${secondChapter.start} to ${secondChapter.end} in Western astrology tradition, inviting calm steady reflection on pacing.`, cites: [validCite2] }] }],
        questions: ['What feels clearest?', 'What asks for pacing?', 'What holds steady?'],
        dates: [{ date: secondChapter.start, label: 'Window opens', cite: validCite2 }]
      })
    })
  };
  const resFailB = await handleReadings(makePost(secondChapter.id), envFailB, session);
  assert.equal(resFailB.status, 201);
  const id2 = (await resFailB.json()).reading.id;

  // Release Request A's late 503 error -> calls markFailed()!
  releaseFailA();
  const resFailA = await promiseFailA;
  assert.equal(resFailA.status, 200, 'A superseded request reports the newer reading, not a failure');
  assert.equal((await resFailA.json()).reading.id, id2);

  const rowAfterFail = db.raw.prepare('SELECT status, body_json FROM obc_readings WHERE id = ?').get(id2);
  assert.equal(rowAfterFail.status, 'done', 'Late markFailed() MUST NOT flip newer done row to failed');
  assert.match(rowAfterFail.body_json, /NEWER_DONE_PROTECTED_FROM_MARK_FAILED/);

});

// ---------------------------------------------------------------------------
// 6. Review fixes: no milestone labels in infancy; calendar UIDs survive daily refreshes
// ---------------------------------------------------------------------------

test('A slow body still near its birth degree in the first years of life is not a milestone return', () => {
  const babyBirth = '2026-06-01';
  const selfConj = (body, peak) => ({ kind: 'cycle', body, aspect: 'conjunction', point: body, start: peak, peaks: [peak] });
  assert.equal(milestoneFor(selfConj('saturn', '2026-08-18'), babyBirth), null);
  assert.equal(milestoneFor(selfConj('jupiter', '2026-08-18'), babyBirth), null);
  assert.equal(milestoneFor(selfConj('north-node', '2026-08-18'), babyBirth), null);
  assert.equal(milestoneFor(selfConj('chiron', '2026-08-18'), babyBirth), null);
  assert.equal(milestoneFor(selfConj('saturn', '2026-08-18'), '1997-04-15').id, 'saturn-return-1');
  assert.deepEqual(
    chironReturnArcs(Date.parse('2026-06-01T12:00:00Z'), { from: '2026-12-17', to: '2027-12-17' }),
    [],
    'Chiron sitting on its birth degree months after birth is not a return'
  );
});

test('timing.ics UIDs stay the same from one day to the next, so subscribed calendars do not churn', async () => {
  // Born 1985-12-21: Pluto aspects that began over a year ago peak inside both feeds (startOpen chapters).
  const qs = 'd=1985-12-21&t=06:30&tz=0&lat=48.85&lon=2.35';
  const uidsByDate = async (asOf) => {
    const res = await handleTimingIcs(new Request(`https://natal.unforced.dev/api/timing.ics?${qs}&asOf=${asOf}`), { NOW: FIXED_NOW });
    assert.equal(res.status, 200);
    const text = unfoldIcs(await res.text());
    const out = new Map();
    for (const ev of text.split('BEGIN:VEVENT').slice(1)) {
      const uid = /\r\nUID:([^\r]+)/.exec(ev)[1];
      const date = /DTSTART;VALUE=DATE:(\d{8})/.exec(ev)[1];
      out.set(`${date} ${/SUMMARY:([^\r]+)/.exec(ev)[1]}`, uid);
    }
    return out;
  };
  const day1 = await uidsByDate('2026-12-16');
  const day2 = await uidsByDate('2026-12-17');
  let shared = 0;
  for (const [key, uid] of day2) {
    if (!day1.has(key)) continue;
    shared++;
    assert.equal(uid, day1.get(key), `UID for ${key} changed between daily refreshes`);
  }
  assert.ok(shared >= 3, `Expected several events in both feeds, got ${shared}`);
});
