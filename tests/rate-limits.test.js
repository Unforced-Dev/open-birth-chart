/**
 * Limits that hold: one IPv6 home network is one client, OAuth registration and the free MCP tools
 * are capped, a slow Ask gateway is given up on, and the public corpus is checked once, not per GET.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { normalizeIP } from '@better-auth/core/utils/ip';
import { makeD1 } from './helpers/d1.js';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') {
      return { shortCircuit: true, url: 'data:text/javascript,export class WorkerEntrypoint {}' };
    }
    return nextResolve(specifier, context);
  }
});

const { default: worker } = await import('../worker/index.js');
const { executeTool, handleMcpRequest } = await import('../worker/mcp.js');
const { clientIp, overRateLimit } = await import('../worker/rate-limit.js');

const ORIGIN = 'https://natal.unforced.dev';
const QS = 'd=1990-06-15&t=14:30&tz=-6&lat=40.015&lon=-105.2705';
const from = (ip, url, init = {}) => new Request(url, { ...init, headers: { ...init.headers, 'cf-connecting-ip': ip } });
const keys = (db) => db.raw.prepare('SELECT "key", "count" FROM "rateLimit" ORDER BY "key"').all().map((r) => [r.key, r.count]);

test('client addresses are keyed as better-auth keys them: IPv6 by /64, mapped IPv4 as IPv4', () => {
  for (const ip of [
    '203.0.113.9', '2001:db8::1', '2001:DB8:0:0:ffff:1:2:3', '2001:db8:1:2:3:4:5:6', '::1', 'fe80::1',
    '::ffff:192.0.2.1', '::ffff:c000:201', '2001:db8:aa:bb::192.0.2.1'
  ]) {
    assert.equal(clientIp(from(ip, ORIGIN)), normalizeIP(ip, { ipv6Subnet: 64 }), ip);
  }
  assert.equal(clientIp(new Request(ORIGIN)), null);
  assert.equal(clientIp(from('not:an:ip', ORIGIN)), 'not:an:ip');
});

test('changing address inside one /64 does not buy more charts or more questions', async () => {
  const db = makeD1();
  const seen = [];
  const env = {
    DB: db, STAGING: 'true', AI_GATEWAY_URL: 'https://gw.test', AI_GATEWAY_KEY_ANON: 'k',
    AI_GATEWAY_FETCH: async (_url, init) => { seen.push(JSON.parse(init.body).client); return Response.json({ answer: 'Your Sun is in Gemini.' }); }
  };
  await worker.fetch(from('2001:db8:1:2::1', `${ORIGIN}/chart.json?${QS}`), env, {});
  await worker.fetch(from('2001:db8:1:2:abcd::9', `${ORIGIN}/chart.json?${QS}`), env, {});
  await worker.fetch(from('2001:db8:1:3::1', `${ORIGIN}/chart.json?${QS}`), env, {});
  for (const ip of ['2001:db8:1:2::1', '2001:db8:1:2::2']) {
    await worker.fetch(from(ip, `${ORIGIN}/api/ask`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'What stands out?', person: { date: '1990-06-15', time: { certainty: 'unknown' } } })
    }), env, {});
  }
  const net = '2001:0db8:0001:0002:0000:0000:0000:0000';
  assert.deepEqual(keys(db), [
    [`ask:ip:${net}`, 2], [`calc:${net}`, 2], ['calc:2001:0db8:0001:0003:0000:0000:0000:0000', 1]
  ]);
  assert.deepEqual(seen, [`ip:${net}`, `ip:${net}`], 'the gateway counts the daily allowance by the same key');
});

test('OAuth client registration is capped per address', async () => {
  const stored = new Map();
  const env = {
    DB: makeD1(), STAGING: 'true',
    OAUTH_KV: { async get(k) { return stored.get(k) ?? null; }, async put(k, v) { stored.set(k, v); }, async delete(k) { stored.delete(k); }, async list() { return { keys: [], list_complete: true }; } }
  };
  const register = (ip) => worker.fetch(from(ip, `${ORIGIN}/oauth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://claude.ai' },
    body: JSON.stringify({ client_name: 'Test', redirect_uris: ['https://claude.ai/cb'], token_endpoint_auth_method: 'none' })
  }), env, {});
  for (let i = 0; i < 20; i++) assert.equal((await register('203.0.113.5')).status, 201);
  const blocked = await register('203.0.113.5');
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
  assert.equal(blocked.headers.get('access-control-allow-origin'), 'https://claude.ai', 'a browser client can read why');
  assert.equal(stored.size, 20, 'nothing is stored for a blocked call');
  assert.equal((await register('203.0.113.6')).status, 201);
});

test('apps hosted on Cloudflare Workers share one address, so each Worker zone gets a cap of its own', async () => {
  const stored = new Map();
  const env = { DB: makeD1(), STAGING: 'true', OAUTH_KV: { async get(k) { return stored.get(k) ?? null; }, async put(k, v) { stored.set(k, v); }, async delete() {}, async list() { return { keys: [], list_complete: true }; } } };
  const register = async (ip, zone = null) => (await worker.fetch(from(ip, `${ORIGIN}/oauth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(zone ? { 'cf-worker': zone } : {}) },
    body: JSON.stringify({ client_name: 'Test', redirect_uris: ['https://app.example/cb'], token_endpoint_auth_method: 'none' })
  }), env, {})).status;
  const statuses = [];
  for (let i = 0; i < 201; i++) {
    statuses.push(await register(i % 2 ? '2a06:98c0:3600::103' : '2A06:98C0:3600:0::103', i % 2 ? 'busy.example' : 'Busy.example'));
  }
  assert.deepEqual([statuses.indexOf(429), statuses.at(-1)], [200, 429], 'ten times the usual cap, and still a cap');
  assert.equal(await register('2a06:98c0:3600::103', 'other.example'), 201, 'one Worker using up its cap leaves the others theirs');
  assert.equal(await register('2a06:98c0:3600::103'), 201, 'requests without the header share a cap of their own');
  assert.equal(await register('2a06:98c0:3601::103'), 201);
});

test('the daily job forgets visitors\' addresses once their minute is over, even if the digest fails', async () => {
  const db = makeD1();
  const env = { DB: db, STAGING: 'true' };
  await overRateLimit(env, 'calc:203.0.113.9', 60, Date.now() - 61_000);
  await overRateLimit(env, 'calc:203.0.113.10', 60);
  const today = new Date().toISOString().slice(0, 10);
  // Ask's mock-mode day counts are stamped with the end of their day.
  const askDay = (key, day) => db.raw.prepare('INSERT INTO "rateLimit" ("id", "key", "count", "lastRequest") VALUES (?, ?, 1, ?)')
    .run(key, key, Date.parse(`${day}T00:00:00Z`) + 86_400_000);
  askDay(`askday:anon:203.0.113.12:${today}`, today);
  askDay('askday:anon:203.0.113.13:2026-01-01', '2026-01-01');
  await worker.scheduled({}, env, {});
  assert.deepEqual(keys(db), [[`askday:anon:203.0.113.12:${today}`, 1], ['calc:203.0.113.10', 1]], 'a minute, or a day, still running keeps its count');
  db.raw.exec(`DELETE FROM "rateLimit" WHERE "key" LIKE 'askday:%'`);

  await overRateLimit(env, 'register:203.0.113.11', 20, Date.now() - 61_000);
  db.failWhen((sql) => /obc_digest/.test(sql));
  await assert.rejects(worker.scheduled({}, env, {}), /D1_ERROR/);
  assert.deepEqual(keys(db), [['calc:203.0.113.10', 1]]);
});

test('free MCP calls share one per-user cap; paid-for chart tools are not touched by it', async () => {
  const db = makeD1({ users: ['u-1', 'u-2'] });
  const env = { DB: db, STAGING: 'true' };
  const ctx = (userId) => ({ env, userId, scopes: ['charts:read'], origin: ORIGIN });
  const list = (userId) => executeTool('list_saved_people', {}, ctx(userId));
  for (let i = 0; i < 60; i++) assert.ok(!(await list('u-1')).isError, `call ${i + 1}`);
  const blocked = await list('u-1');
  assert.equal(blocked.isError, true);
  assert.match(blocked.content[0].text, /Too many requests.*\d+ s/);
  assert.equal((await executeTool('resolve_place', { query: 'Boulder' }, ctx('u-1'))).isError, true);

  // Reading a resource is the same free door.
  const read = await handleMcpRequest(new Request(`${ORIGIN}/mcp`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 'natal://people' } })
  }), env, { props: { userId: 'u-1', scope: ['charts:read'], audience: `${ORIGIN}/mcp` } });
  assert.match((await read.json()).error.message, /Too many requests/);

  assert.ok(!(await list('u-2')).isError, 'another user is unaffected');
  const chart = await executeTool('get_chart', { person: { birthDate: '1990-06-15' }, system: 'hd' }, ctx('u-1'));
  assert.ok(!chart.isError, chart.content[0].text);
});

test('Ask gives up on a gateway that never answers, and says to try again', async (t) => {
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    assert.ok(ms > 0 && ms <= 120_000);
    return AbortSignal.abort(new DOMException('timed out', 'TimeoutError'));
  });
  const env = {
    STAGING: 'true', AI_GATEWAY_URL: 'https://gw.test', AI_GATEWAY_KEY_ANON: 'k',
    AI_GATEWAY_FETCH: (_url, init) => new Promise((_, reject) => {
      if (init.signal?.aborted) reject(init.signal.reason);
      else setTimeout(() => reject(new Error('no signal was passed')), 50);
    })
  };
  const res = await worker.fetch(new Request(`${ORIGIN}/api/ask`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question: 'What stands out?', person: { date: '1990-06-15', time: { certainty: 'unknown' } } })
  }), env, {});
  assert.equal(res.status, 504, 'not 503, which the app shows as resting until midnight');
  assert.equal(res.headers.get('retry-after'), '60');
  const body = await res.json();
  assert.equal(body.error, 'gateway_timeout');
  assert.match(body.message, /took too long/);
  assert.deepEqual([body.remaining, body.resetAt], [undefined, undefined], 'nothing was used up');
});

test('the public corpus is checked and serialized once per corpus, and a new corpus is checked again', async () => {
  let reads = 0;
  const corpus = (headline) => ({
    version: `v-${headline}`, license: 'CC-BY-4.0', counts: {},
    entries: { 'a.b': { id: 'a.b', kind: 'x', tradition: 'hd', status: 'approved', get headline() { reads++; return headline; }, tension: 't', question: null } }
  });
  const get = (env, method = 'GET') => worker.fetch(new Request(`${ORIGIN}/editorial/corpus.json`, { method }), env, {});
  const env = { EDITORIAL_CORPUS: corpus('Plain words') };
  const first = await (await get(env)).text();
  assert.ok(reads > 0);
  reads = 0;
  assert.equal(await (await get(env)).text(), first);
  assert.equal(await (await get(env, 'HEAD')).text(), '');
  assert.equal(reads, 0, 'the second GET does no work on the entries');
  assert.match(await (await get({ EDITORIAL_CORPUS: corpus('Other words') })).text(), /Other words/);
  // The same corpus under staging rules is a different answer.
  assert.equal(JSON.parse(await (await get({ ...env, STAGING: 'true' })).text()).stagingPreview, true);
});
