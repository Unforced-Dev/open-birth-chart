#!/usr/bin/env node
/**
 * Comprehensive Visual & Interactive Polish E2E Suite (`tests/e2e/visual-polish.mjs`)
 *
 * Boots real built `app/dist/` via `wrangler dev --local` in headless Chromium at:
 *   - 1280×900 (desktop) and 390×844 (phone)
 *   - BOTH Light and Dark mode
 *
 * Exercises and captures high-res screenshots in `$TMPDIR/visual-polish-shots/` of:
 *   1. Fonts & Theme (Inter + Crimson Pro loaded, 0 external requests, light<->dark persistence, print stays light)
 *   2. /human-design (flanking planet columns, canonical centers, Center -> Channel -> Gate -> Back, hover tooltip, Sidereal, unknown-time Sam)
 *   3. /astrology (Tropical wheel, hover aspect-web + tooltip, Planet -> Aspect -> Sign -> House -> Back)
 *   4. /vedic (South & North Indian, D1 <-> D9 toggle, Graha -> Nakshatra -> Rashi -> Dasha -> Back, Vargottama badge)
 *   5. /astrocartography (Pan/zoom +/-/Reset viewBox mutation with 0 [style], 0 "Horizon curve", Line -> Crossing -> City -> Back)
 *   6. /gene-keys (Gene Keys naming, /hexagrams redirect, Codon Rings toggle, Sphere -> Hexagram -> Codon Ring -> Pathway -> Back, 0 Rudd IP leaks)
 *   7. /timing (SVG ruler scrub + 1M-2Y zoom presets, Chapter/Era -> Detail Panel, lazy Today's HD Sky transit Bodygraph, /api/timing.ics 200 text/calendar)
 *   8. /bond (Composite Connection Bodygraph + legend, Gate/Channel/Synastry/Gene Keys/Jyotish Moons/Overlap -> Bond Detail Panel + 4 Context tabs, 0 compatibility scores)
 *
 * Strictly enforces:
 *   - ZERO `[style]` attributes (before, during, and after hover/zoom/scrub/panel)
 *   - ZERO console errors, page errors, CSP violations, or failed network requests
 *   - ZERO horizontal overflow
 *   - ZERO touch targets < 44px on mobile (390×844), including inside Detail Panel
 *   - ZERO sales chrome & ZERO Rudd Gene Keys IP leaks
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
const SHOTS_DIR = join(process.env.TMPDIR || tmpdir(), 'visual-polish-shots');
const WALKTHROUGH_DIR = join(ROOT, 'walkthrough');
const SAVE_WALKTHROUGH = process.argv.includes('--save-walkthrough') || process.env.SAVE_WALKTHROUGH === '1';

mkdirSync(SHOTS_DIR, { recursive: true });

// Gene Keys terms and labels may show, credited; assertNeutralText checks the credit and
// copied prose. These programme names stay out.
const RUDD_FORBIDDEN_RE = /\b(Golden Path|Hologenetic)\b/;
const BOND_SCORE_FORBIDDEN_RE = /\b(Soulmate|Twin Flame|Compatibility Score|\d{1,3}%\s*match|Ashtakoota\s*\d+\s*\/\s*36)\b/i;
const SALES_CHROME_FORBIDDEN_RE = /(\$9\b|\$72\b|\bUpgrade\b|\bOpen Beta\b|\bDeep Dive\b|Zero dark patterns|Anti-Dark-Pattern)/i;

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
  return page.$$eval(
    `${scope} :is(button, select, summary, a.btn, a.system-tab, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]))`,
    (els) => els
      .filter((e) => {
        const r = e.getBoundingClientRect();
        const cs = getComputedStyle(e);
        return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && !e.closest('[hidden]') && !e.closest('.hidden') && r.height < 43.5;
      })
      .map((e) => `${e.tagName.toLowerCase()}.${String(e.className || '').trim().split(/\s+/)[0] || ''}:${(e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 26)}=${Math.round(e.getBoundingClientRect().height)}px`)
  );
}

async function auditInvariants(page, label, vpWidth, { checkMobileTargets = true, scope = 'body' } = {}) {
  const audit = await page.evaluate(() => {
    const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const styled = [...document.querySelectorAll('[style]')];
    const styledWhat = styled.slice(0, 4).map((n) => `${n.tagName.toLowerCase()}.${n.className?.baseVal ?? n.className}[style="${n.getAttribute('style')}"]`).join(' | ');
    const text = document.body.innerText || '';
    return { overflow, inlineStyles: styled.length, styledWhat, text };
  });

  check(`[${vpWidth}] ${label}: zero horizontal overflow`, audit.overflow <= 0, `overflow=${audit.overflow}px`);
  check(`[${vpWidth}] ${label}: zero [style] attributes`, audit.inlineStyles === 0, `count=${audit.inlineStyles} ${audit.styledWhat}`);

  const salesHit = SALES_CHROME_FORBIDDEN_RE.exec(audit.text);
  check(`[${vpWidth}] ${label}: zero sales chrome`, !salesHit, salesHit ? `matched "${salesHit[0]}"` : '');

  const ruddHit = RUDD_FORBIDDEN_RE.exec(audit.text);
  check(`[${vpWidth}] ${label}: zero Rudd IP terms`, !ruddHit, ruddHit ? `matched "${ruddHit[0]}"` : '');

  let neutralErr = null;
  try {
    assertNeutralText(audit.text);
  } catch (e) {
    neutralErr = e.message;
  }
  check(`[${vpWidth}] ${label}: assertNeutralText clean`, !neutralErr, neutralErr || '');

  if (vpWidth <= 640 && checkMobileTargets) {
    const small = await smallTargets(page, scope);
    check(`[${vpWidth}] ${label}: zero touch targets < 44px`, small.length === 0, small.slice(0, 8).join(', '));
  }

  return audit.text;
}

async function auditDetailPanel(page, label, vpWidth) {
  await page.waitForSelector('#detail-panel:not([hidden])');
  // Allow drawer animation & optional editorial fetch to settle briefly
  await page.waitForTimeout(300);

  const info = await page.evaluate(() => {
    const panel = document.querySelector('#detail-panel');
    if (!panel || panel.hidden) return { open: false };
    const title = panel.querySelector('#dp-title')?.textContent?.trim() || '';
    const detailLabel = panel.querySelector('.detail-label')?.textContent?.trim() || '';
    const text = panel.innerText || '';
    const backVisible = !panel.querySelector('.dp-back')?.hidden;
    const isSide = panel.classList.contains('dp-side');
    const isSheet = panel.classList.contains('dp-sheet');
    const bodySideOpen = document.body.classList.contains('dp-side-open');
    const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const rect = panel.getBoundingClientRect();
    const main = document.querySelector('.app-main');
    const mainRect = main?.getBoundingClientRect();
    const mainPadRight = main ? parseFloat(getComputedStyle(main).paddingRight || '0') : 0;
    const mainContentRight = mainRect ? Math.round(mainRect.right - mainPadRight) : 0;
    const panelLeft = Math.round(rect.left);
    const hexHeroTitle = panel.querySelector('.dp-hex-title')?.textContent?.trim() || '';
    const editorialText = panel.querySelector('.dp-editorial-slot')?.innerText || '';
    const coreText = editorialText ? text.replace(editorialText, '') : text;
    const styled = panel.querySelectorAll('[style]').length;
    return {
      open: true, title, detailLabel, text, coreText, backVisible, isSide, isSheet,
      bodySideOpen, overflow, mainContentRight, panelLeft, hexHeroTitle,
      width: Math.round(rect.width), height: Math.round(rect.height), styled
    };
  });

  check(`[${vpWidth}] ${label}: Detail Panel open (${info.detailLabel} / ${info.title})`,
    info.open && info.title.length > 0 && info.styled === 0 && (vpWidth >= 1024 ? info.isSide : info.isSheet),
    JSON.stringify({ ...info, text: info.text?.slice(0, 120) }));

  if (vpWidth >= 1024) {
    check(`[${vpWidth}] ${label}: desktop docked Detail Panel reflows main without overlap or overflow`,
      info.bodySideOpen && info.overflow <= 0 && info.mainContentRight <= info.panelLeft + 2,
      `bodySideOpen=${info.bodySideOpen} overflow=${info.overflow} mainContentRight=${info.mainContentRight} panelLeft=${info.panelLeft}`);
  }

  let neutralErr = null;
  try {
    assertNeutralText(info.text || '');
  } catch (e) {
    neutralErr = e.message;
  }
  const ruddHit = RUDD_FORBIDDEN_RE.exec(info.text || '');
  check(`[${vpWidth}] ${label}: Detail Panel passes assertNeutralText (0 Rudd IP)`, !neutralErr && !ruddHit, neutralErr || ruddHit?.[0] || '');

  if (vpWidth <= 640) {
    const small = await smallTargets(page, '#detail-panel');
    check(`[${vpWidth}] ${label}: Detail Panel touch targets >= 44px`, small.length === 0, small.slice(0, 8).join(', '));
  }

  return info;
}

async function closeDetailIfOpen(page) {
  const isOpen = await page.evaluate(() => {
    const p = document.querySelector('#detail-panel');
    return Boolean(p && !p.hidden);
  });
  if (isOpen) {
    await page.click('#detail-panel .dp-close');
    await page.waitForSelector('#detail-panel[hidden]', { state: 'attached' });
  }
}

async function setThemeMode(page, theme) {
  const current = await page.evaluate(() => document.documentElement.getAttribute('data-theme') || 'light');
  if (current !== theme) {
    await page.click('[data-action="theme-toggle"]');
    await page.waitForFunction((t) => document.documentElement.getAttribute('data-theme') === t, theme);
    await page.waitForTimeout(150);
  }
}

async function loadSampleChart(page, baseUrl, sampleId) {
  await page.goto(`${baseUrl}/?new=1`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="entry"]');
  const detailsOpen = await page.evaluate(() => Boolean(document.querySelector('[data-role="sample-disclosure"]')?.open));
  if (!detailsOpen) {
    await page.click('[data-role="sample-disclosure"] summary');
  }
  await page.click(`[data-sample-id="${sampleId}"]`);
  await page.waitForSelector('[data-view="compare"]');   // a sample opens All Systems
  await page.goto(`${baseUrl}/astrology`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="chart"][data-system="tropical"]');
  await page.waitForTimeout(200);
}

async function runSuite(browser, baseUrl, vp) {
  const tag = `${vp.width}x${vp.height}`;
  const isDesktop = vp.width >= 1024;
  console.log(`\n==================== Viewport ${tag} ====================`);

  const context = await browser.newContext({ viewport: vp, deviceScaleFactor: 2 });
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  const externalRequests = [];

  page.on('console', (m) => {
    if (m.type() === 'error' || /Content Security Policy/i.test(m.text())) {
      consoleErrors.push(m.text());
    }
  });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('request', (req) => {
    const url = req.url();
    if (!url.startsWith(baseUrl) && !url.startsWith('data:') && !url.startsWith('blob:')) {
      externalRequests.push(url);
    }
  });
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

  // =========================================================================
  // 1. Fonts & Theme (Inter + Crimson Pro, 0 external requests, persistence, Print stays light)
  // =========================================================================
  await loadSampleChart(page, baseUrl, 'sample-exact-tromso');

  const fontAudit = await page.evaluate(async () => {
    await document.fonts.ready;
    const loaded = [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/^["']|["']$/g, ''));
    return {
      inter: loaded.some((f) => /^Inter$/i.test(f)),
      crimsonPro: loaded.some((f) => /^Crimson Pro$/i.test(f)),
      loaded: [...new Set(loaded)]
    };
  });
  check(`[${vp.width}] 1. Fonts: Inter & Crimson Pro loaded via document.fonts`, fontAudit.inter && fontAudit.crimsonPro, JSON.stringify(fontAudit));
  check(`[${vp.width}] 1. Fonts: 0 external network requests`, externalRequests.length === 0, externalRequests.join(', '));

  // Toggle light -> dark -> reload persistence -> print stays light
  await setThemeMode(page, 'dark');
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('[data-view="chart"]');
  const persistedDark = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  check(`[${vp.width}] 1. Theme: dark mode persists across reload`, persistedDark === 'dark', `got=${persistedDark}`);

  // Print media stays light even when data-theme="dark"
  await page.emulateMedia({ media: 'print' });
  const printColors = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    return {
      paper: cs.getPropertyValue('--paper').trim(),
      plate: cs.getPropertyValue('--plate').trim(),
      ink: cs.getPropertyValue('--ink').trim()
    };
  });
  await page.emulateMedia({ media: 'screen' });
  check(`[${vp.width}] 1. Theme: print media stays light`,
    /#faf8f4/i.test(printColors.paper) && /#ffffff/i.test(printColors.plate),
    JSON.stringify(printColors));

  // Run all systems in BOTH Light AND Dark!
  for (const theme of ['light', 'dark']) {
    console.log(`\n--- [${tag}] Theme: ${theme.toUpperCase()} ---`);
    await setThemeMode(page, theme);

    // =======================================================================
    // 2. /human-design
    // =======================================================================
    await page.goto(`${baseUrl}/human-design`, { waitUntil: 'networkidle' });
    await page.waitForSelector('svg.bodygraph-svg');
    await page.waitForTimeout(550); // allow top-down reveal animation to settle

    const hdGeo = await page.evaluate(() => {
      const designCol = document.querySelector('.bg-planets-design');
      const persCol = document.querySelector('.bg-planets-personality');
      const designRows = designCol?.querySelectorAll('.bg-planet-row').length || 0;
      const persRows = persCol?.querySelectorAll('.bg-planet-row').length || 0;
      const centers = [...document.querySelectorAll('svg.bodygraph-svg .bg-center')];
      const definedCenters = centers.filter((c) => c.getAttribute('data-defined') === 'true' || /url\(#bg-/.test(c.getAttribute('fill') || ''));
      const dRect = designCol?.getBoundingClientRect();
      const pRect = persCol?.getBoundingClientRect();
      const sRect = document.querySelector('svg.bodygraph-svg')?.getBoundingClientRect();
      return {
        designRows,
        persRows,
        centerCount: centers.length,
        definedCount: definedCenters.length,
        dWidth: Math.round(dRect?.width || 0),
        pWidth: Math.round(pRect?.width || 0),
        sWidth: Math.round(sRect?.width || 0),
        sHeight: Math.round(sRect?.height || 0)
      };
    });
    check(`[${vp.width}/${theme}] 2. HD: flanking Design (${hdGeo.designRows}) & Personality (${hdGeo.persRows}) columns + ${hdGeo.definedCount}/${hdGeo.centerCount} defined centers`,
      hdGeo.designRows === 13 && hdGeo.persRows === 13 && hdGeo.centerCount === 9 && hdGeo.definedCount >= 2 && hdGeo.sWidth > 140,
      JSON.stringify(hdGeo));

    const hdFootnote = await page.locator('[data-role="bg-ts-footnote"]').textContent().catch(() => '');
    check(`[${vp.width}/${theme}] 2. HD: inline * footnote visible when activation has *`,
      /\* (shifts inside birth-time window|near a line boundary)/i.test(hdFootnote || ''), `footnote="${hdFootnote}"`);

    await auditInvariants(page, `HD (${theme})`, vp.width);
    await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-${theme}-01-hd.png`), fullPage: false, caret: 'initial' });

    // Desktop hover tooltip check
    if (isDesktop) {
      const firstGate = page.locator('svg.bodygraph-svg .bg-gate[data-gate]').first();
      await firstGate.hover();
      await page.waitForTimeout(120);
      const ttInfo = await page.evaluate(() => {
        const tt = document.querySelector('.plate-tooltip');
        const dimmed = document.querySelector('svg.bodygraph-svg')?.classList.contains('bg-dimmed') || document.querySelector('svg.bodygraph-svg')?.classList.contains('has-focus');
        const styled = document.querySelectorAll('[style]').length;
        return { visible: Boolean(tt && !tt.hidden), text: tt?.textContent?.trim() || '', dimmed, styled };
      });
      check(`[${vp.width}/${theme}] 2. HD: hover gate shows clamped tooltip + dims chart with 0 [style]`,
        ttInfo.visible && ttInfo.text.length > 0 && ttInfo.dimmed && ttInfo.styled === 0,
        JSON.stringify(ttInfo));
      await page.mouse.move(5, 5);
      await page.waitForTimeout(80);
    }

    // Click Center -> Detail Panel opens + pins center -> Channel chip -> Gate chip -> Back restores
    const centerBtn = page.locator('[data-role="base-facts"] .fact-pill-btn.is-defined[data-center]').first();
    const centerKey = await centerBtn.getAttribute('data-center');
    await centerBtn.click();
    const dpCenter = await auditDetailPanel(page, `HD Center (${theme})`, vp.width);
    check(`[${vp.width}/${theme}] 2. HD: Center label has no duplicate "Center Center"`,
      !/Center\s+Center/i.test(dpCenter.detailLabel || ''), `label="${dpCenter.detailLabel}"`);
    const centerPinned = await page.evaluate((ck) => {
      const el = document.querySelector(`svg.bodygraph-svg .bg-center[data-center="${ck}"]`);
      return Boolean(el?.classList.contains('bg-lit') && el?.classList.contains('bg-selected'));
    }, centerKey);
    check(`[${vp.width}/${theme}] 2. HD: clicking Center pins center "${centerKey}" lit + selected halo on SVG`, centerPinned);

    await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-${theme}-01b-hd-detail.png`), fullPage: false, caret: 'initial' });

    // Click Channel chip inside Detail Panel
    const chLink = page.locator('#detail-panel [data-detail^="channel:"]').first();
    check(`[${vp.width}/${theme}] 2. HD: Center panel has clickable Channel chip`, (await chLink.count()) > 0);
    await chLink.click();
    const dpCh = await auditDetailPanel(page, `HD Channel (${theme})`, vp.width);
    check(`[${vp.width}/${theme}] 2. HD: Channel panel shows Back button`, dpCh.backVisible);

    // Click Gate chip inside Channel Detail Panel
    const gateLink = page.locator('#detail-panel [data-detail^="gate:"]').first();
    check(`[${vp.width}/${theme}] 2. HD: Channel panel has clickable Gate chip`, (await gateLink.count()) > 0);
    await gateLink.click();
    const dpGate = await auditDetailPanel(page, `HD Gate (${theme})`, vp.width);
    check(`[${vp.width}/${theme}] 2. HD: Gate panel opens with Back button`, dpGate.backVisible);

    // Click Back twice -> Channel -> Center restored
    await page.click('#detail-panel .dp-back');
    await page.waitForTimeout(100);
    const back1Title = await page.locator('#detail-panel #dp-title').textContent();
    await page.click('#detail-panel .dp-back');
    await page.waitForTimeout(100);
    const back2Title = await page.locator('#detail-panel #dp-title').textContent();
    check(`[${vp.width}/${theme}] 2. HD: Back stack restores Channel -> Center cleanly`,
      back1Title?.trim() === dpCh.title && back2Title?.trim() === dpCenter.title,
      `back1="${back1Title}" back2="${back2Title}" expected="${dpCh.title}" -> "${dpCenter.title}"`);

    await closeDetailIfOpen(page);

    // Sidereal comparison switch (run in light mode on desktop/mobile)
    if (theme === 'light') {
      const sidSel = page.locator('[data-control="hd-compare"]');
      await sidSel.selectOption('lahiri');
      await page.waitForTimeout(200);
      const hasSidBadge = await page.locator('.badge-sidereal').count();
      check(`[${vp.width}/${theme}] 2. HD: Sidereal comparison switches cleanly with badge`, hasSidBadge > 0);
      await sidSel.selectOption('');
      await page.waitForTimeout(150);
    }

    // =======================================================================
    // 3. /astrology
    // =======================================================================
    await page.goto(`${baseUrl}/astrology`, { waitUntil: 'networkidle' });
    await page.waitForSelector('svg[data-plate="tropical"]');
    await page.waitForTimeout(200);

    await auditInvariants(page, `Astrology (${theme})`, vp.width);

    // astronomical accuracy: Ingrid's Sun trine Moon & Sun conjunct Venus MUST be Applying (App), Chiron spells out Retrograde
    const astroAccuracy = await page.evaluate(() => {
      const chironMotion = document.querySelector('[data-role="astro-planets-table"] [data-rx-cell="chiron"]')?.textContent?.trim() || '';
      const moonRow = document.querySelector('[data-role="astro-aspects-table"] tr[data-aspect-key="sun-trine-moon"], [data-role="astro-aspects-table"] tr[data-aspect-key="moon-trine-sun"]');
      const venusRow = document.querySelector('[data-role="astro-aspects-table"] tr[data-aspect-key="sun-conjunction-venus"], [data-role="astro-aspects-table"] tr[data-aspect-key="venus-conjunction-sun"]');
      return {
        chironMotion,
        sunMoonPhase: moonRow?.querySelector('td:last-child')?.textContent?.trim() || '',
        sunVenusPhase: venusRow?.querySelector('td:last-child')?.textContent?.trim() || ''
      };
    });
    check(`[${vp.width}/${theme}] 3. Astrology: Ingrid Sun trine Moon is Applying (App), Sun conjunct Venus is Applying (App), Chiron Motion is "Retrograde"`,
      astroAccuracy.sunMoonPhase === 'App' && astroAccuracy.sunVenusPhase === 'App' && astroAccuracy.chironMotion === 'Retrograde',
      JSON.stringify(astroAccuracy));

    await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-${theme}-02-astrology.png`), fullPage: false, caret: 'initial' });

    if (isDesktop) {
      const sunNode = page.locator('svg[data-plate="tropical"] [data-body="sun"] .wheel-planet-hit').first();
      await sunNode.hover();
      await page.waitForTimeout(120);
      const astroHover = await page.evaluate(() => {
        const svg = document.querySelector('svg[data-plate="tropical"]');
        const tt = document.querySelector('.plate-tooltip');
        const litChords = svg?.querySelectorAll('.wheel-aspect-chord.is-focused').length || 0;
        const rowLit = document.querySelectorAll('[data-role="astro-planets-table"] tr.row-lit').length;
        return {
          hasFocus: Boolean(svg?.classList.contains('has-focus')),
          ttVisible: Boolean(tt && !tt.hidden),
          litChords,
          rowLit,
          styled: document.querySelectorAll('[style]').length
        };
      });
      check(`[${vp.width}/${theme}] 3. Astrology: hover planet lights aspect web + tooltip + row-lit (0 [style])`,
        astroHover.hasFocus && astroHover.ttVisible && astroHover.rowLit >= 1 && astroHover.styled === 0,
        JSON.stringify(astroHover));
      await page.mouse.move(5, 5);
    }

    // Click Planet -> Aspect -> Sign -> House -> Back
    await page.locator('[data-role="astro-planets-table"] tbody tr[data-detail^="planet:"]').first().click();
    const dpPlanet = await auditDetailPanel(page, `Astrology Planet (${theme})`, vp.width);
    const sunDetailPhases = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#detail-panel .dp-aspect-row')].map((r) => ({
        detail: r.getAttribute('data-detail') || '',
        text: r.textContent?.trim() || ''
      }));
      return rows;
    });
    const moonRowDp = sunDetailPhases.find((r) => /sun-trine-moon|moon-trine-sun/.test(r.detail));
    const venusRowDp = sunDetailPhases.find((r) => /sun-conjunction-venus|venus-conjunction-sun/.test(r.detail));
    check(`[${vp.width}/${theme}] 3. Astrology Sun Detail: Sun trine Moon & Sun conjunct Venus show Applying (never Separating)`,
      Boolean(moonRowDp && /Applying/.test(moonRowDp.text) && !/Separating/.test(moonRowDp.text))
      && Boolean(venusRowDp && /Applying/.test(venusRowDp.text) && !/Separating/.test(venusRowDp.text)),
      JSON.stringify({ moonRowDp, venusRowDp }));
    await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-${theme}-02b-astrology-detail.png`), fullPage: false, caret: 'initial' });

    const aspChip = page.locator('#detail-panel [data-detail^="aspect:"]').first();
    if (await aspChip.count() > 0) {
      await aspChip.click();
      await auditDetailPanel(page, `Astrology Aspect (${theme})`, vp.width);
    }
    const signChip = page.locator('#detail-panel [data-detail^="sign:"]').first();
    if (await signChip.count() > 0) {
      await signChip.click();
      await auditDetailPanel(page, `Astrology Sign (${theme})`, vp.width);
    }
    const houseChip = page.locator('#detail-panel [data-detail^="house:"]').first();
    if (await houseChip.count() > 0) {
      await houseChip.click();
      await auditDetailPanel(page, `Astrology House (${theme})`, vp.width);
    }
    // Pop back to Planet
    while (await page.evaluate(() => !document.querySelector('#detail-panel .dp-back')?.hidden)) {
      await page.click('#detail-panel .dp-back');
      await page.waitForTimeout(80);
    }
    const astroBackRoot = await page.locator('#detail-panel #dp-title').textContent();
    check(`[${vp.width}/${theme}] 3. Astrology: Back stack returns cleanly to Planet`,
      astroBackRoot?.trim() === dpPlanet.title, `got="${astroBackRoot}" expected="${dpPlanet.title}"`);
    await closeDetailIfOpen(page);

    // =======================================================================
    // 4. /vedic
    // =======================================================================
    await page.goto(`${baseUrl}/vedic`, { waitUntil: 'networkidle' });
    await page.waitForSelector('svg[data-plate="vedic"]');
    await page.waitForTimeout(250);

    await auditInvariants(page, `Vedic D1 South (${theme})`, vp.width);
    await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-${theme}-03-vedic-d1.png`), fullPage: false, caret: 'initial' });

    // Switch to D9 (Navamsha) & verify Vargottama badge
    await page.click('[data-control="vedic-division"] [data-division="d9"]');
    await page.waitForTimeout(200);
    const vargottamaCount = await page.locator('.vargottama-pill').count();
    check(`[${vp.width}/${theme}] 4. Vedic: D9 Navamsha toggle active & Vargottama badge visible`, vargottamaCount > 0, `count=${vargottamaCount}`);
    await auditInvariants(page, `Vedic D9 South (${theme})`, vp.width);
    await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-${theme}-03b-vedic-d9.png`), fullPage: false, caret: 'initial' });

    // Switch to North Indian layout
    await page.locator('[data-control="vedic-style"]').selectOption('north');
    await page.waitForTimeout(200);
    const northCells = await page.locator('svg[data-plate="vedic"] .vedic-north-cell').count();
    check(`[${vp.width}/${theme}] 4. Vedic: North Indian diamond renders (${northCells} cells)`, northCells === 12, `cells=${northCells}`);
    await auditInvariants(page, `Vedic D9 North (${theme})`, vp.width);

    // Restore D1 + South Indian for Graha -> Nakshatra -> Rashi -> Dasha -> Back
    await page.locator('[data-control="vedic-style"]').selectOption('south');
    await page.click('[data-control="vedic-division"] [data-division="d1"]');
    await page.waitForTimeout(200);

    await page.locator('[data-role="vedic-graha-table"] tbody tr[data-detail^="graha:"]').first().click();
    const dpGraha = await auditDetailPanel(page, `Vedic Graha (${theme})`, vp.width);
    await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-${theme}-03c-vedic-detail.png`), fullPage: false, caret: 'initial' });

    const nakChip = page.locator('#detail-panel [data-detail^="nakshatra:"]').first();
    if (await nakChip.count() > 0) {
      await nakChip.click();
      await auditDetailPanel(page, `Vedic Nakshatra (${theme})`, vp.width);
      await page.click('#detail-panel .dp-back');
      await page.waitForTimeout(80);
    }
    const rashiChip = page.locator('#detail-panel [data-detail^="rashi:"]').first();
    if (await rashiChip.count() > 0) {
      await rashiChip.click();
      await auditDetailPanel(page, `Vedic Rashi (${theme})`, vp.width);
      await page.click('#detail-panel .dp-back');
      await page.waitForTimeout(80);
    }
    const dashaChip = page.locator('#detail-panel [data-detail^="dasha:"]').first();
    if (await dashaChip.count() > 0) {
      await dashaChip.click();
      await auditDetailPanel(page, `Vedic Dasha (${theme})`, vp.width);
      await page.click('#detail-panel .dp-back');
      await page.waitForTimeout(80);
    }
    const vedicBackRoot = await page.locator('#detail-panel #dp-title').textContent();
    check(`[${vp.width}/${theme}] 4. Vedic: Back stack returns cleanly to Graha`,
      vedicBackRoot?.trim() === dpGraha.title, `got="${vedicBackRoot}" expected="${dpGraha.title}"`);
    await closeDetailIfOpen(page);

    // =======================================================================
    // 5. /astrocartography
    // =======================================================================
    await page.goto(`${baseUrl}/astrocartography`, { waitUntil: 'networkidle' });
    await page.waitForSelector('svg[data-plate="places"]');
    await page.waitForTimeout(200);

    const placesText = await auditInvariants(page, `Astrocartography (${theme})`, vp.width);
    check(`[${vp.width}/${theme}] 5. Places: ZERO "Horizon curve" placeholder cells`,
      !/Horizon curve/i.test(placesText));
    await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-${theme}-04-places.png`), fullPage: false, caret: 'initial' });

    // Pan/zoom + / - / Reset mutates SVG viewBox cleanly with 0 [style]
    const vb0 = await page.locator('svg[data-plate="places"]').getAttribute('viewBox');
    await page.click('[data-pz="in"]');
    await page.waitForTimeout(100);
    const vb1 = await page.locator('svg[data-plate="places"]').getAttribute('viewBox');
    await page.click('[data-pz="out"]');
    await page.waitForTimeout(100);
    await page.click('[data-pz="in"]');
    await page.waitForTimeout(80);
    await page.click('[data-pz="reset"]');
    await page.waitForTimeout(100);
    const vbReset = await page.locator('svg[data-plate="places"]').getAttribute('viewBox');
    const pzStyles = await page.evaluate(() => [...document.querySelectorAll('[style]')].map((n) => `${n.tagName.toLowerCase()}.${n.className?.baseVal ?? n.className}[style="${n.getAttribute('style')}"]`));
    check(`[${vp.width}/${theme}] 5. Places: Pan/zoom +/−/Reset mutates viewBox cleanly (0 [style])`,
      vb0 !== vb1 && vbReset === vb0 && pzStyles.length === 0,
      `vb0="${vb0}" vb1="${vb1}" vbReset="${vbReset}" styles=${pzStyles.length} ${pzStyles.join(' | ')}`);

    // Click Planetary Line -> Crossing -> City -> Back
    await page.locator('[data-role="places-lines-table"] tbody tr[data-detail^="line:"]').first().click();
    const dpLine = await auditDetailPanel(page, `Places Line (${theme})`, vp.width);
    const tipHiddenOnPanel = await page.evaluate(() => {
      const tt = document.querySelector('.plate-tooltip');
      return !tt || tt.hidden;
    });
    check(`[${vp.width}/${theme}] 5. Places: hover tooltip hides when Detail Panel opens`, tipHiddenOnPanel);
    await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-${theme}-04b-places-detail.png`), fullPage: false, caret: 'initial' });

    const crossChip = page.locator('#detail-panel [data-detail^="crossing:"]').first();
    if (await crossChip.count() > 0) {
      await crossChip.click();
      await auditDetailPanel(page, `Places Crossing (${theme})`, vp.width);
      await page.click('#detail-panel .dp-back');
      await page.waitForTimeout(80);
    }
    const cityChip = page.locator('#detail-panel [data-detail^="city:"]').first();
    if (await cityChip.count() > 0) {
      await cityChip.click();
      await auditDetailPanel(page, `Places City (${theme})`, vp.width);
      await page.click('#detail-panel .dp-back');
      await page.waitForTimeout(80);
    }
    const placesBackRoot = await page.locator('#detail-panel #dp-title').textContent();
    check(`[${vp.width}/${theme}] 5. Places: Back stack returns cleanly to Planetary Line`,
      placesBackRoot?.trim() === dpLine.title, `got="${placesBackRoot}" expected="${dpLine.title}"`);
    await closeDetailIfOpen(page);

    // =======================================================================
    // 6. /gene-keys (and /hexagrams redirect)
    // =======================================================================
    if (theme === 'light') {
      await page.goto(`${baseUrl}/hexagrams`, { waitUntil: 'networkidle' });
      await page.waitForSelector('svg[data-plate="gk"]');
      check(`[${vp.width}/${theme}] 6. Gene Keys: /hexagrams redirects cleanly to /gene-keys`,
        new URL(page.url()).pathname === '/gene-keys', `url=${page.url()}`);
    } else {
      await page.goto(`${baseUrl}/gene-keys`, { waitUntil: 'networkidle' });
      await page.waitForSelector('svg[data-plate="gk"]');
    }
    await page.waitForTimeout(200);

    const gkPageInfo = await page.evaluate(() => {
      const tabs = [...document.querySelectorAll('.system-tab')].map((a) => a.textContent.trim());
      const activeTab = document.querySelector('.system-tab.active, .system-tab[aria-current="page"]')?.textContent?.trim() || '';
      const heading = document.querySelector('[data-view="chart"]')?.innerText || '';
      return { tabs, activeTab, hasGeneKeysTab: tabs.includes('Gene Keys'), hasLegacyHexTab: tabs.includes('Hexagrams'), headingSlice: heading.slice(0, 200) };
    });
    check(`[${vp.width}/${theme}] 6. Gene Keys: labeled "Gene Keys" (no "Hexagrams" tab)`,
      gkPageInfo.hasGeneKeysTab && !gkPageInfo.hasLegacyHexTab && gkPageInfo.activeTab === 'Gene Keys',
      JSON.stringify(gkPageInfo));

    await auditInvariants(page, `Gene Keys (${theme})`, vp.width);
    await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-${theme}-05-gene-keys.png`), fullPage: false, caret: 'initial' });

    // Codon Rings toggle
    const codonToggle = page.locator('[data-control="gk-codon-rings"]');
    if (await codonToggle.count() > 0) {
      await codonToggle.click();
      await page.waitForTimeout(150);
      const codonChords = await page.locator('svg[data-plate="gk"] .gk-codon-chord').count();
      check(`[${vp.width}/${theme}] 6. Gene Keys: Codon Rings toggle renders chords (${codonChords})`, codonChords > 0, `chords=${codonChords}`);
    }

    // Click Sphere -> Hexagram -> Codon Ring -> Pathway -> Back (assertNeutralText on EVERY panel!)
    await page.locator('[data-role="gk-positions-table"] tbody tr[data-detail^="sphere:"]').first().click();
    const dpSphere = await auditDetailPanel(page, `Gene Keys Sphere (${theme})`, vp.width);
    check(`[${vp.width}/${theme}] 6. Gene Keys: Sphere Detail card heading uses "Gene Keys · Key" (NEVER "Hexagram ")`,
      /^Gene Keys · Key \d+$/.test(dpSphere.hexHeroTitle || '') && !/\bHexagram\s+\d+/i.test(dpSphere.coreText || ''),
      `hexHeroTitle="${dpSphere.hexHeroTitle}"`);
    await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-${theme}-05b-gene-keys-detail.png`), fullPage: false, caret: 'initial' });

    const hexChip = page.locator('#detail-panel [data-detail^="hexagram:"]').first();
    if (await hexChip.count() > 0) {
      await hexChip.click();
      const dpKey = await auditDetailPanel(page, `Gene Keys Key (${theme})`, vp.width);
      check(`[${vp.width}/${theme}] 6. Gene Keys: Key Detail card heading uses "Gene Keys · Key" (NEVER "Hexagram ")`,
        /^Gene Keys · Key \d+$/.test(dpKey.hexHeroTitle || '') && !/\bHexagram\s+\d+/i.test(dpKey.coreText || ''),
        `hexHeroTitle="${dpKey.hexHeroTitle}"`);
      await page.click('#detail-panel .dp-back');
      await page.waitForTimeout(80);
    }
    const codonChip = page.locator('#detail-panel [data-detail^="codon:"]').first();
    if (await codonChip.count() > 0) {
      await codonChip.click();
      await auditDetailPanel(page, `Gene Keys Codon Ring (${theme})`, vp.width);
      await page.click('#detail-panel .dp-back');
      await page.waitForTimeout(80);
    }
    const pathChip = page.locator('#detail-panel [data-detail^="pathway:"]').first();
    if (await pathChip.count() > 0) {
      await pathChip.click();
      await auditDetailPanel(page, `Gene Keys Pathway (${theme})`, vp.width);
      await page.click('#detail-panel .dp-back');
      await page.waitForTimeout(80);
    }
    const gkBackRoot = await page.locator('#detail-panel #dp-title').textContent();
    check(`[${vp.width}/${theme}] 6. Gene Keys: Back stack returns cleanly to Sphere`,
      gkBackRoot?.trim() === dpSphere.title, `got="${gkBackRoot}" expected="${dpSphere.title}"`);
    await closeDetailIfOpen(page);

    // =======================================================================
    // 7. /timing
    // =======================================================================
    await page.goto(`${baseUrl}/timing?system=all`, { waitUntil: 'networkidle' });
    await page.waitForSelector('svg.tl-svg');
    await page.waitForTimeout(250);
    const allLens = await page.evaluate(() => ({
      lens: document.querySelector('[data-role="timing-lens-panel"]')?.dataset.timingLens,
      tabs: [...document.querySelectorAll('[data-timing-lens-tab]')].map((t) => t.textContent.trim()),
      dashaOnRuler: document.querySelectorAll('svg.tl-svg [data-detail="era:mahadasha"]').length,
      skyBar: Boolean(document.querySelector('[data-role="timing-sky-summary"]')),
      vedicClosed: document.querySelector('[data-role="vedic-disclosure"]')?.open === false
    }));
    check(`[${vp.width}/${theme}] 7. Timing: five lenses in system order; All keeps Vedic off the ruler, sky bar on top, Dasha tucked away`,
      allLens.lens === 'all' && allLens.tabs.join('|') === 'All|Astrology|Human Design|Gene Keys|Vedic'
        && allLens.dashaOnRuler === 0 && allLens.skyBar && allLens.vedicClosed, JSON.stringify(allLens));

    await auditInvariants(page, `Timing (${theme})`, vp.width);
    await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-${theme}-06-timing.png`), fullPage: false, caret: 'initial' });

    // Zoom presets (1M -> 2Y -> 6M)
    for (const preset of ['1m', '2y', '6m']) {
      const btn = page.locator(`[data-tl-preset="${preset}"]`);
      if (await btn.count() > 0) {
        await btn.click();
        await page.waitForTimeout(80);
      }
    }
    const tlPresetActive = await page.locator('[data-tl-preset="6m"].is-active').count();
    check(`[${vp.width}/${theme}] 7. Timing: SVG timeline zoom presets (1M-2Y) switch cleanly`, tlPresetActive === 1);

    // Scrub SVG ruler by clicking off-center
    const beforeDate = await page.locator('[data-role="scrub-date-readout"]').textContent();
    const rulerBox = await page.locator('svg.tl-svg').boundingBox();
    if (rulerBox) {
      await page.mouse.click(rulerBox.x + rulerBox.width * 0.25, rulerBox.y + 12);
      await page.waitForTimeout(150);
    }
    const afterDate = await page.locator('[data-role="scrub-date-readout"]').textContent();
    check(`[${vp.width}/${theme}] 7. Timing: clicking SVG timeline ruler scrubs date`,
      Boolean(afterDate && afterDate !== beforeDate), `before="${beforeDate}" after="${afterDate}"`);

    // Chapter -> Detail Panel (All); then the HD, Gene Keys and Vedic lenses
    const chTrigger = page.locator('[data-role="chapter-timeline"] [data-detail^="chapter:"]').first();
    if (await chTrigger.count() > 0) {
      await chTrigger.click({ timeout: 5000 });
      await auditDetailPanel(page, `Timing Chapter (${theme})`, vp.width);
      await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-${theme}-06b-timing-detail.png`), fullPage: false, caret: 'initial' });
      await closeDetailIfOpen(page);
    }

    // Switching lens keeps the scrubbed date
    const dateBeforeSwitch = await page.locator('[data-role="scrub-date-readout"]').textContent();
    await page.click('[data-timing-lens-tab="hd"]');
    await page.waitForSelector('[data-role="timing-transit-bodygraph"] svg.bodygraph-svg');
    const hdLens = await page.evaluate(() => ({
      url: location.search,
      date: document.querySelector('[data-role="scrub-date-readout"]')?.textContent,
      styled: [...document.querySelectorAll('[style]')].length,
      channels: Boolean(document.querySelector('[data-role="hd-transit-channels"]')),
      gates: document.querySelectorAll('[data-role="hd-planetary-gates"] [data-sky-body]').length,
      shifts: Boolean(document.querySelector('[data-role="hd-gate-shifts"]'))
    }));
    check(`[${vp.width}/${theme}] 7. Timing HD lens: transit Bodygraph open by default, channels, gates, shifts; date kept; 0 [style]`,
      /system=hd/.test(hdLens.url) && hdLens.date === dateBeforeSwitch && hdLens.styled === 0 && hdLens.channels && hdLens.gates >= 13 && hdLens.shifts,
      JSON.stringify(hdLens));
    await auditInvariants(page, `Timing HD lens (${theme})`, vp.width);
    await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-${theme}-06c-timing-hd.png`), fullPage: false, caret: 'initial' });

    await page.click('[data-timing-lens-tab="gene-keys"]');
    await page.waitForSelector('[data-role="gk-pulse"]');
    const gkLens = await page.evaluate(() => ({
      date: document.querySelector('[data-role="scrub-date-readout"]')?.textContent,
      triads: document.querySelectorAll('[data-role="gk-pulse"] [data-role="gk-triad"]').length,
      resonances: Boolean(document.querySelector('[data-role="gk-resonances"]')),
      schedule: document.querySelectorAll('[data-role="gk-schedule"] [data-pulse-start]').length,
      credit: document.querySelector('[data-role="gk-credit"] a')?.getAttribute('href') || ''
    }));
    check(`[${vp.width}/${theme}] 7. Timing Gene Keys lens: Sun/Earth pulse with triads, sphere resonances, 6-pulse schedule, genekeys.com credit`,
      gkLens.date === dateBeforeSwitch && gkLens.triads >= 2 && gkLens.resonances && gkLens.schedule >= 5 && /genekeys\.com/.test(gkLens.credit),
      JSON.stringify(gkLens));
    await auditInvariants(page, `Timing Gene Keys lens (${theme})`, vp.width);
    await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-${theme}-06d-timing-gene-keys.png`), fullPage: false, caret: 'initial' });

    await page.click('[data-timing-lens-tab="vedic"]');
    await page.waitForSelector('[data-role="vedic-dasha-hero"]');
    await auditInvariants(page, `Timing Vedic lens (${theme})`, vp.width);
    await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-${theme}-06e-timing-vedic.png`), fullPage: false, caret: 'initial' });
    const eraTrigger = page.locator('svg.tl-svg [data-detail="era:mahadasha"]').first();
    check(`[${vp.width}/${theme}] 7. Timing Vedic lens: Mahadasha on the ruler`, await eraTrigger.count() > 0);
    if (await eraTrigger.count() > 0) {
      let eraClicked = false;
      try {
        await eraTrigger.click({ timeout: 5000 });
        eraClicked = true;
      } catch (err) {
        check(`[${vp.width}/${theme}] 7. Timing: SVG Mahadasha bar clickable without interception`, false, String(err.message).slice(0, 220));
      }
      if (eraClicked) {
        await auditDetailPanel(page, `Timing Era (${theme})`, vp.width);
        await closeDetailIfOpen(page);
      }
    }
    await page.click('[data-timing-lens-tab="all"]');
    await page.waitForSelector('[data-role="timing-sky-summary"]');

    // Check /api/timing.ics returns HTTP 200 text/calendar (once per viewport)
    if (theme === 'light') {
      const icsHref = await page.locator('[data-action="timing-ics"]').getAttribute('href');
      const icsUrl = new URL(icsHref || '/api/timing.ics', baseUrl).toString();
      const icsRes = await fetch(icsUrl);
      const icsType = icsRes.headers.get('content-type') || '';
      const icsBody = await icsRes.text();
      check(`[${vp.width}/${theme}] 7. Timing: /api/timing.ics returns HTTP 200 text/calendar`,
        icsRes.status === 200 && /text\/calendar/i.test(icsType) && icsBody.includes('BEGIN:VCALENDAR'),
        `status=${icsRes.status} type=${icsType}`);
    }

    // =======================================================================
    // 8. /bond
    // =======================================================================
    await page.goto(`${baseUrl}/bond`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-view="bond"]');
    const loadBondSamples = page.locator('[data-action="load-sample-bond-people"]');
    if (await loadBondSamples.count() > 0) {
      await loadBondSamples.click();
    }
    await page.waitForSelector('[data-role="bond-composite-graph"] svg.bodygraph-svg');
    await page.waitForTimeout(300);

    const bondText = await auditInvariants(page, `Bond (${theme})`, vp.width);
    const bondScoreHit = BOND_SCORE_FORBIDDEN_RE.exec(bondText);
    check(`[${vp.width}/${theme}] 8. Bond: ZERO compatibility scores/percentages`, !bondScoreHit, bondScoreHit?.[0] || '');

    const legendCount = await page.locator('.composite-legend .conn-legend-btn').count();
    check(`[${vp.width}/${theme}] 8. Bond: Composite Connection Bodygraph + 4 legend swatches (A/B/Both/Bridged)`, legendCount === 4, `legend=${legendCount}`);
    await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-${theme}-07-bond.png`), fullPage: false, caret: 'initial' });

    // Click Channel, Synastry, Gene Keys, Jyotish Moons, Overlap -> Bond Detail Panel
    const bondTriggers = [
      { name: 'Gate', sel: '[data-role="bond-composite-graph"] svg.bodygraph-svg .bg-gate[data-detail^="gate:"]' },
      { name: 'Channel', sel: '[data-role="bond-hd"] [data-detail^="channel:"]' },
      { name: 'Synastry', sel: '[data-role="bond-synastry"] [data-detail^="synastry:"]' },
      { name: 'Gene Keys', sel: '[data-role="bond-gk"] [data-detail^="hexagram:"], [data-role="bond-gk"] [data-detail^="codon:"]' },
      { name: 'Jyotish Moons', sel: '[data-role="bond-vedic"][data-detail="vedic-moons:self"]' },
      { name: 'Overlap', sel: '[data-role="relational-timing"] [data-detail^="overlap:"]' }
    ];
    let bondShotSaved = false;
    for (const trig of bondTriggers) {
      const loc = page.locator(trig.sel).first();
      if (await loc.count() > 0) {
        await loc.click();
        const dpBond = await auditDetailPanel(page, `Bond ${trig.name} (${theme})`, vp.width);
        check(`[${vp.width}/${theme}] 8. Bond ${trig.name}: Detail Panel has 0 compatibility scores`,
          !BOND_SCORE_FORBIDDEN_RE.test(dpBond.text || ''));
        if (!bondShotSaved && trig.name === 'Channel') {
          const bondPadLeft = await page.evaluate(() => {
            const td = document.querySelector('.bond-clickable-row.row-lit td:first-child');
            return td ? parseFloat(getComputedStyle(td).paddingLeft || '0') : 0;
          });
          check(`[${vp.width}/${theme}] 8. Bond Channel: highlighted row has >= 10px left padding`, bondPadLeft >= 10, `paddingLeft=${bondPadLeft}px`);
          await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-${theme}-07b-bond-detail.png`), fullPage: false, caret: 'initial' });
          bondShotSaved = true;
        }
        await closeDetailIfOpen(page);
      }
    }

    // Context tabs (Romantic | Friend | Family | Co-founder)
    for (const ctxKey of ['friend', 'family', 'cofounder', 'romantic']) {
      const tab = page.locator(`[data-bond-context="${ctxKey}"]`);
      if (await tab.count() > 0) {
        await tab.click();
        await page.waitForTimeout(80);
      }
    }
    const activeCtx = await page.locator('[data-view="bond"]').getAttribute('data-context');
    check(`[${vp.width}/${theme}] 8. Bond: Context tabs switch cleanly`, activeCtx === 'romantic', `ctx=${activeCtx}`);
  }

  // =========================================================================
  // Unknown-time Sam Deshmukh honesty check on /human-design (Light mode)
  // =========================================================================
  await setThemeMode(page, 'light');
  await loadSampleChart(page, baseUrl, 'sample-unknown-mumbai');
  await page.goto(`${baseUrl}/human-design`, { waitUntil: 'networkidle' });
  await page.waitForSelector('svg.bodygraph-svg');
  await page.waitForTimeout(300);
  const samUncertain = await page.evaluate(() => {
    const hatchedCenters = document.querySelectorAll('svg.bodygraph-svg .bg-center[data-time-sensitive="true"]').length;
    const tsGates = document.querySelectorAll('svg.bodygraph-svg .bg-gate[data-time-sensitive="true"]').length;
    const text = document.body.innerText || '';
    return { hatchedCenters, tsGates, mentionsUnknown: /birth time is unknown|time unknown|varies by time/i.test(text) };
  });
  check(`[${vp.width}] 2b. HD Unknown-time Sam: hatched uncertain centers & time-sensitive gates`,
    samUncertain.hatchedCenters >= 1 && samUncertain.mentionsUnknown,
    JSON.stringify(samUncertain));
  await auditInvariants(page, 'HD Sam Unknown-Time (light)', vp.width);
  await page.screenshot({ path: join(SHOTS_DIR, `${vp.width}-light-08-hd-sam-unknown.png`), fullPage: false, caret: 'initial' });

  // Clean error assertions
  check(`[${vp.width}] Zero browser console errors / CSP violations`, consoleErrors.length === 0, consoleErrors.join(' | '));
  check(`[${vp.width}] Zero uncaught page errors`, pageErrors.length === 0, pageErrors.join(' | '));
  check(`[${vp.width}] Zero failed network requests`, failedRequests.length === 0, failedRequests.join(' | '));

  await context.close();
}

const persistDir = mkdtempSync(join(tmpdir(), 'natal-visual-polish-e2e-'));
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

  const widths = (process.env.SMOKE_VIEWPORTS || '1280,390').split(',').map(Number);
  if (widths.includes(1280)) await runSuite(browser, baseUrl, { width: 1280, height: 900 });
  if (widths.includes(390)) await runSuite(browser, baseUrl, { width: 390, height: 844 });

  if (SAVE_WALKTHROUGH) {
    mkdirSync(WALKTHROUGH_DIR, { recursive: true });
    const showcaseMap = [
      ['1280-dark-01b-hd-detail.png', '01-hd-dark-detail-1280.png'],
      ['1280-light-01-hd.png', '02-hd-light-1280.png'],
      ['1280-light-02b-astrology-detail.png', '03-astrology-detail-1280.png'],
      ['1280-dark-03b-vedic-d9.png', '04-vedic-d9-dark-1280.png'],
      ['1280-light-04b-places-detail.png', '05-places-detail-1280.png'],
      ['1280-dark-05b-gene-keys-detail.png', '06-gene-keys-dark-detail-1280.png'],
      ['1280-light-06-timing.png', '07-timing-ruler-1280.png'],
      ['1280-dark-07b-bond-detail.png', '08-bond-composite-dark-1280.png'],
      ['390-light-01b-hd-detail.png', '09-mobile-hd-sheet-390.png'],
      ['390-dark-07-bond.png', '10-mobile-bond-dark-390.png']
    ];
    for (const [src, dst] of showcaseMap) {
      const fullSrc = join(SHOTS_DIR, src);
      if (existsSync(fullSrc)) {
        copyFileSync(fullSrc, join(WALKTHROUGH_DIR, dst));
      }
    }
    console.log(`\nCurated showcase PNGs copied to: ${WALKTHROUGH_DIR}`);
  }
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
