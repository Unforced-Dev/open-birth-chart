#!/usr/bin/env node
/**
 * Signed-In Print Folio Dark-Screen & `@media print` Light E2E Verification
 * (`tests/e2e/folio-print.mjs`)
 *
 * Runs against real built `app/dist/` + local `wrangler dev --local` with `LOCAL_TEST_MODE=true`
 * in headless Chromium at 1280×900:
 *   1. Signs in via the real `LOCAL_TEST_MODE=true` magic-link flow.
 *   2. Loads Ingrid Solheim (`sample-exact-tromso`) and switches to Dark Mode (`[data-theme="dark"]`).
 *   3. Navigates to `/folio` on screen:
 *      - Verifies 7 pages + 5 vector SVGs + Ingrid Solheim cover + colophon.
 *      - Verifies dark-screen palette (dark body/chrome + crisp light paper sheets + high contrast).
 *      - Verifies zero `[style]` attributes, zero console/page/CSP errors, zero failed requests,
 *        zero `"Hexagrams"` strings, zero Rudd IP leaks, `assertNeutralText` clean.
 *      - Captures `11-folio-dark-screen-1280.png` when `--save-walkthrough` is passed.
 *   4. Switches Chromium to `page.emulateMedia({ media: 'print' })` while STILL in `[data-theme="dark"]`:
 *      - Verifies computed `body` background is light (NOT dark!) and text ink is dark (high contrast!).
 *      - Verifies print chrome (`.site-header`, `.site-footer`, `.folio-print-toolbar`) is hidden.
 *      - Verifies zero `[style]` attributes and zero `"Hexagrams"` strings.
 *      - Captures `12-folio-print-light-1280.png` when `--save-walkthrough` is passed.
 */

import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { assertNeutralText } from '@natal/contract';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const APP_DIST = join(ROOT, 'app', 'dist');
const SHOTS_DIR = join(process.env.TMPDIR || tmpdir(), 'folio-print-shots');
const WALKTHROUGH_DIR = join(ROOT, 'walkthrough');
const SAVE_WALKTHROUGH = process.argv.includes('--save-walkthrough') || process.env.SAVE_WALKTHROUGH === '1';

mkdirSync(SHOTS_DIR, { recursive: true });
if (SAVE_WALKTHROUGH) mkdirSync(WALKTHROUGH_DIR, { recursive: true });

// Gene Keys terms and labels may show, credited; assertNeutralText checks the credit and
// copied prose. These programme names stay out.
const RUDD_FORBIDDEN_RE = /\b(Golden Path|Hologenetic)\b/;

let passed = 0;
let failures = 0;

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

function parseRgb(str) {
  const m = /rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)/.exec(String(str || ''));
  if (!m) return null;
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
}

function relativeLuminance(rgb) {
  if (!rgb) return null;
  const ch = [rgb.r, rgb.g, rgb.b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

function contrastRatio(rgbA, rgbB) {
  const l1 = relativeLuminance(rgbA);
  const l2 = relativeLuminance(rgbB);
  if (l1 == null || l2 == null) return 0;
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

async function saveShot(page, filename) {
  const tmpPath = join(SHOTS_DIR, filename);
  await page.screenshot({ path: tmpPath, fullPage: false });
  if (SAVE_WALKTHROUGH) {
    copyFileSync(tmpPath, join(WALKTHROUGH_DIR, filename));
  }
}

const persistDir = mkdtempSync(join(tmpdir(), 'natal-folio-print-e2e-'));
let child = null;
let browser = null;

try {
  if (!existsSync(join(APP_DIST, 'index.html'))) {
    throw new Error('app/dist/index.html is missing — run `npm run build` first.');
  }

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

  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 2
  });
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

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
    if (r.status() >= 400 && !r.url().includes('favicon')) {
      failedRequests.push(`HTTP ${r.status()} ${r.url()}`);
    }
  });

  // 1. Load Ingrid Solheim sample chart
  await page.goto(`${baseUrl}/?new=1`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="entry"]');
  await page.click('[data-role="sample-disclosure"] summary');
  await page.click('[data-sample-id="sample-exact-tromso"]');
  await page.waitForSelector('[data-view="compare"]');   // a sample opens All Systems
  await page.goto(`${baseUrl}/astrology`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="chart"][data-system="tropical"]');

  // 2. Sign in via LOCAL_TEST_MODE=true magic-link flow
  const email = `folio-print-${Date.now()}@example.com`;
  await page.goto(`${baseUrl}/settings`, { waitUntil: 'networkidle' });
  await page.fill('input[type="email"]', email);
  await page.click('[data-role="sign-in-form"] button[type="submit"]');
  await page.click('[data-role="link-sent"] a:has-text("Finish signing in")');
  await Promise.all([
    page.waitForURL((u) => !u.pathname.startsWith('/auth/'), { timeout: 15_000 }),
    page.click('a:has-text("Sign in to Open Birth Chart")')
  ]);
  await page.waitForLoadState('networkidle');
  await page.waitForFunction(
    () => document.querySelector('[data-role="account-pill"]')?.textContent !== 'Sign in',
    null,
    { timeout: 15_000 }
  );
  const pillText = await page.locator('[data-role="account-pill"]').textContent();
  check('Signed in via LOCAL_TEST_MODE magic link', Boolean(pillText && pillText !== 'Sign in'), String(pillText));

  // Ensure Ingrid Solheim is active
  await page.goto(`${baseUrl}/people`, { waitUntil: 'networkidle' });
  await page.click('[data-person-id="sample-exact-tromso"] >> text=View Chart');
  await page.waitForSelector('[data-view="chart"]');

  // 3. Switch to Dark Mode ([data-theme="dark"])
  const currentTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme') || 'light');
  if (currentTheme !== 'dark') {
    await page.click('[data-action="theme-toggle"]');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark');
  }
  await page.waitForTimeout(150);

  // 4. Navigate to /folio in Dark Mode (screen)
  await page.goto(`${baseUrl}/folio`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.folio-page');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(200);

  const darkScreenAudit = await page.evaluate(() => {
    const theme = document.documentElement.getAttribute('data-theme');
    const pages = document.querySelectorAll('.folio-page').length;
    const svgs = document.querySelectorAll('.folio-page svg').length;
    const coverText = document.querySelector('[data-folio-page="1"]')?.innerText || '';
    const allText = document.body.innerText || '';
    const styled = [...document.querySelectorAll('[style]')];
    const styledWhat = styled.slice(0, 4).map((n) => `${n.tagName.toLowerCase()}[style="${n.getAttribute('style')}"]`).join(' | ');
    const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;

    const bodyCs = getComputedStyle(document.body);
    const toolbar = document.querySelector('.folio-print-toolbar');
    const toolbarCs = toolbar ? getComputedStyle(toolbar) : null;
    const page1 = document.querySelector('.folio-page');
    const page1Cs = page1 ? getComputedStyle(page1) : null;
    const colophon = document.querySelector('[data-role="folio-colophon"]');
    const colophonCs = colophon ? getComputedStyle(colophon) : null;

    return {
      theme,
      pages,
      svgs,
      coverText,
      allText,
      inlineStyles: styled.length,
      styledWhat,
      overflow,
      bodyBg: bodyCs.backgroundColor,
      bodyColor: bodyCs.color,
      toolbarBg: toolbarCs?.backgroundColor || null,
      toolbarColor: toolbarCs?.color || null,
      pageBg: page1Cs?.backgroundColor || null,
      pageColor: page1Cs?.color || null,
      colophonBg: colophonCs?.backgroundColor || null,
      colophonColor: colophonCs?.color || null
    };
  });

  check('[Dark Screen] [data-theme="dark"] active on /folio', darkScreenAudit.theme === 'dark', String(darkScreenAudit.theme));
  check('[Dark Screen] Ingrid Solheim 7-page Folio + 5 vector SVGs rendered',
    darkScreenAudit.pages === 7 && darkScreenAudit.svgs === 5 && /Ingrid Solheim/.test(darkScreenAudit.coverText),
    `pages=${darkScreenAudit.pages} svgs=${darkScreenAudit.svgs}`);

  const darkBodyBg = parseRgb(darkScreenAudit.bodyBg);
  const darkBodyFg = parseRgb(darkScreenAudit.bodyColor);
  const darkToolbarBg = parseRgb(darkScreenAudit.toolbarBg);
  const darkToolbarFg = parseRgb(darkScreenAudit.toolbarColor);
  const darkPageBg = parseRgb(darkScreenAudit.pageBg);
  const darkPageFg = parseRgb(darkScreenAudit.pageColor);
  const darkBodyContrast = contrastRatio(darkBodyBg, darkBodyFg);
  const darkToolbarContrast = contrastRatio(darkToolbarBg, darkToolbarFg);
  const darkPageContrast = contrastRatio(darkPageBg, darkPageFg);

  check('[Dark Screen] Readable dark-screen chrome (dark body/toolbar + high contrast >= 4.5:1)',
    darkBodyBg && darkBodyBg.r < 40 && darkBodyBg.g < 40 && darkBodyBg.b < 40
      && darkBodyContrast >= 4.5
      && darkToolbarBg && darkToolbarBg.r < 50 && darkToolbarContrast >= 4.5,
    JSON.stringify({
      bodyBg: darkScreenAudit.bodyBg,
      bodyColor: darkScreenAudit.bodyColor,
      darkBodyContrast: Number(darkBodyContrast.toFixed(2)),
      toolbarBg: darkScreenAudit.toolbarBg,
      toolbarColor: darkScreenAudit.toolbarColor,
      darkToolbarContrast: Number(darkToolbarContrast.toFixed(2))
    }));

  check('[Dark Screen] Folio sheets remain crisp high-contrast preview paper',
    darkPageBg && darkPageBg.r > 240 && darkPageBg.g > 240 && darkPageBg.b > 240
      && darkPageFg && darkPageFg.r < 50 && darkPageContrast >= 10,
    JSON.stringify({
      pageBg: darkScreenAudit.pageBg,
      pageColor: darkScreenAudit.pageColor,
      darkPageContrast: Number(darkPageContrast.toFixed(2))
    }));

  check('[Dark Screen] Zero [style] attributes in DOM', darkScreenAudit.inlineStyles === 0, darkScreenAudit.styledWhat);
  check('[Dark Screen] Zero horizontal overflow', darkScreenAudit.overflow <= 0, `overflow=${darkScreenAudit.overflow}px`);
  check('[Dark Screen] Zero "Hexagrams" strings', !/\bHexagrams\b/i.test(darkScreenAudit.allText));
  check('[Dark Screen] Zero Rudd IP terms', !RUDD_FORBIDDEN_RE.test(darkScreenAudit.allText));
  let neutralErr = null;
  try { assertNeutralText(darkScreenAudit.allText); } catch (e) { neutralErr = e.message; }
  check('[Dark Screen] Passes assertNeutralText', !neutralErr, neutralErr || '');

  await saveShot(page, '11-folio-dark-screen-1280.png');

  // 5. Switch to `@media print` while STILL in `[data-theme="dark"]`
  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(200);

  const printAudit = await page.evaluate(() => {
    const theme = document.documentElement.getAttribute('data-theme');
    const styled = [...document.querySelectorAll('[style]')];
    const styledWhat = styled.slice(0, 4).map((n) => `${n.tagName.toLowerCase()}[style="${n.getAttribute('style')}"]`).join(' | ');
    const allText = document.body.innerText || '';

    const bodyCs = getComputedStyle(document.body);
    const pageEls = [...document.querySelectorAll('.folio-page')];
    const page1 = pageEls[0] || null;
    const page1Cs = page1 ? getComputedStyle(page1) : null;
    const headerDisplay = document.querySelector('.site-header') ? getComputedStyle(document.querySelector('.site-header')).display : 'none';
    const footerDisplay = document.querySelector('.site-footer') ? getComputedStyle(document.querySelector('.site-footer')).display : 'none';
    const toolbarDisplay = document.querySelector('.folio-print-toolbar') ? getComputedStyle(document.querySelector('.folio-print-toolbar')).display : 'none';

    const pageAudits = pageEls.map((el) => {
      const cs = getComputedStyle(el);
      const num = Number(el.getAttribute('data-folio-page') || 0);
      const svg = el.querySelector('.folio-page-plate svg');
      const svgRect = svg ? svg.getBoundingClientRect() : null;
      const svgPrimitives = svg ? svg.querySelectorAll('path, circle, rect, line, polygon, polyline, text').length : 0;
      return {
        num,
        bg: cs.backgroundColor,
        color: cs.color,
        paddingTop: parseFloat(cs.paddingTop) || 0,
        paddingRight: parseFloat(cs.paddingRight) || 0,
        paddingBottom: parseFloat(cs.paddingBottom) || 0,
        paddingLeft: parseFloat(cs.paddingLeft) || 0,
        text: el.innerText || '',
        hasSvg: Boolean(svg),
        svgPlate: svg?.getAttribute('data-plate') || null,
        svgTheme: svg?.getAttribute('data-theme') || null,
        svgWidth: svgRect ? Math.round(svgRect.width) : 0,
        svgHeight: svgRect ? Math.round(svgRect.height) : 0,
        svgPrimitives
      };
    });

    return {
      theme,
      inlineStyles: styled.length,
      styledWhat,
      allText,
      bodyBg: bodyCs.backgroundColor,
      bodyColor: bodyCs.color,
      pageBg: page1Cs?.backgroundColor || null,
      pageColor: page1Cs?.color || null,
      headerDisplay,
      footerDisplay,
      toolbarDisplay,
      pageAudits
    };
  });

  const printBodyBg = parseRgb(printAudit.bodyBg);
  const printBodyFg = parseRgb(printAudit.bodyColor);
  const printPageBg = parseRgb(printAudit.pageBg);
  const printPageFg = parseRgb(printAudit.pageColor);
  const printBodyContrast = contrastRatio(printBodyBg, printBodyFg);
  const printPageContrast = contrastRatio(printPageBg, printPageFg);

  check('[@media print] Still in [data-theme="dark"] when print media emulated',
    printAudit.theme === 'dark', String(printAudit.theme));
  check('[@media print] Computed body background is light (NOT dark) and text ink is dark (high print contrast)',
    printBodyBg && printBodyBg.r > 235 && printBodyBg.g > 235 && printBodyBg.b > 235
      && printBodyFg && printBodyFg.r < 50 && printBodyFg.g < 50 && printBodyFg.b < 50
      && printBodyContrast >= 12,
    JSON.stringify({
      bodyBg: printAudit.bodyBg,
      bodyColor: printAudit.bodyColor,
      contrast: Number(printBodyContrast.toFixed(2))
    }));
  check('[@media print] Folio page background is light and ink is dark (contrast >= 12:1)',
    printPageBg && printPageBg.r > 235 && printPageFg && printPageFg.r < 50 && printPageContrast >= 12,
    JSON.stringify({
      pageBg: printAudit.pageBg,
      pageColor: printAudit.pageColor,
      contrast: Number(printPageContrast.toFixed(2))
    }));
  check('[@media print] Screen chrome (.site-header, .site-footer, .folio-print-toolbar) hidden',
    printAudit.headerDisplay === 'none'
      && printAudit.footerDisplay === 'none'
      && printAudit.toolbarDisplay === 'none',
    JSON.stringify({
      header: printAudit.headerDisplay,
      footer: printAudit.footerDisplay,
      toolbar: printAudit.toolbarDisplay
    }));

  // All 7 pages print margin, palette, colophon wording, and 5 vector SVG plate verification
  const expectedPlates = { 2: 'tropical', 3: 'hd', 4: 'gk', 5: 'places', 6: 'vedic' };
  const all7MarginsOk = printAudit.pageAudits.length === 7 && printAudit.pageAudits.every((pa) =>
    pa.paddingTop >= 24 && pa.paddingRight >= 24 && pa.paddingBottom >= 24 && pa.paddingLeft >= 24
  );
  check('[@media print] All 7 .folio-page sheets have clean print margins (>= 24px on all sides)',
    all7MarginsOk,
    JSON.stringify(printAudit.pageAudits.map((pa) => ({
      p: pa.num,
      pad: [pa.paddingTop, pa.paddingRight, pa.paddingBottom, pa.paddingLeft].map((n) => Math.round(n))
    }))));

  const all7LightInkOk = printAudit.pageAudits.length === 7 && printAudit.pageAudits.every((pa) => {
    const bg = parseRgb(pa.bg);
    const fg = parseRgb(pa.color);
    return bg && bg.r > 235 && bg.g > 235 && bg.b > 235
      && fg && fg.r < 50 && fg.g < 50 && fg.b < 50
      && contrastRatio(bg, fg) >= 12;
  });
  check('[@media print] All 7 pages render on light paper with crisp dark ink (contrast >= 12:1)',
    all7LightInkOk,
    JSON.stringify(printAudit.pageAudits.map((pa) => ({ p: pa.num, bg: pa.bg, color: pa.color }))));

  const page1Text = printAudit.pageAudits[0]?.text || '';
  check('[@media print] Colophon uses "Western Astrology: Tropical" (no "Tropical Astrology: Tropical")',
    /Western Astrology:\s*Tropical/.test(page1Text) && !/Tropical Astrology:\s*Tropical/.test(page1Text),
    page1Text.slice(0, 320));

  for (const [pageNumStr, expectedPlate] of Object.entries(expectedPlates)) {
    const num = Number(pageNumStr);
    const pa = printAudit.pageAudits.find((x) => x.num === num);
    check(`[@media print] Page ${num} (${expectedPlate}) vector SVG plate renders with non-zero bbox & light theme`,
      Boolean(pa && pa.hasSvg && pa.svgPlate === expectedPlate && pa.svgWidth >= 200 && pa.svgHeight >= 200 && pa.svgPrimitives > 10 && pa.svgTheme !== 'dark'),
      JSON.stringify(pa ? { num: pa.num, plate: pa.svgPlate, expectedPlate, theme: pa.svgTheme, w: pa.svgWidth, h: pa.svgHeight, prims: pa.svgPrimitives } : null));
  }

  const page7Text = printAudit.pageAudits.find((x) => x.num === 7)?.text || '';
  check('[@media print] Page 7 (Timing & Notebook Summary) has content',
    /Timing & Notebook Summary/i.test(page7Text) && page7Text.trim().length > 60,
    page7Text.slice(0, 180));

  check('[@media print] Zero [style] attributes in DOM', printAudit.inlineStyles === 0, printAudit.styledWhat);
  check('[@media print] Zero "Hexagrams" strings across all 7 pages',
    !/\bHexagrams\b/i.test(printAudit.allText) && printAudit.pageAudits.every((pa) => !/\bHexagrams\b/i.test(pa.text)));
  check('[@media print] Zero Rudd IP terms across all 7 pages',
    !RUDD_FORBIDDEN_RE.test(printAudit.allText));

  await saveShot(page, '12-folio-print-light-1280.png');

  // Scroll cleanly to Page 2 (Plate I · Tropical Astrology) under `@media print` and capture visual verification plate shot
  await page.evaluate(() => {
    const platePage = document.querySelector('[data-folio-page="2"]');
    if (platePage) platePage.scrollIntoView({ block: 'start', behavior: 'instant' });
  });
  await page.waitForTimeout(150);
  const plate2Visible = await page.evaluate(() => {
    const svg = document.querySelector('[data-folio-page="2"] .folio-page-plate svg');
    if (!svg) return null;
    const r = svg.getBoundingClientRect();
    return { top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height) };
  });
  check('[@media print] Page 2 vector SVG plate positioned cleanly in viewport for plate capture',
    Boolean(plate2Visible && plate2Visible.width >= 200 && plate2Visible.height >= 200 && plate2Visible.top >= 0 && plate2Visible.top < 300),
    JSON.stringify(plate2Visible));

  await saveShot(page, '13-folio-print-plates-1280.png');

  check('Zero browser console errors / CSP violations', consoleErrors.length === 0, consoleErrors.join(' | '));
  check('Zero uncaught page errors', pageErrors.length === 0, pageErrors.join(' | '));
  check('Zero failed network requests', failedRequests.length === 0, failedRequests.join(' | '));

  await context.close();
} finally {
  if (browser) await browser.close().catch(() => {});
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 400));
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  rmSync(persistDir, { recursive: true, force: true });
}

console.log(`\nFolio print screenshots written to: ${SHOTS_DIR}${SAVE_WALKTHROUGH ? ` (and ${WALKTHROUGH_DIR})` : ''}`);
console.log(`Summary: ${passed} passed, ${failures} failed.`);
if (failures > 0) process.exit(1);
