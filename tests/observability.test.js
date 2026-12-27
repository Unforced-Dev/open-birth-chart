/**
 * Failures are visible and safe: an outage is a 503, never "signed out"; an unexpected throw is a
 * plain 500 with the security headers; and no log line carries birth data, ids, emails or tokens.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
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

const ORIGIN = 'https://natal.unforced.dev';
const SECRETS = /Ada|1990|Boulder|ada@example|sess-secret|note-77|\bat .*\.js/;

/** Run `fn` and return the JSON log lines (and everything else) it wrote to the console. */
async function captureLogs(t, fn) {
  const lines = [];
  for (const level of ['log', 'warn', 'error']) t.mock.method(console, level, (...a) => { lines.push(a.map(String).join(' ')); });
  try {
    return { out: await fn(), lines };
  } finally {
    t.mock.restoreAll();
  }
}
const events = (lines) => lines.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));

const env = (extra = {}) => ({ STAGING: 'true', BETTER_AUTH_SECRET: 'x'.repeat(40), DB: makeD1(), ...extra });

/** A cookie better-auth accepts as well signed, so the lookup really reaches the database. */
async function signedCookie(secret, token = 'sess-secret') {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(token))).toString('base64');
  return `__Secure-better-auth.session_token=${encodeURIComponent(`${token}.${sig}`)}`;
}

test('a database outage answers 503 on every signed-in route, while no session is still 401', async (t) => {
  const e = env();
  const cookie = await signedCookie(e.BETTER_AUTH_SECRET);
  const calls = [
    ['GET', '/api/me'], ['GET', '/api/notes/note-77'], ['GET', '/api/preferences'], ['GET', '/api/readings'],
    ['GET', '/api/digest'], ['GET', '/api/oauth/grants'], ['POST', '/api/sync'], ['POST', '/api/ask']
  ];
  const send = (method, path, environment) => worker.fetch(new Request(`${ORIGIN}${path}`, {
    method, headers: { cookie, 'content-type': 'application/json' }, ...(method === 'POST' ? { body: '{}' } : {})
  }), environment, {});

  const { lines } = await captureLogs(t, async () => {
    for (const [method, path] of calls) {
      const down = { ...e, DB: { prepare() { throw new Error('D1_ERROR: no such luck for ada@example.test'); } } };
      const res = await send(method, path, down);
      assert.equal(res.status, 503, path);
      assert.equal(res.headers.get('retry-after'), '30', path);
      assert.equal(res.headers.get('cache-control'), 'no-store', path);
      assert.equal(res.headers.get('x-frame-options'), 'DENY', path);
      assert.equal((await res.json()).error, 'temporarily_unavailable', path);
    }
  });
  const logged = events(lines).filter((l) => l.event === 'session_lookup_failed');
  assert.equal(logged.length, calls.length);
  assert.ok(logged.every((l) => !SECRETS.test(JSON.stringify(l))));

  // Signed-out visitors need no database: calendars and /api/me keep working through the outage.
  const down = { ...e, DB: { prepare() { throw new Error('D1_ERROR: down'); } } };
  for (const path of ['/api/me', '/api/timing.ics?d=1990-06-15&t=14:30&tz=-6']) {
    assert.equal((await worker.fetch(new Request(`${ORIGIN}${path}`), down, {})).status, 200, path);
  }

  // Signed in or not, a request that carries its own births needs no account. A saved person does.
  const { out: signedIn } = await captureLogs(t, () => Promise.all([
    '/api/timing.ics?d=1990-06-15&t=14:30&tz=-6',
    '/api/v1/bond?a.d=1990-06-15&a.t=14:30&a.tz=-6&b.d=1992-03-22&b.t=09:15&b.tz=0',
    '/api/timing.ics?personId=p1',
    '/api/timing.ics'
  ].map(async (path) => (await send('GET', path, down)).status)));
  assert.deepEqual(signedIn, [200, 200, 503, 503]);

  // The same cookie against a healthy database: unknown session, so 401 (and signed out on /api/me).
  assert.equal((await send('GET', '/api/notes', e)).status, 401);
  const me = await send('GET', '/api/me', e);
  assert.equal(me.status, 200);
  assert.equal((await me.json()).authenticated, false);
});

test('an unexpected throw is a plain 500 with our headers, and the log names the route, not the person', async (t) => {
  const boom = { async fetch() { throw new TypeError('bad thing for Ada at Boulder 1990-06-15'); } };
  const { out: res, lines } = await captureLogs(t, () =>
    worker.fetch(new Request(`${ORIGIN}/chart?d=1990-06-15&n=Ada&place=Boulder`), env({ ASSETS: boom }), {}));
  assert.equal(res.status, 500);
  const body = await res.text();
  assert.doesNotMatch(body, SECRETS);
  for (const h of ['content-security-policy', 'strict-transport-security', 'x-frame-options']) assert.ok(res.headers.get(h), h);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(events(lines), [{ event: 'request_failed', method: 'GET', route: '/chart', error: 'TypeError' }]);
  assert.ok(lines.every((l) => !SECRETS.test(l)));

  // A crash on the API can be read by the app's own dev origin, like every other answer.
  const { out: api } = await captureLogs(t, () => worker.fetch(new Request(`${ORIGIN}/api/v1/editorial?ids=a.b`, {
    headers: { origin: 'http://localhost:5174', 'cf-connecting-ip': '203.0.113.1' }
  }), env({ EDITORIAL_CORPUS: { get entries() { throw new Error('boom'); } } }), {}));
  assert.equal(api.status, 500);
  assert.equal(api.headers.get('access-control-allow-origin'), 'http://localhost:5174');
});

test('the digest job logs its counts, and says so when it dies', async (t) => {
  const { lines } = await captureLogs(t, () => worker.scheduled({}, env(), {}));
  assert.deepEqual(events(lines), [{
    event: 'digest_run', checkedUsers: 0, replanned: 0, sent: 0, skippedCap: 0, skippedLate: 0, skippedGone: 0, leftDue: 0, errors: 0
  }]);

  const dead = env({ DB: { prepare() { throw new Error('D1_ERROR: down'); } } });
  const { lines: after } = await captureLogs(t, () => assert.rejects(worker.scheduled({}, dead, {}), /D1_ERROR/));
  assert.deepEqual(events(after), [
    { event: 'rate_limit_prune_failed', error: 'Error', code: 'D1_ERROR' },
    { event: 'digest_failed', error: 'Error', code: 'D1_ERROR' }
  ]);
});
