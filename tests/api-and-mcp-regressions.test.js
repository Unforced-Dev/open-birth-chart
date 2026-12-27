/**
 * API and MCP regression tests:
 * - editing a note without aiAccess keeps its AI visibility (no silent re-share);
 * - a qualifier that contradicts a city rules it out ("London, Ontario" is not London, UK);
 * - a geocoder hit without a zone never gets an invented UTC+0;
 * - RFC 9728 metadata names the origin it is served from (local dev never points at prod);
 * - the monthly allowance holds under parallel calls (atomic reservation).
 * - open chart math (/api/v1/*, /og) shares the exports' per-IP rate limit;
 * - an approximate saved time with no window is never sent as exact;
 * - a partial preferences PUT keeps the other fields;
 * - a deleted note is not resurrected by a stale POST; a rewrite by the person drops the AI badge.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { limits } from '@natal/contract';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') {
      return { shortCircuit: true, url: 'data:text/javascript,export class WorkerEntrypoint {}' };
    }
    return nextResolve(specifier, context);
  }
});

const { default: worker } = await import('../worker/index.js');
const { handleNotes, handlePreferences } = await import('../worker/api.js');
const { resolvePlace } = await import('../worker/places.js');
const { enrichPersonPlace } = await import('../worker/exports.js');
const { executeTool } = await import('../worker/mcp.js');
const { defaultHandler } = await import('../worker/handler.js');

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FIXED_NOW = '2026-12-16T12:00:00.000Z';

function makeLocalD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const migDir = join(ROOT, 'migrations');
  for (const f of readdirSync(migDir).filter((n) => n.endsWith('.sql')).sort()) {
    db.exec(readFileSync(join(migDir, f), 'utf8'));
  }
  db.prepare(
    'INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)'
  ).run('u-1', 'Ada Lovelace', 'ada@example.test', FIXED_NOW, FIXED_NOW);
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

const json = (method, body) => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body)
});

test('editing a hidden note without aiAccess keeps it hidden from AI', async () => {
  const db = makeLocalD1();
  const env = { DB: db, PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };
  const session = { user: { id: 'u-1' } };
  await handlePreferences(env, session, new Request('https://natal.unforced.dev/api/preferences', json('PUT', { newNotesVisibleToAi: true })));

  const created = await handleNotes(env, session, new Request('https://natal.unforced.dev/api/notes', json('POST', { id: 'n-1', body: 'private', aiAccess: false })));
  assert.equal((await created.json()).note.aiAccess, false);

  const edited = await handleNotes(env, session, new Request('https://natal.unforced.dev/api/notes', json('POST', { id: 'n-1', body: 'private, edited' })));
  const note = (await edited.json()).note;
  assert.equal(note.body, 'private, edited');
  assert.equal(note.aiAccess, false);
  assert.equal(db.raw.prepare("SELECT ai_access FROM obc_notes WHERE id = 'n-1'").get().ai_access, 0);

  // A brand-new note without aiAccess still follows the preference.
  const fresh = await handleNotes(env, session, new Request('https://natal.unforced.dev/api/notes', json('POST', { id: 'n-2', body: 'new' })));
  assert.equal((await fresh.json()).note.aiAccess, true);
  db.raw.close();
});

test('place qualifiers rule out same-named cities elsewhere; shared names prefer the listed-first city', async () => {
  // Qualified homonyms resolve to their exact regional match, NEVER the European namesake.
  const londonOn = await resolvePlace('London, Ontario', { date: '1992-07-04', time: '12:00' });
  assert.equal(londonOn.candidates[0].country, 'Canada');
  assert.equal(londonOn.candidates[0].iana, 'America/Toronto');
  assert.equal(londonOn.candidates[0].utcOffset, -4);

  const parisTx = await resolvePlace('Paris, Texas', { date: '1992-07-04', time: '12:00' });
  assert.equal(parisTx.candidates[0].region, 'Texas');
  assert.equal(parisTx.candidates[0].iana, 'America/Chicago');

  // Contradicting/unlisted qualifiers still return 0 candidates (never falling back to namesake).
  for (const q of ['London, Antarctica', 'Paris, Mars']) {
    const { candidates } = await resolvePlace(q);
    assert.equal(candidates.length, 0, `${q} must not resolve to the European city`);
  }
  assert.equal((await resolvePlace('London, UK')).candidates[0].iana, 'Europe/London');
  assert.equal((await resolvePlace('Portland', { limit: 1 })).candidates[0].region, 'Oregon');
  assert.equal((await resolvePlace('Portland, Maine', { limit: 1 })).candidates[0].region, 'Maine');
});

test('a geocoder hit without a zone leaves the offset unknown instead of UTC+0', async () => {
  const geocodeFallback = async () => [{ name: 'Zyzzx', country: 'Nowhere', lat: 35.1, lon: -116.1 }];
  const { candidates } = await resolvePlace('Zyzzx Nowhere', { geocodeFallback });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].utcOffset, null);

  // With the geocoder on, the Worker's fetch reaches Open-Meteo; stub it with a zoneless hit.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({
    results: [{ name: 'Zyzzx', country: 'Nowhere', latitude: 35.1, longitude: -116.1, feature_code: 'PPL' }]
  });
  let person;
  try {
    person = await enrichPersonPlace(
      { date: '1990-06-15', time: { certainty: 'exact', time: '14:30' }, place: 'Zyzzx Nowhere' },
      { CALC_CACHE: null, ENABLE_EXTERNAL_GEOCODE: 'true' }
    );
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(person.lat, 35.1, 'the geocoder hit was used');
  assert.ok(!('utcOffset' in person) || person.utcOffset == null, 'no invented offset on the person');
});

test('RFC 9728 metadata names the serving origin, both well-known paths', async () => {
  const env = { OAUTH_KV: { async get() { return null; }, async put() {}, async delete() {}, async list() { return { keys: [] }; } } };
  for (const origin of ['https://natal.unforced.dev', 'http://localhost:8787']) {
    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
      const res = await worker.fetch(new Request(`${origin}${path}`), env, { waitUntil() {} });
      assert.equal(res.status, 200, `${origin}${path}`);
      const meta = await res.json();
      assert.equal(meta.resource, `${origin}/mcp`);
      assert.deepEqual(meta.authorization_servers, [origin]);
      assert.deepEqual(meta.scopes_supported, ['charts:read', 'charts:write', 'notes:read', 'notes:write']);
    }
  }
});

test('the monthly allowance holds under parallel calls and failed calls are refunded', async () => {
  const db = makeLocalD1();
  db.raw.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES ('u-1', 'p-1', 'Ada', '1990-06-15', '14:30', 0, 40.015, -105.2705, -6, 'America/Denver', 'Boulder, Colorado', 1, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);
  const ctx = {
    env: { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW },
    userId: 'u-1',
    clientName: 'Test',
    scopes: ['charts:read', 'charts:write', 'notes:read', 'notes:write'],
    origin: 'https://natal.unforced.dev'
  };
  const units = () => db.raw.prepare("SELECT units FROM usage WHERE user_id = 'u-1' AND month = '2026-12'").get()?.units;

  // A failed metered call costs nothing.
  const bad = await executeTool('get_profile', { person: 'Nobody' }, ctx);
  assert.equal(bad.isError, true);
  assert.equal(units() ?? 0, 0);

  db.raw.prepare("INSERT OR REPLACE INTO usage (user_id, month, units) VALUES ('u-1', '2026-12', ?)").run(limits.MCP_UNITS_PER_MONTH - 1);
  const results = await Promise.all(
    Array.from({ length: 5 }, () => executeTool('get_profile', { person: 'Ada' }, ctx))
  );
  assert.equal(results.filter((r) => !r.isError).length, 1, 'only one call fits in the last unit');
  assert.equal(units(), limits.MCP_UNITS_PER_MONTH);
  db.raw.close();
});

test('open chart math routes share the per-IP rate limit', async () => {
  const db = makeLocalD1();
  const env = { DB: db, STAGING: 'true' };
  const qs = 'd=1990-06-15&t=14:30&tz=-6&n=Ada&lat=40.015&lon=-105.2705&iana=America/Denver';
  const ip = '203.0.113.7';
  const req = (path) => new Request(`https://natal.unforced.dev${path}?${qs}`, { headers: { 'cf-connecting-ip': ip } });
  assert.equal((await defaultHandler.fetch(req('/api/v1/chart'), env)).status, 200);
  db.raw.prepare('UPDATE "rateLimit" SET "count" = 60, "lastRequest" = ? WHERE "key" = ?').run(Date.now(), `calc:${ip}`);
  for (const path of ['/api/v1/chart', '/api/v1/timing', '/og/chart.svg']) {
    assert.equal((await defaultHandler.fetch(req(path), env)).status, 429, path);
  }
  db.raw.close();
});

test('an approximate saved time without a window is treated as unknown, never exact', async () => {
  const db = makeLocalD1();
  db.raw.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES ('u-1', 'p-1', 'Ada', '1990-06-15', '12:00', 0, 40.015, -105.2705, -6, 'America/Denver', 'Boulder, Colorado', 1, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);
  db.raw.prepare(`INSERT INTO obc_person_meta (user_id, person_id, time_certainty, updated_at) VALUES ('u-1', 'p-1', 'approximate', ?)`).run(FIXED_NOW);
  const ctx = {
    env: { DB: db, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW },
    userId: 'u-1', clientName: 'Test', scopes: ['charts:read'], origin: 'https://natal.unforced.dev'
  };
  const res = await executeTool('get_profile', { person: 'Ada' }, ctx);
  assert.ok(!res.isError, res.content?.[0]?.text);
  const env = JSON.parse(res.content[0].text);
  assert.notEqual(env.uncertainty.birthTime.certainty, 'exact');
  db.raw.close();
});

test('a partial preferences PUT keeps the fields it does not name', async () => {
  const db = makeLocalD1();
  const env = { DB: db, PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };
  const session = { user: { id: 'u-1' } };
  const put = (body) => handlePreferences(env, session, new Request('https://natal.unforced.dev/api/preferences', json('PUT', body)));
  assert.equal((await put({ newNotesVisibleToAi: true, gkDisplay: 'hexagrams' })).status, 200);
  assert.equal((await put({ houseSystem: 'placidus' })).status, 200);
  const prefs = (await (await handlePreferences(env, session, new Request('https://natal.unforced.dev/api/preferences'))).json()).prefs;
  assert.equal(prefs.houseSystem, 'placidus');
  assert.equal(prefs.newNotesVisibleToAi, true);
  assert.equal(prefs.gkDisplay, 'hexagrams');
  db.raw.close();
});

test('deleted notes stay deleted on a stale POST; a person rewriting an AI note drops the AI badge', async () => {
  const db = makeLocalD1();
  const env = { DB: db, PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };
  const session = { user: { id: 'u-1' } };
  const post = (body) => handleNotes(env, session, new Request('https://natal.unforced.dev/api/notes', json('POST', body)));

  await post({ id: 'n-del', body: 'secret', aiAccess: true });
  await handleNotes(env, session, new Request('https://natal.unforced.dev/api/notes/n-del', { method: 'DELETE' }), 'n-del');
  await post({ id: 'n-del', body: 'secret' });
  const row = db.raw.prepare("SELECT body, deleted_at FROM obc_notes WHERE id = 'n-del'").get();
  assert.ok(row.deleted_at, 'tombstone kept');
  assert.equal(row.body, '');

  db.raw.prepare(`
    INSERT INTO obc_notes (user_id, id, body, author, ai_client, ai_access, created_at, updated_at)
    VALUES ('u-1', 'n-ai', 'AI wrote this', 'ai', 'Claude', 1, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);
  await post({ id: 'n-ai', body: 'AI wrote this', aiAccess: false });
  assert.equal(db.raw.prepare("SELECT author FROM obc_notes WHERE id = 'n-ai'").get().author, 'ai', 'toggle keeps badge');
  await post({ id: 'n-ai', body: 'My own words now' });
  const ai = db.raw.prepare("SELECT author, ai_client FROM obc_notes WHERE id = 'n-ai'").get();
  assert.equal(ai.author, 'person');
  assert.equal(ai.ai_client, null);
  db.raw.close();
});

test('a share URL with $-patterns cannot copy page HTML into the injected head tags', async () => {
  const shell = '<!doctype html><html><head><meta charset="utf-8"><script src="/app.js"></script></head><body></body></html>';
  const env = { ASSETS: { fetch: async () => new Response(shell, { headers: { 'content-type': 'text/html' } }) } };
  const res = await defaultHandler.fetch(new Request("https://natal.unforced.dev/chart?d=1990-01-01&x=$`&y=$'&z=$&"), env);
  const html = await res.text();
  assert.equal(html.match(/<script src="\/app.js">/g).length, 1, 'the shell is not duplicated');
  assert.ok(!/href="[^"]*<!doctype/i.test(html));
});

test('the per-IP chart limit holds under parallel requests; place search has its own bucket', async () => {
  const db = makeLocalD1();
  const env = { DB: db, STAGING: 'true' };
  const ip = '203.0.113.9';
  db.raw.prepare('INSERT INTO "rateLimit" ("id", "key", "count", "lastRequest") VALUES (?, ?, 59, ?)').run(`calc:${ip}`, `calc:${ip}`, Date.now());
  const req = (path) => new Request(`https://natal.unforced.dev${path}`, { headers: { 'cf-connecting-ip': ip } });
  const statuses = await Promise.all(
    Array.from({ length: 5 }, () => defaultHandler.fetch(req('/api/v1/chart?d=1990-06-15&t=14:30&tz=-6'), env).then((r) => r.status))
  );
  assert.equal(statuses.filter((s) => s === 200).length, 1, `one request fits: ${statuses}`);
  assert.equal((await defaultHandler.fetch(req('/api/v1/places?q=London'), env)).status, 200);
  db.raw.close();
});
