/**
 * Regression tests for sync, reading sheet outage, and link re-entry edge cases.
 * - Settings shows the digest as the account has it, and can't save a guessed "Off".
 * - Editing Me or a followed person's birth replans the digest on the new chart.
 * - A chapter that peaks more than once gets one email naming every peak, linked by reference.
 * - `#overlap=` opens that shared window on the Connections page.
 * - Ask's mock-mode day count survives better-auth's rate-limit cleanup.
 * - Folio, Connect and Support pages say "Can't reach your account" in an outage, with Try again.
 * - A channel only the other person holds never gets the reader's own "you" note.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { buildEnvelope, decodeShareUrl, peakScore } from '@natal/contract';
import { makeD1 } from './helpers/d1.js';
import { withFakeDom } from './helpers/fake-dom.js';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') {
      return { shortCircuit: true, url: 'data:text/javascript,export class WorkerEntrypoint {}' };
    }
    if (specifier.endsWith('.css')) {
      return { shortCircuit: true, url: 'data:text/javascript,export default "";' };
    }
    return nextResolve(specifier, context);
  }
});

const { handleSync } = await import('../worker/sync.js');
const { planDigestForUser, runDigestCron } = await import('../worker/digest.js');
const { formatHumanDate } = await import('../worker/readings.js');
const { defaultHandler } = await import('../worker/handler.js');
const { pruneRateLimits } = await import('../worker/rate-limit.js');
const { getState, updatePrefs } = await import('../app/src/lib/store.js');
const { renderSettingsView } = await import('../app/src/views/settings.js');
const { renderConnectView } = await import('../app/src/views/connect.js');
const { renderPersonalView } = await import('../app/src/views/personal.js');
const { focusOverlapFromHash } = await import('../app/src/views/bond.js');
const { openReadingSheet } = await import('../app/src/views/readings.js');
const { hashParam, navigate } = await import('../app/src/lib/router.js');
const { bondChannelNoteIds } = await import('../app/src/lib/human.js');

const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });
const tick = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const ORIGIN = 'https://natal.unforced.dev';

// ---------------------------------------------------------------------------
// 1. Settings digest state
// ---------------------------------------------------------------------------

test('Settings shows a subscriber the digest as on, and saves nothing until it has read the setting', async () => {
  const state = getState();
  const auth = state.auth;
  let answer = () => Response.json({ cadence: 'peaks', confirmed: true });
  const posts = [];
  globalThis.fetch = async (path, init = {}) => {
    if (path !== '/api/v1/digest') return new Response('{}', { status: 404 });
    if ((init.method || 'GET') === 'GET') return answer();
    posts.push(JSON.parse(init.body));
    return Response.json({ cadence: 'peaks', confirmed: true });
  };
  try {
    await withFakeDom(async ({ doc, body }) => {
      state.auth = { ...auth, authenticated: true, unreachable: false, user: { id: 'u-1', email: 'ada@example.test' } };
      const host = doc.createElement('div');
      body.appendChild(host);
      renderSettingsView(host);
      const select = () => host.find((e) => e.attrs.id === 'pref-digest');
      const save = () => host.find((e) => e.tagName === 'BUTTON' && e.textContent === 'Update digest');
      const said = () => host.find((e) => e.dataset.role === 'digest-state').textContent;
      assert.equal(select().disabled, true, 'nothing can be saved before the setting is read');
      assert.equal(save().disabled, true);

      await tick();
      assert.equal(select().value, 'peaks', 'a confirmed subscriber sees it on, not Off');
      assert.equal(select().disabled, false);
      assert.match(said(), /Now: on/);
      save().click();
      await tick();
      assert.deepEqual(posts, [{ cadence: 'peaks' }], 'Update with nothing changed keeps it on');

      // A read that fails leaves the controls off rather than showing a guess.
      answer = () => new Response('{}', { status: 503 });
      renderSettingsView(host);
      await tick();
      assert.equal(select().disabled, true);
      assert.match(said(), /Can’t read your digest setting/);

      // Waiting for confirmation is said as such.
      answer = () => Response.json({ cadence: 'peaks', confirmed: false });
      renderSettingsView(host);
      await tick();
      assert.equal(select().value, 'peaks');
      assert.match(said(), /waiting for you to confirm/);

      // Signed out: no read, and the hint to sign in.
      state.auth = { ...auth, authenticated: false, unreachable: false, user: null };
      updatePrefs({});
      assert.equal(select().disabled, true);
      assert.equal(said(), '');
    });
  } finally {
    state.auth = auth;
  }
});

// ---------------------------------------------------------------------------
// 2. Replanning on Me / birth edits
// ---------------------------------------------------------------------------

const BOULDER = { lat: 40.015, lon: -105.2705, timezone: -6, iana: 'America/Denver', name: 'Boulder, Colorado' };
let clock = 0;
const stamp = () => new Date(Date.now() + 1000 * ++clock).toISOString();
const me = (extra = {}) => ({
  id: 'p-me', name: 'Ada', birthDate: '1990-06-15', birthTime: '14:30', time: { certainty: 'exact' },
  isSelf: true, relationship: null, location: BOULDER, updatedAt: stamp(), ...extra
});
const sam = (extra = {}) => ({
  id: 'p-sam', name: 'Sam', birthDate: '1992-03-22', birthTime: '09:15', time: { certainty: 'exact' },
  isSelf: false, relationship: 'friend', location: { lat: 51.5074, lon: -0.1278, timezone: 0, iana: 'Europe/London', name: 'London' },
  updatedAt: stamp(), ...extra
});

async function push(db, ...changes) {
  const res = await handleSync({ DB: db }, { user: { id: 'u-1' } }, new Request(`${ORIGIN}/api/sync`, {
    method: 'POST', body: JSON.stringify({ changes })
  }));
  assert.equal(res.status, 200);
}
const ownRows = (db) => db.raw.prepare(
  "SELECT item_id, send_on FROM obc_digest_queue WHERE user_id = 'u-1' AND kind = 'chapter_peak' AND sent_at IS NULL ORDER BY item_id"
).all().map((r) => `${r.item_id}@${r.send_on}`);
const itemIds = (db) => db.raw.prepare("SELECT item_id FROM obc_digest_queue WHERE user_id = 'u-1' ORDER BY item_id").all().map((r) => r.item_id);
const plannedThrough = (db) => db.raw.prepare("SELECT planned_through FROM obc_digest WHERE user_id = 'u-1'").get().planned_through;

test('editing Me or a followed person\'s birth replans the digest on the new chart; a name edit does not', async () => {
  const db = makeD1();
  const env = { DB: db, STAGING: 'true' };
  await push(db, me(), sam());
  db.raw.prepare(`INSERT INTO obc_digest (user_id, cadence, confirmed_at, token_hash, planned_through, updated_at)
    VALUES ('u-1', 'peaks', ?1, ?2, NULL, ?1)`).run(new Date().toISOString(), 'a'.repeat(64));
  await planDigestForUser(env, 'u-1');
  const before = ownRows(db);
  assert.ok(before.length >= 3, `the fixture plans some own peaks (${before.length})`);
  const addRow = (itemId, kind, sentAt = null) => db.raw.prepare(`INSERT INTO obc_digest_queue (user_id, item_id, kind, send_on, sent_at, skipped)
    VALUES ('u-1', ?, ?, '2030-01-01', ?, NULL)`).run(itemId, kind, sentAt);
  addRow('ch:already.sent', 'chapter_peak', '2026-01-01T00:00:00.000Z');
  addRow('ov:one#p-sam', 'relational_peak');
  addRow('ov:one#p-kim', 'relational_peak');
  addRow('ov:one#xp-sam', 'relational_peak');

  await push(db, me({ name: 'Ada Lovelace' }), sam({ name: 'Samuel' }));
  assert.deepEqual(ownRows(db).filter((r) => !r.startsWith('ch:already')), before, 'a new name is the same chart');
  assert.ok(plannedThrough(db), 'and the plan stands');

  await push(db, sam({ birthDate: '1993-03-22' }));
  assert.equal(plannedThrough(db), null, 'a followed person\'s new birth makes the plan due');
  assert.ok(!itemIds(db).includes('ov:one#p-sam'), 'their waiting shared peaks go');
  assert.ok(itemIds(db).includes('ov:one#p-kim') && itemIds(db).includes('ov:one#xp-sam'), 'nobody else\'s');
  assert.deepEqual(ownRows(db).filter((r) => !r.startsWith('ch:already')), before, 'Me\'s own peaks stay');

  await planDigestForUser(env, 'u-1');
  await push(db, me({ birthDate: '1988-02-03', birthTime: '06:10' }));
  assert.equal(plannedThrough(db), null, 'a new birth for Me makes the plan due');
  assert.deepEqual(itemIds(db), ['ch:already.sent'], 'every waiting email goes; what was sent stays, so nothing is mailed twice');

  await planDigestForUser(env, 'u-1');
  const after = ownRows(db).filter((r) => !r.startsWith('ch:already'));
  // The same plan a fresh account with the new birth gets.
  const fresh = makeD1();
  await push(fresh, me({ birthDate: '1988-02-03', birthTime: '06:10' }));
  fresh.raw.prepare(`INSERT INTO obc_digest (user_id, cadence, confirmed_at, token_hash, planned_through, updated_at)
    VALUES ('u-1', 'peaks', ?1, ?2, NULL, ?1)`).run(new Date().toISOString(), 'b'.repeat(64));
  await planDigestForUser({ DB: fresh, STAGING: 'true' }, 'u-1');
  assert.deepEqual(after, ownRows(fresh));
  assert.notDeepEqual(after, before, 'the peaks moved with the birth');
});

test('a different person becoming Me replans the digest too', async () => {
  const db = makeD1();
  await push(db, me(), sam());
  db.raw.prepare(`INSERT INTO obc_digest (user_id, cadence, confirmed_at, token_hash, planned_through, updated_at)
    VALUES ('u-1', 'peaks', ?1, ?2, '2030-01-01', ?1)`).run(new Date().toISOString(), 'a'.repeat(64));
  db.raw.prepare(`INSERT INTO obc_digest_queue (user_id, item_id, kind, send_on, sent_at, skipped)
    VALUES ('u-1', 'ch:old.me', 'chapter_peak', '2030-01-01', NULL, NULL)`).run();
  await push(db, sam({ isSelf: true, relationship: null }));
  assert.equal(plannedThrough(db), null);
  assert.deepEqual(itemIds(db), []);
});

// ---------------------------------------------------------------------------
// 3 & 4. One email per chapter with every peak; a link without births
// ---------------------------------------------------------------------------

test('a chapter that peaks more than once gets one email naming each peak still to come, and its link carries no birth', async () => {
  const NOW = '2026-12-16T15:00:00.000Z';
  const person = { date: '1990-06-15', time: { certainty: 'exact', time: '14:30' }, lat: 40.015, lon: -105.2705, iana: 'America/Denver', utcOffset: -6, name: 'Ada' };
  const timing = buildEnvelope({ kind: 'timing', person, now: NOW, asOf: '2026-12-16', detail: 'full', scan: 'full' });
  const multi = timing.data.chapters.find((c) => peakScore(c) >= 0.6 && c.dateSpreadDays <= 3 && new Set(c.peaks.filter((p) => p > '2026-12-16')).size >= 2);
  assert.ok(multi, 'the fixture has a chapter that peaks more than once from today');

  /** One confirmed subscriber with this chapter due on `day`; the mail the cron sends at `now`. */
  const sendAt = async (now, day) => {
    const db = makeD1({ users: [] });
    db.raw.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)')
      .run('u-1', 'Ada', 'ada@example.test', NOW, NOW);
    db.raw.prepare(`INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
      VALUES ('u-1', 'p-me', 'Ada', '1990-06-15', '14:30', 0, 40.015, -105.2705, -6, 'America/Denver', 'Boulder, Colorado', 1, ?1, ?1)`).run(NOW);
    db.raw.prepare(`INSERT INTO obc_person_meta (user_id, person_id, time_certainty, relationship, is_self, updated_at)
      VALUES ('u-1', 'p-me', 'exact', NULL, 1, ?)`).run(NOW);
    db.raw.prepare(`INSERT INTO obc_digest (user_id, cadence, confirmed_at, token_hash, planned_through, updated_at)
      VALUES ('u-1', 'peaks', ?1, ?2, '2029-12-16', ?1)`).run(NOW, 'a'.repeat(64));
    db.raw.prepare(`INSERT INTO obc_digest_queue (user_id, item_id, kind, send_on, sent_at, skipped)
      VALUES ('u-1', ?, 'chapter_peak', ?, NULL, NULL)`).run(multi.id, day);
    const sent = [];
    const stats = await runDigestCron({
      DB: db, STAGING: 'true', NOW: now, BETTER_AUTH_SECRET: 'test-digest-secret',
      SEND_EMAIL: { async send(msg) { sent.push(msg); } }
    });
    assert.equal(stats.sent, 1);
    assert.equal(sent.length, 1, 'one email for the chapter');
    return sent;
  };

  const sent = await sendAt(NOW, '2026-12-16');
  const coming = [...new Set(multi.peaks)].sort().filter((p) => p > '2026-12-16');
  const words = coming.map((p) => formatHumanDate(p));
  const inOrder = words.length < 2 ? words[0] : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
  assert.ok(sent[0].text.includes(`peaks ${inOrder}\n`), `in date order: ${inOrder}`);
  for (const p of coming) assert.ok(sent[0].text.includes(formatHumanDate(p)), `names the peak of ${p}`);

  // Sent the day after its first peak still to come: that one is past and goes unsaid.
  const dayAfter = new Date(Date.parse(coming[0]) + 86_400_000).toISOString().slice(0, 10);
  const late = await sendAt(`${dayAfter}T15:00:00.000Z`, dayAfter);
  assert.ok(!late[0].text.includes(formatHumanDate(coming[0])), 'a past peak is not news');
  assert.ok(late[0].text.includes(formatHumanDate(coming[1])));

  const link = /Open this chapter: (\S+)/.exec(sent[0].text)[1];
  const url = new URL(link);
  assert.equal(url.pathname, '/timing');
  assert.equal(url.hash, `#chapter=${encodeURIComponent(multi.id)}`);
  for (const key of ['d', 't', 'tz', 'lat', 'lon', 'place', 'iana', 'n']) assert.equal(url.searchParams.get(key), null, `no ${key}=`);
  const decoded = decodeShareUrl(link);
  assert.equal(decoded.private, true);
  assert.equal(decoded.ref, timing.subject.ref, 'it opens by the saved Me\'s reference');
  assert.doesNotMatch(sent[0].html, /1990-06-15|Boulder|40\.015/);
});

// ---------------------------------------------------------------------------
// 5. #overlap=
// ---------------------------------------------------------------------------

test('#overlap= is read: the Connections page lights that window\'s row and opens it, once', () => {
  assert.equal(hashParam('#overlap=ov%3Aa%2Bb', 'overlap'), 'ov:a+b');
  assert.equal(hashParam('#x=1&chapter=ch%3As', 'chapter'), 'ch:s');
  assert.equal(hashParam('#chapter=%E0%A4%A', 'chapter'), null, 'a broken escape is not guessed');
  assert.equal(hashParam('#overlapx=1', 'overlap'), null);

  withFakeDom(({ win }) => {
    const id = 'ov:ch:a+ch:b';
    const lit = [];
    const row = { dataset: { overlapId: id }, classList: { add: (c) => lit.push(c) } };
    const viewRoot = { querySelectorAll: () => [{ dataset: { overlapId: 'other' } }, row] };
    const bondEnv = { data: { timeline: { overlaps: [{ id: 'other' }, { id }] } } };
    win.location.hash = `#overlap=${encodeURIComponent(id)}`;
    assert.equal(focusOverlapFromHash(viewRoot, { data: {} }), null, 'without the timeline there is nothing to open');
    assert.equal(focusOverlapFromHash(viewRoot, bondEnv), 1);
    assert.deepEqual(lit, ['row-lit']);
    assert.equal(focusOverlapFromHash(viewRoot, bondEnv), null, 'a redraw of the same page does not open it again');
    // Following the same link again while on the page is a new arrival, so it opens again.
    win.scrollTo = () => {};
    navigate(`/bond#overlap=${encodeURIComponent(id)}`);
    assert.equal(focusOverlapFromHash(viewRoot, bondEnv), 1, 'the same link followed again opens the window again');
    assert.equal(focusOverlapFromHash(viewRoot, bondEnv), null, 'and its redraw still does not');
    win.location.hash = '#overlap=ov%3Agone';
    assert.equal(focusOverlapFromHash(viewRoot, bondEnv), null, 'a window no longer shown says so instead');
  });
});

// ---------------------------------------------------------------------------
// 6. Ask's mock-mode day count and better-auth's cleanup
// ---------------------------------------------------------------------------

test('Ask\'s mock-mode day count survives better-auth\'s cleanup of quiet rate-limit rows, and goes with its day', async () => {
  const NOW = '2026-12-16T15:00:00.000Z';
  const db = makeD1({ users: [] });
  const env = { DB: db, STAGING: 'true', AI_GATEWAY_MODE: 'mock', NOW };
  const ask = async () => (await defaultHandler.fetch(new Request(`${ORIGIN}/api/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.7' },
    body: JSON.stringify({ question: 'What is my type?', person: { birthDate: '1990-06-15', birthTime: '14:30', place: 'Boulder, Colorado', name: 'Ada' } })
  }), env)).status;
  for (let i = 0; i < 3; i++) assert.equal(await ask(), 200);
  // Two quiet minutes later: better-auth deletes rows older than its longest window (60 s) when any
  // of its own counters resets, and the daily job prunes finished minutes.
  const later = Date.parse(NOW) + 120_000;
  db.raw.prepare('DELETE FROM "rateLimit" WHERE "lastRequest" < ?').run(later - 60_000);
  await pruneRateLimits(env, later);
  assert.equal(await ask(), 429, 'the fourth ask of the day still rests');
  await pruneRateLimits(env, Date.parse('2026-12-17T00:01:01.000Z'));
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM "rateLimit" WHERE "key" LIKE \'askday:%\'').get().n, 0, 'gone once its day is over');
});

// ---------------------------------------------------------------------------
// 7. Outage on the account pages
// ---------------------------------------------------------------------------

test('Connect and Support say "Can\'t reach your account" in an outage, and Try again brings the page back', async () => {
  const state = getState();
  const auth = state.auth;
  let up = false;
  globalThis.fetch = async (path) => {
    if (path === '/api/me') {
      return up
        ? Response.json({ authenticated: true, user: { id: 'u-1', email: 'ada@example.test' } })
        : Response.json({ error: 'temporarily_unavailable' }, { status: 503, headers: { 'retry-after': '0' } });
    }
    if (path === '/api/oauth/grants') return Response.json({ grants: [] });
    return new Response('{}', { status: 404 });
  };
  try {
    await withFakeDom(async ({ doc, body }) => {
      for (const render of [renderConnectView, renderPersonalView]) {
        up = false;
        state.auth = { ...auth, authenticated: false, unreachable: true, user: null };
        const host = doc.createElement('div');
        body.appendChild(host);
        render(host);
        const notice = () => host.find((e) => e.dataset.role === 'account-outage');
        assert.ok(notice(), `${render.name} shows the outage`);
        assert.match(notice().textContent, /Can’t reach your account/);
        assert.doesNotMatch(host.textContent, /\bSign in\b/, `${render.name} does not say Sign in`);
        const retry = () => notice().find((e) => e.dataset.action === 'retry-account');
        retry().click();
        await tick();
        assert.ok(notice(), 'still out: the notice stays');
        up = true;
        retry().click();
        await tick();
        assert.equal(getState().auth.authenticated, true);
        assert.equal(notice(), null, `${render.name} is drawn again once the account answers`);
      }
    });
  } finally {
    state.auth = auth;
  }
});

test('the reading sheet says "Can\'t reach your account" in an outage, not "Sign in"', async () => {
  const state = getState();
  const auth = state.auth;
  try {
    await withFakeDom(async ({ body }) => {
      const open = () => openReadingSheet({ workflow: 'chapter_deep_dive', person: null, anchorId: 'ch:x', anchorTitle: 'A chapter' });
      const sheet = () => body.find((e) => e.dataset?.modal === 'reading-sheet');
      // Closed by its own Close button, so its route and key listeners go with it.
      const shut = () => sheet().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Close').click();
      state.auth = { ...auth, authenticated: false, unreachable: true, user: null };
      open();
      const notice = sheet().find((e) => e.dataset.role === 'account-outage');
      assert.ok(notice, 'the outage notice shows');
      assert.match(notice.textContent, /Can’t reach your account/);
      assert.doesNotMatch(sheet().textContent, /\bSign in\b/);
      shut();
      state.auth = { ...auth, authenticated: false, unreachable: false, user: null };
      open();
      assert.equal(sheet().find((e) => e.dataset.role === 'account-outage'), null);
      assert.match(sheet().textContent, /\bSign in\b/, 'signed out still says Sign in');
      shut();
    });
  } finally {
    state.auth = auth;
  }
});

// ---------------------------------------------------------------------------
// 9. Connections: whose channel note
// ---------------------------------------------------------------------------

test('a channel only the other person holds never gets the reader\'s own "you" note', () => {
  const ch = (type, held) => ({
    id: type === 'electromagnetic' ? 'hd.channel.10-20.em' : 'natal.hd.channel.10-20',
    type, held, gates: [10, 20], editorialId: `bond.hd.${type}`
  });
  assert.deepEqual(bondChannelNoteIds(ch('dominance', 'b')), ['bond.hd.dominance']);
  assert.deepEqual(bondChannelNoteIds(ch('compromise', 'b')), ['bond.hd.compromise']);
  assert.deepEqual(bondChannelNoteIds(ch('dominance', 'a')), ['natal.hd.channel.10-20', 'bond.hd.dominance']);
  assert.deepEqual(bondChannelNoteIds(ch('companionship', 'both')), ['natal.hd.channel.10-20', 'bond.hd.companionship']);
  assert.deepEqual(bondChannelNoteIds(ch('electromagnetic', 'both')), ['hd.channel.10-20.em', 'bond.hd.electromagnetic']);
  assert.deepEqual(bondChannelNoteIds(null), []);
});
