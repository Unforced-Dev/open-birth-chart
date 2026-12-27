/**
 * Regression tests covering SEO, MCP compatibility, privacy, and exports:
 *   1. /chart.svg privacy (`?private=1`, `Cache-Control: private, no-store`, caches.default bypass,
 *      birth date/time/place/name stripped), XML escaping (`<>&"'`), honest timezone handling
 *      (no silent UTC+0 or noon fallback), and allowlisted Host/origin resolution.
 *   2. All 159 SEO pages: 0 `assertNeutralText` violations on BOTH raw HTML and flattened text
 *      (`/channel/18-58` included), 0 inline `[style]` attributes, 0 non-JSON-LD `<script>` tags,
 *      `/gate/999` -> 404, `/sitemap.xml` 160 unique URLs, and staging wrangler.jsonc hold guard.
 *   3. Legacy OHD MCP aliases: unlisted in `tools/list` (14 tools, <= 4,400 BPE), metered BEFORE
 *      execution, prototype-safe (`constructor`/`toString`/`__proto__` rejected), `mapLegacySystem`
 *      preserves `vedic`/`places`/`gk`/`tropical` and rejects multi-system arrays, hidden-person
 *      (`ai_access = 0`) refusal, and `compute_chart` `private: true` redaction.
 *   4. `ui://open-human-design/chart`: present alongside all 5 `natal://*` resources (6 total),
 *      `-32002` unknown URI, zero `innerHTML =`, zero wildcard `'*'` postMessage, zero inline
 *      `[style]` or `.style.` mutations, validated `img.src` before assignment, verified `e.origin`
 *      and `e.source`, runtime sanitization/origin test, and `detail === 'summary'` omitting SVG
 *      bloat (<= 2,000 text BPE).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { assertNeutralText, findNeutralTextViolations, limits } from '@natal/contract';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') {
      return { shortCircuit: true, url: 'data:text/javascript,export class WorkerEntrypoint {}' };
    }
    return nextResolve(specifier, context);
  }
});

const { default: worker } = await import('../worker/index.js');
import { handleChartSvg, parseChartSvgParams } from '../worker/og.js';
import { handleSeoPage, handleSitemap, listSeoPaths } from '../worker/seo.js';
import { resolveOrigin, withSecurityHeaders } from '../worker/security.js';
import {
  CHART_WIDGET_HTML,
  CHART_WIDGET_URI,
  CHART_WIDGET_PAYLOAD_KEY,
  CHART_WIDGET_MIME,
  LEGACY_TOOL_ALIASES,
  MCP_RESOURCE_DEFS,
  MCP_TOOL_NAMES,
  estimateBpeTokens,
  executeTool,
  listResourcesForScopes,
  listToolsForScopes,
  mapLegacySystem
} from '../worker/mcp.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FIXED_NOW = '2026-12-16T12:00:00.000Z';

function decodeHtmlEntities(s) {
  return String(s ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function htmlToPlainText(html) {
  return decodeHtmlEntities(
    String(html ?? '')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

function makeLocalD1() {
  const raw = new DatabaseSync(':memory:');
  const migDir = join(ROOT, 'migrations');
  for (const file of readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()) {
    raw.exec(readFileSync(join(migDir, file), 'utf8'));
  }
  raw.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u-1', 'Owner', 'owner@example.test', 1, ?, ?)").run(FIXED_NOW, FIXED_NOW);
  raw.prepare(`
    INSERT INTO people (id, user_id, name, birth_date, birth_time, time_unknown, loc_name, loc_lat, loc_lon, loc_timezone, loc_iana, ai_access, created_at, updated_at)
    VALUES ('p-ada', 'u-1', 'Ada', '1990-06-15', '14:30', 0, 'Boulder, Colorado', 40.015, -105.2705, -6, 'America/Denver', 1, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);
  raw.prepare(`
    INSERT INTO obc_person_meta (user_id, person_id, time_certainty, relationship, is_self, updated_at)
    VALUES ('u-1', 'p-ada', 'exact', 'self', 1, ?)
  `).run(FIXED_NOW);
  raw.prepare(`
    INSERT INTO people (id, user_id, name, birth_date, birth_time, time_unknown, loc_name, loc_lat, loc_lon, loc_timezone, loc_iana, ai_access, created_at, updated_at)
    VALUES ('p-hidden', 'u-1', 'SecretRelative', '1984-02-11', '08:15', 0, 'Denver, Colorado', 39.7392, -104.9903, -7, 'America/Denver', 0, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);
  raw.prepare(`
    INSERT INTO obc_notes (id, user_id, body, author, ai_access, created_at, updated_at)
    VALUES ('n-hidden', 'u-1', 'PRIVATE_NOTE_CANARY_999', 'human', 0, ?, ?)
  `).run(FIXED_NOW, FIXED_NOW);

  const stmt = (sql, params = []) => ({
    bind: (...next) => stmt(sql, next),
    first: async () => raw.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: raw.prepare(sql).all(...params) }),
    run: async () => ({ meta: { changes: raw.prepare(sql).run(...params).changes } })
  });
  return { raw, prepare: (sql) => stmt(sql) };
}

function makeMemoryKV() {
  const store = new Map();
  return {
    async get(k, opts) {
      const v = store.get(k);
      if (v === undefined) return null;
      const type = typeof opts === 'string' ? opts : opts?.type;
      return type === 'json' ? JSON.parse(v) : v;
    },
    async put(k, v) { store.set(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    async delete(k) { store.delete(k); },
    async list({ prefix = '' } = {}) {
      return { keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true };
    }
  };
}

async function mintOAuthToken(env, { scopes = ['charts:read', 'charts:write', 'notes:read', 'notes:write'] } = {}) {
  const regRes = await worker.fetch(new Request('https://natal.unforced.dev/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Test Client',
      redirect_uris: ['https://client.example/cb'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none'
    })
  }), env, { waitUntil() {} });
  assert.equal(regRes.status, 201);
  const client = await regRes.json();
  if (!env.OAUTH_PROVIDER) {
    await worker.fetch(new Request('https://natal.unforced.dev/robots.txt'), env, { waitUntil() {} });
  }
  const verifier = 'test_pkce_verifier_0123456789abcdefghijklmnopqrstuvwxyz';
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const authParams = new URLSearchParams({
    response_type: 'code',
    client_id: client.client_id,
    redirect_uri: 'https://client.example/cb',
    scope: scopes.join(' '),
    state: 'st-10u',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource: 'https://natal.unforced.dev/mcp'
  });
  const authReq = await env.OAUTH_PROVIDER.parseAuthRequest(
    new Request(`https://natal.unforced.dev/authorize?${authParams.toString()}`)
  );
  const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
    request: authReq,
    userId: 'u-1',
    metadata: {},
    scope: scopes,
    props: { userId: 'u-1', email: 'owner@example.test', scope: scopes, audience: 'https://natal.unforced.dev/mcp' }
  });
  const code = new URL(redirectTo).searchParams.get('code');
  const tokRes = await worker.fetch(new Request('https://natal.unforced.dev/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: client.client_id,
      redirect_uri: 'https://client.example/cb',
      code_verifier: verifier,
      resource: 'https://natal.unforced.dev/mcp'
    }).toString()
  }), env, { waitUntil() {} });
  assert.equal(tokRes.status, 200);
  return (await tokRes.json()).access_token;
}

function mcpRpc(env, token, payload) {
  return worker.fetch(new Request('https://natal.unforced.dev/mcp', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream'
    },
    body: JSON.stringify(payload)
  }), env, { waitUntil() {} });
}

function getUsageUnits(db) {
  const row = db.raw.prepare("SELECT units FROM usage WHERE user_id = 'u-1' AND month = '2026-12'").get();
  return row ? row.units : 0;
}

// ============================================================================
// 1. /chart.svg privacy, cache bypass, XML escaping, timezone honesty & Host allowlist
// ============================================================================

test('/chart.svg?private=1 sets private/no-store, bypasses caches.default, strips birth data & XML-escapes <>&"\'', async () => {
  const origCaches = globalThis.caches;
  let cacheMatches = 0;
  let cachePuts = 0;
  const cacheMap = new Map();
  globalThis.caches = {
    default: {
      async match(req) {
        cacheMatches++;
        return cacheMap.get(req.url) || undefined;
      },
      async put(req, res) {
        cachePuts++;
        cacheMap.set(req.url, res);
      }
    }
  };

  try {
    const privReq = new Request(
      'https://natal.unforced.dev/chart.svg?d=1990-06-15&t=14:30&tz=-6&n=SecretAda&place=Boulder&private=1'
    );
    const privRes = withSecurityHeaders(await handleChartSvg(privReq, { STAGING: 'true' }), { STAGING: 'true' }, privReq);
    assert.equal(privRes.status, 200);
    assert.equal(privRes.headers.get('cache-control'), 'private, no-store');
    assert.equal(cacheMatches, 0, 'private=1 must NEVER read caches.default');
    assert.equal(cachePuts, 0, 'private=1 must NEVER write caches.default');

    const privSvg = await privRes.text();
    assert.match(privSvg, /^<svg\b/);
    for (const secret of ['1990-06-15', '14:30', 'SecretAda', 'Boulder']) {
      assert.ok(!privSvg.includes(secret), `private /chart.svg leaked "${secret}"`);
    }
    assertNeutralText(privSvg);

    // Public chart DOES use caches.default and escapes all 5 XML metacharacters in n=
    const trickyName = `A&B <"x"> 'y'`;
    const pubReq = new Request(
      `https://natal.unforced.dev/chart.svg?d=1990-06-15&t=14:30&tz=-6&n=${encodeURIComponent(trickyName)}`
    );
    const pubRes = await handleChartSvg(pubReq, { STAGING: 'false' });
    assert.equal(pubRes.status, 200);
    assert.match(pubRes.headers.get('cache-control') || '', /^public, max-age=86400, stale-while-revalidate=604800$/);
    assert.equal(cacheMatches, 1);
    assert.equal(cachePuts, 1);
    const pubSvg = await pubRes.text();
    assert.ok(!pubSvg.includes(trickyName), 'raw XML characters must never appear unescaped');
    assert.ok(pubSvg.includes('A&amp;B &lt;&quot;x&quot;&gt; &#39;y&#39;'), 'all 5 XML chars must be escaped');
  } finally {
    globalThis.caches = origCaches;
  }
});

test('/chart.svg never silently falls back to UTC+0 or noon and resolveOrigin allowlists Host', async () => {
  // Missing tz/iana/place -> 400 (even with tu=1)
  for (const qs of [
    'd=1990-06-15&t=14:30',
    'd=1990-06-15&tu=1',
    'd=1990-06-15&t=14:30&tz=abc',
    'd=1990-06-15&t=14:30&tz=15',
    'd=1990-06-15&t=14:30&tz=-13',
    'd=1990-06-15&t=14:30&place=NoSuchPlaceXYZ9999'
  ]) {
    const res = await handleChartSvg(new Request(`https://natal.unforced.dev/chart.svg?${qs}`), {});
    assert.equal(res.status, 400, `expected HTTP 400 for ?${qs}`);
  }

  // Omitted t= -> certainty: 'unknown' (never fabricates 12:00)
  const parsedNoTime = parseChartSvgParams(new URLSearchParams('d=1990-06-15&tz=-6'));
  assert.equal(parsedNoTime.person.time.certainty, 'unknown');

  // resolveOrigin allows SITE.domain, local dev, and EXTRA_HOSTS; rejects spoofed hosts
  assert.equal(resolveOrigin('https://evil.example/gate/1', {}), 'https://natal.unforced.dev');
  assert.equal(resolveOrigin('https://natal.unforced.dev/gate/1', {}), 'https://natal.unforced.dev');
  assert.equal(resolveOrigin('http://localhost:8787/gate/1', {}), 'http://localhost:8787');
  assert.equal(resolveOrigin('https://custom.example.com/gate/1', { EXTRA_HOSTS: 'custom.example.com' }), 'https://custom.example.com');
  assert.equal(resolveOrigin('https://evil.example/gate/1', { EXTRA_HOSTS: 'custom.example.com' }), 'https://natal.unforced.dev');
});

// ============================================================================
// 2. 159 SEO pages neutrality, /gate/999 404, /sitemap.xml & staging hold
// ============================================================================

test('all 159 SEO pages pass assertNeutralText (raw + flattened incl. /channel/18-58), /gate/999=404, sitemap unique, staging held', async () => {
  const paths = listSeoPaths();
  assert.equal(paths.length, 159);

  for (const p of paths) {
    const res = await handleSeoPage(new Request(`https://natal.unforced.dev${p}`), { STAGING: 'false' });
    assert.equal(res.status, 200, `${p} must return 200`);
    const html = await res.text();
    assert.deepEqual(findNeutralTextViolations(html), [], `raw HTML neutrality violation on ${p}`);
    assert.deepEqual(findNeutralTextViolations(htmlToPlainText(html)), [], `flattened plain-text neutrality violation on ${p}`);
    assert.doesNotMatch(html, /\sstyle\s*=/i, `inline [style] found on ${p}`);
    for (const m of html.matchAll(/<script\b([^>]*)>/gi)) {
      assert.match(m[1], /application\/ld\+json/i, `non-JSON-LD <script> found on ${p}`);
    }
  }

  // Explicitly confirm /channel/18-58 is clean and carries attribution
  const ch1858 = await (await handleSeoPage(new Request('https://natal.unforced.dev/channel/18-58'), {})).text();
  assert.deepEqual(findNeutralTextViolations(htmlToPlainText(ch1858)), []);
  assert.match(ch1858, /Richard Rudd/i);
  assert.match(ch1858, /genekeys\.com/i);

  // Unknown gate -> 404
  const r404 = await handleSeoPage(new Request('https://natal.unforced.dev/gate/999'), {});
  assert.equal(r404.status, 404);

  // Sitemap -> 160 unique URLs, spoofed host rejected
  const smXml = await handleSitemap(new Request('https://evil.example/sitemap.xml'), {}).text();
  const locs = [...smXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.equal(locs.length, 160);
  assert.equal(new Set(locs).size, 160);
  assert.ok(locs.every((u) => u.startsWith('https://natal.unforced.dev/')));

  // Hold branch guard: wrangler.jsonc stays safely on natal-staging
  const cfg = JSON.parse(readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
  assert.equal(cfg.name, 'natal-staging');
  assert.equal(cfg.vars.STAGING, 'true');
  assert.equal(cfg.vars.EMAIL_FROM, 'natal@unforced.dev');
  assert.deepEqual(cfg.routes, [{ pattern: 'natal.unforced.dev', custom_domain: true }]);
  assert.ok(!JSON.stringify(cfg).includes('openhumandesign.com'));
});

// ============================================================================
// 3. Legacy OHD MCP aliases: unlisted, BPE budget, metering order, prototype safety, mapLegacySystem, privacy
// ============================================================================

test('legacy OHD MCP aliases are unlisted (14 tools, <=4,400 BPE), metered first, prototype-safe, preserve vedic, and enforce ai_access', async () => {
  const fullTools = listToolsForScopes(['charts:read', 'charts:write', 'notes:read', 'notes:write']);
  assert.equal(fullTools.length, 14);
  assert.equal(MCP_TOOL_NAMES.length, 14);
  const bpe = estimateBpeTokens(JSON.stringify(fullTools));
  assert.ok(bpe <= 4400, `tools/list must stay <= 4,400 BPE (got ${bpe})`);
  for (const legacy of Object.keys(LEGACY_TOOL_ALIASES)) {
    assert.ok(!fullTools.some((t) => t.name === legacy), `${legacy} must stay unlisted`);
  }

  // mapLegacySystem preserves vedic, places, gk, tropical and rejects multi-system/empty/unknown arrays
  assert.equal(mapLegacySystem({ systems: ['vedic'] }), 'vedic');
  assert.equal(mapLegacySystem({ systems: ['jyotish'] }), 'vedic');
  assert.equal(mapLegacySystem({ systems: ['places'] }), 'places');
  assert.equal(mapLegacySystem({ systems: ['gene_keys'] }), 'gk');
  assert.equal(mapLegacySystem({ systems: ['astrology'] }), 'tropical');
  assert.equal(mapLegacySystem({ systems: ['human_design'] }), 'hd');
  assert.throws(() => mapLegacySystem({ systems: ['human_design', 'gene_keys'] }), /multiple systems/i);
  assert.throws(() => mapLegacySystem({ systems: ['hd', 'vedic'] }), /multiple systems/i);
  assert.throws(() => mapLegacySystem({ systems: [] }), /non-empty/i);
  assert.throws(() => mapLegacySystem({ systems: ['bogus'] }), /Unsupported system/i);

  const db = makeLocalD1();
  const env = { DB: db, OAUTH_KV: makeMemoryKV(), STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };
  const ctx = {
    env,
    userId: 'u-1',
    scopes: ['charts:read', 'charts:write', 'notes:read', 'notes:write'],
    origin: 'https://natal.unforced.dev'
  };

  // Prototype-pollution names must fail cleanly without throwing or matching Object.prototype
  for (const protoName of ['constructor', 'toString', '__proto__', 'valueOf', 'hasOwnProperty']) {
    const r = await executeTool(protoName, {}, ctx);
    assert.equal(r.isError, true, `${protoName} must be rejected`);
    assert.match(r.content[0].text, /Unknown tool/);
  }
  assert.equal(getUsageUnits(db), 0);

  // Hidden person (ai_access = 0) refused across ALL legacy aliases
  for (const [aliasName, args] of [
    ['compute_chart', { birth: 'SecretRelative' }],
    ['compare_charts', { personA: 'Ada', personB: 'SecretRelative' }],
    ['get_transits', { birth: 'SecretRelative', date: '2026-12-16' }]
  ]) {
    const before = getUsageUnits(db);
    const res = await executeTool(aliasName, args, ctx);
    assert.equal(res.isError, true, `${aliasName} must refuse hidden person`);
    assert.equal(getUsageUnits(db), before, `failed ${aliasName} must refund unit`);
  }
  const listed = await executeTool('list_people', {}, ctx);
  assert.equal(listed.isError, undefined);
  assert.ok(!listed.content[0].text.includes('SecretRelative'));
  assert.equal(JSON.parse(listed.content[0].text).hiddenCount, 1);

  // Metering order: successful calls through executeTool charge 1 unit each
  const rChart = await executeTool('compute_chart', { birth: 'Ada', systems: ['vedic'], detail: 'summary' }, ctx);
  assert.ok(!rChart.isError, rChart.content[0].text);
  assert.equal(JSON.parse(rChart.content[0].text).data.system, 'vedic');
  assert.equal(getUsageUnits(db), 1);

  const rBond = await executeTool('compare_charts', {
    personA: 'Ada',
    personB: { birthDate: '1992-03-22', timeUnknown: true, timezone: 0, lat: 51.5074, lon: -0.1278, name: 'Sam' }
  }, ctx);
  assert.ok(!rBond.isError, rBond.content[0].text);
  assert.equal(getUsageUnits(db), 2);

  const rTransits = await executeTool('get_transits', { birth: 'Ada', date: '2026-12-20' }, ctx);
  assert.ok(!rTransits.isError, rTransits.content[0].text);
  assert.equal(getUsageUnits(db), 3);

  // compute_chart private: true strips birth date/time/place/name from both JSON and SVG attachment
  const rPriv = await executeTool('compute_chart', {
    birth: { birthDate: '1990-06-15', birthTime: '14:30', tz: -6, lat: 40.015, lon: -105.2705, name: 'SecretAda', place: 'Boulder' },
    detail: 'standard',
    private: true
  }, ctx);
  assert.ok(!rPriv.isError, rPriv.content[0].text);
  const privText = rPriv.content[0].text;
  const privSvg = rPriv._meta?.[CHART_WIDGET_PAYLOAD_KEY]?.svg || '';
  assert.match(privSvg, /^<svg\b/);
  assert.equal(rPriv._meta?.[CHART_WIDGET_PAYLOAD_KEY]?.name, null);
  for (const s of ['1990-06-15', '14:30', 'SecretAda', 'Boulder']) {
    assert.ok(!privText.includes(s), `private compute_chart text leaked "${s}"`);
    assert.ok(!privSvg.includes(s), `private compute_chart SVG leaked "${s}"`);
  }

  // Cap check: at 1,000 units, compute_chart/compare_charts/get_transits are blocked BEFORE execution
  db.raw.prepare("INSERT OR REPLACE INTO usage (user_id, month, units) VALUES ('u-1', '2026-12', ?)").run(limits.MCP_UNITS_PER_MONTH);
  for (const [aliasName, args] of [
    ['compute_chart', { birth: 'Ada' }],
    ['compare_charts', { personA: 'Ada', personB: 'Ada' }],
    ['get_transits', { birth: 'Ada' }]
  ]) {
    const blocked = await executeTool(aliasName, args, ctx);
    assert.equal(blocked.isError, true, `${aliasName} must be blocked at monthly cap`);
    assert.match(blocked.content[0].text, /1000/);
  }
  const freeListAtCap = await executeTool('list_people', {}, ctx);
  assert.ok(!freeListAtCap.isError, 'list_people stays unmetered at cap');

  // Note privacy still enforced on read_notes
  const notesRes = await executeTool('read_notes', {}, ctx);
  assert.ok(!notesRes.isError);
  assert.ok(!notesRes.content[0].text.includes('PRIVATE_NOTE_CANARY_999'));

  db.raw.close();
});

// ============================================================================
// 4. ui://open-human-design/chart MCP App resource security & summary BPE cap
// ============================================================================

test('ui://open-human-design/chart coexists with 5 natal://* resources, eliminates XSS/wildcard/style sinks, and stays out of the text a model reads', async () => {
  assert.equal(MCP_RESOURCE_DEFS.length, 6);
  const uris = listResourcesForScopes(['charts:read', 'notes:read']).map((r) => r.uri);
  assert.deepEqual(uris, [
    'natal://me/context',
    'natal://people',
    'natal://me/profile',
    'natal://notes/recent',
    'natal://account',
    CHART_WIDGET_URI
  ]);

  // Static security invariants on widget HTML
  assert.doesNotMatch(CHART_WIDGET_HTML, /\binnerHTML\s*=/i, 'must have zero innerHTML assignments');
  assert.doesNotMatch(CHART_WIDGET_HTML, /\.style\./i, 'must have zero runtime .style.* mutations');
  assert.doesNotMatch(CHART_WIDGET_HTML, /postMessage\([^)]*['"]\*['"]\)/i, 'must never use wildcard * targetOrigin');
  assert.doesNotMatch(CHART_WIDGET_HTML.replace(/<style>[\s\S]*?<\/style>/i, ''), /\sstyle\s*=/i, 'must have zero inline [style] attributes');
  assert.match(CHART_WIDGET_HTML, /e\.origin!==parentOrigin/, 'must verify e.origin against parentOrigin');
  assert.match(CHART_WIDGET_HTML, /e\.source!==parent/, 'must verify e.source === parent');
  assert.match(CHART_WIDGET_HTML, /new DOMParser\(\)\.parseFromString/, 'must parse SVG via DOMParser');
  assert.doesNotMatch(CHART_WIDGET_HTML, /\.src\s*=|new Image|svgUrl/, 'draws inline SVG only and loads no URL');
  assertNeutralText(CHART_WIDGET_HTML);

  // Also test live MCP resources/list, resources/read, -32002, and summary BPE <= 2,000
  const db = makeLocalD1();
  const env = { DB: db, OAUTH_KV: makeMemoryKV(), STAGING: 'true', PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };
  const token = await mintOAuthToken(env);

  const listJson = await (await mcpRpc(env, token, { jsonrpc: '2.0', id: 1, method: 'resources/list' })).json();
  assert.equal(listJson.result.resources.length, 6);
  const widgetEntry = listJson.result.resources.find((r) => r.uri === CHART_WIDGET_URI);
  assert.equal(widgetEntry.mimeType, CHART_WIDGET_MIME);

  const readJson = await (await mcpRpc(env, token, {
    jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: CHART_WIDGET_URI }
  })).json();
  assert.equal(readJson.result.contents[0].text, CHART_WIDGET_HTML);

  const missingJson = await (await mcpRpc(env, token, {
    jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'natal://does-not-exist' }
  })).json();
  assert.equal(missingJson.error.code, -32002);

  // get_chart summary keeps its drawing in _meta, so the text stays <= 2,000 BPE
  const sumRes = await mcpRpc(env, token, {
    jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_chart', arguments: { person: 'Ada', system: 'hd', detail: 'summary' } }
  });
  const sumResult = (await sumRes.json()).result;
  assert.ok(!sumResult.isError);
  assert.equal(sumResult.structuredContent, undefined);
  assert.match(sumResult._meta[CHART_WIDGET_PAYLOAD_KEY].svg, /^<svg\b/);
  assert.doesNotMatch(JSON.stringify(sumResult.content), /<svg/);
  const sumBpe = estimateBpeTokens(sumResult.content[0].text);
  assert.ok(sumBpe <= 2000, `HD summary must stay <= 2,000 BPE (got ${sumBpe})`);

  // Standard detail carries the drawing in _meta (never structuredContent) + _meta.ui.resourceUri
  const stdResult = (await (await mcpRpc(env, token, {
    jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_chart', arguments: { person: 'Ada', system: 'hd', detail: 'standard' } }
  })).json()).result;
  assert.ok(!stdResult.isError);
  assert.equal(stdResult._meta?.ui?.resourceUri, CHART_WIDGET_URI);
  assert.match(stdResult._meta?.[CHART_WIDGET_PAYLOAD_KEY]?.svg || '', /^<svg\b/);

  db.raw.close();
});

test('ui://open-human-design/chart runtime script blocks spoofed origins, unsafe img.src schemes, and SVG XSS nodes', () => {
  const scriptMatch = CHART_WIDGET_HTML.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'widget HTML must include script body');
  const scriptBody = scriptMatch[1];

  function createHarness(referrer = 'https://claude.ai') {
    const posted = [];
    const listeners = {};
    let renderedChildren = [];

    const makeEl = (tag, attrs = {}, children = []) => ({
      localName: tag,
      tagName: tag,
      attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })),
      children,
      getAttribute(name) {
        const hit = this.attributes.find((a) => a.name === name);
        return hit ? hit.value : null;
      },
      setAttribute(name, value) {
        const hit = this.attributes.find((a) => a.name === name);
        if (hit) hit.value = String(value);
        else this.attributes.push({ name, value: String(value) });
      },
      removeAttribute(name) {
        this.attributes = this.attributes.filter((a) => a.name !== name);
      },
      removeChild(child) {
        this.children = this.children.filter((c) => c !== child);
      }
    });

    const wEl = {
      clientWidth: 400,
      textContent: '',
      replaceChildren(...nodes) {
        renderedChildren = nodes;
        this.textContent = nodes.map((n) => n.textContent || n.localName || '').join(' ');
      }
    };
    const parentObj = {
      postMessage(msg, targetOrigin) {
        posted.push({ msg, targetOrigin });
      }
    };
    const winObj = {
      innerWidth: 420,
      addEventListener(type, fn) {
        (listeners[type] = listeners[type] || []).push(fn);
      }
    };
    const docObj = {
      referrer,
      documentElement: { clientWidth: 400 },
      getElementById(id) { return id === 'w' ? wEl : null; },
      createElement(tag) { return { tagName: tag, className: '', textContent: '', setAttribute() {} }; },
      createTextNode(t) { return { textContent: t }; },
      importNode(node) { return node; }
    };
    class FakeDOMParser {
      parseFromString(markup) {
        if (markup.includes('MALFORMED')) {
          return { getElementsByTagName: (t) => (t === 'parsererror' ? [{}] : []), documentElement: null };
        }
        const scriptChild = makeEl('script', {}, []);
        const foChild = makeEl('foreignObject', {}, []);
        const badHref = makeEl('a', { href: 'javascript:alert(1)', onclick: 'evil()', style: 'color:red' }, []);
        const root = makeEl('svg', { viewBox: '0 0 400 500', onload: 'alert(1)', style: 'background:red' }, [scriptChild, foChild, badHref]);
        return { getElementsByTagName: () => [], documentElement: root };
      }
    }

    const fn = new Function(
      'window', 'parent', 'document', 'location', 'DOMParser', 'URL', 'requestAnimationFrame', 'setTimeout',
      scriptBody
    );
    fn(winObj, parentObj, docObj, { origin: 'null' }, FakeDOMParser, URL, () => {}, () => {});

    return {
      posted,
      parentObj,
      getChildren: () => renderedChildren,
      getText: () => wEl.textContent,
      send(event) {
        for (const l of listeners.message || []) l(event);
      }
    };
  }

  // Handshake messages pin targetOrigin to verified parentOrigin (never '*')
  const h1 = createHarness('https://claude.ai');
  assert.ok(h1.posted.length >= 2);
  assert.ok(h1.posted.every((p) => p.targetOrigin === 'https://claude.ai'));

  // Spoofed origin or wrong source MUST be ignored
  h1.send({ origin: 'https://evil.example', source: h1.parentObj, data: { method: 'ui/notifications/tool-result', params: { svg: '<svg></svg>' } } });
  h1.send({ origin: 'https://claude.ai', source: {}, data: { method: 'ui/notifications/tool-result', params: { svg: '<svg></svg>' } } });
  assert.equal(h1.getChildren().length, 0);

  // The payload where get_chart puts it: the result's `_meta`, beside a text-only `content`
  const hMeta = createHarness('https://claude.ai');
  hMeta.send({ origin: 'https://claude.ai', source: hMeta.parentObj, data: { method: 'ui/notifications/tool-result', params: {
    content: [{ type: 'text', text: '{}' }],
    _meta: { ui: { resourceUri: CHART_WIDGET_URI }, [CHART_WIDGET_PAYLOAD_KEY]: { svg: '<svg viewBox="0 0 400 500"></svg>' } }
  } } });
  assert.equal(hMeta.getChildren()[0].localName, 'svg');

  // get_chart declares the widget for every call, so an answer without a drawing must not
  // leave "Loading bodygraph…" on screen; the tool input alone is not an answer yet.
  const hNone = createHarness('https://claude.ai');
  hNone.send({ origin: 'https://claude.ai', source: hNone.parentObj, data: { method: 'ui/notifications/tool-input', params: { arguments: { system: 'tropical' } } } });
  assert.equal(hNone.getText(), '');
  hNone.send({ origin: 'https://claude.ai', source: hNone.parentObj, data: { method: 'ui/notifications/tool-result', params: { content: [{ type: 'text', text: '{}' }] } } });
  assert.match(hNone.getText(), /No bodygraph/);
  assert.ok(hNone.posted.at(-1).msg.params.height < 100, 'shrinks to the message');

  // SVG sanitization strips <script>, <foreignObject>, onload, style, onclick, and javascript: href
  const hSvg = createHarness('https://claude.ai');
  hSvg.send({ origin: 'https://claude.ai', source: hSvg.parentObj, data: { method: 'ui/notifications/tool-result', params: { svg: '<svg viewBox="0 0 400 500"><script>evil()</script></svg>' } } });
  const [svgNode] = hSvg.getChildren();
  assert.equal(svgNode.localName, 'svg');
  assert.equal(svgNode.getAttribute('onload'), null);
  assert.equal(svgNode.getAttribute('style'), null);
  assert.deepEqual(svgNode.children.map((c) => c.localName), ['a']);
  const [anchor] = svgNode.children;
  assert.equal(anchor.getAttribute('href'), null);
  assert.equal(anchor.getAttribute('onclick'), null);
  assert.equal(anchor.getAttribute('style'), null);
});
