/**
 * Private, revocable calendar addresses (`/api/v1/calendar-token`, `/api/timing.ics?token=`),
 * driven through the whole Worker with real signed-in sessions on an in-memory D1.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { registerHooks } from 'node:module';
import { makeD1, seedPerson } from './helpers/d1.js';
import { assertNeutralText } from '@natal/contract';
import { unfoldIcs } from '../worker/ics.js';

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
const API = '/api/v1/calendar-token';
const SECRET = randomBytes(32).toString('hex');
const STATELESS = '/api/timing.ics?d=1990-06-15&t=14:30&tz=-6&place=Boulder,+Colorado';
const down = { prepare() { throw new Error('D1_ERROR: gone for Ada 1991-05-18'); }, batch() { throw new Error('D1_ERROR'); } };

/** A session row plus the cookie better-auth would have set for it. */
async function signIn(db, userId) {
  const token = `sess-${userId}`;
  db.raw.prepare('INSERT INTO session (id, token, userId, expiresAt, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)')
    .run(token, token, userId, '2099-01-01T00:00:00.000Z', new Date().toISOString(), new Date().toISOString());
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(token))).toString('base64');
  return `__Secure-better-auth.session_token=${encodeURIComponent(`${token}.${sig}`)}`;
}

async function setup() {
  const db = makeD1({ users: ['u-1', 'u-2'] });
  seedPerson(db, { id: 'ada', name: 'Ada Lindqvist', isSelf: 1 });
  seedPerson(db, { id: 'bo', name: 'Bo Reyes', date: '1979-11-02', time: '21:40' });
  seedPerson(db, { userId: 'u-2', id: 'cy', name: 'Cy Other', isSelf: 1 });
  db.raw.prepare(`INSERT INTO obc_notes (user_id, id, person_id, body, author, created_at, updated_at)
    VALUES ('u-1', 'n1', 'ada', 'CANARY private journal', 'person', '2026-01-01', '2026-01-01')`).run();
  const env = { STAGING: 'true', BETTER_AUTH_SECRET: SECRET, DB: db };
  const cookies = { 'u-1': await signIn(db, 'u-1'), 'u-2': await signIn(db, 'u-2') };
  const send = (method, path, { as = null, body, headers = {}, DB = db } = {}) => worker.fetch(new Request(`${ORIGIN}${path}`, {
    method,
    headers: { ...(as ? { cookie: cookies[as] } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  }), { ...env, DB }, {});
  const create = async (as, body = {}) => {
    const res = await send('POST', API, { as, body });
    assert.equal(res.status, 201);
    return res.json();
  };
  const feed = (token, opts) => send('GET', `/api/timing.ics?token=${token}`, opts);
  return { db, send, create, feed };
}

const isPrivate = (res, label) => assert.equal(res.headers.get('cache-control'), 'private, no-store', label);

/** Everything the Worker writes to the console while `fn` runs. */
async function captureLogs(t, fn) {
  const lines = [];
  for (const level of ['log', 'warn', 'error', 'info', 'debug']) t.mock.method(console, level, (...a) => { lines.push(a.map(String).join(' ')); });
  try { return { out: await fn(), log: lines.join('\n') }; } finally { t.mock.restoreAll(); }
}

test('a new address is shown once, D1 keeps only its SHA-256, and it opens the saved person’s calendar', async () => {
  const { db, send, create, feed } = await setup();
  const made = await create('u-1');
  assert.match(made.token, /^[0-9a-f]{64}$/);
  assert.equal(made.feedUrl, `${ORIGIN}/api/timing.ics?token=${made.token}`);
  assert.equal(made.webcalUrl, made.feedUrl.replace('https:', 'webcal:'));
  assert.equal(made.personId, 'ada', 'no personId means Me');
  assert.notEqual((await create('u-1', { personId: 'bo' })).token, made.token);

  const rows = db.raw.prepare('SELECT * FROM obc_calendar_tokens').all();
  assert.ok(!JSON.stringify(rows).includes(made.token), 'the token itself is nowhere in D1');
  assert.equal(rows.find((r) => r.person_id === 'ada').token_hash, createHash('sha256').update(made.token).digest('hex'));

  const list = await send('GET', API, { as: 'u-1' });
  isPrivate(list, 'list');
  const listText = await list.text();
  assert.ok(!listText.includes(made.token) && !listText.includes(rows[0].token_hash), 'neither token nor hash comes back');
  assert.deepEqual(JSON.parse(listText).feeds.map((f) => [f.personId, f.personName, f.isSelf]), [['ada', 'Ada Lindqvist', true], ['bo', 'Bo Reyes', false]]);

  // No cookie: the address is the key. Same calendar as the signed-in link for that person.
  for (const path of ['/api/timing.ics', '/api/v1/timing.ics']) {
    const res = await send('GET', `${path}?token=${made.token}&asOf=2026-12-16`);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('content-type'), 'text/calendar; charset=utf-8');
    isPrivate(res, path);
    const ics = await res.text();
    const signedIn = await (await send('GET', `${path}?personId=ada&asOf=2026-12-16`, { as: 'u-1' })).text();
    const unstamped = (s) => s.replace(/DTSTAMP:\w+/g, '');
    assert.equal(unstamped(ics), unstamped(signedIn));

    assert.match(ics, /^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\n/);
    assert.match(ics, /BEGIN:VEVENT/);
    assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
    assert.ok(!/(^|[^\r])\n/.test(ics), 'CRLF everywhere');
    assert.ok(ics.split('\r\n').every((l) => Buffer.byteLength(l) <= 75), '75-octet lines');
    const text = unfoldIcs(ics);
    assert.match(text, /X-WR-CALNAME:Open Birth Chart: Ada Lindqvist/);
    assert.doesNotMatch(text, /CANARY|1991-05-18|19910518|04:20|Boulder/, 'no notes, birth date, time or place');
    assertNeutralText(text, { mask: ['Ada Lindqvist'] });
  }
  assert.equal((await send('HEAD', `/api/timing.ics?token=${made.token}`)).status, 200);
  for (const asOf of ['2000-01-01', '9999-99-99']) {
    const bad = await send('GET', `/api/timing.ics?token=${made.token}&asOf=${asOf}`);
    assert.equal(bad.status, 400, asOf);
    assert.doesNotMatch(await bad.text(), /Ada|1991|Boulder/);
  }
});

test('rotate and revoke stop the old address at once; every address that opens nothing answers the same', async () => {
  const { db, send, create, feed } = await setup();
  const first = await create('u-1');
  const bo = await create('u-1', { personId: 'bo' });
  const second = await create('u-1', { personId: 'ada' });
  assert.equal((await feed(first.token)).status, 404, 'rotated away');
  assert.equal((await feed(second.token)).status, 200);
  assert.equal((await feed(bo.token)).status, 200, 'another person’s address is untouched');

  const revoke = await send('DELETE', `${API}?personId=ada`, { as: 'u-1' });
  assert.deepEqual(await revoke.json(), { revoked: 1 });
  isPrivate(revoke, 'revoke');
  assert.equal((await feed(bo.token)).status, 200);

  // Revoked, never made, malformed, empty, and with other params that must not step in: one answer.
  const dead = [`token=${second.token}`, `token=${'0'.repeat(64)}`, 'token=nope', 'token=',
    `token=${second.token}&d=1990-06-15&t=14:30&tz=-6`, `token=${second.token}&personId=bo`];
  const bodies = new Set();
  for (const qs of dead) {
    const res = await send('GET', `/api/timing.ics?${qs}`, { as: 'u-1' });
    assert.equal(res.status, 404, qs);
    isPrivate(res, qs);
    bodies.add(await res.text());
  }
  assert.equal(bodies.size, 1, 'nothing says which it was');

  assert.deepEqual(await (await send('DELETE', API, { as: 'u-1' })).json(), { revoked: 1 }, 'no personId: all that is left');
  assert.equal((await feed(bo.token)).status, 404);
  assert.deepEqual(await (await send('GET', API, { as: 'u-1' })).json(), { active: false, feeds: [] });

  for (let i = 0; i < 5; i++) await create('u-1');
  const { n } = db.raw.prepare("SELECT COUNT(*) AS n FROM obc_calendar_tokens WHERE person_id = 'ada'").get();
  assert.equal(n, 2, 'rotating often keeps only the working address and the last revoked one');
});

test('two rotations at once leave one working address', async () => {
  const { create, feed, send } = await setup();
  const made = await Promise.all([create('u-1'), create('u-1'), create('u-1')]);
  const statuses = await Promise.all(made.map(async (m) => (await feed(m.token)).status));
  assert.deepEqual(statuses.sort(), [200, 404, 404]);
  assert.equal((await (await send('GET', API, { as: 'u-1' })).json()).feeds.length, 1);
});

test('one account can neither make, see nor revoke another’s address', async () => {
  const { send, create, feed } = await setup();
  const ada = await create('u-1');
  assert.equal((await send('POST', API, { as: 'u-2', body: { personId: 'ada' } })).status, 404);
  assert.deepEqual(await (await send('GET', API, { as: 'u-2' })).json(), { active: false, feeds: [] });
  assert.deepEqual(await (await send('DELETE', `${API}?personId=ada`, { as: 'u-2' })).json(), { revoked: 0 });
  assert.deepEqual(await (await send('DELETE', API, { as: 'u-2' })).json(), { revoked: 0 });
  assert.equal((await feed(ada.token)).status, 200);

  // Signed out, from another site, or malformed
  for (const method of ['GET', 'POST', 'DELETE']) {
    const res = await send(method, API, method === 'POST' ? { body: {} } : {});
    assert.equal(res.status, 401, method);
    isPrivate(res, method);
  }
  for (const method of ['POST', 'DELETE']) {
    const res = await send(method, API, { as: 'u-1', headers: { origin: 'https://evil.example' }, ...(method === 'POST' ? { body: {} } : {}) });
    assert.equal(res.status, 403, method);
    isPrivate(res, method);
  }
  assert.equal((await send('POST', API, { as: 'u-1', body: {}, headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await send('POST', API, { as: 'u-1', body: { personId: 7 } })).status, 400);
  assert.equal((await send('DELETE', `${API}?personId=`, { as: 'u-1' })).status, 400, 'an empty id is not "all"');
  assert.equal((await send('PUT', API, { as: 'u-1', body: {} })).status, 405);
  assert.equal((await feed(ada.token)).status, 200, 'none of that touched it');
});

test('deleting the person or the account ends the feed, and it never moves to someone else', async () => {
  const { db, send, create, feed } = await setup();
  const ada = await create('u-1');
  // Delete Ada through the real sync route, then make Bo "me".
  const later = new Date(Date.now() + 1000).toISOString();
  const sync = await send('POST', '/api/sync', { as: 'u-1', body: { since: null, changes: [{ id: 'ada', updatedAt: later, deletedAt: later }] } });
  assert.equal(sync.status, 200);
  assert.equal((await feed(ada.token)).status, 404);
  db.raw.prepare("UPDATE obc_person_meta SET is_self = 1 WHERE person_id = 'bo'").run();
  assert.equal((await feed(ada.token)).status, 404, 'Bo’s calendar is not served in Ada’s place');
  assert.equal((await (await send('GET', API, { as: 'u-1' })).json()).active, false);

  const cy = await create('u-2');
  assert.equal((await feed(cy.token)).status, 200);
  db.raw.prepare("DELETE FROM user WHERE id = 'u-2'").run();
  assert.equal((await feed(cy.token)).status, 404);
});

test('an outage is a 503 for an address and for its settings, while a link with its own birth data still works', async (t) => {
  const { send, create, feed } = await setup();
  const { token } = await create('u-1');
  const { out, log } = await captureLogs(t, async () => ({
    feed: await feed(token, { DB: down }),
    unbound: await feed(token, { DB: null }),
    settings: await send('GET', API, { as: 'u-1', DB: down }),
    stateless: await send('GET', STATELESS, { as: 'u-1', DB: down }),
    statelessV1: await send('GET', STATELESS.replace('/api/', '/api/v1/'), { as: 'u-1', DB: down })
  }));
  for (const name of ['feed', 'unbound', 'settings']) {
    assert.equal(out[name].status, 503, name);
    assert.equal(out[name].headers.get('retry-after'), '30', name);
    isPrivate(out[name], name);
    assert.doesNotMatch(await out[name].text(), /D1_ERROR|Ada|1988/, name);
  }
  assert.equal(out.stateless.status, 200);
  assert.equal(out.statelessV1.status, 200);
  assert.match(await out.stateless.text(), /BEGIN:VEVENT/);
  assert.match(log, /calendar_lookup_failed/);
  assert.ok(!log.includes(token) && !/Ada|1988/.test(log), 'the log names neither the token nor the person');
});

test('a database that fails after the session was read: signed-in link and token settings are a 503, not "invalid"', async (t) => {
  const { db, send } = await setup();
  await captureLogs(t, async () => {
    db.failWhen((sql) => /FROM people/.test(sql));
    const link = await send('GET', '/api/timing.ics?personId=ada', { as: 'u-1' });
    assert.equal(link.status, 503);
    assert.doesNotMatch(await link.text(), /D1_ERROR/);

    db.failWhen((sql) => /INSERT INTO obc_calendar_tokens/.test(sql));
    const make = await send('POST', API, { as: 'u-1', body: {} });
    assert.equal(make.status, 503);
    isPrivate(make, 'failed create');
  });
});

test('a rotation that fails half way keeps the old address working', async (t) => {
  const { db, send, create, feed } = await setup();
  const { token } = await create('u-1');
  await captureLogs(t, async () => {
    db.failWhen((sql) => /INSERT INTO obc_calendar_tokens/.test(sql));
    assert.equal((await send('POST', API, { as: 'u-1', body: {} })).status, 503);
  });
  assert.equal((await feed(token)).status, 200);
});
