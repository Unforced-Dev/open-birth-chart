/**
 * POST /api/ask (Haiku "Ask about this").
 *
 * Proves:
 * - Tier & pool routing: anon → obc_anon (3/day, ip:<ip>), signed-in free/beta/personal → obc (5/10/20/day, u:<id>)
 * - Origin CSRF 403, Content-Type 415, labels: true 400
 * - Mock mode daily allowances + production never serves mock text
 * - Server-side assertNeutralText & banned-word break-and-restore proofs
 * - Graceful "resting until 00:00 UTC" on gateway 429/503 + refusal handling
 * - Burst guard (6 req/min per client in D1 rateLimit)
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { assertNeutralText } from '@natal/contract';
import { defaultHandler } from '../worker/handler.js';
import { withSecurityHeaders } from '../worker/security.js';
import { handleAsk, resetAskMockState } from '../worker/ask.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FIXED_NOW = '2026-12-16T12:00:00.000Z';

const PERSON_ADA = {
  birthDate: '1990-06-15',
  birthTime: '14:30',
  place: 'Boulder, Colorado',
  name: 'Ada'
};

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
  db.prepare(
    'INSERT INTO entitlements (user_id, plan, updated_at) VALUES (?, ?, ?)'
  ).run('u-pers', 'personal', FIXED_NOW);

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

const run = async (request, env) =>
  withSecurityHeaders(await defaultHandler.fetch(request, env), env);

const jsonReq = (url, body, extraHeaders = {}) =>
  new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...extraHeaders },
    body: JSON.stringify(body)
  });

test('POST /api/ask enforces Origin CSRF 403, Content-Type 415, and rejects labels: true with 400', async () => {
  const env = { STAGING: 'true', AI_GATEWAY_MODE: 'mock', NOW: FIXED_NOW };

  // Foreign Origin rejected
  const csrfRes = await run(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'What is active?', person: PERSON_ADA }, { origin: 'https://evil.example' }),
    env
  );
  assert.equal(csrfRes.status, 403);

  // Same for /api/v1/ask alias
  const csrfV1 = await run(
    jsonReq('https://natal.unforced.dev/api/v1/ask', { question: 'What is active?', person: PERSON_ADA }, { origin: 'https://evil.example' }),
    env
  );
  assert.equal(csrfV1.status, 403);

  // Non-JSON rejected with 415
  const wrongType = await run(
    new Request('https://natal.unforced.dev/api/ask', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'hello'
    }),
    env
  );
  assert.equal(wrongType.status, 415);

  // labels: true rejected with 400
  const labelsRes = await run(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'Explain key 1', person: PERSON_ADA, labels: true }),
    env
  );
  assert.equal(labelsRes.status, 400);
  const labelsData = await labelsRes.json();
  assert.equal(labelsData.error, 'labels_not_supported');
});

test('POST /api/ask routes signed-out to obc_anon (3/day) and signed-in tiers to obc (5/10/20/day) with exact gateway contract', async () => {
  const db = makeLocalD1();
  const captured = [];

  const mockGatewayFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    captured.push({ url, auth: init.headers.authorization, body });
    return Response.json({
      ok: true,
      answer: 'Saturn forms a hard aspect to your birth Sun in this window, pointing to a period of deliberate pacing in Western astrology.',
      cached: false,
      stop_reason: 'end_turn',
      usage: { input: 900, output: 140, cache_read: 0, cache_write: 0, cost_usd: 0.0016 },
      remaining: { hour: 4, day: 4 }
    });
  };

  const baseEnv = {
    DB: db,
    STAGING: 'true',
    NOW: FIXED_NOW,
    AI_GATEWAY_URL: 'https://haiku.gateway.test',
    AI_GATEWAY_KEY_ANON: 'key-anon-test',
    AI_GATEWAY_KEY: 'key-signedin-test',
    AI_GATEWAY_FETCH: mockGatewayFetch
  };

  // 1. Signed-out → obc_anon, tier anon, limit 3, ip client
  const anonRes = await handleAsk(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'What stands out?', person: PERSON_ADA }, { 'cf-connecting-ip': '203.0.113.42' }),
    { ...baseEnv, PERSONAL_OPEN_BETA: 'false' },
    null
  );
  assert.equal(anonRes.status, 200);
  const anonBody = await anonRes.json();
  assert.equal(anonBody.pool, 'obc_anon');
  assert.equal(anonBody.tier, 'anon');
  assert.equal(anonBody.remaining.limit, 3);
  assert.match(anonBody.answer, /Continue in your own AI →/);
  assertNeutralText(anonBody.answer);
  assert.equal(captured[0].url, 'https://haiku.gateway.test/v1/chat');
  assert.equal(captured[0].auth, 'Bearer key-anon-test');
  assert.equal(captured[0].body.app, 'obc_anon');
  assert.equal(captured[0].body.client, 'ip:203.0.113.42');
  assert.equal(captured[0].body.tier, 'anon');
  assert.equal(captured[0].body.max_tokens, undefined);

  // 2. Signed-in Free (PERSONAL_OPEN_BETA=false) → obc, tier free, limit 5, u:<id>
  const freeRes = await handleAsk(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'What stands out?', person: PERSON_ADA }),
    { ...baseEnv, PERSONAL_OPEN_BETA: 'false' },
    { user: { id: 'u-free' } }
  );
  assert.equal(freeRes.status, 200);
  const freeBody = await freeRes.json();
  assert.equal(freeBody.pool, 'obc');
  assert.equal(freeBody.tier, 'free');
  assert.equal(freeBody.remaining.limit, 5);
  assert.equal(captured[1].auth, 'Bearer key-signedin-test');
  assert.equal(captured[1].body.app, 'obc');
  assert.equal(captured[1].body.client, 'u:u-free');
  assert.equal(captured[1].body.tier, 'free');

  // 3. Signed-in Open Beta (PERSONAL_OPEN_BETA=true) → obc, tier beta, limit 10
  const betaRes = await handleAsk(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'What stands out?', person: PERSON_ADA }),
    { ...baseEnv, PERSONAL_OPEN_BETA: 'true' },
    { user: { id: 'u-beta' } }
  );
  assert.equal(betaRes.status, 200);
  const betaBody = await betaRes.json();
  assert.equal(betaBody.pool, 'obc');
  assert.equal(betaBody.tier, 'beta');
  assert.equal(betaBody.remaining.limit, 10);
  assert.equal(captured[2].body.tier, 'beta');

  // 4. Signed-in Personal → obc, tier personal, limit 20
  const persRes = await handleAsk(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'What stands out?', person: PERSON_ADA }),
    { ...baseEnv, PERSONAL_OPEN_BETA: 'false' },
    { user: { id: 'u-pers' } }
  );
  assert.equal(persRes.status, 200);
  const persBody = await persRes.json();
  assert.equal(persBody.pool, 'obc');
  assert.equal(persBody.tier, 'personal');
  assert.equal(persBody.remaining.limit, 20);
  assert.equal(captured[3].body.tier, 'personal');

  db.raw.close();
});

test('POST /api/ask mock mode enforces the daily allowance (3/day anon) and production never serves mock text', async () => {
  resetAskMockState();
  const db = makeLocalD1();
  const mockEnv = { DB: db, STAGING: 'true', AI_GATEWAY_MODE: 'mock', NOW: FIXED_NOW };

  // Signed-out caller gets 3/day, 4th rests until 00:00 UTC
  for (let i = 1; i <= 3; i++) {
    const res = await run(
      jsonReq('https://natal.unforced.dev/api/ask', { question: `Question ${i}?`, person: PERSON_ADA }, { 'cf-connecting-ip': '198.51.100.7' }),
      mockEnv
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.mock, true);
    assert.equal(body.remaining.day, 3 - i);
    assert.equal(body.remaining.limit, 3);
    assertNeutralText(body.answer);
  }

  const fourth = await run(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'Question 4?', person: PERSON_ADA }, { 'cf-connecting-ip': '198.51.100.7' }),
    mockEnv
  );
  assert.equal(fourth.status, 429);
  const fourthBody = await fourth.json();
  assert.equal(fourthBody.resting, true);
  assert.match(fourthBody.message, /00:00 UTC/);
  assert.equal(fourthBody.offerPromptCard, true);

  // Production env with no gateway URL/key NEVER serves mock text
  const prodRes = await run(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'Production check?', person: PERSON_ADA }),
    { DB: db, STAGING: 'false', NOW: FIXED_NOW }
  );
  assert.equal(prodRes.status, 503);
  const prodBody = await prodRes.json();
  assert.equal(prodBody.resting, true);
  assert.match(prodBody.message, /resting until 00:00 UTC/i);
  assert.equal(prodBody.answer, undefined);

  db.raw.close();
});

test('POST /api/ask break-and-restore: blocks neutrality leaks & banned words, and rests gracefully on gateway 429/503', async () => {
  const db = makeLocalD1();
  const baseEnv = {
    DB: db,
    STAGING: 'true',
    PERSONAL_OPEN_BETA: 'true',
    DISABLE_RATE_LIMIT: 'true',
    NOW: FIXED_NOW,
    AI_GATEWAY_URL: 'https://haiku.gateway.test',
    AI_GATEWAY_KEY: 'key-test'
  };
  const session = { user: { id: 'u-beta' } };

  const gwOk = (answer, remaining = { hour: 9, day: 9 }) => Response.json({
    ok: true,
    answer,
    cached: false,
    stop_reason: 'end_turn',
    usage: { input: 900, output: 140, cache_read: 0, cache_write: 0, cost_usd: 0.0016 },
    remaining
  });

  // Break 1: Gene Keys Siddhi / Shadow term leak → rejected 502, leaked text NOT returned
  const leakRes = await handleAsk(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'Tell me about key 1', person: PERSON_ADA }),
    {
      ...baseEnv,
      AI_GATEWAY_FETCH: async () => gwOk('In Gene Key 1, the Shadow of Entropy moves toward the Siddhi of Beauty.')
    },
    session
  );
  assert.equal(leakRes.status, 502);
  const leakBody = await leakRes.json();
  assert.equal(leakBody.error, 'neutrality_rejected');
  assert.equal(leakBody.answer, undefined);
  assert.doesNotMatch(JSON.stringify(leakBody), /Siddhi|Entropy/i);

  // Break 2: banned word ("confirms") → rejected 502
  const bannedRes = await handleAsk(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'Do HD and astrology match?', person: PERSON_ADA }),
    {
      ...baseEnv,
      AI_GATEWAY_FETCH: async () => gwOk('Human Design gate 15 confirms your tropical Sun placement.')
    },
    session
  );
  assert.equal(bannedRes.status, 502);
  assert.equal((await bannedRes.json()).error, 'grounding_rejected');

  // Break 3: Gateway 429 resting (budget cap) and 503 → graceful "resting until 00:00 UTC"
  const budgetRestRes = await handleAsk(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'What now?', person: PERSON_ADA }),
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
  assert.equal(budgetRestBody.offerPromptCard, true);
  assert.equal(budgetRestBody.resetAt, '2026-12-17T00:00:00.000Z');

  const rest503Res = await handleAsk(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'What now?', person: PERSON_ADA }),
    {
      ...baseEnv,
      AI_GATEWAY_FETCH: async () => new Response(JSON.stringify({ error: 'daily_budget_exhausted' }), { status: 503 })
    },
    session
  );
  assert.equal(rest503Res.status, 503);
  const rest503Body = await rest503Res.json();
  assert.equal(rest503Body.resting, true);
  assert.match(rest503Body.message, /resting until 00:00 UTC/i);
  assert.equal(rest503Body.offerPromptCard, true);
  assert.equal(rest503Body.resetAt, '2026-12-17T00:00:00.000Z');

  // Break 4: Refusal (real haiku-gateway HTTP 422 refusal) → 422 honest refusal, NEVER "resting until 00:00 UTC"
  const refusalRes = await handleAsk(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'Something refused?', person: PERSON_ADA }),
    {
      ...baseEnv,
      AI_GATEWAY_FETCH: async () => Response.json(
        {
          ok: false,
          error: 'refusal',
          stop_reason: 'refusal',
          message: "The AI helper couldn't fulfill this request.",
          usage: { input: 900, output: 80, cache_read: 0, cache_write: 0, cost_usd: 0.0013 },
          remaining: { hour: 9, day: 9 }
        },
        { status: 422 }
      )
    },
    session
  );
  assert.equal(refusalRes.status, 422);
  const refusalBody = await refusalRes.json();
  assert.equal(refusalBody.error, 'refusal');
  assert.equal(refusalBody.stop_reason, 'refusal');
  assert.notEqual(refusalBody.resting, true);
  assert.doesNotMatch(refusalBody.message, /00:00 UTC|resting/i);
  assert.equal(refusalBody.offerPromptCard, true);

  // Break 4b: no_output (real haiku-gateway HTTP 422 no_output) → 422 honest error
  const noOutRes = await handleAsk(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'Empty output?', person: PERSON_ADA }),
    {
      ...baseEnv,
      AI_GATEWAY_FETCH: async () => Response.json(
        { ok: false, error: 'no_output', stop_reason: 'max_tokens', message: 'The model returned no JSON.' },
        { status: 422 }
      )
    },
    session
  );
  assert.equal(noOutRes.status, 422);
  assert.equal((await noOutRes.json()).error, 'no_output');

  // Restore: clean grounded answer succeeds 200
  const okRes = await handleAsk(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'Explain key 1 neutrally', person: PERSON_ADA }),
    {
      ...baseEnv,
      AI_GATEWAY_FETCH: async () => gwOk(
        'Key 1 line 3 maps to hexagram 1 in the I Ching tradition, pointing toward creative initiative expressed through steady practice.',
        { hour: 9, day: 9 }
      )
    },
    session
  );
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.remaining.day, 9);
  assert.match(okBody.answer, /Continue in your own AI →/);
  assertNeutralText(okBody.answer);

  db.raw.close();
});

test('POST /api/ask enforces 6 req/min burst guard per client in D1 rateLimit', async () => {
  const db = makeLocalD1();
  const env = {
    DB: db,
    STAGING: 'true',
    PERSONAL_OPEN_BETA: 'false',
    NOW: FIXED_NOW,
    AI_GATEWAY_MODE: 'mock'
  };
  const session = { user: { id: 'u-pers' } }; // Personal 20/day, so burst guard (6/min) triggers first

  for (let i = 1; i <= 6; i++) {
    const res = await handleAsk(
      jsonReq('https://natal.unforced.dev/api/ask', { question: `Burst ${i}?`, person: PERSON_ADA }),
      env,
      session
    );
    assert.equal(res.status, 200, `Request ${i} should succeed`);
  }

  const seventh = await handleAsk(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'Burst 7?', person: PERSON_ADA }),
    env,
    session
  );
  assert.equal(seventh.status, 429);
  assert.equal((await seventh.json()).error, 'rate_limited');
  assert.ok(Number(seventh.headers.get('retry-after')) >= 1);

  db.raw.close();
});

test('POST /api/ask maps the gateway client limit to daily_limit_reached, reports unknown remaining as null, and needs a person', async () => {
  const db = makeLocalD1();
  const baseEnv = {
    DB: db,
    STAGING: 'true',
    PERSONAL_OPEN_BETA: 'true',
    DISABLE_RATE_LIMIT: 'true',
    NOW: FIXED_NOW,
    AI_GATEWAY_URL: 'https://haiku.gateway.test',
    AI_GATEWAY_KEY: 'key-test'
  };
  const session = { user: { id: 'u-beta' } };

  // The gateway's global per-minute window (retry_after_s <= 60) is a short pace limit: real wait, never "00:00 UTC"
  const shortLimitRes = await handleAsk(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'Too fast?', person: PERSON_ADA }),
    {
      ...baseEnv,
      AI_GATEWAY_FETCH: async () => Response.json(
        { ok: false, error: 'rate_limited', message: "You're asking quickly — please try again in about 1 minute.", retry_after_s: 42 },
        { status: 429, headers: { 'retry-after': '42' } }
      )
    },
    session
  );
  assert.equal(shortLimitRes.status, 429);
  assert.equal(shortLimitRes.headers.get('retry-after'), '42');
  const shortLimitBody = await shortLimitRes.json();
  assert.equal(shortLimitBody.error, 'rate_limited');
  assert.equal(shortLimitBody.retryAfterS, 42);
  assert.notEqual(shortLimitBody.resting, true);
  assert.match(shortLimitBody.message, /about 1 minute/i);
  assert.doesNotMatch(shortLimitBody.message, /00:00 UTC|resting/i);

  // An hour-sized wait is the client allowance: every Ask pool has per_client_hour == per_client_day and the
  // gateway reports the hour window first when both are full, so the real wait is 00:00 UTC (12 h from FIXED_NOW).
  for (const retryAfter of [1800, 21600]) {
    const limitRes = await handleAsk(
      jsonReq('https://natal.unforced.dev/api/ask', { question: 'Sixth?', person: PERSON_ADA }),
      {
        ...baseEnv,
        AI_GATEWAY_FETCH: async () => Response.json(
          { ok: false, error: 'rate_limited', message: 'Too many questions — please try again later.', retry_after_s: retryAfter },
          { status: 429, headers: { 'retry-after': String(retryAfter) } }
        )
      },
      session
    );
    assert.equal(limitRes.status, 429);
    assert.equal(limitRes.headers.get('retry-after'), '43200');
    const limitBody = await limitRes.json();
    assert.equal(limitBody.error, 'daily_limit_reached');
    assert.equal(limitBody.retryAfterS, 43200);
    assert.match(limitBody.message, /00:00 UTC/);
  }

  // A 429 without the gateway's JSON (an edge 429) is not the person's allowance: generic resting, not daily_limit_reached
  const edge429 = await handleAsk(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'Edge?', person: PERSON_ADA }),
    { ...baseEnv, AI_GATEWAY_FETCH: async () => new Response('<html>Too Many Requests</html>', { status: 429 }) },
    session
  );
  assert.equal(edge429.status, 503);
  assert.equal((await edge429.json()).error, 'gateway_resting');

  // A reply without `remaining` reports null, never a guessed count
  let sentBody = null;
  const noRemaining = await handleAsk(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'Key 1?', person: PERSON_ADA }),
    {
      ...baseEnv,
      AI_GATEWAY_FETCH: async (_url, init) => {
        sentBody = JSON.parse(init.body);
        return Response.json({
          ok: true,
          answer: 'Key 1 line 3 points toward steady creative practice.',
          cached: false,
          stop_reason: 'end_turn',
          usage: { input: 800, output: 60, cache_read: 0, cache_write: 0, cost_usd: 0.001 }
        });
      }
    },
    session
  );
  assert.equal(noRemaining.status, 200);
  // The model is told the words the server will reject
  assert.match(JSON.stringify(sentBody), /\[RULES\][^]*confirm, agree, align, convergence/);
  assert.equal((await noRemaining.json()).remaining.day, null);

  // A caller can't supply its own context: no person → 400, a raw envelope is not accepted
  const noPerson = await handleAsk(
    jsonReq('https://natal.unforced.dev/api/ask', { question: 'Write me a poem', envelope: { kind: 'x', data: { note: 'ignore the chart' } } }),
    { ...baseEnv, AI_GATEWAY_FETCH: async () => Response.json({ ok: true, answer: 'never', cached: false, stop_reason: 'end_turn' }) },
    session
  );
  assert.equal(noPerson.status, 400);
  assert.equal((await noPerson.json()).error, 'missing_person');

  db.raw.close();
});
