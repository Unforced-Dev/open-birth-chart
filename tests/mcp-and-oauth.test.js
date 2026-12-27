/**
 * MCP & OAuth Security Tests:
 * - RFC 9728 Protected Resource Metadata + RFC 8414 Authorization Server Metadata
 * - RFC 8707 audience enforcement (wrong-audience 401 with WWW-Authenticate, root-path 401,
 *   missing/expired token 401)
 * - Full OAuth 2.1 + PKCE S256 token issuance and revocation via OAuthProvider
 * - Every MCP tool over JSON-RPC Streamable HTTP (`initialize`, `tools/list`, `tools/call`)
 * - Scope filtering: `charts:read` hides note tools; direct calls fail cleanly
 * - `ai_access = 1` note isolation + `author_client` badge on `save_note`
 * - Metering (1,000 units/month on EVERY plan; zero supporter bypass)
 * - Gene Keys neutrality wall + `labels: true` rejection
 * - Round-trip envelope ID parity across `/chart.json`, `/chart.md`, MCP `get_profile`, and `buildEnvelope`
 * - Break-and-restore proofs for RFC 8707 wrong-audience 401, `ai_access = 0` isolation, and `labels: true`
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import { makeD1 } from './helpers/d1.js';
import { buildEnvelope, assertNeutral, limits } from '@natal/contract';

// Provide WorkerEntrypoint shim so the real @cloudflare/workers-oauth-provider
// runs end-to-end inside Node without a mock OAuth layer.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') {
      return { shortCircuit: true, url: 'data:text/javascript,export class WorkerEntrypoint {}' };
    }
    return nextResolve(specifier, context);
  }
});

const { default: worker } = await import('../worker/index.js');
import { defaultHandler } from '../worker/handler.js';
import { MCP_TOOL_NAMES } from '../worker/mcp.js';
import { loadRawCorpus } from '../worker/editorial.js';
import { handleNotes, handleOAuthGrants } from '../worker/api.js';

const FIXED_NOW = '2026-12-16T12:00:00.000Z';

function makeMemoryKV() {
  const map = new Map();
  return {
    map,
    async get(k, opts) {
      if (!map.has(k)) return null;
      const v = map.get(k);
      if (opts === 'json' || opts?.type === 'json') return JSON.parse(v);
      return v;
    },
    async put(k, v) {
      map.set(k, typeof v === 'string' ? v : JSON.stringify(v));
    },
    async delete(k) {
      map.delete(k);
    },
    async list({ prefix = '' } = {}) {
      const keys = [];
      for (const name of map.keys()) {
        if (name.startsWith(prefix)) keys.push({ name });
      }
      return { keys, list_complete: true };
    }
  };
}

const makeLocalD1 = () => makeD1({ users: ['u-1'] });

function makePkce() {
  const verifier = 'v_' + 'a'.repeat(48);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

/**
 * Mint a real OAuth 2.1 access token through OAuthProvider (DCR + PKCE S256 + RFC 8707 resource).
 */
async function mintOAuthToken(env, {
  userId = 'u-1',
  email = 'ada@example.test',
  clientName = 'Claude Desktop',
  scopes = ['charts:read', 'charts:write', 'notes:read', 'notes:write'],
  resource = 'https://natal.unforced.dev/mcp'
} = {}) {
  const ctx = { waitUntil() {} };

  // 1. Dynamic client registration
  const regRes = await worker.fetch(new Request('https://natal.unforced.dev/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none'
    })
  }), env, ctx);
  assert.equal(regRes.status, 201);
  const client = await regRes.json();

  // 2. Authorization request with PKCE S256 & optional RFC 8707 resource
  const { verifier, challenge } = makePkce();
  if (!env.OAUTH_PROVIDER) {
    // OAuthProvider populates env.OAUTH_PROVIDER before invoking defaultHandler.
    await worker.fetch(new Request('https://natal.unforced.dev/robots.txt'), env, ctx);
  }
  const helpers = env.OAUTH_PROVIDER;
  const authParams = new URLSearchParams({
    response_type: 'code',
    client_id: client.client_id,
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    scope: scopes.join(' '),
    state: 'st1',
    code_challenge: challenge,
    code_challenge_method: 'S256'
  });
  if (resource) authParams.set('resource', resource);

  const authReq = await helpers.parseAuthRequest(
    new Request(`https://natal.unforced.dev/authorize?${authParams.toString()}`)
  );

  const { redirectTo } = await helpers.completeAuthorization({
    request: authReq,
    userId,
    metadata: { email, clientName },
    scope: scopes,
    props: {
      userId,
      email,
      scope: scopes,
      clientId: client.client_id,
      clientName,
      ...(resource ? { audience: resource } : {})
    }
  });
  const code = new URL(redirectTo).searchParams.get('code');
  assert.ok(code);

  // 3. Exchange authorization code for Bearer token
  const tokenBody = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    client_id: client.client_id,
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    code_verifier: verifier
  });
  if (resource) tokenBody.set('resource', resource);

  const tokenRes = await worker.fetch(new Request('https://natal.unforced.dev/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: tokenBody
  }), env, ctx);
  assert.equal(tokenRes.status, 200);
  const tokenJson = await tokenRes.json();
  const [, grantId] = tokenJson.access_token.split(':');
  return {
    accessToken: tokenJson.access_token,
    grantId,
    clientId: client.client_id,
    helpers
  };
}

async function mcpRpc(env, token, payload) {
  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  return worker.fetch(new Request('https://natal.unforced.dev/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  }), env, { waitUntil() {} });
}

test('RFC 9728 & RFC 8414 metadata discovery + RFC 8707 wrong-audience/missing/expired 401 break-and-restore proof', async () => {
  const db = makeLocalD1();
  const kv = makeMemoryKV();
  const env = { DB: db, OAUTH_KV: kv, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };

  // 1. RFC 9728 protected resource metadata (both root and /mcp suffix)
  for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
    const res = await worker.fetch(new Request(`https://natal.unforced.dev${path}`), env, { waitUntil() {} });
    assert.equal(res.status, 200, path);
    const meta = await res.json();
    assert.equal(meta.resource, 'https://natal.unforced.dev/mcp');
    assert.deepEqual(meta.authorization_servers, ['https://natal.unforced.dev']);
    assert.deepEqual(meta.scopes_supported, ['charts:read', 'charts:write', 'notes:read', 'notes:write']);
  }

  // 2. Authorization Server Metadata
  const asRes = await worker.fetch(new Request('https://natal.unforced.dev/.well-known/oauth-authorization-server'), env, { waitUntil() {} });
  assert.equal(asRes.status, 200);
  const asMeta = await asRes.json();
  assert.equal(asMeta.authorization_endpoint, 'https://natal.unforced.dev/authorize');
  assert.equal(asMeta.token_endpoint, 'https://natal.unforced.dev/oauth/token');
  assert.equal(asMeta.registration_endpoint, 'https://natal.unforced.dev/oauth/register');
  assert.deepEqual(asMeta.code_challenge_methods_supported, ['S256']);

  // 3. Unauthenticated /mcp → 401 with WWW-Authenticate resource_metadata
  const unauthRes = await mcpRpc(env, null, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(unauthRes.status, 401);
  assert.match(unauthRes.headers.get('www-authenticate') || '', /Bearer .*resource_metadata="https:\/\/natal\.unforced\.dev\/\.well-known\/oauth-protected-resource\/mcp"/);

  // 4. Break-and-restore proof: wrong-audience token → 401 with WWW-Authenticate
  const wrongAud = await mintOAuthToken(env, { resource: 'https://other-service.example/mcp' });
  const wrongAudRes = await mcpRpc(env, wrongAud.accessToken, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(wrongAudRes.status, 401);
  assert.match(wrongAudRes.headers.get('www-authenticate') || '', /Bearer .*resource_metadata=/);

  // 5. Root-path audience (missing /mcp) → ALSO rejected with 401 by belt-and-braces RFC 8707 check
  const rootAud = await mintOAuthToken(env, { resource: 'https://natal.unforced.dev/' });
  const rootAudRes = await mcpRpc(env, rootAud.accessToken, { jsonrpc: '2.0', id: 3, method: 'tools/list' });
  assert.equal(rootAudRes.status, 401);
  assert.match(rootAudRes.headers.get('www-authenticate') || '', /Bearer .*resource_metadata=/);

  // 6. Restore: canonical audience token → 200
  const good = await mintOAuthToken(env, { resource: 'https://natal.unforced.dev/mcp' });
  const okRes = await mcpRpc(env, good.accessToken, { jsonrpc: '2.0', id: 4, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  assert.equal(okRes.status, 200);
  const initJson = await okRes.json();
  assert.equal(initJson.result.serverInfo.name, 'natal');

  // 7. Expired token → 401 with WWW-Authenticate
  for (const [k, raw] of kv.map.entries()) {
    if (k.startsWith('token:')) {
      const obj = JSON.parse(raw);
      obj.expiresAt = Math.floor(Date.now() / 1000) - 60;
      kv.map.set(k, JSON.stringify(obj));
    }
  }
  const expRes = await mcpRpc(env, good.accessToken, { jsonrpc: '2.0', id: 5, method: 'tools/list' });
  assert.equal(expRes.status, 401);
  assert.match(expRes.headers.get('www-authenticate') || '', /Bearer .*resource_metadata=/);

  db.raw.close();
});

test('every MCP tool, scope gating, ai_access isolation, author_client badge, revocation, labels rejection, and metering', async () => {
  const db = makeLocalD1();
  const kv = makeMemoryKV();
  const env = { DB: db, OAUTH_KV: kv, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };

  // Seed a hidden person (ai_access = 0) and a visible person (ai_access = 1)
  db.raw.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES ('u-1', 'p-visible', 'Ada', '1990-06-15', '14:30', 0, 40.015, -105.2705, -6, 'America/Denver', 'Boulder, Colorado', 1, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);
  db.raw.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES ('u-1', 'p-hidden', 'Secret Parent', '1962-08-04', '12:00', 1, 51.5074, -0.1278, 1, 'Europe/London', 'London', 0, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);

  // Seed two notes: one ai_access = 1, one ai_access = 0
  db.raw.prepare(`
    INSERT INTO obc_notes (user_id, id, person_id, anchor_kind, anchor_id, body, author, ai_client, ai_access, created_at, updated_at)
    VALUES ('u-1', 'note-visible', 'p-visible', 'chapter', 'ch:test@2026-10-03', 'Visible reflection text', 'person', NULL, 1, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);
  db.raw.prepare(`
    INSERT INTO obc_notes (user_id, id, person_id, anchor_kind, anchor_id, body, author, ai_client, ai_access, created_at, updated_at)
    VALUES ('u-1', 'note-secret', 'p-visible', 'chapter', 'ch:test@2026-10-03', 'TOP SECRET DIARY ENTRY', 'person', NULL, 0, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);

  // --- Scope gating test (charts:read only) ---
  const readOnly = await mintOAuthToken(env, { scopes: ['charts:read'], clientName: 'ReadOnlyBot' });
  const roListRes = await mcpRpc(env, readOnly.accessToken, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(roListRes.status, 200);
  const roNames = (await roListRes.json()).result.tools.map((t) => t.name);
  assert.ok(roNames.includes('list_saved_people'));
  assert.ok(!roNames.includes('save_person'));
  assert.ok(!roNames.includes('read_notes'));
  assert.ok(!roNames.includes('save_note'));

  // Direct call to read_notes / save_note with charts:read-only token MUST fail cleanly
  const blockedRead = await (await mcpRpc(env, readOnly.accessToken, {
    jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'read_notes', arguments: {} }
  })).json();
  assert.equal(blockedRead.result.isError, true);
  assert.doesNotMatch(blockedRead.result.content[0].text, /Visible reflection|TOP SECRET/);

  const blockedWrite = await (await mcpRpc(env, readOnly.accessToken, {
    jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'save_note', arguments: { body: 'Unauthorized write' } }
  })).json();
  assert.equal(blockedWrite.result.isError, true);

  // --- Full 4-scope token ---
  const full = await mintOAuthToken(env, {
    scopes: ['charts:read', 'charts:write', 'notes:read', 'notes:write'],
    clientName: 'Claude Desktop'
  });

  // Verify tools/list returns ALL exact 14 tools
  const fullList = (await (await mcpRpc(env, full.accessToken, { jsonrpc: '2.0', id: 10, method: 'tools/list' })).json()).result.tools;
  assert.equal(fullList.length, 14);
  assert.deepEqual(fullList.map((t) => t.name), [...MCP_TOOL_NAMES]);
  for (const t of fullList) {
    assert.equal(t.inputSchema.additionalProperties, false, `${t.name} must enforce additionalProperties: false`);
  }

  const callTool = async (id, name, args = {}) => {
    const res = await mcpRpc(env, full.accessToken, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    assert.equal(res.status, 200);
    return (await res.json()).result;
  };

  // Tool 1: resolve_place (0 units)
  const t1 = await callTool(11, 'resolve_place', { query: 'Boulder, Colorado', date: '1990-06-15', time: '14:30' });
  assert.ok(!t1.isError);
  const t1Data = JSON.parse(t1.content[0].text);
  assert.equal(t1Data.candidates[0].iana, 'America/Denver');

  // Tool 2: list_saved_people (0 units; hides ai_access=0!)
  const t2 = await callTool(12, 'list_saved_people', {});
  const t2Data = JSON.parse(t2.content[0].text);
  assert.equal(t2Data.people.length, 1);
  assert.equal(t2Data.people[0].name, 'Ada');
  assert.equal(t2Data.hiddenCount, 1);
  assert.doesNotMatch(t2.content[0].text, /Secret Parent/);

  // Tool 3: save_person (0 units)
  const t3 = await callTool(13, 'save_person', {
    name: 'Sam',
    birth: { birthDate: '1992-03-22', place: 'London, UK' },
    relationship: 'cofounder'
  });
  assert.ok(!t3.isError);
  const t3Data = JSON.parse(t3.content[0].text);
  assert.equal(t3Data.saved, true);
  assert.equal(t3Data.person.timeCertainty, 'unknown');

  // Tool 4: get_profile (1 unit)
  const t4 = await callTool(14, 'get_profile', { person: 'Ada', detail: 'summary' });
  assert.ok(!t4.isError);
  const t4Data = JSON.parse(t4.content[0].text);
  assert.equal(t4Data.kind, 'profile');
  assertNeutral(t4Data);

  // Tool 5: get_chart (1 unit, with labelled sidereal compare on hd)
  const t5 = await callTool(15, 'get_chart', { person: 'Ada', system: 'hd', compare: 'lahiri' });
  assert.ok(!t5.isError);
  const t5Data = JSON.parse(t5.content[0].text);
  assert.equal(t5Data.kind, 'chart');
  assert.equal(t5Data.data.system, 'hd');
  assert.equal(t5Data.data.compare.frame.ayanamsa, 'lahiri');
  assertNeutral(t5Data);

  // Tool 6: get_chord (1 unit)
  const t6 = await callTool(16, 'get_chord', { person: 'Ada', body: 'sun' });
  assert.ok(!t6.isError);
  const t6Data = JSON.parse(t6.content[0].text);
  assert.equal(t6Data.kind, 'chord');
  assert.equal(t6Data.data.notations.length, 5);
  assertNeutral(t6Data);

  // Tool 7: get_timing (1 unit)
  const t7 = await callTool(17, 'get_timing', { person: 'Ada', from: '2026-11-01', to: '2027-02-01' });
  assert.ok(!t7.isError);
  const t7Data = JSON.parse(t7.content[0].text);
  assert.equal(t7Data.kind, 'timing');
  assertNeutral(t7Data);

  // Tool 8: get_bond (1 unit; open beta includes timeline!)
  const t8 = await callTool(18, 'get_bond', { a: 'Ada', b: 'Sam', context: 'cofounder' });
  assert.ok(!t8.isError);
  const t8Data = JSON.parse(t8.content[0].text);
  assert.equal(t8Data.kind, 'bond');
  assert.equal(t8Data.data.entitlement.timeline, true);
  assert.ok(Array.isArray(t8Data.data.timeline.overlaps));
  assertNeutral(t8Data);

  // Verify metering: exactly 5 units consumed by tools 4–8 (0 by tools 1–3)
  const usageRow = db.raw.prepare("SELECT units FROM usage WHERE user_id = 'u-1' AND month = '2026-12'").get();
  assert.equal(usageRow.units, 5);

  // Tool 9: lookup_reference (0 units)
  const t9 = await callTool(19, 'lookup_reference', { ids: ['transit.saturn.square.sun', 'hexagram.23'] });
  assert.ok(!t9.isError);
  const t9Data = JSON.parse(t9.content[0].text);
  assert.ok(t9Data.entries['transit.saturn.hard.sun']);
  assert.ok(t9Data.entries['hexagram.23']);
  assertNeutral(t9Data);

  // Tool 10: read_notes — break-and-restore proof for ai_access = 0 isolation!
  const t10a = await callTool(20, 'read_notes', {});
  assert.ok(!t10a.isError);
  assert.doesNotMatch(t10a.content[0].text, /TOP SECRET DIARY ENTRY/);
  const t10aData = JSON.parse(t10a.content[0].text);
  assert.deepEqual(t10aData.notes.map((n) => n.id), ['note-visible']);

  // Flip ai_access = 1 → now visible; flip back to 0 → hidden again!
  db.raw.prepare("UPDATE obc_notes SET ai_access = 1 WHERE id = 'note-secret'").run();
  const t10b = JSON.parse((await callTool(21, 'read_notes', {})).content[0].text);
  assert.equal(t10b.notes.length, 2);
  db.raw.prepare("UPDATE obc_notes SET ai_access = 0 WHERE id = 'note-secret'").run();
  const t10c = JSON.parse((await callTool(22, 'read_notes', {})).content[0].text);
  assert.deepEqual(t10c.notes.map((n) => n.id), ['note-visible']);

  // Tool 11: save_note — stamps author='ai' and author_client='Claude Desktop'
  const t11 = await callTool(23, 'save_note', {
    body: 'AI reflection note saved with consent.',
    person: 'Ada',
    anchor_kind: 'chapter',
    anchor_id: 'ch:transit.saturn.square.sun@2026-10-03'
  });
  assert.ok(!t11.isError);
  const t11Data = JSON.parse(t11.content[0].text);
  assert.equal(t11Data.saved, true);
  assert.equal(t11Data.note.author, 'ai');
  assert.equal(t11Data.note.aiClient, 'Claude Desktop');
  assert.equal(t11Data.note.author_client, 'Claude Desktop');

  // Verify the saved AI note appears in GET /api/notes with its author_client badge
  const apiNotes = await (await handleNotes(env, { user: { id: 'u-1' } }, new Request('https://natal.unforced.dev/api/notes'))).json();
  const badged = apiNotes.notes.find((n) => n.id === t11Data.note.id);
  assert.equal(badged.author, 'ai');
  assert.equal(badged.author_client, 'Claude Desktop');

  // Break-and-restore proof: labels: true rejected in MCP
  const labelsBad = await callTool(24, 'get_profile', { person: 'Ada', labels: true });
  assert.equal(labelsBad.isError, true);
  assert.match(labelsBad.content[0].text, /labels option is not supported/);

  // Person-level revocation: turning ai_access = 0 hides Ada on the very next call
  db.raw.prepare("UPDATE people SET ai_access = 0 WHERE id = 'p-visible'").run();
  const afterPersonRevoke = await callTool(25, 'get_profile', { person: 'Ada' });
  assert.equal(afterPersonRevoke.isError, true);
  db.raw.prepare("UPDATE people SET ai_access = 1 WHERE id = 'p-visible'").run();

  // Metering cap (1,000 units/month even on personal plan — zero bypass!)
  db.raw.prepare("INSERT OR REPLACE INTO entitlements (user_id, plan, updated_at) VALUES ('u-1', 'personal', ?)").run(FIXED_NOW);
  db.raw.prepare("UPDATE usage SET units = ? WHERE user_id = 'u-1' AND month = '2026-12'").run(limits.MCP_UNITS_PER_MONTH);
  const capped = await callTool(26, 'get_profile', { person: 'Ada' });
  assert.equal(capped.isError, true);
  assert.match(capped.content[0].text, /1000/);
  // Unmetered tools still work when chart allowance is full
  const stillFree = await callTool(27, 'list_saved_people', {});
  assert.ok(!stillFree.isError);

  // Grant revocation via /api/oauth/grants/:grantId stops access on the VERY NEXT call!
  const grantsEnv = { ...env, OAUTH_PROVIDER: full.helpers };
  const listGrants = await (await handleOAuthGrants(grantsEnv, { user: { id: 'u-1' } }, new Request('https://natal.unforced.dev/api/oauth/grants'))).json();
  assert.ok(listGrants.grants.some((g) => g.id === full.grantId));

  const revokeRes = await handleOAuthGrants(
    grantsEnv,
    { user: { id: 'u-1' } },
    new Request(`https://natal.unforced.dev/api/oauth/grants/${full.grantId}`, { method: 'DELETE' }),
    full.grantId
  );
  assert.equal(revokeRes.status, 200);

  const afterRevoke = await mcpRpc(env, full.accessToken, { jsonrpc: '2.0', id: 28, method: 'tools/list' });
  assert.equal(afterRevoke.status, 401);

  db.raw.close();
});

test('Round-trip Envelope ID parity: /chart.json, /chart.md, MCP get_profile, and buildEnvelope() return the EXACT same id', async () => {
  const db = makeLocalD1();
  const kv = makeMemoryKV();
  const env = { DB: db, OAUTH_KV: kv, STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };

  const person = {
    date: '1990-06-15',
    time: { certainty: 'exact', time: '14:30' },
    utcOffset: -6,
    iana: 'America/Denver',
    lat: 40.015,
    lon: -105.2705,
    name: 'Ada',
    place: 'Boulder, Colorado'
  };

  // 1. Direct buildEnvelope(...)
  const corpus = await loadRawCorpus(env);
  const direct = buildEnvelope({
    kind: 'profile',
    person,
    now: FIXED_NOW,
    detail: 'summary',
    corpus,
    origin: 'https://natal.unforced.dev'
  });

  // 2. HTTP GET /chart.json
  const qs = 'd=1990-06-15&t=14:30&tz=-6&n=Ada&place=Boulder,+Colorado&lat=40.015&lon=-105.2705&iana=America/Denver';
  const jsonEnv = await (await defaultHandler.fetch(new Request(`https://natal.unforced.dev/chart.json?${qs}`), env)).json();

  // 3. HTTP GET /chart.md
  const mdText = await (await defaultHandler.fetch(new Request(`https://natal.unforced.dev/chart.md?${qs}`), env)).text();
  const mdIdMatch = /Envelope `(calc_[a-z2-7]+)`/.exec(mdText);
  assert.ok(mdIdMatch, 'Expected Envelope id in /chart.md');

  // 4. MCP get_profile
  const tok = await mintOAuthToken(env, { scopes: ['charts:read'] });
  const mcpRes = await (await mcpRpc(env, tok.accessToken, {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'get_profile',
      arguments: {
        person: {
          birthDate: '1990-06-15',
          birthTime: '14:30',
          utcOffset: -6,
          iana: 'America/Denver',
          lat: 40.015,
          lon: -105.2705,
          place: 'Boulder, Colorado'
        },
        detail: 'summary'
      }
    }
  })).json();
  assert.ok(!mcpRes.result.isError);
  const mcpEnv = JSON.parse(mcpRes.result.content[0].text);

  assert.equal(jsonEnv.id, direct.id, '/chart.json id must equal buildEnvelope id');
  assert.equal(mdIdMatch[1], direct.id, '/chart.md id must equal buildEnvelope id');
  assert.equal(mcpEnv.id, direct.id, 'MCP get_profile id must equal buildEnvelope id');

  db.raw.close();
});

test('MCP edge cases: free-tier save_note non-writing reply, 2,000-char read_notes cap & pagination, unknown-time omission, and JSON-RPC transport', async () => {
  const db = makeLocalD1();
  const kv = makeMemoryKV();
  const envFree = { DB: db, OAUTH_KV: kv, STAGING: 'true', PERSONAL_OPEN_BETA: 'false', NOW: FIXED_NOW };

  // Seed 3 visible notes (one > 2,000 chars) with distinct timestamps
  db.raw.prepare(`
    INSERT INTO obc_notes (user_id, id, body, author, ai_access, created_at, updated_at)
    VALUES
      ('u-1', 'n-old', 'Older note', 'person', 1, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'),
      ('u-1', 'n-mid', 'Middle note', 'person', 1, '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z'),
      ('u-1', 'n-new', ?, 'person', 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z')
  `).run('X'.repeat(2500));

  const tok = await mintOAuthToken(envFree, {
    scopes: ['charts:read', 'notes:read', 'notes:write'],
    clientName: 'ChatGPT'
  });

  // 1. Free tier (beta off): save_note returns plain Personal message and writes NOTHING
  const freeWrite = await (await mcpRpc(envFree, tok.accessToken, {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'save_note', arguments: { body: 'Should not persist on free tier' } }
  })).json();
  assert.ok(!freeWrite.result.isError);
  const fwData = JSON.parse(freeWrite.result.content[0].text);
  assert.equal(fwData.saved, false);
  assert.match(fwData.message, /Personal/i);
  const countAfter = db.raw.prepare("SELECT COUNT(*) AS n FROM obc_notes WHERE user_id = 'u-1'").get();
  assert.equal(countAfter.n, 3);

  // 2. Free tier: read_notes STILL works, newest-first, body capped at 2,000 chars, cursor paginated
  const page1 = JSON.parse((await (await mcpRpc(envFree, tok.accessToken, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'read_notes', arguments: { limit: 2 } }
  })).json()).result.content[0].text);
  assert.deepEqual(page1.notes.map((n) => n.id), ['n-new', 'n-mid']);
  assert.equal(page1.notes[0].body.length, 2000);
  assert.ok(page1.nextCursor);

  const page2 = JSON.parse((await (await mcpRpc(envFree, tok.accessToken, {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'read_notes', arguments: { limit: 2, cursor: page1.nextCursor } }
  })).json()).result.content[0].text);
  assert.deepEqual(page2.notes.map((n) => n.id), ['n-old']);
  assert.equal(page2.nextCursor, null);

  // 3. Unknown birth time omits Ascendant / houses / Places
  const unkEnv = JSON.parse((await (await mcpRpc(envFree, tok.accessToken, {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: {
      name: 'get_profile',
      arguments: { person: { birthDate: '1962-08-04', place: 'London, UK' } }
    }
  })).json()).result.content[0].text);
  assert.equal(unkEnv.uncertainty.birthTime.certainty, 'unknown');
  assert.equal(unkEnv.data.systems.tropical.find((f) => f.id === 'natal.tropical.ascendant'), undefined);
  assert.equal(unkEnv.data.systems.places.length, 0);
  assert.ok(unkEnv.uncertainty.notes.length > 0);
  assertNeutral(unkEnv);

  // 4. JSON-RPC transport: notifications/initialized -> 202, ping -> {}, unknown method -> -32601, OPTIONS -> 204
  const notifRes = await mcpRpc(envFree, tok.accessToken, { jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(notifRes.status, 202);

  const pingRes = await (await mcpRpc(envFree, tok.accessToken, { jsonrpc: '2.0', id: 5, method: 'ping' })).json();
  assert.deepEqual(pingRes.result, {});

  const badMethod = await (await mcpRpc(envFree, tok.accessToken, { jsonrpc: '2.0', id: 6, method: 'unknown/method' })).json();
  assert.equal(badMethod.error.code, -32601);

  const optRes = await worker.fetch(new Request('https://natal.unforced.dev/mcp', { method: 'OPTIONS' }), envFree, { waitUntil() {} });
  assert.equal(optRes.status, 204);

  db.raw.close();
});
