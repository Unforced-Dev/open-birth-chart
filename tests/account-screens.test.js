/**
 * Account screens: Connect says where you stand and never "none connected" when it doesn't know; the
 * stop on the way to connecting takes only a plain id; People marks Me and undoes Remove; a first
 * calendar address names its person; signing in comes back to a path on this site only.
 */
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { withFakeDom } from './helpers/fake-dom.js';

registerHooks({
  resolve(specifier, context, next) {
    return specifier.endsWith('.css') ? { shortCircuit: true, url: 'data:text/javascript,export default "";' } : next(specifier, context);
  }
});
const { getState, getLivePeople, savePerson, deletePerson, setBondPair, updatePrefs } = await import('../app/src/lib/store.js');
const { renderConnectView } = await import('../app/src/views/connect.js');
const { finishId, renderConnectFinish } = await import('../app/src/views/connect-finish.js');
const { renderPeopleView } = await import('../app/src/views/people.js');
const { buildNowHome, createCalendarFeedCard } = await import('../app/src/views/now-home.js');
const { setToastHost } = await import('../app/src/lib/dom.js');
const { returnPath } = await import('../app/src/components/sign-in-form.js');

const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });
const tick = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const place = { iana: 'America/New_York', utcOffset: -4, lat: 40.7128, lon: -74.006, place: 'New York' };
const ada = { name: 'Ada', date: '1990-06-15', time: { certainty: 'exact', time: '14:30' }, ...place };
const ravi = { name: 'Ravi', date: '1988-11-02', time: { certainty: 'unknown' }, ...place };
const by = (root, key, value) => root.find((e) => e.dataset?.[key] === value);
const text = (n) => n?.textContent.replace(/\s+/g, ' ').trim() ?? '';
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const signedOut = { ...getState().auth, loaded: true, authenticated: false, unreachable: false, offline: false, user: null };
const auth = (patch) => { getState().auth = { ...signedOut, ...patch }; };
const asAda = { authenticated: true, user: { id: 'u-ada', email: 'ada@example.test' } };

beforeEach(() => {
  const s = getState();
  s.people = [];
  s.notes = [];
  s.activePersonId = null;
  s.syncFailed = false;
  s.peopleRead = true;
  auth({});
  globalThis.fetch = async () => reply({ error: 'offline' }, 503);
});

test('Connect says where you stand, with at most one thing to press', async () => {
  await withFakeDom(async ({ doc, body }) => {
    const host = doc.createElement('div');
    body.appendChild(host);
    const toasts = doc.createElement('div');
    body.appendChild(toasts);
    setToastHost(toasts);
    renderConnectView(host);
    const status = () => text(by(host, 'role', 'connect-status'));
    assert.match(status(), /^First, enter your birth details/);
    assert.match(text(host), /Stays connected for 6 months; reconnect any time\./);
    auth(asAda);
    getState().syncFailed = true;
    updatePrefs({});
    assert.equal(status(), '', 'an account that couldn’t be read may well have a chart');
    const here = savePerson(ada);
    updatePrefs({});
    assert.equal(status(), 'Not saved to your account yet.Try again');
    const retry = by(host, 'action', 'retry-connect-sync');
    retry.click();
    await tick();
    assert.equal(retry.disabled, false, 'it can be pressed again');
    assert.match(text(toasts), /Couldn’t save just now\. Try again\./);
    deletePerson(here.id);
    getState().syncFailed = false;
    auth({});
    const me = savePerson(ada);
    assert.equal(status(), 'Ada’s chart is in this browser. You’ll sign in when your AI asks.');
    auth(asAda);
    updatePrefs({});
    assert.match(status(), /^Your chart is hidden from AI\./);
    by(host, 'action', 'let-ai-see-me').click();
    assert.equal(getLivePeople()[0].aiAccess, true);
    assert.equal(status(), 'Ready. Your AI can see Ada’s chart.');
    savePerson({ ...getLivePeople()[0], id: me.id, isSelf: false });
    assert.match(status(), /^None of your charts is marked as you\./);
    await tick();
  });
});

test('Connect: a list that can’t be read says so and tries again; an AI is listed with its date', async () => {
  await withFakeDom(async ({ doc, body }) => {
    auth(asAda);
    const host = doc.createElement('div');
    const toasts = doc.createElement('div');
    body.appendChild(host);
    body.appendChild(toasts);
    setToastHost(toasts);
    renderConnectView(host);
    await tick();
    assert.match(text(host), /Can’t load your connected AIs right now\./);
    assert.doesNotMatch(text(host), /No AI is connected yet/);
    globalThis.fetch = async (_url, init) => (init?.method === 'DELETE' ? reply({ ok: true })
      : reply({ grants: [{ id: 'g1', clientId: 'c', clientName: 'Claude', scope: ['charts:read'], createdAt: Date.UTC(2026, 11, 20, 18) / 1000 }] }));
    by(host, 'action', 'retry-grants').click();
    await tick();
    assert.match(text(by(host, 'role', 'connected-ai')), /Claude.*reads charts · Connected Dec 20, 2026/);
    by(host, 'role', 'connected-ai').find((e) => e.tagName === 'BUTTON').click();
    await tick();
    assert.match(text(body), /Remove it in Claude too, or it will keep asking you to sign in\./);
  });
});

test('the stop on the way to connecting takes only a plain id, saves the chart, then goes back', async () => {
  const id = 'a'.repeat(32);
  assert.equal(finishId(new URLSearchParams({ finish: id })), id);
  for (const bad of ['', 'short', `${id}&finish=1`, '//evil.example/aaaaaaaaaaaaaaaa', `${id}/../x`, 'a'.repeat(65)]) {
    assert.equal(finishId(new URLSearchParams({ finish: bad })), null, bad);
  }
  await withFakeDom(async ({ doc, body }) => {
    const host = doc.createElement('div');
    body.appendChild(host);
    const went = [];
    const leave = (url) => went.push(url);
    renderConnectFinish(host, id, { leave });
    await tick();
    assert.deepEqual(went, [`/authorize?pending=${id}`], 'signed out: the AI’s own sign-in page');

    savePerson(ada);
    auth(asAda);
    renderConnectFinish(host, id, { leave });
    await tick();
    assert.equal(went.length, 1, 'a chart that could not be saved is not left behind silently');
    assert.match(text(host), /We couldn’t save your chart just now\./);
    by(host, 'action', 'finish-without').click();
    assert.equal(went[1], `/authorize?pending=${id}&finish=1`);
  });
});

test('People: only Me says Me, anyone can be marked, Remove can be undone', async () => {
  await withFakeDom(async ({ doc, body }) => {
    const host = doc.createElement('div');
    body.appendChild(host);
    host.querySelector = () => host; // "still on screen?", which the fake DOM can't answer
    const toasts = doc.createElement('div');
    body.appendChild(toasts);
    setToastHost(toasts);
    const me = savePerson(ada);
    const other = savePerson({ ...ravi, relationship: 'friend' });
    savePerson({ ...getLivePeople().find((p) => p.id === me.id), isSelf: false });
    renderPeopleView(host);
    const card = (id) => host.find((e) => e.dataset?.personId === id);
    assert.equal(by(host, 'role', 'me-badge'), null);
    by(card(other.id), 'action', 'this-is-me').click();
    assert.deepEqual(getLivePeople().filter((p) => p.isSelf).map((p) => p.name), ['Ravi']);
    assert.match(text(card(other.id)), /Me.*Let my AI see my chart/);
    assert.ok(by(card(me.id), 'action', 'this-is-me'), 'a card that says nothing of who they are can still be chosen');

    by(card(other.id), 'action', 'remove-person').click();
    assert.deepEqual(getLivePeople().map((p) => p.name), ['Ada']);
    by(toasts, 'action', 'toast-action').click();
    assert.deepEqual(getLivePeople().find((p) => p.id === other.id).isSelf, true);
    assert.ok(card(other.id), 'the card is back');
  });
});

test('a pair opened from a card, a chart or a note keeps how the two are saved as related', () => {
  const me = savePerson({ ...ada, isSelf: true });
  const partner = savePerson({ ...ravi, relationship: 'partner', isSelf: false });
  setBondPair({ aId: null, bId: null, context: 'friend' });
  setBondPair({ aId: partner.id, bId: me.id });
  assert.equal(getState().bondPair.context, 'romantic');
  setBondPair({ aId: partner.id, bId: me.id, context: 'family' });
  assert.equal(getState().bondPair.context, 'family', 'a choice made on the page stands');
});

test('Settings names the person of an address made a moment ago', async () => {
  await withFakeDom(async ({ doc, body }) => {
    const me = savePerson(ada);
    auth(asAda);
    globalThis.fetch = async (_url, init) => (init?.method === 'POST'
      ? reply({ token: 't', feedUrl: 'http://x.test/api/timing.ics?token=t', webcalUrl: 'webcal://x.test', createdAt: '2026-12-24T10:00:00.000Z', personId: me.id }, 201)
      : reply({ feeds: [] }));
    const now = buildNowHome({ items: [], visit: { kind: 'first' }, question: null, quiet: null, subscribeUrl: 'http://x.test/a', downloadUrl: 'http://x.test/b', onOpenChapter() {} });
    body.appendChild(now.root);
    doc.activeElement = now.root; // focus is elsewhere, so a repaint leaves it alone
    await tick();
    by(now.root, 'action', 'cal-token-create').click();
    await tick();
    globalThis.fetch = () => new Promise(() => {}); // Settings opens before the list is read again
    const { root } = createCalendarFeedCard();
    body.appendChild(root);
    assert.match(text(root), /Ada/, text(now.root));
    assert.equal(text(root.find((e) => e.tagName === 'STRONG')), 'Ada');
    now.destroy();
  });
});

test('signing in comes back to a plain path on this site, or the chart', () => {
  assert.equal(returnPath('/connect'), '/connect');
  for (const bad of ['//evil', '//evil.example', 'https://evil.example', '/\\evil.example', '/chart?d=1990-06-15', '/settings', null, 'javascript:alert(1)']) {
    assert.equal(returnPath(bad), '/chart', String(bad));
  }
});
