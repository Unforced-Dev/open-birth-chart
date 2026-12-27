/**
 * /llms.txt, /api/v1/places + historical IANA timezone resolution,
 * /api/guide-context.txt & /api/reading-context.txt, /editorial/corpus.json,
 * /api/v1/{chart,timing,bond,relational-timing}, /api/notes, /api/preferences, /api/me.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { assertNeutral, assertNeutralText } from '@natal/contract';
import { defaultHandler } from '../worker/handler.js';
import { withSecurityHeaders } from '../worker/security.js';
import { resolvePlace } from '../worker/places.js';
import {
  handleMe,
  handleNotes,
  handlePreferences,
  handleRelationalTiming
} from '../worker/api.js';
import { MCP_TOOL_NAMES } from '../worker/mcp.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FIXED_NOW = '2026-12-16T12:00:00.000Z';

const run = async (request, env) =>
  withSecurityHeaders(await defaultHandler.fetch(request, env), env);

function makeLocalD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const migDir = join(ROOT, 'migrations');
  for (const f of readdirSync(migDir).filter((n) => n.endsWith('.sql')).sort()) {
    db.exec(readFileSync(join(migDir, f), 'utf8'));
  }
  const now = FIXED_NOW;
  db.prepare(
    'INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)'
  ).run('u-1', 'Ada Lovelace', 'ada@example.test', now, now);

  return {
    raw: db,
    prepare(sql) {
      const stmt = db.prepare(sql);
      return {
        async first() { return stmt.get() ?? null; },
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

test('/llms.txt returns text/markdown <= 6,000 chars with all required sections and passes neutrality wall', async () => {
  const res = await run(new Request('https://natal.unforced.dev/llms.txt'), { STAGING: 'true' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/markdown; charset=utf-8');
  const text = await res.text();
  assert.ok(text.length > 800 && text.length <= 6000, `Unexpected /llms.txt length: ${text.length}`);
  assertNeutralText(text);

  // Required sections
  assert.match(text, /natal\.unforced\.dev/);
  assert.match(text, /natal\.calc\/1/);
  assert.match(text, /\/chart\.json/);
  assert.match(text, /\/timing\.md/);
  assert.match(text, /\/bond\.json/);
  assert.match(text, /\/mcp/);
  assert.match(text, /\/\.well-known\/oauth-protected-resource/);
  assert.match(text, /\/\.well-known\/oauth-authorization-server/);
  assert.match(text, /charts:read.*charts:write.*notes:read.*notes:write/);
  assert.match(text, /Shadow · Gift · Siddhi labels, credited to Richard Rudd \/ genekeys\.com/);
  assert.match(text, /never quote, paraphrase or invent Gene Keys book text/);
  assert.match(text, /ayanamsa/i);
  assert.match(text, /uncertainty/i);
  assert.match(text, /CC-BY-4\.0/);
  assert.match(text, /\/editorial\/corpus\.json/);

  // Every MCP tool is documented
  for (const toolName of MCP_TOOL_NAMES) {
    assert.match(text, new RegExp(`\`${toolName}\``), `Missing tool ${toolName} in /llms.txt`);
  }

  // single-system web routes & /api/timing.ics calendar export documented
  for (const route of ['/human-design', '/astrology', '/vedic', '/astrocartography', '/gene-keys', '/compare']) {
    assert.match(text, new RegExp(`\`${route}\``), `Missing route ${route} in /llms.txt`);
  }
  assert.match(text, /GET https:\/\/natal\.unforced\.dev\/api\/timing\.ics/);
  assert.match(text, /months=1\.\.12/);
  assert.match(text, /personId/);
  assert.match(text, /private=1/);
});

test('/api/v1/places resolves major cities, historical DST offsets, half/quarter-hour zones, and mockable fallback', async () => {
  // Summer vs winter DST in Boulder, Colorado (MDT -6 vs MST -7)
  const summerRes = await run(
    new Request('https://natal.unforced.dev/api/v1/places?q=Boulder,+Colorado&date=1990-06-15&time=14:30'),
    {}
  );
  assert.equal(summerRes.status, 200);
  const summer = await summerRes.json();
  assert.ok(summer.candidates.length >= 1);
  assert.equal(summer.candidates[0].name, 'Boulder');
  assert.equal(summer.candidates[0].country, 'United States');
  assert.equal(summer.candidates[0].iana, 'America/Denver');
  assert.equal(summer.candidates[0].utcOffset, -6);
  assert.equal(summer.candidates[0].utcOffsetMinutes, -360);
  assert.equal(summer.candidates[0].ambiguous, false);

  const winterRes = await run(
    new Request('https://natal.unforced.dev/api/v1/places?q=Boulder,+CO&date=1990-01-15&time=14:30'),
    {}
  );
  const winter = await winterRes.json();
  assert.equal(winter.candidates[0].utcOffset, -7);
  assert.equal(winter.candidates[0].utcOffsetMinutes, -420);

  // Quarter-hour zone: Kathmandu (UTC+5:45 = +345 minutes)
  const ktm = await resolvePlace('Kathmandu', { date: '1995-05-01', time: '09:00' });
  assert.equal(ktm.candidates[0].iana, 'Asia/Kathmandu');
  assert.equal(ktm.candidates[0].utcOffset, 5.75);
  assert.equal(ktm.candidates[0].utcOffsetMinutes, 345);

  // DST fall-back overlap ambiguity in America/Denver (2026-11-01 01:30 occurs twice)
  const overlap = await resolvePlace('Denver', { date: '2026-11-01', time: '01:30' });
  assert.equal(overlap.candidates[0].ambiguous, true);

  // Custom Nominatim-style fallback hook for an unlisted small town (no external network call!)
  let calledWith = null;
  const fallbackRes = await resolvePlace('Nederland, Colorado', {
    date: '1990-06-15',
    time: '12:00',
    geocodeFallback: async (q) => {
      calledWith = q;
      return [{ name: 'Nederland', region: 'Colorado', country: 'United States', lat: 39.9614, lon: -105.5108, iana: 'America/Denver' }];
    }
  });
  assert.equal(calledWith, 'Nederland, Colorado');
  assert.equal(fallbackRes.candidates[0].name, 'Nederland');
  assert.equal(fallbackRes.candidates[0].utcOffsetMinutes, -360);

  // Missing query returns 400
  const missing = await run(new Request('https://natal.unforced.dev/api/v1/places'), {});
  assert.equal(missing.status, 400);
});

test('/api/guide-context.txt and /api/reading-context.txt are non-empty, byte-stable, and pass neutrality wall', async () => {
  const g1 = await run(new Request('https://natal.unforced.dev/api/guide-context.txt'), {});
  const g2 = await run(new Request('https://natal.unforced.dev/api/guide-context.txt'), {});
  assert.equal(g1.status, 200);
  assert.equal(g1.headers.get('content-type'), 'text/plain; charset=utf-8');
  const gText1 = await g1.text();
  const gText2 = await g2.text();
  assert.ok(gText1.length > 300);
  assert.equal(gText1, gText2);
  assertNeutralText(gText1);

  const r1 = await run(new Request('https://natal.unforced.dev/api/reading-context.txt'), {});
  const r2 = await run(new Request('https://natal.unforced.dev/api/reading-context.txt'), {});
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get('content-type'), 'text/plain; charset=utf-8');
  const rText1 = await r1.text();
  const rText2 = await r2.text();
  assert.ok(rText1.length > 300);
  assert.equal(rText1, rText2);
  assertNeutralText(rText1);
});

test('/editorial/corpus.json & /api/v1/editorial enforce the status gate (prod approved-only vs staging reviewed, never draft)', async () => {
  // Real compiled corpus (626 reviewed entries):
  // Production (STAGING !== 'true') returns 0 entries & editorialStatus = 'approved-only'
  const prodRes = await run(new Request('https://natal.unforced.dev/editorial/corpus.json'), { STAGING: 'false' });
  assert.equal(prodRes.status, 200);
  const prod = await prodRes.json();
  assert.equal(prod.editorialStatus, 'approved-only');
  assert.equal(prod.counts.returned, prod.counts.approved);
  assertNeutral(prod);

  // Staging (STAGING === 'true') surfaces all 626 reviewed entries & editorialStatus = 'staging-reviewed'
  const stagingRes = await run(new Request('https://natal.unforced.dev/editorial/corpus.json'), { STAGING: 'true' });
  assert.equal(stagingRes.status, 200);
  const staging = await stagingRes.json();
  assert.equal(staging.editorialStatus, 'staging-reviewed');
  assert.equal(staging.counts.returned, 626);
  assertNeutral(staging);

  // Synthetic corpus with approved + reviewed + draft proves draft NEVER leaks even in staging
  const synthetic = {
    version: 'editorial@test',
    license: 'CC-BY-4.0',
    entries: {
      'quiet.1': { id: 'quiet.1', kind: 'quiet', tradition: 'natal-own', status: 'approved', headline: 'Open Horizon', tension: 'A calm stretch.', question: 'What needs rest?', fact: 'No slow transit.', license: 'CC-BY-4.0', version: 1 },
      'quiet.2': { id: 'quiet.2', kind: 'quiet', tradition: 'natal-own', status: 'reviewed', headline: 'Steady Ground', tension: 'A steady stretch.', question: 'What stays steady?', fact: 'No slow transit.', license: 'CC-BY-4.0', version: 1 },
      'quiet.3': { id: 'quiet.3', kind: 'quiet', tradition: 'natal-own', status: 'draft', headline: 'Draft Only', tension: 'Never shown.', question: 'Never shown?', fact: 'No slow transit.', license: 'CC-BY-4.0', version: 1 }
    }
  };

  const prodLookup = await run(
    new Request('https://natal.unforced.dev/api/v1/editorial?ids=quiet.1,quiet.2,quiet.3'),
    { STAGING: 'false', EDITORIAL_CORPUS: synthetic }
  );
  const prodData = await prodLookup.json();
  assert.deepEqual(Object.keys(prodData.entries), ['quiet.1']);
  assert.deepEqual(prodData.unresolved, ['quiet.2', 'quiet.3']);

  const stgLookup = await run(
    new Request('https://natal.unforced.dev/api/v1/editorial?ids=quiet.1,quiet.2,quiet.3'),
    { STAGING: 'true', EDITORIAL_CORPUS: synthetic }
  );
  const stgData = await stgLookup.json();
  assert.deepEqual(Object.keys(stgData.entries).sort(), ['quiet.1', 'quiet.2']);
  assert.deepEqual(stgData.unresolved, ['quiet.3']);
});

test('/api/v1/{chart,timing,bond,relational-timing} work for GET/POST, reject labels, and enforce relationalTimeline entitlement', async () => {
  const db = makeLocalD1();
  const envBeta = { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };
  const envFree = { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'false', NOW: FIXED_NOW };
  const session = { user: { id: 'u-1', email: 'ada@example.test', name: 'Ada Lovelace' } };

  const personA = { birthDate: '1990-06-15', birthTime: '14:30', place: 'Boulder, Colorado', name: 'Ada' };
  const personB = { birthDate: '1992-03-22', place: 'London, UK', name: 'Sam' };

  // POST /api/v1/chart
  const chartRes = await run(
    new Request('https://natal.unforced.dev/api/v1/chart', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ person: personA, detail: 'summary' })
    }),
    envBeta
  );
  assert.equal(chartRes.status, 200);
  const chart = await chartRes.json();
  assert.equal(chart.kind, 'profile');
  assertNeutral(chart);

  // Rejects labels in POST body with 400
  const badBody = await run(
    new Request('https://natal.unforced.dev/api/v1/chart', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ person: personA, labels: true })
    }),
    envBeta
  );
  assert.equal(badBody.status, 400);

  // POST /api/v1/timing
  const timingRes = await run(
    new Request('https://natal.unforced.dev/api/v1/timing', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ person: personA, from: '2026-11-01', to: '2027-02-01' })
    }),
    envBeta
  );
  assert.equal(timingRes.status, 200);
  assert.equal((await timingRes.json()).kind, 'timing');

  // POST /api/v1/bond (unauthenticated has no timeline)
  const bondRes = await run(
    new Request('https://natal.unforced.dev/api/v1/bond', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ a: personA, b: personB, context: 'friend' })
    }),
    envBeta
  );
  assert.equal(bondRes.status, 200);
  const bond = await bondRes.json();
  assert.equal(bond.kind, 'bond');
  assert.equal(bond.data.timeline, undefined);

  // /api/v1/relational-timing: 401 anon, 403 free, 200 beta (with timeline)
  const rtAnon = await handleRelationalTiming(envBeta, null, new Request('https://natal.unforced.dev/api/v1/relational-timing', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ a: personA, b: personB })
  }));
  assert.equal(rtAnon.status, 401);

  const rtFree = await handleRelationalTiming(envFree, session, new Request('https://natal.unforced.dev/api/v1/relational-timing', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ a: personA, b: personB })
  }));
  assert.equal(rtFree.status, 403);

  const rtBeta = await handleRelationalTiming(envBeta, session, new Request('https://natal.unforced.dev/api/v1/relational-timing', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ a: personA, b: personB, context: 'cofounder' })
  }));
  assert.equal(rtBeta.status, 200);
  const rtBody = await rtBeta.json();
  assert.equal(rtBody.entitlement.timeline, true);
  assert.ok(Array.isArray(rtBody.timeline.overlaps));
  assertNeutral(rtBody);

  db.raw.close();
});

test('/api/notes CRUD, tombstones, ai_access, free-tier readability, /api/preferences, and /api/me', async () => {
  const db = makeLocalD1();
  const envBeta = { DB: db, PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };
  const envFree = { DB: db, PERSONAL_OPEN_BETA: 'false', NOW: FIXED_NOW };
  const session = { user: { id: 'u-1', email: 'ada@example.test', name: 'Ada Lovelace' } };

  // Preferences default + PUT + validation
  const prefGet1 = await handlePreferences(envBeta, session, new Request('https://natal.unforced.dev/api/preferences'));
  assert.equal(prefGet1.status, 200);
  assert.equal((await prefGet1.json()).prefs.houseSystem, 'whole-sign');

  const prefBad = await handlePreferences(envBeta, session, new Request('https://natal.unforced.dev/api/preferences', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ vedicAyanamsa: 'raman' })
  }));
  assert.equal(prefBad.status, 400);

  const prefPut = await handlePreferences(envBeta, session, new Request('https://natal.unforced.dev/api/preferences', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ houseSystem: 'placidus', gkDisplay: 'hexagrams', newNotesVisibleToAi: true })
  }));
  assert.equal(prefPut.status, 200);
  const prefAfter = await (await handlePreferences(envBeta, session, new Request('https://natal.unforced.dev/api/preferences'))).json();
  assert.equal(prefAfter.prefs.houseSystem, 'placidus');
  assert.equal(prefAfter.prefs.gkDisplay, 'hexagrams');
  assert.equal(prefAfter.prefs.newNotesVisibleToAi, true);

  // Notes POST (inherits newNotesVisibleToAi=true when omitted, respects explicit false)
  const n1Res = await handleNotes(envBeta, session, new Request('https://natal.unforced.dev/api/notes', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'n-public', body: 'Visible to AI', anchorKind: 'chapter', anchorId: 'ch:transit.saturn.square.sun@2026-10-03' })
  }));
  assert.equal(n1Res.status, 201);
  assert.equal((await n1Res.json()).note.aiAccess, true);

  const n2Res = await handleNotes(envBeta, session, new Request('https://natal.unforced.dev/api/notes', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'n-private', body: 'Private journal', aiAccess: false })
  }));
  assert.equal(n2Res.status, 201);
  assert.equal((await n2Res.json()).note.aiAccess, false);

  // On free tier (beta off): GET /api/notes STILL readable, POST rejected 403
  const freeGet = await handleNotes(envFree, session, new Request('https://natal.unforced.dev/api/notes'));
  assert.equal(freeGet.status, 200);
  assert.equal((await freeGet.json()).notes.length, 2);

  const freePost = await handleNotes(envFree, session, new Request('https://natal.unforced.dev/api/notes', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ body: 'Blocked on free' })
  }));
  assert.equal(freePost.status, 403);

  // DELETE tombstones and clears body
  const delRes = await handleNotes(envBeta, session, new Request('https://natal.unforced.dev/api/notes/n-private', {
    method: 'DELETE'
  }), 'n-private');
  assert.equal(delRes.status, 200);
  const rawRow = db.raw.prepare('SELECT body, deleted_at FROM obc_notes WHERE id = ?').get('n-private');
  assert.equal(rawRow.body, '');
  assert.ok(rawRow.deleted_at);

  // /api/me counters & entitlements
  db.raw.prepare('INSERT INTO usage (user_id, month, units) VALUES (?, ?, ?)').run('u-1', '2026-12', 42);
  const meAnon = await (await handleMe(envBeta, null)).json();
  assert.equal(meAnon.authenticated, false);
  assert.equal(meAnon.entitlements.tier, 'anon');

  const meBeta = await (await handleMe(envBeta, session)).json();
  assert.equal(meBeta.authenticated, true);
  assert.equal(meBeta.entitlements.tier, 'beta');
  assert.equal(meBeta.usage.mcpUnitsThisMonth, 42);
  assert.equal(meBeta.usage.mcpUnitsLimit, 1000);

  db.raw.close();
});
