/**
 * Open Human Design (OHD) MCP Back-Compat Tool Aliases & `ui://open-human-design/chart` Resource Tests.
 *
 * Verifies:
 *   1. `tools/list` stays strictly at Natal's 14 canonical tools across all scope combinations
 *      (zero deprecated alias names leaked into `tools/list`).
 *   2. Transparent legacy `tools/call` aliases:
 *      - `compute_chart` -> `get_chart` (`system: 'hd'`, flat & nested birth args, saved person,
 *        `timeUnknown`, 1-digit hour padding, `_deprecated.aliasOf`, MCP App `_meta` bodygraph payload)
 *      - `compare_charts` -> `get_bond` (`personA`/`personB` and `a`/`b`, zero compatibility score)
 *      - `get_transits` -> `get_timing` (`birth` + `date`, flat birth + `date`, default today)
 *      - `list_people` -> `list_saved_people` (strict `charts:read` scope enforcement + `ai_access=1`)
 *   3. Exact metering (1 unit per metered alias, refunded on error, 1,000-unit cap enforced
 *      on free/personal/supporter with zero bypass, `list_people` free even at cap).
 *   4. Zero Gene Keys IP leaks across every alias response, SVG plate, and MCP App HTML
 *      (`assertNeutral`, `assertNeutralText`, plus mechanical triad/ring/coinage scanner),
 *      and rejection of `labels` / `geneKeysLabels` / `includeSpectrum`.
 *   5. `resources/list` & `resources/read` for `ui://open-human-design/chart` alongside the 5 `natal://*` resources (exact MCP App
 *      MIME type & CSP metadata, valid HTML/SVG, 0 IP leaks, clean JSON-RPC `-32002` on unknown URI).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { assertNeutral, assertNeutralText, limits } from '@natal/contract';
import {
  GK_SPECTRUM_TRIADS,
  GK_CODON_RING_NAMES,
  GK_EXTRA_RING_NAMES,
  GK_COINAGE_WORDS
} from '../packages/editorial/ip-wall-data.js';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') {
      return { shortCircuit: true, url: 'data:text/javascript,export class WorkerEntrypoint {}' };
    }
    return nextResolve(specifier, context);
  }
});

const { default: worker } = await import('../worker/index.js');
import {
  MCP_TOOL_NAMES,
  LEGACY_TOOL_ALIASES,
  CHART_WIDGET_URI,
  CHART_WIDGET_PAYLOAD_KEY,
  CHART_WIDGET_MIME
} from '../worker/mcp.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FIXED_NOW = '2026-12-16T12:00:00.000Z';

const ALL_RING_NAMES = [...Object.values(GK_CODON_RING_NAMES), ...GK_EXTRA_RING_NAMES];
const ALL_RING_RES = ALL_RING_NAMES.map((n) => ({
  name: n,
  re: new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
}));
const ALL_COINAGE_RES = GK_COINAGE_WORDS.map((w) => ({
  word: w,
  re: new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
}));
const ALL_TRIADS = Object.entries(GK_SPECTRUM_TRIADS).map(([k, words]) => ({
  key: Number(k),
  words: [...new Set(words)]
}));

function assertZeroRuddIpLeaks(payload, { mask = [] } = {}) {
  if (payload && typeof payload === 'object') {
    assertNeutral(payload);
  }
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
  assertNeutralText(raw, { mask });
  // Matches the 2026-12-18 policy enforced by @natal/contract: ring names and
  // spectrum triads are permitted strictly as attributed labels (Rudd + genekeys.com),
  // never as copied prose or uncredited labels.
  let text = raw;
  for (const m of mask) {
    if (m) text = text.split(m).join(' ');
  }
  const hasCredit = /Rudd[\s\S]*genekeys\.com|genekeys\.com[\s\S]*Rudd/i.test(text);
  for (const { name, re } of ALL_RING_RES) {
    if (re.test(text)) {
      assert.ok(hasCredit, `Gene Keys ring name "${name}" appeared without Rudd + genekeys.com credit`);
    }
  }
  for (const { key, words } of ALL_TRIADS) {
    const hits = words.filter((w) =>
      new RegExp(`(?<![A-Za-z])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z])`).test(text)
    );
    if (hits.length >= 2) {
      assert.ok(hasCredit, `Gene Key ${key} triad labels (${hits.join(', ')}) appeared without Rudd + genekeys.com credit`);
    }
  }
}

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

  db.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES ('u-1', 'p-ada', 'Ada', '1990-06-15', '14:30', 0, 40.015, -105.2705, -6, 'America/Denver', 'Boulder, Colorado', 1, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);
  db.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES ('u-1', 'p-sam', 'Sam', '1992-03-22', '12:00', 1, 51.5074, -0.1278, 0, 'Europe/London', 'London, UK', 1, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);
  db.prepare(`
    INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES ('u-1', 'p-secret', 'Hidden Relative', '1962-08-04', '12:00', 1, 51.5074, -0.1278, 1, 'Europe/London', 'London, UK', 0, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);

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

function makePkce() {
  const verifier = 'v_' + 'b'.repeat(48);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

async function mintOAuthToken(env, {
  userId = 'u-1',
  email = 'ada@example.test',
  clientName = 'OHD Legacy Client',
  scopes = ['charts:read', 'charts:write', 'notes:read', 'notes:write'],
  resource = 'https://natal.unforced.dev/mcp'
} = {}) {
  const ctx = { waitUntil() {} };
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

  const { verifier, challenge } = makePkce();
  if (!env.OAUTH_PROVIDER) {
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
    code_challenge_method: 'S256',
    resource
  });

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
      audience: resource
    }
  });
  const code = new URL(redirectTo).searchParams.get('code');
  assert.ok(code);

  const tokenRes = await worker.fetch(new Request('https://natal.unforced.dev/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: client.client_id,
      redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
      code_verifier: verifier,
      resource
    })
  }), env, ctx);
  assert.equal(tokenRes.status, 200);
  const tokenJson = await tokenRes.json();
  return { accessToken: tokenJson.access_token };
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

function getUsageUnits(db) {
  const row = db.raw.prepare("SELECT units FROM usage WHERE user_id = 'u-1' AND month = '2026-12'").get();
  return row ? row.units : 0;
}

// ============================================================================
// 1. tools/list stays strictly the 14 canonical tools
// ============================================================================

test('tools/list stays strictly the 14 canonical tools with zero deprecated aliases leaked', async () => {
  const db = makeLocalD1();
  const env = { DB: db, OAUTH_KV: makeMemoryKV(), STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };

  const legacyNames = Object.keys(LEGACY_TOOL_ALIASES);
  assert.deepEqual(legacyNames.sort(), ['compare_charts', 'compute_chart', 'get_transits', 'list_people']);

  const full = await mintOAuthToken(env, { scopes: ['charts:read', 'charts:write', 'notes:read', 'notes:write'] });
  const fullTools = (await (await mcpRpc(env, full.accessToken, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json()).result.tools;
  assert.equal(fullTools.length, 14);
  assert.deepEqual(fullTools.map((t) => t.name), [...MCP_TOOL_NAMES]);
  for (const legacy of legacyNames) {
    assert.ok(!fullTools.some((t) => t.name === legacy), `tools/list must NOT include deprecated alias ${legacy}`);
  }
  for (const t of fullTools) {
    assert.equal(t.inputSchema.additionalProperties, false, `${t.name} keeps strict schema`);
  }

  // Also check reduced-scope tokens never leak aliases
  const notesOnly = await mintOAuthToken(env, { scopes: ['notes:read'] });
  const notesOnlyNames = (await (await mcpRpc(env, notesOnly.accessToken, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()).result.tools.map((t) => t.name);
  for (const legacy of legacyNames) {
    assert.ok(!notesOnlyNames.includes(legacy));
  }
  assert.ok(!notesOnlyNames.includes('list_saved_people'));

  // Non-alias removed OHD tools (delete_person) remain unknown
  const unknownRes = (await (await mcpRpc(env, full.accessToken, {
    jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'delete_person', arguments: { id: 'p-1' } }
  })).json()).result;
  assert.equal(unknownRes.isError, true);
  assert.match(unknownRes.content[0].text, /Unknown tool "delete_person"/);

  db.raw.close();
});

// ============================================================================
// 2. compute_chart legacy alias (flat args, nested OHD args, saved person, SVG, IP wall)
// ============================================================================

test('compute_chart adapts flat & nested OHD birth args to get_chart(hd), returns _deprecated + IP-clean bodygraph SVG', async () => {
  const db = makeLocalD1();
  const env = { DB: db, OAUTH_KV: makeMemoryKV(), STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };
  const full = await mintOAuthToken(env);

  const call = async (id, name, args) => {
    const res = await mcpRpc(env, full.accessToken, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    assert.equal(res.status, 200);
    return (await res.json()).result;
  };

  // 2a. Flat legacy birth args: birthDate, birthTime, timezone, latitude, longitude, name (detail: 'standard' attaches SVG)
  const rFlat = await call(10, 'compute_chart', {
    birthDate: '1990-06-15',
    birthTime: '14:30',
    timezone: -6,
    latitude: 40.015,
    longitude: -105.2705,
    name: 'Ada',
    detail: 'standard'
  });
  assert.ok(!rFlat.isError, rFlat.content?.[0]?.text);
  const flatData = JSON.parse(rFlat.content[0].text);
  assert.equal(flatData.contract, 'natal.calc/1');
  assert.equal(flatData.kind, 'chart');
  assert.equal(flatData.data.system, 'hd');
  assert.equal(flatData.subject.name, 'Ada');
  assert.equal(flatData.uncertainty.birthTime.certainty, 'exact');
  assert.equal(flatData._deprecated?.aliasOf, 'get_chart');
  assert.match(flatData._deprecated?.message || '', /compute_chart.*get_chart/);
  assertZeroRuddIpLeaks(flatData, { mask: ['Ada'] });

  // MCP App bodygraph panel attachment
  assert.equal(rFlat._meta?.ui?.resourceUri, CHART_WIDGET_URI);
  assert.equal(typeof rFlat._meta?.[CHART_WIDGET_PAYLOAD_KEY]?.svg, 'string');
  assert.match(rFlat._meta?.[CHART_WIDGET_PAYLOAD_KEY]?.svg, /^<svg\b[\s\S]*<\/svg>$/);
  assert.match(rFlat._meta?.[CHART_WIDGET_PAYLOAD_KEY]?.svg, /data-plate="hd"/);
  assert.equal(rFlat._meta?.[CHART_WIDGET_PAYLOAD_KEY]?.name, 'Ada');
  assertZeroRuddIpLeaks(rFlat._meta?.[CHART_WIDGET_PAYLOAD_KEY]?.svg, { mask: ['Ada'] });

  // 2b. Flat shorthand args with 1-digit hour + tz + timeUnknown: true
  const rSh = await call(11, 'compute_chart', {
    date: '1990-06-15',
    time: '9:05',
    tz: -6,
    lat: 40.015,
    lon: -105.2705
  });
  assert.ok(!rSh.isError, rSh.content?.[0]?.text);
  const shData = JSON.parse(rSh.content[0].text);
  assert.equal(shData.uncertainty.birthTime.certainty, 'exact');
  assert.equal(shData.subject.birth.time, '09:05');
  assert.equal(shData._deprecated?.aliasOf, 'get_chart');
  assertZeroRuddIpLeaks(shData);

  const rUnknown = await call(12, 'compute_chart', {
    date: '1962-08-04',
    time: '14:30',
    timeUnknown: true,
    timezone: 'Europe/London',
    lat: 51.5074,
    lon: -0.1278,
    detail: 'standard'
  });
  assert.ok(!rUnknown.isError, rUnknown.content?.[0]?.text);
  const unkData = JSON.parse(rUnknown.content[0].text);
  assert.equal(unkData.uncertainty.birthTime.certainty, 'unknown');
  assert.equal(unkData.subject.birth.time, null);
  assertZeroRuddIpLeaks(unkData);
  assertZeroRuddIpLeaks(rUnknown._meta?.[CHART_WIDGET_PAYLOAD_KEY]?.svg);

  // 2c. Multi-system arrays are rejected explicitly (never silently collapsed to hd)
  const unitsBeforeMulti = getUsageUnits(db);
  const rMulti = await call(13, 'compute_chart', {
    birth: { birthDate: '1990-06-15', birthTime: '14:30', place: 'Boulder, Colorado' },
    systems: ['human_design', 'gene_keys'],
    detail: 'full',
    image: 'auto'
  });
  assert.equal(rMulti.isError, true);
  assert.match(rMulti.content[0].text, /multiple systems/i);
  assert.equal(getUsageUnits(db), unitsBeforeMulti, 'rejected multi-system compute_chart must refund unit');

  // 2c-ii. Nested OHD birth object with single system ['human_design'] attaches IP-clean SVG
  const rNested = await call(131, 'compute_chart', {
    birth: { birthDate: '1990-06-15', birthTime: '14:30', place: 'Boulder, Colorado' },
    systems: ['human_design'],
    detail: 'full',
    image: 'auto'
  });
  assert.ok(!rNested.isError, rNested.content?.[0]?.text);
  const nestedData = JSON.parse(rNested.content[0].text);
  assert.equal(nestedData.data.system, 'hd');
  assert.equal(nestedData._deprecated?.aliasOf, 'get_chart');
  assertZeroRuddIpLeaks(nestedData, { mask: ['Boulder, Colorado'] });
  assertZeroRuddIpLeaks(rNested._meta?.[CHART_WIDGET_PAYLOAD_KEY]?.svg, { mask: ['Boulder, Colorado'] });

  // 2d. Single systems: ['gene_keys'] stays strictly IP-clean (labels: false)
  const rGk = await call(14, 'compute_chart', {
    birth: 'Ada',
    systems: ['gene_keys'],
    detail: 'full'
  });
  assert.ok(!rGk.isError, rGk.content?.[0]?.text);
  const gkData = JSON.parse(rGk.content[0].text);
  assert.equal(gkData.data.system, 'gk');
  assert.equal(gkData._deprecated?.aliasOf, 'get_chart');
  assertZeroRuddIpLeaks(gkData, { mask: ['Ada', 'Boulder, Colorado'] });

  // 2e. Hidden saved person (ai_access = 0) stays invisible on compute_chart
  const unitsBeforeHidden = getUsageUnits(db);
  const rHidden = await call(15, 'compute_chart', { birth: 'Hidden Relative' });
  assert.equal(rHidden.isError, true);
  assert.equal(getUsageUnits(db), unitsBeforeHidden, 'failed compute_chart must refund unit');

  // 2f. labels / geneKeysLabels / includeSpectrum rejected & refunded
  for (const badArgs of [
    { birth: 'Ada', labels: true },
    { birth: 'Ada', geneKeysLabels: true },
    { birth: { birthDate: '1990-06-15', place: 'Boulder, Colorado', includeSpectrum: true } }
  ]) {
    const before = getUsageUnits(db);
    const bad = await call(16, 'compute_chart', badArgs);
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /not supported/i);
    assert.equal(getUsageUnits(db), before, 'labels-rejected compute_chart must refund unit');
  }

  // Verify exact 5 successful metered compute_chart calls consumed 5 units
  assert.equal(getUsageUnits(db), 5);

  db.raw.close();
});

// ============================================================================
// 3. compare_charts & get_transits legacy aliases
// ============================================================================

test('compare_charts -> get_bond (zero compatibility score) and get_transits -> get_timing', async () => {
  const db = makeLocalD1();
  const env = { DB: db, OAUTH_KV: makeMemoryKV(), STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };
  const full = await mintOAuthToken(env);

  const call = async (id, name, args) => {
    const res = await mcpRpc(env, full.accessToken, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    assert.equal(res.status, 200);
    return (await res.json()).result;
  };

  // 3a. compare_charts with legacy personA / personB (mixed saved name + flat object)
  const rBond1 = await call(20, 'compare_charts', {
    personA: 'Ada',
    personB: { date: '1992-03-22', timeUnknown: true, timezone: 0, latitude: 51.5074, longitude: -0.1278, name: 'Sam' }
  });
  assert.ok(!rBond1.isError, rBond1.content?.[0]?.text);
  const bond1 = JSON.parse(rBond1.content[0].text);
  assert.equal(bond1.contract, 'natal.calc/1');
  assert.equal(bond1.kind, 'bond');
  assert.equal(bond1._deprecated?.aliasOf, 'get_bond');
  assert.match(bond1._deprecated?.message || '', /compare_charts.*get_bond/);
  const bondScoreCheck = JSON.stringify({ ...bond1, links: undefined, data: { ...bond1.data, rules: [] } });
  assert.doesNotMatch(bondScoreCheck, /\b(compatibilityScore|matchScore|soulmate|twin flame|rating)\b|\b\d+\s*%(?![0-9A-Fa-f]{2})|\/\s*100\b/i);
  assertZeroRuddIpLeaks(bond1, { mask: ['Ada', 'Boulder, Colorado', 'Sam'] });

  // 3b. compare_charts with a / b + context
  const rBond2 = await call(21, 'compare_charts', { a: 'Ada', b: 'Sam', context: 'cofounder' });
  assert.ok(!rBond2.isError, rBond2.content?.[0]?.text);
  const bond2 = JSON.parse(rBond2.content[0].text);
  assert.equal(bond2.kind, 'bond');
  assert.equal(bond2.data.context, 'cofounder');
  assert.equal(bond2._deprecated?.aliasOf, 'get_bond');
  assertZeroRuddIpLeaks(bond2, { mask: ['Ada', 'Boulder, Colorado', 'Sam', 'London, UK'] });

  // 3c. compare_charts missing personB fails cleanly & refunds
  const unitsBeforeMissing = getUsageUnits(db);
  const rBondBad = await call(22, 'compare_charts', { personA: 'Ada' });
  assert.equal(rBondBad.isError, true);
  assert.equal(getUsageUnits(db), unitsBeforeMissing);

  // 3d. get_transits with nested OHD birth + date
  const rTr1 = await call(23, 'get_transits', {
    birth: 'Ada',
    date: '2026-12-20'
  });
  assert.ok(!rTr1.isError, rTr1.content?.[0]?.text);
  const tr1 = JSON.parse(rTr1.content[0].text);
  assert.equal(tr1.contract, 'natal.calc/1');
  assert.equal(tr1.kind, 'timing');
  assert.equal(tr1.asOf, '2026-12-20');
  assert.equal(tr1._deprecated?.aliasOf, 'get_timing');
  assert.match(tr1._deprecated?.message || '', /get_transits.*get_timing/);
  assertZeroRuddIpLeaks(tr1, { mask: ['Ada', 'Boulder, Colorado'] });

  // 3e. get_transits with flat birth args + date
  const rTr2 = await call(24, 'get_transits', {
    birthDate: '1990-06-15',
    birthTime: '14:30',
    timezone: -6,
    latitude: 40.015,
    longitude: -105.2705,
    date: '2026-12-25'
  });
  assert.ok(!rTr2.isError, rTr2.content?.[0]?.text);
  const tr2 = JSON.parse(rTr2.content[0].text);
  assert.equal(tr2.kind, 'timing');
  assert.equal(tr2.asOf, '2026-12-25');
  assert.equal(tr2.subject.birth.date, '1990-06-15');
  assert.equal(tr2._deprecated?.aliasOf, 'get_timing');
  assertZeroRuddIpLeaks(tr2);

  // 3f. get_transits with invalid date fails cleanly & refunds
  const unitsBeforeBadDate = getUsageUnits(db);
  const rTrBad = await call(25, 'get_transits', { birth: 'Ada', date: 'not-a-date' });
  assert.equal(rTrBad.isError, true);
  assert.equal(getUsageUnits(db), unitsBeforeBadDate);

  // 3g. labels rejection on compare_charts & get_transits
  const unitsBeforeLabels = getUsageUnits(db);
  const rBondLabels = await call(26, 'compare_charts', { personA: 'Ada', personB: 'Sam', labels: true });
  const rTrLabels = await call(27, 'get_transits', { birth: 'Ada', geneKeysLabels: true });
  assert.equal(rBondLabels.isError, true);
  assert.equal(rTrLabels.isError, true);
  assert.equal(getUsageUnits(db), unitsBeforeLabels);

  // 4 successful metered calls total (2 compare_charts + 2 get_transits)
  assert.equal(getUsageUnits(db), 4);

  db.raw.close();
});

// ============================================================================
// 4. list_people scope enforcement + metering cap on all legacy aliases
// ============================================================================

test('list_people enforces charts:read scope & ai_access=1; the 1,000-unit cap blocks all metered aliases across all plans', async () => {
  const db = makeLocalD1();
  const env = { DB: db, OAUTH_KV: makeMemoryKV(), STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };

  // 4a. Caller WITHOUT charts:read (notes:read only) MUST be rejected by list_people!
  const noChartsRead = await mintOAuthToken(env, { scopes: ['notes:read'], clientName: 'NotesOnlyBot' });
  const blockedList = (await (await mcpRpc(env, noChartsRead.accessToken, {
    jsonrpc: '2.0', id: 30, method: 'tools/call', params: { name: 'list_people', arguments: {} }
  })).json()).result;
  assert.equal(blockedList.isError, true);
  assert.match(blockedList.content[0].text, /charts:read/);
  assert.doesNotMatch(blockedList.content[0].text, /Ada|Sam|Hidden Relative/);

  // Caller WITHOUT charts:read also cannot resolve saved names via compute_chart / compare_charts / get_transits
  const blockedSavedCompute = (await (await mcpRpc(env, noChartsRead.accessToken, {
    jsonrpc: '2.0', id: 31, method: 'tools/call', params: { name: 'compute_chart', arguments: { birth: 'Ada' } }
  })).json()).result;
  assert.equal(blockedSavedCompute.isError, true);
  assert.match(blockedSavedCompute.content[0].text, /charts:read/);
  assert.equal(getUsageUnits(db), 0, 'scope-rejected saved compute_chart must refund unit');

  // 4b. Caller WITH charts:read gets visible ai_access=1 people + _deprecated.aliasOf
  const withRead = await mintOAuthToken(env, { scopes: ['charts:read'], clientName: 'LegacyReader' });
  const okList = (await (await mcpRpc(env, withRead.accessToken, {
    jsonrpc: '2.0', id: 32, method: 'tools/call', params: { name: 'list_people', arguments: {} }
  })).json()).result;
  assert.ok(!okList.isError, okList.content?.[0]?.text);
  const listData = JSON.parse(okList.content[0].text);
  assert.deepEqual(listData.people.map((p) => p.name).sort(), ['Ada', 'Sam']);
  assert.equal(listData.hiddenCount, 1);
  assert.equal(listData._deprecated?.aliasOf, 'list_saved_people');
  assert.match(listData._deprecated?.message || '', /list_people.*list_saved_people/);
  assert.doesNotMatch(okList.content[0].text, /Hidden Relative/);
  assert.equal(getUsageUnits(db), 0, 'list_people must not consume meter units');
  assertZeroRuddIpLeaks(listData, { mask: ['Ada', 'Sam', 'Boulder, Colorado', 'London, UK'] });

  // 4c. Cap: at 1,000 units on free, personal, AND legacy supporter, ALL metered aliases are blocked
  db.raw.prepare("INSERT OR REPLACE INTO usage (user_id, month, units) VALUES ('u-1', '2026-12', ?)").run(limits.MCP_UNITS_PER_MONTH);
  for (const plan of ['free', 'personal', 'supporter']) {
    db.raw.prepare("INSERT OR REPLACE INTO entitlements (user_id, plan, updated_at) VALUES ('u-1', ?, ?)").run(plan, FIXED_NOW);
    for (const [aliasName, args] of [
      ['compute_chart', { birth: 'Ada' }],
      ['compare_charts', { personA: 'Ada', personB: 'Sam' }],
      ['get_transits', { birth: 'Ada', date: '2026-12-16' }]
    ]) {
      const capped = (await (await mcpRpc(env, withRead.accessToken, {
        jsonrpc: '2.0', id: 40, method: 'tools/call', params: { name: aliasName, arguments: args }
      })).json()).result;
      assert.equal(capped.isError, true, `${aliasName} must be capped on plan=${plan}`);
      assert.match(capped.content[0].text, /1000/);
    }
    // Unmetered list_people still works at cap!
    const stillFree = (await (await mcpRpc(env, withRead.accessToken, {
      jsonrpc: '2.0', id: 41, method: 'tools/call', params: { name: 'list_people', arguments: {} }
    })).json()).result;
    assert.ok(!stillFree.isError, `list_people should still work at cap on plan=${plan}`);
  }

  db.raw.close();
});

// ============================================================================
// 5. MCP App Bodygraph Resource (`ui://open-human-design/chart`)
// ============================================================================

test('resources/list & resources/read serve ui://open-human-design/chart alongside all 5 natal://* resources and return -32002 on unknown URI', async () => {
  const db = makeLocalD1();
  const env = { DB: db, OAUTH_KV: makeMemoryKV(), STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };
  const tok = await mintOAuthToken(env, { scopes: ['charts:read'] });

  // 5a. initialize advertises resources capability
  const initRes = await mcpRpc(env, tok.accessToken, {
    jsonrpc: '2.0', id: 50, method: 'initialize', params: { protocolVersion: '2025-06-18' }
  });
  assert.equal(initRes.status, 200);
  const initJson = await initRes.json();
  assert.ok(initJson.result.capabilities.resources, 'initialize must advertise resources capability');

  // 5b. resources/list advertises all charts:read natal://* resources + natal://account + ui://open-human-design/chart (5 for charts:read)
  const listRes = await mcpRpc(env, tok.accessToken, { jsonrpc: '2.0', id: 51, method: 'resources/list' });
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.result.resources.length, 5);
  const resEntry = listJson.result.resources.find((r) => r.uri === CHART_WIDGET_URI);
  assert.ok(resEntry, 'ui://open-human-design/chart must appear in resources/list');
  assert.equal(resEntry.uri, 'ui://open-human-design/chart');
  assert.equal(resEntry.mimeType, CHART_WIDGET_MIME);
  assert.equal(resEntry.mimeType, 'text/html;profile=mcp-app');
  assert.deepEqual(resEntry._meta?.ui?.csp?.resourceDomains, ['https://natal.unforced.dev']);
  assertZeroRuddIpLeaks(listJson.result);

  // Full scopes expose all 6 resources (5 natal://* + 1 MCP App widget)
  const fullTok = await mintOAuthToken(env, { scopes: ['charts:read', 'charts:write', 'notes:read', 'notes:write'] });
  const fullListJson = await (await mcpRpc(env, fullTok.accessToken, { jsonrpc: '2.0', id: 510, method: 'resources/list' })).json();
  assert.equal(fullListJson.result.resources.length, 6);

  // 5c. resources/read for ui://open-human-design/chart returns valid hardened MCP App HTML + 0 IP leaks
  const readRes = await mcpRpc(env, tok.accessToken, {
    jsonrpc: '2.0', id: 52, method: 'resources/read', params: { uri: CHART_WIDGET_URI }
  });
  assert.equal(readRes.status, 200);
  const readJson = await readRes.json();
  assert.equal(readJson.result.contents.length, 1);
  const item = readJson.result.contents[0];
  assert.equal(item.uri, 'ui://open-human-design/chart');
  assert.equal(item.mimeType, 'text/html;profile=mcp-app');
  assert.deepEqual(item._meta?.ui?.csp?.resourceDomains, ['https://natal.unforced.dev']);
  assert.match(item.text, /^<!doctype html><html>/i);
  assert.match(item.text, /ui\/initialize/);
  assert.match(item.text, /ui\/notifications\/size-changed/);
  assert.match(item.text, /<svg/);
  assert.doesNotMatch(item.text, /innerHTML\s*=/);
  assert.doesNotMatch(item.text, /openhumandesign/i);
  assertZeroRuddIpLeaks(item.text);

  // 5d. Canonical get_chart(system: 'hd', detail: 'standard') provides IP-clean bodygraph SVG; summary omits it
  const hdSummaryRes = await mcpRpc(env, tok.accessToken, {
    jsonrpc: '2.0', id: 530, method: 'tools/call', params: { name: 'get_chart', arguments: { person: 'Ada', system: 'hd', detail: 'summary' } }
  });
  const hdSummary = (await hdSummaryRes.json()).result;
  assert.ok(!hdSummary.isError);
  assert.equal(hdSummary.structuredContent, undefined, 'summary must omit inline SVG bloat');

  const hdChartRes = await mcpRpc(env, tok.accessToken, {
    jsonrpc: '2.0', id: 53, method: 'tools/call', params: { name: 'get_chart', arguments: { person: 'Ada', system: 'hd', detail: 'standard' } }
  });
  assert.equal(hdChartRes.status, 200);
  const hdResult = (await hdChartRes.json()).result;
  assert.ok(!hdResult.isError);
  assert.equal(hdResult._meta?.ui?.resourceUri, 'ui://open-human-design/chart');
  assert.match(hdResult._meta?.[CHART_WIDGET_PAYLOAD_KEY]?.svg || '', /^<svg\b[\s\S]*<\/svg>$/);
  assert.match(hdResult._meta?.[CHART_WIDGET_PAYLOAD_KEY]?.svg, /viewBox="/);
  assertZeroRuddIpLeaks(hdResult._meta?.[CHART_WIDGET_PAYLOAD_KEY]?.svg, { mask: ['Ada', 'Boulder, Colorado'] });

  // 5e. Unknown resource URI returns JSON-RPC -32002; missing URI returns -32602 (NEVER 500)
  for (const [badParams, expectedCode] of [
    [{ uri: 'ui://open-human-design/does-not-exist' }, -32002],
    [{ uri: 'https://evil.example/chart' }, -32002],
    [{}, -32602]
  ]) {
    const errRes = await mcpRpc(env, tok.accessToken, {
      jsonrpc: '2.0', id: 54, method: 'resources/read', params: badParams
    });
    assert.equal(errRes.status, 200, 'JSON-RPC error must return HTTP 200, never 500');
    const errJson = await errRes.json();
    assert.equal(errJson.error?.code, expectedCode);
    assert.ok(typeof errJson.error?.message === 'string' && errJson.error.message.length > 0);
  }

  db.raw.close();
});
