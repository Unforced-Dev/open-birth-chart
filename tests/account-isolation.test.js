/**
 * Account isolation: accounts never mix in one browser, and the account's Me stays Me.
 * The real store over the real handlers and database; only the network is faked.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { makeD1 } from './helpers/d1.js';
import { makeBrowser } from './helpers/browser.js';
import { withFakeDom } from './helpers/fake-dom.js';

registerHooks({
  resolve(specifier, context, next) {
    return specifier === 'cloudflare:workers'
      ? { shortCircuit: true, url: 'data:text/javascript,export class WorkerEntrypoint {}' }
      : next(specifier, context);
  }
});
const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; delete globalThis.localStorage; });

const place = { iana: 'America/New_York', utcOffset: -4, lat: 40.7128, lon: -74.006, place: 'New York' };
const al = { name: 'Al', date: '1980-02-03', time: { certainty: 'exact', time: '08:00' }, ...place };
const client = { name: 'Cleo Client', date: '1970-07-07', time: { certainty: 'unknown' }, ...place };
const bea = { name: 'Bea', date: '1992-09-09', time: { certainty: 'exact', time: '21:15' }, ...place };
const ada = { name: 'Ada', date: '1990-06-15', time: { certainty: 'exact', time: '14:30' }, ...place };

const rows = (db, userId) => db.raw.prepare(`SELECT p.id, p.name, p.ai_access, m.is_self FROM people p
  LEFT JOIN obc_person_meta m ON m.user_id = p.user_id AND m.person_id = p.id
  WHERE p.user_id = ? AND p.deleted_at IS NULL ORDER BY p.name`).all(userId).map((r) => ({ ...r }));
const names = (db, userId) => rows(db, userId).map((r) => r.name);
const noteBodies = (db, userId) => db.raw.prepare('SELECT body FROM obc_notes WHERE user_id = ? AND deleted_at IS NULL ORDER BY body').all(userId).map((r) => r.body);
const setup = () => makeD1({ users: ['al', 'bea', 'ada'] });

/** Al signs in, saves two people and a private note, and signs out. */
async function alLeaves(browser, how) {
  browser.userId = 'al';
  const store = await browser.open();
  const me = store.savePerson(al);
  store.savePerson(client);
  store.saveNote({ body: 'Al’s private note', personId: me.id });
  store.updatePrefs({ newNotesVisibleToAi: true });
  await browser.quiet();
  assert.equal(await store.signOut(how), true);
  await browser.quiet();
  return store;
}

test('sign out keeping a copy, then someone else signs in: nothing crosses over, in either direction', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  let store = await alLeaves(browser, { clear: false });
  assert.deepEqual(store.getLivePeople().map((p) => p.name).sort(), ['Al', 'Cleo Client'], 'the copy is kept');

  // Bea already has a chart on her account, from another device.
  const other = makeBrowser(db);
  other.userId = 'bea';
  (await other.open()).savePerson(bea);
  await other.quiet();

  browser.userId = 'bea';
  store = await browser.open();
  assert.deepEqual(names(db, 'bea'), ['Bea'], 'Al’s people stay out of Bea’s account');
  assert.deepEqual(noteBodies(db, 'bea'), []);
  assert.deepEqual(store.getLivePeople().map((p) => p.name), ['Bea'], 'and Bea sees her own chart, not Al’s');
  assert.equal(store.getLiveNotes().length, 0);
  assert.equal(store.getState().prefs.newNotesVisibleToAi, false, 'nor Al’s choice about AI');
  assert.deepEqual(store.setAsideCount(), { people: 2, notes: 1 }, 'they are named, not hidden');
  assert.deepEqual(names(db, 'al'), ['Al', 'Cleo Client'], 'and Al’s account is untouched');

  // Al comes back: his copy returns to him, and Bea's is set aside in turn.
  await store.signOut();
  browser.userId = 'al';
  store = await browser.open();
  assert.deepEqual(store.getLivePeople().map((p) => p.name).sort(), ['Al', 'Cleo Client']);
  assert.deepEqual(store.setAsideCount(), { people: 1, notes: 0 });
  assert.deepEqual(names(db, 'al'), ['Al', 'Cleo Client']);
});

test('an edit made after signing out still belongs to the first account; a chart added then goes to the next', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  let store = await alLeaves(browser, { clear: false });
  const kept = store.getLivePeople().find((p) => p.name === 'Al');
  store.savePerson({ ...kept, name: 'Al Edited' });
  store.savePerson({ ...bea, isSelf: true });
  store.saveNote({ body: 'about Al', personId: kept.id });
  store.saveNote({ body: 'a general thought' });

  browser.userId = 'bea';
  store = await browser.open();
  assert.deepEqual(rows(db, 'bea').map((r) => [r.name, r.is_self]), [['Bea', 1]]);
  assert.deepEqual(noteBodies(db, 'bea'), ['a general thought'], 'a note about Al stays with Al');
});

test('sign out and clear: nothing of the account is left in storage, and the next visitor starts empty', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.storage.setItem('obc_theme_v1', 'dark');
  browser.storage.setItem('natalengine_profiles', JSON.stringify([{ id: 'old', name: 'Al Old', birthDate: '1980-02-03' }]));
  const store = await alLeaves(browser, { clear: true });
  assert.equal(store.getLivePeople().length, 0);
  assert.equal(browser.storage.dump(), 'obc_theme_v1=dark', 'only how the site looks is kept');
  const again = await browser.open();
  assert.equal(again.getLivePeople().length, 0);
  assert.deepEqual(names(db, 'al'), ['Al', 'Al Old', 'Cleo Client'], 'the account still has them');
});

test('a sign-out the server never heard changes nothing', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.userId = 'al';
  const store = await browser.open();
  store.savePerson(al);
  await browser.quiet();
  browser.offline = (path) => path.includes('sign-out');
  assert.equal(await store.signOut({ clear: true }), false);
  assert.equal(store.getLivePeople().length, 1);
  assert.equal(store.getState().auth.authenticated, true);
});

test('before clearing: counts what the account does not have, and says when it can’t check', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.userId = 'al';
  const store = await browser.open();
  store.savePerson(al);
  store.saveNote({ body: 'saved' });
  await browser.quiet();
  assert.deepEqual(await store.onlyOnThisDevice(), { checked: true, people: 0, notes: 0 });
  store.saveNote({ body: 'too long an anchor', anchorKind: 'chapter', anchorId: 'x'.repeat(2000) });
  await browser.quiet();
  assert.deepEqual(await store.onlyOnThisDevice(), { checked: true, people: 0, notes: 1 });
  browser.offline = () => true;
  assert.equal((await store.onlyOnThisDevice()).checked, false);
});

test('"Add them" brings the other account’s charts in, hidden from AI and none as Me; "Remove" deletes them', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  await alLeaves(browser, { clear: false });
  browser.userId = 'bea';
  let store = await browser.open();
  store.savePerson(bea);
  await browser.quiet();
  await store.addSetAside();
  await browser.quiet();
  assert.deepEqual(rows(db, 'bea').map((r) => [r.name, r.is_self, r.ai_access]), [['Al', 0, 0], ['Bea', 1, 0], ['Cleo Client', 0, 0]]);
  assert.deepEqual(noteBodies(db, 'bea'), ['Al’s private note']);
  assert.deepEqual(store.setAsideCount(), { people: 0, notes: 0 });

  await store.signOut();
  browser.userId = 'ada';
  store = await browser.open();
  assert.equal(store.setAsideCount().people, 3);
  store.removeSetAside();
  assert.doesNotMatch(browser.storage.dump(), /Cleo|private note/);
});

test('a tab left open on the first account cannot write to the second', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.userId = 'al';
  const oldTab = await browser.open();
  oldTab.savePerson(al);
  await browser.quiet();
  browser.userId = 'bea'; // signed in from another tab; this one has not noticed
  oldTab.savePerson(client);
  oldTab.saveNote({ body: 'typed in the old tab' });
  await browser.quiet();
  assert.deepEqual(names(db, 'bea'), []);
  assert.deepEqual(noteBodies(db, 'bea'), []);
  assert.equal(oldTab.getState().auth.user.id, 'bea', 'refused, it looks again at who is signed in');
  assert.equal(oldTab.getLivePeople().length, 0);
  assert.equal(oldTab.setAsideCount().people, 2);
});

test('clearing in one tab empties the others', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.userId = 'al';
  const first = await browser.open();
  first.savePerson(al);
  await browser.quiet();
  const second = await browser.open();
  await second.signOut({ clear: true });
  first.storageEvent('obc_account_v1');
  await browser.quiet();
  assert.equal(first.getLivePeople().length, 0);
  assert.equal(first.getState().auth.authenticated, false);
});

test('an answer that arrives after signing out and clearing does not bring the charts back', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.userId = 'al';
  const store = await browser.open();
  store.savePerson(al);
  await browser.quiet();
  const real = browser.fetch;
  let release;
  globalThis.fetch = async (path, init) => {
    const res = await real(path, init);
    if (path === '/api/sync') await new Promise((r) => { release = r; });
    return res;
  };
  store.savePerson(client);
  while (!release) await new Promise((r) => setTimeout(r, 2));
  await store.signOut({ clear: true });
  release();
  await browser.quiet();
  assert.equal(store.getLivePeople().length, 0);
  assert.doesNotMatch(browser.storage.dump(), /Cleo|"Al"/);
});

test('a browser that synced before accounts were remembered: the same account keeps its data, another gets none of it', async () => {
  for (const [who, expected] of [['al', ['Al', 'Cleo Client']], ['bea', []]]) {
    const db = setup();
    const browser = makeBrowser(db);
    await alLeaves(browser, { clear: false });
    browser.storage.removeItem('obc_account_v1'); // as left by the version before this one
    browser.userId = who;
    const store = await browser.open();
    assert.deepEqual(store.getLivePeople().map((p) => p.name).sort(), expected, who);
    assert.deepEqual(names(db, 'bea'), []);
  }
});

// ---------------------------------------------------------------------------
// Fix 4: the account's Me stays Me
// ---------------------------------------------------------------------------

/** Ada's account with her chart as Me and visible to AI, saved from a laptop. */
async function adaOnLaptop(db) {
  const laptop = makeBrowser(db);
  laptop.userId = 'ada';
  const store = await laptop.open();
  const me = store.savePerson({ ...ada, aiAccess: true });
  await laptop.quiet();
  return me.id;
}

test('the same birth details entered on a second device become the saved chart, AI switch and all', async () => {
  const db = setup();
  const id = await adaOnLaptop(db);
  const phone = makeBrowser(db);
  let store = await phone.open();
  const typed = store.savePerson(ada);
  store.saveNote({ body: 'from the phone', personId: typed.id });
  store.setPinnedCities(typed.id, [{ id: 'c1', name: 'Lisbon', lat: 38.7, lon: -9.1 }]);
  phone.userId = 'ada';
  store = await phone.open();
  assert.deepEqual(rows(db, 'ada'), [{ id, name: 'Ada', ai_access: 1, is_self: 1 }]);
  const here = store.getLivePeople();
  assert.deepEqual(here.map((p) => [p.id, p.isSelf, p.aiAccess]), [[id, true, true]]);
  assert.equal(store.getActivePerson().id, id);
  assert.equal(store.getPinnedCities(id).length, 1);
  assert.equal(db.raw.prepare('SELECT person_id FROM obc_notes').get().person_id, id, 'the note follows');
  assert.deepEqual(store.getState().signedInNews, { added: 0, me: 'Ada', demoted: null });
});

test('my own chart typed again under another name is still me; a twin saved as someone else is not', async () => {
  const db = setup();
  const id = await adaOnLaptop(db);
  const phone = makeBrowser(db);
  let store = await phone.open();
  store.savePerson({ ...ada, name: 'Me' });
  store.savePerson({ ...ada, name: 'Twin Tess' });
  phone.userId = 'ada';
  store = await phone.open();
  await phone.quiet();
  assert.deepEqual(rows(db, 'ada').map((r) => [r.name, r.is_self]), [['Ada', 1], ['Twin Tess', 0]]);
  assert.equal(store.getLivePeople().find((p) => p.isSelf).id, id);
});

test('a different chart on a second device is added as another person, and the news says so', async () => {
  const db = setup();
  await adaOnLaptop(db);
  const phone = makeBrowser(db);
  let store = await phone.open();
  store.savePerson({ ...bea, name: 'Adele' });
  phone.userId = 'ada';
  store = await phone.open();
  assert.deepEqual(rows(db, 'ada').map((r) => [r.name, r.is_self, r.ai_access]), [['Ada', 1, 1], ['Adele', 0, 0]]);
  assert.deepEqual(store.getState().signedInNews, { added: 1, me: 'Ada', demoted: 'Adele' });
  // Choosing on purpose still works.
  store.savePerson({ ...store.getLivePeople().find((p) => p.name === 'Adele'), isSelf: true });
  await phone.quiet();
  assert.deepEqual(rows(db, 'ada').map((r) => [r.name, r.is_self]), [['Ada', 0], ['Adele', 1]]);
});

test('a first sync that fails sends nothing until it can read the account', async () => {
  const db = setup();
  const id = await adaOnLaptop(db);
  const phone = makeBrowser(db);
  let store = await phone.open();
  store.savePerson(ada);
  phone.userId = 'ada';
  phone.offline = (path) => path === '/api/sync';
  store = await phone.open();
  assert.equal(store.getState().syncFailed, true);
  assert.equal(store.getState().signedInNews, null, 'nothing was saved, so nothing is claimed');
  phone.offline = null;
  await store.syncPeopleWithServer();
  assert.equal(store.getState().syncFailed, false);
  assert.deepEqual(rows(db, 'ada').map((r) => r.id), [id]);
});

test('Remove can be undone: the same person, Me and pinned cities come back everywhere', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.userId = 'ada';
  const store = await browser.open();
  const { id } = store.savePerson({ ...ada, aiAccess: true });
  store.setPinnedCities(id, [{ id: 'c1', name: 'Lisbon', lat: 38.7, lon: -9.1 }]);
  await browser.quiet();
  const undo = store.deletePerson(id);
  await browser.quiet();
  assert.deepEqual(rows(db, 'ada'), []);
  undo();
  await browser.quiet();
  assert.deepEqual(rows(db, 'ada'), [{ id, name: 'Ada', ai_access: 1, is_self: 1 }]);
  assert.equal(store.getPinnedCities(id).length, 1);
  assert.equal(store.deletePerson('nobody'), null);
});

// Found by the launch review.

test('an account whose first sync never got through still owns what was made under it', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.offline = (path) => path.startsWith('/api/sync') || path.startsWith('/api/notes');
  browser.userId = 'al';
  let store = await browser.open();
  store.savePerson(al);
  store.saveNote({ body: 'Al secret' });
  await browser.quiet();
  assert.equal(await store.signOut(), true);
  browser.offline = null;
  browser.userId = 'bea';
  store = await browser.open();
  assert.deepEqual([names(db, 'bea'), noteBodies(db, 'bea'), store.getLivePeople().length], [[], [], 0]);
  assert.deepEqual(store.setAsideCount(), { people: 1, notes: 1 });
  await store.signOut();
  browser.userId = 'al';
  await browser.open();
  assert.deepEqual([names(db, 'al'), noteBodies(db, 'al'), names(db, 'bea')], [['Al'], ['Al secret'], []]);
});

test('nobody using a signed-out browser changes who the account’s Me is', async () => {
  for (const next of ['al', 'bea']) {
    const db = setup();
    const browser = makeBrowser(db);
    await alLeaves(browser, { clear: false });
    let store = await browser.open(); // signed out, a copy kept
    store.savePerson({ ...bea, isSelf: true, relationship: 'self' });
    assert.deepEqual(store.getLivePeople().filter((p) => p.isSelf).map((p) => p.name), ['Bea'], 'on screen the visitor is Me');
    browser.userId = next;
    store = await browser.open();
    if (next === 'bea') {
      assert.deepEqual(rows(db, 'bea').map((r) => [r.name, r.is_self]), [['Bea', 1]]);
      await store.signOut();
      browser.userId = 'al';
      store = await browser.open();
    }
    assert.deepEqual(rows(db, 'al').filter((r) => r.is_self).map((r) => r.name), ['Al'], `${next} signs in next`);
    assert.deepEqual(store.getLivePeople().filter((p) => p.isSelf).map((p) => p.name), ['Al']);
  }
});

test('my chart, saved on the account but not marked as me there, becomes Me when I sign in', async () => {
  const db = setup();
  const laptop = makeBrowser(db);
  laptop.userId = 'ada';
  const saved = (await laptop.open()).savePerson({ ...ada, isSelf: false });
  await laptop.quiet();
  const phone = makeBrowser(db);
  (await phone.open()).savePerson(ada);
  phone.userId = 'ada';
  await phone.open();
  await phone.quiet();
  assert.deepEqual(rows(db, 'ada').map((r) => [r.id, r.is_self]), [[saved.id, 1]]);
});

test('someone removed while signed out stays removed, whoever signs in between', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  await alLeaves(browser, { clear: false });
  let store = await browser.open();
  store.deletePerson(store.getLivePeople().find((p) => p.name === 'Cleo Client').id);
  browser.userId = 'bea';
  store = await browser.open();
  assert.deepEqual(store.setAsideCount(), { people: 1, notes: 1 }, 'a removed person is not offered');
  await store.signOut();
  browser.userId = 'al';
  store = await browser.open();
  assert.deepEqual([names(db, 'al'), store.getLivePeople().map((p) => p.name)], [['Al'], ['Al']]);
});

test('Add them says when nothing could be added', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  await alLeaves(browser, { clear: false });
  browser.userId = 'bea';
  browser.offline = (path) => path.startsWith('/api/sync');
  const store = await browser.open();
  assert.equal(await store.addSetAside(), null);
  assert.equal(store.setAsideCount().people, 2, 'still here to add later');
  browser.offline = null;
  assert.deepEqual(await store.addSetAside(), { people: 2, notes: 1 });
  assert.deepEqual(names(db, 'bea'), ['Al', 'Cleo Client']);
});

test('a second open tab waits for the first one’s merge instead of adding me twice', async () => {
  const db = setup();
  const id = await adaOnLaptop(db);
  const phone = makeBrowser(db);
  const old = await phone.open();
  old.savePerson({ ...ada, name: 'Me' }); // entered signed out; this tab stays open
  phone.userId = 'ada';
  // The emailed link opens in another tab; as in a browser, this one hears of each change to the account key.
  // Its own look at who is signed in is answered only after the new tab's merge.
  const { setItem } = phone.storage;
  const { fetch } = phone;
  let asked = 0;
  phone.fetch = async (path, init) => {
    if (path === '/api/me' && ++asked === 2) {
      for (let i = 0; i < 400 && !/"joined":true/.test(phone.storage.getItem('obc_account_v1')); i++) await new Promise((r) => setTimeout(r, 2));
      await new Promise((r) => setTimeout(r, 5));
    }
    return fetch(path, init);
  };
  phone.storage.setItem = (key, value) => {
    setItem.call(phone.storage, key, value);
    if (key === 'obc_account_v1') old.storageEvent(key);
  };
  await phone.open();
  await phone.quiet();
  assert.deepEqual(rows(db, 'ada').map((r) => [r.id, r.is_self]), [[id, 1]]);
  assert.deepEqual(old.getLivePeople().map((p) => p.id), [id]);
});

test('signed in, my choice of Me stands, even when an earlier first sync never got through', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.offline = (path) => path.startsWith('/api/sync');
  browser.userId = 'al';
  let store = await browser.open();
  store.savePerson(al);
  const other = store.savePerson({ ...client, isSelf: false });
  await store.signOut();
  browser.userId = 'al';
  store = await browser.open();
  store.savePerson({ ...store.getLivePeople().find((p) => p.id === other.id), isSelf: true });
  store = await browser.open(); // a reload, still not through
  assert.deepEqual(store.getLivePeople().filter((p) => p.isSelf).map((p) => p.name), ['Cleo Client']);
  browser.offline = null;
  await browser.open();
  assert.deepEqual(rows(db, 'al').filter((r) => r.is_self).map((r) => r.name), ['Cleo Client']);
});

test('set aside before its first sync, my Me comes back as the only one, and the news says who gave way', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.offline = (path) => path.startsWith('/api/sync');
  browser.userId = 'al';
  let store = await browser.open();
  store.savePerson(al);
  await store.signOut();
  browser.offline = null;
  browser.userId = 'bea';
  store = await browser.open();
  await store.signOut();
  store.savePerson({ ...ada, name: 'Visitor', isSelf: true });
  browser.userId = 'al';
  store = await browser.open();
  assert.deepEqual(rows(db, 'al').map((r) => [r.name, r.is_self]), [['Al', 1], ['Visitor', 0]]);
  assert.deepEqual(store.getState().signedInNews, { added: 2, me: 'Al', demoted: 'Visitor' });
});

test('a removal waits for its own account when the next person adds or drops the rest', async () => {
  for (const press of ['addSetAside', 'removeSetAside']) {
    const db = setup();
    const browser = makeBrowser(db);
    await alLeaves(browser, { clear: false });
    let store = await browser.open();
    store.deletePerson(store.getLivePeople().find((p) => p.name === 'Cleo Client').id);
    browser.userId = 'bea';
    store = await browser.open();
    await store[press]();
    assert.deepEqual(store.setAsideCount(), { people: 0, notes: 0 });
    await store.signOut();
    browser.userId = 'al';
    await browser.open();
    assert.deepEqual(names(db, 'al'), ['Al'], press);
  }
});

test('Undo after the account changed restores nothing, and says so', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.userId = 'al';
  const store = await browser.open();
  const { id } = store.savePerson(al);
  const undo = store.deletePerson(id);
  await store.signOut({ clear: true });
  assert.equal(undo(), false);
  assert.equal(store.getLivePeople().length, 0);
  const again = store.savePerson(bea);
  assert.equal(store.deletePerson(again.id)(), true);
});

/** Al's data is set aside by Bea signing in between; someone then adds a Me here, signed out. */
async function alAway(db, typed) {
  const browser = makeBrowser(db);
  await alLeaves(browser, { clear: false });
  browser.userId = 'bea';
  let store = await browser.open();
  await store.signOut();
  store.savePerson({ ...typed, isSelf: true });
  browser.userId = 'al';
  return browser;
}

test('my own details typed again while my data was set aside are still me, and the news says nothing of anyone added', async () => {
  for (const name of ['Me', 'Al']) {
    const db = setup();
    const store = await (await alAway(db, { ...al, name })).open();
    assert.deepEqual(rows(db, 'al').map((r) => [r.name, r.is_self]), [['Al', 1], ['Cleo Client', 0]], name);
    assert.equal(store.getState().signedInNews.demoted, null, name);
  }
});

test('who gave way as Me is still said when the first try at saving failed', async () => {
  const db = setup();
  const browser = await alAway(db, bea);
  browser.offline = (path) => path.startsWith('/api/sync');
  const store = await browser.open();
  browser.offline = null;
  await store.hydrateAccount();
  await browser.quiet();
  const { me, demoted } = store.getState().signedInNews;
  assert.deepEqual([me, demoted], ['Al', 'Bea']);
});

test('what one tab adds while another finishes signing in is kept', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.userId = 'al';
  browser.offline = (path) => path.startsWith('/api/sync');
  const one = await browser.open();
  const two = await browser.open();
  const { setItem } = browser.storage;
  browser.storage.setItem = (key, value) => { setItem.call(browser.storage, key, value); if (key === 'obc_account_v1') one.storageEvent(key); };
  one.savePerson(al);
  one.saveNote({ body: 'from the first tab' });
  await browser.quiet();
  browser.offline = null;
  await two.hydrateAccount();
  await browser.quiet();
  assert.deepEqual([names(db, 'al'), noteBodies(db, 'al')], [['Al'], ['from the first tab']]);
  assert.deepEqual([one, two].map((s) => s.getLivePeople().length), [1, 1]);
});

test('a choice of Me made before the account answers stands, when I was signed in all along', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.offline = (path) => path.startsWith('/api/sync');
  browser.userId = 'al';
  let store = await browser.open();
  store.savePerson(al);
  const other = store.savePerson({ ...client, isSelf: false });
  await store.signOut();
  browser.userId = 'al';
  await browser.open();
  store = await browser.open({ hydrate: false });
  store.savePerson({ ...store.getLivePeople().find((p) => p.id === other.id), isSelf: true });
  await store.hydrateAccount();
  assert.deepEqual(store.getLivePeople().filter((p) => p.isSelf).map((p) => p.name), ['Cleo Client']);
});

test('other tabs follow a sign-out that keeps a copy, and the same person coming back', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.userId = 'al';
  const one = await browser.open();
  one.savePerson(al);
  await browser.quiet();
  const two = await browser.open();
  await two.signOut();
  one.storageEvent('obc_account_v1');
  await browser.quiet();
  assert.equal(one.getState().auth.authenticated, false);
  browser.userId = 'al';
  await two.hydrateAccount();
  one.storageEvent('obc_account_v1');
  await browser.quiet();
  assert.equal(one.getState().auth.authenticated, true);
});

test('the same person left by two accounts is added once', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  await alLeaves(browser, { clear: false });
  browser.userId = 'ada';
  let store = await browser.open();
  store.savePerson(client);
  await store.signOut();
  browser.userId = 'bea';
  store = await browser.open();
  assert.deepEqual(await store.addSetAside(), { people: 2, notes: 1 });
  assert.deepEqual(names(db, 'bea'), ['Al', 'Cleo Client']);
});

test('my twin, saved on my account, is not lost when someone signed out marks them as Me', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.userId = 'al';
  let store = await browser.open();
  store.savePerson(al);
  const twin = store.savePerson({ ...al, name: 'Twin Tess', isSelf: false });
  await browser.quiet();
  await store.signOut();
  store.savePerson({ ...twin, isSelf: true });
  browser.userId = 'al';
  browser.offline = (path) => path.startsWith('/api/sync'); // a sync could hand them back and hide it
  store = await browser.open();
  assert.deepEqual(store.getLivePeople().map((p) => p.name).sort(), ['Al', 'Twin Tess']);
  browser.offline = null;
  store = await browser.open();
  assert.deepEqual(rows(db, 'al').map((r) => [r.name, r.is_self]), [['Al', 1], ['Twin Tess', 0]]);
  assert.equal(store.getLivePeople().length, 2);
});

test('text that came with my chart is kept when it turns out to be me', async () => {
  const db = setup();
  const browser = await alAway(db, { ...al, name: 'Me', notes: 'imported text' });
  const store = await browser.open();
  assert.equal(store.getLivePeople().find((p) => p.isSelf).notes, 'imported text');
});

test('people whose birth details can’t be read are each added, and a removal made here before gives way', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.userId = 'bea';
  const store = await browser.open();
  const broken = (id) => ({ id, name: id, date: 'not a date', time: { certainty: 'unknown' }, updatedAt: '2026-01-01T00:00:00.000Z' });
  const ahead = new Date(Date.now() + 3_600_000).toISOString(); // stamped by a clock ahead of this one
  store.getState().people.push({ id: 'p-cleo', updatedAt: ahead, deletedAt: ahead });
  store.getState().setAside = { al: { people: [broken('one'), broken('two'), { ...client, id: 'p-cleo', updatedAt: '2026-01-01T00:00:00.000Z' }], notes: [] } };
  const adding = store.addSetAside();
  assert.deepEqual(store.getLivePeople().map((p) => p.id).sort(), ['one', 'p-cleo', 'two']);
  assert.ok(store.getLivePeople().find((p) => p.id === 'p-cleo').updatedAt > ahead);
  await adding;
});

test('signing out in another tab signs this one out; signing back in there keeps the account’s Me', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.userId = 'al';
  const one = await browser.open();
  one.savePerson(al);
  await browser.quiet();
  const two = await browser.open();
  await two.signOut();
  browser.offline = (path) => path === '/api/me';
  one.storageEvent('obc_account_v1');
  assert.equal(one.getState().auth.authenticated, false, 'at once, whether or not the account can be reached');
  await browser.quiet();
  browser.offline = null;
  await one.hydrateAccount();

  await new Promise((r) => setTimeout(r, 5));
  one.savePerson({ ...client, isSelf: true });
  const three = await browser.open();
  browser.userId = 'al';
  await three.hydrateAccount();
  await browser.quiet();
  one.storageEvent('obc_account_v1');
  await browser.quiet();
  assert.deepEqual(one.getLivePeople().filter((p) => p.isSelf).map((p) => p.name), ['Al']);
  assert.deepEqual(rows(db, 'al').filter((r) => r.is_self).map((r) => r.name), ['Al']);
});

test('two tabs that each chose a Me before the first sync end with one, the later', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.userId = 'al';
  browser.offline = (path) => path.startsWith('/api/sync');
  const one = await browser.open();
  const two = await browser.open();
  one.savePerson(al);
  await new Promise((r) => setTimeout(r, 5));
  two.savePerson(client);
  await browser.quiet();
  browser.offline = null;
  await one.hydrateAccount();
  await browser.quiet();
  assert.deepEqual(rows(db, 'al').map((r) => [r.name, r.is_self]), [['Al', 0], ['Cleo Client', 1]]);
  await two.hydrateAccount();
  await browser.quiet();
  for (const tab of [one, two]) assert.deepEqual(tab.getLivePeople().filter((p) => p.isSelf).map((p) => p.name), ['Cleo Client']);
});

test('a sync that ends after this tab moved to another account says nothing about that account', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.userId = 'al';
  const store = await browser.open();
  await browser.quiet();
  const running = store.syncPeopleWithServer();
  browser.userId = null;
  browser.storage.removeItem?.('obc_account_v1');
  store.storageEvent('obc_account_v1');
  assert.equal(store.getState().peopleRead, false);
  await running;
  await browser.quiet();
  assert.equal(store.getState().peopleRead, false, 'nobody’s people were read since');
});

test('a first sync does not take two people with unreadable birth details for one', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  const broken = (id) => ({ id, name: id, date: 'not a date', time: { certainty: 'unknown' }, updatedAt: '2026-01-01T00:00:00.000Z' });
  browser.storage.setItem('obc_people_v1', JSON.stringify([broken('here')]));
  browser.userId = 'al';
  const reply = { now: '', changes: [{ ...broken('there'), isSelf: false }] };
  const real = browser.fetch;
  browser.fetch = (path, init) => (path === '/api/sync' ? Promise.resolve(Response.json(reply)) : real(path, init));
  const store = await browser.open();
  assert.deepEqual(store.getLivePeople().map((p) => p.id).sort(), ['here', 'there']);
});

test('hiding a note from AI holds after a lost reply, though the same person signed out and in elsewhere since', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.userId = 'al';
  const one = await browser.open();
  one.savePerson(al);
  await browser.quiet();
  const real = browser.fetch;
  globalThis.fetch = async (path, init) => { // the account saves it, and the reply never arrives
    const res = await real(path, init);
    if (init?.method === 'POST' && path === '/api/notes') throw new TypeError('connection lost');
    return res;
  };
  const note = one.saveNote({ personId: 'p-al', title: 'Private', body: 'text', aiAccess: true });
  await browser.quiet();
  browser.offline = (path) => path.startsWith('/api/notes');
  one.saveNote({ ...one.getState().notes.find((n) => n.id === note.id), aiAccess: false });
  await browser.quiet();
  await db.prepare('UPDATE obc_notes SET updated_at = ? WHERE id = ?').bind(new Date(Date.now() + 60_000).toISOString(), note.id).run();
  const two = await browser.open({ hydrate: false });
  await two.signOut();
  one.storageEvent('obc_account_v1');
  await browser.quiet();
  const three = await browser.open({ hydrate: false });
  browser.userId = 'al';
  await three.hydrateAccount();
  await browser.quiet();
  browser.offline = null; // this tab hears of it before the other has read the notes
  one.storageEvent('obc_account_v1');
  await browser.quiet();
  assert.equal(one.getState().notes.find((n) => n.id === note.id).aiAccess, false);
});

// ---------- Cross-tab and unsaved-chart account isolation ----------

test('what is added while the account can’t be reached is that account’s, whoever signs in next', async () => {
  for (const [how, block] of [
    ['offline', { offline: () => true }],
    ['only /api/me fails', { offline: (path) => path === '/api/me' }],
    ['503', { outage: (path) => path === '/api/me' }],
    ['before /api/me answered', { hydrate: false }]
  ]) {
    const db = setup();
    const browser = makeBrowser(db);
    browser.userId = 'al';
    (await browser.open()).savePerson(al);
    await browser.quiet();

    browser.offline = block.offline ?? null;
    browser.outage = block.outage ?? null;
    let store = await browser.open({ hydrate: block.hydrate });
    const added = store.savePerson({ ...client, isSelf: false });
    store.saveNote({ body: 'about Cleo', personId: added.id });
    store.saveNote({ body: 'about nobody' });
    await browser.quiet();
    browser.offline = browser.outage = null;

    browser.userId = 'bea';
    store = await browser.open();
    await browser.quiet();
    assert.deepEqual([names(db, 'bea'), noteBodies(db, 'bea')], [[], []], `${how}: none of it reaches Bea`);
    assert.deepEqual(store.setAsideCount(), { people: 2, notes: 2 }, `${how}: it waits for Al`);

    browser.userId = 'al';
    await browser.open();
    await browser.quiet();
    assert.deepEqual([names(db, 'al'), noteBodies(db, 'al')], [['Al', 'Cleo Client'], ['about Cleo', 'about nobody']], `${how}: and Al gets it`);
  }
});

test('the next person’s first notes are hidden from AI, whatever the last account chose', async () => {
  for (const how of ['signed out, kept a copy', 'the sign-in ran out']) {
    const db = setup();
    const browser = makeBrowser(db);
    let store;
    if (how === 'the sign-in ran out') {
      browser.userId = 'al';
      store = await browser.open();
      store.updatePrefs({ newNotesVisibleToAi: true });
      await browser.quiet();
      browser.userId = null;
    } else store = await alLeaves(browser, { clear: false });
    store = await browser.open();
    assert.equal(store.getState().prefs.newNotesVisibleToAi, false, `${how}: the form’s box starts unticked`);
    const me = store.savePerson(bea);
    store.saveNote({ body: 'Bea’s first note', personId: me.id });
    browser.userId = 'bea';
    await browser.open();
    await browser.quiet();
    assert.deepEqual(db.raw.prepare("SELECT body, ai_access FROM obc_notes WHERE user_id = 'bea'").all().map((r) => ({ ...r })), [{ body: 'Bea’s first note', ai_access: 0 }], how);
    browser.userId = 'al';
    store = await browser.open();
    assert.equal(store.getState().prefs.newNotesVisibleToAi, true, `${how}: Al’s own choice is still his`);
  }
});

test('the Notebook’s box is unticked once the sign-in turns out to have ended', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.userId = 'al';
  (await browser.open()).updatePrefs({ newNotesVisibleToAi: true });
  await browser.quiet();
  browser.userId = null;
  const page = await browser.open({ hydrate: false });
  const { renderNotebookView } = await page.view('views/notebook.js');
  await withFakeDom(async ({ doc, body }) => {
    const host = doc.createElement('div');
    body.appendChild(host);
    renderNotebookView(host);
    const box = host.find((e) => e.getAttribute?.('id') === 'nb-ai-access');
    assert.equal(box.checked, true);
    await page.hydrateAccount();
    assert.equal(box.checked, false);
  });
});

/** Al's tab is open; Bea has signed in since on a page the app doesn't draw, so his tab wasn't told. */
async function staleTab() {
  const db = setup();
  const browser = makeBrowser(db);
  browser.userId = 'al';
  const page = await browser.open();
  page.savePerson(al);
  await browser.quiet();
  browser.userId = 'bea';
  return { db, browser, page, movedToBea: () => assert.equal(page.getState().auth.user.id, 'bea', 'the page follows') };
}
const count = (db, table, userId) => db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`).get(userId).n;
const settle = async (browser) => { for (let i = 0; i < 5; i++) { await new Promise((r) => setTimeout(r, 5)); await browser.quiet(); } };

test('a reading asked for in a tab of another account is not made in this one', async () => {
  const { db, browser, page, movedToBea } = await staleTab();
  const { openReadingSheet } = await page.view('views/readings.js');
  const { buildEnvelope } = await import('@natal/contract');
  const { rightNow } = buildEnvelope({ kind: 'timing', person: al, now: new Date().toISOString(), origin: 'https://natal.unforced.dev' }).data;
  const person = page.toContractPerson(page.getActivePerson());
  await withFakeDom(async ({ body }) => {
    browser.userId = 'al'; // opening the sheet reads the month's count
    openReadingSheet({ workflow: 'chapter_deep_dive', person, anchorId: rightNow.chapterId, anchorTitle: 'A chapter' });
    await settle(browser);
    browser.userId = 'bea';
    body.find((e) => e.tagName === 'BUTTON' && e.textContent === 'Generate reading').click();
    await settle(browser);
    assert.equal(count(db, 'obc_readings', 'bea'), 0);
    assert.match(body.textContent, /Another account is signed in/);
  });
  movedToBea();
});

test('nor is this account’s monthly count or its readings shown there', async () => {
  for (const [view, open] of [
    ['views/readings.js', ({ openReadingSheet }) => openReadingSheet({ workflow: 'chapter_deep_dive', person: null, anchorId: 'ch:x', anchorTitle: 'A chapter' })],
    ['views/notebook.js', ({ renderNotebookView }, host) => renderNotebookView(host)]
  ]) {
    const { browser, page, movedToBea } = await staleTab();
    const module = await page.view(view);
    await withFakeDom(async ({ doc, body }) => {
      const host = doc.createElement('div');
      body.appendChild(host);
      open(module, host);
      await settle(browser);
    });
    movedToBea();
  }
});

test('Ask in a tab of another account is refused too', async () => {
  const { db, browser, page, movedToBea } = await staleTab();
  const { buildAskPanel } = await page.view('views/readings.js');
  await withFakeDom(async ({ body }) => {
    const panel = buildAskPanel({ envelope: { kind: 'chart', data: { system: 'tropical' } }, person: page.getActivePerson() });
    body.appendChild(panel);
    panel.find((e) => e.tagName === 'INPUT').value = 'Where is my Sun?';
    panel.find((e) => e.tagName === 'FORM').dispatchEvent({ type: 'submit' });
    await settle(browser);
  });
  assert.equal(count(db, '"usage"', 'bea'), 0);
  movedToBea();
});

test('Download and Delete in a tab of another account do nothing, and the page follows', async () => {
  for (const what of ['download', 'delete']) {
    const { db, browser, page, movedToBea } = await staleTab();
    const { downloadMyData, askDeleteAccount } = await page.view('components/account-actions.js');
    await withFakeDom(async ({ body }) => {
      if (what === 'download') assert.equal(await downloadMyData(), false);
      else {
        askDeleteAccount({ onDone() {} });
        body.find((e) => e.dataset?.action === 'delete-account').click();
      }
      await settle(browser);
    });
    assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM "user"').get().n, 3, 'nobody is deleted');
    movedToBea();
  }
});

test('a Delete dialog opened for one account never deletes the next, even if it is still on screen', async () => {
  const { db, browser, page } = await staleTab();
  browser.userId = 'al';
  const { askDeleteAccount } = await page.view('components/account-actions.js');
  await withFakeDom(async ({ body }) => {
    askDeleteAccount({ onDone() {} });
    browser.userId = 'bea';
    await page.hydrateAccount();
    body.find((e) => e.dataset?.action === 'delete-account').click();
    await settle(browser);
  });
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM "user"').get().n, 3);
});

test('a browser from before accounts were remembered: a sample chart in common, or notes alone, is not the same person', async () => {
  const sample = { id: 'sample-ada', name: 'Sample', ...ada, aiAccess: false, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
  const note = { id: 'n-old', body: 'Al’s old note', personId: null, aiAccess: false, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', deletedAt: null };
  for (const people of [[sample, { ...sample, ...client, id: 'p-old' }], []]) {
    const db = setup();
    const other = makeBrowser(db);
    other.userId = 'bea';
    const there = await other.open();
    there.getState().people.push({ ...sample });
    there.savePerson(bea);
    await other.quiet();

    const browser = makeBrowser(db);
    browser.storage.setItem('obc_people_v1', JSON.stringify(people));
    browser.storage.setItem('obc_notes_v1', JSON.stringify([note]));
    browser.storage.setItem('obc_sync_cursor_v1', '2026-01-02T00:00:00.000Z');
    browser.userId = 'bea';
    const store = await browser.open();
    assert.ok(!names(db, 'bea').includes('Cleo Client'));
    assert.deepEqual(noteBodies(db, 'bea'), []);
    assert.deepEqual(store.setAsideCount(), { people: people.length ? 1 : 0, notes: 1 });
  }
});

test('unsaved Team members go with the account that added them', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.userId = 'al';
  const page = await browser.open();
  page.savePerson(al);
  await browser.quiet();
  const { addTeamMemberFromLink, renderTeamView } = await page.view('views/team.js');
  await withFakeDom(async ({ doc, body }) => {
    const host = doc.createElement('div');
    body.appendChild(host);
    addTeamMemberFromLink({ ...client, name: 'Unsaved Uma' });
    renderTeamView(host);
    assert.match(host.textContent, /Unsaved Uma/);
    await page.signOut({ clear: true });
    renderTeamView(host);
    assert.doesNotMatch(host.textContent, /Unsaved Uma/);
  });
});

test('a shared chart, bond or team link stays open when the page finds another account signed in', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  browser.userId = 'al';
  (await browser.open()).savePerson(al);
  await browser.quiet();
  browser.userId = 'bea';
  const page = await browser.open({ hydrate: false });
  const { addTeamMemberFromLink, renderTeamView } = await page.view('views/team.js');
  addTeamMemberFromLink({ ...client, name: 'Linked Lou' });
  page.setEphemeralPerson({ ...client, id: null, name: 'Linked Lou' });
  page.getState().bondEphemeral = { a: client, b: bea, context: 'friend' };
  await page.hydrateAccount();
  await browser.quiet();
  assert.equal(page.setAsideCount().people, 1);
  assert.equal(page.getActivePerson().name, 'Linked Lou');
  assert.equal(page.getState().bondEphemeral?.b.name, 'Bea');
  await withFakeDom(async ({ doc, body }) => {
    const host = doc.createElement('div');
    body.appendChild(host);
    renderTeamView(host);
    assert.match(host.textContent, /Linked Lou/);
  });
});

test('unsaved Team members stay when the person signs in from another tab, and go when it clears the browser', async () => {
  const db = setup();
  const browser = makeBrowser(db);
  const page = await browser.open();
  const { addTeamMemberFromLink, renderTeamView } = await page.view('views/team.js');
  const team = () => withFakeDom(async ({ doc, body }) => {
    const host = doc.createElement('div');
    body.appendChild(host);
    renderTeamView(host);
    return host.textContent;
  });
  addTeamMemberFromLink({ ...client, name: 'Typed Tia' });
  browser.userId = 'al';
  const other = await browser.open();
  page.storageEvent('obc_account_v1');
  await browser.quiet();
  assert.equal(page.getState().auth.user.id, 'al');
  assert.match(await team(), /Typed Tia/);
  await other.signOut({ clear: true });
  page.storageEvent('obc_account_v1');
  await browser.quiet();
  assert.doesNotMatch(await team(), /Typed Tia/);
});

test('Ask in a tab that can’t reach its account is not counted on the next one', async () => {
  const { db, browser } = await staleTab();
  browser.userId = 'al';
  browser.offline = (path) => path === '/api/me';
  const page = await browser.open();
  browser.userId = 'bea';
  const { buildAskPanel } = await page.view('views/readings.js');
  await withFakeDom(async ({ body }) => {
    const panel = buildAskPanel({ envelope: { kind: 'chart', data: { system: 'tropical' } }, person: page.getActivePerson() });
    body.appendChild(panel);
    panel.find((e) => e.tagName === 'INPUT').value = 'Where is my Sun?';
    panel.find((e) => e.tagName === 'FORM').dispatchEvent({ type: 'submit' });
    await settle(browser);
    assert.match(body.textContent, /Another account is signed in/);
  });
  assert.equal(count(db, '"usage"', 'bea'), 0);
});

test('what is open unsaved is whose page it was: a visitor’s stays through a sign-in, an account’s goes with it', async () => {
  const link = { ...client, id: null, name: 'Linked Lou' };
  const open = (page) => {
    page.setEphemeralPerson(link);
    page.getState().teamUnsaved = [{ id: 'tmp-1', person: link }];
  };
  const kept = (page) => [page.getState().ephemeralPerson?.name ?? null, page.getState().teamUnsaved.length];
  const alCopy = async (signedOut) => {
    const db = setup();
    const browser = makeBrowser(db);
    browser.userId = 'al';
    const page = await browser.open();
    page.savePerson(al);
    await browser.quiet();
    if (signedOut) await page.signOut();
    return { browser, page };
  };

  { // Bea opens a link where Al kept a copy, then signs in from her email, in another tab
    const { browser } = await alCopy(true);
    const page = await browser.open();
    open(page);
    browser.userId = 'bea';
    await browser.open();
    page.storageEvent('obc_account_v1');
    await browser.quiet();
    assert.deepEqual(kept(page), ['Linked Lou', 1], 'signed in from another tab');
  }
  { // two tabs load together; the other one hears first that this is Bea
    const { browser } = await alCopy(false);
    const page = await browser.open({ hydrate: false });
    open(page);
    browser.userId = 'bea';
    await browser.open();
    page.storageEvent('obc_account_v1');
    await browser.quiet();
    assert.deepEqual(kept(page), ['Linked Lou', 1], 'another tab knew first');
  }
  { // the first try gets a 503, the next one finds Bea
    const { browser } = await alCopy(false);
    browser.userId = 'bea';
    browser.outage = (path) => path === '/api/me';
    const page = await browser.open({ hydrate: false });
    open(page);
    await page.hydrateAccount();
    browser.outage = null;
    await page.hydrateAccount();
    await browser.quiet();
    assert.deepEqual([page.setAsideCount().people, ...kept(page)], [1, 'Linked Lou', 1], 'after an outage');
  }
  { // Clear means clear, also before the account has answered
    const { browser } = await alCopy(false);
    const page = await browser.open({ hydrate: false });
    open(page);
    page.clearBrowser();
    assert.deepEqual(kept(page), [null, 0], 'cleared');
  }
  { // signed out, and cleared from another tab
    const { browser, page } = await alCopy(true);
    open(page);
    (await browser.open()).clearBrowser();
    page.storageEvent('obc_account_v1');
    assert.deepEqual(kept(page), [null, 0], 'cleared from another tab');
  }
  { // typed into Team by Al while his account can't be reached
    const { browser } = await alCopy(false);
    browser.offline = (path) => path === '/api/me';
    const page = await browser.open();
    page.addUnsavedMember({ id: 'tmp-1', person: link });
    browser.offline = null;
    browser.userId = 'bea';
    await page.hydrateAccount();
    await browser.quiet();
    assert.deepEqual(kept(page), [null, 0], 'typed during an outage');
  }
  { // the same for a pair put together on Connections
    const { browser } = await alCopy(false);
    browser.offline = (path) => path === '/api/me';
    const page = await browser.open();
    page.setBondEphemeral({ a: al, b: client, context: 'friend' });
    browser.offline = null;
    browser.userId = 'bea';
    await page.hydrateAccount();
    await browser.quiet();
    assert.equal(page.getState().bondEphemeral, null, 'a pair made during an outage');
  }
  { // the sign-in ran out while a shared chart was open: it goes, and the page is drawn again
    const { browser, page } = await alCopy(false);
    open(page);
    const { era } = page.getState();
    browser.userId = null;
    await page.hydrateAccount();
    assert.deepEqual([...kept(page), page.getState().era > era], [null, 0, true], 'the sign-in ran out');
  }
  { // a link opened in a browser from before accounts were remembered
    const { browser } = await alCopy(false);
    browser.storage.removeItem('obc_account_v1');
    browser.userId = 'bea';
    const page = await browser.open({ hydrate: false });
    open(page);
    await page.hydrateAccount();
    await browser.quiet();
    assert.deepEqual([page.setAsideCount().people, ...kept(page)], [1, 'Linked Lou', 1], 'an old browser');
    assert.equal(page.getState().accountRead, page.getState().era, 'and the page knows Bea’s charts are here');
  }
  for (const how of ['signs out here', 'signs out in another tab', 'is followed by Bea', 'is found signed out, then followed by Bea']) {
    const { browser, page } = await alCopy(false);
    open(page);
    if (how.startsWith('is found')) {
      browser.userId = null;
      await page.hydrateAccount();
      browser.userId = 'bea';
      await browser.open();
      page.storageEvent('obc_account_v1');
    } else
    if (how === 'signs out here') await page.signOut();
    else if (how === 'signs out in another tab') {
      await (await browser.open()).signOut();
      page.storageEvent('obc_account_v1');
    } else {
      browser.userId = 'bea';
      await page.hydrateAccount();
    }
    await browser.quiet();
    assert.deepEqual(kept(page), [null, 0], `Al ${how}`);
  }
});

test('a page is only told an account’s charts are here when they are', async () => {
  const { browser, page } = await staleTab();
  browser.outage = (path) => path === '/api/sync';
  await page.hydrateAccount();
  assert.equal(page.getState().auth.user.id, 'bea');
  assert.notEqual(page.getState().accountRead, page.getState().era);
  browser.outage = null;
  await page.hydrateAccount();
  assert.equal(page.getState().accountRead, page.getState().era);
});
