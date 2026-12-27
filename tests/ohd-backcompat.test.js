/**
 * Open Human Design (OHD) backward compatibility: old links, settings and tool names keep working.
 *
 * Verifies:
 *   - Legacy OHD root share links (`/?d=...`, 1-digit hour padding, `city=`,
 *             `view=` routing, `connect=1` with/without partner params, bare `/` unchanged)
 *   - One-time idempotent localStorage importer (`natalengine_profiles`,
 *             `ohd-last-person-id`, `ohd-ai-access` -> `obc_people_v1` + sentinel,
 *             deduplication, legacy keys untouched)
 *   - Dynamic `X-Robots-Tag: noindex, nofollow` vs static HTML `noindex` removal
 *             under BOTH `STAGING="true"` and `STAGING="false"`, plus `robots.txt`
 *   - OAuth KV `ohd:pending-authorize:` fallback + env-driven `EXTRA_HOSTS`
 *             multi-host readiness with staging defaults 100% intact
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  padLegacyTime,
  normalizeShareParams,
  resolveLegacyOhdRootShare,
  tryDecodeShareUrl
} from '../app/src/lib/router.js';
import {
  migrateOhdLocalStorage,
  KEY_OHD_MIGRATED
} from '../app/src/lib/store.js';
import {
  THEME_STORAGE_KEY,
  LEGACY_OHD_THEME_KEY,
  initTheme,
  getThemePref,
  getResolvedTheme,
  setThemePref
} from '../app/src/lib/theme.js';
import {
  siteOrigin,
  siteDomain,
  mcpResource,
  parseExtraHosts,
  getProdHosts,
  getTrustedOrigins,
  httpsRedirect,
  shouldNoindex,
  withSecurityHeaders,
  isValidMcpAudience
} from '../worker/security.js';
import { defaultHandler, apiCors } from '../worker/handler.js';
import { handleAuthorize } from '../worker/oauth-ui.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function makeMockStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    clear() { map.clear(); },
    key(i) { return [...map.keys()][i] ?? null; },
    get length() { return map.size; },
    snapshot() { return Object.fromEntries(map.entries()); }
  };
}

function makeMemoryKV(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    async get(k) { return map.has(k) ? map.get(k) : null; },
    async put(k, v) { map.set(k, String(v)); },
    async delete(k) { map.delete(k); }
  };
}

// ============================================================================
// Legacy OHD Root Share-Link Back-Compat
// ============================================================================

test('bare / and non-birth root queries return null (current behavior unchanged)', () => {
  assert.equal(resolveLegacyOhdRootShare('/', ''), null);
  assert.equal(resolveLegacyOhdRootShare('/', '?new=1'), null);
  assert.equal(resolveLegacyOhdRootShare('/', '?utm_source=newsletter'), null);
  assert.equal(resolveLegacyOhdRootShare('/human-design', '?d=1990-06-15'), null);
  assert.equal(resolveLegacyOhdRootShare('/', '?d=not-a-date'), null);
});

test('pads 1-digit hours cleanly and maps legacy city= to place=', () => {
  assert.equal(padLegacyTime('9:30'), '09:30');
  assert.equal(padLegacyTime('0:05'), '00:05');
  assert.equal(padLegacyTime('14:30'), '14:30');
  assert.equal(padLegacyTime('25:00'), '25:00');

  const p = normalizeShareParams('?d=1990-06-15&t=9:30&tz=-6&city=Denver,+CO');
  assert.equal(p.get('t'), '09:30');
  assert.equal(p.get('place'), 'Denver, CO');
  assert.equal(p.has('city'), false);

  // Explicit place wins over city
  const p2 = normalizeShareParams('?d=1990-06-15&place=Boulder&city=Denver');
  assert.equal(p2.get('place'), 'Boulder');
});

test('legacy root /?d=... defaults to /human-design with 1-digit time padded and params preserved', () => {
  const res = resolveLegacyOhdRootShare(
    '/',
    '?d=1990-06-15&t=9:30&tz=-6&lat=39.7392&lon=-104.9847&city=Denver&n=Alex'
  );
  assert.ok(res);
  assert.equal(res.targetPath, '/human-design');
  assert.equal(res.route, 'chart');
  assert.equal(res.isConnectInvite, false);
  assert.match(res.targetUrl, /^\/human-design\?/);
  assert.match(res.targetUrl, /d=1990-06-15/);
  assert.match(res.targetUrl, /t=09%3A30/);
  assert.equal(res.decoded.person.date, '1990-06-15');
  assert.deepEqual(res.decoded.person.time, { certainty: 'exact', time: '09:30' });
  assert.equal(res.decoded.person.utcOffset, -6);
  assert.equal(res.decoded.person.lat, 39.7392);
  assert.equal(res.decoded.person.lon, -104.9847);
  assert.equal(res.decoded.person.place, 'Denver');
  assert.equal(res.decoded.person.name, 'Alex');

  // Re-decoding the resulting targetUrl works identically on reload
  const reloaded = tryDecodeShareUrl('/human-design', res.targetUrl.slice('/human-design'.length));
  assert.equal(reloaded.person.date, '1990-06-15');
  assert.equal(reloaded.person.time.time, '09:30');
});

test('maps OHD view= params cleanly to matching routes', () => {
  const cases = [
    ['chart', '/human-design', 'chart'],
    ['transits', '/timing', 'timing'],
    ['timeline', '/timing', 'timing'],
    ['connection', '/bond', 'bond'],
    ['team', '/team', 'chart'],
    ['astrology', '/astrology', 'chart'],
    ['vedic', '/vedic', 'chart'],
    ['astrocartography', '/astrocartography', 'chart'],
    ['gene-keys', '/gene-keys', 'chart'],
    ['hexagrams', '/gene-keys', 'chart'],
    ['compare', '/compare', 'chart']
  ];
  for (const [view, expectedPath, expectedRoute] of cases) {
    const res = resolveLegacyOhdRootShare('/', `?d=1990-06-15&t=9:05&tz=-6&view=${view}`);
    assert.ok(res, `view=${view} should decode`);
    assert.equal(res.targetPath, expectedPath, `view=${view}`);
    assert.equal(res.route, expectedRoute, `view=${view}`);
    assert.doesNotMatch(res.targetUrl, /[?&]view=/, `view=${view} stripped from targetUrl`);
  }
});

test('routes /?d=...&connect=1 to /bond (single-birth invite and partner-pair forms)', () => {
  // Single-birth invite: sender becomes Person B
  const single = resolveLegacyOhdRootShare('/', '?d=1990-06-15&t=9:30&tz=-6&n=Alex&connect=1');
  assert.ok(single);
  assert.equal(single.targetPath, '/bond');
  assert.equal(single.route, 'bond');
  assert.equal(single.isConnectInvite, true);
  assert.equal(single.decoded.a, null);
  assert.equal(single.decoded.b.name, 'Alex');
  assert.equal(single.decoded.b.time.time, '09:30');

  // Partner params with bare d + b.d
  const pairMixed = resolveLegacyOhdRootShare(
    '/',
    '?d=1990-06-15&t=9:30&tz=-6&n=Alex&b.d=1985-12-21&b.t=8:15&b.tz=1&b.n=Ingrid&connect=1'
  );
  assert.ok(pairMixed);
  assert.equal(pairMixed.targetPath, '/bond');
  assert.equal(pairMixed.decoded.a.name, 'Alex');
  assert.equal(pairMixed.decoded.a.time.time, '09:30');
  assert.equal(pairMixed.decoded.b.name, 'Ingrid');
  assert.equal(pairMixed.decoded.b.time.time, '08:15');
  assert.match(pairMixed.targetUrl, /^\/bond\?/);
  assert.doesNotMatch(pairMixed.targetUrl, /connect=1/);

  // Explicit a.d + b.d pair
  const pairAb = resolveLegacyOhdRootShare(
    '/',
    '?a.d=1990-06-15&a.t=9:30&b.d=1985-12-21&b.t=10:15&ctx=romantic&connect=1'
  );
  assert.ok(pairAb);
  assert.equal(pairAb.targetPath, '/bond');
  assert.equal(pairAb.decoded.context, 'romantic');
  assert.equal(pairAb.decoded.a.time.time, '09:30');
  assert.equal(pairAb.decoded.b.time.time, '10:15');
});

test('non-root chart routes also pad legacy 1-digit hour', () => {
  const decoded = tryDecodeShareUrl('/human-design', '?d=1990-06-15&t=7:05&tz=-5&city=Boston');
  assert.ok(decoded);
  assert.equal(decoded.person.time.time, '07:05');
  assert.equal(decoded.person.place, 'Boston');
});

// ============================================================================
// One-Time Idempotent localStorage OHD Importer
// ============================================================================

test('skips cleanly when no legacy natalengine_profiles key exists', () => {
  const storage = makeMockStorage();
  const res = migrateOhdLocalStorage(storage);
  assert.equal(res.skipped, true);
  assert.equal(res.reason, 'no-legacy-profiles');
  assert.equal(res.imported, 0);
  assert.equal(storage.getItem('obc_people_v1'), null);
  assert.equal(storage.getItem(KEY_OHD_MIGRATED), null);
});

test('imports legacy OHD profiles, preserves all fields + active ID + aiAccess, never mutates legacy keys, and is idempotent', () => {
  const legacyProfiles = [
    {
      id: 'ohd-u-1',
      name: 'Alex',
      birthDate: '1990-06-15',
      birthTime: '9:30',
      timeUnknown: false,
      location: {
        lat: 39.7392,
        lon: -104.9847,
        timezone: -6,
        iana: 'America/Denver',
        name: 'Denver, Colorado, United States'
      },
      createdAt: '2025-11-01T10:00:00.000Z',
      updatedAt: '2025-11-02T10:00:00.000Z'
    },
    {
      id: 'ohd-u-2',
      name: 'Sam',
      birthDate: '1975-11-05',
      birthTime: '12:00',
      timeUnknown: true,
      location: {
        lat: 19.076,
        lon: 72.8777,
        timezone: 5.5,
        iana: 'Asia/Kolkata',
        city: 'Mumbai, India'
      },
      createdAt: '2025-11-03T10:00:00.000Z',
      updatedAt: '2025-11-03T10:00:00.000Z'
    },
    {
      id: 'ohd-bad-entry',
      name: 'Corrupt',
      birthDate: 'invalid-date',
      birthTime: '12:00'
    }
  ];
  const rawProfiles = JSON.stringify(legacyProfiles);
  const rawAiAccess = JSON.stringify({ 'ohd-u-1': true });

  const storage = makeMockStorage({
    natalengine_profiles: rawProfiles,
    'ohd-last-person-id': 'ohd-u-2',
    'ohd-ai-access': rawAiAccess
  });

  const first = migrateOhdLocalStorage(storage);
  assert.equal(first.skipped, false);
  assert.equal(first.imported, 2);
  assert.equal(first.activePersonId, 'ohd-u-2');
  assert.equal(storage.getItem(KEY_OHD_MIGRATED), '1');
  assert.equal(storage.getItem('obc_active_person_id_v1'), 'ohd-u-2');

  const people = JSON.parse(storage.getItem('obc_people_v1'));
  assert.equal(people.length, 2);

  const alex = people.find((p) => p.id === 'ohd-u-1');
  assert.equal(alex.name, 'Alex');
  assert.equal(alex.date, '1990-06-15');
  assert.deepEqual(alex.time, { certainty: 'exact', time: '09:30' });
  assert.equal(alex.utcOffset, -6);
  assert.equal(alex.lat, 39.7392);
  assert.equal(alex.lon, -104.9847);
  assert.equal(alex.iana, 'America/Denver');
  assert.equal(alex.place, 'Denver, Colorado, United States');
  assert.equal(alex.aiAccess, true);
  assert.equal(alex.isSelf, false);

  const sam = people.find((p) => p.id === 'ohd-u-2');
  assert.equal(sam.name, 'Sam');
  assert.deepEqual(sam.time, { certainty: 'unknown' });
  assert.equal(sam.place, 'Mumbai, India');
  assert.equal(sam.aiAccess, false);
  assert.equal(sam.isSelf, true);

  // Legacy keys are NEVER deleted or mutated (rollback safety)
  assert.equal(storage.getItem('natalengine_profiles'), rawProfiles);
  assert.equal(storage.getItem('ohd-last-person-id'), 'ohd-u-2');
  assert.equal(storage.getItem('ohd-ai-access'), rawAiAccess);

  // Second run is a strict no-op (idempotent)
  const second = migrateOhdLocalStorage(storage);
  assert.equal(second.skipped, true);
  assert.equal(second.reason, 'already-migrated');
  assert.equal(second.imported, 0);
  assert.equal(JSON.parse(storage.getItem('obc_people_v1')).length, 2);
});

test('deduplicates cleanly against existing obc_people_v1 and preserves existing activePersonId', () => {
  const existing = [
    {
      id: 'existing-1',
      name: 'Ingrid Solheim',
      date: '1985-12-21',
      time: { certainty: 'exact', time: '10:15' },
      place: 'Tromsø, Norway',
      iana: 'Europe/Oslo',
      utcOffset: 1,
      lat: 69.6492,
      lon: 18.9553,
      relationship: 'self',
      isSelf: true,
      aiAccess: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null
    }
  ];
  const legacyProfiles = [
    // Same ID duplicate
    {
      id: 'existing-1',
      name: 'Ingrid Duplicate By Id',
      birthDate: '1985-12-21',
      birthTime: '10:15',
      location: { lat: 69.6492, lon: 18.9553, timezone: 1, iana: 'Europe/Oslo', name: 'Tromsø, Norway' }
    },
    // Different ID but same person fingerprint (date+time+location+name)
    {
      id: 'ohd-dup-fp',
      name: 'ingrid solheim',
      birthDate: '1985-12-21',
      birthTime: '10:15',
      location: { lat: 69.6492, lon: 18.9553, timezone: 1, iana: 'Europe/Oslo', name: 'Tromsø, Norway' }
    },
    // Distinct new person -> should be imported
    {
      id: 'ohd-new-1',
      name: 'Ada Lindqvist',
      birthDate: '1990-06-15',
      birthTime: '14:30',
      location: { lat: 40.7128, lon: -74.006, timezone: -4, iana: 'America/New_York', name: 'New York' }
    }
  ];

  const storage = makeMockStorage({
    obc_people_v1: JSON.stringify(existing),
    obc_active_person_id_v1: 'existing-1',
    natalengine_profiles: JSON.stringify(legacyProfiles),
    'ohd-last-person-id': 'ohd-new-1'
  });

  const res = migrateOhdLocalStorage(storage);
  assert.equal(res.skipped, false);
  assert.equal(res.imported, 1);
  // Existing active person is NOT overwritten
  assert.equal(storage.getItem('obc_active_person_id_v1'), 'existing-1');

  const merged = JSON.parse(storage.getItem('obc_people_v1'));
  assert.equal(merged.length, 2);
  assert.equal(merged[0].name, 'Ingrid Solheim');
  assert.equal(merged[0].isSelf, true);
  assert.equal(merged[1].id, 'ohd-new-1');
  assert.equal(merged[1].isSelf, false);
});

test('handles corrupt JSON in natalengine_profiles gracefully without throwing or mutating legacy key', () => {
  const storage = makeMockStorage({ natalengine_profiles: '{not valid json' });
  const res = migrateOhdLocalStorage(storage);
  assert.equal(res.skipped, false);
  assert.equal(res.imported, 0);
  assert.equal(storage.getItem(KEY_OHD_MIGRATED), '1');
  assert.equal(storage.getItem('natalengine_profiles'), '{not valid json');
});

// ============================================================================
// Dynamic X-Robots-Tag & Static HTML noindex Removal
// ============================================================================

test('app/index.html has NO hardcoded <meta name="robots" content="noindex">', () => {
  const html = readFileSync(join(ROOT, 'app/index.html'), 'utf8');
  assert.doesNotMatch(html, /<meta[^>]+name=["']robots["'][^>]*noindex/i);
});

test('shouldNoindex & withSecurityHeaders enforce dynamic X-Robots-Tag for STAGING=true and STAGING=false', () => {
  const stagingEnv = { STAGING: 'true' };
  const prodEnv = { STAGING: 'false' };

  // STAGING="true": EVERY route gets noindex, nofollow
  for (const url of [
    'https://natal.unforced.dev/',
    'https://natal.unforced.dev/human-design',
    'https://natal.unforced.dev/astrology',
    'https://natal.unforced.dev/robots.txt',
    'https://natal.unforced.dev/api/health'
  ]) {
    assert.equal(shouldNoindex(url, stagingEnv), true, `staging ${url}`);
    const r = withSecurityHeaders(new Response('ok'), stagingEnv, new Request(url));
    assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow', `staging header ${url}`);
  }

  // STAGING="false": normal public routes do NOT get noindex
  for (const url of [
    'https://natal.unforced.dev/',
    'https://natal.unforced.dev/human-design',
    'https://natal.unforced.dev/astrology',
    'https://natal.unforced.dev/vedic',
    'https://natal.unforced.dev/astrocartography',
    'https://natal.unforced.dev/gene-keys',
    'https://natal.unforced.dev/compare',
    'https://natal.unforced.dev/timing',
    'https://natal.unforced.dev/bond',
    'https://natal.unforced.dev/method',
    'https://natal.unforced.dev/privacy',
    'https://natal.unforced.dev/robots.txt'
  ]) {
    assert.equal(shouldNoindex(url, prodEnv), false, `prod public ${url}`);
    const r = withSecurityHeaders(new Response('ok'), prodEnv, new Request(url));
    assert.equal(r.headers.get('x-robots-tag'), null, `prod public header ${url}`);
  }

  // STAGING="false": birth-data share links (?d=, ?a.d=) and private/auth routes ALWAYS get noindex, nofollow
  for (const url of [
    'https://natal.unforced.dev/?d=1990-06-15&t=09:30',
    'https://natal.unforced.dev/human-design?d=1990-06-15',
    'https://natal.unforced.dev/chart.json?d=1990-06-15',
    'https://natal.unforced.dev/bond?a.d=1990-06-15&b.d=1985-12-21',
    'https://natal.unforced.dev/api/health',
    'https://natal.unforced.dev/api/v1/chart',
    'https://natal.unforced.dev/oauth/token',
    'https://natal.unforced.dev/mcp',
    'https://natal.unforced.dev/mcp/tools',
    'https://natal.unforced.dev/folio',
    'https://natal.unforced.dev/folio/print',
    'https://natal.unforced.dev/settings',
    'https://natal.unforced.dev/settings/account',
    'https://natal.unforced.dev/authorize',
    'https://natal.unforced.dev/auth/verify'
  ]) {
    assert.equal(shouldNoindex(url, prodEnv), true, `prod private ${url}`);
    const r = withSecurityHeaders(new Response('ok'), prodEnv, new Request(url));
    assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow', `prod private header ${url}`);
  }
});

test('defaultHandler respects STAGING=true vs STAGING=false for X-Robots-Tag and robots.txt', async () => {
  const stagingEnv = { STAGING: 'true' };
  const prodEnv = { STAGING: 'false' };

  // Staging robots.txt -> Disallow: / + X-Robots-Tag
  const stagingRobots = await defaultHandler.fetch(new Request('https://natal.unforced.dev/robots.txt'), stagingEnv);
  assert.equal(await stagingRobots.text(), 'User-agent: *\nDisallow: /\n');
  assert.equal(stagingRobots.headers.get('x-robots-tag'), 'noindex, nofollow');

  // Prod robots.txt -> Allow: / + NO X-Robots-Tag
  const prodRobots = await defaultHandler.fetch(new Request('https://natal.unforced.dev/robots.txt'), prodEnv);
  assert.equal(await prodRobots.text(), 'User-agent: *\nAllow: /\nSitemap: https://natal.unforced.dev/sitemap.xml\n');
  assert.equal(prodRobots.headers.get('x-robots-tag'), null);

  // Prod public share page without ?d= -> NO X-Robots-Tag
  const prodPublic = await defaultHandler.fetch(new Request('https://natal.unforced.dev/human-design'), prodEnv);
  assert.equal(prodPublic.status, 200);
  assert.equal(prodPublic.headers.get('x-robots-tag'), null);

  // Prod root with ?d= -> X-Robots-Tag: noindex, nofollow
  const prodShare = await defaultHandler.fetch(
    new Request('https://natal.unforced.dev/?d=1990-06-15&t=09:30'),
    prodEnv
  );
  assert.equal(prodShare.status, 200);
  assert.equal(prodShare.headers.get('x-robots-tag'), 'noindex, nofollow');

  // Prod /api/health -> X-Robots-Tag: noindex, nofollow
  const prodApi = await defaultHandler.fetch(new Request('https://natal.unforced.dev/api/health'), prodEnv);
  assert.equal(prodApi.status, 200);
  assert.equal(prodApi.headers.get('x-robots-tag'), 'noindex, nofollow');

  // Prod /folio and /settings -> X-Robots-Tag: noindex, nofollow
  for (const path of ['/folio', '/settings']) {
    const res = await defaultHandler.fetch(new Request(`https://natal.unforced.dev${path}`), prodEnv);
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow', path);
  }
});

// ============================================================================
// OAuth KV Legacy Prefix Fallback & Env-Driven Multi-Host Readiness
// ============================================================================

test('handleAuthorize reads natal:pending-authorize first and falls back to ohd:pending-authorize', async () => {
  const pendingId = 'abcdef1234567890abcdef1234567890';
  const legacyId = '1234567890abcdef1234567890abcdef';
  const kv = makeMemoryKV({
    [`natal:pending-authorize:${pendingId}`]: '?client_id=c_natal&code_challenge=abc',
    [`ohd:pending-authorize:${legacyId}`]: '?client_id=c_ohd&code_challenge=xyz'
  });

  // Both are resumed: the request parked under either prefix is the one read.
  const read = [];
  const OAUTH_PROVIDER = {
    async parseAuthRequest(req) {
      read.push(new URL(req.url).search);
      return { clientId: 'c', codeChallenge: 'x', codeChallengeMethod: 'S256', redirectUri: 'https://claude.ai/cb', scope: ['charts:read'] };
    },
    async lookupClient() { return { clientName: 'Claude' }; }
  };
  for (const id of [pendingId, legacyId]) {
    const res = await handleAuthorize(new Request(`https://natal.unforced.dev/authorize?pending=${id}`), { OAUTH_KV: kv, OAUTH_PROVIDER });
    assert.equal(res.status, 200);
    assert.match(await res.text(), /Sign in to connect your AI/);
  }
  assert.deepEqual(read, ['?client_id=c_natal&code_challenge=abc', '?client_id=c_ohd&code_challenge=xyz']);

  // Missing in both -> expired page
  const resMissing = await handleAuthorize(
    new Request('https://natal.unforced.dev/authorize?pending=ffffffffffffffffffffffffffffffff'),
    { OAUTH_KV: kv }
  );
  assert.equal(resMissing.status, 200);
  assert.match(await resMissing.text(), /expired/i);
});

test('EXTRA_HOSTS adds to the hosts answered for, httpsRedirect, trustedOrigins, and apiCors while keeping staging defaults unchanged', () => {
  // Staging defaults remain 100% unchanged
  assert.equal(siteDomain(), 'natal.unforced.dev');
  assert.equal(siteOrigin(), 'https://natal.unforced.dev');
  assert.equal(mcpResource(), 'https://natal.unforced.dev/mcp');
  assert.deepEqual([...getProdHosts()], ['natal.unforced.dev']);
  assert.deepEqual(parseExtraHosts(null), []);
  assert.equal(httpsRedirect(new URL('http://openhumandesign.com/')), null);

  const env = { EXTRA_HOSTS: 'openhumandesign.com, www.openhumandesign.com, , bad host/path' };
  assert.deepEqual(parseExtraHosts(env), ['openhumandesign.com', 'www.openhumandesign.com']);

  const prodHosts = getProdHosts(env);
  assert.equal(prodHosts.has('natal.unforced.dev'), true);
  assert.equal(prodHosts.has('openhumandesign.com'), true);
  assert.equal(prodHosts.has('www.openhumandesign.com'), true);

  const origins = getTrustedOrigins(env);
  assert.equal(origins.includes('https://natal.unforced.dev'), true);
  assert.equal(origins.includes('https://openhumandesign.com'), true);
  assert.equal(origins.includes('https://www.openhumandesign.com'), true);

  // httpsRedirect honors EXTRA_HOSTS
  const redirApex = httpsRedirect(new URL('http://openhumandesign.com/chart?d=1990-06-15'), env);
  assert.equal(redirApex.status, 301);
  assert.equal(redirApex.headers.get('location'), 'https://openhumandesign.com/chart?d=1990-06-15');

  const redirWww = httpsRedirect(new URL('http://www.openhumandesign.com/'), env);
  assert.equal(redirWww.status, 301);
  assert.equal(redirWww.headers.get('location'), 'https://www.openhumandesign.com/');

  // apiCors honors EXTRA_HOSTS when configured, rejects without it
  const corsReq = new Request('https://openhumandesign.com/api/health', {
    headers: { Origin: 'https://openhumandesign.com' }
  });
  assert.equal(apiCors(corsReq)['Access-Control-Allow-Origin'], undefined);
  assert.equal(apiCors(corsReq, env)['Access-Control-Allow-Origin'], 'https://openhumandesign.com');

  // RFC 8707 MCP audience works cleanly on extra host origin
  assert.equal(
    isValidMcpAudience('https://openhumandesign.com/mcp', 'https://openhumandesign.com/mcp'),
    true
  );
});

// ============================================================================
// Legacy OHD `bodygraph-theme` Preference Migration Fallback
// ============================================================================

test('theme.js honors legacy bodygraph-theme when obc_theme_v1 is unset without deleting it', () => {
  const prevStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const prevDoc = globalThis.document;
  const prevMatchMedia = globalThis.matchMedia;

  const setStorage = (s) => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: s,
      configurable: true,
      writable: true
    });
  };

  const applied = [];
  globalThis.document = {
    documentElement: {
      setAttribute(name, value) { applied.push([name, value]); }
    }
  };
  const mql = { matches: false, addEventListener() {} };
  globalThis.matchMedia = () => mql;

  try {
    // 1. Legacy dark preference honored when obc_theme_v1 is absent; legacy key stays intact
    const storeDark = makeMockStorage({ [LEGACY_OHD_THEME_KEY]: 'dark' });
    setStorage(storeDark);
    const resolvedDark = initTheme();
    assert.equal(resolvedDark, 'dark');
    assert.equal(getThemePref(), 'dark');
    assert.equal(getResolvedTheme(), 'dark');
    assert.equal(storeDark.getItem(LEGACY_OHD_THEME_KEY), 'dark');
    assert.equal(storeDark.getItem(THEME_STORAGE_KEY), null);
    assert.deepEqual(applied.at(-1), ['data-theme', 'dark']);

    // 2. Legacy light preference honored even if system prefers dark
    mql.matches = true;
    const storeLight = makeMockStorage({ [LEGACY_OHD_THEME_KEY]: 'light' });
    setStorage(storeLight);
    const resolvedLight = initTheme();
    assert.equal(resolvedLight, 'light');
    assert.equal(getThemePref(), 'light');
    assert.equal(storeLight.getItem(LEGACY_OHD_THEME_KEY), 'light');

    // 3. Explicit obc_theme_v1 always wins over legacy bodygraph-theme
    const storeOverride = makeMockStorage({
      [THEME_STORAGE_KEY]: 'light',
      [LEGACY_OHD_THEME_KEY]: 'dark'
    });
    setStorage(storeOverride);
    assert.equal(initTheme(), 'light');
    assert.equal(getThemePref(), 'light');
    assert.equal(storeOverride.getItem(LEGACY_OHD_THEME_KEY), 'dark');

    // 4. Explicit obc_theme_v1 = 'system' overrides legacy bodygraph-theme
    const storeSystem = makeMockStorage({
      [THEME_STORAGE_KEY]: 'system',
      [LEGACY_OHD_THEME_KEY]: 'light'
    });
    setStorage(storeSystem);
    assert.equal(initTheme(), 'dark'); // matchMedia returns dark
    assert.equal(getThemePref(), 'system');

    // 5. Invalid legacy values fall back safely to system; setThemePref leaves legacy untouched
    const storeInvalid = makeMockStorage({ [LEGACY_OHD_THEME_KEY]: 'sepia' });
    setStorage(storeInvalid);
    assert.equal(initTheme(), 'dark');
    assert.equal(getThemePref(), 'system');

    const storeKeepLegacy = makeMockStorage({ [LEGACY_OHD_THEME_KEY]: 'dark' });
    setStorage(storeKeepLegacy);
    initTheme();
    setThemePref('light');
    assert.equal(storeKeepLegacy.getItem(THEME_STORAGE_KEY), 'light');
    assert.equal(storeKeepLegacy.getItem(LEGACY_OHD_THEME_KEY), 'dark');

    // 6. Blocking pre-paint script (app/public/theme-init.js) also honors bodygraph-theme fallback
    const bootScript = readFileSync(join(ROOT, 'app/public/theme-init.js'), 'utf8');
    assert.match(bootScript, /bodygraph-theme/);
    assert.doesNotMatch(bootScript, /removeItem/);
  } finally {
    if (prevStorageDesc) Object.defineProperty(globalThis, 'localStorage', prevStorageDesc);
    else delete globalThis.localStorage;
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevMatchMedia === undefined) delete globalThis.matchMedia;
    else globalThis.matchMedia = prevMatchMedia;
  }
});
