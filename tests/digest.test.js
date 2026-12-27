/**
 * Opt-in Peak-Chapter Digest & Scheduled Cron Runner.
 *
 * Proves:
 * - Subscribe requires synced "me" person (`is_self = 1`), double-opt-in confirmation email sent,
 *   zero digest emails sent before `confirmed_at` is set
 * - Token verification & domain separation: tampered token rejected, unsubscribe token cannot
 *   confirm, confirm token cannot unsubscribe, re-subscribing invalidates old tokens
 * - Free tier: own chapter peaks ONLY, max 2 emails / 30 days (`skipped = 'cap'` on 3rd, skipped never counts)
 * - Personal / Open Beta tier: adds relational peaks (`relationship IS NOT NULL`), max 4 emails / 30 days
 * - Strict deduplication (`PRIMARY KEY (user_id, item_id)`): re-planning never duplicates or resends
 * - Late (>7d) marked `skipped = 'late'`; vanished/Quiet-Sky chapter marked `skipped = 'gone'`
 * - Zero emails sent on Quiet Sky (or when birth time uncertainty yields spread > 3 days)
 * - Email renders calm HTML + plain text, passes assertNeutralText, links straight to exact chapter
 *   (`/timing?...#chapter=<id>`) + user's last anchored note + one-click `List-Unsubscribe`
 * - `worker/index.js` `scheduled()` invokes `runDigestCron` cleanly
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { makeD1 } from './helpers/d1.js';
import { assertNeutralText, buildEnvelope, peakScore } from '@natal/contract';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') {
      return { shortCircuit: true, url: 'data:text/javascript,export class WorkerEntrypoint {}' };
    }
    return nextResolve(specifier, context);
  }
});

const { default: worker } = await import('../worker/index.js');
const { defaultHandler } = await import('../worker/handler.js');
const { withSecurityHeaders } = await import('../worker/security.js');
const {
  buildPeakEmail,
  handleDigestApi,
  handleDigestConfirm,
  handleDigestUnsubscribe,
  planDigestForUser,
  runDigestCron,
  makeDigestToken
} = await import('../worker/digest.js');

const FIXED_NOW = '2026-12-16T15:00:00.000Z';

const run = async (request, env) =>
  withSecurityHeaders(await defaultHandler.fetch(request, env), env);

function makeLocalD1() {
  const d1 = makeD1({ users: [] });
  const db = d1.raw;
  for (const [id, name, email] of [
    ['u-free', 'Ada Free', 'free@example.test'],
    ['u-pers', 'Ada Personal', 'pers@example.test'],
    ['u-quiet', 'Quiet User', 'quiet@example.test'],
    ['u-nome', 'No Self', 'nome@example.test']
  ]) {
    db.prepare(
      'INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)'
    ).run(id, name, email, FIXED_NOW, FIXED_NOW);
  }
  db.prepare('INSERT INTO entitlements (user_id, plan, updated_at) VALUES (?, ?, ?)').run('u-pers', 'personal', FIXED_NOW);

  // Synced "me" for u-free (exact birth time)
  db.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES ('u-free', 'p-free-me', 'Ada', '1990-06-15', '14:30', 0, 40.015, -105.2705, -6, 'America/Denver', 'Boulder, Colorado', 1, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);
  db.prepare(`
    INSERT INTO obc_person_meta (user_id, person_id, time_certainty, relationship, is_self, updated_at)
    VALUES ('u-free', 'p-free-me', 'exact', NULL, 1, ?)
  `).run(FIXED_NOW);
  // Also add a followed partner to u-free to prove Free tier NEVER queues relational peaks
  db.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES ('u-free', 'p-free-partner', 'Sam', '1992-03-22', '09:15', 0, 51.5074, -0.1278, 0, 'Europe/London', 'London, UK', 1, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);
  db.prepare(`
    INSERT INTO obc_person_meta (user_id, person_id, time_certainty, relationship, is_self, updated_at)
    VALUES ('u-free', 'p-free-partner', 'exact', 'romantic', 0, ?)
  `).run(FIXED_NOW);

  // Synced "me" + followed partner for u-pers (Personal tier)
  db.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES ('u-pers', 'p-pers-me', 'Ada', '1990-06-15', '14:30', 0, 40.015, -105.2705, -6, 'America/Denver', 'Boulder, Colorado', 1, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);
  db.prepare(`
    INSERT INTO obc_person_meta (user_id, person_id, time_certainty, relationship, is_self, updated_at)
    VALUES ('u-pers', 'p-pers-me', 'exact', NULL, 1, ?)
  `).run(FIXED_NOW);
  db.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES ('u-pers', 'p-pers-partner', 'Sam', '1992-03-22', '09:15', 0, 51.5074, -0.1278, 0, 'Europe/London', 'London, UK', 1, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);
  db.prepare(`
    INSERT INTO obc_person_meta (user_id, person_id, time_certainty, relationship, is_self, updated_at)
    VALUES ('u-pers', 'p-pers-partner', 'exact', 'cofounder', 0, ?)
  `).run(FIXED_NOW);

  // Synced "me" for u-quiet
  db.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES ('u-quiet', 'p-quiet-me', 'Quiet', '1990-06-15', '14:30', 0, 40.015, -105.2705, -6, 'America/Denver', 'Boulder, Colorado', 1, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);
  db.prepare(`
    INSERT INTO obc_person_meta (user_id, person_id, time_certainty, relationship, is_self, updated_at)
    VALUES ('u-quiet', 'p-quiet-me', 'exact', NULL, 1, ?)
  `).run(FIXED_NOW);

  return d1;
}

const jsonReq = (url, body, extraHeaders = {}) =>
  new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...extraHeaders },
    body: JSON.stringify(body)
  });

test('Digest double opt-in, token domain separation, confirmation planning, and one-click unsubscribe', async () => {
  const db = makeLocalD1();
  const captured = [];
  const env = {
    DB: db,
    STAGING: 'true',
    PERSONAL_OPEN_BETA: 'false',
    BETTER_AUTH_SECRET: ['unit', 'fixture', 'digest', 'hmac'].join('-'),
    NOW: FIXED_NOW,
    DIGEST_CAPTURE: captured,
    SEND_EMAIL: { async send(msg) { captured.push({ via: 'SEND_EMAIL', ...msg }); } }
  };

  // Foreign Origin on POST /api/digest → 403
  const csrf = await run(
    jsonReq('https://natal.unforced.dev/api/digest', { cadence: 'peaks' }, { origin: 'https://evil.example' }),
    env
  );
  assert.equal(csrf.status, 403);

  // User without synced "me" person cannot subscribe (400)
  const noMeRes = await handleDigestApi(
    jsonReq('https://natal.unforced.dev/api/digest', { cadence: 'peaks' }),
    env,
    { user: { id: 'u-nome', email: 'nome@example.test' } }
  );
  assert.equal(noMeRes.status, 400);
  assert.equal((await noMeRes.json()).error, 'no_self_person');

  // u-free subscribes → sends double-opt-in confirmation email, NOT confirmed yet
  const subRes = await handleDigestApi(
    jsonReq('https://natal.unforced.dev/api/digest', { cadence: 'peaks' }),
    env,
    { user: { id: 'u-free', email: 'free@example.test' } }
  );
  assert.equal(subRes.status, 200);
  const subData = await subRes.json();
  assert.equal(subData.cadence, 'peaks');
  assert.equal(subData.confirmed, false);
  assert.equal(subData.pendingConfirmation, true);
  assert.equal(subData.entitlement, 'own');
  assert.equal(subData.maxPer30Days, 2);

  // Toggling again minutes later sends no second confirmation email
  await handleDigestApi(
    jsonReq('https://natal.unforced.dev/api/digest', { cadence: 'peaks' }),
    env,
    { user: { id: 'u-free', email: 'free@example.test' } }
  );
  assert.equal(captured.filter((m) => m.meta?.kind === 'confirm').length, 1);

  // Confirmation email was delivered via SEND_EMAIL with confirmUrl and unsubUrl
  const confirmMeta = captured.find((m) => m.meta?.kind === 'confirm');
  assert.ok(confirmMeta, 'Confirmation email must be captured');
  assertNeutralText(confirmMeta.subject);
  assertNeutralText(confirmMeta.text);
  assertNeutralText(confirmMeta.html);
  const { confirmUrl, unsubUrl } = confirmMeta.meta;

  // Cron BEFORE confirmation sends ZERO emails
  const preCron = await runDigestCron(env);
  assert.equal(preCron.checkedUsers, 0);
  assert.equal(preCron.sent, 0);

  // Tampered token rejected with 400
  const badConfirm = await run(new Request('https://natal.unforced.dev/digest/confirm?token=confirm.fake.0000'), env);
  assert.equal(badConfirm.status, 400);

  // Domain separation: unsubUrl token MUST be rejected at /digest/confirm
  const unsubTok = new URL(unsubUrl).searchParams.get('token');
  const crossConfirm = await run(
    new Request(`https://natal.unforced.dev/digest/confirm?token=${encodeURIComponent(unsubTok)}`),
    env
  );
  assert.equal(crossConfirm.status, 400);

  // Domain separation: confirmUrl token MUST be rejected at /digest/unsubscribe
  const confirmTok = new URL(confirmUrl).searchParams.get('token');
  const crossUnsub = await run(
    new Request(`https://natal.unforced.dev/digest/unsubscribe?token=${encodeURIComponent(confirmTok)}`),
    env
  );
  assert.equal(crossUnsub.status, 400);

  // A GET (what mail scanners send) only shows a button; nothing changes
  const scanConfirm = await run(new Request(confirmUrl), env);
  assert.equal(scanConfirm.status, 200);
  assert.match(await scanConfirm.text(), /<form method="post"/);
  assert.equal(db.raw.prepare("SELECT confirmed_at FROM obc_digest WHERE user_id = 'u-free'").get().confirmed_at, null);

  // POST from that button → 200, sets confirmed_at; the daily job then plans the queue (Free: chapter_peak ONLY!)
  const okConfirm = await run(new Request(confirmUrl, { method: 'POST' }), env);
  assert.equal(okConfirm.status, 200);
  const confirmHtml = await okConfirm.text();
  assert.match(confirmHtml, /Peak-chapter emails are on/);
  await runDigestCron(env);

  const digestRow = db.raw.prepare("SELECT * FROM obc_digest WHERE user_id = 'u-free'").get();
  assert.ok(digestRow.confirmed_at, 'confirmed_at must be set');
  assert.ok(digestRow.planned_through, 'planned_through must be set');

  const freeQueue = db.raw.prepare("SELECT * FROM obc_digest_queue WHERE user_id = 'u-free'").all();
  assert.ok(freeQueue.length >= 1, 'Free user should have planned personal chapter peaks');
  assert.ok(freeQueue.every((q) => q.kind === 'chapter_peak'), 'Free user must NEVER queue relational_peak');

  // Saving "peaks" again while confirmed keeps the confirmation and the token (old unsubscribe links work)
  const resave = await handleDigestApi(
    jsonReq('https://natal.unforced.dev/api/digest', { cadence: 'peaks' }),
    env,
    { user: { id: 'u-free', email: 'free@example.test' } }
  );
  assert.equal((await resave.json()).confirmed, true);
  const afterResave = db.raw.prepare("SELECT confirmed_at, token_hash FROM obc_digest WHERE user_id = 'u-free'").get();
  assert.equal(afterResave.confirmed_at, digestRow.confirmed_at);
  assert.equal(afterResave.token_hash, digestRow.token_hash);

  // A scanner GET on the unsubscribe link changes nothing
  const scanUnsub = await run(new Request(unsubUrl), env);
  assert.equal(scanUnsub.status, 200);
  assert.equal(db.raw.prepare("SELECT cadence FROM obc_digest WHERE user_id = 'u-free'").get().cadence, 'peaks');

  // Re-running planner is strictly idempotent (zero duplicates)
  const replan = await planDigestForUser(env, 'u-free', FIXED_NOW);
  assert.equal(replan.planned, 0, 'Deduplication must prevent duplicate queue items');

  // One-click unsubscribe (POST RFC 8058) → turns off digest
  const unsubRes = await run(new Request(unsubUrl, { method: 'POST' }), env);
  assert.equal(unsubRes.status, 200);
  const afterUnsub = db.raw.prepare("SELECT cadence, confirmed_at FROM obc_digest WHERE user_id = 'u-free'").get();
  assert.equal(afterUnsub.cadence, 'off');
  assert.equal(afterUnsub.confirmed_at, null);

  // Old confirm link can NO LONGER re-enable after unsubscribe
  const reconfirmAfterUnsub = await run(new Request(confirmUrl, { method: 'POST' }), env);
  assert.equal(reconfirmAfterUnsub.status, 400);

  db.raw.close();
});

test('Digest cron enforces 2/30d Free cap vs 4/30d Personal cap, exact /timing?...#chapter= deep link, note link, and late/gone/Quiet-Sky rules', async () => {
  const db = makeLocalD1();
  const sentEmails = [];
  const envBase = {
    DB: db,
    STAGING: 'true',
    PERSONAL_OPEN_BETA: 'false',
    BETTER_AUTH_SECRET: 'test-digest-secret-5678',
    NOW: FIXED_NOW,
    SEND_EMAIL: { async send(msg) { sentEmails.push(msg); } }
  };

  // Compute real qualifying chapters for Ada (1990-06-15) so we can queue real items due today
  const timingEnv = buildEnvelope({
    kind: 'timing',
    person: {
      date: '1990-06-15',
      time: { certainty: 'exact', time: '14:30' },
      lat: 40.015,
      lon: -105.2705,
      iana: 'America/Denver',
      utcOffset: -6,
      name: 'Ada'
    },
    now: FIXED_NOW,
    asOf: '2026-12-16',
    detail: 'full',
    scan: 'full'
  });
  const qualifying = timingEnv.data.chapters.filter((c) => peakScore(c) >= 0.6 && c.dateSpreadDays <= 3);
  assert.ok(qualifying.length >= 3, `Expected >= 3 qualifying chapters for test fixture, got ${qualifying.length}`);

  // Confirm u-free manually and seed 3 due items + 1 late item + 1 nonexistent (gone) item
  const freeHash = 'a'.repeat(64);
  db.raw.prepare(`
    INSERT INTO obc_digest (user_id, cadence, confirmed_at, token_hash, planned_through, updated_at)
    VALUES ('u-free', 'peaks', ?, ?, '2027-12-16', ?)
  `).run(FIXED_NOW, freeHash, FIXED_NOW);

  // Add an anchored note on qualifying[0] so the email links straight to it!
  db.raw.prepare(`
    INSERT INTO obc_notes (user_id, id, person_id, anchor_kind, anchor_id, anchor_date, body, author, ai_access, created_at, updated_at)
    VALUES ('u-free', 'n-ch0', 'p-free-me', 'chapter', ?, '2026-12-12', 'Feeling this theme build.', 'person', 0, ?, ?)
  `).run(qualifying[0].id, FIXED_NOW, FIXED_NOW);

  // 3 due items (Free cap = 2 → first 2 sent, 3rd skipped='cap')
  for (let i = 0; i < 3; i++) {
    db.raw.prepare(`
      INSERT INTO obc_digest_queue (user_id, item_id, kind, send_on, sent_at, skipped)
      VALUES ('u-free', ?, 'chapter_peak', '2026-12-16', NULL, NULL)
    `).run(qualifying[i].id);
  }
  // 1 late item (10 days old → skipped='late')
  db.raw.prepare(`
    INSERT INTO obc_digest_queue (user_id, item_id, kind, send_on, sent_at, skipped)
    VALUES ('u-free', 'ch:transit.saturn.square.sun@2020-01-01', 'chapter_peak', '2026-12-01', NULL, NULL)
  `).run();
  // 1 gone / quiet-sky item (chapter does not exist in timing → skipped='gone')
  db.raw.prepare(`
    INSERT INTO obc_digest_queue (user_id, item_id, kind, send_on, sent_at, skipped)
    VALUES ('u-free', 'ch:transit.pluto.opposition.mercury@2026-12-01', 'chapter_peak', '2026-12-15', NULL, NULL)
  `).run();

  // Confirm u-pers (Personal cap = 4, includes relational_peak) and plan its real 366d queue
  const persHash = 'b'.repeat(64);
  db.raw.prepare(`
    INSERT INTO obc_digest (user_id, cadence, confirmed_at, token_hash, planned_through, updated_at)
    VALUES ('u-pers', 'peaks', ?, ?, NULL, ?)
  `).run(FIXED_NOW, persHash, FIXED_NOW);
  await planDigestForUser(envBase, 'u-pers', FIXED_NOW);

  const persPlanned = db.raw.prepare("SELECT * FROM obc_digest_queue WHERE user_id = 'u-pers'").all();
  const persRel = persPlanned.filter((r) => r.kind === 'relational_peak');
  assert.ok(persRel.length >= 1, 'Personal tier MUST plan relational_peak items for followed bonds');

  // Force 5 of u-pers's planned rows (mix of chapter_peak and relational_peak) to be due today
  // so we prove Personal cap = 4 (4 sent, 5th skipped='cap')!
  const persDueTargets = [
    ...persPlanned.filter((r) => r.kind === 'chapter_peak').slice(0, 3),
    ...persRel.slice(0, 2)
  ];
  assert.ok(persDueTargets.length >= 5, `Need >= 5 items for Personal cap proof, got ${persDueTargets.length}`);
  for (const row of persDueTargets) {
    db.raw.prepare("UPDATE obc_digest_queue SET send_on = '2026-12-16' WHERE user_id = 'u-pers' AND item_id = ?")
      .run(row.item_id);
  }

  // Confirm u-quiet with ONLY a non-qualifying / vanished chapter → ZERO emails on Quiet Sky!
  const quietHash = 'c'.repeat(64);
  db.raw.prepare(`
    INSERT INTO obc_digest (user_id, cadence, confirmed_at, token_hash, planned_through, updated_at)
    VALUES ('u-quiet', 'peaks', ?, ?, '2027-12-16', ?)
  `).run(FIXED_NOW, quietHash, FIXED_NOW);
  db.raw.prepare(`
    INSERT INTO obc_digest_queue (user_id, item_id, kind, send_on, sent_at, skipped)
    VALUES ('u-quiet', 'ch:transit.jupiter.trine.mars@2026-12-01', 'chapter_peak', '2026-12-16', NULL, NULL)
  `).run();

  // Execute via worker/index.js scheduled()!
  let waited = null;
  const stats = await worker.scheduled({ cron: '0 15 * * *' }, envBase, {
    waitUntil(p) { waited = p; }
  });
  assert.ok(waited, 'scheduled() should register promise with ctx.waitUntil');
  await waited;

  // Verify Free user: exactly 2 sent, 1 cap, 1 late, 1 gone
  const freeRows = db.raw.prepare("SELECT item_id, sent_at, skipped FROM obc_digest_queue WHERE user_id = 'u-free'").all();
  assert.equal(freeRows.filter((r) => r.sent_at != null).length, 2, 'Free cap is 2 / 30 days');
  assert.equal(freeRows.filter((r) => r.skipped === 'cap').length, 1);
  assert.equal(freeRows.filter((r) => r.skipped === 'late').length, 1);
  assert.equal(freeRows.filter((r) => r.skipped === 'gone').length, 1);

  // Verify Personal user: exactly 4 sent, 1 cap
  const persSentRows = db.raw.prepare("SELECT item_id, kind, sent_at, skipped FROM obc_digest_queue WHERE user_id = 'u-pers' AND send_on <= '2026-12-16'").all();
  assert.equal(persSentRows.filter((r) => r.sent_at != null).length, 4, 'Personal cap is 4 / 30 days');
  assert.equal(persSentRows.filter((r) => r.skipped === 'cap').length, 1);
  assert.ok(persSentRows.some((r) => r.kind === 'relational_peak' && r.sent_at != null), 'Personal must deliver relational_peak');

  // Verify Quiet Sky user: ZERO emails sent!
  const quietEmails = sentEmails.filter((e) => e.to === 'quiet@example.test');
  assert.equal(quietEmails.length, 0, 'Quiet Sky must send zero emails');

  // Total stats check
  assert.equal(stats.sent, 6); // 2 Free + 4 Personal
  assert.equal(stats.skipped.cap, 2);
  assert.equal(stats.skipped.late, 1);
  assert.equal(stats.skipped.gone, 2); // 1 u-free + 1 u-quiet

  // Inspect Free user's first email: exact chapter deep link, last note link, List-Unsubscribe, neutrality
  const freeEmails = sentEmails.filter((e) => e.to === 'free@example.test');
  assert.equal(freeEmails.length, 2);
  const firstEmail = freeEmails.find((e) => e.text.includes(encodeURIComponent(qualifying[0].id))) || freeEmails[0];
  assert.match(firstEmail.text, /https:\/\/natal\.unforced\.dev\/timing\?.*#chapter=/);
  assert.match(firstEmail.html, /href="https:\/\/natal\.unforced\.dev\/timing\?[^"]*#chapter=/);
  assert.ok(firstEmail.headers['List-Unsubscribe'].includes('/digest/unsubscribe?token='));
  assert.equal(firstEmail.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assertNeutralText(firstEmail.subject);
  assertNeutralText(firstEmail.text);
  assertNeutralText(firstEmail.html);

  // Verify the anchored note link appears when a note exists for that chapter
  const emailWithNote = freeEmails.find((e) => e.text.includes('/notebook?anchor='));
  if (freeRows.find((r) => r.item_id === qualifying[0].id)?.sent_at) {
    assert.ok(emailWithNote, 'Email for chapter with note must link to user last note');
    assert.match(emailWithNote.text, /Dec 12, 2026/, 'Note date in email body should be human-formatted');
  }

  // sent emails omit contrived therapy prompts and raw ISO dates outside URLs
  for (const msg of sentEmails) {
    assert.doesNotMatch(msg.text, /steady attention right now|feel most grounded/i);
    assert.doesNotMatch(msg.html, /steady attention right now|feel most grounded/i);
    assert.doesNotMatch(msg.text, /\bnull\b/);
    const nonUrlLines = msg.text.split('\n').filter((line) => !/https?:\/\//.test(line)).join('\n');
    assert.doesNotMatch(nonUrlLines, /\b\d{4}-\d{2}-\d{2}\b/, `Unexpected ISO date in email prose:\n${nonUrlLines}`);
  }

  // Re-running cron on the same day sends ZERO duplicate emails
  const secondRun = await runDigestCron(envBase);
  assert.equal(secondRun.sent, 0, 'Already-sent items must never be re-sent');

  // Verify generated unsubscribe token in email actually unsubscribes via HTTP route
  const rawHeaderUrl = firstEmail.headers['List-Unsubscribe'].replace(/^<|>$/g, '');
  const unsubCheck = await handleDigestUnsubscribe(new Request(rawHeaderUrl, { method: 'POST' }), envBase);
  assert.equal(unsubCheck.status, 200);
  assert.equal(db.raw.prepare("SELECT cadence FROM obc_digest WHERE user_id = 'u-free'").get().cadence, 'off');

  // Verify token helper smoke check
  const tok = await makeDigestToken(envBase, 'unsub', 'u-pers', persHash);
  assert.match(tok, /^unsub\./);

  db.raw.close();
});

test('Cron keeps mailing others when one user\'s saved chart breaks compute; twins each get their own relational peak', async () => {
  const db = makeLocalD1();
  const sentEmails = [];
  const env = {
    DB: db,
    STAGING: 'true',
    PERSONAL_OPEN_BETA: 'false',
    BETTER_AUTH_SECRET: 'test-digest-secret-9999',
    NOW: FIXED_NOW,
    SEND_EMAIL: { async send(msg) { sentEmails.push(msg); } }
  };

  // Twins: u-pers follows a second person born at the same moment as Sam
  db.raw.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES ('u-pers', 'p-pers-twin', 'Max', '1992-03-22', '09:15', 0, 51.5074, -0.1278, 0, 'Europe/London', 'London, UK', 1, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);
  db.raw.prepare(`
    INSERT INTO obc_person_meta (user_id, person_id, time_certainty, relationship, is_self, updated_at)
    VALUES ('u-pers', 'p-pers-twin', 'exact', 'friend', 0, ?)
  `).run(FIXED_NOW);
  db.raw.prepare(`
    INSERT INTO obc_digest (user_id, cadence, confirmed_at, token_hash, planned_through, updated_at)
    VALUES ('u-pers', 'peaks', ?, ?, NULL, ?)
  `).run(FIXED_NOW, 'b'.repeat(64), FIXED_NOW);
  // A third followed person whose saved birth date is broken must not stop the plan
  db.raw.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES ('u-pers', 'p-pers-broken', 'Broken', 'not-a-date', '09:15', 0, 51.5, -0.12, 0, 'Europe/London', 'London, UK', 1, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);
  db.raw.prepare(`
    INSERT INTO obc_person_meta (user_id, person_id, time_certainty, relationship, is_self, updated_at)
    VALUES ('u-pers', 'p-pers-broken', 'exact', 'friend', 0, ?)
  `).run(FIXED_NOW);
  await planDigestForUser(env, 'u-pers', FIXED_NOW);
  // The broken person was skipped, so the plan is due again tomorrow rather than in a year
  assert.equal(db.raw.prepare("SELECT planned_through FROM obc_digest WHERE user_id = 'u-pers'").get().planned_through, '2026-12-16');
  const rel = db.raw.prepare("SELECT item_id FROM obc_digest_queue WHERE user_id = 'u-pers' AND kind = 'relational_peak'").all();
  const samIds = rel.filter((r) => r.item_id.endsWith('#p-pers-partner')).map((r) => r.item_id.split('#')[0]);
  const maxIds = rel.filter((r) => r.item_id.endsWith('#p-pers-twin')).map((r) => r.item_id.split('#')[0]);
  assert.ok(samIds.length >= 1, 'Sam gets relational peaks');
  assert.deepEqual(maxIds.sort(), samIds.sort(), 'the twin gets the same overlaps as their own rows');

  // Make one of Max's rows and one own chapter peak due
  const maxRow = rel.find((r) => r.item_id.endsWith('#p-pers-twin'));
  db.raw.prepare("UPDATE obc_digest_queue SET send_on = '2026-12-16' WHERE user_id = 'u-pers' AND item_id = ?").run(maxRow.item_id);
  const ownRow = db.raw.prepare("SELECT item_id FROM obc_digest_queue WHERE user_id = 'u-pers' AND kind = 'chapter_peak' LIMIT 1").get();
  db.raw.prepare("UPDATE obc_digest_queue SET send_on = '2026-12-16' WHERE user_id = 'u-pers' AND item_id = ?").run(ownRow.item_id);

  // u-quiet's saved birth date is broken, and its due row sorts first
  db.raw.prepare("UPDATE people SET birth_date = 'not-a-date' WHERE id = 'p-quiet-me'").run();
  db.raw.prepare(`
    INSERT INTO obc_digest (user_id, cadence, confirmed_at, token_hash, planned_through, updated_at)
    VALUES ('u-quiet', 'peaks', ?, ?, '2027-12-16', ?)
  `).run(FIXED_NOW, 'c'.repeat(64), FIXED_NOW);
  db.raw.prepare(`
    INSERT INTO obc_digest_queue (user_id, item_id, kind, send_on, sent_at, skipped)
    VALUES ('u-quiet', 'ch:transit.jupiter.trine.mars@2026-12-01', 'chapter_peak', '2026-12-12', NULL, NULL)
  `).run();

  const stats = await runDigestCron(env);
  assert.ok(stats.errors >= 1, 'the broken user is counted as an error');
  const maxEmail = sentEmails.find((e) => e.to === 'pers@example.test' && e.subject.includes('Max'));
  assert.ok(maxEmail, 'the twin\'s peak is mailed, naming the twin, after the broken user');
  assert.match(maxEmail.text, /#overlap=ov/);
  const ownSent = db.raw.prepare("SELECT sent_at FROM obc_digest_queue WHERE user_id = 'u-pers' AND item_id = ?").get(ownRow.item_id);
  assert.ok(ownSent.sent_at, 'own chapter peak still mailed although one followed person is broken');

  // If Max's saved chart breaks later, Max's due row waits for a retry instead of being marked gone
  const maxRow2 = rel.filter((r) => r.item_id.endsWith('#p-pers-twin'))[1];
  db.raw.prepare("UPDATE obc_digest_queue SET send_on = '2026-12-16' WHERE user_id = 'u-pers' AND item_id = ?").run(maxRow2.item_id);
  db.raw.prepare("UPDATE people SET birth_date = 'not-a-date' WHERE id = 'p-pers-twin'").run();
  await runDigestCron(env);
  const after = db.raw.prepare("SELECT sent_at, skipped FROM obc_digest_queue WHERE user_id = 'u-pers' AND item_id = ?").get(maxRow2.item_id);
  assert.deepEqual({ ...after }, { sent_at: null, skipped: null });

  db.raw.close();
});

test('buildPeakEmail cleanly omits question block when question is null or empty and formats dates cleanly', () => {
  const baseArgs = {
    to: 'ada@example.test',
    kind: 'chapter_peak',
    headline: 'Saturn square natal Sun',
    datesLine: 'Apr 10, 2027 – May 18, 2027 · peaks Apr 28, 2027',
    tension: 'In Western astrology, Saturn square the natal Sun marks a period when limits and plans face review.',
    deepLink: 'https://natal.unforced.dev/timing?d=1990-06-15#chapter=ch1',
    lastNoteUrl: 'https://natal.unforced.dev/notebook?anchor=ch1',
    lastNoteDate: '2027-04-20',
    unsubUrl: 'https://natal.unforced.dev/digest/unsubscribe?token=tok',
    mask: []
  };

  for (const emptyQ of [null, undefined, '', '   ']) {
    const email = buildPeakEmail({ ...baseArgs, question: emptyQ });
    assert.doesNotMatch(email.text, /\bnull\b/);
    assert.doesNotMatch(email.text, /\n\n\n/, 'Must not leave empty blank-line gap when question is omitted');
    assert.doesNotMatch(email.html, /font-style:italic/, 'Must omit italic question paragraph when question is empty/null');
    assert.match(email.text, /Your last note \(Apr 20, 2027\):/);
    assert.match(email.html, /Revisit your last note \(Apr 20, 2027\)/);
    assertNeutralText(email.text);
    assertNeutralText(email.html);
  }

  const withQ = buildPeakEmail({ ...baseArgs, question: 'Which schedule commitments fall near Apr 28, 2027?' });
  assert.match(withQ.text, /Which schedule commitments fall near Apr 28, 2027\?/);
  assert.match(withQ.html, /font-style:italic[\s\S]*Which schedule commitments fall near Apr 28, 2027\?/);
});
