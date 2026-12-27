/**
 * The daily digest job stays bounded and never mails twice: a capped number of due rows and
 * bonds per run, only the bond an email names, and each row claimed before its email leaves.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEnvelope, carriesBirthDetails, decodeShareUrl, peakScore, subjectRef } from '@natal/contract';
import { executeTool } from '../worker/mcp.js';
import { handleSync } from '../worker/sync.js';
import { wireToPerson, toContractPerson } from '../app/src/lib/store.js';
import { handleDigestApi, handleDigestConfirm, makeDigestToken, planDigestForUser, runDigestCron } from '../worker/digest.js';
import { makeD1, seedPerson } from './helpers/d1.js';

const TODAY = '2026-12-16T15:00:00.000Z';
const TOMORROW = '2026-12-17T15:00:00.000Z';
const ADA = { date: '1990-06-15', time: '14:30' };

function setup({ plannedThrough = '2027-12-16', self = true, followed = 0, others = 0 } = {}) {
  const users = ['u-1', ...Array.from({ length: others }, (_, i) => `o-${i}`)];
  const db = makeD1({ users });
  for (const id of users) {
    db.raw.prepare("INSERT INTO obc_digest (user_id, cadence, confirmed_at, token_hash, planned_through, updated_at) VALUES (?, 'peaks', ?, 'h', ?, ?)")
      .run(id, TODAY, plannedThrough, '2026-12-01T00:00:00.000Z');
  }
  if (self) seedPerson(db, { id: 'me', name: 'Ada', ...ADA, isSelf: 1 });
  for (let i = 0; i < followed; i++) {
    const id = `f-${String(i).padStart(2, '0')}`;
    seedPerson(db, { id, name: `Friend ${i}`, date: '1992-03-22', time: '09:15' });
    db.raw.prepare("UPDATE obc_person_meta SET relationship = 'friend' WHERE person_id = ?").run(id);
  }
  const mail = [];
  const env = {
    DB: db, NOW: TODAY, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', BETTER_AUTH_SECRET: 'digest-limit-test',
    SEND_EMAIL: { async send(m) { mail.push(m); } }
  };
  return { db, env, mail };
}
const queue = (db, itemId, { kind = 'chapter_peak', sendOn = '2026-12-16', userId = 'u-1' } = {}) =>
  db.raw.prepare('INSERT INTO obc_digest_queue (user_id, item_id, kind, send_on) VALUES (?, ?, ?, ?)').run(userId, itemId, kind, sendOn);
const rows = (db, where = '1') => db.raw.prepare(`SELECT * FROM obc_digest_queue WHERE ${where} ORDER BY item_id`).all();
const realChapter = () => buildEnvelope({
  kind: 'timing', now: TODAY, asOf: TODAY.slice(0, 10), detail: 'full', scan: 'full',
  person: { date: ADA.date, time: { certainty: 'exact', time: ADA.time }, lat: 40.015, lon: -105.2705, iana: 'America/Denver', utcOffset: -6 }
}).data.chapters.find((c) => peakScore(c) >= 0.6 && c.dateSpreadDays <= 3).id;

test('one run takes at most 60 due rows, oldest first, and late rows do not use up its places', async () => {
  const { db, env } = setup({ self: false, others: 20 });
  for (let i = 0; i < 100; i++) queue(db, `ch:due-${String(i).padStart(3, '0')}`, { userId: `o-${i % 20}` });
  for (let i = 0; i < 30; i++) queue(db, `ch:late-${i}`, { sendOn: '2026-12-08' });
  queue(db, 'ch:week-old', { sendOn: '2026-12-09' });

  const first = await runDigestCron(env);
  assert.deepEqual(first.skipped, { cap: 0, late: 30, gone: 60 });
  assert.equal(first.leftDue, 41, 'what did not fit is reported');
  assert.equal(rows(db, "item_id = 'ch:week-old'")[0].skipped, 'gone', 'seven days is not late yet');
  const second = await runDigestCron(env);
  assert.deepEqual([second.skipped.gone, second.leftDue], [41, 0]);
});

test('a person with many failing shared peaks still gets the one about their own chart', async () => {
  const { db, env, mail } = setup({ followed: 1 });
  db.raw.exec("UPDATE people SET birth_date = 'not-a-date' WHERE id = 'f-00'");
  for (let i = 0; i < 12; i++) queue(db, `ov:${i}#f-00`, { kind: 'relational_peak', sendOn: '2026-12-10' });
  queue(db, realChapter());
  assert.equal((await runDigestCron(env)).sent, 1);
  assert.match(mail[0].text, /chapter=/);
});

test('one person whose mail keeps failing cannot hold everyone else back', async () => {
  const { db, env, mail } = setup({ others: 1 });
  for (let i = 0; i < 80; i++) queue(db, `ch:stuck-${i}`, { userId: 'o-0', sendOn: '2026-12-10' });
  seedPerson(db, { userId: 'o-0', id: 'broken', name: 'Broken', date: 'not-a-date', isSelf: 1 });
  queue(db, realChapter());
  const stats = await runDigestCron(env);
  assert.equal(stats.errors, 10);
  assert.equal(stats.leftDue, 70, 'rows held back by the per-person cap count too');
  assert.equal(stats.sent, 1);
  assert.equal(mail[0].to, 'u-1@example.test');
});

test('planning takes 25 followed people a day and picks up where it stopped', async () => {
  const { db, env } = setup({ plannedThrough: null, followed: 26 });
  const planned = () => new Set(rows(db, "kind = 'relational_peak'").map((r) => r.item_id.split('#')[1]));
  const state = () => db.raw.prepare('SELECT planned_through FROM obc_digest').get().planned_through;

  db.resetStats();
  await runDigestCron(env);
  assert.equal(planned().size, 25);
  // D1 allows 1,000 queries per run; 50 people are planned and 60 rows sent in one.
  assert.ok(db.stats.queries <= 12, `${db.stats.queries} queries to plan one person`);
  assert.equal(state(), '2026-12-16>f-24', 'due again tomorrow, after the last one planned');
  const session = { user: { id: 'u-1', email: 'u-1@example.test' } };
  const status = await (await handleDigestApi(new Request('https://natal.unforced.dev/api/digest'), env, session)).json();
  assert.equal(status.plannedThrough, '2026-12-16', 'the API still answers with a date');

  // Someone already planned is deleted overnight: nobody after them is skipped.
  db.raw.exec("UPDATE people SET deleted_at = '2026-12-16' WHERE id = 'f-03'");
  await runDigestCron({ ...env, NOW: TOMORROW });
  assert.equal(planned().size, 26, 'the last one was reached');
  assert.equal(state(), '2027-12-18', 'the whole year is planned now');
});

test('someone who could not be planned in an early batch keeps the plan open', async () => {
  const { db, env } = setup({ plannedThrough: null, followed: 26 });
  db.raw.exec("UPDATE people SET birth_date = 'not-a-date' WHERE id = 'f-00'");
  const state = () => db.raw.prepare('SELECT planned_through FROM obc_digest').get().planned_through;
  await runDigestCron(env);
  assert.equal(state(), '2026-12-16>f-24!');
  await runDigestCron({ ...env, NOW: TOMORROW });
  assert.equal(state(), '2026-12-17', 'due again, from the start');
});

test('turning the digest on again plans from the first person, however close the old plan was to its end', async () => {
  const { db, env } = setup({ followed: 26 });
  const session = { user: { id: 'u-1', email: 'u-1@example.test' } };
  const post = (cadence, e) => handleDigestApi(new Request('https://natal.unforced.dev/api/digest', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cadence })
  }), e, session);
  const later = { ...env, NOW: '2027-12-15T15:00:00.000Z' };
  await post('off', later);
  assert.equal((await post('peaks', later)).status, 200);
  const { token_hash: hash } = db.raw.prepare('SELECT token_hash FROM obc_digest').get();
  const token = await makeDigestToken(later, 'confirm', 'u-1', hash);
  const res = await handleDigestConfirm(new Request(`https://natal.unforced.dev/digest/confirm?token=${encodeURIComponent(token)}`, { method: 'POST' }), later);
  assert.equal(res.status, 200);
  assert.equal(rows(db).length, 0, 'the button only saves the confirmation: planning takes seconds of CPU');
  assert.ok(db.raw.prepare('SELECT confirmed_at AS c FROM obc_digest').get().c);
  await runDigestCron(later);
  const planned = new Set(rows(db, "kind = 'relational_peak'").map((r) => r.item_id.split('#')[1]));
  assert.ok(planned.has('f-00') && planned.has('f-24') && !planned.has('f-25'), [...planned].join());
});

test('sending a shared peak reads and computes only the person it names', async () => {
  const { db, env, mail } = setup({ plannedThrough: null, followed: 6 });
  await runDigestCron(env);
  const item = rows(db, "item_id LIKE '%#f-03'")[0].item_id;
  db.raw.exec("UPDATE obc_digest_queue SET send_on = '2027-06-01'");
  db.raw.prepare("UPDATE obc_digest_queue SET send_on = '2026-12-16', sent_at = NULL, skipped = NULL WHERE item_id = ?").run(item);
  mail.length = 0;

  const read = new Set();
  const spy = (statement) => ({
    ...statement,
    bind: (...p) => spy(statement.bind(...p)),
    async all() { const r = await statement.all(); r.results.forEach((x) => x.birth_date && read.add(x.id)); return r; },
    async first() { const r = await statement.first(); if (r?.birth_date) read.add(r.id); return r; }
  });
  const stats = await runDigestCron({ ...env, DB: { prepare: (sql) => spy(db.prepare(sql)) } });
  assert.equal(stats.sent, 1);
  assert.match(mail[0].subject, /Friend 3/);
  assert.deepEqual([...read].sort(), ['f-03', 'me']);
});

test('a row is claimed before its email leaves, so an overlapping run cannot send it again', async () => {
  const { db, env } = setup();
  queue(db, realChapter());
  let sends = 0;
  let overlap;
  env.SEND_EMAIL.send = async () => {
    if (++sends > 1) return;
    assert.ok(rows(db)[0].sent_at, 'claimed already');
    overlap = await runDigestCron(env);
  };
  assert.equal((await runDigestCron(env)).sent, 1);
  assert.equal(overlap.sent, 0);
  assert.equal(sends, 1);
});

test('another run that claims the row first wins, and this one sends nothing', async () => {
  const { db, env, mail } = setup();
  queue(db, realChapter());
  db.beforeNextWrite(() => { /* the late sweep */ db.beforeNextWrite(() => {
    db.raw.exec("UPDATE obc_digest_queue SET sent_at = '2026-12-16T14:59:59.000Z'");
  }); });
  const stats = await runDigestCron(env);
  assert.equal(stats.sent, 0);
  assert.equal(stats.errors, 0);
  assert.equal(mail.length, 0);
});

test('a refused message gives the row back, and the next run sends it', async () => {
  const { db, env, mail } = setup();
  queue(db, realChapter());
  const works = env.SEND_EMAIL.send;
  env.SEND_EMAIL.send = async () => { throw Object.assign(new Error('slow down'), { code: 'E_RATE_LIMIT_EXCEEDED' }); };
  const failed = await runDigestCron(env);
  assert.deepEqual([failed.sent, failed.errors], [0, 1]);
  assert.deepEqual([rows(db)[0].sent_at, rows(db)[0].skipped], [null, null]);
  env.SEND_EMAIL.send = works;
  assert.equal((await runDigestCron({ ...env, NOW: TOMORROW })).sent, 1);
  assert.equal(mail.length, 1);
});

test('a message that may have been accepted before the error is never sent again', async () => {
  for (const code of [undefined, 'E_INTERNAL_SERVER_ERROR', 'E_DELIVERY_FAILED']) {
    const { db, env, mail } = setup();
    queue(db, realChapter());
    env.SEND_EMAIL.send = async (m) => { mail.push(m); throw Object.assign(new Error('timed out'), { code }); };
    const stats = await runDigestCron(env);
    assert.deepEqual([stats.sent, stats.errors], [0, 1], String(code));
    await runDigestCron({ ...env, NOW: TOMORROW });
    assert.equal(mail.length, 1, String(code));
    assert.ok(rows(db)[0].sent_at, 'and it counts toward the 30-day cap');
  }
});

test('due mail leaves before any planning, so a run cut short still sends it', async () => {
  const { db, env } = setup({ plannedThrough: null });
  queue(db, realChapter());
  let plannedAtSend;
  env.SEND_EMAIL.send = async () => { plannedAtSend = db.raw.prepare('SELECT planned_through AS p FROM obc_digest').get().p; };
  const stats = await runDigestCron(env);
  assert.deepEqual([stats.sent, stats.replanned, plannedAtSend], [1, 1, null]);
});

const plan = (db) => db.raw.prepare('SELECT planned_through AS p FROM obc_digest').get().p;
const syncIn = (db, changes) => handleSync({ DB: db }, { user: { id: 'u-1' } }, new Request('https://natal.unforced.dev/api/sync', { method: 'POST', body: JSON.stringify({ changes }) }));
const friend = (id, extra = {}) => ({
  id, name: id, birthDate: '1992-03-22', birthTime: '09:15', time: { certainty: 'exact' }, isSelf: false, relationship: 'friend',
  updatedAt: new Date().toISOString(), ...extra
});

test('following someone, or changing how, makes the plan due again; other edits do not', async () => {
  const { db, env } = setup();
  const reset = () => db.raw.exec("UPDATE obc_digest SET planned_through = '2027-12-16'");
  const step = async (change) => { await new Promise((r) => setTimeout(r, 3)); await syncIn(db, [change()]); const p = plan(db); reset(); return p; };
  assert.equal(await step(() => friend('stranger', { relationship: null })), '2027-12-16');
  assert.equal(await step(() => friend('sam')), null, 'someone new');
  assert.equal(await step(() => friend('sam', { name: 'Samuel' })), '2027-12-16', 'a rename');
  assert.equal(await step(() => friend('sam', { relationship: 'family' })), null, 'a new relationship');
  assert.equal(await step(() => friend('stranger')), null, 'a saved person now followed');
  assert.equal(await step(() => friend('sam', { relationship: 'friend', updatedAt: '2020-01-01T00:00:00.000Z' })), '2027-12-16', 'a stale push');

  const birth = { birthDate: '1990-01-01', birthTime: '08:00', utcOffset: 0, lat: 0, lon: 0 };
  const r = await executeTool('save_person', { name: 'Kit', relationship: 'friend', birth }, { env, userId: 'u-1', scopes: ['charts:write'], origin: 'https://natal.unforced.dev' });
  assert.ok(!r.isError);
  assert.equal(plan(db), null, 'someone an AI saved');

  await runDigestCron(env);
  assert.ok(rows(db, "item_id LIKE '%#sam'").length > 0, 'the next run plans their shared peaks');
});

test('someone followed while the plan is being made is not lost', async () => {
  for (const plannedThrough of [null, '2026-12-16>f-00']) {
    const { db, env } = setup({ plannedThrough, followed: 1 });
    db.beforeNextWrite(() => syncIn(db, [friend('a-new')])); // sorts before f-00
    await planDigestForUser(env, 'u-1', TODAY);
    assert.equal(plan(db), null, 'still due, from the start');
  }
});

test('a shared-peak email links by reference: forwarding it gives away nobody\'s birth', async () => {
  const { db, env, mail } = setup({ plannedThrough: null, followed: 1 });
  await planDigestForUser(env, 'u-1', TODAY);
  const item = rows(db, "kind = 'relational_peak'")[0].item_id;
  db.raw.exec("UPDATE obc_digest_queue SET send_on = '2027-06-01'");
  db.raw.prepare("UPDATE obc_digest_queue SET send_on = '2026-12-16' WHERE item_id = ?").run(item);
  await runDigestCron(env);
  assert.equal(mail.length, 1);
  assert.doesNotMatch(JSON.stringify(mail[0]), /1990-06-15|1992-03-22|14:30|14%3A30|09:15|09%3A15|40\.015|Boulder/);
  const link = /https:\S+\/bond\?\S+/.exec(mail[0].text)[0];
  assert.equal(carriesBirthDetails(link), false);
  assert.match(link, /#overlap=/);

  // The reader has both people saved, and the app finds them by the same references.
  const { changes } = await (await syncIn(db, [])).json();
  const refs = changes.map((w) => subjectRef(toContractPerson(wireToPerson(w))));
  const { refA, refB } = decodeShareUrl(link);
  assert.deepEqual([refA, refB].sort(), refs.sort());
});

test('a peak that is already today is not planned: its email could only leave tomorrow', async () => {
  const id = realChapter();
  const chapter = buildEnvelope({
    kind: 'timing', now: TODAY, asOf: TODAY.slice(0, 10), detail: 'full', scan: 'full',
    person: { date: ADA.date, time: { certainty: 'exact', time: ADA.time }, lat: 40.015, lon: -105.2705, iana: 'America/Denver', utcOffset: -6 }
  }).data.chapters.find((c) => c.id === id);
  const peak = chapter.peaks.at(-1);
  const dayBefore = new Date(Date.parse(peak) - 86_400_000).toISOString().slice(0, 10);
  for (const [day, planned] of [[dayBefore, 1], [peak, 0]]) {
    const { db, env } = setup({ plannedThrough: null });
    await planDigestForUser(env, 'u-1', `${day}T15:00:00.000Z`);
    assert.equal(rows(db).filter((r) => r.item_id === id).length, planned, day);
  }
});

test('the email for a chapter\'s second pass names that pass, not the first', async () => {
  const person = { date: ADA.date, time: { certainty: 'exact', time: ADA.time }, lat: 40.015, lon: -105.2705, iana: 'America/Denver', utcOffset: -6 };
  const chapters = (now) => buildEnvelope({ kind: 'timing', now, asOf: now.slice(0, 10), detail: 'full', scan: 'full', person }).data.chapters;
  const twice = chapters(TODAY).find((c) => c.peaks.length > 1 && c.dateSpreadDays <= 3 && peakScore(c) >= 0.6);
  const peak = twice.peaks[1];
  const sendOn = new Date(Date.parse(peak) - 3 * 86_400_000).toISOString().slice(0, 10);
  const label = new Date(peak).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const dayBefore = new Date(Date.parse(sendOn) - 86_400_000).toISOString().slice(0, 10);
  for (const day of [sendOn, dayBefore]) { // planned a day off: the birth time was corrected since
    const { db, env, mail } = setup({ plannedThrough: '2029-01-01' });
    queue(db, twice.id, { sendOn: day });
    await runDigestCron({ ...env, NOW: `${day}T15:00:00.000Z` });
    assert.equal(mail.length, 1);
    assert.ok(mail[0].text.includes(`peaks ${label}`), mail[0].text);
  }
});
