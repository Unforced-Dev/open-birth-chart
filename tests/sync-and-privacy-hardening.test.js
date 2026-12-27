/**
 * Sync race, privacy, and digest hardening proved through the real store, handlers and cron:
 * sync race where it was still open: notes, the "new notes" default, and people past the first 100.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { handleSync } from '../worker/sync.js';
import { handleNotes, handlePreferences } from '../worker/api.js';
import { CHART_WIDGET_PAYLOAD_KEY, CHART_WIDGET_URI, TOOL_DEFS, executeTool } from '../worker/mcp.js';
import { runDigestCron } from '../worker/digest.js';
import { makeD1, seedPerson } from './helpers/d1.js';

registerHooks({
  resolve(specifier, context, next) {
    return specifier === 'cloudflare:workers'
      ? { shortCircuit: true, url: 'data:text/javascript,export class WorkerEntrypoint {}' }
      : next(specifier, context);
  }
});

const SITE = 'https://natal.unforced.dev';
const session = { user: { id: 'u-1' } };
const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, what) {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await wait(5);
  }
  assert.fail(`never happened: ${what}`);
}

let devices = 0;
/**
 * A signed-in browser with its own store, over the real handlers. `net.hold(path, method)` parks the
 * next such request: before the server sees it, or (`{ reply: true }`) after it answered. With
 * `{ lost: true }` the answer never arrives, though the server did the work.
 */
async function device(db, { hydrate = true, before, userId = 'u-1' } = {}) {
  const session = { user: { id: userId } };
  const env = { DB: db, PERSONAL_OPEN_BETA: 'true' };
  const holds = [];
  const net = {
    open: 0,
    hold(path, method, { reply = false, lost = false } = {}) {
      const h = { path, method, reply, lost };
      h.arrived = new Promise((r) => { h.arrive = r; });
      h.gate = new Promise((r) => { h.release = r; });
      holds.push(h);
      return h;
    }
  };
  globalThis.fetch = async (path, init = {}) => {
    const method = init.method || 'GET';
    const i = holds.findIndex((h) => path.startsWith(h.path) && h.method === method);
    const h = i < 0 ? null : holds.splice(i, 1)[0];
    const req = new Request(SITE + path, { method, headers: init.headers, body: init.body });
    net.open++;
    try {
      if (h && !h.reply) { h.arrive(); await h.gate; }
      let res;
      if (path === '/api/me') res = Response.json({ authenticated: true, user: { id: userId }, entitlements: { notebookSync: true } });
      else if (path === '/api/sync') res = await handleSync(env, session, req);
      else if (path === '/api/preferences') res = await handlePreferences(env, session, req);
      else if (path.startsWith('/api/notes')) res = await handleNotes(env, session, req, path.startsWith('/api/notes/') ? path.slice(11) : null);
      else return new Response('{}', { status: 404 });
      if (h?.reply) { h.arrive(); await h.gate; }
      if (h?.lost) throw new TypeError('connection lost');
      return res;
    } finally {
      net.open--;
    }
  };
  const store = await import(`../app/src/lib/store.js?device=${++devices}`);
  before?.(store);
  if (hydrate) await store.hydrateAccount();
  /** Every request answered, and nothing new started. */
  const quiet = async () => {
    for (let calm = 0; calm < 4;) { await wait(5); calm = net.open ? 0 : calm + 1; }
  };
  await quiet();
  return { store, net, quiet };
}

const RealDate = globalThis.Date;
/** Run `fn` on a device whose clock is a minute slow. The server keeps the real time. */
function onSlowClock(fn) {
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(RealDate.now() - 60_000); }
    static now() { return RealDate.now() - 60_000; }
  };
  try { return fn(); } finally { globalThis.Date = RealDate; }
}

const mia = { name: 'Mia', date: '1990-01-01', time: { certainty: 'exact', time: '08:00' }, utcOffset: 0 };
const personRow = (db, id) => db.raw.prepare('SELECT * FROM people WHERE id = ?').get(id);
const noteRow = (db, id) => db.raw.prepare('SELECT * FROM obc_notes WHERE id = ?').get(id);

// ---------------------------------------------------------------------------
// AI access: the last edit wins, whatever is in flight
// ---------------------------------------------------------------------------

test('person: on, sync starts, off, both syncs complete: AI access is off here and on the server', async () => {
  for (const reply of [false, true]) {
    const db = makeD1();
    const { store, net, quiet } = await device(db);
    const { id } = store.savePerson(mia);
    await quiet();
    const first = net.hold('/api/sync', 'POST', { reply });
    store.savePerson({ ...mia, id, aiAccess: true });
    await first.arrived;
    await wait(3); // so the server's stamp is the later one
    store.savePerson({ ...mia, id, aiAccess: false });
    await wait(3);
    first.release();
    await quiet();
    assert.equal(personRow(db, id).ai_access, 0, 'server');
    assert.equal(store.getLivePeople()[0].aiAccess, false, 'device');
    await store.syncPeopleWithServer();
    assert.equal(store.getLivePeople()[0].aiAccess, false, 'after another sync');
  }
});

test('person: an edit past the first 100 rows reaches the server', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const { id } = store.savePerson({ ...mia, aiAccess: true });
  await quiet();
  // New people go to the front of the list, and deleted ones keep their row.
  for (let i = 0; i < 130; i++) {
    const p = store.savePerson({ name: `P${i}`, date: '1990-01-01' });
    if (i % 2) store.deletePerson(p.id);
  }
  await quiet();
  assert.equal(personRow(db, id).ai_access, 1);
  store.savePerson({ ...mia, id, aiAccess: false });
  await quiet();
  assert.equal(personRow(db, id).ai_access, 0);
});

test('note: on, send starts, off, both sends complete: AI access is off here and on the server', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const { id } = store.saveNote({ body: 'private', aiAccess: false });
  await quiet();
  // A slow network: both sends leave before either reaches the server, and they arrive in order.
  const [first, second] = [net.hold('/api/notes', 'POST'), net.hold('/api/notes', 'POST')];
  store.saveNote({ id, body: 'private', aiAccess: true });
  await first.arrived;
  store.saveNote({ id, body: 'private', aiAccess: false });
  await wait(5); // so the server's stamp for "on" is later than this device's for "off"
  first.release();
  await until(() => noteRow(db, id).ai_access === 1, 'the first send is saved');
  await store.pullNotesFromServer(); // a pull meanwhile must not bring "on" back
  assert.equal(store.getLiveNotes()[0].aiAccess, false, 'device, during');
  second.release();
  await quiet();
  assert.equal(noteRow(db, id).ai_access, 0, 'server');
  await store.pullNotesFromServer();
  assert.equal(store.getLiveNotes()[0].aiAccess, false, 'device');
});

test('note: a pull that reads "on" while the save\'s own answer is still out does not switch it back on', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const save = net.hold('/api/notes', 'POST', { reply: true });
  const { id } = onSlowClock(() => store.saveNote({ body: 'private', aiAccess: true }));
  await save.arrived; // saved, with a later stamp than this device's next edit
  onSlowClock(() => store.saveNote({ id, body: 'private', aiAccess: false }));
  await store.pullNotesFromServer();
  assert.equal(store.getLiveNotes()[0].aiAccess, false, 'device, during');
  save.release();
  await quiet();
  assert.equal(noteRow(db, id).ai_access, 0, 'server');
  assert.equal(store.getLiveNotes()[0].aiAccess, false, 'device');
});

test('an edit wins over an earlier save of the same thing whose answer was lost', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const note = store.saveNote({ body: 'private', aiAccess: false }).id;
  const person = store.savePerson(mia).id;
  await quiet();
  const saves = [net.hold('/api/notes', 'POST', { lost: true }), net.hold('/api/sync', 'POST', { lost: true })];
  store.saveNote({ id: note, body: 'private', aiAccess: true });
  store.savePerson({ ...mia, id: person, aiAccess: true });
  await Promise.all(saves.map((h) => h.arrived));
  store.saveNote({ id: note, body: 'private', aiAccess: false });
  store.savePerson({ ...mia, id: person, aiAccess: false });
  await wait(5); // the server's stamp for "on" is later than the ones for "off"
  for (const h of saves) h.release();
  await quiet();
  assert.deepEqual([noteRow(db, note).ai_access, personRow(db, person).ai_access], [0, 0], 'server');
  await Promise.all([store.pullNotesFromServer(), store.syncPeopleWithServer()]);
  assert.deepEqual([store.getLiveNotes()[0].aiAccess, store.getLivePeople()[0].aiAccess], [false, false], 'device');
});

test('a reload before the answer arrives does not lose the later edit', async (t) => {
  const kept = new Map();
  globalThis.localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) };
  t.after(() => { delete globalThis.localStorage; });
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const note = store.saveNote({ body: 'private', aiAccess: false }).id;
  const person = store.savePerson(mia).id;
  await quiet();
  const saves = [net.hold('/api/notes', 'POST', { reply: true }), net.hold('/api/sync', 'POST', { reply: true })];
  onSlowClock(() => {
    store.saveNote({ id: note, body: 'private', aiAccess: true });
    store.savePerson({ ...mia, id: person, aiAccess: true });
  });
  await Promise.all(saves.map((h) => h.arrived)); // saved, not answered
  onSlowClock(() => {
    store.saveNote({ id: note, body: 'private', aiAccess: false });
    store.savePerson({ ...mia, id: person, aiAccess: false });
  });
  const reloaded = await device(db); // the old tab's answers never come
  assert.deepEqual([reloaded.store.getLiveNotes()[0].aiAccess, reloaded.store.getLivePeople()[0].aiAccess], [false, false], 'device');
  assert.deepEqual([noteRow(db, note).ai_access, personRow(db, person).ai_access], [0, 0], 'server');
  // Nothing is left behind once answered: not for a save the server turned down either.
  reloaded.store.saveNote({ body: 'too long an anchor', anchorKind: 'chapter', anchorId: 'x'.repeat(2000) });
  await reloaded.quiet();
  assert.deepEqual(JSON.parse(kept.get('obc_unanswered_saves_v1')), { notes: [], people: [] });
});

test('person: AI access off for the old Me survives a lost save and a new Me', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const a = store.savePerson({ ...mia, isSelf: true }).id;
  await quiet();
  const save = net.hold('/api/sync', 'POST', { lost: true });
  store.savePerson({ ...mia, id: a, isSelf: true, aiAccess: true });
  await save.arrived;
  store.savePerson({ ...mia, id: a, isSelf: true, aiAccess: false });
  store.savePerson({ name: 'New Me', date: '1992-01-01', isSelf: true });
  await wait(5);
  save.release();
  await quiet();
  assert.equal(personRow(db, a).ai_access, 0, 'server');
  assert.equal(store.getLivePeople().find((p) => p.id === a).aiAccess, false, 'device');
});

test('AI access turned off later on another device stays off, whatever this one tried to send', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const note = store.saveNote({ body: 'private', aiAccess: true }).id;
  const person = store.savePerson({ ...mia, aiAccess: true }).id;
  await quiet();
  // Offline: off, then on again. Neither reaches the server, nor does its own retry.
  const online = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError('offline'); };
  for (const aiAccess of [false, true]) {
    store.saveNote({ id: note, body: 'private', aiAccess });
    store.savePerson({ ...mia, id: person, aiAccess });
    await wait(10);
  }
  globalThis.fetch = online;
  await wait(5);
  const elsewhere = (path, body) => new Request(SITE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const updatedAt = new Date().toISOString();
  await handleNotes({ DB: db, PERSONAL_OPEN_BETA: 'true' }, session, elsewhere('/api/notes', { ...store.getLiveNotes()[0], aiAccess: false, updatedAt }));
  await handleSync({ DB: db }, session, elsewhere('/api/sync', { changes: [{
    id: person, name: 'Mia', birthDate: '1990-01-01', birthTime: '08:00', time: { certainty: 'exact' }, isSelf: true, relationship: null, aiAccess: false, updatedAt
  }] }));
  await Promise.all([store.pullNotesFromServer(), store.syncPeopleWithServer()]);
  await quiet();
  assert.deepEqual([noteRow(db, note).ai_access, personRow(db, person).ai_access], [0, 0], 'server');
  assert.deepEqual([store.getLiveNotes()[0].aiAccess, store.getLivePeople()[0].aiAccess], [false, false], 'device');
});

test('AI access turned off elsewhere while a save is on its way stays off, also when the text is edited again here', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const note = store.saveNote({ body: 'one', aiAccess: true }).id;
  const person = store.savePerson({ ...mia, aiAccess: true }).id;
  await quiet();
  const saves = [net.hold('/api/notes', 'POST'), net.hold('/api/sync', 'POST')];
  store.saveNote({ id: note, body: 'two', aiAccess: true });
  store.savePerson({ ...mia, id: person, name: 'Mia B', aiAccess: true });
  await Promise.all(saves.map((h) => h.arrived));
  await wait(3);
  const elsewhere = (path, body) => new Request(SITE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const updatedAt = new Date().toISOString();
  await handleNotes({ DB: db, PERSONAL_OPEN_BETA: 'true' }, session, elsewhere('/api/notes', { ...store.getLiveNotes()[0], body: 'one', aiAccess: false, updatedAt }));
  await handleSync({ DB: db }, session, elsewhere('/api/sync', { changes: [{
    id: person, name: 'Mia', birthDate: '1990-01-01', birthTime: '08:00', time: { certainty: 'exact' }, isSelf: true, relationship: null, aiAccess: false, updatedAt
  }] }));
  store.saveNote({ id: note, body: 'three' });
  store.savePerson({ ...mia, id: person, name: 'Mia C' });
  for (const h of saves) h.release();
  await quiet();
  assert.deepEqual([noteRow(db, note).ai_access, personRow(db, person).ai_access], [0, 0], 'server');
  assert.deepEqual([noteRow(db, note).body, personRow(db, person).name], ['three', 'Mia C'], 'the newest words');
  assert.deepEqual([store.getLiveNotes()[0].aiAccess, store.getLivePeople()[0].aiAccess], [false, false], 'device');
});

test('person: a Me chosen later elsewhere stays Me after a lost save of the old one', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const a = store.savePerson({ ...mia, isSelf: true }).id;
  const b = store.savePerson({ name: 'Bo', date: '1992-01-01', isSelf: false }).id;
  await quiet();
  const [lost, late] = [net.hold('/api/sync', 'POST', { lost: true }), net.hold('/api/sync', 'POST')];
  store.savePerson({ ...mia, id: a, name: 'Mia B', isSelf: true });
  await lost.arrived;
  store.savePerson({ ...mia, id: a, name: 'Mia C', isSelf: true });
  lost.release();
  await late.arrived;
  await wait(3);
  await handleSync({ DB: db }, session, new Request(`${SITE}/api/sync`, { method: 'POST', body: JSON.stringify({ changes: [{
    id: b, name: 'Bo', birthDate: '1992-01-01', birthTime: '12:00', timeUnknown: true, time: { certainty: 'unknown' }, isSelf: true, relationship: null, aiAccess: false, updatedAt: new Date().toISOString()
  }] }) }));
  late.release();
  await quiet();
  assert.deepEqual(db.raw.prepare('SELECT person_id AS id FROM obc_person_meta WHERE is_self = 1').all().map((r) => r.id), [b], 'server');
  assert.deepEqual(store.getLivePeople().filter((p) => p.isSelf).map((p) => p.id), [b], 'device');
  assert.equal(personRow(db, a).name, 'Mia C');
});

/** Another device's write, straight to the handler. */
const elsewhere = async (db, path, method, body) => {
  await wait(3);
  const req = new Request(SITE + path, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const env = { DB: db, PERSONAL_OPEN_BETA: 'true' };
  const res = path === '/api/sync' ? await handleSync(env, session, req)
    : path === '/api/preferences' ? await handlePreferences(env, session, req)
      : await handleNotes(env, session, req, path.slice(11) || null);
  assert.ok(res.ok, `${path} ${res.status}`);
  await wait(3);
};
const bo = (id) => ({
  id, name: 'Bo', birthDate: '1992-01-01', birthTime: '12:00', timeUnknown: true, time: { certainty: 'unknown' }, isSelf: true, relationship: null,
  aiAccess: false, updatedAt: new Date().toISOString()
});
const meOn = (db) => db.raw.prepare('SELECT person_id AS id FROM obc_person_meta WHERE is_self = 1').all().map((r) => r.id);

test('person: a rename made while a save is out does not take Me back from someone chosen elsewhere', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const a = store.savePerson({ ...mia, isSelf: true }).id;
  const b = store.savePerson({ name: 'Bo', date: '1992-01-01', isSelf: false }).id;
  await quiet();
  const save = net.hold('/api/sync', 'POST');
  store.savePerson({ ...mia, id: a, name: 'Mia B' });
  await save.arrived;
  await wait(3);
  await elsewhere(db, '/api/sync', 'POST', { changes: [bo(b)] });
  store.savePerson({ ...mia, id: a, name: 'Mia C' });
  save.release();
  await quiet();
  assert.deepEqual([meOn(db), store.getLivePeople().filter((p) => p.isSelf).map((p) => p.id)], [[b], [b]]);
  assert.equal(personRow(db, a).name, 'Mia C');
});

test('person: a new Me survives two saves in a row without an answer', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  store.savePerson({ ...mia, isSelf: true });
  const b = store.savePerson({ name: 'Bo', date: '1992-01-01', isSelf: false }).id;
  await quiet();
  const [first, second] = [net.hold('/api/sync', 'POST', { lost: true }), net.hold('/api/sync', 'POST')];
  store.savePerson({ id: b, name: 'Bo B', date: '1992-01-01', isSelf: false });
  await first.arrived;
  store.savePerson({ id: b, name: 'Bo B', date: '1992-01-01', isSelf: true });
  await wait(5);
  first.release();
  await second.arrived;
  db.failWhen(() => true); // never reaches the database
  second.release();
  await quiet();
  await store.syncPeopleWithServer();
  await quiet();
  assert.deepEqual([meOn(db), store.getLivePeople().filter((p) => p.isSelf).map((p) => p.id)], [[b], [b]]);
});

test('person: choosing Me, then a rename while that save is out, after a lost answer', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  store.savePerson({ ...mia, isSelf: true });
  const b = store.savePerson({ name: 'Bo', date: '1992-01-01', isSelf: false }).id;
  await quiet();
  const [first, second] = [net.hold('/api/sync', 'POST', { lost: true }), net.hold('/api/sync', 'POST')];
  store.savePerson({ id: b, name: 'Bo B', date: '1992-01-01', isSelf: false });
  await first.arrived;
  store.savePerson({ id: b, name: 'Bo B', date: '1992-01-01', isSelf: true });
  await wait(5);
  first.release();
  await second.arrived;
  store.savePerson({ id: b, name: 'Bo C', date: '1992-01-01' });
  second.release();
  await quiet();
  assert.deepEqual([meOn(db), store.getLivePeople().filter((p) => p.isSelf).map((p) => p.name)], [[b], ['Bo C']]);
});

test('person: AI access turned on while an earlier push is out, for someone in a later one, stays on', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const { id } = store.savePerson({ ...mia, aiAccess: false });
  await quiet();
  for (let i = 0; i < 110; i++) store.deletePerson(store.savePerson({ name: `P${i}`, date: '1990-01-01' }).id);
  await quiet();
  const push = net.hold('/api/sync', 'POST', { reply: true });
  store.syncPeopleWithServer();
  await push.arrived;
  await wait(3);
  store.savePerson({ ...mia, id, aiAccess: true });
  push.release();
  await quiet();
  assert.equal(personRow(db, id).ai_access, 1);
  assert.equal(store.getState().people.find((p) => p.id === id).aiAccess, true);
});

test('deleted later on another device: an edit made here before that does not bring it back', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const note = store.saveNote({ body: 'one', aiAccess: true }).id;
  const person = store.savePerson(mia).id;
  await quiet();
  const saves = [net.hold('/api/notes', 'POST'), net.hold('/api/sync', 'POST')];
  store.saveNote({ id: note, body: 'two' });
  store.savePerson({ ...mia, id: person, name: 'Mia B' });
  await Promise.all(saves.map((h) => h.arrived));
  store.saveNote({ id: note, body: 'three' });
  store.savePerson({ ...mia, id: person, name: 'Mia C' });
  await elsewhere(db, `/api/notes/${note}`, 'DELETE');
  const at = new Date().toISOString();
  await elsewhere(db, '/api/sync', 'POST', { changes: [{ id: person, updatedAt: at, deletedAt: at }] });
  for (const h of saves) h.release();
  await quiet();
  assert.deepEqual([store.getLiveNotes(), store.getLivePeople()], [[], []], 'device');
  assert.ok(noteRow(db, note).deleted_at && personRow(db, person).deleted_at, 'server');
  assert.equal(noteRow(db, note).body, '');
});

test('two devices settle on the Me chosen last, and stop', async () => {
  const db = makeD1();
  const one = await device(db);
  one.store.savePerson({ ...mia, isSelf: true });
  const b = one.store.savePerson({ name: 'Bo', date: '1992-01-01', isSelf: false }).id;
  await one.quiet();
  await wait(3);
  await handleSync({ DB: db }, session, new Request(`${SITE}/api/sync`, { method: 'POST', body: JSON.stringify({ changes: [{
    id: b, name: 'Bo', birthDate: '1992-01-01', birthTime: '12:00', timeUnknown: true, time: { certainty: 'unknown' }, isSelf: true, relationship: null, aiAccess: false, updatedAt: new Date().toISOString()
  }] }) }));
  let pushes = 0;
  const through = globalThis.fetch;
  globalThis.fetch = (path, init) => {
    if (path === '/api/sync' && ++pushes > 5) return Promise.reject(new TypeError('would never stop'));
    return through(path, init);
  };
  await one.store.syncPeopleWithServer();
  assert.equal(pushes, 1);
  assert.deepEqual(one.store.getLivePeople().filter((p) => p.isSelf).map((p) => p.name), ['Bo'], 'device');
  assert.deepEqual(db.raw.prepare('SELECT person_id AS id FROM obc_person_meta WHERE is_self = 1').all().map((r) => r.id), [b], 'server');
});

test('note: a save sent while a pull runs is not forgotten when the pull ends', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const { id } = store.saveNote({ body: 'one' });
  await quiet();
  const saves = [1, 2, 3].map(() => net.hold('/api/notes', 'POST', { lost: true }));
  store.saveNote({ id, body: 'two' });
  saves[0].release();
  await quiet(); // one save is unanswered already
  const pull = net.hold('/api/notes', 'GET', { reply: true });
  const pulling = store.pullNotesFromServer();
  await pull.arrived;
  store.saveNote({ id, body: 'two', aiAccess: true });
  await saves[1].arrived;
  pull.release();
  await pulling;
  store.saveNote({ id, body: 'two', aiAccess: false });
  await wait(5);
  saves[1].release(); // "on" is saved, its answer lost; then "off" fails before the server sees it
  await saves[2].arrived;
  db.failWhen((sql) => /SELECT/.test(sql));
  saves[2].release();
  await quiet();
  await store.pullNotesFromServer();
  await quiet();
  assert.equal(store.getLiveNotes()[0].aiAccess, false, 'device');
  assert.equal(noteRow(db, id).ai_access, 0, 'server');
});

test('note: once a pull has shown what the server has, an old lost answer decides nothing', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const { id } = store.saveNote({ body: 'one' });
  await quiet();
  const elsewhere = async (body) => {
    await wait(3);
    await handleNotes({ DB: db, PERSONAL_OPEN_BETA: 'true' }, session, new Request(`${SITE}/api/notes`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...store.getLiveNotes()[0], body, updatedAt: new Date().toISOString() })
    }));
    await wait(3);
    await store.pullNotesFromServer();
    await quiet();
  };
  const save = net.hold('/api/notes', 'POST', { lost: true });
  store.saveNote({ id, body: 'two' });
  save.release();
  await quiet();
  await store.pullNotesFromServer();
  await elsewhere('three');
  await elsewhere('two');
  assert.equal(store.getLiveNotes()[0].body, 'two');
  assert.equal(noteRow(db, id).body, 'two');
});

test('note: text the server turns down is not replaced by an earlier save whose answer was lost', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const { id } = store.saveNote({ body: 'one' });
  await quiet();
  const save = net.hold('/api/notes', 'POST', { lost: true });
  store.saveNote({ id, body: 'two', aiAccess: true });
  await save.arrived;
  const long = 'x'.repeat(8001);
  store.saveNote({ id, body: long, aiAccess: false });
  await wait(5);
  save.release();
  await quiet();
  await store.pullNotesFromServer();
  await quiet();
  assert.equal(store.getLiveNotes()[0].body, long);
  assert.equal(store.getLiveNotes()[0].aiAccess, false);
});

test('person: choosing Me survives a lost save of that person', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  store.savePerson({ ...mia, isSelf: true });
  const b = store.savePerson({ name: 'Bo', date: '1992-01-01', isSelf: false }).id;
  await quiet();
  const save = net.hold('/api/sync', 'POST', { lost: true });
  store.savePerson({ id: b, name: 'Bo B', date: '1992-01-01', isSelf: false });
  await save.arrived;
  store.savePerson({ id: b, name: 'Bo B', date: '1992-01-01', isSelf: true });
  await wait(5);
  save.release();
  await quiet();
  assert.deepEqual(store.getLivePeople().filter((p) => p.isSelf).map((p) => p.name), ['Bo B'], 'device');
  assert.deepEqual(db.raw.prepare('SELECT person_id AS id FROM obc_person_meta WHERE is_self = 1').all().map((r) => r.id), [b], 'server');
});

test('note: when the later save fails as well, the next pull still knows the edit is newer', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const { id } = store.saveNote({ body: 'private', aiAccess: false });
  await quiet();
  const [on, off] = [net.hold('/api/notes', 'POST', { lost: true }), net.hold('/api/notes', 'POST', { lost: true })];
  store.saveNote({ id, body: 'private', aiAccess: true });
  await on.arrived;
  store.saveNote({ id, body: 'private', aiAccess: false });
  await wait(5);
  on.release();
  off.release();
  await quiet();
  await store.pullNotesFromServer();
  await quiet();
  assert.equal(store.getLiveNotes()[0].aiAccess, false, 'device');
  assert.equal(noteRow(db, id).ai_access, 0, 'server');
});

test('note: an unsent edit still gives way to a newer one from another device', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const { id } = store.saveNote({ body: 'first' });
  await quiet();
  db.failWhen((sql) => /INSERT INTO obc_notes/.test(sql));
  const failed = net.hold('/api/notes', 'POST');
  store.saveNote({ id, body: 'here, not saved' });
  failed.release();
  await quiet();
  await handleNotes({ DB: db, PERSONAL_OPEN_BETA: 'true' }, session, new Request(`${SITE}/api/notes`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, body: 'elsewhere, later', updatedAt: new Date().toISOString() })
  }));
  await store.pullNotesFromServer();
  assert.equal(store.getLiveNotes()[0].body, 'elsewhere, later');
});

test('person: AI access turned off for the old Me survives choosing a new Me', async () => {
  // In one push.
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const a = store.savePerson({ ...mia, isSelf: true, aiAccess: true }).id;
  await quiet();
  const busy = net.hold('/api/sync', 'POST');
  store.savePerson({ name: 'Someone', date: '1991-01-01', isSelf: false });
  await busy.arrived;
  store.savePerson({ ...mia, id: a, isSelf: true, aiAccess: false });
  store.savePerson({ name: 'New Me', date: '1992-01-01', isSelf: true });
  busy.release();
  await quiet();
  assert.equal(personRow(db, a).ai_access, 0);
  assert.equal(store.getLivePeople().find((p) => p.id === a).aiAccess, false);
  assert.deepEqual(db.raw.prepare('SELECT p.name FROM people p JOIN obc_person_meta m ON m.person_id = p.id WHERE m.is_self = 1').all().map((r) => r.name), ['New Me']);
});

test('person: an edit made during a push that does not carry that person is kept', async () => {
  const db = makeD1();
  seedPerson(db, { id: 'old-me', name: 'Old Me', isSelf: 1 });
  // First sign-in with over 100 rows here: this device's Me goes in the second push, and takes over then.
  const { store, net, quiet } = await device(db, {
    hydrate: false,
    before: (s) => {
      s.savePerson({ ...mia, isSelf: true });
      for (let i = 0; i < 100; i++) s.deletePerson(s.savePerson({ name: `P${i}`, date: '1990-01-01' }).id);
      s.getState().people.at(-1).updatedAt = '2026-02-01T00:00:00.000Z';
    }
  });
  net.hold('/api/sync', 'POST').release();
  const second = net.hold('/api/sync', 'POST');
  const loading = store.hydrateAccount();
  await second.arrived;
  const oldMe = () => store.getState().people.find((p) => p.id === 'old-me');
  store.savePerson({ ...oldMe(), aiAccess: false }, { makeActive: false });
  await wait(5);
  second.release();
  await loading;
  await quiet();
  assert.equal(oldMe().aiAccess, false, 'device');
  assert.equal(personRow(db, 'old-me').ai_access, 0, 'server');
});

test('note: an edit made while the sign-in batch is on its way still wins', async () => {
  const db = makeD1();
  let id;
  const { store, net, quiet } = await device(db, { hydrate: false, before: (s) => { ({ id } = s.saveNote({ body: 'old', aiAccess: true })); } });
  const batch = net.hold('/api/notes', 'POST', { reply: true });
  const loading = store.hydrateAccount();
  await batch.arrived;
  store.saveNote({ id, body: 'old', aiAccess: false });
  batch.release();
  await loading;
  await quiet();
  assert.equal(noteRow(db, id).ai_access, 0);
  assert.equal(store.getLiveNotes()[0].aiAccess, false);
});

test('note: one deleted while its save is on its way stays deleted', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const save = net.hold('/api/notes', 'POST');
  const { id } = store.saveNote({ body: 'private', aiAccess: true });
  await save.arrived;
  store.deleteNote(id);
  await wait(10);
  save.release();
  await quiet();
  assert.ok(noteRow(db, id).deleted_at);
  assert.equal(noteRow(db, id).body, '');
  await store.pullNotesFromServer();
  assert.deepEqual(store.getLiveNotes(), []);
});

test('note: on a device whose clock is slow, a second edit is not taken for an old one', async () => {
  const db = makeD1();
  const { store, quiet } = await device(db);
  const { id } = onSlowClock(() => store.saveNote({ body: 'private', aiAccess: true }));
  await quiet();
  onSlowClock(() => store.saveNote({ id, body: 'private', aiAccess: false }));
  await quiet();
  assert.equal(noteRow(db, id).ai_access, 0);
});

const savedPrefs = (db) => JSON.parse(db.raw.prepare('SELECT prefs_json FROM obc_preferences').get().prefs_json);

test('"new notes visible to AI": quick changes land in order, and one made during loading is kept', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  const first = net.hold('/api/preferences', 'PUT');
  store.updatePrefs({ newNotesVisibleToAi: true });
  await first.arrived;
  store.updatePrefs({ newNotesVisibleToAi: false });
  await wait(10);
  first.release();
  await quiet();
  assert.equal(savedPrefs(db).newNotesVisibleToAi, false);

  store.updatePrefs({ newNotesVisibleToAi: true, houseSystem: 'placidus' });
  await quiet();
  const again = await device(db, { hydrate: false });
  const read = again.net.hold('/api/preferences', 'GET', { reply: true });
  const loading = again.store.hydrateAccount();
  await read.arrived; // the answer in flight still says "on"
  again.store.updatePrefs({ newNotesVisibleToAi: false });
  read.release();
  await loading;
  await again.quiet();
  const { prefs } = again.store.getState();
  assert.deepEqual([prefs.newNotesVisibleToAi, prefs.houseSystem], [false, 'placidus']);
  assert.deepEqual([savedPrefs(db).newNotesVisibleToAi, savedPrefs(db).houseSystem], [false, 'placidus'],
    'this device had not read the house system yet, so it must not send its own');
});

test('"new notes visible to AI": a change whose save failed is kept and sent on the next load', async () => {
  const db = makeD1();
  const { store, quiet } = await device(db);
  store.updatePrefs({ newNotesVisibleToAi: true });
  await quiet();
  db.failWhen((sql) => /INSERT INTO obc_preferences/.test(sql));
  store.updatePrefs({ newNotesVisibleToAi: false });
  await quiet();
  assert.equal(savedPrefs(db).newNotesVisibleToAi, true);
  await store.hydrateAccount();
  await quiet();
  assert.equal(store.getState().prefs.newNotesVisibleToAi, false);
  assert.equal(savedPrefs(db).newNotesVisibleToAi, false);
});

test('"new notes visible to AI" turned off is not undone by a reload before it was saved', async (t) => {
  const kept = new Map();
  globalThis.localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) };
  t.after(() => { delete globalThis.localStorage; });
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  store.updatePrefs({ newNotesVisibleToAi: true });
  await quiet();
  const save = net.hold('/api/preferences', 'PUT'); // never answered
  store.updatePrefs({ newNotesVisibleToAi: false });
  await save.arrived;
  const reloaded = await device(db);
  assert.equal(reloaded.store.getState().prefs.newNotesVisibleToAi, false);
  assert.equal(savedPrefs(db).newNotesVisibleToAi, false);
  // Saved now: a later choice from elsewhere is taken again.
  await handlePreferences({ DB: db }, session, new Request(`${SITE}/api/preferences`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ newNotesVisibleToAi: true })
  }));
  assert.equal((await device(db)).store.getState().prefs.newNotesVisibleToAi, true);
});

test('"new notes visible to AI" turned off elsewhere stays off when this tab changes something else', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  store.updatePrefs({ newNotesVisibleToAi: true });
  await quiet();
  await handlePreferences({ DB: db }, session, new Request(`${SITE}/api/preferences`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ newNotesVisibleToAi: false })
  }));
  store.updatePrefs({ houseSystem: 'placidus' });
  await quiet();
  assert.deepEqual([savedPrefs(db).newNotesVisibleToAi, savedPrefs(db).houseSystem], [false, 'placidus']);
  // The save's answer says it is off: the next note written here is hidden too, without a reload.
  assert.equal(store.getState().prefs.newNotesVisibleToAi, false);
  const { id } = store.saveNote({ body: 'Written after the off.' });
  await quiet();
  assert.equal(noteRow(db, id).ai_access, 0);

  // Loading the account again while a save fails still reads it.
  const save = net.hold('/api/preferences', 'PUT', { lost: true });
  store.updatePrefs({ houseSystem: 'whole-sign' });
  await save.arrived;
  const again = store.hydrateAccount();
  save.release();
  await again;
  await quiet();
  assert.equal(store.getState().prefs.newNotesVisibleToAi, false);
});

test('"new notes visible to AI" on that was never saved does not undo a later off elsewhere', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db);
  store.updatePrefs({ houseSystem: 'placidus' });
  await quiet();
  db.failWhen((sql) => /INSERT INTO obc_preferences/.test(sql));
  store.updatePrefs({ newNotesVisibleToAi: true });
  await quiet();
  await elsewhere(db, '/api/preferences', 'PUT', { newNotesVisibleToAi: false });
  store.updatePrefs({ houseSystem: 'whole-sign' });
  await quiet();
  assert.deepEqual([savedPrefs(db).newNotesVisibleToAi, savedPrefs(db).houseSystem], [false, 'whole-sign']);
  assert.equal(store.getState().prefs.newNotesVisibleToAi, false);

  // Nobody else wrote: the choice is kept and saved with the next one.
  db.failWhen((sql) => /INSERT INTO obc_preferences/.test(sql));
  store.updatePrefs({ newNotesVisibleToAi: true });
  await quiet();
  store.updatePrefs({ houseSystem: 'placidus' });
  await quiet();
  assert.equal(savedPrefs(db).newNotesVisibleToAi, true);

  // An "on" chosen after a save whose answer was lost: that save is not somebody else's "off".
  store.updatePrefs({ newNotesVisibleToAi: false });
  await quiet();
  net.hold('/api/preferences', 'PUT', { lost: true }).release();
  store.updatePrefs({ houseSystem: 'whole-sign' });
  await quiet();
  store.updatePrefs({ newNotesVisibleToAi: true });
  await quiet();
  assert.equal(savedPrefs(db).newNotesVisibleToAi, true);
});

test('a preference changed before the account was read does not cost a new account the others', async () => {
  const db = makeD1();
  const { store, net, quiet } = await device(db, { hydrate: false, before: (s) => s.updatePrefs({ houseSystem: 'placidus' }) });
  const read = net.hold('/api/preferences', 'GET', { lost: true });
  const loading = store.hydrateAccount();
  await read.arrived;
  store.updatePrefs({ newNotesVisibleToAi: true });
  read.release();
  await loading;
  await quiet();
  assert.deepEqual([savedPrefs(db).houseSystem, savedPrefs(db).newNotesVisibleToAi], ['placidus', true]);
  assert.equal(store.getState().prefs.houseSystem, 'placidus');
});

test('a preference change keeps the account\'s others when the server cannot read them for a moment', async () => {
  const db = makeD1();
  const { store, quiet } = await device(db);
  store.updatePrefs({ houseSystem: 'placidus', promptCardNames: 'neutral' });
  await quiet();
  db.failWhen((sql) => /SELECT prefs_json FROM obc_preferences/.test(sql));
  store.updatePrefs({ newNotesVisibleToAi: true });
  await quiet();
  const { houseSystem, promptCardNames, newNotesVisibleToAi } = savedPrefs(db);
  assert.deepEqual([houseSystem, promptCardNames, newNotesVisibleToAi], ['placidus', 'neutral', true]);
});

// ---------------------------------------------------------------------------
// MCP
// ---------------------------------------------------------------------------

const mcp = (db, scopes = ['charts:read']) => ({ env: { DB: db, STAGING: 'true', NOW: '2026-12-21T12:00:00Z' }, userId: 'u-1', scopes, origin: SITE });

test('get_chart: a default Human Design call brings the widget its drawing', async () => {
  const db = makeD1();
  seedPerson(db, { id: 'me', name: 'Ada', isSelf: 1 });
  const r = await executeTool('get_chart', { system: 'hd' }, mcp(db));
  assert.equal(r._meta?.ui?.resourceUri, CHART_WIDGET_URI);
  assert.match(r._meta[CHART_WIDGET_PAYLOAD_KEY].svg, /^<svg[\s\S]*<\/svg>/);
  assert.doesNotMatch(r.content[0].text, /<svg/);
});

test('get_chord: without a person it is Me, and never someone hidden or deleted', async () => {
  const { inputSchema } = TOOL_DEFS.find((t) => t.name === 'get_chord');
  assert.deepEqual(inputSchema.required, ['body']);
  const db = makeD1();
  seedPerson(db, { id: 'me', name: 'Ada', isSelf: 1 });
  seedPerson(db, { id: 'other', name: 'Bo', date: '1971-02-03' });
  const call = (args = {}, ctx = mcp(db)) => executeTool('get_chord', { body: 'sun', ...args }, ctx);

  const mine = await call();
  assert.ok(!mine.isError, mine.content[0].text);
  assert.equal(mine.content[0].text, (await call({ person: 'me' })).content[0].text);
  assert.equal((await call({}, mcp(db, []))).isError, true, 'needs charts:read');

  for (const hide of ['ai_access = 0', "ai_access = 1, deleted_at = '2026-12-01T00:00:00.000Z'"]) {
    db.raw.exec(`UPDATE people SET ${hide} WHERE id = 'me'`);
    const r = await call();
    assert.equal(r.isError, true, hide);
    assert.match(r.content[0].text, hide.startsWith('ai_access = 0') ? /saved but hidden from AI/ : /None of your saved charts is marked as you/);
    assert.doesNotMatch(r.content[0].text, /Ada|Bo|1988|1971/);
  }
});

// ---------------------------------------------------------------------------
// Database outage
// ---------------------------------------------------------------------------

test('outage: a signed-in browser still gets a bond that carries its own births; saved people get a 503', async () => {
  const { defaultHandler } = await import('../worker/handler.js');
  const down = () => { throw new Error('D1_ERROR: down'); };
  const statement = { bind: () => statement, first: async () => down(), all: async () => down(), run: async () => down() };
  const env = { DB: { prepare: () => statement, batch: async () => down() }, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', BETTER_AUTH_SECRET: 'x'.repeat(40) };
  const get = (path) => defaultHandler.fetch(new Request(SITE + path, { headers: { cookie: 'better-auth.session_token=a.b', 'cf-connecting-ip': '192.0.2.1' } }), env);
  const births = 'a.d=1990-06-15&a.t=14:30&a.o=-6&b.d=1991-05-18&b.t=04:20&b.o=-6';
  for (const route of ['/bond.json', '/bond.md', '/api/v1/bond']) {
    const open = await get(`${route}?${births}`);
    assert.equal(open.status, 200, route);
    const hidden = await get(`${route}?${births}&private=1`);
    assert.deepEqual([hidden.status, hidden.headers.get('cache-control')], [200, 'private, no-store'], route);
    assert.doesNotMatch(await hidden.text(), /1990-06-15|1991-05-18/, route);
  }
  // Refs only: there is nothing to compute from, and the error must not be cached either.
  const refs = await get('/bond.json?a.p=p_aaaaaaaaaaaa&b.p=p_bbbbbbbbbbbb&private=1');
  assert.deepEqual([refs.status, refs.headers.get('cache-control')], [400, 'private, no-store']);
  for (const path of ['/api/v1/relational-timing?a=me&b=bo', '/api/notes', '/api/preferences']) {
    assert.equal((await get(path)).status, 503, path);
  }
});

// ---------------------------------------------------------------------------
// Digest
// ---------------------------------------------------------------------------

test('digest: someone followed mid-year gets their shared peak mailed once, and nothing goes twice', async () => {
  const db = makeD1();
  const at = (day) => ({
    DB: db, NOW: `${day}T15:00:00.000Z`, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', BETTER_AUTH_SECRET: 'local-test',
    SEND_EMAIL: { async send(m) { mail.push(m); } }
  });
  const mail = [];
  const rows = (where) => db.raw.prepare(`SELECT * FROM obc_digest_queue WHERE ${where} ORDER BY send_on, item_id`).all();
  const plan = () => db.raw.prepare('SELECT planned_through AS p FROM obc_digest').get().p;
  const day = (iso, n) => new Date(Date.parse(iso) + n * 86_400_000).toISOString().slice(0, 10);

  seedPerson(db, { id: 'me', name: 'Ada', date: '1990-06-15', time: '14:30', isSelf: 1 });
  seedPerson(db, { id: 'bo', name: 'Bo', date: '1992-03-22', time: '09:15' });
  db.raw.exec("INSERT INTO obc_digest (user_id, cadence, confirmed_at, token_hash, updated_at) VALUES ('u-1', 'peaks', '2026-12-16', 'h', '2026-12-16T00:00:00.000Z')");

  const today = new Date().toISOString().slice(0, 10); // sync stamps with the real clock
  await runDigestCron(at(today));
  assert.equal(plan(), day(today, 366), 'the year is planned');
  assert.equal(rows("kind = 'relational_peak'").length, 0, 'nobody is followed yet');
  // One of Me's own peaks was mailed already.
  const own = rows("kind = 'chapter_peak'");
  assert.ok(own.length > 0);
  db.raw.prepare('UPDATE obc_digest_queue SET sent_at = ? WHERE item_id = ?').run(`${day(today, -40)}T15:00:00.000Z`, own[0].item_id);

  const res = await handleSync({ DB: db }, session, new Request(`${SITE}/api/sync`, {
    method: 'POST',
    body: JSON.stringify({ changes: [{
      id: 'bo', name: 'Bo', birthDate: '1992-03-22', birthTime: '09:15', time: { certainty: 'exact' }, relationship: 'friend', isSelf: false,
      location: { lat: 40.015, lon: -105.2705, timezone: -6, iana: 'America/Denver', name: 'Boulder, CO' }, aiAccess: true, updatedAt: new Date().toISOString()
    }] })
  }));
  assert.equal(res.status, 200);
  assert.equal(plan(), null, 'the plan is due again');

  await runDigestCron(at(day(today, 1)));
  const shared = rows("kind = 'relational_peak'");
  assert.ok(shared.length > 0, 'the next daily job finds shared peaks');
  assert.ok(shared.every((r) => r.item_id.endsWith('#bo')));
  assert.equal(rows("kind = 'chapter_peak'").length, own.length, 'own peaks are not queued twice');
  assert.equal(rows('sent_at IS NOT NULL').length, 1, 'the one already mailed keeps its mark');

  // On the day the first shared peak is due, it goes out once, however often the job runs or replans.
  const due = shared.find((r) => r.send_on > day(today, 1));
  db.raw.prepare("UPDATE obc_digest_queue SET skipped = 'cap' WHERE item_id != ? AND sent_at IS NULL").run(due.item_id);
  for (let run = 0; run < 3; run++) {
    db.raw.exec('UPDATE obc_digest SET planned_through = NULL');
    await runDigestCron(at(due.send_on));
  }
  assert.equal(mail.filter((m) => m.subject.includes('Shared timing peak with Bo')).length, 1);
  assert.equal(mail.length, 1);
});
