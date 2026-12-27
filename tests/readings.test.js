/**
 * POST/GET /api/readings (Sonnet 5.5 Deep Readings + Strict Citation & Neutrality Validator).
 *
 * Proves:
 * - Monthly reading pool enforcement: 0 on Free (403), 10 on Open Beta, 25 on Personal
 * - Idempotent cache hit keeps count 0 → 1 → 1 (and /api/me agrees!)
 * - Editing a ticked note invalidates cache hash and generates a fresh reading (1 → 2)
 * - Both workflows (`chapter_deep_dive` & `bond_synthesis`) work in deterministic mock mode
 * - Strict validator break-and-restore proofs WITHOUT burning monthly credit:
 *     hallucinated calcId, omitted fact under unknown birth time, Gene Keys triad/Siddhi leak,
 *     banned word, hallucinated date, upstream refusal, no_output, and gateway 429/503
 * - One-retry recovery: attempt 1 fails validator → attempt 2 receives errors and succeeds (0 → 1)
 * - Saved readings stay readable via GET even after beta turns off
 * - Origin CSRF 403, unauthenticated 401, labels: true 400
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { buildEnvelope, assertNeutral, assertNeutralText } from '@natal/contract';
import { defaultHandler } from '../worker/handler.js';
import { withSecurityHeaders } from '../worker/security.js';
import { handleMe } from '../worker/api.js';
import { buildPromptPayload, handleReadings, validateReadingOutput, READING_OUTPUT_SCHEMA } from '../worker/readings.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FIXED_NOW = '2026-12-16T12:00:00.000Z';

const PERSON_A = {
  birthDate: '1990-06-15',
  birthTime: '14:30',
  place: 'Boulder, Colorado',
  lat: 40.015,
  lon: -105.2705,
  iana: 'America/Denver',
  utcOffset: -6,
  name: 'Ada'
};

const PERSON_B = {
  birthDate: '1992-03-22',
  birthTime: '09:15',
  place: 'London, UK',
  lat: 51.5074,
  lon: -0.1278,
  iana: 'Europe/London',
  utcOffset: 0,
  name: 'Sam'
};

const PERSON_UNKNOWN_TIME = {
  birthDate: '1988-09-10',
  place: 'Denver, Colorado',
  lat: 39.7392,
  lon: -104.9903,
  iana: 'America/Denver',
  utcOffset: -6,
  name: 'Morgan'
};

function getFirstChapter(person, asOf = '2026-12-16') {
  const envlp = buildEnvelope({
    kind: 'timing',
    person: {
      date: person.birthDate,
      time: person.birthTime ? { certainty: 'exact', time: person.birthTime } : { certainty: 'unknown' },
      lat: person.lat,
      lon: person.lon,
      iana: person.iana,
      utcOffset: person.utcOffset,
      name: person.name
    },
    now: FIXED_NOW,
    asOf,
    detail: 'standard',
    scan: 'full'
  });
  const ch = envlp.data.lead || envlp.data.chapters[0];
  assert.ok(ch, 'Fixture person must have at least one chapter in ±366d window');
  return { envlp, chapter: ch };
}

function makeLocalD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const migDir = join(ROOT, 'migrations');
  for (const f of readdirSync(migDir).filter((n) => n.endsWith('.sql')).sort()) {
    db.exec(readFileSync(join(migDir, f), 'utf8'));
  }
  for (const [id, name, email] of [
    ['u-free', 'Ada Free', 'free@example.test'],
    ['u-beta', 'Ada Beta', 'beta@example.test'],
    ['u-pers', 'Ada Personal', 'pers@example.test']
  ]) {
    db.prepare(
      'INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)'
    ).run(id, name, email, FIXED_NOW, FIXED_NOW);
  }
  db.prepare('INSERT INTO entitlements (user_id, plan, updated_at) VALUES (?, ?, ?)').run('u-pers', 'personal', FIXED_NOW);

  // Seed a saved person and a notebook entry for u-beta
  db.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES ('u-beta', 'p-ada', 'Ada', '1990-06-15', '14:30', 0, 40.015, -105.2705, -6, 'America/Denver', 'Boulder, Colorado', 1, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);

  db.prepare(`
    INSERT INTO obc_notes (user_id, id, person_id, anchor_kind, anchor_id, anchor_date, body, author, ai_access, created_at, updated_at)
    VALUES ('u-beta', 'note-1', 'p-ada', 'chapter', NULL, '2026-12-10', 'Noticed steadier pacing after clearing my Tuesday schedule.', 'person', 0, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);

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

const jsonReq = (url, body, extraHeaders = {}) =>
  new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...extraHeaders },
    body: JSON.stringify(body)
  });

const run = async (request, env) =>
  withSecurityHeaders(await defaultHandler.fetch(request, env), env);

test('POST /api/readings enforces Origin CSRF 403, auth 401, labels 400, and workflow allowlist', async () => {
  const db = makeLocalD1();
  const env = { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', AI_GATEWAY_MODE: 'mock', NOW: FIXED_NOW };

  // Foreign Origin → 403
  const csrf = await run(
    jsonReq('https://natal.unforced.dev/api/readings', { workflow: 'chapter_deep_dive', person: PERSON_A }, { origin: 'https://evil.example' }),
    env
  );
  assert.equal(csrf.status, 403);

  // Unauthenticated → 401
  const unauth = await run(
    jsonReq('https://natal.unforced.dev/api/readings', { workflow: 'chapter_deep_dive', person: PERSON_A }),
    env
  );
  assert.equal(unauth.status, 401);

  // labels: true → 400
  const labelsRes = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', { workflow: 'chapter_deep_dive', person: PERSON_A, labels: true }),
    env,
    { user: { id: 'u-beta' } }
  );
  assert.equal(labelsRes.status, 400);
  assert.equal((await labelsRes.json()).error, 'labels_not_supported');

  // Disallowed v1-cut workflow (year_ahead) → 400
  const badWf = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', { workflow: 'year_ahead', person: PERSON_A }),
    env,
    { user: { id: 'u-beta' } }
  );
  assert.equal(badWf.status, 400);
  assert.equal((await badWf.json()).error, 'invalid_workflow');

  db.raw.close();
});

test('chapter_deep_dive & bond_synthesis in mock mode, idempotent cache hit 0 → 1 → 1, /api/me parity, and note edit invalidation', async () => {
  const db = makeLocalD1();
  const env = { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', AI_GATEWAY_MODE: 'mock', NOW: FIXED_NOW };
  const session = { user: { id: 'u-beta', email: 'beta@example.test', name: 'Ada Beta' } };
  const { chapter } = getFirstChapter(PERSON_A);

  // Count starts at 0 in /api/me
  const me0 = await (await handleMe(env, session)).json();
  assert.equal(me0.usage.deepThisMonth, 0);
  assert.equal(me0.entitlements.deepPerMonth, 10);

  // 1st call: creates reading, count goes 0 → 1
  const r1 = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', {
      workflow: 'chapter_deep_dive',
      person: 'p-ada',
      anchorId: chapter.id,
      noteIds: ['note-1']
    }),
    env,
    session
  );
  assert.equal(r1.status, 201);
  const d1 = await r1.json();
  assert.equal(d1.cached, false);
  assert.equal(d1.usage.used, 1);
  assert.equal(d1.usage.limit, 10);
  assert.match(d1.reading.id, /^rd_[a-z2-7]{16}$/);
  assert.equal(d1.reading.workflow, 'chapter_deep_dive');
  assert.equal(d1.reading.status, 'done');
  assert.equal(d1.reading.body.questions.length, 3);
  assert.ok(d1.reading.body.sections.length >= 4);
  const words1 = [
    ...d1.reading.body.sections.flatMap((s) => [s.title, ...s.paragraphs.map((p) => p.text)]),
    ...d1.reading.body.questions
  ].join(' ').trim().split(/\s+/).length;
  assert.ok(words1 >= 350 && words1 <= 600, `Expected 350-600 words in chapter mock reading, got ${words1}`);
  assertNeutral(d1.reading.body);
  assertNeutralText(JSON.stringify(d1.reading.body));

  // Verify /api/me reports 1
  const me1 = await (await handleMe(env, session)).json();
  assert.equal(me1.usage.deepThisMonth, 1);

  // 2nd call (re-open identical request): idempotent cache hit, count stays 1 (0 → 1 → 1)
  const r2 = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', {
      workflow: 'chapter_deep_dive',
      person: 'p-ada',
      anchorId: chapter.id,
      noteIds: ['note-1']
    }),
    env,
    session
  );
  assert.equal(r2.status, 200);
  const d2 = await r2.json();
  assert.equal(d2.cached, true);
  assert.equal(d2.reading.id, d1.reading.id);
  assert.equal(d2.usage.used, 1);

  const me1Again = await (await handleMe(env, session)).json();
  assert.equal(me1Again.usage.deepThisMonth, 1);

  // Editing the ticked note updates its updated_at → new input_hash → count 1 → 2
  db.raw.prepare("UPDATE obc_notes SET body = 'Updated reflection.', updated_at = '2026-12-16T13:00:00.000Z' WHERE id = 'note-1'").run();
  const r3 = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', {
      workflow: 'chapter_deep_dive',
      person: 'p-ada',
      anchorId: chapter.id,
      noteIds: ['note-1']
    }),
    env,
    session
  );
  assert.equal(r3.status, 201);
  const d3 = await r3.json();
  assert.equal(d3.cached, false);
  assert.notEqual(d3.reading.id, d1.reading.id);
  assert.equal(d3.usage.used, 2);

  // Second workflow: Deep Bond Synthesis (bond_synthesis) → count 2 → 3
  const b1 = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', {
      workflow: 'bond_synthesis',
      person: PERSON_A,
      other: PERSON_B,
      context: 'cofounder',
      noteIds: ['note-1']
    }),
    env,
    session
  );
  assert.equal(b1.status, 201);
  const bd1 = await b1.json();
  assert.equal(bd1.reading.workflow, 'bond_synthesis');
  assert.equal(bd1.usage.used, 3);
  assert.equal(bd1.reading.body.questions.length, 3);
  const bondWords = [
    ...bd1.reading.body.sections.flatMap((s) => [s.title, ...s.paragraphs.map((p) => p.text)]),
    ...bd1.reading.body.questions
  ].join(' ').trim().split(/\s+/).length;
  assert.ok(bondWords >= 350 && bondWords <= 600, `Expected 350-600 words in bond mock reading, got ${bondWords}`);
  assertNeutral(bd1.reading.body);

  // GET /api/readings and GET /api/readings/:id remain readable even if beta is turned OFF
  const envBetaOff = { ...env, PERSONAL_OPEN_BETA: 'false' };
  const listRes = await handleReadings(
    new Request('https://natal.unforced.dev/api/readings?person=p-ada'),
    envBetaOff,
    session
  );
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  assert.equal(listData.readings.length, 2);

  const singleRes = await handleReadings(
    new Request(`https://natal.unforced.dev/api/readings/${d1.reading.id}`),
    envBetaOff,
    session,
    d1.reading.id
  );
  assert.equal(singleRes.status, 200);
  const singleData = await singleRes.json();
  assert.equal(singleData.reading.id, d1.reading.id);

  db.raw.close();
});

test('Monthly reading pool enforcement: 0 on Free (403), 10 on Open Beta (429 on 11th), 25 on Personal (429 on 26th)', async () => {
  const db = makeLocalD1();
  const { chapter } = getFirstChapter(PERSON_A);

  // 1. Free tier (PERSONAL_OPEN_BETA=false, plan=free) → 403 personal_required
  const freeRes = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', {
      workflow: 'chapter_deep_dive',
      person: PERSON_A,
      anchorId: chapter.id
    }),
    { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'false', AI_GATEWAY_MODE: 'mock', NOW: FIXED_NOW },
    { user: { id: 'u-free' } }
  );
  assert.equal(freeRes.status, 403);
  const freeData = await freeRes.json();
  assert.equal(freeData.error, 'personal_required');
  assert.equal(freeData.usage.limit, 0);

  // 2. Open Beta (10/mo): seed 10 done rows for u-beta in 2026-12, 11th rejected with 429
  for (let i = 0; i < 10; i++) {
    db.raw.prepare(`
      INSERT INTO obc_readings (id, user_id, workflow, person_id, anchor_id, input_hash, month, status, started_at, body_json, provenance_json, created_at)
      VALUES (?, 'u-beta', 'chapter_deep_dive', 'p-ada', 'ch:seed', ?, '2026-12', 'done', ?, '{}', '{}', ?)
    `).run(`rd_beta_seed_${i}`, `hash_beta_${i}`, FIXED_NOW, FIXED_NOW);
  }
  const beta11 = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', {
      workflow: 'chapter_deep_dive',
      person: PERSON_A,
      anchorId: chapter.id
    }),
    { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', AI_GATEWAY_MODE: 'mock', NOW: FIXED_NOW },
    { user: { id: 'u-beta' } }
  );
  assert.equal(beta11.status, 429);
  const beta11Data = await beta11.json();
  assert.equal(beta11Data.error, 'monthly_limit_reached');
  assert.equal(beta11Data.usage.used, 10);
  assert.equal(beta11Data.usage.limit, 10);

  // 3. Personal (25/mo): seed 24 done rows for u-pers → 25th succeeds (201), 26th rejected (429)
  for (let i = 0; i < 24; i++) {
    db.raw.prepare(`
      INSERT INTO obc_readings (id, user_id, workflow, person_id, anchor_id, input_hash, month, status, started_at, body_json, provenance_json, created_at)
      VALUES (?, 'u-pers', 'chapter_deep_dive', 'p-pers', 'ch:seed', ?, '2026-12', 'done', ?, '{}', '{}', ?)
    `).run(`rd_pers_seed_${i}`, `hash_pers_${i}`, FIXED_NOW, FIXED_NOW);
  }
  const pers25 = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', {
      workflow: 'chapter_deep_dive',
      person: PERSON_A,
      anchorId: chapter.id
    }),
    { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'false', AI_GATEWAY_MODE: 'mock', NOW: FIXED_NOW },
    { user: { id: 'u-pers' } }
  );
  assert.equal(pers25.status, 201);
  assert.equal((await pers25.json()).usage.used, 25);

  // Different request (bond_synthesis) is 26th → 429
  const pers26 = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', {
      workflow: 'bond_synthesis',
      person: PERSON_A,
      other: PERSON_B,
      context: 'friend'
    }),
    { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'false', AI_GATEWAY_MODE: 'mock', NOW: FIXED_NOW },
    { user: { id: 'u-pers' } }
  );
  assert.equal(pers26.status, 429);
  const pers26Data = await pers26.json();
  assert.equal(pers26Data.usage.used, 25);
  assert.equal(pers26Data.usage.limit, 25);

  db.raw.close();
});

test('Strict validator break-and-restore proofs: hallucinated calcId, Gene Keys leak, omitted fact, banned word, refusal & 503 NEVER burn credit', async () => {
  const db = makeLocalD1();
  const session = { user: { id: 'u-beta' } };
  const { chapter } = getFirstChapter(PERSON_A);

  const makeValidPayload = (citeId, startDate) => ({
    sections: [
      {
        title: "What's active",
        paragraphs: [
          {
            text: `In this timing window opening on ${startDate}, the active chapter calls for measured pacing and clear boundaries in Western astrology, grounded strictly in observed positions rather than prediction.`,
            cites: [citeId]
          }
        ]
      }
    ],
    questions: [
      'What feels most steady right now?',
      'Where would simpler pacing help?',
      'Which boundary deserves clear wording?'
    ],
    dates: [{ date: startDate, label: 'Window opens', cite: citeId }]
  });

  const gwAnswer = (obj, extra = {}) => Response.json({
    ok: true,
    answer: JSON.stringify(obj),
    cached: false,
    stop_reason: 'end_turn',
    usage: { input: 2400, output: 900, cache_read: 0, cache_write: 0, cost_usd: 0.0138 },
    remaining: { hour: 2, day: 4 },
    ...extra
  });

  const baseEnv = {
    DB: db,
    STAGING: 'true',
    PERSONAL_OPEN_BETA: 'true',
    NOW: FIXED_NOW,
    AI_GATEWAY_URL: 'https://haiku.gateway.test',
    AI_GATEWAY_KEY_DEEP: 'key-deep-test'
  };

  // 1. Hallucinated calcId on both attempts → 422, credit stays 0
  //    Also verify the exact haiku-gateway wire request (output_config.format json_schema <= 16,384 B).
  let calls = 0;
  let capturedReqBody = null;
  const badCiteRes = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', { workflow: 'chapter_deep_dive', person: PERSON_A, anchorId: chapter.id }),
    {
      ...baseEnv,
      AI_GATEWAY_FETCH: async (_url, init) => {
        calls++;
        capturedReqBody = JSON.parse(init.body);
        return gwAnswer(makeValidPayload('natal.tropical.hallucinated_planet', chapter.start));
      }
    },
    session
  );
  assert.equal(badCiteRes.status, 422);
  assert.equal(calls, 2, 'Validator must retry exactly once on failure');
  assert.equal(capturedReqBody.app, 'obc_deep');
  assert.deepEqual(Object.keys(capturedReqBody.output_config), ['format']);
  assert.equal(capturedReqBody.output_config.format.type, 'json_schema');
  assert.deepEqual(Object.keys(capturedReqBody.output_config.format).sort(), ['schema', 'type']);
  assert.deepEqual(capturedReqBody.output_config.format.schema, READING_OUTPUT_SCHEMA);
  const formatBytes = new TextEncoder().encode(JSON.stringify(capturedReqBody.output_config.format)).length;
  assert.ok(formatBytes > 0 && formatBytes <= 16_384, `output_config.format must be <= 16,384 bytes (got ${formatBytes})`);
  assert.equal(capturedReqBody.response_format, undefined);
  assert.equal(capturedReqBody.model, undefined);
  assert.equal(capturedReqBody.max_tokens, undefined);
  assert.equal(capturedReqBody.attempt, undefined);
  const badCiteBody = await badCiteRes.json();
  assert.equal(badCiteBody.status, 'failed');
  assert.equal(badCiteBody.usage.used, 0, 'Hallucinated calcId MUST NOT burn credit');
  assert.match(badCiteBody.errors.join(' '), /hallucinated|unknown calcId/i);

  // 2. Gene Keys triad / Siddhi leak → 422, credit stays 0
  const gkLeakRes = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', { workflow: 'chapter_deep_dive', person: PERSON_A, anchorId: chapter.id }),
    {
      ...baseEnv,
      AI_GATEWAY_FETCH: async () => {
        const leaked = makeValidPayload(chapter.id, chapter.start);
        leaked.sections[0].paragraphs[0].text += ' This activates the Shadow of Chaos and Siddhi of Synarchy.';
        return gwAnswer(leaked);
      }
    },
    session
  );
  assert.equal(gkLeakRes.status, 422);
  const gkLeakBody = await gkLeakRes.json();
  assert.equal(gkLeakBody.usage.used, 0, 'Gene Keys leak MUST NOT burn credit');
  assert.match(gkLeakBody.errors.join(' '), /neutrality/i);

  // 3. Omitted fact cited for unknown birth time (natal.tropical.ascendant) → 422, credit stays 0
  const { chapter: unknownCh } = getFirstChapter(PERSON_UNKNOWN_TIME);
  const omittedRes = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', { workflow: 'chapter_deep_dive', person: PERSON_UNKNOWN_TIME, anchorId: unknownCh.id }),
    {
      ...baseEnv,
      AI_GATEWAY_FETCH: async () => gwAnswer(makeValidPayload('natal.tropical.ascendant', unknownCh.start))
    },
    session
  );
  assert.equal(omittedRes.status, 422);
  const omittedBody = await omittedRes.json();
  assert.equal(omittedBody.usage.used, 0, 'Omitted fact citation MUST NOT burn credit');
  assert.match(omittedBody.errors.join(' '), /omitted/i);

  // 4. banned word ("confirms") + hallucinated date ("2099-01-01") → 422, credit stays 0
  const bannedDateRes = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', { workflow: 'chapter_deep_dive', person: PERSON_A, anchorId: chapter.id }),
    {
      ...baseEnv,
      AI_GATEWAY_FETCH: async () => {
        const bad = makeValidPayload(chapter.id, chapter.start);
        bad.sections[0].paragraphs[0].text += ' Human Design confirms this exact alignment on 2099-01-01.';
        return gwAnswer(bad);
      }
    },
    session
  );
  assert.equal(bannedDateRes.status, 422);
  const bannedDateBody = await bannedDateRes.json();
  assert.equal(bannedDateBody.usage.used, 0);
  assert.match(bannedDateBody.errors.join(' '), /banned_words/i);
  assert.match(bannedDateBody.errors.join(' '), /2099-01-01/);

  // 5. Upstream refusal (real haiku-gateway HTTP 422 refusal) → 422, NO retry, credit stays 0
  let refusalCalls = 0;
  const refusalRes = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', { workflow: 'chapter_deep_dive', person: PERSON_A, anchorId: chapter.id }),
    {
      ...baseEnv,
      AI_GATEWAY_FETCH: async () => {
        refusalCalls++;
        return Response.json(
          {
            ok: false,
            error: 'refusal',
            stop_reason: 'refusal',
            message: "The AI helper couldn't fulfill this request.",
            usage: { input: 1500, output: 120, cache_read: 0, cache_write: 0, cost_usd: 0.0042 },
            remaining: { hour: 2, day: 4 }
          },
          { status: 422 }
        );
      }
    },
    session
  );
  assert.equal(refusalRes.status, 422);
  assert.equal(refusalCalls, 1);
  const refusalBody = await refusalRes.json();
  assert.equal(refusalBody.error, 'refusal');
  assert.equal(refusalBody.stop_reason, 'refusal');
  assert.doesNotMatch(refusalBody.message, /00:00 UTC|resting/i);
  assert.equal(refusalBody.usage.used, 0, 'Refusal MUST NOT burn credit');

  // 6. Upstream no_output (real haiku-gateway HTTP 422 no_output) → 422, NO retry, credit stays 0
  let noOutCalls = 0;
  const noOutRes = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', { workflow: 'chapter_deep_dive', person: PERSON_A, anchorId: chapter.id }),
    {
      ...baseEnv,
      AI_GATEWAY_FETCH: async () => {
        noOutCalls++;
        return Response.json(
          {
            ok: false,
            error: 'no_output',
            stop_reason: 'max_tokens',
            message: 'The model returned no JSON.',
            usage: { input: 1000, output: 4000, cache_read: 0, cache_write: 0, cost_usd: 0.042 },
            remaining: { hour: 2, day: 4 }
          },
          { status: 422 }
        );
      }
    },
    session
  );
  assert.equal(noOutRes.status, 422);
  assert.equal(noOutCalls, 1);
  const noOutBody = await noOutRes.json();
  assert.equal(noOutBody.error, 'no_output');
  assert.equal(noOutBody.usage.used, 0, 'no_output MUST NOT burn credit');

  // 7a. Gateway 429 hourly rate_limited → 429 with retryAfterS + Retry-After, NEVER "resting until 00:00 UTC", credit stays 0
  const rateRes = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', { workflow: 'chapter_deep_dive', person: PERSON_A, anchorId: chapter.id }),
    {
      ...baseEnv,
      AI_GATEWAY_FETCH: async () => Response.json(
        {
          ok: false,
          error: 'rate_limited',
          message: "You're asking quickly — please try again in about 30 minutes.",
          retry_after_s: 1800
        },
        { status: 429, headers: { 'retry-after': '1800' } }
      )
    },
    session
  );
  assert.equal(rateRes.status, 429);
  assert.equal(rateRes.headers.get('retry-after'), '1800');
  const rateBody = await rateRes.json();
  assert.equal(rateBody.error, 'rate_limited');
  assert.equal(rateBody.retryAfterS, 1800);
  assert.notEqual(rateBody.resting, true);
  assert.match(rateBody.message, /hourly pace limit.*about 30 minutes/i);
  assert.doesNotMatch(rateBody.message, /resting/i);
  assert.equal(rateBody.usage.used, 0, 'Gateway hourly 429 MUST NOT burn credit');

  // 7a'. A 429 without the gateway's JSON (an edge 429) is not the client's limit: generic resting, never rate_limited
  const edge429 = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', { workflow: 'chapter_deep_dive', person: PERSON_A, anchorId: chapter.id }),
    { ...baseEnv, AI_GATEWAY_FETCH: async () => new Response('<html>Too Many Requests</html>', { status: 429 }) },
    session
  );
  assert.equal(edge429.status, 503);
  assert.equal((await edge429.json()).error, 'gateway_resting');

  // 7a''. A 422 that is neither refusal nor no_output is a gateway error, not a model refusal
  const other422 = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', { workflow: 'chapter_deep_dive', person: PERSON_A, anchorId: chapter.id }),
    { ...baseEnv, AI_GATEWAY_FETCH: async () => Response.json({ ok: false, error: 'something_else' }, { status: 422 }) },
    session
  );
  const other422Body = await other422.json();
  assert.notEqual(other422Body.error, 'refusal');
  assert.equal(other422Body.usage.used, 0);

  // 7b. Gateway 429 budget resting & 503 → 503 resting until 00:00 UTC, credit stays 0
  const budgetRestRes = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', { workflow: 'chapter_deep_dive', person: PERSON_A, anchorId: chapter.id }),
    {
      ...baseEnv,
      AI_GATEWAY_FETCH: async () => Response.json(
        { ok: false, error: 'resting', message: 'The AI helper is resting for today.', retry_after_s: 43200 },
        { status: 429, headers: { 'retry-after': '43200' } }
      )
    },
    session
  );
  assert.equal(budgetRestRes.status, 503);
  assert.equal(budgetRestRes.headers.get('retry-after'), '43200');
  const budgetRestBody = await budgetRestRes.json();
  assert.equal(budgetRestBody.resting, true);
  assert.equal(budgetRestBody.retryAfterS, 43200);
  assert.match(budgetRestBody.message, /resting until 00:00 UTC/i);
  assert.equal(budgetRestBody.usage.used, 0, 'Gateway resting 429 MUST NOT burn credit');

  const restRes = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', { workflow: 'chapter_deep_dive', person: PERSON_A, anchorId: chapter.id }),
    {
      ...baseEnv,
      AI_GATEWAY_FETCH: async () => new Response(JSON.stringify({ error: 'daily_budget_exhausted' }), { status: 503 })
    },
    session
  );
  assert.equal(restRes.status, 503);
  const restBody = await restRes.json();
  assert.equal(restBody.resting, true);
  assert.match(restBody.message, /resting until 00:00 UTC/i);
  assert.equal(restBody.usage.used, 0, 'Gateway 503 MUST NOT burn credit');

  // 8. Restore via one-retry recovery: attempt 1 fails with bad calcId, attempt 2 receives
  //    [VALIDATION_ERRORS] and returns valid grounded JSON in real `answer` field → 201, count goes 0 → 1!
  let retryAttempt = 0;
  let sawValidationFeedback = false;
  const recoverRes = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', { workflow: 'chapter_deep_dive', person: PERSON_A, anchorId: chapter.id }),
    {
      ...baseEnv,
      AI_GATEWAY_FETCH: async (_url, init) => {
        retryAttempt++;
        const reqBody = JSON.parse(init.body);
        if (retryAttempt === 1) {
          return gwAnswer(makeValidPayload('bad.fake.id', chapter.start));
        }
        sawValidationFeedback = reqBody.messages[0].content.includes('[VALIDATION_ERRORS]');
        return gwAnswer(makeValidPayload(chapter.id, chapter.start));
      }
    },
    session
  );
  assert.equal(recoverRes.status, 201);
  assert.equal(retryAttempt, 2);
  assert.equal(sawValidationFeedback, true);
  const recoverBody = await recoverRes.json();
  assert.equal(recoverBody.reading.status, 'done');
  assert.equal(recoverBody.usage.used, 1);

  db.raw.close();
});

test('validateReadingOutput directly rejects forbidden keys and accepts valid grounded output', () => {
  const ctx = {
    validIds: new Set(['ch:transit.saturn.square.sun@2026-10-03', 'natal.tropical.sun']),
    omittedIds: new Set(['natal.places']),
    validDates: new Set(['2026-10-03', '2026-12-16']),
    mask: ['Ada']
  };

  const valid = {
    sections: [{
      title: "What's active",
      paragraphs: [{
        text: 'Starting on 2026-10-03, Saturn forms a square to your birth Sun in Western astrology, inviting steady structure and honest pacing across daily commitments.',
        cites: ['ch:transit.saturn.square.sun@2026-10-03', 'natal.tropical.sun']
      }]
    }],
    questions: ['Question one?', 'Question two?', 'Question three?'],
    dates: [{ date: '2026-10-03', label: 'Chapter begins', cite: 'ch:transit.saturn.square.sun@2026-10-03' }]
  };
  assert.equal(validateReadingOutput(valid, ctx).ok, true);

  // Prefix omission check: natal.places.sun.mc matches omitted prefix natal.places
  const omittedPlaces = structuredClone(valid);
  omittedPlaces.sections[0].paragraphs[0].cites.push('natal.places.sun.mc');
  const resOm = validateReadingOutput(omittedPlaces, ctx);
  assert.equal(resOm.ok, false);
  assert.match(resOm.errors.join(' '), /omitted/i);

  // Human-readable prose dates are grounded the same way as ISO ones.
  const humanOk = structuredClone(valid);
  humanOk.sections[0].paragraphs[0].text = humanOk.sections[0].paragraphs[0].text.replace('2026-10-03', 'Oct 3, 2026');
  assert.equal(validateReadingOutput(humanOk, ctx).ok, true);
  for (const fine of ['Oct 3', '3rd October', 'In Mars 15, 2027 terms', 'line 3 of Marks 2027', 'Gate 34 may amplify', 'Line 5 may hold', 'Gate 12\nMay this cycle', 'Line 5 may 2026 bring']) {
    const ok = structuredClone(valid);
    ok.sections[0].paragraphs[0].text = ok.sections[0].paragraphs[0].text.replace('2026-10-03', fine);
    assert.equal(validateReadingOutput(ok, ctx).ok, true, `${fine} should pass`);
  }
  for (const invented of ['Oct 9, 2026', 'October 9th, 2026', 'oct 9, 2026', 'Oct 3,2027', '9 October 2026', 'Sept 3 2026', 'May 2', '30th April', 'around october 14', 'around march 14, 2027', 'may 9, 2026', '14 March 2027', 'Oct\u00a09, 2026']) {
    const bad = structuredClone(valid);
    bad.sections[0].paragraphs[0].text = bad.sections[0].paragraphs[0].text.replace('2026-10-03', invented);
    const res = validateReadingOutput(bad, ctx);
    assert.equal(res.ok, false, `${invented} should be rejected`);
    assert.match(res.errors.join(' '), /does not appear in the calculation input/);
  }

  // Long runs of spaces after a month-day stay linear (no backtracking blow-up).
  const spaced = structuredClone(valid);
  spaced.sections[0].paragraphs[0].text += ` Oct 3${' '.repeat(50_000)}x`;
  const t0 = performance.now();
  validateReadingOutput(spaced, ctx);
  assert.ok(performance.now() - t0 < 200, 'date check must stay fast on long whitespace');
});

test('An oversized data packet is cut inside [DATA]; [RULES] and [VALIDATION_ERRORS] always reach the model', () => {
  const dataPacket = { timeline: Array.from({ length: 4000 }, (_, i) => ({ id: `ov:${i}`, peak: '2027-01-01' })) };
  const msg = buildPromptPayload({
    workflow: 'bond_synthesis',
    dataPacket,
    editorialEntries: { 'x': { headline: 'h'.repeat(5000) } },
    notes: [{ id: 'n1', updated_at: '2026-12-01', body: 'b'.repeat(1200) }],
    validationErrors: ['Unknown calcId: fake']
  });
  assert.ok(msg.length <= 40_000, `prompt is ${msg.length} chars`);
  assert.match(msg, /\[RULES\]\nReturn ONLY valid JSON/);
  assert.match(msg, /\[VALIDATION_ERRORS\][\s\S]*Unknown calcId: fake$/);
  assert.ok(msg.indexOf('[DATA]') < msg.indexOf('[RULES]'), 'block order stays fixed');
});

test('A crash after the slot is reserved frees it: the row is failed and no reading is counted', async () => {
  const db = makeLocalD1();
  // D1 that fails the final "done" write, the last step after the reservation
  const flaky = {
    ...db,
    prepare(sql) {
      if (sql.includes("SET status = 'done'")) throw new Error('D1 went away');
      return db.prepare(sql);
    }
  };
  const env = { DB: flaky, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', AI_GATEWAY_MODE: 'mock', NOW: FIXED_NOW };
  const { chapter } = getFirstChapter(PERSON_A);
  await assert.rejects(
    handleReadings(
      jsonReq('https://natal.unforced.dev/api/readings', { workflow: 'chapter_deep_dive', person: PERSON_A, anchorId: chapter.id }),
      env,
      { user: { id: 'u-beta' } }
    ),
    /D1 went away/
  );
  const rows = db.raw.prepare("SELECT status FROM obc_readings WHERE user_id = 'u-beta'").all();
  assert.deepEqual(rows.map((r) => r.status), ['failed']);
  db.raw.close();
});

test('mock readings omit raw ISO dates in prose and contrived therapy prompts, while prompt rules enforce reference voice', async () => {
  const db = makeLocalD1();
  const env = { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', AI_GATEWAY_MODE: 'mock', NOW: FIXED_NOW };
  const session = { user: { id: 'u-beta', email: 'beta@example.test', name: 'Ada Beta' } };
  const { chapter } = getFirstChapter(PERSON_A);

  const chRes = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', {
      workflow: 'chapter_deep_dive',
      person: 'p-ada',
      anchorId: chapter.id
    }),
    env,
    session
  );
  assert.equal(chRes.status, 201);
  const chBody = (await chRes.json()).reading.body;

  const bondRes = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', {
      workflow: 'bond_synthesis',
      person: PERSON_A,
      other: PERSON_B,
      context: 'cofounder'
    }),
    env,
    session
  );
  assert.equal(bondRes.status, 201);
  const bondBody = (await bondRes.json()).reading.body;

  for (const [label, body] of [['chapter_deep_dive', chBody], ['bond_synthesis', bondBody]]) {
    const prose = [
      ...body.sections.flatMap((s) => [s.title, ...s.paragraphs.map((p) => p.text)]),
      ...body.questions,
      ...body.dates.map((d) => d.label)
    ].join('\n');
    assert.doesNotMatch(prose, /\b\d{4}-\d{2}-\d{2}\b/, `${label} prose must format dates cleanly rather than raw ISO`);
    assert.doesNotMatch(
      prose,
      /feel most tangible|unspoken assumption|actually lands well|steady attention right now/i,
      `${label} prose must not contain contrived self-help filler questions`
    );
    for (const d of body.dates) {
      assert.match(d.date, /^\d{4}-\d{2}-\d{2}$/, `${label} dates[].date must stay YYYY-MM-DD`);
    }
    assertNeutral(body);
    assertNeutralText(prose, { mask: ['Ada', 'Sam'] });
  }

  const prompt = buildPromptPayload({
    workflow: 'chapter_deep_dive',
    dataPacket: { asOf: '2026-12-16' },
    editorialEntries: {},
    notes: []
  });
  assert.match(prompt, /calm, plain voice that speaks to the reader as "you"/);
  assert.doesNotMatch(prompt, /handbook/i);
  assert.match(prompt, /Never give a compatibility, match or agreement score/);
  assert.match(prompt, /YYYY-MM-DD copied verbatim from \[DATA\]/);

  db.raw.close();
});

test('Gateway prose dates are checked as ISO against [DATA], then stored and returned as human-readable dates', async () => {
  const db = makeLocalD1();
  const session = { user: { id: 'u-beta', email: 'beta@example.test', name: 'Ada Beta' } };
  const { chapter: ch } = getFirstChapter(PERSON_A);
  const payload = {
    sections: [{
      title: "What's active",
      paragraphs: [{
        text: `In Western astrology this chapter window (${ch.id}) runs from ${ch.start} to ${ch.end}, a reference span for the transit from first contact to separation.`,
        cites: [ch.id]
      }]
    }],
    questions: [`What is planned near ${ch.start}?`, 'Question two?', 'Question three?'],
    dates: [{ date: ch.start, label: `Window opens ${ch.start}`, cite: ch.id }]
  };
  const env = {
    DB: db,
    STAGING: 'true',
    PERSONAL_OPEN_BETA: 'true',
    NOW: FIXED_NOW,
    AI_GATEWAY_URL: 'https://gw.test',
    AI_GATEWAY_KEY_DEEP: 'test-key',
    AI_GATEWAY_FETCH: async () => Response.json({ answer: JSON.stringify(payload) })
  };
  const res = await handleReadings(
    jsonReq('https://natal.unforced.dev/api/readings', { workflow: 'chapter_deep_dive', person: 'p-ada', anchorId: ch.id }),
    env,
    session
  );
  assert.equal(res.status, 201);
  const body = (await res.json()).reading.body;
  const human = (iso) => {
    const [y, m, d] = iso.split('-').map(Number);
    return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${d}, ${y}`;
  };
  assert.match(body.sections[0].paragraphs[0].text, new RegExp(`from ${human(ch.start)} to ${human(ch.end)}`));
  assert.equal(body.questions[0], `What is planned near ${human(ch.start)}?`);
  assert.equal(body.dates[0].label, `Window opens ${human(ch.start)}`);
  assert.equal(body.dates[0].date, ch.start, 'dates[].date stays YYYY-MM-DD');

  const stored = db.raw.prepare("SELECT body_json FROM obc_readings WHERE status = 'done'").get();
  assert.match(stored.body_json, new RegExp(`from ${human(ch.start)}`), 'the stored body carries the formatted dates');
  assert.ok(body.sections[0].paragraphs[0].text.includes(`(${ch.id})`), 'IDs quoted in prose keep their ISO date');

  // A reading stored before dates were formatted reads back formatted too.
  const row = db.raw.prepare("SELECT id FROM obc_readings WHERE status = 'done'").get();
  db.raw.prepare('UPDATE obc_readings SET body_json = ? WHERE id = ?').run(JSON.stringify(payload), row.id);
  const getRes = await handleReadings(new Request(`https://natal.unforced.dev/api/readings/${row.id}`), env, session, row.id);
  assert.equal(getRes.status, 200);
  const legacy = (await getRes.json()).reading.body;
  assert.match(legacy.sections[0].paragraphs[0].text, new RegExp(`to ${human(ch.end)}`));
  assert.equal(legacy.dates[0].date, ch.start);
  db.raw.close();
});
