/**
 * Connect & OAuth server flow over the whole Worker: real sign-in, real permission
 * page, real tokens, real tool calls. Mail and KV are stand-ins.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    return specifier === 'cloudflare:workers'
      ? { shortCircuit: true, url: 'data:text/javascript,export class WorkerEntrypoint {}' }
      : next(specifier, context);
  }
});
const { makeWorker, consentForm, ORIGIN } = await import('./helpers/worker.js');

const stamp = (ms = 0) => new Date(Date.now() + ms).toISOString();
const wire = (id, name, extra = {}) => ({
  id, name, birthDate: '1990-06-15', birthTime: '14:30', time: { certainty: 'exact' }, isSelf: false, aiAccess: false,
  location: { lat: 40.7128, lon: -74.006, iana: 'America/New_York', timezone: -4, name: 'New York' }, updatedAt: stamp(), ...extra
});
const save = async (b, ...people) => (await b.json('/api/sync', 'POST', { changes: people })).json();
const person = (w, id) => ({ ...w.db.raw.prepare('SELECT p.ai_access, p.updated_at, m.is_self FROM people p JOIN obc_person_meta m ON m.person_id = p.id AND m.user_id = p.user_id WHERE p.id = ?').get(id) });

test('sent here by an AI with no chart on the account: through the app once, then the permission page', async () => {
  const w = await makeWorker();
  const b = w.browser();
  const claude = await w.ai();
  const link = await b.askForLink('ada@example.test', { callbackURL: '/authorize', oauthQuery: claude.query() });
  const back = await link.follow();
  assert.match(back, /\/authorize\?pending=[a-f0-9]{32}$/);
  const id = new URL(back, ORIGIN).searchParams.get('pending');

  const first = await b.go(back);
  assert.equal(first.status, 302);
  assert.equal(first.headers.get('location'), `${ORIGIN}/connect?finish=${id}`, 'only the short id travels');

  // The app saved the chart and sends them back.
  await save(b, wire('p-ada', 'Ada', { isSelf: true }));
  const page = await (await b.go(`/authorize?pending=${id}&finish=1`)).text();
  assert.match(page, /See my chart: <strong>Ada · Jun 15, 1990<\/strong>/);

  // Still none (they chose to go on without one): no second trip.
  const c = w.browser();
  await c.signIn('no-chart@example.test');
  const again = await c.go(`/authorize?pending=${id}&finish=1`);
  assert.equal(again.status, 200);
  assert.match(await again.text(), /You haven’t added your chart yet/);

  // Signed in already when the AI sends them: the same trip.
  const direct = await c.go(`/authorize${claude.query()}`);
  assert.match(direct.headers.get('location'), /\/connect\?finish=[a-f0-9]{32}$/);
  // An AI that only wants notes needs no chart.
  assert.equal((await c.go(`/authorize${claude.query('notes:read')}`)).status, 200);
});

test('Connect turns on the chart the page named, and nobody else; the AI can then read it', async () => {
  const w = await makeWorker();
  const b = w.browser();
  await b.signIn('ada@example.test');
  await save(b, wire('p-ada', 'Ada', { isSelf: true }), wire('p-nia', 'Nia', { birthDate: '1985-01-02' }));
  const before = person(w, 'p-ada');
  const claude = await w.ai();
  const page = await (await b.go(`/authorize${claude.query()}`)).text();
  assert.match(page, /every AI you connect/);
  assert.equal(person(w, 'p-ada').ai_access, 0, 'looking at the page changes nothing');

  const done = await b.form('/authorize', consentForm(page));
  assert.equal(done.status, 302);
  assert.equal(person(w, 'p-ada').ai_access, 1);
  assert.ok(person(w, 'p-ada').updated_at > before.updated_at, 'stamped, so other devices take it');
  assert.equal(person(w, 'p-nia').ai_access, 0);
  const call = await claude.connect(done.headers.get('location'));
  assert.equal((await call('get_my_context')).data.me.name ?? (await call('get_my_context')).data.me.person?.name, 'Ada');
  const people = (await call('list_saved_people')).data;
  assert.deepEqual([people.people.map((p) => p.name), people.hiddenCount], [['Ada'], 1]);
});

test('unticked, the switch stays as it is, on or off; and only today’s Me can be turned on', async () => {
  const w = await makeWorker();
  const b = w.browser();
  await b.signIn('ada@example.test');
  await save(b, wire('p-ada', 'Ada', { isSelf: true }), wire('p-nia', 'Nia'));
  const claude = await w.ai();
  const page = await (await b.go(`/authorize${claude.query()}`)).text();
  const without = consentForm(page).filter(([k, v]) => !(k === 'scope' && v === 'charts:read'));
  assert.equal((await b.form('/authorize', without)).status, 302);
  assert.equal(person(w, 'p-ada').ai_access, 0);
  w.db.raw.exec("UPDATE people SET ai_access = 1 WHERE id = 'p-ada'");
  assert.equal((await b.form('/authorize', without)).status, 302);
  assert.equal(person(w, 'p-ada').ai_access, 1, 'another AI may be using it');

  // A form naming someone who isn't Me gets the page again, with who is.
  const forged = await b.form('/authorize', consentForm(page).map(([k, v]) => (k === 'me' ? [k, 'p-nia'] : [k, v])));
  assert.equal(forged.status, 200);
  assert.match(await forged.text(), /Ada · Jun 15, 1990/);
  assert.equal(person(w, 'p-nia').ai_access, 0);
});

test('a page drawn for one account never connects another one that signed in since', async () => {
  const w = await makeWorker();
  const b = w.browser();
  await b.signIn('ada@example.test');
  await save(b, wire('p-ada', 'Ada', { isSelf: true }));
  const claude = await w.ai();
  const form = consentForm(await (await b.go(`/authorize${claude.query()}`)).text());
  await b.signIn('bo@example.test');
  for (const fields of [form, form.filter(([k, v]) => !(k === 'scope' && v.startsWith('charts'))).concat([['scope', 'notes:read']]), form.filter(([k]) => k !== 'account')]) {
    const res = await b.form('/authorize', fields);
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), `http://localhost:8787/authorize${claude.query()}`, 'the page again, for Bo');
  }
  assert.deepEqual((await (await b.go('/api/oauth/grants')).json()).grants, []);
});

test('Cancel goes back to the AI as declined, connects nothing and changes nothing', async () => {
  const w = await makeWorker();
  const b = w.browser();
  await b.signIn('ada@example.test');
  await save(b, wire('p-ada', 'Ada', { isSelf: true }));
  const claude = await w.ai();
  const page = await (await b.go(`/authorize${claude.query()}`)).text();
  const res = await b.form('/authorize', [...consentForm(page), ['decision', 'cancel']]);
  const to = new URL(res.headers.get('location'));
  assert.equal(to.origin + to.pathname, 'https://claude.ai/api/mcp/auth_callback');
  assert.deepEqual([to.searchParams.get('error'), to.searchParams.get('state'), to.searchParams.get('code')], ['access_denied', 'st4te', null]);
  assert.equal(person(w, 'p-ada').ai_access, 0);
  assert.deepEqual((await (await b.go('/api/oauth/grants')).json()).grants, []);
  // The address it returns to is the AI's registered one, never one the form asks for.
  const qs = claude.query().replace(encodeURIComponent('https://claude.ai/api/mcp/auth_callback'), encodeURIComponent('https://evil.test/cb'));
  const evil = await b.form('/authorize', { qs, decision: 'cancel' });
  assert.equal(evil.headers.get('location'), null);
});

test('signed out while deciding, or a used link: the sign-in page again, saying why', async () => {
  const w = await makeWorker();
  const b = w.browser();
  const claude = await w.ai();
  const link = await b.askForLink('ada@example.test', { callbackURL: '/authorize', oauthQuery: claude.query() });
  const good = await link.follow();
  b.jar.clear();
  const used = await link.follow();
  assert.match(used, /error=INVALID_TOKEN/);
  assert.match(await (await b.go(used)).text(), /That sign-in link has expired or was already used/);
  assert.doesNotMatch(await (await b.go(good)).text(), /expired or was already used/);

  const posted = await (await b.form('/authorize', { qs: claude.query(), scope: 'charts:read' })).text();
  assert.match(posted, /You were signed out\. Sign in to finish connecting\./);
  assert.match(posted, /id="email"/);
  const bare = await (await b.go('/authorize')).text();
  assert.match(bare, /<a href="\/connect">/);
  assert.doesNotMatch(bare, /muted">/, 'no technical detail');
});

test('an email that could not be sent is reported, and says nothing about the account', async () => {
  const mail = { fail: true, sent: [] };
  const w = await makeWorker({
    LOCAL_TEST_MODE: undefined,
    SEND_EMAIL: { async send(m) { if (mail.fail) throw new Error('domain not verified for ada@example.test'); mail.sent.push(m); } }
  });
  const ask = () => w.send('https://natal.unforced.dev/api/auth/sign-in/magic-link', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://natal.unforced.dev' }, body: JSON.stringify({ email: 'ada@example.test', callbackURL: '/chart' })
  });
  const res = await ask();
  assert.equal(res.status, 503);
  assert.doesNotMatch(await res.text(), /ada@|verified/);
  mail.fail = false;
  assert.equal((await ask()).status, 200);
  assert.match(mail.sent[0].text, /works once, for 15 minutes/);
});

test('the AI is told which it is: hidden, nobody marked, or nothing saved; and can’t save a second Me', async () => {
  const w = await makeWorker();
  const b = w.browser();
  await b.signIn('ada@example.test');
  const claude = await w.ai();
  const page = await (await b.go(`/authorize?pending=${new URL((await b.go(`/authorize${claude.query()}`)).headers.get('location')).searchParams.get('finish')}&finish=1`)).text();
  const call = await claude.connect((await b.form('/authorize', consentForm(page))).headers.get('location'));
  const birth = { birthDate: '1990-06-15', birthTime: '14:30', utcOffset: -4, lat: 40.7, lon: -74 };

  const none = (await call('get_my_context')).data.me;
  assert.deepEqual([none.needsSelf, none.reason], [true, 'no_chart']);
  assert.match(none.tellUser, /Your account has no chart yet/);

  await save(b, wire('p-nia', 'Nia'));
  const unmarked = (await call('get_my_context')).data.me;
  assert.equal(unmarked.reason, 'not_marked');
  assert.match(unmarked.tellUser, /choose “This is me” on yours/);

  await save(b, wire('p-ada', 'Ada', { isSelf: true }));
  const hidden = (await call('get_my_context')).data.me;
  assert.equal(hidden.reason, 'hidden');
  assert.match(hidden.tellUser, /saved but hidden from AI/);
  assert.equal(hidden.url, `${ORIGIN}/people`);
  assert.match(hidden.forYou, /Do not save a new chart/);
  assert.doesNotMatch(JSON.stringify(hidden), /Ada|1990/, 'nor whose it is');
  const profile = await call('get_profile');
  assert.ok(profile.isError);
  assert.match(profile.text, /saved but hidden from AI/);

  const second = await call('save_person', { name: 'Ada', birth, isSelf: true });
  assert.ok(second.isError);
  assert.match(second.text, /Nothing was saved\. Your chart is saved but hidden/);
  assert.equal(w.db.raw.prepare("SELECT COUNT(*) AS n FROM people WHERE name = 'Ada'").get().n, 1);
  assert.equal(person(w, 'p-ada').is_self, 1);
  assert.ok(!(await call('save_person', { name: 'Bo', birth })).isError, 'other people can still be saved');
});

test('a page still open on an earlier account is refused, on every account route', async () => {
  const w = await makeWorker();
  const b = w.browser();
  await b.signIn('bea@example.test');
  const mine = (await (await b.go('/api/me')).json()).user.id;
  for (const [method, path] of [['POST', '/api/sync'], ['GET', '/api/notes'], ['PUT', '/api/preferences'], ['DELETE', '/api/account']]) {
    const init = { method, headers: { 'content-type': 'application/json', 'x-obc-account': 'someone-else' }, ...(method === 'GET' ? {} : { body: '{"changes":[]}' }) };
    assert.equal((await b.go(path, init)).status, 412, path);
  }
  assert.equal((await b.json('/api/sync', 'POST', { changes: [] }, { 'x-obc-account': mine })).status, 200);
});

test('deleting a person revokes their calendar address for good', async () => {
  const w = await makeWorker();
  const b = w.browser();
  await b.signIn('ada@example.test');
  await save(b, wire('p-ada', 'Ada', { isSelf: true }), wire('p-nia', 'Nia'));
  const feed = async (personId) => new URL((await (await b.json('/api/v1/calendar-token', 'POST', { personId })).json()).feedUrl);
  const [ada, nia] = [await feed('p-ada'), await feed('p-nia')];
  const open = async (u) => (await w.send(u.pathname + u.search)).status;
  assert.deepEqual([await open(ada), await open(nia)], [200, 200]);
  const t = stamp(5);
  await save(b, { id: 'p-nia', updatedAt: t, deletedAt: t });
  await save(b, wire('p-nia', 'Nia', { updatedAt: stamp(60_000) })); // put back, say with Undo
  assert.deepEqual([await open(ada), await open(nia)], [200, 404]);
});

// ---------------------------------------------------------------------------
// Fix 8: delete account, download my data
// ---------------------------------------------------------------------------

test('delete account: needs a fresh sign-in, then leaves no row and no connected AI, and touches nobody else', async () => {
  const w = await makeWorker();
  const b = w.browser();
  await b.signIn('ada@example.test');
  const { user } = await (await b.go('/api/me')).json();
  await save(b, wire('p-ada', 'Ada', { isSelf: true }));
  await b.json('/api/notes', 'POST', { id: 'n1', body: 'private words', personId: 'p-ada' });
  await b.json('/api/preferences', 'PUT', { gkDisplay: 'numbers' });
  await b.json('/api/v1/calendar-token', 'POST', {});
  const claude = await w.ai();
  const page = await (await b.go(`/authorize${claude.query()}`)).text();
  const call = await claude.connect((await b.form('/authorize', consentForm(page))).headers.get('location'));
  assert.equal((await call('get_my_context')).status, 200);

  const c = w.browser();
  await c.signIn('bea@example.test');
  await save(c, wire('p-bea', 'Bea', { isSelf: true }));

  const copy = await (await b.go('/api/account')).json();
  assert.equal(copy.account.email, 'ada@example.test');
  assert.deepEqual([copy.people[0].name, copy.people[0].birthTime, copy.notes[0].text, copy.connectedAIs[0].name], ['Ada', '14:30', 'private words', 'Claude']);
  assert.doesNotMatch(JSON.stringify(copy), /Bea/);

  w.db.raw.prepare('UPDATE session SET createdAt = ? WHERE userId = ?').run(stamp(-16 * 60_000), user.id);
  const old = await b.go('/api/account', { method: 'DELETE' });
  assert.equal(old.status, 403);
  assert.equal((await old.json()).error, 'sign_in_again');
  assert.equal(person(w, 'p-ada').is_self, 1, 'nothing deleted yet');
  assert.equal((await b.go('/api/account', { method: 'DELETE', headers: { origin: 'https://evil.test' } })).status, 403);

  await b.signIn('ada@example.test');
  await b.askForLink('ada@example.test'); // a link asked for and never used
  assert.deepEqual(await (await b.go('/api/account', { method: 'DELETE' })).json(), { deleted: true });

  // Every table, so one added later without a tie to the user is caught here.
  for (const { name } of w.db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
    const left = w.db.raw.prepare(`SELECT * FROM "${name}"`).all().filter((r) => Object.values(r).some((v) => typeof v === 'string' && (v.includes(user.id) || v.includes('ada@example.test'))));
    assert.deepEqual(left, [], name);
  }
  assert.deepEqual([...w.env.OAUTH_KV.map.keys()].filter((k) => k.includes(user.id)), []);
  assert.equal((await call('get_my_context')).status, 401, 'the AI is cut off');
  assert.equal((await (await b.go('/api/me')).json()).authenticated, false);
  assert.equal(person(w, 'p-bea').is_self, 1);
});

test('delete account: when an AI can’t be disconnected, nothing is deleted and trying again works', async () => {
  const w = await makeWorker();
  const b = w.browser();
  await b.signIn('ada@example.test');
  await save(b, wire('p-ada', 'Ada', { isSelf: true }));
  const claude = await w.ai();
  const page = await (await b.go(`/authorize${claude.query()}`)).text();
  await b.form('/authorize', consentForm(page));
  const real = w.env.OAUTH_KV.delete;
  w.env.OAUTH_KV.delete = async () => { throw new Error('kv down'); };
  assert.equal((await b.go('/api/account', { method: 'DELETE' })).status, 503);
  assert.equal(person(w, 'p-ada').is_self, 1);
  w.env.OAUTH_KV.delete = real;
  assert.equal((await b.go('/api/account', { method: 'DELETE' })).status, 200);
});

test('an AI in regular use stays connected for the 6 months Connect promises, and can connect again after', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const w = await makeWorker();
  const b = w.browser();
  await b.signIn('ada@example.test');
  await save(b, wire('p-ada', 'Ada', { isSelf: true }));
  const claude = await w.ai();
  const approve = async () => {
    const page = await b.go(`/authorize${claude.query()}`);
    return claude.connect((await b.form('/authorize', consentForm(await page.text()))).headers.get('location'));
  };
  const call = await approve();
  let day = 0;
  const on = (next) => { t.mock.timers.tick((next - day) * 86_400_000); day = next; };
  for (const next of [31, 95, 179]) { // past the library's 30 days for a connection and 90 for an app
    on(next);
    assert.equal(await call.renew(), null, `day ${next}`);
    assert.equal((await call('list_saved_people')).status, 200, `day ${next}`);
  }
  on(181);
  assert.equal(await call.renew(), 'invalid_grant');
  assert.equal((await call('list_saved_people')).status, 401);
  // The AI still knows its registration, so connecting again is the same page as the first time.
  on(300);
  await b.signIn('ada@example.test');
  const again = await approve();
  for (const next of [366, 479]) { // past a year from registering: connecting kept the registration
    on(next);
    assert.equal(await again.renew(), null, `day ${next}`);
    assert.equal((await again('list_saved_people')).status, 200, `day ${next}`);
  }
});
