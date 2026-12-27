/**
 * Privacy and import consistency regression tests:
 * 1. Note privacy: notes with obc_notes.ai_access = 1 referencing a hidden
 *    (people.ai_access = 0), deleted, or nonexistent person (via person_id, other_person_id,
 *    or team:<ids>) are excluded from get_my_context, natal://me/context, read_notes
 *    (full-scope and notes:read-only, with accurate pagination), and natal://notes/recent.
 * 2. lookupSavedPersonRow refuses hidden/missing names/ids without echoing query.
 * 3. HIGH JSON import preserves aiAccess / ai_access (strict boolean), isSelf, category, notes,
 *    and round-trips losslessly with serializePeopleBackup().
 * 4. MEDIUM import checks: duplicate detection (in-batch + vs existing), unparsed time warnings
 *    ("morning", "afternoon", malformed window), DST overlap/gap preservation & warnings, and
 *    clearer unresolved-row banner copy.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { handleMcpRequest } from '../worker/mcp.js';
import {
  parsePeopleImport,
  annotateImportDuplicates,
  serializePeopleBackup
} from '../app/src/lib/people-import.js';
import {
  placeFieldsFromHit,
  checkDstAmbiguity,
  findDstWarnings,
  findPlaceIssues
} from '../app/src/lib/place-check.js';
import { resolveOffsetLocal } from '../app/src/lib/places.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FIXED_NOW = '2026-12-20T09:00:00.000Z';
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
  ).run('u-1', 'Jordan Test', 'jordan@example.test', FIXED_NOW, FIXED_NOW);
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
    props: {
      userId: 'u-1',
      email: 'jordan@example.test',
      clientId: 'claude',
      clientName: 'Claude Desktop',
      scope: scopes,
      resource: `${ORIGIN}/mcp`
    }
  });
  assert.equal(res.status, 200);
  return res.json();
}

function seedPrivacyFixture(db) {
  const insertP = db.raw.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at, deleted_at)
    VALUES ('u-1', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertMeta = db.raw.prepare(`
    INSERT INTO obc_person_meta (user_id, person_id, time_certainty, relationship, is_self, updated_at)
    VALUES ('u-1', ?, 'exact', ?, ?, ?)
  `);
  insertP.run('p-self', 'Maya Lin', '1990-06-15', '14:30', 40.015, -105.2705, -6, 'America/Denver', 'Boulder, Colorado', 1, FIXED_NOW, FIXED_NOW, null);
  insertMeta.run('p-self', 'self', 1, FIXED_NOW);
  insertP.run('p-vis', 'Ravi Patel', '1988-02-11', '09:15', 51.5074, -0.1278, 0, 'Europe/London', 'London, United Kingdom', 1, FIXED_NOW, FIXED_NOW, null);
  insertMeta.run('p-vis', 'cofounder', 0, FIXED_NOW);
  insertP.run('p-peer', 'Clara Vance', '1992-03-22', '11:00', 40.7128, -74.006, -5, 'America/New_York', 'New York, United States', 1, FIXED_NOW, FIXED_NOW, null);
  insertMeta.run('p-peer', 'friend', 0, FIXED_NOW);
  // Starts visible, then user toggles ai_access = 0 after shared notes already exist.
  insertP.run('p-target', 'XantheSecretName', '1985-08-08', '16:20', 48.8566, 2.3522, 2, 'Europe/Paris', 'Paris, France', 1, FIXED_NOW, FIXED_NOW, null);
  insertMeta.run('p-target', 'family', 0, FIXED_NOW);
  // Soft-deleted person row that still has ai_access = 1.
  insertP.run('p-deleted', 'DeletedGhostName', '1979-01-19', '08:00', 35.6762, 139.6503, 9, 'Asia/Tokyo', 'Tokyo, Japan', 1, FIXED_NOW, FIXED_NOW, '2026-12-19T00:00:00Z');

  const insertN = db.raw.prepare(`
    INSERT INTO obc_notes (user_id, id, person_id, other_person_id, anchor_kind, anchor_id, anchor_date, body, author, ai_access, created_at, updated_at)
    VALUES ('u-1', ?, ?, ?, ?, ?, '2026-12-19', ?, 'person', 1, ?, ?)
  `);

  // Shared notes referencing p-target (via person_id, other_person_id, 3-person team:, spaced team:)
  insertN.run('n-primary', 'p-target', null, 'calc', 'natal.hd.type', 'CANARY_PRIMARY_HIDDEN_BODY', '2026-12-19T22:00:00Z', '2026-12-19T22:00:00Z');
  insertN.run('n-other', 'p-vis', 'p-target', 'bond', null, 'CANARY_OTHER_HIDDEN_BODY', '2026-12-19T21:00:00Z', '2026-12-19T21:00:00Z');
  insertN.run('n-team', 'p-self', null, 'team', 'team:p-self,p-vis,p-target|triad', 'CANARY_TEAM_HIDDEN_BODY', '2026-12-19T19:00:00Z', '2026-12-19T19:00:00Z');
  insertN.run('n-team-spaced', 'p-self', null, 'team', 'team:p-self, p-target|spaced', 'CANARY_SPACED_TEAM_HIDDEN_BODY', '2026-12-19T17:30:00Z', '2026-12-19T17:30:00Z');
  // Deleted-person and nonexistent-team-member notes (must also fail closed)
  insertN.run('n-deleted', 'p-deleted', null, 'calc', 'natal.hd.type', 'CANARY_DELETED_PERSON_BODY', '2026-12-19T20:30:00Z', '2026-12-19T20:30:00Z');
  insertN.run('n-team-ghost', 'p-self', null, 'team', 'team:p-self,p-nonexistent|ghost', 'CANARY_GHOST_TEAM_BODY', '2026-12-19T17:00:00Z', '2026-12-19T17:00:00Z');

  // Four visible notes interleaved around hidden rows to prove pagination never under-fills.
  insertN.run('n-vis-1', 'p-self', null, 'calc', 'natal.gk.life-work', 'Visible note 1', '2026-12-19T20:00:00Z', '2026-12-19T20:00:00Z');
  insertN.run('n-vis-2', 'p-self', null, 'date', null, 'Visible note 2', '2026-12-19T18:00:00Z', '2026-12-19T18:00:00Z');
  insertN.run('n-vis-3', 'p-vis', null, 'date', null, 'Visible note 3', '2026-12-19T16:00:00Z', '2026-12-19T16:00:00Z');
  insertN.run('n-vis-team', 'p-self', null, 'team', 'team:p-self,p-vis,p-peer|safe', 'Visible safe team note', '2026-12-19T15:00:00Z', '2026-12-19T15:00:00Z');
}

const LEAK_RE = /CANARY_PRIMARY_HIDDEN_BODY|CANARY_OTHER_HIDDEN_BODY|CANARY_TEAM_HIDDEN_BODY|CANARY_SPACED_TEAM_HIDDEN_BODY|CANARY_DELETED_PERSON_BODY|CANARY_GHOST_TEAM_BODY|p-target|p-deleted|p-nonexistent|XantheSecretName|DeletedGhostName/;

test('revoking people.ai_access blocks shared notes across all MCP surfaces and keeps read_notes pagination accurate', async () => {
  const db = makeLocalD1();
  seedPrivacyFixture(db);
  // Flip p-target off AFTER shared obc_notes (ai_access = 1) already exist.
  db.raw.prepare("UPDATE people SET ai_access = 0 WHERE id = 'p-target'").run();

  const env = { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW, ENABLE_EXTERNAL_GEOCODE: 'false' };
  const expectedVisibleIds = ['n-vis-1', 'n-vis-2', 'n-vis-3', 'n-vis-team'];

  // 1. get_my_context tool
  const ctxRes = await rpc(env, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_my_context', arguments: {} } });
  assert.ok(!ctxRes.result.isError);
  const ctxText = ctxRes.result.content[0].text;
  assert.doesNotMatch(ctxText, LEAK_RE);
  assert.deepEqual(JSON.parse(ctxText).recentNotes.map((n) => n.id), expectedVisibleIds);

  // 2. natal://me/context resource
  const ctxResrc = await rpc(env, { jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: 'natal://me/context' } });
  const ctxResrcText = ctxResrc.result.contents[0].text;
  assert.doesNotMatch(ctxResrcText, LEAK_RE);
  assert.deepEqual(JSON.parse(ctxResrcText).recentNotes.map((n) => n.id), expectedVisibleIds);

  // 3. read_notes (full scope, unfiltered)
  const rnAll = await rpc(env, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'read_notes', arguments: { limit: 20 } } });
  assert.ok(!rnAll.result.isError);
  const rnAllText = rnAll.result.content[0].text;
  assert.doesNotMatch(rnAllText, LEAK_RE);
  const rnAllJson = JSON.parse(rnAllText);
  assert.deepEqual(rnAllJson.notes.map((n) => n.id), expectedVisibleIds);
  assert.equal(rnAllJson.nextCursor, null);

  // 4. read_notes pagination with interleaved hidden + ghost-team notes
  const p1 = await rpc(env, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'read_notes', arguments: { limit: 2 } } });
  assert.doesNotMatch(p1.result.content[0].text, LEAK_RE);
  const p1Json = JSON.parse(p1.result.content[0].text);
  assert.deepEqual(p1Json.notes.map((n) => n.id), ['n-vis-1', 'n-vis-2']);
  assert.ok(p1Json.nextCursor);

  const p2 = await rpc(env, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'read_notes', arguments: { limit: 2, cursor: p1Json.nextCursor } } });
  assert.doesNotMatch(p2.result.content[0].text, LEAK_RE);
  const p2Json = JSON.parse(p2.result.content[0].text);
  assert.deepEqual(p2Json.notes.map((n) => n.id), ['n-vis-3', 'n-vis-team']);
  assert.equal(p2Json.nextCursor, null);

  // 5. read_notes filtered to p-self excludes team notes containing p-target or p-nonexistent
  const rnSelf = await rpc(env, { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'read_notes', arguments: { person: 'p-self', limit: 20 } } });
  assert.doesNotMatch(rnSelf.result.content[0].text, LEAK_RE);
  assert.deepEqual(JSON.parse(rnSelf.result.content[0].text).notes.map((n) => n.id), ['n-vis-1', 'n-vis-2', 'n-vis-team']);

  // 6. read_notes (notes:read-only scope): unfiltered, targeted hidden id, and comma-smuggling attempt
  const roAll = await rpc(env, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'read_notes', arguments: { limit: 20 } } }, ['notes:read']);
  assert.doesNotMatch(roAll.result.content[0].text, LEAK_RE);
  assert.deepEqual(JSON.parse(roAll.result.content[0].text).notes.map((n) => n.id), expectedVisibleIds);

  const roHidden = await rpc(env, { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'read_notes', arguments: { person: 'p-target', limit: 20 } } }, ['notes:read']);
  assert.doesNotMatch(roHidden.result.content[0].text, LEAK_RE);
  assert.deepEqual(JSON.parse(roHidden.result.content[0].text), { notes: [], nextCursor: null });

  const roComma = await rpc(env, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'read_notes', arguments: { person: 'p-self,p-vis', limit: 20 } } }, ['notes:read']);
  assert.deepEqual(JSON.parse(roComma.result.content[0].text), { notes: [], nextCursor: null });

  // 7. natal://notes/recent resource
  const recentRes = await rpc(env, { jsonrpc: '2.0', id: 10, method: 'resources/read', params: { uri: 'natal://notes/recent' } });
  const recentText = recentRes.result.contents[0].text;
  assert.doesNotMatch(recentText, LEAK_RE);
  assert.deepEqual(JSON.parse(recentText).notes.map((n) => n.id), expectedVisibleIds);

  // 8. Re-enabling p-target restores its shared notes, while deleted & ghost remain excluded.
  db.raw.prepare("UPDATE people SET ai_access = 1 WHERE id = 'p-target'").run();
  const restored = JSON.parse((await rpc(env, { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'read_notes', arguments: { limit: 20 } } })).result.content[0].text);
  const restoredIds = new Set(restored.notes.map((n) => n.id));
  assert.ok(restoredIds.has('n-primary') && restoredIds.has('n-other') && restoredIds.has('n-team') && restoredIds.has('n-team-spaced'));
  assert.ok(!restoredIds.has('n-deleted') && !restoredIds.has('n-team-ghost'));

  db.raw.close();
});

test('LOW: lookupSavedPersonRow refuses hidden and missing queries without echoing caller query', async () => {
  const db = makeLocalD1();
  seedPrivacyFixture(db);
  db.raw.prepare("UPDATE people SET ai_access = 0 WHERE id = 'p-target'").run();
  const env = { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };

  for (const probe of ['p-target', 'XantheSecretName', 'NoSuchPersonProbe999']) {
    const res = await rpc(env, {
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'read_notes', arguments: { person: probe } }
    });
    assert.equal(res.result.isError, true);
    const msg = res.result.content[0].text;
    assert.equal(msg, 'Error: No AI-visible saved person matched that query.');
    assert.ok(!msg.includes(probe), `must not echo query "${probe}"`);
  }

  db.raw.close();
});

test('HIGH: JSON import preserves aiAccess/ai_access, isSelf, category, notes and round-trips with serializePeopleBackup', () => {
  const parsed = parsePeopleImport(JSON.stringify([
    {
      name: 'Maya Lin',
      date: '1990-06-15',
      time: '14:30',
      place: 'Boulder, Colorado, United States',
      lat: 40.015,
      lon: -105.2705,
      iana: 'America/Denver',
      utcOffset: -6,
      ai_access: true,
      is_self: true,
      category: 'self',
      notes: 'Primary test chart'
    },
    {
      name: 'Daniel Park',
      date: '1985-09-12',
      time: '09:15',
      place: 'New York, United States',
      lat: 40.7128,
      lon: -74.006,
      iana: 'America/New_York',
      utcOffset: -4,
      aiAccess: false,
      ai_access: true,
      notes: 'Keep hidden'
    },
    {
      name: 'NonBoolFlag',
      date: '1991-01-01',
      ai_access: 'true',
      isSelf: 'yes',
      notes: '   '
    }
  ]));

  assert.equal(parsed.format, 'json');
  assert.equal(parsed.rows[0].person.aiAccess, true);
  assert.equal(parsed.rows[0].person.isSelf, true);
  assert.equal(parsed.rows[0].person.relationship, 'self');
  assert.equal(parsed.rows[0].person.notes, 'Primary test chart');
  assert.equal(parsed.rows[0].placeStatus, 'resolved');

  assert.equal(parsed.rows[1].person.aiAccess, false, 'explicit boolean aiAccess: false wins over ai_access: true');
  assert.equal(parsed.rows[1].person.notes, 'Keep hidden');

  assert.equal(parsed.rows[2].person.aiAccess, undefined, 'strict boolean rejects string "true"');
  assert.equal(parsed.rows[2].person.isSelf, undefined, 'strict boolean rejects string "yes"');
  assert.equal(parsed.rows[2].person.notes, null);

  // Full backup -> import round-trip fidelity (incl. utcOffset: 0 London and notes)
  const roster = [
    {
      id: 'per-1',
      name: 'Maya Lin',
      date: '1990-06-15',
      time: { certainty: 'exact', time: '14:30' },
      place: 'Boulder, Colorado, United States',
      lat: 40.015,
      lon: -105.2705,
      iana: 'America/Denver',
      utcOffset: -6,
      relationship: 'cofounder',
      aiAccess: true,
      isSelf: true,
      notes: 'Key client note'
    },
    {
      id: 'per-2',
      name: 'Clara Vance',
      date: '1992-03-22',
      time: { certainty: 'unknown' },
      place: 'London, England, United Kingdom',
      lat: 51.5074,
      lon: -0.1278,
      iana: 'Europe/London',
      utcOffset: 0,
      relationship: 'friend',
      aiAccess: false,
      isSelf: false,
      notes: null
    },
    { id: 'per-del', deletedAt: FIXED_NOW, name: 'Removed', date: '1980-01-01' }
  ];
  const backup = serializePeopleBackup(roster, FIXED_NOW);
  assert.equal(backup.version, 1);
  assert.equal(backup.exportedAt, FIXED_NOW);
  assert.equal(backup.people.length, 2, 'deleted records excluded from backup');

  const reimported = parsePeopleImport(JSON.stringify(backup));
  assert.equal(reimported.format, 'json');
  assert.equal(reimported.rows.length, 2);
  assert.deepEqual(reimported.rows[0].person, {
    name: 'Maya Lin',
    date: '1990-06-15',
    time: { certainty: 'exact', time: '14:30' },
    place: 'Boulder, Colorado, United States',
    lat: 40.015,
    lon: -105.2705,
    iana: 'America/Denver',
    utcOffset: -6,
    relationship: 'cofounder',
    aiAccess: true,
    isSelf: true,
    notes: 'Key client note'
  });
  assert.equal(reimported.rows[1].person.utcOffset, 0);
  assert.equal(reimported.rows[1].person.aiAccess, false);
  assert.equal(reimported.rows[1].person.isSelf, false);
  assert.equal(reimported.rows[1].person.notes, null);
  assert.equal(reimported.rows[1].placeStatus, 'resolved');

  // CSV headered notes column does not corrupt place
  const csvWithNotes = parsePeopleImport('name,date,time,place,notes\nAda,1990-06-15,14:30,London,likes tea');
  assert.equal(csvWithNotes.rows[0].person.place, 'London');
  assert.equal(csvWithNotes.rows[0].person.notes, 'likes tea');
});

test('MEDIUM/LOW: duplicate detection, unparsed time warnings, DST overlap/gap preservation, and clearer UTC banner copy', () => {
  // 1. Unparsed time labels surface warnings without inventing times
  const csv = parsePeopleImport([
    'name,date,time,place',
    'Astrid Solberg,1990-07-02,morning,Tromsø',
    'Kenji Sato,1988-11-08,unknown,Tokyo',
    'Clara Vance,1992-03-22,,London',
    'Nora,1995-03-08,around noon,Oslo'
  ].join('\n'));
  assert.deepEqual(csv.rows[0].person.time, { certainty: 'unknown' });
  assert.match(csv.rows[0].timeWarning, /Unparsed time "morning"/);
  assert.equal(csv.rows[1].timeWarning, undefined);
  assert.equal(csv.rows[2].timeWarning, undefined);
  assert.match(csv.rows[3].timeWarning, /Unparsed time "around noon"/);

  const badWin = parsePeopleImport(JSON.stringify([
    { name: 'W', date: '1990-01-01', time: { certainty: 'approximate', window: { start: '9am', end: '11am' } } }
  ]));
  assert.deepEqual(badWin.rows[0].person.time, { certainty: 'unknown' });
  assert.match(badWin.rows[0].timeWarning, /9am–11am/);

  // 2. Duplicate detection (name + date): existing + in-batch, normalized whitespace & case
  const batch = parsePeopleImport([
    'Maya Lin, 1990-06-15, 14:30, Boulder',
    '  maya   lin , 1990-06-15, 14:30, Boulder',
    'Existing Person, 1985-09-12, 09:15, New York',
    'Deleted Match, 1970-01-01, unknown, London'
  ].join('\n')).rows;
  const annotated = annotateImportDuplicates(batch, [
    { name: 'existing person', date: '1985-09-12' },
    { name: 'Deleted Match', date: '1970-01-01', deletedAt: FIXED_NOW }
  ]);
  assert.equal(annotated[0].duplicate, null);
  assert.equal(annotated[0].include, true);
  assert.equal(annotated[1].duplicate, 'batch');
  assert.equal(annotated[1].include, false);
  assert.equal(annotated[2].duplicate, 'existing');
  assert.equal(annotated[2].include, false);
  assert.equal(annotated[3].duplicate, null, 'deleted existing rows do not trigger duplicates');
  assert.equal(annotated[3].include, true);

  // 3. DST overlap & gap detection via resolveOffsetLocal, placeFieldsFromHit, checkDstAmbiguity, findDstWarnings
  const fall = resolveOffsetLocal('2024-11-03', '01:30', 'America/Denver');
  assert.equal(fall.ambiguous, true);
  assert.equal(fall.wallTimeStatus, 'overlap');

  const spring = resolveOffsetLocal('2024-03-10', '02:30', 'America/Denver');
  assert.equal(spring.ambiguous, true);
  assert.equal(spring.wallTimeStatus, 'gap');

  const hit = {
    label: 'Boulder, Colorado, United States',
    lat: 40.015,
    lon: -105.2705,
    iana: 'America/Denver',
    ambiguous: true,
    offsetOptions: [-6, -7]
  };
  const hanaFields = placeFieldsFromHit(hit, { date: '2024-11-03', time: { certainty: 'exact', time: '01:30' } });
  assert.equal(hanaFields.dstAmbiguous, true);
  assert.match(hanaFields.dstMessage, /fell back/i);
  assert.deepEqual(hanaFields.offsetOptions, [-6, -7]);

  const eliFields = placeFieldsFromHit(hit, { date: '2024-03-10', time: { certainty: 'exact', time: '02:30' } });
  assert.equal(eliFields.dstAmbiguous, true);
  assert.match(eliFields.dstMessage, /sprang forward/i);

  const dstPeople = [
    { id: 'p-fall', name: 'Hana', date: '2024-11-03', time: { certainty: 'exact', time: '01:30' }, iana: 'America/Denver' },
    { id: 'p-unk', name: 'NoTime', date: '2024-11-03', time: { certainty: 'unknown' }, iana: 'America/Denver' },
    { id: 'p-ok', name: 'Summer', date: '1990-06-15', time: { certainty: 'exact', time: '14:30' }, iana: 'America/Denver' },
    { id: 'sample-dst', name: 'Sample', date: '2024-11-03', time: { certainty: 'exact', time: '01:30' }, iana: 'America/Denver' }
  ];
  assert.equal(checkDstAmbiguity(dstPeople[0]).dstAmbiguous, true);
  assert.equal(checkDstAmbiguity(dstPeople[1]).dstAmbiguous, false);
  assert.equal(checkDstAmbiguity(dstPeople[2]).dstAmbiguous, false);
  assert.equal(checkDstAmbiguity(dstPeople[3]).dstAmbiguous, false);
  assert.deepEqual(findDstWarnings(dstPeople).map((w) => w.id), ['p-fall']);

  // 4. LOW copy fix: unresolved row banner no longer says "Time zone assumed UTC+0"
  const [issue] = findPlaceIssues([{
    id: 'p-bad',
    name: 'Samira',
    date: '1993-02-18',
    time: { certainty: 'exact', time: '08:00' },
    place: 'Bouldr, CO',
    lat: null,
    lon: null,
    iana: null,
    utcOffset: null
  }]);
  const utcReason = issue.reasons.find((r) => r.code === 'assumed-utc');
  assert.equal(utcReason.text, 'Unverified time zone (resolve place before relying on houses/Rising)');
  assert.doesNotMatch(utcReason.text, /Time zone assumed UTC\+0/);
});
