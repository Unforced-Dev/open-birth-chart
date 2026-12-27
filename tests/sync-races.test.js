/**
 * Syncing while something else is happening: an edit made during a sync, a device whose clock runs
 * fast, and a push that reads, then writes after another device did.
 * The first one matters most: turning AI access on and straight off again used to leave it on.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { handleSync } from '../worker/sync.js';
import { executeTool } from '../worker/mcp.js';
import { makeD1, seedPerson } from './helpers/d1.js';

const session = { user: { id: 'u-1' } };
const realFetch = globalThis.fetch;
const RealDate = globalThis.Date;
after(() => { globalThis.fetch = realFetch; globalThis.Date = RealDate; });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const push = async (db, body) => (await handleSync({ DB: db }, session, new Request('https://natal.unforced.dev/api/sync', {
  method: 'POST', body: JSON.stringify(body)
}))).json();
const iso = (ms) => new Date(Date.now() + ms).toISOString();
const wire = (id, extra = {}) => ({
  id, name: id, birthDate: '1990-01-01', birthTime: '08:00', time: { certainty: 'exact' }, isSelf: false,
  updatedAt: iso(0), ...extra
});
const row = (db, id) => ({ ...db.raw.prepare(`
  SELECT p.name, p.ai_access, p.deleted_at, p.updated_at, m.time_certainty, m.is_self, m.deleted_at AS meta_deleted_at
  FROM people p LEFT JOIN obc_person_meta m ON m.person_id = p.id WHERE p.id = ?`).get(id) });

let devices = 0;
/** A signed-in browser with its own store, over the real sync handler, with a slow network or a wrong clock. */
async function device(db, net = {}) {
  const store = await import(`../app/src/lib/store.js?device=${++devices}`);
  const fetchHere = async (path, init = {}) => {
    if (path === '/api/me') return Response.json(net.signedOut ? { authenticated: false } : { authenticated: true, user: { id: 'u-1' } });
    if (path !== '/api/sync') return new Response('{}', { status: 404 });
    net.syncs = (net.syncs || 0) + 1;
    if (net.failOnce) {
      await wait(net.delay ?? 0);
      net.failOnce = false;
      throw new TypeError('network dropped');
    }
    await wait(net.delay ?? 0);
    const here = globalThis.Date;
    globalThis.Date = RealDate; // the server's own clock
    const res = await handleSync({ DB: db }, session, new Request('https://natal.unforced.dev/api/sync', { method: 'POST', body: init.body }))
      .finally(() => { globalThis.Date = here; });
    await net.beforeReply?.();
    await wait(net.delay ?? 0);
    return res;
  };
  const use = async (fn) => {
    globalThis.fetch = fetchHere;
    globalThis.Date = net.skew ? class extends RealDate {
      constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + net.skew); }
    } : RealDate;
    if (net.skew) globalThis.Date.now = () => RealDate.now() + net.skew;
    try { return await fn(store); } finally { globalThis.Date = RealDate; }
  };
  await use((s) => s.hydrateAccount());
  return { store, use };
}
const mia = { name: 'Mia', date: '1990-01-01', time: { certainty: 'exact', time: '08:00' }, utcOffset: 0 };

test('AI access turned on and straight off again stays off, on the device and the server', async () => {
  const db = makeD1();
  const a = await device(db, { delay: 20 });
  await a.use(async (store) => {
    const { id } = store.savePerson(mia);
    await store.syncPeopleWithServer();
    store.savePerson({ ...mia, id, aiAccess: true });
    await wait(10);
    store.savePerson({ ...mia, id, aiAccess: false });
    await store.syncPeopleWithServer();
    assert.equal(store.getLivePeople()[0].aiAccess, false);
    assert.equal(row(db, id).ai_access, 0);
  });
});

test('an edit that joined a sync which then failed is still sent', async () => {
  const db = makeD1();
  const net = { delay: 20 };
  const a = await device(db, net);
  await a.use(async (store) => {
    const { id } = store.savePerson({ ...mia, aiAccess: true });
    await store.syncPeopleWithServer();
    net.failOnce = true;
    store.savePerson({ ...mia, id, name: 'Mia B', aiAccess: true });
    await wait(5);
    store.savePerson({ ...mia, id, aiAccess: false });
    await wait(150);
    assert.equal(row(db, id).ai_access, 0);
  });
});

test('signing out during a sync that then fails sends nothing more', async () => {
  const net = { delay: 20 };
  const a = await device(makeD1(), net);
  await a.use(async (store) => {
    const { id } = store.savePerson(mia);
    await store.syncPeopleWithServer();
    net.syncs = 0;
    net.failOnce = true;
    store.savePerson({ ...mia, id, name: 'Mia B' });
    await wait(2);
    store.savePerson({ ...mia, id, name: 'Mia C' });
    net.signedOut = true;
    await store.hydrateAccount();
    await wait(100);
    assert.equal(net.syncs, 1);
  });
});

test('the newest edit wins when another device saved the same person during a slow reply', async () => {
  const db = makeD1();
  const net = {};
  const a = await device(db, net);
  await a.use(async (store) => {
    const { id } = store.savePerson(mia);
    await store.syncPeopleWithServer();
    net.beforeReply = async () => {
      net.beforeReply = null;
      await wait(5);
      await push(db, { changes: [wire(id, { name: 'from B', updatedAt: iso(0) })] });
      await wait(5);
      store.savePerson({ ...mia, id, name: 'newest' });
    };
    store.savePerson({ ...mia, id, name: 'first' });
    await store.syncPeopleWithServer();
    assert.equal(store.getLivePeople()[0].name, 'newest');
    assert.equal(row(db, id).name, 'newest');
  });
});

test('a person deleted while their edit is still syncing stays deleted', async () => {
  const db = makeD1();
  const a = await device(db, { delay: 20 });
  await a.use(async (store) => {
    const { id } = store.savePerson(mia);
    await wait(10);
    store.deletePerson(id);
    await store.syncPeopleWithServer();
    assert.deepEqual(store.getLivePeople(), []);
    assert.ok(row(db, id).deleted_at);
  });
});

test('a device with a fast clock takes the server\'s stamp and does not overwrite later edits', async () => {
  const db = makeD1();
  const fast = await device(db, { skew: 5 * 60_000 });
  await fast.use(async (store) => {
    const { id } = store.savePerson(mia);
    await store.syncPeopleWithServer();
    assert.ok(store.getLivePeople()[0].updatedAt < iso(-60_000), 'took the server\'s stamp');
    await wait(3);
    const at = new RealDate(RealDate.now()).toISOString();
    await wait(3);
    globalThis.Date = RealDate;
    await push(db, { changes: [wire(id, { name: 'Renamed elsewhere', updatedAt: at })] });
    await store.syncPeopleWithServer();
    assert.equal(row(db, id).name, 'Renamed elsewhere');
    assert.equal(store.getLivePeople()[0].name, 'Renamed elsewhere');
  });
});

test('an edit the server turned down is not replaced by the older row it sends back', async () => {
  const db = makeD1();
  const a = await device(db);
  await a.use(async (store) => {
    const { id } = store.savePerson(mia);
    await store.syncPeopleWithServer();
    const long = 'M'.repeat(201); // over the server's limit, so the push is ignored
    store.savePerson({ ...mia, id, name: long });
    await store.syncPeopleWithServer();
    assert.equal(store.getLivePeople()[0].name, long);
  });
});

test('a stale push cannot bring back a deleted person, or overwrite or delete a newer edit', async () => {
  for (const [name, stale, meanwhile, check] of [
    ['edit after a delete', (t) => wire('p', { name: 'stale', updatedAt: t }), (t) => ({ id: 'p', updatedAt: t, deletedAt: t }),
      (r) => { assert.ok(r.deleted_at); assert.ok(r.meta_deleted_at); }],
    ['edit after an edit', (t) => wire('p', { name: 'stale', time: { certainty: 'unknown' }, updatedAt: t }), (t) => wire('p', { name: 'newer', updatedAt: t }),
      (r) => { assert.equal(r.name, 'newer'); assert.equal(r.time_certainty, 'exact'); }],
    ['old-client edit after an edit', (t) => ({ ...wire('p', { name: 'stale', birthTime: '12:00', timeUnknown: true, updatedAt: t }), time: undefined, isSelf: undefined }),
      (t) => wire('p', { name: 'newer', updatedAt: t }), (r) => { assert.equal(r.name, 'newer'); assert.equal(r.time_certainty, 'exact'); }],
    ['delete after an edit', (t) => ({ id: 'p', updatedAt: t, deletedAt: t }), (t) => wire('p', { name: 'newer', updatedAt: t }),
      (r) => { assert.equal(r.name, 'newer'); assert.equal(r.deleted_at, null); assert.equal(r.meta_deleted_at, null); }]
  ]) {
    const db = makeD1();
    await push(db, { changes: [wire('p', { updatedAt: iso(-60_000) })] });
    await wait(3);
    const t = iso(0);
    await wait(3);
    db.beforeNextWrite(async () => { await wait(3); await push(db, { changes: [meanwhile(iso(0))] }); });
    await push(db, { changes: [stale(t)] });
    check(row(db, 'p'), name);
  }
});

test('a stale "this is me" does not take Me from anyone', async () => {
  const db = makeD1();
  await push(db, { changes: [wire('me', { isSelf: true, updatedAt: iso(-60_000) }), wire('p', { updatedAt: iso(-60_000) })] });
  await wait(3);
  const t = iso(0);
  db.beforeNextWrite(async () => { await wait(3); await push(db, { changes: [wire('p', { name: 'newer', updatedAt: iso(0) })] }); });
  await push(db, { changes: [wire('p', { isSelf: true, updatedAt: t })] });
  assert.equal(row(db, 'me').is_self, 1);
  assert.equal(row(db, 'p').is_self, 0);
});

test('save_person over MCP never moves Me: that is the person’s own choice', async () => {
  const db = makeD1();
  seedPerson(db, { id: 'me', name: 'Me', isSelf: 1 });
  const r = await executeTool('save_person', { name: 'New', isSelf: true, birth: { birthDate: '1990-01-01', birthTime: '08:00', utcOffset: 0, lat: 0, lon: 0 } },
    { env: { DB: db, STAGING: 'true' }, userId: 'u-1', scopes: ['charts:read', 'charts:write'], origin: 'https://natal.unforced.dev' });
  assert.equal(r.isError, true);
  assert.equal(row(db, 'me').is_self, 1);
});
