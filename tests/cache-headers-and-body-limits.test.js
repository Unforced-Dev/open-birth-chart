/**
 * Security hardening regression tests:
 * - Default Cache-Control: no-store on /mcp (including 401/405/400/413/200/202) and /api/*
 *         while preserving explicit public caching on public non-private routes.
 * - Cache-Control: private, no-store on ?private=1 exports (/chart.json, /chart.md,
 *         /timing.json, /bond.json, /og/chart.svg, /api/v1/chart, /api/v1/timing, /api/v1/bond).
 * - Request body byte-length caps & true UTF-8 byte enforcement returning HTTP 413 on
 *         POST /mcp (> 64 KB), DELETE /api/notes (> 16 KB), POST /api/ask (> 64 KB UTF-8),
 *         and POST /api/readings (> 128 KB UTF-8), including missing/forged Content-Length.
 * - Static asset security headers file app/public/_headers.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { defaultHandler } from '../worker/handler.js';
import { handleMcpRequest, MAX_MCP_BODY_BYTES } from '../worker/mcp.js';
import { handleNotes, readUtf8BodyCapped } from '../worker/api.js';
import { handleAsk } from '../worker/ask.js';
import { handleReadings } from '../worker/readings.js';

const FIXED_NOW = '2026-12-19T10:00:00Z';
const ENV_BASE = {
  STAGING: 'true',
  NOW: FIXED_NOW,
  ENABLE_EXTERNAL_GEOCODE: 'false',
  PERSONAL_OPEN_BETA: 'true',
  LOCAL_TEST_MODE: 'true',
  AI_GATEWAY_MODE: 'mock'
};

const BASE_ORIGIN = 'https://natal.unforced.dev';
const AUTH_SESSION = { user: { id: 'u_test_10m', email: 'test@example.com' } };
const MCP_CTX = {
  props: {
    userId: 'u_test_10m',
    email: 'test@example.com',
    clientId: 'client_10m',
    clientName: 'Test Client',
    scope: ['charts:read', 'notes:read'],
    audience: `${BASE_ORIGIN}/mcp`
  }
};

function makeChunkedRequest(url, { method = 'POST', headers = {}, text }) {
  const bytes = new TextEncoder().encode(text);
  const stream = new ReadableStream({
    start(controller) {
      const mid = Math.floor(bytes.byteLength / 2);
      if (mid > 0) controller.enqueue(bytes.slice(0, mid));
      controller.enqueue(bytes.slice(mid));
      controller.close();
    }
  });
  return new Request(url, {
    method,
    headers,
    body: stream,
    duplex: 'half'
  });
}

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function makeLocalD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const migDir = join(ROOT, 'migrations');
  for (const f of readdirSync(migDir).filter((n) => n.endsWith('.sql')).sort()) {
    db.exec(readFileSync(join(migDir, f), 'utf8'));
  }
  const execFor = (stmt, params = []) => ({
    async first() {
      const row = stmt.get(...params);
      return row ?? null;
    },
    async all() {
      return { results: stmt.all(...params), meta: { changes: 0 } };
    },
    async run() {
      const info = stmt.run(...params);
      return { meta: { changes: Number(info?.changes || 0) } };
    }
  });
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      return {
        ...execFor(stmt),
        bind(...params) {
          return execFor(stmt, params);
        }
      };
    }
  };
}

test('/mcp responses emit Cache-Control: no-store across unauth 401, 405, 400, 413, 200, and 202', async () => {
  const unauthDirect = await handleMcpRequest(
    new Request(`${BASE_ORIGIN}/mcp`, { method: 'POST', body: '{}' }),
    ENV_BASE,
    {}
  );
  assert.equal(unauthDirect.status, 401);
  assert.equal(unauthDirect.headers.get('cache-control'), 'no-store');

  const getRes = await handleMcpRequest(new Request(`${BASE_ORIGIN}/mcp`, { method: 'GET' }), ENV_BASE, MCP_CTX);
  assert.equal(getRes.status, 405);
  assert.equal(getRes.headers.get('cache-control'), 'no-store');

  const badJsonRes = await handleMcpRequest(
    new Request(`${BASE_ORIGIN}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not-json'
    }),
    ENV_BASE,
    MCP_CTX
  );
  assert.equal(badJsonRes.status, 400);
  assert.equal(badJsonRes.headers.get('cache-control'), 'no-store');

  const okRes = await handleMcpRequest(
    new Request(`${BASE_ORIGIN}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
    }),
    ENV_BASE,
    MCP_CTX
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get('cache-control'), 'no-store');

  const notifRes = await handleMcpRequest(
    new Request(`${BASE_ORIGIN}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })
    }),
    ENV_BASE,
    MCP_CTX
  );
  assert.equal(notifRes.status, 202);
  assert.equal(notifRes.headers.get('cache-control'), 'no-store');
});

test('/api/* defaults to Cache-Control: no-store while preserving public routes', async () => {
  const noStoreRoutes = [
    { path: '/api/me', method: 'GET', expectStatus: 200 },
    { path: '/api/v1/chart?d=1990-06-15', method: 'GET', expectStatus: 200 },
    { path: '/api/v1/timing?d=1990-06-15', method: 'GET', expectStatus: 200 },
    { path: '/api/v1/bond?a.d=1990-06-15&b.d=1992-03-22', method: 'GET', expectStatus: 200 },
    { path: '/api/sync', method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', expectStatus: 401 },
    { path: '/api/notes', method: 'GET', expectStatus: 401 },
    { path: '/api/preferences', method: 'GET', expectStatus: 401 },
    { path: '/api/oauth/grants', method: 'GET', expectStatus: 401 },
    { path: '/api/readings', method: 'GET', expectStatus: 401 },
    { path: '/api/digest', method: 'GET', expectStatus: 401 },
    { path: '/api/ask', method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', expectStatus: 400 },
    { path: '/api/health', method: 'GET', expectStatus: 200 },
    { path: '/api/v1/nonexistent', method: 'GET', expectStatus: 501 },
    { path: '/api/nonexistent', method: 'GET', expectStatus: 404 }
  ];

  const env = { ...ENV_BASE, DB: makeLocalD1() };
  for (const r of noStoreRoutes) {
    const res = await defaultHandler.fetch(
      new Request(`${BASE_ORIGIN}${r.path}`, {
        method: r.method,
        headers: r.headers,
        body: r.body
      }),
      env
    );
    assert.equal(res.status, r.expectStatus, `${r.method} ${r.path} status`);
    assert.equal(res.headers.get('cache-control'), 'no-store', `${r.method} ${r.path} cache-control`);
  }

  const publicRoutes = [
    { path: '/api/v1/places?q=Boulder', expectPrefix: 'public, max-age=3600' },
    { path: '/api/v1/editorial?ids=natal.tropical.sun', expectPrefix: 'public, max-age=300' },
    { path: '/api/guide-context.txt', expectPrefix: 'public, max-age=3600' },
    { path: '/api/reading-context.txt', expectPrefix: 'public, max-age=3600' },
    { path: '/chart.json?d=1990-06-15', expectPrefix: 'public, max-age=3600' },
    { path: '/chart.md?d=1990-06-15', expectPrefix: 'public, max-age=3600' },
    { path: '/og/chart.svg?d=1990-06-15', expectPrefix: 'public, max-age=3600' },
    { path: '/llms.txt', expectPrefix: 'public, max-age=3600' }
  ];

  for (const r of publicRoutes) {
    const res = await defaultHandler.fetch(new Request(`${BASE_ORIGIN}${r.path}`), ENV_BASE);
    assert.equal(res.status, 200, `GET ${r.path} status`);
    assert.equal(res.headers.get('cache-control'), r.expectPrefix, `GET ${r.path} cache-control`);
  }
});

test('?private=1 exports and API chart routes emit Cache-Control: private, no-store', async () => {
  const privateGetRoutes = [
    '/chart.json?d=1990-06-15&private=1',
    '/chart.md?d=1990-06-15&private=1',
    '/timing.json?d=1990-06-15&private=1',
    '/bond.json?a.d=1990-06-15&b.d=1992-03-22&private=1',
    '/og/chart.svg?d=1990-06-15&private=1',
    '/api/v1/chart?d=1990-06-15&private=1',
    '/api/v1/timing?d=1990-06-15&private=1',
    '/api/v1/bond?a.d=1990-06-15&b.d=1992-03-22&private=1'
  ];

  for (const path of privateGetRoutes) {
    const res = await defaultHandler.fetch(new Request(`${BASE_ORIGIN}${path}`), ENV_BASE);
    assert.equal(res.status, 200, `GET ${path} status`);
    assert.equal(res.headers.get('cache-control'), 'private, no-store', `GET ${path} cache-control`);
  }

  const refOnlyPrivateRes = await defaultHandler.fetch(new Request(`${BASE_ORIGIN}/chart.json?private=1`), ENV_BASE);
  assert.equal(refOnlyPrivateRes.status, 400);
  assert.equal(refOnlyPrivateRes.headers.get('cache-control'), 'private, no-store');

  const privatePostRes = await defaultHandler.fetch(
    new Request(`${BASE_ORIGIN}/api/v1/chart`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ person: { date: '1990-06-15' }, private: true })
    }),
    ENV_BASE
  );
  assert.equal(privatePostRes.status, 200);
  assert.equal(privatePostRes.headers.get('cache-control'), 'private, no-store');
});

test('POST /mcp enforces 64 KB UTF-8 body cap before JSON parsing (returns 413)', async () => {
  const bigAscii = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', pad: 'a'.repeat(MAX_MCP_BODY_BYTES + 1024) });
  const resBig = await handleMcpRequest(
    makeChunkedRequest(`${BASE_ORIGIN}/mcp`, {
      headers: { 'content-type': 'application/json' },
      text: bigAscii
    }),
    ENV_BASE,
    MCP_CTX
  );
  assert.equal(resBig.status, 413);
  assert.equal(resBig.headers.get('cache-control'), 'no-store');
  const bigJson = await resBig.json();
  assert.match(bigJson.error?.message || '', /payload_too_large/);

  // 30,000 CJK chars => UTF-16 length < 65,536, UTF-8 byte length > 90,000
  const multiBytePayload = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping', pad: '中'.repeat(30_000) });
  assert.ok(multiBytePayload.length < MAX_MCP_BODY_BYTES);
  assert.ok(new TextEncoder().encode(multiBytePayload).byteLength > MAX_MCP_BODY_BYTES);

  const resMulti = await handleMcpRequest(
    makeChunkedRequest(`${BASE_ORIGIN}/mcp`, {
      headers: { 'content-type': 'application/json' },
      text: multiBytePayload
    }),
    ENV_BASE,
    MCP_CTX
  );
  assert.equal(resMulti.status, 413);
  assert.equal(resMulti.headers.get('cache-control'), 'no-store');

  // Forged small Content-Length must still fail with 413 when streamed bytes exceed cap.
  const resForged = await handleMcpRequest(
    makeChunkedRequest(`${BASE_ORIGIN}/mcp`, {
      headers: { 'content-type': 'application/json', 'content-length': '16' },
      text: bigAscii
    }),
    ENV_BASE,
    MCP_CTX
  );
  assert.equal(resForged.status, 413);
});

test('DELETE /api/notes enforces 16 KB UTF-8 body cap (returns 413)', async () => {
  const env = { ...ENV_BASE, DB: makeLocalD1() };

  const bigDelete = JSON.stringify({ id: 'missing', pad: 'a'.repeat(300 * 1024) });
  const resBig = await handleNotes(
    env,
    AUTH_SESSION,
    makeChunkedRequest(`${BASE_ORIGIN}/api/notes`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      text: bigDelete
    }),
    null
  );
  assert.equal(resBig.status, 413);

  // 8,000 CJK chars => UTF-16 length ~8,020 < 16,384, UTF-8 byte length ~24,020 > 16,384
  const multiByteDelete = JSON.stringify({ id: 'missing', pad: '中'.repeat(8_000) });
  assert.ok(multiByteDelete.length < 16 * 1024);
  assert.ok(new TextEncoder().encode(multiByteDelete).byteLength > 16 * 1024);

  const resMulti = await handleNotes(
    env,
    AUTH_SESSION,
    makeChunkedRequest(`${BASE_ORIGIN}/api/notes`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      text: multiByteDelete
    }),
    null
  );
  assert.equal(resMulti.status, 413);
});

test('POST /api/ask and POST /api/readings enforce UTF-8 byte length limits (returns 413)', async () => {
  const env = { ...ENV_BASE, DB: makeLocalD1() };

  // 40,057 UTF-16 chars of '中' => ~120 KB UTF-8 (> 64 KB limit)
  const askPayload = JSON.stringify({
    question: 'What does this mean?',
    person: { date: '1990-06-15' },
    pad: '中'.repeat(40_000)
  });
  assert.ok(askPayload.length < 64 * 1024);
  assert.ok(new TextEncoder().encode(askPayload).byteLength > 64 * 1024);

  const askRes = await handleAsk(
    makeChunkedRequest(`${BASE_ORIGIN}/api/ask`, {
      headers: { 'content-type': 'application/json' },
      text: askPayload
    }),
    env,
    AUTH_SESSION
  );
  assert.equal(askRes.status, 413);
  assert.equal((await askRes.json()).error, 'request_too_large');

  // 50,000 UTF-16 chars of '中' => ~150 KB UTF-8 (> 128 KB limit)
  const readingsPayload = JSON.stringify({
    workflow: 'chapter_deep_dive',
    person: { date: '1990-06-15' },
    pad: '中'.repeat(50_000)
  });
  assert.ok(readingsPayload.length < 128 * 1024);
  assert.ok(new TextEncoder().encode(readingsPayload).byteLength > 128 * 1024);

  const readingsRes = await handleReadings(
    makeChunkedRequest(`${BASE_ORIGIN}/api/readings`, {
      headers: { 'content-type': 'application/json' },
      text: readingsPayload
    }),
    env,
    AUTH_SESSION,
    null
  );
  assert.equal(readingsRes.status, 413);
  assert.equal((await readingsRes.json()).error, 'request_too_large');

  // Content-Length pre-check rejects without reading body stream.
  const preCheck = await readUtf8BodyCapped(
    new Request(`${BASE_ORIGIN}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': '999999' },
      body: '{}'
    }),
    64 * 1024
  );
  assert.equal(preCheck.tooLarge, true);
});

test('Static /assets/* _headers file defines required security and immutable cache headers', () => {
  const headersPath = resolve(process.cwd(), 'app/public/_headers');
  const content = readFileSync(headersPath, 'utf8');
  assert.match(content, /^\/assets\/\*/m);
  assert.match(content, /X-Content-Type-Options:\s*nosniff/);
  assert.match(content, /Referrer-Policy:\s*strict-origin-when-cross-origin/);
  assert.match(content, /Cache-Control:\s*public, max-age=31536000, immutable/);
});
