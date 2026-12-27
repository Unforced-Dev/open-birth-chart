#!/usr/bin/env node
/**
 * Comprehensive Chart-First SPA End-to-End Verification (`tests/e2e/app-smoke.mjs`)
 *
 * Runs against local `wrangler dev --local` serving the real built `app/dist/`
 * + Worker routes in headless Chromium at BOTH 1280×900 (desktop) and 390×844 (phone).
 *
 * Verifies:
 *  - Zero console errors, zero uncaught page errors, zero failed network requests
 *  - Zero CSP violations, zero inline `style="..."` attributes, zero horizontal overflow
 *  - Calm 4-item navigation (desktop + mobile) and More menu exact 6 items
 *  - Zero price/sales strings (`$9`, `$72`, `Upgrade`, `Open Beta`, `Deep Dive`) on `/`,
 *    `/astrology`, `/human-design`, `/gene-keys`, `/astrocartography`, `/vedic`, `/compare`
 *  - Honest birth entry: empty date/time (required), no system question, collapsed "Try a sample"
 *  - A sample or a submit from `/` lands on All Systems: five plates, no corpus request
 *  - Direct system routes with no saved birth show system-titled form
 *  - Single-system routes render ONLY 1 plate SVG, zero prose hero above plate,
 *    plate + Base Facts visible above the fold, Interpretation closed by default
 *  - `/compare` renders all 5 plates + Planetary Chord + Why evidence drawer
 *  - Export menu (Save PNG, Download .json, Download .md, Copy for AI, Share link, Private link)
 *  - Astrocartography planet/angle filters + "Add cities to map" (several pins, inspect, remove, toggle-off)
 *  - Birth-time uncertainty honesty (unknown time & approximate window alternatives)
 *  - Timing ±366-day scrubber + `#chapter=<id>` deep link
 *  - 1:1 Bonds across all 4 contexts (zero compatibility scores/tiers, uncertainty banner)
 *  - Notebook create + reload persistence + Markdown export + sync after sign-in
 *  - Print Folio 7-page structure + colophon + vector SVGs
 *  - Calm optional Support page (`/personal`) without Open Beta badge or defensive pledge
 *  - Captures fresh 1280×900 and 390×844 screenshots in `$TMPDIR/app-smoke-shots/`
 */

import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { assertNeutralText, CARD_TOKEN_LIMIT_WITH_MEANINGS } from '@natal/contract';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const APP_DIST = join(ROOT, 'app', 'dist');
const SHOTS_DIR = join(process.env.TMPDIR || tmpdir(), 'app-smoke-shots');
mkdirSync(SHOTS_DIR, { recursive: true });

const ISO_DATE_RE = /\b\d{4}-\d{2}-\d{2}\b/;
// The standard Gene Keys terms and labels may show, credited (assertNeutralText checks the
// credit and copied prose); these programme names stay out.
const RUDD_FORBIDDEN_RE = /\b(Golden Path|Hologenetic)\b/;
const BOND_SCORE_FORBIDDEN_RE = /\b(Soulmate|Twin Flame|Compatibility Score|\d{1,3}%\s*match)\b/i;
const SALES_CHROME_FORBIDDEN_RE = /(\$9\b|\$72\b|\bUpgrade\b|\bOpen Beta\b|\bDeep Dive\b|Zero dark patterns|Anti-Dark-Pattern|natal\.unforced\.dev)/i;

const SINGLE_SYSTEM_ROUTES = [
  { slug: 'astrology', path: '/astrology', system: 'tropical', shot: '01-astrology' },
  { slug: 'human-design', path: '/human-design', system: 'hd', shot: '02-human-design' },
  { slug: 'gene-keys', path: '/gene-keys', system: 'gk', shot: '03-gene-keys' },
  { slug: 'astrocartography', path: '/astrocartography', system: 'places', shot: '04-astrocartography' },
  { slug: 'vedic', path: '/vedic', system: 'vedic', shot: '05-vedic' }
];

/** All Systems first, then canonical system order: Astrology → Human Design → Gene Keys → Astrocartography → Vedic. */
const SYSTEM_ORDER = ['All Systems', 'Astrology', 'Human Design', 'Gene Keys', 'Astrocartography', 'Vedic'];
const PLATE_ORDER = ['tropical', 'hd', 'gk', 'places', 'vedic'];

let failures = 0;
let passed = 0;

function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`✔ ${name}`);
  } else {
    failures++;
    console.error(`✖ ${name}${detail ? `\n  ${detail}` : ''}`);
  }
}

function getFreePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => res(port));
    });
    srv.on('error', rej);
  });
}

function findChromePath() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  for (const candidate of ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome']) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

async function waitForHealth(baseUrl, child, logChunks) {
  // Up to 4 minutes: on a loaded machine wrangler's first bundle can take well over 30 s.
  for (let i = 0; i < 960; i++) {
    if (child.exitCode !== null) {
      throw new Error(`wrangler dev exited early (${child.exitCode}):\n${logChunks.join('')}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return await res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`wrangler dev did not become ready at ${baseUrl}:\n${logChunks.join('')}`);
}

async function smallTargets(page, scope = 'body') {
  return page.$$eval(`${scope} :is(button, select, summary, a.btn, a.system-tab, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]))`, (els) => els
    .filter((e) => {
      const r = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && !e.closest('.hidden') && r.height < 43.5;
    })
    .map((e) => `${e.tagName.toLowerCase()}:${(e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 24)}=${Math.round(e.getBoundingClientRect().height)}`));
}

async function auditPageState(page, label, vpWidth, { forbidSalesChrome = false } = {}) {
  const audit = await page.evaluate(() => {
    const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const styled = [...document.querySelectorAll('[style]')];
    const inlineStyles = styled.length;
    const styledWhat = styled.slice(0, 3).map((n) => `${n.tagName.toLowerCase()}.${n.className?.baseVal ?? n.className}[style="${n.getAttribute('style')}"]`).join(' ');
    const text = document.body.innerText || '';
    return { overflow, inlineStyles, styledWhat, text };
  });
  check(`[${vpWidth}] ${label}: zero horizontal overflow`, audit.overflow <= 0, `overflow=${audit.overflow}px`);
  check(`[${vpWidth}] ${label}: zero inline style attributes`, audit.inlineStyles === 0, `inlineStyles=${audit.inlineStyles} ${audit.styledWhat}`);
  check(`[${vpWidth}] ${label}: zero leaked literal "null" text`, !/(?:^|\n)\s*null\s*(?:$|\n)/.test(audit.text));

  if (forbidSalesChrome) {
    const salesHit = SALES_CHROME_FORBIDDEN_RE.exec(audit.text);
    check(`[${vpWidth}] ${label}: zero price/sales chrome ($9/$72/Upgrade/Open Beta/Deep Dive)`, !salesHit, salesHit ? `matched "${salesHit[0]}"` : '');
  }

  const ruddHit = RUDD_FORBIDDEN_RE.exec(audit.text);
  check(`[${vpWidth}] ${label}: zero unapproved Gene Keys programme names`, !ruddHit, ruddHit ? `matched "${ruddHit[0]}"` : '');

  let neutralErr = null;
  try {
    assertNeutralText(audit.text);
  } catch (e) {
    neutralErr = e.message;
  }
  check(`[${vpWidth}] ${label}: passes assertNeutralText wall`, !neutralErr, neutralErr || '');
  return audit.text;
}

async function runViewportSuite(browser, baseUrl, vp) {
  const tag = `${vp.width}x${vp.height}`;
  console.log(`\n=== Viewport ${tag} ===`);
  const context = await browser.newContext({ viewport: vp, deviceScaleFactor: 2 });
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  const loadedScriptUrls = [];

  page.on('console', (m) => {
    if (m.type() === 'error' || /Content Security Policy/i.test(m.text())) {
      consoleErrors.push(m.text());
    }
  });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('requestfailed', (r) => {
    const err = r.failure()?.errorText || 'failed';
    if (err === 'net::ERR_ABORTED') return;
    failedRequests.push(`${r.method()} ${r.url()} (${err})`);
  });
  page.on('response', (r) => {
    if (r.url().endsWith('.js')) loadedScriptUrls.push(r.url());
    if (r.status() >= 400 && !r.url().includes('favicon')) {
      failedRequests.push(`HTTP ${r.status()} ${r.url()}`);
    }
  });

  // 1. Fresh Entry View (/)
  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="entry"]');
  await auditPageState(page, 'Entry view (/)', vp.width, { forbidSalesChrome: true });

  // Verify calm 4-item nav + More menu exact 6 items + no staging pill
  const navAudit = await page.evaluate(() => {
    const desktopItems = [...document.querySelectorAll('.primary-nav > a, .primary-nav > .nav-more-wrap > button')].map((e) => e.textContent.trim());
    const moreItems = [...document.querySelectorAll('[data-role="more-menu"] a')].map((e) => e.textContent.trim());
    const mobileItems = [...document.querySelectorAll('.mobile-tabbar > *')].map((e) => e.textContent.trim());
    const hasStagingPill = /natal\.unforced\.dev|open beta/i.test(document.querySelector('.site-header')?.textContent || '');
    const dateVal = document.querySelector('#bf-date')?.value ?? null;
    const timeVal = document.querySelector('#bf-time')?.value ?? null;
    const dateReq = Boolean(document.querySelector('#bf-date')?.required);
    const timeReq = Boolean(document.querySelector('#bf-time')?.required);
    const submitLabel = document.querySelector('[data-action="submit-birth"]')?.textContent?.trim();
    const systemPicks = document.querySelectorAll('[data-system-pick], [data-role="system-picker"]').length;
    const sampleOpen = Boolean(document.querySelector('[data-role="sample-disclosure"]')?.open);
    const heading = document.querySelector('[data-view="entry"] h1')?.textContent?.trim();
    return { desktopItems, moreItems, mobileItems, hasStagingPill, dateVal, timeVal, dateReq, timeReq, submitLabel, systemPicks, sampleOpen, heading };
  });

  check(`[${vp.width}] Calm 5-item desktop nav (Chart · Now · Connections · People · More) + 5-item mobile bar + exact 6 More links + no staging pill`,
    navAudit.desktopItems.length === 5
      && navAudit.mobileItems.length === 5
      && navAudit.moreItems.join(',') === 'Notebook,Connect AI,Print Folio,Method,Privacy,Settings'
      && !navAudit.hasStagingPill,
    JSON.stringify(navAudit));

  check(`[${vp.width}] Honest birth entry: heading says what you get, empty required date & time, no system question, "View chart", closed sample disclosure`,
    navAudit.heading === 'One birthday. Your chart in five systems.'
      && navAudit.dateVal === '' && navAudit.timeVal === ''
      && navAudit.dateReq && navAudit.timeReq
      && navAudit.submitLabel === 'View chart'
      && navAudit.systemPicks === 0
      && !navAudit.sampleOpen,
    JSON.stringify(navAudit));

  // Self-hosted Inter & Crimson Pro fonts loaded via document.fonts (zero external requests)
  const fontAudit = await page.evaluate(async () => {
    await document.fonts.ready;
    const loaded = [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/^["']|["']$/g, ''));
    return {
      inter: loaded.some((f) => /^Inter$/i.test(f)),
      crimsonPro: loaded.some((f) => /^Crimson Pro$/i.test(f)),
      loaded: [...new Set(loaded)]
    };
  });
  check(`[${vp.width}] Self-hosted Inter & Crimson Pro loaded via document.fonts`,
    fontAudit.inter && fontAudit.crimsonPro, JSON.stringify(fontAudit));

  await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-00-entry.png`), fullPage: false });

  // Cold landing submit sits above the fold and no control < 44px on phone
  const coldEntry = await page.evaluate(() => {
    const submit = document.querySelector('[data-action="submit-birth"]').getBoundingClientRect();
    const bar = document.querySelector('.mobile-tabbar');
    const barVisible = Boolean(bar && getComputedStyle(bar).display !== 'none');
    return { submitBottom: Math.round(submit.bottom), barVisible, barTop: barVisible ? Math.round(bar.getBoundingClientRect().top) : null };
  });
  check(`[${vp.width}] Cold entry submit fits above the fold`,
    coldEntry.submitBottom <= vp.height && (!coldEntry.barVisible || coldEntry.submitBottom <= coldEntry.barTop),
    JSON.stringify(coldEntry));
  if (vp.width <= 640) {
    const smallEntry = await smallTargets(page, '[data-view="entry"]');
    check(`[${vp.width}] Entry: all controls >= 44px`, smallEntry.length === 0, smallEntry.join(', '));
  }

  // Visiting a direct system route with no saved birth renders system-titled form
  await page.goto(`${baseUrl}/astrology`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="entry"]');
  const astroEntryHeading = await page.locator('[data-view="entry"] h1').textContent();
  check(`[${vp.width}] Visiting /astrology with no saved birth titles form "Astrology chart"`,
    astroEntryHeading === 'Astrology chart', String(astroEntryHeading));

  // Place autocomplete ArrowDown + Enter selects resolved place instead of submitting
  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await page.fill('#bf-date', '1990-06-15');
  await page.fill('#bf-time', '09:30');
  await page.fill('#bf-place', 'Denver');
  await page.waitForSelector('.place-option');
  await page.press('#bf-place', 'ArrowDown');
  await page.press('#bf-place', 'Enter');
  const placePick = await page.evaluate(() => ({
    onEntry: Boolean(document.querySelector('[data-view="entry"]')),
    place: document.querySelector('#bf-place').value,
    lat: document.querySelector('#bf-lat').value,
    iana: document.querySelector('[data-role="place-meta"]').textContent
  }));
  check(`[${vp.width}] Enter in place dropdown selects resolved place instead of submitting`,
    placePick.onEntry && /Denver/.test(placePick.place) && placePick.lat !== '' && /America\/Denver/.test(placePick.iana),
    JSON.stringify(placePick));
  // Enter right after new text never takes a suggestion left over from older text
  await page.fill('#bf-place', 'Tokyo');
  await page.waitForSelector('.place-option');
  await page.fill('#bf-place', 'Oslo');
  await page.press('#bf-place', 'Enter');
  await page.waitForFunction(() => /Oslo/.test(document.querySelector('[data-role="place-meta"]').textContent), null, { timeout: 5000 }).catch(() => {});
  const fastPick = await page.evaluate(() => ({ place: document.querySelector('#bf-place').value, meta: document.querySelector('[data-role="place-meta"]').textContent }));
  check(`[${vp.width}] Enter during a new search waits for its results (no stale pick)`,
    /Oslo/.test(fastPick.place) && /Europe\/Oslo/.test(fastPick.meta) && !/Tokyo/.test(fastPick.meta), JSON.stringify(fastPick));

  // 2. Load exact sample chart via quiet "Try a sample" disclosure → lands on All Systems
  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await page.click('[data-role="sample-disclosure"] summary');
  await page.click('[data-sample-id="sample-exact-tromso"]');
  await page.waitForSelector('[data-view="compare"] [data-plate-card="vedic"] svg');
  check(`[${vp.width}] Sample from / opens All Systems`,
    new URL(page.url()).pathname === '/compare', page.url());
  const reveal = await page.evaluate(() => {
    const top = (sel) => Math.round(document.querySelector(sel)?.getBoundingClientRect().top ?? -1);
    return {
      plates: [...document.querySelectorAll('[data-plate-card]')].map((c) => c.dataset.plateCard),
      lines: [...document.querySelectorAll('[data-plate-card]')].map((c) => c.querySelector('[data-role="plate-line"]')?.textContent || ''),
      gridAboveTracer: top('[data-role="plate-grid"]') < top('[data-role="chord-panel"]')
    };
  });
  check(`[${vp.width}] All Systems: five plates in system order, one plain line each, above the planet tracer`,
    reveal.plates.join() === PLATE_ORDER.join() && reveal.lines.every((l) => l.length > 5) && reveal.gridAboveTracer
      && reveal.lines[0] === 'Sun in Sagittarius, Moon in Aries, Taurus or Gemini rising',
    JSON.stringify(reveal));
  await page.waitForLoadState('networkidle');
  const corpusLoadedCold = loadedScriptUrls.some((u) => /editorial-corpus/i.test(u));
  check(`[${vp.width}] Cold All Systems entry does NOT fetch editorial-corpus chunk`, !corpusLoadedCold, loadedScriptUrls.filter((u) => /editorial/i.test(u)).join(', '));
  // Leave Timing for a single system: the Chart link returns to the last view.
  await page.click('[data-system-tab="astrology"]');
  await page.waitForSelector('[data-view="chart"][data-system="tropical"]');
  // A slow corpus load for /timing must not paint over the route the user moved on to.
  const slowCorpus = async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); };
  await page.route(/editorial-corpus/, slowCorpus);
  await page.evaluate(() => document.querySelector('a[href="/timing"]').click());
  await page.waitForTimeout(100);
  await page.evaluate(() => (document.querySelector('a[href="/astrology"]') || document.querySelector('a[href="/chart"]')).click());
  await page.waitForResponse(/editorial-corpus/, { timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(500);
  const afterRace = await page.evaluate(() => ({
    path: location.pathname,
    chart: Boolean(document.querySelector('[data-view="chart"][data-system="tropical"]')),
    timing: Boolean(document.querySelector('[data-view="timing"]'))
  }));
  check(`[${vp.width}] Late corpus load for /timing does not replace /astrology`,
    afterRace.path === '/astrology' && afterRace.chart && !afterRace.timing, JSON.stringify(afterRace));
  await page.unroute(/editorial-corpus/, slowCorpus);
  const tabbarAfterChart = await page.evaluate(() => getComputedStyle(document.querySelector('.mobile-tabbar')).display);
  check(`[${vp.width}] Tab bar returns once a chart is open (phone only)`, vp.width > 640 ? tabbarAfterChart === 'none' : tabbarAfterChart !== 'none', tabbarAfterChart);

  const pngSizes = {};
  // 3. Verify EVERY single-system route: 1 SVG plate, zero prose hero, plate + base facts above fold, zero sales chrome
  for (const r of SINGLE_SYSTEM_ROUTES) {
    await page.goto(`${baseUrl}${r.path}`, { waitUntil: 'networkidle' });
    await page.waitForSelector(`[data-view="chart"][data-system="${r.system}"] figure[data-system="${r.system}"] svg`);
    await page.waitForTimeout(150);

    await auditPageState(page, `Route ${r.path}`, vp.width, { forbidSalesChrome: true });

    const singleAudit = await page.evaluate((expectedSys) => {
      const svgs = [...document.querySelectorAll('figure[data-system] svg')];
      const plateBox = document.querySelector(`figure[data-system="${expectedSys}"]`)?.getBoundingClientRect();
      const factsBox = document.querySelector('[data-role="base-facts"]')?.getBoundingClientRect();
      const hasRightNow = Boolean(document.querySelector('[data-role="right-now-card"], [data-role="quiet-sky-card"]'));
      const hasWeatherWall = Boolean(document.querySelector('[data-role="active-weather"]'));
      const interpEl = document.querySelector('[data-role="interpretation-disclosure"]');
      const interpBox = interpEl?.getBoundingClientRect();
      const interpOpen = Boolean(interpEl?.open);
      const tabbar = document.querySelector('.mobile-tabbar');
      const tabbarTop = tabbar && getComputedStyle(tabbar).display !== 'none' ? tabbar.getBoundingClientRect().top : window.innerHeight;
      return {
        svgCount: svgs.length,
        hasRightNow,
        hasWeatherWall,
        interpOpen,
        interpBelowPlate: Boolean(interpBox && plateBox && interpBox.top >= plateBox.bottom - 10),
        plateTop: plateBox ? Math.round(plateBox.top) : null,
        factsTop: factsBox ? Math.round(factsBox.top) : null,
        foldY: Math.round(tabbarTop)
      };
    }, r.system);

    check(`[${vp.width}] ${r.path}: renders ONLY 1 plate SVG, zero prose hero, zero HD weather pill wall`,
      singleAudit.svgCount === 1 && !singleAudit.hasRightNow && !singleAudit.hasWeatherWall,
      JSON.stringify(singleAudit));

    check(`[${vp.width}] ${r.path}: plate & key base facts visible above fold; Interpretation closed & below`,
      singleAudit.plateTop != null && singleAudit.plateTop < singleAudit.foldY * 0.55
        && singleAudit.factsTop != null && singleAudit.factsTop < singleAudit.foldY - 20
        && !singleAudit.interpOpen && singleAudit.interpBelowPlate,
      JSON.stringify(singleAudit));

    if (vp.width <= 640) {
      const small = await smallTargets(page, '[data-view="chart"]');
      check(`[${vp.width}] ${r.path}: all controls >= 44px`, small.length === 0, small.join(', '));
    }

    await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-${r.shot}.png`), fullPage: false });

    if (r.slug === 'astrology') {
      const tabs = await page.$$eval('.system-tab', (els) => els.map((e) => e.textContent.trim()).filter(Boolean));
      check(`[${vp.width}] Chart tabs: All Systems first, then the system order (Vedic last)`, tabs.join(' · ') === SYSTEM_ORDER.join(' · '), tabs.join(' · '));
    }

    // The on-screen plate is bare (the facts table carries title and numbers); Save PNG is the full plate
    await page.click('[data-action="export-menu"]');
    const [dl] = await Promise.all([
      page.waitForEvent('download', { timeout: 10_000 }),
      page.click('[data-export="png"]')
    ]);
    const dlPath = await dl.path();
    const bytes = dlPath ? readFileSync(dlPath) : Buffer.alloc(0);
    pngSizes[r.slug] = bytes.length > 1000 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? bytes.length : 0;

  }
  check(`[${vp.width}] Export → Save PNG works on all 5 single-system routes (valid, non-empty PNG files)`,
    Object.values(pngSizes).length === 5 && Object.values(pngSizes).every((n) => n > 0), JSON.stringify(pngSizes));

  // Verify /chart redirects to last viewed single system (/vedic was just visited: it is last in order)
  await page.goto(`${baseUrl}/chart`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="chart"][data-system="vedic"]');
  check(`[${vp.width}] /chart redirects cleanly to last viewed single system (/vedic)`,
    new URL(page.url()).pathname === '/vedic', page.url());

  // Verify legacy /hexagrams redirects cleanly to /gene-keys
  await page.goto(`${baseUrl}/hexagrams`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="chart"][data-system="gk"]');
  check(`[${vp.width}] Legacy /hexagrams redirects cleanly to /gene-keys`,
    new URL(page.url()).pathname === '/gene-keys', page.url());

  // Dark mode toggle, persistence across reload, WCAG AA contrast, and 0 [style] attributes
  await page.click('[data-action="theme-toggle"]');
  await page.waitForTimeout(80);
  const darkAfterToggle = await page.evaluate(() => ({
    attr: document.documentElement.getAttribute('data-theme'),
    saved: localStorage.getItem('obc_theme_v1'),
    pressed: document.querySelector('[data-action="theme-toggle"]')?.getAttribute('aria-pressed')
  }));
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="chart"][data-system="gk"]');
  const darkAfterReload = await page.evaluate(() => {
    const parseRgb = (s) => (s.match(/\d+/g) || [0, 0, 0]).slice(0, 3).map(Number);
    const lum = ([r, g, b]) => {
      const f = (c) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (c1, c2) => {
      const l1 = lum(parseRgb(c1));
      const l2 = lum(parseRgb(c2));
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const bodyBg = getComputedStyle(document.body).backgroundColor;
    const bodyFg = getComputedStyle(document.body).color;
    const mutedEl = document.querySelector('.chart-person-meta') || document.querySelector('.muted');
    const mutedFg = mutedEl ? getComputedStyle(mutedEl).color : bodyFg;
    const linkEl = document.querySelector('.gk-credit a') || document.querySelector('a');
    const linkFg = linkEl ? getComputedStyle(linkEl).color : bodyFg;
    return {
      attr: document.documentElement.getAttribute('data-theme'),
      bodyContrast: Number(ratio(bodyFg, bodyBg).toFixed(2)),
      mutedContrast: Number(ratio(mutedFg, bodyBg).toFixed(2)),
      linkContrast: Number(ratio(linkFg, bodyBg).toFixed(2))
    };
  });
  check(`[${vp.width}] Dark mode toggles, persists across reload, and meets WCAG AA >= 4.5:1 contrast`,
    darkAfterToggle.attr === 'dark'
      && darkAfterToggle.saved === 'dark'
      && darkAfterToggle.pressed === 'true'
      && darkAfterReload.attr === 'dark'
      && darkAfterReload.bodyContrast >= 4.5
      && darkAfterReload.mutedContrast >= 4.5
      && darkAfterReload.linkContrast >= 4.5,
    JSON.stringify({ darkAfterToggle, darkAfterReload }));
  await auditPageState(page, 'Gene Keys dark mode (/gene-keys)', vp.width, { forbidSalesChrome: true });
  // The screen plate is drawn dark; /theme-init.js sets data-theme before the app bundle runs (no light flash).
  const darkPlate = await page.evaluate(() => Boolean(document.querySelector('.chart-plate-figure svg[data-plate][data-theme="dark"]')));
  // Record, from an init script, whether <body> existed yet when data-theme was first set: the
  // deferred app bundle runs after parsing (body present); /theme-init.js runs in <head> (no body).
  const themeProbe = await page.context().newPage();
  await themeProbe.addInitScript(() => {
    new MutationObserver((_m, obs) => {
      if (!document.documentElement.hasAttribute('data-theme')) return;
      window.__themeSetBeforeBody = document.body === null;
      window.__themeFirst = document.documentElement.getAttribute('data-theme');
      obs.disconnect();
    }).observe(document, { attributes: true, subtree: true, attributeFilter: ['data-theme'] });
  });
  await themeProbe.goto(`${baseUrl}/gene-keys`, { waitUntil: 'networkidle' });
  const preBundle = await themeProbe.evaluate(() => ({ beforeBody: window.__themeSetBeforeBody, first: window.__themeFirst }));
  await themeProbe.close();
  const preBundleTheme = preBundle.beforeBody === true ? preBundle.first : `late:${preBundle.first}`;
  check(`[${vp.width}] Dark plate on screen, and data-theme="dark" is set before the app bundle runs`,
    darkPlate && preBundleTheme === 'dark', JSON.stringify({ darkPlate, preBundleTheme }));
  // Restore light mode for remaining checks
  await page.click('[data-action="theme-toggle"]');
  await page.waitForTimeout(80);

  // 4. Per-system interactive checks
  // 4a. Human Design: sidereal comparison badge + Export menu (Save PNG, Download .json/.md, Copy for AI, Share)
  await page.goto(`${baseUrl}/human-design`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="chart"][data-system="hd"]');
  const hdText = await page.locator('[data-role="base-facts"]').innerText();
  check(`[${vp.width}] /human-design base facts include Type, Strategy, Signature/Not-Self, Authority, Profile, Definition, Variable, Channel names, Gate.Line`,
    /Type/i.test(hdText) && /Strategy/i.test(hdText) && /Signature \/ Not-Self/i.test(hdText)
      && /Authority/i.test(hdText) && /Profile/i.test(hdText) && /Definition/i.test(hdText)
      && /Variable/i.test(hdText) && /Rhythm/i.test(hdText) && /Design/i.test(hdText) && /Personality/i.test(hdText),
    hdText.slice(0, 320));

  // 4a-2. Astrology domain depth & independent Sign vs. House time-sensitivity
  await page.goto(`${baseUrl}/astrology`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-role="astro-planets-table"]');
  await page.waitForTimeout(200);
  const astroDepth = await page.evaluate(() => {
    const planetsText = document.querySelector('[data-role="astro-planets-table"]')?.innerText || '';
    const aspectsText = document.querySelector('[data-role="astro-aspects-table"]')?.innerText || '';
    const sunSignTs = Boolean(document.querySelector('[data-role="astro-planets-table"] tbody tr:first-child td:nth-child(2)')?.classList.contains('is-ts'));
    const sunHouseTs = Boolean(document.querySelector('[data-role="astro-planets-table"] tbody tr:first-child td:nth-child(4)')?.classList.contains('is-ts'));
    return { planetsText, aspectsText, sunSignTs, sunHouseTs };
  });
  check(`[${vp.width}] /astrology includes South Node, Chiron, Applying/Separating, and underlines House (not Sign) when only House flips`,
    /South Node/i.test(astroDepth.planetsText) && /Chiron/i.test(astroDepth.planetsText)
      && /\b(App|Sep)\b/.test(astroDepth.aspectsText)
      && !astroDepth.sunSignTs && astroDepth.sunHouseTs,
    JSON.stringify({ sunSignTs: astroDepth.sunSignTs, sunHouseTs: astroDepth.sunHouseTs, aspectsSample: astroDepth.aspectsText.slice(0, 120) }));

  // 4a-3. Vedic domain depth: Nakshatra Lord, ℞ indicator, Mahadasha timeline
  await page.goto(`${baseUrl}/vedic`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-role="vedic-dasha-timeline"]', { timeout: 10_000 });
  const vedicDepth = await page.evaluate(() => ({
    graha: document.querySelector('[data-role="vedic-graha-table"]')?.innerText || '',
    timelineRows: document.querySelectorAll('[data-role="vedic-dasha-timeline"] tbody tr').length
  }));
  check(`[${vp.width}] /vedic includes Nakshatra Lord column, ℞ indicator, and Vimshottari Mahadasha timeline`,
    /Lord/i.test(vedicDepth.graha) && /℞/.test(vedicDepth.graha) && vedicDepth.timelineRows >= 4,
    JSON.stringify({ timelineRows: vedicDepth.timelineRows, sample: vedicDepth.graha.slice(0, 160) }));

  await page.goto(`${baseUrl}/human-design`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="chart"][data-system="hd"]');

  await page.selectOption('[data-control="hd-compare"]', 'lahiri');
  const siderealBadge = await page.locator('[data-role="sidereal-compare-badge"]').textContent();
  check(`[${vp.width}] /human-design sidereal comparison displays visible Lahiri badge`,
    Boolean(siderealBadge && /Lahiri/i.test(siderealBadge)), String(siderealBadge));
  const badgeFit = await page.evaluate(() => {
    const b = document.querySelector('[data-role="sidereal-compare-badge"]').getBoundingClientRect();
    const c = document.querySelector('[data-plate-card="hd"]').getBoundingClientRect();
    return { badgeRight: Math.round(b.right), colRight: Math.round(c.right) };
  });
  check(`[${vp.width}] Sidereal badge stays inside the plate column`, badgeFit.badgeRight <= badgeFit.colRight, JSON.stringify(badgeFit));
  await page.selectOption('[data-control="hd-compare"]', '');


  // Export & AI ▾ → Download .json & Download .md
  await page.click('[data-action="export-menu"]');
  const [jsonDl] = await Promise.all([
    page.waitForEvent('download', { timeout: 10_000 }),
    page.click('[data-export="json"]')
  ]);
  check(`[${vp.width}] Export menu → Download .json works`, /\.json$/i.test(jsonDl.suggestedFilename()), jsonDl.suggestedFilename());

  await page.click('[data-action="export-menu"]');
  const [mdDl] = await Promise.all([
    page.waitForEvent('download', { timeout: 10_000 }),
    page.click('[data-export="md"]')
  ]);
  check(`[${vp.width}] Export menu → Download .md works`, /\.md$/i.test(mdDl.suggestedFilename()), mdDl.suggestedFilename());

  // Export & AI ▾ → Copy for AI (Prompt Card)
  await page.click('[data-action="export-menu"]');
  await page.click('[data-export="prompt-card"]');
  await page.waitForSelector('[data-modal="prompt-card"]');
  const plateTokens = Number(await page.locator('[data-role="token-count"]').getAttribute('data-tokens'));
  const platePreview = await page.locator('[data-role="prompt-card-preview"]').textContent();
  // App cards carry their notes, so they use the with-meanings ceiling.
  check(`[${vp.width}] Export menu → Copy for AI opens valid Plate Prompt Card with meanings (<= ${CARD_TOKEN_LIMIT_WITH_MEANINGS.plate} tokens)`,
    plateTokens > 0 && plateTokens <= CARD_TOKEN_LIMIT_WITH_MEANINGS.plate && /No meanings from memory/.test(platePreview || ''), `tokens=${plateTokens}`);
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-modal="prompt-card"]', { state: 'detached' });

  // Export & AI ▾ → Copy share link (private link + non-persistent ?frame=lahiri)
  await page.click('[data-action="export-menu"]');
  await page.click('[data-export="share"]');
  await page.waitForSelector('[data-modal="share-sheet"]');
  const publicUrl = await page.locator('[data-role="share-url-preview"]').textContent();
  await page.check('#sh-private');
  const privateUrl = await page.locator('[data-role="share-url-preview"]').textContent();
  check(`[${vp.width}] Private share link drops birth details`,
    /private=1/.test(privateUrl || '') && !/[?&](d|t|lat|lon)=/.test(privateUrl || ''), String(privateUrl));
  await page.keyboard.press('Escape');

  await page.evaluate(() => localStorage.setItem('obc_active_person_id_v1', 'not-a-saved-person'));
  await page.goto(String(privateUrl), { waitUntil: 'networkidle' });
  const privateName = await page.locator('.chart-person-name').first().textContent().catch(() => '');
  check(`[${vp.width}] Private link reopens saved person on this device`, /Ingrid/.test(privateName || ''), String(privateName));

  const framedUrl = `${publicUrl}${String(publicUrl).includes('?') ? '&' : '?'}frame=lahiri`;
  await page.goto(framedUrl, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="chart"][data-system="hd"]');
  const framedBadge = await page.locator('[data-role="sidereal-compare-badge"]').count();
  const savedCompare = await page.evaluate(() => JSON.parse(localStorage.getItem('obc_prefs_v1') || '{}').hdCompare ?? null);
  check(`[${vp.width}] Shared ?frame=lahiri shows badge without changing saved prefs`,
    framedBadge === 1 && savedCompare === null, `badge=${framedBadge}, saved=${savedCompare}`);

  // In a browser that has never saved Ingrid, the private link says so instead of showing another chart
  const strangerCtx = await browser.newContext({ viewport: vp });
  const stranger = await strangerCtx.newPage();
  await stranger.goto(String(privateUrl), { waitUntil: 'networkidle' });
  await stranger.locator('.toast', { hasText: 'private link' }).waitFor({ timeout: 5000 }).catch(() => {});
  const strangerToast = await stranger.locator('.toast').allTextContents();
  check(`[${vp.width}] Private link on another device explains it opens only where the person is saved`,
    strangerToast.some((t) => /private link/i.test(t)) && (await stranger.locator('[data-view="entry"]').count()) === 1
      && (await stranger.locator('[data-view="chart"]').count()) === 0, JSON.stringify(strangerToast));
  await strangerCtx.close();

  // 4b. Astrocartography: Add cities to map
  await page.goto(`${baseUrl}/astrocartography`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-control="places-city-search"]');
  await page.fill('[data-control="places-city-search"]', 'Tokyo');
  await page.waitForSelector('.places-city-box .place-option', { timeout: 15_000 });
  await page.click('.places-city-box .place-option >> nth=0');
  const cityLinesText = await page.locator('[data-role="city-nearby-lines"]').innerText();
  check(`[${vp.width}] /astrocartography "Add cities to map" lists nearby lines in km`,
    /Tokyo/i.test(cityLinesText) && /km/.test(cityLinesText), cityLinesText.slice(0, 160));
  // Several cities: each pick adds a pin + chip and clears the input for the next search
  const cityInputAfter = await page.inputValue('[data-control="places-city-search"]');
  check(`[${vp.width}] /astrocartography input clears after adding a city`, cityInputAfter === '', JSON.stringify(cityInputAfter));
  await page.fill('[data-control="places-city-search"]', 'Paris');
  await page.waitForSelector('.places-city-box .place-option', { timeout: 15_000 });
  await page.click('.places-city-box .place-option >> nth=0');
  await page.waitForFunction(() => document.querySelectorAll('.places-city-chip').length === 2);
  const multi = await page.evaluate(() => ({
    chips: [...document.querySelectorAll('.places-city-chip strong')].map((n) => n.textContent),
    pins: [...document.querySelectorAll('svg[data-plate="places"] .places-pin-group')].map((n) => n.getAttribute('data-pin-id')),
    clearAll: Boolean(document.querySelector('[data-action="clear-cities"]'))
  }));
  check(`[${vp.width}] /astrocartography pins 2 cities on the map with chips + Clear all`,
    multi.chips.length === 2 && multi.pins.filter((id) => id !== 'birth').length === 2
      && new Set(multi.pins).size === multi.pins.length && multi.clearAll, JSON.stringify(multi));

  // Inspect a city from its chip; the pin lights; clicking the chip again closes it
  await page.click('.places-city-chip >> nth=0 >> .places-city-open');
  await page.waitForSelector('#detail-panel:not([hidden])');
  const cityOpen = await page.evaluate(() => ({
    title: document.querySelector('#dp-title')?.textContent,
    pinned: document.querySelectorAll('svg[data-plate="places"] .places-pin-group.is-pinned').length,
    remove: Boolean(document.querySelector('#detail-panel [data-action="remove-city"]'))
  }));
  check(`[${vp.width}] /astrocartography city chip opens its detail, lights its pin, offers Remove from map`,
    /Tokyo/.test(cityOpen.title || '') && cityOpen.pinned === 1 && cityOpen.remove, JSON.stringify(cityOpen));
  if (vp.width >= 1024) {
    await page.click('.places-city-chip >> nth=0 >> .places-city-open');
  } else {
    await page.keyboard.press('Escape');
  }
  await page.waitForSelector('#detail-panel', { state: 'hidden' });
  check(`[${vp.width}] /astrocartography second chip click (or Escape on phone) closes the city`, true);

  // A line toggles off when clicked again; empty map background clears the selection
  if (vp.width >= 1024) {
    const lineRow = page.locator('[data-role="places-lines-table"] tbody tr').first();
    await lineRow.click();
    await page.waitForSelector('#detail-panel:not([hidden])');
    await lineRow.click();
    await page.waitForSelector('#detail-panel', { state: 'hidden' });
    await page.mouse.move(2, 2); // hover lights lines too; judge the selection, not the hover
    const focusAfterToggle = await page.locator('svg[data-plate="places"].places-has-focus').count();
    check(`[${vp.width}] /astrocartography clicking the active line again unselects it`, focusAfterToggle === 0, `focus=${focusAfterToggle}`);
    await lineRow.click();
    await page.waitForSelector('#detail-panel:not([hidden])');
    await page.locator('svg[data-plate="places"]').scrollIntoViewIfNeeded();
    const bgPoint = await page.evaluate(() => {
      const svg = document.querySelector('svg[data-plate="places"]');
      const r = svg.getBoundingClientRect();
      for (let fy = 0.15; fy < 0.9; fy += 0.05) {
        for (let fx = 0.05; fx < 0.6; fx += 0.03) {
          const x = r.left + r.width * fx;
          const y = r.top + r.height * fy;
          const hit = document.elementFromPoint(x, y);
          if (hit && svg.contains(hit) && !hit.closest('[data-detail]')) return { x, y };
        }
      }
      return null;
    });
    if (bgPoint) await page.mouse.click(bgPoint.x, bgPoint.y);
    await page.waitForSelector('#detail-panel', { state: 'hidden', timeout: 3000 }).catch(() => {});
    await page.mouse.move(2, 2);
    const bgState = await page.evaluate(() => ({
      open: !document.querySelector('#detail-panel')?.hidden,
      focus: document.querySelectorAll('svg[data-plate="places"].places-has-focus').length
    }));
    check(`[${vp.width}] /astrocartography click on empty map clears the selected line`,
      Boolean(bgPoint) && !bgState.open && bgState.focus === 0, JSON.stringify({ bgPoint, ...bgState }));
  }

  // Remove one city: its chip and pin go, the other stays; cities survive a reload
  await page.click('.places-city-chip >> nth=0 >> .places-city-remove');
  await page.waitForFunction(() => document.querySelectorAll('.places-city-chip').length === 1);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.places-city-chip');
  const afterRemove = await page.evaluate(() => ({
    chips: [...document.querySelectorAll('.places-city-chip strong')].map((n) => n.textContent),
    pins: [...document.querySelectorAll('svg[data-plate="places"] .places-pin-group')].map((n) => n.getAttribute('data-pin-id')).filter((id) => id !== 'birth')
  }));
  check(`[${vp.width}] /astrocartography Remove drops just that city and the rest persist across reload`,
    afterRemove.chips.length === 1 && /Paris/.test(afterRemove.chips[0]) && afterRemove.pins.length === 1, JSON.stringify(afterRemove));
  await page.click('.places-city-chip .places-city-remove');
  await page.waitForFunction(() => document.querySelectorAll('.places-city-chip').length === 0);

  const crossingRows = await page.locator('[data-role="places-crossings-table"] tbody tr').count();
  check(`[${vp.width}] /astrocartography renders Line Crossings (Parans) table`, crossingRows > 0, `rows=${crossingRows}`);
  // The map spans the page on desktop (the plate grows instead of scaling, so labels keep their size)
  const mapFit = await page.evaluate(() => ({
    map: Math.round(document.querySelector('figure[data-system="places"] svg').getBoundingClientRect().width),
    shell: Math.round(document.querySelector('[data-view="chart"]').getBoundingClientRect().width)
  }));
  check(`[${vp.width}] /astrocartography map spans the page width`, mapFit.map >= mapFit.shell * 0.9, JSON.stringify(mapFit));

  // 4c. Gene Keys: Codon Rings toggle + Interpretation disclosure (neutral I Ching)
  await page.goto(`${baseUrl}/gene-keys`, { waitUntil: 'networkidle' });
  await page.click('[data-control="gk-codon-rings"]');
  const codonEls = await page.locator('figure[data-system="gk"] svg [data-role="codon-overlay"] *').count();
  check(`[${vp.width}] /gene-keys Codon Rings overlay toggles on`, codonEls > 0, `codonEls=${codonEls}`);
  await page.click('[data-role="interpretation-disclosure"] > summary');
  // The notes are built when the disclosure opens (toggle event), not before
  await page.waitForSelector('[data-role="interpretation-disclosure"] .hexagram-details', { timeout: 10_000 }).catch(() => {});
  const hexDetails = await page.locator('[data-role="interpretation-disclosure"] .hexagram-details').count();
  check(`[${vp.width}] /gene-keys Interpretation disclosure opens neutral I Ching contemplations`, hexDetails >= 4, `count=${hexDetails}`);
  const ichingWraps = await page.$$eval('.hex-tradition', (els) => els.filter((e) => e.getClientRects().length > 1 || e.getBoundingClientRect().height > parseFloat(getComputedStyle(e).lineHeight || '20') * 1.5).length);
  const ichingCount = await page.locator('.hex-tradition').count();
  check(`[${vp.width}] "I Ching" stays on one line in every hexagram summary`, ichingCount > 0 && ichingWraps === 0, `count=${ichingCount}, wrapped=${ichingWraps}`);

  // 5. Opt-In 5-Plate Compare Weave (/compare)
  await page.goto(`${baseUrl}/compare`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="compare"] [data-plate-card="places"] svg');
  await auditPageState(page, 'Compare (/compare)', vp.width, { forbidSalesChrome: true });

  const compareCount = await page.locator('[data-view="compare"] figure[data-system] svg').count();
  const hasChordStrip = await page.locator('[data-chord-body]').count();
  check(`[${vp.width}] /compare renders all 5 plates + Planetary Chord strip`,
    compareCount === 5 && hasChordStrip >= 11, `plates=${compareCount}, chordBodies=${hasChordStrip}`);
  await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-06-compare.png`), fullPage: false });

  // Planetary Chord illumination + Neptune Vedic gap + Chord Prompt Card
  await page.click('[data-chord-body="saturn"]');
  const saturnLit = await page.$$eval('figure[data-system]', (figs) =>
    Object.fromEntries(figs.map((f) => [f.dataset.system, f.querySelectorAll('.is-lit').length]))
  );
  check(`[${vp.width}] /compare Chord Saturn lights HD, Tropical, Vedic & Places`,
    saturnLit.hd > 0 && saturnLit.tropical > 0 && saturnLit.vedic > 0 && saturnLit.places > 0, JSON.stringify(saturnLit));

  await page.click('[data-chord-body="neptune"]');
  const neptuneGap = await page.locator('[data-role="plate-gap"][data-system="vedic"]:not(.hidden)').textContent().catch(() => '');
  check(`[${vp.width}] /compare Chord Neptune shows Vedic outer-planet gap line`,
    /Jyotish does not use outer planets/i.test(neptuneGap || ''), String(neptuneGap));
  // Back to Saturn (the strip toggles), which the Vedic square does draw
  await page.click('[data-chord-body="saturn"]');
  const saturnGapsHidden = await page.locator('[data-role="plate-gap"][data-system="vedic"]:not(.hidden)').count();
  check(`[${vp.width}] /compare gap line clears when the plate lights again`, saturnGapsHidden === 0);
  const notationsVisible = await page.locator('[data-role="chord-notations"]:not(.hidden)').count();
  check(`[${vp.width}] /compare Chord shows the Tracing readout`, notationsVisible === 1);

  await page.click('[data-action="chord-prompt-card"]');
  await page.waitForSelector('[data-modal="prompt-card"]');
  const chordTokens = Number(await page.locator('[data-role="token-count"]').getAttribute('data-tokens'));
  const chordPreview = await page.locator('[data-role="prompt-card-preview"]').textContent();
  check(`[${vp.width}] /compare Chord Prompt Card with meanings <= ${CARD_TOKEN_LIMIT_WITH_MEANINGS.chord} tokens`,
    chordTokens > 0 && chordTokens <= CARD_TOKEN_LIMIT_WITH_MEANINGS.chord && /No meanings from memory/.test(chordPreview || '') && !/Could not build/.test(chordPreview || '') && /saturn/i.test(chordPreview || ''),
    `tokens=${chordTokens}, preview=${(chordPreview || '').slice(0, 80)}`);
  await page.keyboard.press('Escape');

  // Export → Copy for AI on /compare builds the chapter Prompt Card
  await page.click('[data-action="export-menu"]');
  await page.click('[data-export="prompt-card"]');
  await page.waitForSelector('[data-modal="prompt-card"]');
  const chapterTokens = Number(await page.locator('[data-role="token-count"]').getAttribute('data-tokens'));
  const chapterPreview = await page.locator('[data-role="prompt-card-preview"]').textContent();
  check(`[${vp.width}] /compare Chapter Prompt Card builds and is <= 450 tokens`,
    chapterTokens > 0 && chapterTokens <= 450 && !/Could not build/.test(chapterPreview || '') && (chapterPreview || '').length > 200,
    `tokens=${chapterTokens}, preview=${(chapterPreview || '').slice(0, 80)}`);
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-modal="prompt-card"]', { state: 'detached' });

  // Why evidence drawer on /compare: lights the active chapter across plates and names the gaps
  await page.click('[data-action="why-seeing-this"]');
  await page.waitForSelector('[data-drawer="why"]');
  const whyLitByPlate = await page.$$eval('figure[data-system]', (figs) =>
    Object.fromEntries(figs.map((f) => [f.dataset.system, f.querySelectorAll('.is-lit').length]))
  );
  check(`[${vp.width}] /compare Why drawer lights the Planetary Chord on at least two plates`,
    Object.values(whyLitByPlate).filter((n) => n > 0).length >= 2, JSON.stringify(whyLitByPlate));
  const whyGaps = await page.evaluate(() => {
    const zero = [...document.querySelectorAll('figure[data-system]')].filter((f) => !f.querySelector('.is-lit')).map((f) => f.dataset.system);
    const notes = Object.fromEntries([...document.querySelectorAll('[data-role="plate-gap"]:not(.hidden)')].map((n) => [n.dataset.system, n.textContent]));
    const listed = [...document.querySelectorAll('[data-role="chord-gaps"] li')].map((li) => li.textContent);
    return { zero, notes, listed };
  });
  check(`[${vp.width}] /compare Why: a gap line for each plate with 0 lit elements (drawer + plate)`,
    whyGaps.zero.every((sys) => whyGaps.notes[sys]) && whyGaps.listed.length === whyGaps.zero.length && Object.keys(whyGaps.notes).length === whyGaps.zero.length,
    JSON.stringify(whyGaps));
  if (vp.width <= 640) {
    await page.waitForTimeout(700); // the sheet's smooth scroll to the lit plate
    const sheet = await page.evaluate(() => {
      const panel = document.querySelector('[data-drawer="why"] .drawer-panel').getBoundingClientRect();
      const litAbove = [...document.querySelectorAll('[data-plate-card] .is-lit')].some((n) => {
        const r = n.getBoundingClientRect();
        return r.height > 0 && r.top >= 0 && r.bottom <= panel.top;
      });
      return { top: Math.round(panel.top), height: Math.round(panel.height), litAbove, handleHeight: Math.round(document.querySelector('[data-action="why-sheet-handle"]')?.getBoundingClientRect().height || 0) };
    });
    check(`[${vp.width}] /compare Why drawer is a half-height bottom sheet (<= 54vh) with lit plates visible above it and 44px handle`,
      sheet.height <= Math.ceil(vp.height * 0.54) + 1 && sheet.top >= vp.height * 0.45 && sheet.litAbove && sheet.handleHeight >= 44, JSON.stringify(sheet));
  }
  const whyText = await page.evaluate(() => {
    const d = document.querySelector('[data-drawer="why"]');
    const ev = d.querySelector('[data-role="why-evidence"]');
    return { lead: d.querySelector('[data-role="why-lead"]')?.textContent || '', text: d.innerText, evidenceClosed: Boolean(ev && !ev.open) };
  });
  check(`[${vp.width}] /compare Why sheet leads with a plain sentence, hides ids in a closed disclosure, shows no raw ISO date`,
    whyText.lead.length > 20 && /\.$/.test(whyText.lead) && whyText.evidenceClosed && !ISO_DATE_RE.test(whyText.text) && !/Score:|ch:transit/.test(whyText.text),
    `${whyText.lead} | ${(whyText.text.match(ISO_DATE_RE) || [''])[0]}`);
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-drawer="why"]', { state: 'detached' });

  // One quiet factual timing line under the plate (never a hero above it), human dates only
  const exactTiming = await page.locator('[data-role="subtle-timing-line"]').textContent();
  check(`[${vp.width}] Exact sample: subtle timing line names the active transit with a human date`,
    /^Active transit: .+ · exact \w{3} \d{1,2}, \d{4}$/.test(exactTiming || '') && !ISO_DATE_RE.test(exactTiming || ''), String(exactTiming));

  await page.goto(`${baseUrl}/?new=1`, { waitUntil: 'networkidle' });
  await page.click('[data-role="sample-disclosure"] summary');
  await page.click('[data-sample-id="sample-quiet-nyc"]');
  await page.waitForSelector('[data-view="compare"]');
  // The date comes from a longer scan that runs after the plates have painted.
  await page.waitForFunction(() => /next chapter/.test(document.querySelector('[data-role="subtle-timing-line"]')?.textContent || ''), null, { timeout: 10_000 }).catch(() => {});
  const quietTiming = await page.locator('[data-role="subtle-timing-line"]').textContent();
  check(`[${vp.width}] Quiet Sky sample: timing line says quiet and dates the next chapter`,
    /Quiet sky today · next chapter \w{3} \d{1,2}, \d{4}/.test(quietTiming || ''), String(quietTiming));

  // 6. Unknown-time & Approximate-time uncertainty honesty
  await page.goto(`${baseUrl}/?new=1`, { waitUntil: 'networkidle' });
  await page.click('[data-role="sample-disclosure"] summary');
  await page.click('[data-sample-id="sample-unknown-mumbai"]');
  await page.waitForSelector('[data-view="compare"]');
  const unknownReveal = await page.locator('[data-role="plate-grid"]').innerText();
  check(`[${vp.width}] Unknown time on All Systems: says what is missing, never "12:00", no rising sign or map line`,
    /Rising sign needs a birth time/.test(unknownReveal) && /Lines need a birth time/.test(unknownReveal)
      && !/12:00|\brising\b|Nearest line/.test(unknownReveal), unknownReveal.slice(0, 400));
  await page.goto(`${baseUrl}/human-design`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="chart"][data-system="hd"]');
  const unknownIdBarText = await page.locator('[data-role="identity-bar"]').innerText();
  const unknownHdFacts = await page.locator('[data-role="base-facts"]').innerText();
  check(`[${vp.width}] Unknown-time /human-design splits time-sensitive centers into "Varies by time" and deduplicates "Time unknown"`,
    /Varies by time/i.test(unknownHdFacts)
      && !/Undefined[^\n]*Sacral/i.test(unknownHdFacts)
      && (unknownIdBarText.match(/Time unknown/gi) || []).length === 1,
    `idBar=${unknownIdBarText.slice(0, 120)} | facts=${unknownHdFacts.slice(0, 200)}`);
  await page.goto(`${baseUrl}/astrocartography`, { waitUntil: 'networkidle' });
  const uncCount = await page.locator('[data-role="uncertainty-banner"]').count();
  const acgText = await page.locator('[data-view="chart"]').innerText();
  check(`[${vp.width}] Unknown-time chart shows uncertainty banner and omits Astrocartography lines`,
    uncCount === 1 && /Needs birth time/i.test(acgText), acgText.slice(0, 180));

  await page.goto(`${baseUrl}/?new=1`, { waitUntil: 'networkidle' });
  await page.fill('#bf-date', '1992-10-10');
  await page.fill('#bf-name', 'Kit Cofounder');
  await page.click('[data-certainty="approximate"]');
  await page.fill('#bf-win-start', '09:00');
  await page.fill('#bf-win-end', '12:00');
  await page.fill('#bf-place', 'Denver');
  await page.waitForSelector('.place-option');
  await page.press('#bf-place', 'Enter');
  await page.click('[data-action="submit-birth"]');
  await page.waitForSelector('[data-view="compare"]');
  await page.goto(`${baseUrl}/astrology`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="chart"][data-system="tropical"]');
  const alts = await page.locator('[data-role="uncertainty-alternatives"]').innerText().catch(() => '');
  check(`[${vp.width}] Approximate time on /astrology lists Ascendant alternatives inline`,
    /Ascendant: \w+ or \w+/.test(alts), alts.slice(0, 200));

  // 7. Timing ±366-day Time Travel scrubber
  await page.goto(`${baseUrl}/people`, { waitUntil: 'networkidle' });
  await page.click('[data-person-id="sample-exact-tromso"] >> text=View Chart');
  await page.waitForSelector('[data-view="chart"]');
  // Timing opens on the lens of the chart system last viewed (Astrocartography has none: All)
  const lensFor = { '/astrology': 'astrology', '/human-design': 'hd', '/gene-keys': 'gene-keys', '/vedic': 'vedic', '/astrocartography': 'all' };
  const lensSeen = {};
  for (const path of Object.keys(lensFor)) {
    await page.goto(`${baseUrl}${path}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-view="chart"]');
    await page.evaluate(() => document.querySelector('a[href="/timing"]').click());
    await page.waitForSelector('[data-role="timing-lens-panel"]');
    lensSeen[path] = await page.$eval('[data-role="timing-lens-panel"]', (n) => n.dataset.timingLens);
  }
  check(`[${vp.width}] Timing opens on the lens of the last chart system viewed`,
    Object.entries(lensFor).every(([path, lens]) => lensSeen[path] === lens), JSON.stringify(lensSeen));
  await page.goto(`${baseUrl}/timing?system=all`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="timing"]');
  const timingHeight = await page.evaluate(() => document.documentElement.scrollHeight);
  if (vp.width >= 1024) {
    check(`[${vp.width}] Timing default height < 4,000 px (measured ${timingHeight}px vs old 17,104px)`, timingHeight < 4000, `height=${timingHeight}px`);
  }
  // Timing says which systems it reads, on the page and on each section
  const timingSystems = await page.evaluate(() => ({
    scope: document.querySelector('[data-role="timing-scope"]')?.textContent || '',
    western: document.querySelectorAll('[data-view="timing"] [data-system-badge="western"]').length,
    sky: document.querySelector('[data-role="timing-sky-summary"] h2')?.textContent || '',
    vedic: document.querySelector('[data-role="vedic-disclosure"] > summary')?.textContent || '',
    vedicOpen: Boolean(document.querySelector('[data-role="vedic-disclosure"]')?.open),
    vedicOnRuler: document.querySelectorAll('[data-role="timing-ruler-host"] [data-detail="era:mahadasha"], [data-role="timing-ruler-host"] .tl-era-label').length
  }));
  check(`[${vp.width}] Timing All lens names its systems; HD & Gene Keys sky bar on top; Vedic tucked below, off the ruler`,
    /Western/.test(timingSystems.scope) && /Vedic/.test(timingSystems.scope) && /Human Design/.test(timingSystems.scope) && /Gene Keys/.test(timingSystems.scope)
      && timingSystems.western >= 1 && /Human Design & Gene Keys Sky/.test(timingSystems.sky)
      && /Vedic · Vimshottari Dasha/.test(timingSystems.vedic) && !timingSystems.vedicOpen && timingSystems.vedicOnRuler === 0,
    JSON.stringify(timingSystems));
  {
    const emptyCtx = await browser.newContext({ viewport: vp });
    const emptyPage = await emptyCtx.newPage();
    await emptyPage.goto(`${baseUrl}/timing`, { waitUntil: 'networkidle' });
    const emptyScope = await emptyPage.locator('[data-role="timing-scope"]').textContent().catch(() => '');
    check(`[${vp.width}] Empty Timing (no chart yet) names its four lenses`,
      ['Astrology', 'Human Design', 'Gene Keys', 'Vedic'].every((w) => (emptyScope || '').includes(w)), String(emptyScope));
    await emptyCtx.close();
  }
  const icsHref = await page.locator('[data-action="timing-ics"]').getAttribute('href');
  const icsRes = icsHref ? await fetch(`${baseUrl}${icsHref}`) : null;
  const icsBody = icsRes && icsRes.ok ? await icsRes.text() : '';
  check(`[${vp.width}] Timing header wires working /api/timing.ics calendar feed`,
    Boolean(icsHref && /\/api\/timing\.ics\?/.test(icsHref) && icsRes?.ok && /BEGIN:VCALENDAR/.test(icsBody)),
    `href=${icsHref}, status=${icsRes?.status}`);
  const initialFilterPrimary = await page.locator('[data-filter-phase="active-upcoming"].btn-primary').count();
  check(`[${vp.width}] Timing initial active filter highlights with btn-primary`, initialFilterPrimary === 1);
  const beforeDate = await page.locator('[data-role="scrub-date-readout"]').textContent();
  await page.click('[data-jump-days="90"]');
  const afterDate = await page.locator('[data-role="scrub-date-readout"]').textContent();
  check(`[${vp.width}] Timing +3m jump updates date live`,
    Boolean(beforeDate && afterDate && beforeDate !== afterDate), `${beforeDate} -> ${afterDate}`);
  await auditPageState(page, 'Timing view', vp.width, { forbidSalesChrome: true });
  // After the audit: Playwright's screenshot leaves an empty style attribute on focused inputs.
  await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-07-timing.png`), fullPage: false, caret: 'initial' });
  const timingText = await page.evaluate(() => {
    const view = document.querySelector('[data-view="timing"]').cloneNode(true);
    view.querySelectorAll('details > :not(summary), input').forEach((n) => n.remove());
    return { text: view.textContent, eras: [...document.querySelectorAll('[data-role="era-strip"] strong')].map((n) => n.textContent) };
  });
  check(`[${vp.width}] Timing shows Title-case non-stuttering period names and no raw ISO dates outside disclosures`,
    !ISO_DATE_RE.test(timingText.text)
      && timingText.eras.every((t) => /^[A-Z]/.test(t) && !/—\s*.*\b(Mahadasha|Antardasha)\b/i.test(t))
      && timingText.eras.some((t) => /Mahadasha/.test(t)),
    `${JSON.stringify(timingText.eras)} | ${(timingText.text.match(ISO_DATE_RE) || [''])[0]}`);

  // 8. People & 1:1 Bond across all 4 contexts
  await page.goto(`${baseUrl}/people`, { waitUntil: 'networkidle' });
  await auditPageState(page, 'People view', vp.width, { forbidSalesChrome: true });
  const hasBondsLink = await page.locator('[data-action="open-bonds"]').count();
  check(`[${vp.width}] People view provides direct Compare Bonds entry`, hasBondsLink === 1);

  await page.goto(`${baseUrl}/bond`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="bond"]');
  await page.selectOption('[data-control="bond-person-a"]', 'sample-exact-tromso');
  await page.selectOption('[data-control="bond-person-b"]', 'sample-unknown-mumbai');
  const qByCtx = {};
  for (const ctx of ['romantic', 'friend', 'family', 'cofounder']) {
    await page.click(`[data-bond-context="${ctx}"]`);
    qByCtx[ctx] = (await page.locator('[data-role="context-question"]').allTextContents()).join(' | ');
  }
  check(`[${vp.width}] Bond 4 contexts switch reflection questions`, new Set(Object.values(qByCtx)).size >= 3);
  await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-08-bond.png`), fullPage: false });
  const bondUncText = await page.locator('[data-role="bond-uncertainty"]').textContent().catch(() => '');
  check(`[${vp.width}] Bond states whose birth-time uncertainty limits it, in plain words`,
    /Sam Deshmukh/.test(bondUncText || '') && !/structure\./.test(bondUncText || ''), String(bondUncText).slice(0, 200));
  const bondText = await auditPageState(page, 'Bond view', vp.width, { forbidSalesChrome: true });
  check(`[${vp.width}] Bond has zero compatibility scores, zero raw ch: IDs, and zero stuttering headlines`,
    !BOND_SCORE_FORBIDDEN_RE.test(bondText)
      && !/\bch:[a-z]/i.test(bondText)
      && !/centers defined together\s*—\s*\d+ of 9 centers defined together/i.test(bondText),
    (bondText.match(/\bch:[^\s]+/) || [''])[0]);
  const bondPolish = await page.evaluate(() => {
    const hero = document.querySelector('[data-role="bond-composite-hero"]');
    const fig = hero?.querySelector('.bond-hero-figure')?.getBoundingClientRect();
    const info = hero?.querySelector('.bond-hero-info')?.getBoundingClientRect();
    const cards = ['bond-hd', 'bond-synastry', 'bond-gk', 'bond-vedic']
      .map((r) => Math.round(document.querySelector(`[data-role="${r}"]`)?.getBoundingClientRect().height || 0));
    const badgeTops = [...document.querySelectorAll('.bond-card-head')].map((h) => {
      const head = h.getBoundingClientRect();
      const badge = h.querySelector('.badge')?.getBoundingClientRect();
      return badge ? Math.round(badge.top - head.top) : null;
    });
    return {
      sideBySide: Boolean(fig && info && info.left >= fig.right - 1 && Math.abs(info.top - fig.top) < 40),
      figWidth: Math.round(fig?.width || 0),
      cards,
      badgeTops,
      glyphs: /[☌□]/.test(document.querySelector('[data-view="bond"]')?.innerText || ''),
      primary: document.querySelectorAll('[data-view="bond"] .bond-toolbar .btn-primary').length,
      addPerson: document.querySelectorAll('[data-action="bond-add-person"]').length
    };
  });
  const wide = vp.width >= 900;
  check(`[${vp.width}] Bond polish: hero ${wide ? 'side by side' : 'stacked'}, equal card rows, badges top-right, no glyph squares, one primary action`,
    (wide ? bondPolish.sideBySide && bondPolish.figWidth >= 340 : !bondPolish.sideBySide)
      && (!wide || (Math.abs(bondPolish.cards[0] - bondPolish.cards[1]) <= 1 && Math.abs(bondPolish.cards[2] - bondPolish.cards[3]) <= 1))
      && bondPolish.badgeTops.every((t) => t !== null && t <= 6)
      && !bondPolish.glyphs && bondPolish.primary === 1 && bondPolish.addPerson === 1,
    JSON.stringify(bondPolish));

  // 9. Notebook persistence + Markdown export
  await page.goto(`${baseUrl}/notebook`, { waitUntil: 'networkidle' });
  const noteMarker = `Smoke E2E note ${vp.width}`;
  await page.fill('#nb-body', noteMarker);
  await page.click('[data-action="create-note"]');
  await page.reload({ waitUntil: 'networkidle' });
  const nbText = await page.locator('[data-role="note-list"]').textContent();
  check(`[${vp.width}] Notebook note persists across reload`, Boolean(nbText && nbText.includes(noteMarker)));
  const [nbDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.click('[data-action="export-notes-md"]')
  ]);
  check(`[${vp.width}] Notebook exports Markdown (.md) file`, /\.md$/i.test(nbDownload.suggestedFilename()), nbDownload.suggestedFilename());
  await auditPageState(page, 'Notebook view', vp.width);

  // 10. Print Folio gated when signed out → sign in → 7-page structure
  await page.goto(`${baseUrl}/folio`, { waitUntil: 'networkidle' });
  check(`[${vp.width}] Print Folio gated when signed out`, (await page.locator('[data-role="folio-gate"]').count()) === 1);

  const email = `app-smoke-${vp.width}-${Date.now()}@example.com`;
  await page.goto(`${baseUrl}/settings`, { waitUntil: 'networkidle' });
  await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-09-settings.png`), fullPage: false });
  await page.fill('input[type="email"]', email);
  await page.click('[data-role="sign-in-form"] button[type="submit"]');
  await page.click('[data-role="link-sent"] a:has-text("Finish signing in")');
  await Promise.all([
    page.waitForURL((u) => !u.pathname.startsWith('/auth/'), { timeout: 15_000 }),
    page.click('a:has-text("Sign in to Open Birth Chart")')
  ]);
  await page.waitForLoadState('networkidle');
  await page.waitForFunction(() => document.querySelector('[data-role="account-pill"]')?.textContent !== 'Sign in', null, { timeout: 10_000 });

  // The note written while signed out reaches the server once signed in (open beta = notebookSync)
  let serverNotes = [];
  for (let i = 0; i < 20; i++) {
    serverNotes = await page.evaluate(async () => {
      const r = await fetch('/api/notes', { credentials: 'include' });
      return r.ok ? (await r.json()).notes : [];
    });
    if (serverNotes.some((n) => n.body === noteMarker)) break;
    await page.waitForTimeout(250);
  }
  check(`[${vp.width}] Note written before sign-in syncs to the server after sign-in`,
    serverNotes.some((n) => n.body === noteMarker), `server notes=${serverNotes.length}`);

  // Signed in: the Timing Deep Dive renders the reading body, chips read as words, the counter moves and sticks
  await page.goto(`${baseUrl}/people`, { waitUntil: 'networkidle' });
  await page.click('[data-person-id="sample-exact-tromso"] >> text=View Chart');
  await page.waitForSelector('[data-view="chart"]');
  await page.goto(`${baseUrl}/timing?system=all`, { waitUntil: 'networkidle' });
  // The sheet reads the account when it opens; wait for the account to load, as a person would
  await page.waitForFunction(() => document.querySelector('[data-role="account-pill"]')?.textContent !== 'Sign in', null, { timeout: 15_000 });
  await page.click('[data-role="timing-lead-card"] [data-action="chapter-reading"]');
  await page.waitForSelector('[data-modal="reading-sheet"]');
  await page.waitForFunction(() => /^0 \/ \d+/.test(document.querySelector('[data-role="reading-counter"]')?.textContent || ''));
  const generateBtn = await page.waitForSelector('[data-modal="reading-sheet"] button:has-text("Generate")', { timeout: 20_000 }).catch(() => null);
  if (!generateBtn) console.error(`  reading sheet without Generate: ${(await page.locator('[data-modal="reading-sheet"]').innerText()).slice(0, 400)}`);
  await generateBtn?.click();
  await page.waitForSelector('[data-role="reading-section"]', { timeout: 20_000 }).catch(() => {});
  const signedReading = await page.evaluate(() => ({
    sections: document.querySelectorAll('[data-role="reading-section"]').length,
    paragraphs: document.querySelectorAll('[data-role="reading-section"] p').length,
    chips: document.querySelectorAll('[data-modal="reading-sheet"] .cite-chip[data-calc-id]').length,
    counter: document.querySelector('[data-role="reading-counter"]')?.textContent || '',
    nullText: /(?:^|\n)\s*(?:null|undefined)\s*(?:$|\n)/.test(document.querySelector('[data-modal="reading-sheet"]').innerText)
  }));
  check(`[${vp.width}] Chapter reading renders sections, paragraphs and citation chips`,
    signedReading.sections >= 2 && signedReading.paragraphs >= 2 && signedReading.chips >= 1 && !signedReading.nullText, JSON.stringify(signedReading));
  const chipAudit = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-modal="reading-sheet"] .cite-row')];
    const chips = rows.flatMap((r) => [...r.querySelectorAll('.cite-chip')]);
    return {
      raw: chips.filter((c) => c.textContent === c.dataset.calcId || /^(ch:|natal\.|transit\.)/.test(c.textContent)).map((c) => c.textContent),
      missingId: chips.filter((c) => !c.dataset.calcId || c.dataset.cite !== c.dataset.calcId).length,
      dupes: rows.filter((r) => { const t = [...r.querySelectorAll('.cite-chip')].map((c) => c.textContent); return new Set(t).size !== t.length; }).length,
      sample: chips.slice(0, 4).map((c) => c.textContent)
    };
  });
  check(`[${vp.width}] Chapter reading citation chips show human labels, keep data-calc-id, no repeats within a paragraph`,
    chipAudit.raw.length === 0 && chipAudit.missingId === 0 && chipAudit.dupes === 0 && chipAudit.sample.length > 0, JSON.stringify(chipAudit));
  check(`[${vp.width}] Chapter reading counter updates from the response (0 → 1)`, /^1 \/ \d+/.test(signedReading.counter), signedReading.counter);
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-modal="reading-sheet"]', { state: 'detached' });
  await page.click('[data-role="timing-lead-card"] [data-action="chapter-reading"]');
  await page.waitForFunction(() => /^1 \/ \d+/.test(document.querySelector('[data-role="reading-counter"]')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  const reopened = await page.locator('[data-role="reading-counter"]').textContent();
  check(`[${vp.width}] Reopened Chapter reading sheet shows the month's count (1), not a stale 0`, /^1 \/ \d+/.test(reopened || ''), String(reopened));
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-modal="reading-sheet"]', { state: 'detached' });

  // "Ask AI" in the chart header opens the Ask drawer, which closes on Escape
  await page.goto(`${baseUrl}/human-design`, { waitUntil: 'networkidle' });
  await page.click('[data-action="chart-ask"]');
  await page.waitForSelector('[data-drawer="ask"]');
  await page.keyboard.press('Escape');
  const askGone = await page.waitForSelector('[data-drawer="ask"]', { state: 'detached', timeout: 3000 }).then(() => true, () => false);
  check(`[${vp.width}] Ask drawer opens from the chart and closes on Escape`, askGone);

  // The digest toast says what the server said. A second tab keeps this page's network audit free
  // of the expected 4xx while the server still lacks a "me" chart.
  {
    const side = await context.newPage();
    await side.goto(`${baseUrl}/settings`, { waitUntil: 'networkidle' });
    await side.selectOption('#pref-digest', 'peaks');
    const [digestRes] = await Promise.all([
      side.waitForResponse((r) => r.url().includes('/digest') && r.request().method() === 'POST'),
      side.click('button:has-text("Update digest")')
    ]);
    const body = await digestRes.json().catch(() => ({}));
    await side.waitForSelector('.toast');
    const toast = (await side.locator('.toast').allTextContents()).join(' | ');
    const expected = digestRes.ok() ? /confirmation|queued/i : new RegExp((body.message || 'error').slice(0, 30).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    check(`[${vp.width}] Digest toast reflects the server reply (HTTP ${digestRes.status()})`,
      expected.test(toast) && !/not active on this server/.test(toast), toast);
    await side.close();
  }

  // /timing#chapter=<id> scrolls to that chapter and marks it (the link opens on the All lens)
  await page.goto(`${baseUrl}/timing?system=all`, { waitUntil: 'networkidle' });
  const chapterIdsOnTiming = await page.$$eval('[data-chapter-id]', (els) => els.map((e) => e.dataset.chapterId));
  const deepId = chapterIdsOnTiming[chapterIdsOnTiming.length - 1];
  await page.goto(`${baseUrl}/people`, { waitUntil: 'networkidle' });
  await page.goto(`${baseUrl}/timing#chapter=${encodeURIComponent(deepId)}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.chapter-card.is-focused', { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(800);
  const deep = await page.evaluate((id) => {
    const card = [...document.querySelectorAll('[data-chapter-id]')].find((n) => n.dataset.chapterId === id);
    const r = card?.getBoundingClientRect();
    return { focused: card?.classList.contains('is-focused') || false, inView: Boolean(r && r.top < innerHeight && r.bottom > 0), scrollY: Math.round(scrollY), open: Boolean(card?.querySelector('details[open]')) };
  }, deepId);
  check(`[${vp.width}] Digest deep link #chapter=<id> scrolls to, opens and marks the chapter`,
    deep.focused && deep.inView && deep.open && (chapterIdsOnTiming.length < 3 || deep.scrollY > 0), `${deepId} ${JSON.stringify(deep)}`);

  // Unknown-time Print Folio: no clock time, Places left out
  await page.goto(`${baseUrl}/people`, { waitUntil: 'networkidle' });
  await page.click('[data-person-id="sample-unknown-mumbai"] >> text=View Chart');
  await page.waitForSelector('[data-view="chart"]');
  await page.goto(`${baseUrl}/folio`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.folio-page');
  const unknownFolioText = await page.locator('[data-view="folio-print"]').innerText();
  const coverText = await page.locator('.folio-page').first().innerText();
  check(`[${vp.width}] Unknown-time Print Folio states the unknown time and shows no birth clock time`,
    /unknown/i.test(coverText) && !/\b\d{1,2}:\d{2}\b/.test(coverText) && /needs birth time|left out|unknown/i.test(unknownFolioText),
    coverText.slice(0, 200));

  await page.goto(`${baseUrl}/people`, { waitUntil: 'networkidle' });
  await page.click('[data-person-id="sample-quiet-nyc"] >> text=View Chart');
  await page.waitForSelector('[data-view="chart"]');
  await page.goto(`${baseUrl}/folio`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.folio-page');
  const folioPages = await page.locator('.folio-page').count();
  const folioSvgs = await page.locator('.folio-page svg').count();
  const colophonText = await page.locator('[data-role="folio-colophon"]').textContent();
  const page7Text = await page.locator('[data-folio-page="7"]').innerText();
  check(`[${vp.width}] Print Folio has 7 pages + 5 vector SVGs + colophon + non-past Page 7 chapters`,
    folioPages === 7 && folioSvgs === 5 && /natalengine@1\.8\.2/i.test(colophonText || '')
      && !/whole-sign/.test(colophonText || '')
      && !/Western astrology — In Western astrology/i.test(page7Text),
    `pages=${folioPages}, svgs=${folioSvgs}`);
  await auditPageState(page, 'Print Folio view', vp.width);

  // 11. Calm Optional Support page (/personal) + static pages
  await page.goto(`${baseUrl}/personal`, { waitUntil: 'networkidle' });
  const supportText = await auditPageState(page, 'Support (/personal)', vp.width);
  check(`[${vp.width}] /personal is calm optional Support page (no Open Beta badge, no Anti-Dark-Pattern Pledge)`,
    /Support Open Birth Chart/i.test(supportText)
      && !/Open Beta/i.test(supportText)
      && !/Anti-Dark-Pattern/i.test(supportText),
    supportText.slice(0, 200));

  for (const route of ['/connect', '/settings']) {
    await page.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle' });
    await auditPageState(page, `Route ${route}`, vp.width, { forbidSalesChrome: true });
  }
  for (const route of ['/method', '/privacy']) {
    await page.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle' });
    await auditPageState(page, `Route ${route}`, vp.width);
  }
  const engineLink = page.locator('.site-footer a[href="https://natalengine.com"]');
  check(`[${vp.width}] Footer credits natalengine, in a new tab without opener`,
    await engineLink.isVisible() && /\bnoopener\b/.test(await engineLink.getAttribute('rel')) && await engineLink.getAttribute('target') === '_blank');

  // Sample → all five plates painted under 1,500 ms with a 4× slower CPU (10 runs, phone only)
  if (vp.width <= 640) {
    const cdp = await context.newCDPSession(page);
    const times = [];
    for (let i = 0; i < 10; i++) {
      await page.goto(`${baseUrl}/?new=1`, { waitUntil: 'networkidle' });
      // A person reads the page for a moment before choosing; the entry view warms the engine
      // in that idle time (entry.js warmEngineWhenIdle).
      await page.click('[data-role="sample-disclosure"] summary');
      await page.waitForTimeout(1500);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      times.push(await page.evaluate(() => new Promise((resolve) => {
        const t0 = performance.now();
        const done = () => requestAnimationFrame(() => resolve(Math.round(performance.now() - t0)));
        const obs = new MutationObserver(() => {
          if (document.querySelectorAll('[data-view="compare"] figure[data-system] svg').length === 5) { obs.disconnect(); done(); }
        });
        obs.observe(document.body, { childList: true, subtree: true });
        document.querySelector('[data-sample-id="sample-exact-tromso"]').click();
      })));
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      await page.waitForSelector('[data-view="compare"]');
    }
    const sorted = [...times].sort((a, b) => a - b);
    const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1];
    check(`[${vp.width}] 4× CPU: sample → five plates painted, p95 < 1,500 ms (10 runs)`, p95 < 1500, `ms=${JSON.stringify(times)} p95=${p95}`);
  }

  check(`[${vp.width}] Zero browser console errors / CSP violations`, consoleErrors.length === 0, consoleErrors.join(' | '));
  check(`[${vp.width}] Zero uncaught page errors`, pageErrors.length === 0, pageErrors.join(' | '));
  check(`[${vp.width}] Zero failed network requests`, failedRequests.length === 0, failedRequests.join(' | '));

  await context.close();
}

const persistDir = mkdtempSync(join(tmpdir(), 'natal-app-e2e-'));
let child = null;
let browser = null;

try {
  if (!existsSync(join(APP_DIST, 'index.html'))) {
    throw new Error('app/dist/index.html is missing — run `npm run build` first.');
  }

  // SMOKE_BASE_URL reuses a wrangler dev already running with LOCAL_TEST_MODE (faster on a busy machine);
  // otherwise this script starts its own on a fresh local D1.
  let baseUrl = process.env.SMOKE_BASE_URL || null;
  if (!baseUrl) {
    execFileSync(
      'npx',
      ['wrangler', 'd1', 'migrations', 'apply', 'natal-staging', '--local', '--persist-to', persistDir],
      { cwd: ROOT, env: { ...process.env, CI: 'true', WRANGLER_HIDE_BANNER: 'true' }, stdio: 'pipe' }
    );

    const port = await getFreePort();
    baseUrl = `http://localhost:${port}`;
    const secret = randomBytes(32).toString('hex');
    const logChunks = [];

    child = spawn(
      'npx',
      [
        'wrangler', 'dev',
        '--local',
        '--ip', '127.0.0.1',
        '--port', String(port),
        '--local-upstream', `localhost:${port}`,
        '--persist-to', persistDir,
        '--var', `BETTER_AUTH_SECRET:${secret}`,
        '--var', 'LOCAL_TEST_MODE:true'
      ],
      {
        cwd: ROOT,
        env: { ...process.env, WRANGLER_HIDE_BANNER: 'true', CI: 'true' },
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );
    child.stdout.on('data', (d) => logChunks.push(d.toString()));
    child.stderr.on('data', (d) => logChunks.push(d.toString()));

    await waitForHealth(baseUrl, child, logChunks);
  }

  const executablePath = findChromePath();
  browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true
  });

  const widths = (process.env.SMOKE_VIEWPORTS || '1280,390').split(',').map(Number);
  if (widths.includes(1280)) await runViewportSuite(browser, baseUrl, { width: 1280, height: 900 });
  if (widths.includes(390)) await runViewportSuite(browser, baseUrl, { width: 390, height: 844 });
} finally {
  if (browser) await browser.close().catch(() => {});
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 400));
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  rmSync(persistDir, { recursive: true, force: true });
}

console.log(`\nScreenshots written to: ${SHOTS_DIR}`);
console.log(`Summary: ${passed} passed, ${failures} failed.`);
if (failures > 0) process.exit(1);
