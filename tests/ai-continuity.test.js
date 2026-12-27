/**
 * AI continuity and polish regression tests:
 * - get_my_context MCP tool + natal://me/context resource (<= 1,500 BPE tok, 1 unit, needsSelf, privacy)
 * - natal://account resource (0 units, quota & notesMcp entitlement)
 * - Hydrated read_notes + recentNotes (personName, otherPersonName, anchorLabel, anchorValue, anchorEditorialId)
 * - lookup_reference (& deprecated get_editorial alias) for natal.gk.*, gk.N, gate.N
 * - team / people[] anchor metadata on save_note & read_notes (plus hidden-member isolation)
 * - Explicit city disambiguation (nameAmbiguous + alternatives[]) in resolve_place, check_places, and inline birth objects
 * - Full Markdown export parity (dailySkyNote, Vedic D9 navamsha/vargottama, humanDesignSky, geneKeysPulse)
 * - Ref-only ?private=1 Link: header fix (no broken alternate URLs that 400)
 * - /llms.txt (< 5,800 chars), tools/list (< 4,400 BPE), summary ceilings (<= 2,000 BPE)
 * - Non-duplicated Vedic trace text (house shown, diff-only alternatives)
 * - Bond uncertainty callout helper logic (exact people omitted, card omitted when both exact)
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  buildEnvelope,
  buildBondEnvelope,
  buildHumanDesignSky,
  buildGeneKeysPulse,
  GK_CREDIT,
  renderMarkdown,
  assertNeutral,
  assertNeutralText
} from '@natal/contract';
import { defaultHandler } from '../worker/handler.js';
import { resolvePlace } from '../worker/places.js';
import {
  executeTool,
  handleMcpRequest,
  listToolsForScopes,
  estimateBpeTokens,
  MCP_COMPACT_TOKEN_CEILING,
  MCP_CONTEXT_TOKEN_CEILING
} from '../worker/mcp.js';
import { LLMS_TXT } from '../worker/llms.js';
import { tracedText } from '../app/src/lib/trace-text.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FIXED_NOW = '2026-12-19T19:00:00.000Z';
const ORIGIN = 'https://natal.unforced.dev';

function makeLocalD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const migDir = join(ROOT, 'migrations');
  for (const f of readdirSync(migDir).filter((n) => n.endsWith('.sql')).sort()) {
    db.exec(readFileSync(join(migDir, f), 'utf8'));
  }
  db.prepare(
    'INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)'
  ).run('u-1', 'Maya Lin', 'maya@example.test', FIXED_NOW, FIXED_NOW);
  return {
    raw: db,
    prepare(sql) {
      const stmt = db.prepare(sql);
      return {
        async first() { return stmt.get() ?? null; },
        bind(...params) {
          return {
            async first() { return stmt.get(...params) ?? null; },
            async all() { return { results: stmt.all(...params) }; },
            async run() { return stmt.run(...params); }
          };
        }
      };
    }
  };
}

async function rpc(env, msg, scopes = ['charts:read', 'charts:write', 'notes:read', 'notes:write']) {
  const req = new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(msg)
  });
  const res = await handleMcpRequest(req, env, {
    props: { userId: 'u-1', email: 'maya@example.test', clientId: 'claude', clientName: 'Claude Desktop', scope: scopes, resource: `${ORIGIN}/mcp` }
  });
  assert.equal(res.status, 200);
  return res.json();
}

function seedPeople(db) {
  const insertP = db.raw.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES ('u-1', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertM = db.raw.prepare(`
    INSERT INTO obc_person_meta (user_id, person_id, time_certainty, time_window_start, time_window_end, relationship, is_self, updated_at)
    VALUES ('u-1', ?, ?, NULL, NULL, ?, ?, ?)
  `);
  insertP.run('p-maya', 'Maya Lin', '1990-04-12', '14:30', 0, 40.7128, -74.006, -4, 'America/New_York', 'New York, New York, United States', 1, FIXED_NOW, FIXED_NOW);
  insertM.run('p-maya', 'exact', null, 1, FIXED_NOW);
  insertP.run('p-ravi', 'Ravi Shah', '1988-11-02', '06:15', 0, 19.076, 72.8777, 5.5, 'Asia/Kolkata', 'Mumbai, Maharashtra, India', 1, FIXED_NOW, FIXED_NOW);
  insertM.run('p-ravi', 'exact', 'cofounder', 0, FIXED_NOW);
  insertP.run('p-kai', 'Kai Sato', '1994-04-12', '20:40', 0, 35.6762, 139.6503, 9, 'Asia/Tokyo', 'Tokyo, Japan', 1, FIXED_NOW, FIXED_NOW);
  insertM.run('p-kai', 'exact', 'friend', 0, FIXED_NOW);
  insertP.run('p-hidden', 'CANARY_HIDDEN_PERSON', '1970-01-01', '12:00', 1, null, null, null, null, null, 0, FIXED_NOW, FIXED_NOW);
  insertM.run('p-hidden', 'unknown', 'family', 0, FIXED_NOW);
}

test('get_my_context and natal://me/context stay <= 1,500 BPE tokens, meter 1 unit, hydrate notes, hide private rows, and handle needsSelf', async () => {
  const db = makeLocalD1();
  const env = { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW, ENABLE_EXTERNAL_GEOCODE: 'false' };

  // 1. Before any isSelf person exists -> { needsSelf: true }
  const noSelfRes = await rpc(env, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_my_context', arguments: {} } });
  const noSelfData = JSON.parse(noSelfRes.result.content[0].text);
  assert.equal(noSelfData.me.needsSelf, true);
  assert.equal(noSelfData.timingNow, null);
  assert.equal(noSelfData.account.monthlyLimit, 1000);
  assert.equal(noSelfData.account.remainingUnits, 999);
  assert.equal(noSelfData.account.notesMcp, 'read+write');

  // Seed visible + hidden people + visible + hidden notes
  seedPeople(db);
  db.raw.prepare(`
    INSERT INTO obc_notes (user_id, id, person_id, other_person_id, anchor_kind, anchor_id, anchor_date, body, author, ai_client, ai_access, created_at, updated_at)
    VALUES ('u-1', ?, ?, ?, ?, ?, '2026-12-19', ?, 'person', NULL, ?, ?, ?)
  `).run('n-gk', 'p-maya', null, 'calc', 'natal.gk.life-work', 'Checking in on my Life\'s Work sphere.', 1, '2026-12-19T18:00:00Z', '2026-12-19T18:00:00Z');
  db.raw.prepare(`
    INSERT INTO obc_notes (user_id, id, person_id, other_person_id, anchor_kind, anchor_id, anchor_date, body, author, ai_client, ai_access, created_at, updated_at)
    VALUES ('u-1', ?, ?, ?, ?, ?, '2026-12-19', ?, 'person', NULL, ?, ?, ?)
  `).run('n-secret', 'p-hidden', null, 'calc', 'natal.hd.type', 'CANARY_HIDDEN_NOTE', 0, '2026-12-19T18:30:00Z', '2026-12-19T18:30:00Z');
  db.raw.prepare(`
    INSERT INTO obc_notes (user_id, id, person_id, other_person_id, anchor_kind, anchor_id, anchor_date, body, author, ai_client, ai_access, created_at, updated_at)
    VALUES ('u-1', ?, ?, ?, ?, ?, '2026-12-19', ?, 'ai', 'Claude Desktop', ?, ?, ?)
  `).run('n-bond', 'p-maya', 'p-ravi', 'bond', null, 'Great cofounder conversation.', 1, '2026-12-19T18:10:00Z', '2026-12-19T18:10:00Z');

  // Add 4 more visible notes to verify recentNotes caps at 5
  for (let i = 1; i <= 4; i++) {
    db.raw.prepare(`
      INSERT INTO obc_notes (user_id, id, person_id, anchor_kind, anchor_id, body, author, ai_access, created_at, updated_at)
      VALUES ('u-1', ?, 'p-maya', 'date', NULL, ?, 'person', 1, ?, ?)
    `).run(`n-extra-${i}`, `Reflection note ${i}`, `2026-12-1${i}T12:00:00Z`, `2026-12-1${i}T12:00:00Z`);
  }

  // 2. Call get_my_context (unit 2)
  const ctxRes = await rpc(env, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_my_context', arguments: {} } });
  assert.ok(!ctxRes.result.isError, ctxRes.result.content[0].text);
  const rawTxt = ctxRes.result.content[0].text;
  const bpe = estimateBpeTokens(rawTxt);
  assert.ok(bpe <= MCP_CONTEXT_TOKEN_CEILING, `get_my_context exceeded ${MCP_CONTEXT_TOKEN_CEILING} BPE: ${bpe}`);
  assert.doesNotMatch(rawTxt, /CANARY_HIDDEN_PERSON|CANARY_HIDDEN_NOTE/);

  const data = JSON.parse(rawTxt);
  assert.equal(data.me.name, 'Maya Lin');
  assert.ok(data.me.astro.sun);
  assert.ok(data.me.astro.moon);
  assert.ok(data.me.hd.type);
  assert.ok(data.me.hd.profile);
  assert.ok(data.me.gk.lifeWork.includes('/'));
  assert.ok(data.me.vedic.moon);
  assert.ok(data.me.vedic.mahadasha);
  assert.ok(data.timingNow.hdSky);
  assert.ok(data.timingNow.gkPulse.sun);
  assert.match(data.attribution, /genekeys\.com/);
  assert.equal(data.recentNotes.length, 5);
  assert.equal(data.people.length, 3);
  assert.ok(data.people.every((p) => !('birthDate' in p)));
  assert.equal(data.account.remainingUnits, 998);

  const gkNote = data.recentNotes.find((n) => n.id === 'n-gk');
  assert.equal(gkNote.personName, 'Maya Lin');
  assert.equal(gkNote.anchorLabel, "Life's Work");
  assert.match(gkNote.anchorValue, /^Key 42\.2$/);
  assert.equal(gkNote.anchorEditorialId, 'hexagram.42');

  const bondNote = data.recentNotes.find((n) => n.id === 'n-bond');
  assert.equal(bondNote.personName, 'Maya Lin');
  assert.equal(bondNote.otherPersonName, 'Ravi Shah');

  // 3. Scope check: without notes:read, recentNotes is empty and never leaks
  const roRes = await rpc(env, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_my_context', arguments: {} } }, ['charts:read']);
  const roData = JSON.parse(roRes.result.content[0].text);
  assert.deepEqual(roData.recentNotes, []);
  assert.equal(roData.notesAccess, false);
  assert.equal(roData.account.remainingUnits, 997);

  // 4. Resource natal://me/context (unit 4)
  const rCtx = await rpc(env, { jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: 'natal://me/context' } });
  const rCtxTxt = rCtx.result.contents[0].text;
  assert.ok(estimateBpeTokens(rCtxTxt) <= MCP_CONTEXT_TOKEN_CEILING);
  assert.equal(JSON.parse(rCtxTxt).account.remainingUnits, 996);

  // 5. Resource natal://account (0 units)
  const rAcct = await rpc(env, { jsonrpc: '2.0', id: 5, method: 'resources/read', params: { uri: 'natal://account' } });
  const acct = JSON.parse(rAcct.result.contents[0].text);
  assert.equal(acct.plan, 'beta');
  assert.equal(acct.usedUnits, 4);
  assert.equal(acct.remainingUnits, 996);
  assert.equal(acct.monthlyLimit, 1000);
  assert.equal(acct.notesMcp, 'read+write');

  db.raw.close();
});

test('hydrated read_notes, team/people[] anchors on save_note, and hidden-member isolation', async () => {
  const db = makeLocalD1();
  seedPeople(db);
  const env = { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };

  // Save a team note referencing 3 people
  const saved = await rpc(env, {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: {
      name: 'save_note',
      arguments: {
        body: 'Penta sync notes for the trio.',
        people: ['Maya Lin', 'Ravi Shah', 'Kai Sato'],
        anchor_kind: 'team',
        anchor_date: '2026-12-19'
      }
    }
  });
  assert.ok(!saved.result.isError, saved.result.content[0].text);
  const sn = JSON.parse(saved.result.content[0].text);
  assert.equal(sn.saved, true);
  assert.equal(sn.note.anchorKind, 'team');
  assert.equal(sn.note.anchorLabel, 'Team: Maya Lin, Ravi Shah, Kai Sato');
  assert.deepEqual(sn.note.people.map((p) => p.name), ['Maya Lin', 'Ravi Shah', 'Kai Sato']);

  // Filtering read_notes by the 3rd team member (Kai Sato) finds the team note!
  const kaiNotes = JSON.parse((await rpc(env, {
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'read_notes', arguments: { person: 'Kai Sato' } }
  })).result.content[0].text);
  assert.equal(kaiNotes.notes.length, 1);
  assert.equal(kaiNotes.notes[0].id, sn.note.id);

  // if Ravi's ai_access is turned off later, the entire shared team note is excluded
  // (0 leak of body, otherPersonId, anchorId, or Ravi's name).
  db.raw.prepare("UPDATE people SET ai_access = 0 WHERE id = 'p-ravi'").run();
  const afterHide = JSON.parse((await rpc(env, {
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'read_notes', arguments: {} }
  })).result.content[0].text);
  const found = afterHide.notes.find((n) => n.id === sn.note.id);
  assert.equal(found, undefined);
  assert.doesNotMatch(JSON.stringify(afterHide), /Ravi Shah|p-ravi|Penta sync notes for the trio\./);

  db.raw.close();
});

test('lookup_reference (and get_editorial alias) resolve natal.gk.*, gk.N, and gate.N', async () => {
  const db = makeLocalD1();
  seedPeople(db);
  const env = { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };

  // gk.42 & gate.42 resolve to hexagram.42
  const r1 = JSON.parse((await rpc(env, {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'lookup_reference', arguments: { ids: ['gk.42', 'gate.61', 'natal.gk.life-work'], person: 'Maya Lin' } }
  })).result.content[0].text);
  assert.deepEqual(r1.resolved['gk.42'], ['hexagram.42']);
  assert.deepEqual(r1.resolved['gate.61'], ['hexagram.61']);
  assert.deepEqual(r1.resolved['natal.gk.life-work'], ['hexagram.42']);
  assert.ok(r1.entries['hexagram.42']?.headline);
  assert.ok(r1.entries['hexagram.61']?.headline);
  assert.deepEqual(r1.unresolved, []);

  // Without person, natal.gk.* defaults to isSelf (Maya Lin, Key 42) when charts:read is granted
  const r2 = JSON.parse((await rpc(env, {
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'lookup_reference', arguments: { ids: ['natal.gk.life-work'] } }
  })).result.content[0].text);
  assert.deepEqual(r2.unresolved, []);
  assert.deepEqual(r2.resolved['natal.gk.life-work'], ['hexagram.42']);

  // Without charts:read, natal.gk.* stays unresolved with a helpful hint
  const r2NoChart = JSON.parse((await rpc(env, {
    jsonrpc: '2.0', id: 20, method: 'tools/call',
    params: { name: 'lookup_reference', arguments: { ids: ['natal.gk.life-work'] } }
  }, ['notes:read'])).result.content[0].text);
  assert.deepEqual(r2NoChart.unresolved, ['natal.gk.life-work']);
  assert.match(r2NoChart.hints['natal.gk.life-work'], /person/i);

  // Deprecated get_editorial alias supports the exact same aliases
  const r3 = JSON.parse((await rpc(env, {
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'get_editorial', arguments: { ids: ['natal.gk.life-work'], person: 'Maya Lin' } }
  })).result.content[0].text);
  assert.deepEqual(r3.resolved['natal.gk.life-work'], ['hexagram.42']);

  db.raw.close();
});

test('city disambiguation: nameAmbiguous + alternatives in resolve_place, check_places, and inline birth objects (New York stays unambiguous)', async () => {
  const env = { STAGING: 'true', NOW: FIXED_NOW, ENABLE_EXTERNAL_GEOCODE: 'false' };
  const ctx = { env, userId: null, scopes: ['charts:read'], origin: ORIGIN };

  for (const [q, minAlts] of [['Portland', 2], ['Springfield', 3], ['San Jose', 2]]) {
    const r = await resolvePlace(q, { env });
    assert.equal(r.nameAmbiguous, true, `${q} should be nameAmbiguous`);
    assert.ok(r.alternatives.length >= minAlts, `${q} alternatives: ${JSON.stringify(r.alternatives)}`);
  }
  const ny = await resolvePlace('New York', { env });
  assert.equal(ny.nameAmbiguous, false, 'New York must not be flagged ambiguous because of Buffalo/Rochester');
  const pdx = await resolvePlace('Portland, OR', { env });
  assert.equal(pdx.nameAmbiguous, false);

  // resolve_place MCP tool exposes nameAmbiguous + alternatives
  const rp = JSON.parse((await executeTool('resolve_place', { query: 'Portland' }, ctx)).content[0].text);
  assert.equal(rp.nameAmbiguous, true);
  assert.ok(rp.alternatives.some((a) => /Oregon/.test(a)) && rp.alternatives.some((a) => /Maine/.test(a)));

  // check_places flags ambiguous cities without dropping unambiguous ones
  const cp = JSON.parse((await executeTool('check_places', {
    person: { birthDate: '1990-04-12', birthTime: '14:30', place: 'New York, NY', iana: 'America/New_York', lat: 40.7128, lon: -74.006, utcOffset: -4 },
    cities: ['Portland', 'Lisbon']
  }, ctx)).content[0].text);
  const port = cp.cities.find((c) => /Portland/.test(c.name));
  const lisb = cp.cities.find((c) => /Lisbon/.test(c.name));
  assert.equal(port.nameAmbiguous, true);
  assert.ok(port.warning);
  assert.equal(lisb.nameAmbiguous, undefined);

  // Inline birth object with unqualified ambiguous place is rejected (never silently picks Portland OR or San Jose CA)
  const ambInline = await executeTool('get_profile', {
    person: { birthDate: '1990-04-12', birthTime: '14:30', place: 'Springfield' }
  }, ctx);
  assert.equal(ambInline.isError, true);
  assert.match(ambInline.content[0].text, /multiple cities/i);
  assert.match(ambInline.content[0].text, /Illinois/);
  assert.match(ambInline.content[0].text, /Massachusetts/);
  assert.match(ambInline.content[0].text, /Missouri/);

  // Unknown-time unresolved place still errors cleanly only for timed births (never silent UTC+0)
  const timedUnresolved = await executeTool('get_profile', {
    person: { birthDate: '1990-04-12', birthTime: '14:30', place: 'Nowherelandia' }
  }, ctx);
  assert.equal(timedUnresolved.isError, true);
  assert.match(timedUnresolved.content[0].text, /Could not resolve/);
});

test('renderMarkdown parity: dailySkyNote, Vedic D9 navamsha/vargottama, humanDesignSky, and geneKeysPulse', async () => {
  const person = { date: '1990-04-12', time: { certainty: 'exact', time: '14:30' }, lat: 40.7128, lon: -74.006, iana: 'America/New_York' };
  const profile = buildEnvelope({ kind: 'profile', person, now: FIXED_NOW, detail: 'standard' });
  const profMd = renderMarkdown(profile);
  assert.match(profMd, /## Today's sky note/);
  assert.match(profMd, /## Vedic D9 \(Navamsha\)/);
  assert.match(profMd, /\| Sun \| Meena \(Pisces\) \| 12 \| yes \|/);

  // Zero-auth /timing.md includes humanDesignSky, geneKeysPulse, dailySkyNote, and GK credit
  const tRes = await defaultHandler.fetch(
    new Request(`${ORIGIN}/timing.md?d=1990-04-12&t=14:30&tz=-4&lat=40.7128&lon=-74.006&iana=America/New_York&from=2026-12-12&to=2026-12-26`),
    { STAGING: 'true', NOW: FIXED_NOW }
  );
  assert.equal(tRes.status, 200);
  const tMd = await tRes.text();
  assert.match(tMd, /## Today's sky note/);
  assert.match(tMd, /### Human Design transit activations/);
  assert.match(tMd, /Temporarily defined centers:/);
  assert.match(tMd, /## Gene Keys transit pulse/);
  assert.match(tMd, /Natal sphere resonances:/);
  assert.match(tMd, /genekeys\.com/);
  assertNeutralText(tMd);

  // Direct renderMarkdown on timing envelope carrying humanDesignSky + geneKeysPulse
  const timing = buildEnvelope({ kind: 'timing', person, now: FIXED_NOW, detail: 'summary', scan: { from: '2026-12-12', to: '2026-12-26' } });
  const withRich = {
    ...timing,
    data: {
      ...timing.data,
      humanDesignSky: buildHumanDesignSky(profile.data.systems.hd, timing.asOf, { certainty: 'exact' }),
      geneKeysPulse: buildGeneKeysPulse(profile.data.systems.gk, timing.asOf, { scheduleCount: 3 })
    },
    attribution: { ...(timing.attribution || {}), geneKeys: { ...GK_CREDIT } }
  };
  const directMd = renderMarkdown(withRich);
  assert.match(directMd, /### Human Design transit activations/);
  assert.match(directMd, /## Gene Keys transit pulse/);
});

test('ref-only ?private=1 HTML route omits broken .json/.md Link alternates', async () => {
  const env = {
    STAGING: 'true',
    NOW: FIXED_NOW,
    ASSETS: {
      async fetch() {
        return new Response('<!doctype html><html><head><title>Natal</title></head><body>SPA</body></html>', {
          headers: { 'content-type': 'text/html; charset=utf-8' }
        });
      }
    }
  };
  for (const path of ['/chart?private=1', '/chart?p=p_54cpo5qf5a4y&neutral=1&private=1', '/bond?private=1']) {
    const res = await defaultHandler.fetch(new Request(`${ORIGIN}${path}`), env);
    assert.equal(res.status, 200, path);
    const link = res.headers.get('link') || '';
    assert.doesNotMatch(link, /rel="alternate"/, `${path} must not advertise broken alternate Link: ${link}`);
    assert.match(link, /\/llms\.txt>; rel="describedby"/);
    const html = await res.text();
    assert.doesNotMatch(html, /rel="alternate"/, `${path} must not emit broken <link rel="alternate">`);
  }
});

test('/llms.txt < 5,800 chars, tools/list <= 4,400 BPE, and summary ceilings <= 2,000 BPE (with GK triads & chapter headlines)', async () => {
  assert.ok(LLMS_TXT.length < 5800, `/llms.txt length ${LLMS_TXT.length} should be < 5800`);
  const tools = listToolsForScopes(['charts:read', 'charts:write', 'notes:read', 'notes:write']);
  assert.equal(tools.length, 14);
  assert.ok(estimateBpeTokens(JSON.stringify(tools)) <= 4400);

  const env = { NOW: FIXED_NOW, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', ENABLE_EXTERNAL_GEOCODE: 'false' };
  const ctx = { env, userId: null, scopes: ['charts:read'], origin: ORIGIN };
  const MAYA = { birthDate: '1990-04-12', birthTime: '14:30', place: 'New York, New York, United States', lat: 40.7128, lon: -74.006, iana: 'America/New_York', utcOffset: -4 };
  const JORDAN = { birthDate: '1991-05-18', birthTime: '04:20', place: 'Denver, Colorado', lat: 39.7392, lon: -104.9903, iana: 'America/Denver', utcOffset: -6 };
  const RAVI = { birthDate: '1988-11-02', birthTime: '06:15', place: 'Mumbai, Maharashtra, India', lat: 19.076, lon: 72.8777, iana: 'Asia/Kolkata', utcOffset: 5.5 };
  const KAI = { birthDate: '1994-04-12', birthTime: '20:40', place: 'Tokyo, Japan', lat: 35.6762, lon: 139.6503, iana: 'Asia/Tokyo', utcOffset: 9 };

  for (const [label, tool, args] of [
    ['get_profile(Maya)', 'get_profile', { person: MAYA, detail: 'summary' }],
    ['get_timing(Maya,week)', 'get_timing', { person: MAYA, from: '2026-12-19', to: '2026-12-26', detail: 'summary' }],
    ['get_timing(Jordan,full)', 'get_timing', { person: JORDAN, detail: 'summary' }],
    ['get_bond(Maya+Ravi)', 'get_bond', { a: MAYA, b: RAVI, context: 'cofounder', detail: 'summary' }],
    ['check_places(Maya+Ravi)', 'check_places', { person: MAYA, partner: RAVI, cities: ['Lisbon', 'Boulder'], detail: 'summary' }],
    ['analyze_team(4p)', 'analyze_team', { people: [MAYA, JORDAN, RAVI, KAI], detail: 'summary' }]
  ]) {
    const r = await executeTool(tool, args, ctx);
    assert.ok(!r.isError, `${label}: ${r.content[0].text}`);
    const txt = r.content[0].text;
    const bpe = estimateBpeTokens(txt);
    assert.ok(bpe <= MCP_COMPACT_TOKEN_CEILING, `${label}: ${bpe} > ${MCP_COMPACT_TOKEN_CEILING}`);
    assertNeutral(JSON.parse(txt));
  }

  const prof = JSON.parse((await executeTool('get_profile', { person: MAYA, detail: 'summary' }, ctx)).content[0].text);
  assert.match(prof.data.systems.gk[0].value, / · .+ · .+ · /);
  assert.match(prof.attribution, /genekeys\.com/);

  const team = JSON.parse((await executeTool('analyze_team', { people: [MAYA, JORDAN, RAVI, KAI], detail: 'summary' }, ctx)).content[0].text);
  assert.ok(Array.isArray(team.rules) && team.rules.length >= 1);

  const tim = JSON.parse((await executeTool('get_timing', { person: JORDAN, detail: 'summary' }, ctx)).content[0].text);
  assert.ok(tim.data.chapters.some((c) => c.headline), 'timing summary chapters carry concise headline');
});

test('Vedic trace text avoids duplicating sign and nakshatra when only house changes', () => {
  const exact = { date: '1990-04-12', time: { certainty: 'exact', time: '14:30' }, lat: 40.7128, lon: -74.006, iana: 'America/New_York' };
  const chord = buildEnvelope({ kind: 'chord', body: 'sun', person: exact, now: FIXED_NOW, detail: 'standard' });
  const vedic = chord.data.notations.find((n) => n.system === 'vedic');
  const txt = tracedText(vedic);
  assert.equal(txt, '28°52′ Meena (Pisces) · Revati · House 8 (or: House 9)');
  assert.equal((txt.match(/Revati/g) || []).length, 1);
});

test('bond uncertainty filter logic omits exact-time people and omits banner when both exact', () => {
  const maya = { name: 'Maya', date: '1990-04-12', time: { certainty: 'exact', time: '14:30' }, lat: 40.7128, lon: -74.006, iana: 'America/New_York' };
  const ravi = { name: 'Ravi', date: '1988-11-02', time: { certainty: 'exact', time: '06:15' }, lat: 19.076, lon: 72.8777, iana: 'Asia/Kolkata' };
  const sam = { name: 'Sam', date: '1992-03-22', time: { certainty: 'unknown' }, lat: 19.076, lon: 72.8777, iana: 'Asia/Kolkata' };

  const bothExact = buildBondEnvelope({ a: maya, b: ravi, now: FIXED_NOW, detail: 'standard' });
  const exactHasUnc = bothExact.uncertainty[0].birthTime.certainty !== 'exact' || bothExact.uncertainty[1].birthTime.certainty !== 'exact';
  assert.equal(exactHasUnc, false);

  const mixed = buildBondEnvelope({ a: maya, b: sam, now: FIXED_NOW, detail: 'standard' });
  const filtered = mixed.data.limits.filter((l) => l.who === 'both' || l.certainty !== 'exact');
  assert.ok(filtered.some((l) => /Sam/.test(l.note)));
  assert.ok(filtered.every((l) => !/Maya's birth time is taken as exact/.test(l.note)));
});
