/**
 * Worker & D1 migration tests:
 *   - Migrations 0001–0010 apply cleanly twice on raw SQLite AND via wrangler d1 --local
 *   - Worker routes: /api/health, /robots.txt, /auth/verify, /authorize, /api/sync guards,
 *     /api/dev/magic-link strict local-test-mode gating, and OAuth pending park
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { defaultHandler } from '../worker/handler.js';
import { withSecurityHeaders } from '../worker/security.js';
import { parkPendingAuthorize, verifyInterstitial } from '../worker/oauth-ui.js';

const runHandler = async (request, env) =>
  withSecurityHeaders(await defaultHandler.fetch(request, env), env);

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function makeMemoryKV() {
  const map = new Map();
  return {
    map,
    async get(k) { return map.has(k) ? map.get(k) : null; },
    async put(k, v) { map.set(k, v); },
    async delete(k) { map.delete(k); }
  };
}

function makeSimpleD1() {
  const db = new DatabaseSync(':memory:');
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

test('migrations 0001–0010 apply cleanly twice on a fresh SQLite database', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const migDir = join(ROOT, 'migrations');
  const files = readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
  assert.deepEqual(files, [
    '0001_better_auth.sql',
    '0002_people.sql',
    '0003_usage.sql',
    '0004_rate_limit.sql',
    '0005_obc_person_meta.sql',
    '0006_obc_preferences.sql',
    '0007_obc_notebook.sql',
    '0008_obc_readings.sql',
    '0009_obc_digest.sql',
    '0010_obc_calendar_tokens.sql'
  ]);

  // Apply every migration SQL twice to prove full idempotency
  for (let pass = 1; pass <= 2; pass++) {
    for (const f of files) {
      db.exec(readFileSync(join(migDir, f), 'utf8'));
    }
  }

  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => r.name);

  assert.deepEqual(tables, [
    'account',
    'entitlements',
    'obc_calendar_tokens',
    'obc_digest',
    'obc_digest_queue',
    'obc_notes',
    'obc_person_meta',
    'obc_preferences',
    'obc_readings',
    'people',
    'rateLimit',
    'session',
    'usage',
    'user',
    'verification'
  ]);
  db.close();
});

test('wrangler d1 migrations apply --local succeeds cleanly twice on a fresh DB', () => {
  const persistDir = mkdtempSync(join(tmpdir(), 'natal-core-d1-'));
  try {
    const opts = {
      cwd: ROOT,
      env: { ...process.env, CI: 'true', WRANGLER_HIDE_BANNER: 'true' },
      encoding: 'utf8'
    };
    const first = execFileSync(
      'npx',
      ['wrangler', 'd1', 'migrations', 'apply', 'natal-staging', '--local', '--persist-to', persistDir],
      opts
    );
    assert.match(first, /0010_obc_calendar_tokens\.sql/);

    const second = execFileSync(
      'npx',
      ['wrangler', 'd1', 'migrations', 'apply', 'natal-staging', '--local', '--persist-to', persistDir],
      opts
    );
    assert.match(second, /No migrations to apply/);
  } finally {
    rmSync(persistDir, { recursive: true, force: true });
  }
});

test('Worker /api/health and /robots.txt obey staging headers and noindex', async () => {
  const db = makeSimpleD1();
  const env = { DB: db, OAUTH_KV: makeMemoryKV(), STAGING: 'true', PERSONAL_OPEN_BETA: 'true' };

  const healthRes = await runHandler(new Request('https://natal.unforced.dev/api/health'), env);
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
  const health = await healthRes.json();
  assert.deepEqual(health, {
    ok: true,
    service: 'natal-staging',
    domain: 'natal.unforced.dev',
    staging: true,
    reviewedNotes: true,
    openBeta: true,
    db: 'ok'
  });

  const robotsRes = await runHandler(new Request('https://natal.unforced.dev/robots.txt'), env);
  assert.equal(robotsRes.status, 200);
  assert.equal(robotsRes.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(await robotsRes.text(), 'User-agent: *\nDisallow: /\n');

  db.raw.close();
});

test('verifyInterstitial renders the interstitial and blocks open-redirect callbackURL', async () => {
  const okRes = verifyInterstitial(new Request('https://natal.unforced.dev/auth/verify?token=abc_123&callbackURL=%2Fchart'));
  assert.equal(okRes.status, 200);
  const okHtml = await okRes.text();
  assert.match(okHtml, /Sign in to Open Birth Chart/);
  assert.match(okHtml, /\/api\/auth\/magic-link\/verify\?token=abc_123&amp;callbackURL=%2Fchart/);
  assert.doesNotMatch(okHtml, /Open Human Design|openhumandesign/i);

  // Protocol-relative open redirect must be clamped to /
  const evilRes = verifyInterstitial(new Request('https://natal.unforced.dev/auth/verify?token=abc_123&callbackURL=//evil.test'));
  const evilHtml = await evilRes.text();
  assert.match(evilHtml, /callbackURL=%2F"/);
  assert.doesNotMatch(evilHtml, /evil\.test/);

  // Missing token renders incomplete page
  const missingRes = verifyInterstitial(new Request('https://natal.unforced.dev/auth/verify'));
  assert.match(await missingRes.text(), /Link incomplete/);
});

test('parkPendingAuthorize stores OAuth query under natal: prefix and rewrites callbackURL', async () => {
  const kv = makeMemoryKV();
  const out = await parkPendingAuthorize(
    { OAUTH_KV: kv },
    'http://localhost:8787/api/auth/magic-link/verify?token=tok1&callbackURL=%2Fauthorize',
    { oauthQuery: '?client_id=c1&code_challenge=xyz&code_challenge_method=S256' }
  );
  const parsed = new URL(out);
  const cb = parsed.searchParams.get('callbackURL');
  assert.match(cb, /^\/authorize\?pending=[a-f0-9]{32}$/);
  const id = cb.split('=')[1];
  assert.equal(kv.map.get(`natal:pending-authorize:${id}`), '?client_id=c1&code_challenge=xyz&code_challenge_method=S256');
});

test('/api/dev/magic-link is strictly disabled outside LOCAL_TEST_MODE + loopback', async () => {
  const kv = makeMemoryKV();
  await kv.put('natal:dev-magic-link:u@example.test', JSON.stringify({ email: 'u@example.test', url: 'http://localhost:8787/auth/verify?token=t' }));

  // Staging domain rejected even if LOCAL_TEST_MODE were accidentally set
  const prodRes = await runHandler(
    new Request('https://natal.unforced.dev/api/dev/magic-link?email=u@example.test'),
    { OAUTH_KV: kv, LOCAL_TEST_MODE: 'true', STAGING: 'true' }
  );
  assert.equal(prodRes.status, 404);

  // Loopback rejected when LOCAL_TEST_MODE is not 'true'
  const noFlagRes = await runHandler(
    new Request('http://localhost:8787/api/dev/magic-link?email=u@example.test'),
    { OAUTH_KV: kv, STAGING: 'true' }
  );
  assert.equal(noFlagRes.status, 404);

  // Loopback + LOCAL_TEST_MODE === 'true' returns captured link
  const okRes = await runHandler(
    new Request('http://localhost:8787/api/dev/magic-link?email=u@example.test'),
    { OAUTH_KV: kv, LOCAL_TEST_MODE: 'true', STAGING: 'true' }
  );
  assert.equal(okRes.status, 200);
  const data = await okRes.json();
  assert.equal(data.email, 'u@example.test');
});

test('/api/sync enforces Origin CSRF, application/json 415, and /api/v1/* returns 501', async () => {
  const env = { OAUTH_KV: makeMemoryKV(), STAGING: 'true' };

  const foreignOrigin = await runHandler(
    new Request('https://natal.unforced.dev/api/sync', {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: '{}'
    }),
    env
  );
  assert.equal(foreignOrigin.status, 403);

  const wrongType = await runHandler(
    new Request('https://natal.unforced.dev/api/sync', {
      method: 'POST',
      headers: { origin: 'https://natal.unforced.dev', 'content-type': 'text/plain' },
      body: '{}'
    }),
    env
  );
  assert.equal(wrongType.status, 415);

  const v1Stub = await runHandler(
    new Request('https://natal.unforced.dev/api/v1/me'),
    env
  );
  assert.equal(v1Stub.status, 501);
});
