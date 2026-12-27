/**
 * Privacy, team notes, context ceiling, timing sky, and editorial coverage regression tests:
 * - Zero broken ?private=1 Link: rel="alternate" headers or <link rel="alternate"> tags + zero birth leaks
 * - team note with 4 people + explicit anchor_id preserves all 4 members & read_notes(person / anchor_id) finds it
 * - notes:write-only save_note rejects hidden person IDs in people[], person, other_person, and team: anchor_id
 * - get_my_context stays <= 1,500 text BPE with 280-char note bodies
 * - lookup_reference(["natal.gk.life-work"]) defaults to isSelf (with charts:read)
 * - /timing.json includes humanDesignSky, geneKeysPulse, and dailySkyNote matching /timing.md
 * - read_notes SQL pre-filter avoids substring ID collisions (p1 vs p10) during pagination
 * - Exact-time chart direct editorialId coverage >= 90% (>= 110/121), all wired IDs resolve, solo HD channels use .natal
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { computePerson, buildEnvelope, assertNeutral, assertNeutralText } from '@natal/contract';
import { corpus as rawCorpus } from '@natal/editorial/corpus';
import { resolve as resolveEditorial, selectCorpus } from '@natal/editorial/resolve';
import { defaultHandler } from '../worker/handler.js';
import {
  handleMcpRequest,
  estimateBpeTokens,
  MCP_CONTEXT_TOKEN_CEILING
} from '../worker/mcp.js';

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

function seedTeam(db) {
  const insertP = db.raw.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES ('u-1', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertM = db.raw.prepare(`
    INSERT INTO obc_person_meta (user_id, person_id, time_certainty, time_window_start, time_window_end, relationship, is_self, updated_at)
    VALUES ('u-1', ?, ?, NULL, NULL, ?, ?, ?)
  `);
  insertP.run('p1', 'Jordan', '1991-05-18', '04:20', 0, 39.7392, -104.9903, -6, 'America/Denver', 'Denver, CO', 1, FIXED_NOW, FIXED_NOW);
  insertM.run('p1', 'exact', null, 1, FIXED_NOW);
  insertP.run('p2', 'Elena', '1991-09-14', '11:20', 0, 40.7128, -74.006, -4, 'America/New_York', 'New York, NY', 1, FIXED_NOW, FIXED_NOW);
  insertM.run('p2', 'exact', 'romantic', 0, FIXED_NOW);
  insertP.run('p3', 'Marcus', '1985-01-30', '08:45', 0, 34.0522, -118.2437, -8, 'America/Los_Angeles', 'Los Angeles, CA', 1, FIXED_NOW, FIXED_NOW);
  insertM.run('p3', 'exact', 'cofounder', 0, FIXED_NOW);
  insertP.run('p4', 'Priya', '1993-07-08', '17:10', 0, 37.7749, -122.4194, -7, 'America/Los_Angeles', 'San Francisco, CA', 1, FIXED_NOW, FIXED_NOW);
  insertM.run('p4', 'exact', 'cofounder', 0, FIXED_NOW);
  insertP.run('p10', 'Devon', '1992-03-11', '09:00', 0, 41.8781, -87.6298, -6, 'America/Chicago', 'Chicago, IL', 1, FIXED_NOW, FIXED_NOW);
  insertM.run('p10', 'exact', 'friend', 0, FIXED_NOW);
  insertP.run('hidden-canary', 'CANARY_HIDDEN', '1970-01-01', '12:00', 1, null, null, null, null, null, 0, FIXED_NOW, FIXED_NOW);
  insertM.run('hidden-canary', 'unknown', 'family', 0, FIXED_NOW);
}

test('?private=1 with birth data emits 0 broken Link alternates and 0 birth leaks across HTML, JSON, and MD', async () => {
  const env = { STAGING: 'true', NOW: FIXED_NOW };
  const chartQs = 'd=1991-05-18&t=04:20&n=Jordan%20Secret&place=Denver&lat=39.7392&lon=-104.9903&iana=America/Denver&private=1';
  const bondQs = 'a.d=1991-05-18&a.n=Jordan%20Secret&b.d=1991-09-14&b.n=Elena%20Secret&private=1';

  for (const path of [`/chart?${chartQs}`, `/bond?${bondQs}`, `/chart.json?${chartQs}`, `/chart.md?${chartQs}`, `/bond.json?${bondQs}`]) {
    const res = await defaultHandler.fetch(new Request(`${ORIGIN}${path}`), env);
    assert.equal(res.status, 200, path);
    const linkHeader = res.headers.get('link') || '';
    assert.doesNotMatch(linkHeader, /rel="alternate"/, `${path} must not emit broken rel="alternate"`);
    assert.match(linkHeader, /\/llms\.txt>; rel="describedby"/);
    assert.doesNotMatch(linkHeader, /1991-05-18|1991-09-14|Jordan|Elena|Denver|39\.7392|-104\.9903|04:20/);
    const body = await res.text();
    if (path.startsWith('/chart?') || path.startsWith('/bond?')) {
      assert.doesNotMatch(body, /rel="alternate"/, `${path} HTML must not emit broken <link rel="alternate">`);
    }
    assert.doesNotMatch(body, /1991-05-18|1991-09-14|Jordan Secret|Elena Secret|Denver|39\.7392|-104\.9903|04:20/);
    assertNeutralText(body);
  }
});

test('team note with 4 people + explicit anchor_id preserves all 4 members and filters accurately', async () => {
  const db = makeLocalD1();
  seedTeam(db);
  const env = { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };

  const saved = await rpc(env, {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: {
      name: 'save_note',
      arguments: {
        body: 'Q1 leadership penta alignment check.',
        people: ['Jordan', 'Elena', 'Marcus', 'Priya'],
        anchor_kind: 'team',
        anchor_id: 'q1-leadership-penta'
      }
    }
  });
  assert.ok(!saved.result.isError, saved.result.content[0].text);
  const sn = JSON.parse(saved.result.content[0].text);
  assert.equal(sn.saved, true);
  assert.deepEqual(sn.note.people.map((p) => p.name), ['Jordan', 'Elena', 'Marcus', 'Priya']);
  assert.match(sn.note.anchorLabel, /q1-leadership-penta/);

  // Filtering by 3rd member Marcus and 4th member Priya finds the note
  for (const member of ['Marcus', 'Priya']) {
    const res = JSON.parse((await rpc(env, {
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: { name: 'read_notes', arguments: { person: member } }
    })).result.content[0].text);
    assert.equal(res.notes.length, 1, `expected team note for ${member}`);
    assert.equal(res.notes[0].id, sn.note.id);
    assert.deepEqual(res.notes[0].people.map((p) => p.name), ['Jordan', 'Elena', 'Marcus', 'Priya']);
  }

  // Filtering by original explicit anchor_id also finds it
  const byTag = JSON.parse((await rpc(env, {
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'read_notes', arguments: { anchor_id: 'q1-leadership-penta' } }
  })).result.content[0].text);
  assert.equal(byTag.notes.length, 1);
  assert.equal(byTag.notes[0].id, sn.note.id);

  db.raw.close();
});

test('notes:write-only save_note rejects hidden person IDs without storing or echoing them', async () => {
  const db = makeLocalD1();
  seedTeam(db);
  const env = { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };
  const notesOnly = ['notes:read', 'notes:write'];

  for (const args of [
    { body: 'Try hidden in people', people: ['p1', 'hidden-canary'], anchor_kind: 'team' },
    { body: 'Try hidden in person', person: 'hidden-canary', anchor_kind: 'date' },
    { body: 'Try hidden in other_person', person: 'p1', other_person: 'hidden-canary', anchor_kind: 'bond' },
    { body: 'Try hidden in team anchor_id', anchor_kind: 'team', anchor_id: 'team:p1,hidden-canary' }
  ]) {
    const res = await rpc(env, {
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'save_note', arguments: args }
    }, notesOnly);
    assert.equal(res.result.isError, true, `expected rejection for ${JSON.stringify(args)}`);
    assert.doesNotMatch(res.result.content[0].text, /hidden-canary|CANARY_HIDDEN/);
  }

  const count = db.raw.prepare('SELECT COUNT(*) AS n FROM obc_notes').get().n;
  assert.equal(count, 0, 'no rejected note should be stored');

  // Visible IDs still work under notes:write-only
  const ok = await rpc(env, {
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'save_note', arguments: { body: 'Visible team note', people: ['p1', 'p2', 'p3'], anchor_kind: 'team' } }
  }, notesOnly);
  assert.ok(!ok.result.isError, ok.result.content[0].text);
  // Ids only: names and chart values need charts:read.
  const { note } = JSON.parse(ok.result.content[0].text);
  assert.equal(note.anchorId, 'team:p1,p2,p3');
  for (const k of ['people', 'personName', 'otherPersonName', 'anchorValue', 'anchorEditorialId']) assert.ok(!(k in note), k);
  assert.doesNotMatch(ok.result.content[0].text, /Jordan|Elena|Marcus/);

  db.raw.close();
});

test('get_my_context keeps 280-char note bodies and stays <= 1,500 text BPE', async () => {
  const db = makeLocalD1();
  seedTeam(db);
  const env = { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };

  const body240 = 'A'.repeat(239) + '.'; // 240 chars (previously truncated at 160)
  const body310 = 'B'.repeat(309) + '.'; // 310 chars (truncates at 280)
  db.raw.prepare(`
    INSERT INTO obc_notes (user_id, id, person_id, anchor_kind, anchor_id, anchor_date, body, author, ai_access, created_at, updated_at)
    VALUES ('u-1', 'n-240', 'p1', 'calc', 'natal.gk.life-work', '2026-12-19', ?, 'person', 1, '2026-12-19T18:00:00Z', '2026-12-19T18:00:00Z')
  `).run(body240);
  db.raw.prepare(`
    INSERT INTO obc_notes (user_id, id, person_id, anchor_kind, anchor_id, anchor_date, body, author, ai_access, created_at, updated_at)
    VALUES ('u-1', 'n-310', 'p1', 'date', NULL, '2026-12-18', ?, 'person', 1, '2026-12-18T18:00:00Z', '2026-12-18T18:00:00Z')
  `).run(body310);

  const res = await rpc(env, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_my_context', arguments: {} } });
  assert.ok(!res.result.isError, res.result.content[0].text);
  const rawTxt = res.result.content[0].text;
  const bpe = estimateBpeTokens(rawTxt);
  assert.ok(bpe <= MCP_CONTEXT_TOKEN_CEILING, `get_my_context BPE ${bpe} exceeded ${MCP_CONTEXT_TOKEN_CEILING}`);

  const data = JSON.parse(rawTxt);
  const n240 = data.recentNotes.find((n) => n.id === 'n-240');
  const n310 = data.recentNotes.find((n) => n.id === 'n-310');
  assert.equal(n240.body, body240, '240-char note body must not be truncated');
  assert.equal(n310.body.length, 280, '310-char note body should cap at 280 chars');
  assert.ok(n310.body.endsWith('…'));

  db.raw.close();
});

test('lookup_reference(["natal.gk.life-work"]) defaults to isSelf with charts:read', async () => {
  const db = makeLocalD1();
  seedTeam(db);
  const env = { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };

  const res = JSON.parse((await rpc(env, {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'lookup_reference', arguments: { ids: ['natal.gk.life-work'] } }
  })).result.content[0].text);
  assert.deepEqual(res.unresolved, []);
  assert.deepEqual(res.resolved['natal.gk.life-work'], ['hexagram.8']);
  assert.ok(res.entries['hexagram.8']?.headline);

  // Without charts:read, never implicitly reads isSelf
  const noChart = JSON.parse((await rpc(env, {
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'lookup_reference', arguments: { ids: ['natal.gk.life-work'] } }
  }, ['notes:read'])).result.content[0].text);
  assert.deepEqual(noChart.unresolved, ['natal.gk.life-work']);
  assert.ok(noChart.hints['natal.gk.life-work']);

  db.raw.close();
});

test('read_notes SQL pre-filter distinguishes p1 from p10 accurately for pagination', async () => {
  const db = makeLocalD1();
  seedTeam(db);
  const env = { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };

  // 2 team notes for p10 (Devon) — must NOT match p1 (Jordan)
  db.raw.prepare(`
    INSERT INTO obc_notes (user_id, id, person_id, other_person_id, anchor_kind, anchor_id, body, author, ai_access, created_at, updated_at)
    VALUES ('u-1', 'n-p10-a', 'p10', 'p2', 'team', 'team:p10,p2', 'Devon & Elena 1', 'person', 1, '2026-12-19T18:00:00Z', '2026-12-19T18:00:00Z'),
           ('u-1', 'n-p10-b', 'p10', 'p3', 'team', 'team:p10,p3|p1', 'Devon & Marcus tagged p1', 'person', 1, '2026-12-19T17:00:00Z', '2026-12-19T17:00:00Z'),
           ('u-1', 'n-p1-only', 'p2', 'p3', 'team', 'team:p2,p3,p1|q1', 'Jordan included in team', 'person', 1, '2026-12-19T16:00:00Z', '2026-12-19T16:00:00Z')
  `).run();

  const p1Page = JSON.parse((await rpc(env, {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'read_notes', arguments: { person: 'p1', limit: 1 } }
  })).result.content[0].text);
  assert.deepEqual(p1Page.notes.map((n) => n.id), ['n-p1-only']);
  assert.equal(p1Page.nextCursor, null, 'must not falsely advertise nextCursor from p10 rows');

  db.raw.close();
});

test('/timing.json includes humanDesignSky, geneKeysPulse, and dailySkyNote matching /timing.md', async () => {
  const env = { STAGING: 'true', NOW: FIXED_NOW };
  const qs = 'd=1991-05-18&t=04:20&n=Jordan&place=Denver&lat=39.7392&lon=-104.9903&iana=America/Denver&detail=standard';
  const jsonRes = await defaultHandler.fetch(new Request(`${ORIGIN}/timing.json?${qs}`), env);
  assert.equal(jsonRes.status, 200);
  const payload = await jsonRes.json();
  assertNeutral(payload);
  assert.ok(payload.data.dailySkyNote?.sun?.gate != null);
  assert.ok(payload.data.humanDesignSky?.completedChannels);
  assert.match(payload.data.geneKeysPulse?.sun?.keyLine || '', /^\d+\.\d+$/);
  assert.match(payload.attribution?.geneKeys?.text || '', /genekeys\.com/);

  const mdRes = await defaultHandler.fetch(new Request(`${ORIGIN}/timing.md?${qs}`), env);
  assert.equal(mdRes.status, 200);
  const md = await mdRes.text();
  assert.match(md, /## Today's sky note/);
  assert.match(md, /### Human Design transit activations/);
  assert.match(md, /## Gene Keys transit pulse/);
  assertNeutralText(md, { mask: ['Jordan', 'Denver'] });
});

test('exact-time chart direct editorialId coverage is >= 90% (>= 110/121) and every ID resolves cleanly', () => {
  const selected = selectCorpus(rawCorpus, { allowReviewed: true });
  const jordan = computePerson(
    { name: 'Jordan', date: '1991-05-18', time: { certainty: 'exact', time: '04:20' }, place: 'Denver, CO', lat: 39.7392, lon: -104.9903, utcOffset: -6 },
    { asOf: '2026-12-19', timing: 'none' }
  );
  const allFacts = Object.values(jordan.natal.facts).flat();
  const wired = allFacts.filter((f) => Boolean(f.editorialId));
  assert.ok(wired.length >= 110, `expected >= 110 wired facts, got ${wired.length}/${allFacts.length}`);
  assert.ok(wired.length / allFacts.length >= 0.9, `expected >= 90% coverage, got ${(wired.length / allFacts.length * 100).toFixed(1)}%`);

  for (const f of wired) {
    const res = resolveEditorial(f.editorialId, selected, { allowReviewed: true });
    assert.equal(res.fallback, false, `fact ${f.id} -> ${f.editorialId} failed to resolve`);
    assert.ok(res.entry?.headline, `fact ${f.id} -> ${f.editorialId} missing headline`);
  }

  // Solo HD channels must point at .natal entries, never pair-bond .em entries
  const chFacts = jordan.natal.facts.hd.filter((f) => f.id.startsWith('natal.hd.channel.') && f.value?.state === 'defined');
  assert.ok(chFacts.length > 0);
  for (const ch of chFacts) {
    assert.match(ch.editorialId, /^hd\.channel\.\d+-\d+\.natal$/);
    const entry = selected.entries[ch.editorialId];
    assert.ok(entry, `missing ${ch.editorialId}`);
    assert.equal(entry.byContext, undefined, 'solo natal channel must not carry pair-bond byContext prompts');
    assert.doesNotMatch(entry.tension, /when shared with others|between you/i);
  }

  // Full profile envelope hydrates without neutrality leaks
  const env = buildEnvelope({
    kind: 'profile',
    person: jordan.person,
    now: FIXED_NOW,
    asOf: '2026-12-19',
    detail: 'full',
    corpus: selected
  });
  assertNeutral(env);
});
