/** save_note anchors, the shared team-anchor limit, and what a notes-only connection may see. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executeTool, handleMcpRequest } from '../worker/mcp.js';
import { handleNotes } from '../worker/api.js';
import { limits } from '@natal/contract';
import { makeD1, seedPerson } from './helpers/d1.js';

const NOW = '2026-12-21T12:00:00.000Z';
const ALL = ['charts:read', 'charts:write', 'notes:read', 'notes:write'];
const NOTES_ONLY = ['notes:read', 'notes:write'];

function setup() {
  const db = makeD1();
  seedPerson(db, { id: 'p-a', name: 'Alice' });
  seedPerson(db, { id: 'p-b', name: 'Bob', date: '1991-09-14' });
  seedPerson(db, { id: 'p-c', name: 'Cara', date: '1985-01-30' });
  seedPerson(db, { id: 'p-h', name: 'Hidden Canary', aiAccess: 0 });
  const env = { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW };
  const call = async (name, args, scopes = ALL) => {
    const r = await executeTool(name, args, { env, userId: 'u-1', scopes, clientId: 'c', clientName: 'Test AI', origin: 'https://natal.unforced.dev' });
    return { isError: Boolean(r.isError), text: r.content[0].text, json: r.isError ? null : JSON.parse(r.content[0].text) };
  };
  const stored = () => db.raw.prepare('SELECT * FROM obc_notes').all();
  return { db, env, call, stored };
}

test('save_note stores ids for a team anchor given as names, and the note reads back', async () => {
  const { call, stored } = setup();
  for (const [anchor_id, want] of [
    ['team:Alice,Bob,Cara', 'team:p-a,p-b,p-c'],
    ['team:p-a,bob|weekly', 'team:p-a,p-b|weekly'],
    ['team:p-a,Alice', 'team:p-a']
  ]) {
    const saved = await call('save_note', { body: anchor_id, anchor_kind: 'team', anchor_id });
    assert.equal(saved.json?.saved, true, saved.text);
    assert.equal(saved.json.note.anchorId, want);
    assert.equal(stored().at(-1).anchor_id, want);
    const read = await call('read_notes', { anchor_id: want });
    assert.ok(read.json.notes.some((n) => n.id === saved.json.note.id), `${want} reads back`);
  }
  assert.equal((await call('read_notes', { person: 'Cara' })).json.notes.length, 1);
});

test('save_note rejects a team anchor it cannot resolve, and stores nothing', async () => {
  const { call, stored } = setup();
  for (const [scopes, anchors] of [
    [ALL, ['team:p-a, not a person!', 'team:Nobody', 'team:p-a,p-h', 'team:Hidden Canary', 'team:', 'team:|tag', 'team:,,']],
    [NOTES_ONLY, ['team:p-a, not a person!', 'team:Alice', 'team:p-a,p-h', 'team:']]
  ]) {
    for (const anchor_id of anchors) {
      for (const anchor_kind of ['team', undefined]) {
        const r = await call('save_note', { body: 'x', ...(anchor_kind ? { anchor_kind } : {}), anchor_id }, scopes);
        assert.equal(r.isError, true, `${anchor_id} must be refused, got ${r.text}`);
        assert.doesNotMatch(r.text, /p-h|Hidden/);
      }
    }
  }
  assert.equal(stored().length, 0);
});

test('one team-anchor limit: a long MCP team note stays editable in the app', async () => {
  const { db, env, call } = setup();
  const ids = Array.from({ length: 8 }, (_, i) => `member-${i}-${'x'.repeat(50)}`);
  ids.forEach((id, i) => seedPerson(db, { id, name: `Member ${i}` }));
  const saved = await call('save_note', { body: 'long', anchor_kind: 'team', people: ids });
  const { note } = saved.json;
  assert.ok(note.anchorId.length > 360 && note.anchorId.length <= limits.TEAM_ANCHOR_ID_MAX_CHARS);
  const post = (body) => handleNotes(env, { user: { id: 'u-1' } }, new Request('https://natal.unforced.dev/api/notes', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
  }));
  const edited = await post({ id: note.id, body: 'edited', anchorKind: 'team', anchorId: note.anchorId });
  assert.equal(edited.status, 201);
  assert.equal((await edited.json()).note.body, 'edited');

  const res = await post({ notes: [
    { id: 'ok-1', body: 'fine' },
    { id: 'too-long', body: 'x', anchorKind: 'team', anchorId: `team:${'a'.repeat(limits.TEAM_ANCHOR_ID_MAX_CHARS)}` },
    { id: 'bad id!', body: 'x' }
  ] });
  const out = await res.json();
  assert.deepEqual(out.notes.map((n) => n.id), ['ok-1']);
  assert.deepEqual(out.skipped.map((s) => s.id), ['too-long', 'bad id!']);
  assert.ok(out.skipped.every((s) => typeof s.message === 'string'));
});

test('a notes-only connection gets ids and its own text, never names or chart values', async () => {
  const { call } = setup();
  await call('save_note', { body: 'about type', person: 'Alice', anchor_kind: 'calc', anchor_id: 'natal.hd.type' });
  await call('save_note', { body: 'a pair', person: 'Alice', other_person: 'Bob', anchor_kind: 'bond' });
  await call('save_note', { body: 'a team', people: ['Alice', 'Bob', 'Cara'], anchor_id: 'weekly' });

  const names = ['personName', 'otherPersonName', 'people', 'anchorValue', 'anchorEditorialId'];
  const full = (await call('read_notes', {})).json.notes;
  assert.ok(full.some((n) => n.anchorValue) && full.some((n) => n.people?.length === 3), 'charts:read still hydrates');

  const limited = await call('read_notes', {}, NOTES_ONLY);
  assert.equal(limited.json.notes.length, 3);
  assert.doesNotMatch(limited.text, /Alice|Bob|Cara|Manifest|Generator|Projector|Reflector/);
  for (const n of limited.json.notes) for (const k of names) assert.ok(!(k in n), `${n.body}: ${k}`);
  const byBody = Object.fromEntries(limited.json.notes.map((n) => [n.body, n]));
  assert.equal(byBody['a pair'].personId, 'p-a');
  assert.equal(byBody['a pair'].otherPersonId, 'p-b');
  assert.equal(byBody['a pair'].anchorLabel, 'Bond');
  assert.equal(byBody['a team'].anchorId, 'team:p-a,p-b,p-c|weekly');
  assert.equal(byBody['a team'].anchorLabel, 'Team (weekly)');

  const saved = await call('save_note', { body: 'new', person: 'p-a', anchor_kind: 'calc', anchor_id: 'natal.hd.type' }, NOTES_ONLY);
  assert.equal(saved.json.saved, true);
  assert.equal(saved.json.note.personId, 'p-a');
  for (const k of names) assert.ok(!(k in saved.json.note), k);
});

test('reading deep into 2,000 notes stays inside D1\'s 1,000 queries, even twenty calls at once', async () => {
  const { db, env, call } = setup();
  const insert = db.raw.prepare(`INSERT INTO obc_notes (user_id, id, anchor_kind, anchor_id, body, ai_access, created_at, updated_at) VALUES ('u-1', ?, ?, ?, 'x', 1, ?, ?)`);
  const add = (i, anchor = null) => {
    const at = new Date(Date.parse(NOW) - Math.floor(i / 3) * 60_000).toISOString(); // three share each stamp
    insert.run(`n-${String(9999 - i)}`, anchor && 'team', anchor, at, at);
  };
  // 700 whose team names someone who no longer exists: read, never shown.
  for (let i = 0; i < 2000; i++) add(i, i >= 1000 && i < 1700 ? `team:p-a,gone-${i}` : null);

  env.DISABLE_RATE_LIMIT = 'true'; // 60 free calls a minute; the walk below makes more
  const seen = [];
  const cursors = [];
  let dearest = { queries: 0 };
  for (let cursor; ;) {
    db.resetStats();
    const { notes, nextCursor } = (await call('read_notes', cursor ? { cursor } : {})).json;
    seen.push(...notes.map((n) => n.id));
    if (db.stats.queries > dearest.queries) dearest = { queries: db.stats.queries, cursor };
    if (!nextCursor) break;
    cursors.push(cursor = nextCursor);
    // A note edited between pages moves to the top and must not push another one off the next page.
    if (cursors.length === 2) db.raw.prepare("UPDATE obc_notes SET updated_at = '2026-12-21T13:00:00.000Z' WHERE id = 'n-9999'").run();
  }
  assert.equal(seen.length, 1300);
  assert.equal(new Set(seen).size, 1300, 'each visible note once');
  assert.deepEqual(seen, [...seen].sort().reverse());
  assert.doesNotMatch(cursors.join(), /[^\w,-]/);

  delete env.DISABLE_RATE_LIMIT;
  for (const cursor of [cursors.at(-1), dearest.cursor]) {
    db.resetStats();
    const res = await handleMcpRequest(new Request('https://natal.unforced.dev/mcp', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(Array.from({ length: 20 }, (_, id) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'read_notes', arguments: { cursor } } })))
    }), env, { props: { userId: 'u-1', scope: ALL, audience: 'https://natal.unforced.dev/mcp' } });
    const answers = await res.json();
    assert.ok(answers.every((a) => !a.result.isError), answers[0].result.content[0].text);
    assert.ok(db.stats.queries < 400, `${db.stats.queries} queries for one batch`);
  }
  assert.equal((await call('read_notes', { cursor: 'c20' })).isError, true);
});

test('a note the server turns down is marked "not synced" in the app, until an edit it accepts', async (t) => {
  const { db, env } = setup();
  const store = await import('../app/src/lib/store.js');
  let pending = [];
  t.mock.method(globalThis, 'fetch', (path, init = {}) => {
    if (path === '/api/me') return Promise.resolve(Response.json({ authenticated: true, user: { id: 'u-1' }, entitlements: { notebookSync: true } }));
    if (path === '/api/sync') return Promise.resolve(Response.json({ now: new Date().toISOString(), changes: [] }));
    if (!String(path).startsWith('/api/notes')) return Promise.resolve(new Response('{}', { status: 404 }));
    const reply = handleNotes(env, { user: { id: 'u-1' } }, new Request(`https://natal.unforced.dev${path}`, { headers: { 'content-type': 'application/json' }, method: init.method, body: init.body }));
    pending.push(reply);
    return reply;
  });
  const settle = async () => { await Promise.all(pending); await new Promise((r) => setTimeout(r, 10)); pending = []; };

  // Written before sign-in, sent as a batch when the account loads.
  const fine = store.saveNote({ body: 'fine' });
  const bad = store.saveNote({ body: 'too long an anchor', anchorKind: 'chapter', anchorId: 'x'.repeat(2000) });
  await store.hydrateAccount();
  await settle();
  const { notesNotSynced } = store.getState();
  assert.deepEqual([...notesNotSynced.keys()], [bad.id]);

  store.saveNote({ ...bad, anchorId: 'ch:fixed' });
  await settle();
  assert.equal(notesNotSynced.size, 0);
  store.saveNote({ ...fine, anchorKind: 'chapter', anchorId: 'x'.repeat(2000) });
  await settle();
  assert.deepEqual([...notesNotSynced.keys()], [fine.id], 'a single save says so too');
  store.deleteNote(fine.id);
  assert.equal(notesNotSynced.size, 0);

  // At the 2,000-note limit, a batch and a single save both say which note did not fit.
  const { n } = db.raw.prepare('SELECT COUNT(*) AS n FROM obc_notes WHERE deleted_at IS NULL').get();
  const insert = db.raw.prepare("INSERT INTO obc_notes (user_id, id, body, created_at, updated_at) VALUES ('u-1', ?, 'x', ?, ?)");
  for (let i = n; i < 2000; i++) insert.run(`full-${i}`, NOW, NOW);
  const over = store.saveNote({ body: 'one too many' });
  await settle();
  assert.match(notesNotSynced.get(over.id), /2000/);
  notesNotSynced.clear();
  await store.pullNotesFromServer();
  assert.match(notesNotSynced.get(over.id), /2000/);
});
