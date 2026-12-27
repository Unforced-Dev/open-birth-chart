/**
 * Exhaustive Unit & Mechanical IP-Scrub Test Suite for:
 *   - All 159 SSR Human Design SEO reference pages (`worker/seo.js`, `worker/celebrities.js`)
 *   - `/sitemap.xml` (all 160 canonical URLs, dynamic origin, zero duplicates/broken links)
 *   - `/chart.svg` back-compat Human Design bodygraph SVG (`@natal/plates`)
 *   - `X-Robots-Tag` staging/production compliance & `withSecurityHeaders`
 *   - `/human-design` SPA preservation + `/human-design/guide` cross-linking
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { findNeutralTextViolations, assertNeutralText } from '@natal/contract';
import {
  GK_SPECTRUM_TRIADS,
  GK_SPECTRUM_VARIANTS,
  GK_CODON_RING_NAMES,
  GK_EXTRA_RING_NAMES,
  GK_COINAGE_WORDS
} from '../packages/editorial/ip-wall-data.js';
import { defaultHandler } from '../worker/handler.js';
import { withSecurityHeaders } from '../worker/security.js';
import { listSeoPaths, listSitemapPaths } from '../worker/seo.js';
import { CELEBRITIES } from '../worker/celebrities.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

// Exact IP-wall scanner (192 triad words + 22 rings + 35 coinages + variants)
const ALL_RING_RES = [...Object.values(GK_CODON_RING_NAMES), ...GK_EXTRA_RING_NAMES].map((name) => ({
  name,
  re: new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
}));
const ALL_COINAGE_RES = GK_COINAGE_WORDS.map((word) => ({
  word,
  re: new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
}));
const ALL_TRIAD_ENTRIES = Object.entries(GK_SPECTRUM_TRIADS).map(([key, words]) => ({
  key: Number(key),
  words: [...new Set(words)]
}));
const ALL_VARIANT_RES = GK_SPECTRUM_VARIANTS.map((variant) => ({
  variant,
  re: new RegExp(`(?:Shadow|Gift|Siddhi)[:\\s]+${variant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i')
}));

function scanForGeneKeysIpLeaks(text) {
  const leaks = [];
  for (const v of findNeutralTextViolations(text)) {
    leaks.push(`assertNeutralText:${v.rule}@${v.path}:${v.detail}`);
  }
  for (const { key, words } of ALL_TRIAD_ENTRIES) {
    const hits = words.filter((w) => new RegExp(`(?<![A-Za-z])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z])`).test(text));
    if (hits.length >= 2) {
      leaks.push(`triad-${key}:${hits.join(',')}`);
    }
  }
  for (const { name, re } of ALL_RING_RES) {
    if (re.test(text)) leaks.push(`ring:${name}`);
  }
  for (const { word, re } of ALL_COINAGE_RES) {
    if (re.test(text)) leaks.push(`coinage:${word}`);
  }
  for (const { variant, re } of ALL_VARIANT_RES) {
    if (re.test(text)) leaks.push(`variant:${variant}`);
  }
  return leaks;
}

function makeMockAssets() {
  return {
    async fetch() {
      return new Response(
        '<!doctype html><html><head><meta charset="utf-8"><title>Natal SPA</title></head><body><div id="app">SPA</div></body></html>',
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }
      );
    }
  };
}

async function fetchWithSecurity(url, env = { STAGING: 'false' }, init = undefined) {
  const req = new Request(url, init);
  const res = await defaultHandler.fetch(req, env);
  return withSecurityHeaders(res, env, req);
}

// ============================================================================
// 1. Static source guarantees (zero GENE_KEY_DESCRIPTIONS, zero inline style)
// ============================================================================

test('worker/seo.js never imports or references GENE_KEY_DESCRIPTIONS', () => {
  const src = readFileSync(join(ROOT, 'worker/seo.js'), 'utf8');
  assert.doesNotMatch(src, /import[\s\S]*GENE_KEY_DESCRIPTIONS/);
  assert.doesNotMatch(src, /GENE_KEY_SPECTRUM|CODON_RING_LABELS/);
  assert.equal(CELEBRITIES.length, 26);
  assert.equal(listSeoPaths().length, 159);
  assert.equal(listSitemapPaths().length, 160);
});

// ============================================================================
// 2. Exhaustive verification of ALL 159 SSR SEO HTML pages
// ============================================================================

test('all 159 SSR SEO pages return 200 HTML, valid canonical, zero inline style, zero Hexagrams, and 0 IP leaks', async () => {
  const paths = listSeoPaths();
  assert.equal(paths.length, 159, 'expected exact 159 SEO HTML routes');
  assert.equal(new Set(paths).size, 159, 'all 159 SEO routes must be unique');

  const env = { STAGING: 'false', ASSETS: makeMockAssets() };

  for (const path of paths) {
    const url = `https://natal.unforced.dev${path}`;
    const res = await fetchWithSecurity(url, env);
    assert.equal(res.status, 200, `expected 200 for ${path}`);
    assert.match(res.headers.get('content-type') || '', /^text\/html;\s*charset=utf-8/i, `content-type for ${path}`);
    assert.ok(res.headers.get('content-security-policy'), `CSP header on ${path}`);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', `nosniff on ${path}`);
    assert.equal(res.headers.get('x-robots-tag'), null, `prod SEO page ${path} must be indexable`);

    const html = await res.text();
    assert.match(html, /^<!doctype html>/i, `valid doctype on ${path}`);
    assert.ok(
      html.includes(`<link rel="canonical" href="https://natal.unforced.dev${path}">`),
      `canonical link on ${path}`
    );
    assert.doesNotMatch(html, /\sstyle\s*=/i, `zero inline style="..." attributes on ${path}`);
    assert.doesNotMatch(html, /\bHexagrams\b/i, `zero "Hexagrams" tab/heading leak on ${path}`);

    const leaks = scanForGeneKeysIpLeaks(html);
    assert.deepEqual(leaks, [], `Gene Keys IP leak on ${path}: ${leaks.join('; ')}`);
  }
});

test('all 64 /gate/:n pages show neutral Gene Keys structural facts, /gene-keys link, and genekeys.com attribution', async () => {
  const env = { STAGING: 'false' };
  for (let n = 1; n <= 64; n++) {
    const res = await fetchWithSecurity(`https://natal.unforced.dev/gate/${n}`, env);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes(`<h2>Gene Keys — Key ${n}</h2>`), `Gene Keys section heading on /gate/${n}`);
    assert.ok(html.includes('href="/gene-keys"'), `/gene-keys link on /gate/${n}`);
    assert.ok(html.includes('https://genekeys.com/'), `genekeys.com attribution on /gate/${n}`);
    assert.ok(html.includes('Amino-acid codon group'), `codon group on /gate/${n}`);
    assert.ok(html.includes('Wheel opposite'), `wheel opposite on /gate/${n}`);
    assert.match(html, /Binary \(bottom to top\) <code class="mono">[01]{6}<\/code>/, `6-bit binary on /gate/${n}`);
  }
});

test('/compatibility links directly to /bond and all 26 /celebrity/:slug pages link to /human-design?d=... and /chart.svg', async () => {
  const env = { STAGING: 'false' };

  const compatRes = await fetchWithSecurity('https://natal.unforced.dev/compatibility', env);
  assert.equal(compatRes.status, 200);
  const compatHtml = await compatRes.text();
  assert.ok(compatHtml.includes('href="/bond"'), '/compatibility must link directly to /bond');

  for (const celeb of CELEBRITIES) {
    const res = await fetchWithSecurity(`https://natal.unforced.dev/celebrity/${celeb.slug}`, env);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /href="\/human-design\?d=\d{4}-\d{2}-\d{2}&amp;t=/, `interactive HD link on /celebrity/${celeb.slug}`);
    assert.match(html, /src="\/chart\.svg\?d=\d{4}-\d{2}-\d{2}&amp;t=/, `/chart.svg embed on /celebrity/${celeb.slug}`);
    assert.ok(html.includes('application/ld+json'), `Person JSON-LD on /celebrity/${celeb.slug}`);
  }
});

test('dynamic origin allowlists EXTRA_HOSTS and rejects spoofed request hosts in canonical links and sitemap', async () => {
  const allowlistedEnv = { STAGING: 'false', EXTRA_HOSTS: 'custom.example.com' };
  const pageRes = await fetchWithSecurity('https://custom.example.com/gate/1', allowlistedEnv);
  assert.equal(pageRes.status, 200);
  const pageHtml = await pageRes.text();
  assert.ok(pageHtml.includes('<link rel="canonical" href="https://custom.example.com/gate/1">'));
  assert.ok(pageHtml.includes('<meta property="og:url" content="https://custom.example.com/gate/1">'));

  const smRes = await fetchWithSecurity('https://custom.example.com/sitemap.xml', allowlistedEnv);
  assert.equal(smRes.status, 200);
  const smXml = await smRes.text();
  assert.ok(smXml.includes('<loc>https://custom.example.com/human-design/guide</loc>'));
  assert.ok(!smXml.includes('natal.unforced.dev'));

  // Spoofed/unconfigured host falls back to SITE.origin
  const spoofEnv = { STAGING: 'false' };
  const spoofPage = await (await fetchWithSecurity('https://evil.example/gate/1', spoofEnv)).text();
  assert.ok(spoofPage.includes('<link rel="canonical" href="https://natal.unforced.dev/gate/1">'));
  assert.ok(!spoofPage.includes('evil.example'));
});

test('reverse channel slug /channel/8-1 returns 200 and canonicalizes to /channel/1-8', async () => {
  const res = await fetchWithSecurity('https://natal.unforced.dev/channel/8-1', { STAGING: 'false' });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('<link rel="canonical" href="https://natal.unforced.dev/channel/1-8">'));
  assert.doesNotMatch(html, /\sstyle\s*=/i);
});

// ============================================================================
// 3. Unknown slugs return clean 404 (never 500 or SPA soft-404)
// ============================================================================

test('unknown SEO slugs return clean HTTP 404 even when ASSETS SPA fallback is bound', async () => {
  const env = { STAGING: 'false', ASSETS: makeMockAssets() };
  const unknownPaths = [
    '/gate/0',
    '/gate/65',
    '/gate/99',
    '/gate/abc',
    '/type/bogus',
    '/center/nonexistent',
    '/channel/1-99',
    '/channel/foo-bar',
    '/profile/9-9',
    '/circuit/unknown',
    '/celebrity/nobody',
    '/celebrity/constructor',
    '/center/constructor',
    '/circuit/constructor',
    '/type/constructor',
    '/center/toString',
    '/celebrity/toString',
    '/center/__proto__',
    '/circuit/__proto__',
    '/human-design/guide/nonexistent',
    '/compatibility/nonexistent'
  ];

  for (const path of unknownPaths) {
    const res = await fetchWithSecurity(`https://natal.unforced.dev${path}`, env);
    assert.equal(res.status, 404, `expected 404 (not soft-404/500) for ${path}`);
    assert.match(res.headers.get('content-type') || '', /^text\/html/i);
    const html = await res.text();
    assert.match(html, /^<!doctype html>/i);
    assert.doesNotMatch(html, /\sstyle\s*=/i, `zero inline style on 404 for ${path}`);
    assert.ok(!html.includes('Natal SPA'), `must not fall through to SPA shell for ${path}`);
  }
});

// ============================================================================
// 4. /sitemap.xml (160 canonical URLs, valid XML, zero duplicates/broken URLs)
// ============================================================================

test('/sitemap.xml returns valid XML with all 160 unique URLs and every URL returns 200', async () => {
  const env = { STAGING: 'false', ASSETS: makeMockAssets() };
  const res = await fetchWithSecurity('https://natal.unforced.dev/sitemap.xml', env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/xml; charset=utf-8');
  assert.equal(res.headers.get('x-robots-tag'), null);

  const xml = await res.text();
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.ok(xml.includes('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'));
  assert.ok(xml.includes('</urlset>'));

  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.equal(locs.length, 160, 'sitemap must contain exactly 160 <loc> entries');
  assert.equal(new Set(locs).size, 160, 'sitemap must contain zero duplicate <loc> entries');
  assert.ok(locs.includes('https://natal.unforced.dev/'), 'includes core / entry page');
  assert.ok(locs.includes('https://natal.unforced.dev/human-design/guide'), 'includes /human-design/guide');
  assert.ok(locs.includes('https://natal.unforced.dev/compatibility'), 'includes /compatibility');
  assert.ok(locs.includes('https://natal.unforced.dev/celebrity'), 'includes /celebrity');

  // Verify every single <loc> resolves with HTTP 200
  for (const loc of locs) {
    const check = await fetchWithSecurity(loc, env, { method: 'HEAD' });
    assert.equal(check.status, 200, `broken sitemap URL: ${loc}`);
  }
});

// ============================================================================
// 5. /chart.svg back-compat Human Design bodygraph SVG via @natal/plates
// ============================================================================

test('/chart.svg renders valid @natal/plates Bodygraph SVG with 1-digit hour padding, zero inline style, and zero IP leaks', async () => {
  const env = { STAGING: 'false' };

  const res = await fetchWithSecurity('https://natal.unforced.dev/chart.svg?d=1990-06-15&t=14:30&tz=-6&n=Alex', env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  assert.equal(res.headers.get('cache-control'), 'public, max-age=86400, stale-while-revalidate=604800');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');

  const svg = await res.text();
  assert.match(svg, /^<svg\b/);
  assert.ok(svg.includes('data-role="bodygraph"'), 'contains @natal/plates bodygraph markup');
  assert.ok(svg.includes('Human Design'), 'contains Human Design header');
  assert.ok(svg.includes('Alex'), 'includes subject name when supplied');
  assert.doesNotMatch(svg, /\sstyle\s*=/i, 'zero inline style attributes in /chart.svg');
  assertNeutralText(svg, { mask: ['Alex'] });
  assert.deepEqual(scanForGeneKeysIpLeaks(svg.replaceAll('Alex', ' ')), []);

  // 1-digit hour padding: t=9:30 must produce the exact same SVG as t=09:30
  const rSingle = await fetchWithSecurity('https://natal.unforced.dev/chart.svg?d=1990-06-15&t=9:30&tz=-6', env);
  const rPadded = await fetchWithSecurity('https://natal.unforced.dev/chart.svg?d=1990-06-15&t=09:30&tz=-6', env);
  assert.equal(rSingle.status, 200);
  assert.equal(rPadded.status, 200);
  assert.equal(await rSingle.text(), await rPadded.text());

  // Dark theme + bare (columns=false) + unknown time (tu=1)
  const rDarkBare = await fetchWithSecurity('https://natal.unforced.dev/chart.svg?d=1990-06-15&tu=1&tz=0&theme=dark&columns=false', env);
  assert.equal(rDarkBare.status, 200);
  const darkSvg = await rDarkBare.text();
  assert.match(darkSvg, /^<svg\b/);
  assert.ok(!darkSvg.includes('data-role="columns"'), 'columns=false omits planet columns');
  assert.doesNotMatch(darkSvg, /\sstyle\s*=/i);

  // XSS escaping in n=
  const xssRes = await fetchWithSecurity(
    `https://natal.unforced.dev/chart.svg?d=1990-06-15&t=14:30&tz=-6&n=${encodeURIComponent('<script>alert(1)</script>')}`,
    env
  );
  assert.equal(xssRes.status, 200);
  const xssSvg = await xssRes.text();
  assert.ok(!xssSvg.includes('<script>alert(1)</script>'));
  assert.ok(xssSvg.includes('&lt;script&gt;'));
});

test('/chart.svg returns clean HTTP 400 on missing/invalid date, invalid time, or labels param', async () => {
  const env = { STAGING: 'false' };
  const badUrls = [
    'https://natal.unforced.dev/chart.svg',
    'https://natal.unforced.dev/chart.svg?d=not-a-date',
    'https://natal.unforced.dev/chart.svg?d=1990-02-30',
    'https://natal.unforced.dev/chart.svg?d=1990-13-01',
    'https://natal.unforced.dev/chart.svg?d=1990-06-15&t=25:00',
    'https://natal.unforced.dev/chart.svg?d=1990-06-15&t=bogus',
    'https://natal.unforced.dev/chart.svg?d=1990-06-15&labels=1'
  ];
  for (const url of badUrls) {
    const res = await fetchWithSecurity(url, env);
    assert.equal(res.status, 400, `expected 400 for ${url}`);
  }
});

// ============================================================================
// 6. X-Robots-Tag staging vs prod behavior
// ============================================================================

test('X-Robots-Tag: noindex, nofollow is present when STAGING=true and absent when STAGING=false on SEO pages & sitemap', async () => {
  const stagingEnv = { STAGING: 'true', ASSETS: makeMockAssets() };
  const prodEnv = { STAGING: 'false', ASSETS: makeMockAssets() };

  const samplePaths = [
    '/human-design/guide',
    '/compatibility',
    '/celebrity',
    '/celebrity/albert-einstein',
    '/gate/1',
    '/type/generator',
    '/center/sacral',
    '/channel/1-8',
    '/profile/1-3',
    '/circuit/individual',
    '/sitemap.xml'
  ];

  for (const path of samplePaths) {
    const url = `https://natal.unforced.dev${path}`;
    const stagingRes = await fetchWithSecurity(url, stagingEnv);
    assert.equal(stagingRes.status, 200);
    assert.equal(stagingRes.headers.get('x-robots-tag'), 'noindex, nofollow', `STAGING=true must noindex ${path}`);

    const prodRes = await fetchWithSecurity(url, prodEnv);
    assert.equal(prodRes.status, 200);
    assert.equal(prodRes.headers.get('x-robots-tag'), null, `STAGING=false must allow indexing ${path}`);
  }

  // /chart.svg carries ?d= (birth query) -> always noindex even in prod, and noindex in staging
  const chartStaging = await fetchWithSecurity('https://natal.unforced.dev/chart.svg?d=1990-06-15&t=14:30&tz=-6', stagingEnv);
  assert.equal(chartStaging.headers.get('x-robots-tag'), 'noindex, nofollow');
});

// ============================================================================
// 7. /human-design stays interactive SPA while /human-design/guide is SSR hub
// ============================================================================

test('/human-design remains interactive SPA while /human-design/guide serves the SSR reference hub with cross-links', async () => {
  const env = { STAGING: 'false', ASSETS: makeMockAssets() };

  const spaRes = await fetchWithSecurity('https://natal.unforced.dev/human-design', env);
  assert.equal(spaRes.status, 200);
  assert.match(spaRes.headers.get('link') || '', /\/chart\.json/);
  const spaHtml = await spaRes.text();
  assert.ok(spaHtml.includes('<div id="app">SPA</div>'), '/human-design must still serve the interactive SPA');
  assert.ok(spaHtml.includes('<meta name="natal-staging" content="false">'));

  const guideRes = await fetchWithSecurity('https://natal.unforced.dev/human-design/guide', env);
  assert.equal(guideRes.status, 200);
  const guideHtml = await guideRes.text();
  assert.ok(guideHtml.includes('<h1>Human Design, in full</h1>'), '/human-design/guide serves SSR reference hub');
  assert.ok(guideHtml.includes('href="/human-design"'), '/human-design/guide cross-links to /human-design SPA');

  const hdViewSrc = readFileSync(join(ROOT, 'app/src/views/systems/hd-view.js'), 'utf8');
  assert.ok(hdViewSrc.includes('/human-design/guide'), 'hd-view.js cross-links to /human-design/guide');
});
