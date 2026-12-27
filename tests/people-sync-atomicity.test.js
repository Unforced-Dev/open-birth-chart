/**
 * Saving people is all or nothing, stays inside D1's query limit, and a pull that overlaps a push
 * loses nothing.
 * The bug this guards: a push that stored the person but failed on the certainty row, then a retry
 * skipped as "not newer", turned "between 10 and 2" into an exact 12:00 for good.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleSync } from '../worker/sync.js';
import { executeTool } from '../worker/mcp.js';
import { makeD1, seedPerson } from './helpers/d1.js';

const session = { user: { id: 'u-1' } };
const sync = async (db, body) => {
  const res = await handleSync({ DB: db }, session, new Request('https://natal.unforced.dev/api/sync', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
  }));
  assert.equal(res.status, 200);
  return res.json();
};
const person = (id, extra = {}) => ({
  id, name: `Person ${id}`, birthDate: '1990-01-01', birthTime: '12:00', timeUnknown: false,
  time: { certainty: 'approximate', windowStart: '10:00', windowEnd: '14:00' },
  relationship: 'friend', isSelf: false, aiAccess: true, updatedAt: '2026-12-01T00:00:00.000Z', ...extra
});
const dump = (db) => JSON.stringify([
  db.raw.prepare('SELECT * FROM people ORDER BY id').all(),
  db.raw.prepare('SELECT * FROM obc_person_meta ORDER BY person_id').all()
]);
const future = (min) => new Date(Date.now() + min * 60_000).toISOString();

test('a push that fails halfway leaves nothing behind, and the retry keeps the approximate time', async () => {
  const db = makeD1();
  db.failWhen((sql) => /INSERT INTO obc_person_meta/.test(sql));
  await assert.rejects(sync(db, { changes: [person('p1')] }), /transient/);
  assert.equal(dump(db), '[[],[]]');

  const { changes } = await sync(db, { changes: [person('p1')] });
  assert.deepEqual(changes[0].time, { certainty: 'approximate', windowStart: '10:00', windowEnd: '14:00' });
  assert.equal(changes[0].relationship, 'friend');
});

test('a failed edit, delete or change of Me rolls back whole', async () => {
  const db = makeD1();
  await sync(db, { changes: [person('me', { isSelf: true }), person('p2')] });
  const before = dump(db);
  for (const [name, change, failing] of [
    ['edit', person('p2', { time: { certainty: 'unknown' }, updatedAt: future(1) }), /INSERT INTO obc_person_meta/],
    ['delete', { id: 'p2', deletedAt: future(1), updatedAt: future(1) }, /UPDATE obc_person_meta/],
    ['new Me', person('p2', { isSelf: true, updatedAt: future(1) }), /INSERT INTO obc_person_meta/]
  ]) {
    db.failWhen((sql) => failing.test(sql));
    await assert.rejects(sync(db, { changes: [change] }), /transient/, name);
    assert.equal(dump(db), before, name);
  }
});

test('save_person over MCP is all or nothing, Me included', async () => {
  const db = makeD1();
  seedPerson(db, { id: 'other', name: 'Mo' });
  const before = dump(db);
  const ctx = { env: { DB: db, STAGING: 'true' }, userId: 'u-1', scopes: ['charts:read', 'charts:write'], origin: 'https://natal.unforced.dev' };
  const args = {
    name: 'New', isSelf: true,
    birth: { birthDate: '1990-01-01', timeWindow: { start: '10:00', end: '14:00' }, utcOffset: -6, lat: 40, lon: -105 }
  };
  for (const failing of [/INSERT INTO obc_person_meta/, /UPDATE obc_person_meta/, /UPDATE people/]) {
    db.failWhen((sql) => failing.test(sql));
    const r = await executeTool('save_person', args, ctx);
    assert.equal(r.isError, true, String(failing));
    assert.equal(dump(db), before, String(failing));
  }
  const ok = await executeTool('save_person', args, ctx);
  assert.ok(!ok.isError, ok.content[0].text);
  const rows = db.raw.prepare('SELECT m.time_certainty AS c, m.is_self AS s, p.name FROM people p JOIN obc_person_meta m ON m.person_id = p.id ORDER BY p.name').all();
  assert.deepEqual(rows.map((r) => [r.name, r.c, r.s]), [['Mo', 'exact', 0], ['New', 'approximate', 1]]);
});

test('a 200-change push stays far below D1\'s 1,000 queries per request', async () => {
  const db = makeD1();
  for (let i = 0; i < 100; i++) seedPerson(db, { id: `old-${i}`, name: `Old ${i}` });
  db.resetStats();
  // The dearest push: 100 deletions, then 100 new people who each claim to be Me.
  const { changes } = await sync(db, { changes: [
    ...Array.from({ length: 100 }, (_, i) => ({ id: `old-${i}`, deletedAt: future(1), updatedAt: future(1) })),
    ...Array.from({ length: 100 }, (_, i) => person(`new-${i}`, { isSelf: true }))
  ] });
  assert.equal(changes.length, 200);
  assert.ok(db.stats.queries <= 10, `${db.stats.queries} queries`);
  // Even if every statement inside a batch counted on its own.
  assert.ok(db.stats.statements < 1000, `${db.stats.statements} statements`);
  const me = db.raw.prepare('SELECT person_id FROM obc_person_meta WHERE is_self = 1').all();
  assert.deepEqual(me.map((r) => r.person_id), ['new-99'], 'one Me, the last one sent');
});

test('in one push, a new Me is not undone by a later edit of the old one', async () => {
  const db = makeD1();
  await sync(db, { changes: [person('a', { isSelf: true }), person('b')] });
  const { isSelf, ...editOfA } = person('a', { name: 'A2', updatedAt: future(1) });
  await sync(db, { changes: [person('b', { isSelf: true, updatedAt: future(1) }), editOfA] });
  const rows = db.raw.prepare('SELECT person_id, is_self FROM obc_person_meta ORDER BY person_id').all();
  assert.deepEqual(rows.map((r) => [r.person_id, r.is_self]), [['a', 0], ['b', 1]]);
});

test('a pull that overlaps another device\'s slow push still gets the change next time', async () => {
  const db = makeD1();
  let first;
  db.beforeNextWrite(async () => {
    await new Promise((r) => setTimeout(r, 5));
    first = await sync(db, { changes: [] });
    await new Promise((r) => setTimeout(r, 5));
  });
  await sync(db, { changes: [person('p1'), person('p2')] });
  assert.deepEqual(first.changes, [], 'the push had not landed yet');
  const next = await sync(db, { since: first.now, changes: [] });
  assert.deepEqual(next.changes.map((c) => c.id).sort(), ['p1', 'p2']);
});

test('an edit and a delete on a device whose clock is slow survive the next sync', async () => {
  const db = makeD1();
  const RealDate = globalThis.Date;
  const realFetch = globalThis.fetch;
  let skew = 0;
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + skew); }
    static now() { return RealDate.now() + skew; }
  };
  const SLOW = -30_000;
  globalThis.fetch = async (path, init = {}) => {
    if (path === '/api/me') return Response.json({ authenticated: true, user: { id: 'u-1' } });
    if (path !== '/api/sync') return new Response('{}', { status: 404 });
    skew = 0; // the server's own clock
    try {
      return await handleSync({ DB: db }, session, new Request('https://natal.unforced.dev/api/sync', { method: 'POST', body: init.body }));
    } finally {
      skew = SLOW;
    }
  };
  try {
    skew = SLOW;
    const store = await import('../app/src/lib/store.js');
    await store.hydrateAccount();
    const mia = (time) => ({ name: 'Mia', date: '1990-01-01', time: { certainty: 'exact', time }, utcOffset: 0 });
    const { id } = store.savePerson(mia('08:00'));
    await store.syncPeopleWithServer();
    store.savePerson({ ...mia('09:30'), id });
    await store.syncPeopleWithServer();
    assert.equal(store.getLivePeople()[0].time.time, '09:30');
    assert.equal(db.raw.prepare('SELECT birth_time AS t FROM people').get().t, '09:30');
    store.deletePerson(id);
    await store.syncPeopleWithServer();
    assert.deepEqual(store.getLivePeople(), []);
    assert.ok(db.raw.prepare('SELECT deleted_at AS d FROM people').get().d);
  } finally {
    globalThis.Date = RealDate;
    globalThis.fetch = realFetch;
  }
});
