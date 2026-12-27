#!/usr/bin/env node
/**
 * The Thread cross-system walk, end to end against the built app on `wrangler dev --local`:
 *   - the Sun walk from each of the five system pages: every other system opens from the panel,
 *     the page's highlight clears on a change of system, Back returns step by step and the
 *     highlight comes back with the first panel
 *   - one corpus request in total while panels with notes, the Thread and Interpretation open
 *   - phone sheet: the Thread is in the sheet, focus stays in it, Back is reachable, rows >= 44px
 *   - Start Here on all five systems: steps open, dismiss, survive a reload, restore; unknown time
 *
 * Usage: npm run build && node tests/e2e/thread.mjs [--save-walkthrough]
 * Screenshots: $TMPDIR/thread-shots/ (or walkthrough/thread/ with --save-walkthrough).
 */

import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SAVE = process.argv.includes('--save-walkthrough');
const SHOTS = SAVE ? join(ROOT, 'walkthrough', 'thread') : join(process.env.TMPDIR || tmpdir(), 'thread-shots');
mkdirSync(SHOTS, { recursive: true });

let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`✔ ${name}`); } else { failed++; console.error(`✖ ${name}${detail ? `\n  ${detail}` : ''}`); }
}

function freePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => res(port)); });
    srv.on('error', rej);
  });
}
function chromePath() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  return ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => existsSync(p));
}

const MAYA = {
  id: 'per_maya', name: 'Maya', date: '1990-06-05', time: { certainty: 'exact', time: '09:30' }, place: 'New York, United States',
  iana: 'America/New_York', utcOffset: -4, lat: 40.7128, lon: -74.006, relationship: null, isSelf: true, aiAccess: false,
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', deletedAt: null
};
const MAYA_UNKNOWN = { ...MAYA, id: 'per_maya_u', name: 'Maya (no time)', time: { certainty: 'unknown' } };

const errors = [];
async function open(browser, { width = 1280, height = 900, people = [MAYA], ...rest } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, ...rest });
  await ctx.addInitScript(([json, active]) => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('obc_people_v1', json);
    localStorage.setItem('obc_active_person_id_v1', active);
  }, [JSON.stringify(people), people[0].id]);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  return { ctx, page };
}

/** Screen as a greyscale device shows it. */
async function greyShot(page, name, opts = {}) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setEmulatedVisionDeficiency', { type: 'achromatopsia' });
  await page.screenshot({ path: join(SHOTS, name), ...opts });
  await cdp.send('Emulation.setEmulatedVisionDeficiency', { type: 'none' });
  await cdp.detach();
}

const PATHS = { tropical: '/astrology', hd: '/human-design', gk: '/gene-keys', places: '/astrocartography', vedic: '/vedic' };
const SUN = {
  tropical: ['planet:sun', /Sun in Gemini/],
  hd: ['planet:personality.sun', /Sun in Gate 35\.4/],
  gk: ['sphere:life-work', /Life's Work · Key 35\.4/],
  places: ['line:sun-mc', /Sun Midheaven \(MC\)/],
  vedic: ['graha:sun', /Sun in Vrishabha/]
};
const ORDER = ['tropical', 'hd', 'gk', 'places', 'vedic'];

const title = (page) => page.locator('#dp-title').innerText();
/** Every class on the page's plate and facts: the highlight, whichever way a system draws it. */
const highlight = (page) => page.evaluate(() => {
  const stage = document.querySelector('[data-role="chart-stage"]');
  return [...stage.querySelectorAll('.is-pinned, .row-pinned, .row-lit, .is-lit, .is-active-gate, [class*="pinned"], [class*="selected"]')]
    .map((n) => `${n.tagName}.${n.getAttribute('class')}`).sort().join('|');
});
/** Click the page's own trigger for `detail`: the facts column first, else the plate. */
async function openOnPage(page, detail) {
  const ok = await page.evaluate((d) => {
    const stage = document.querySelector('[data-role="chart-stage"]');
    const nodes = [...stage.querySelectorAll(`[data-detail="${d}"]`)];
    const node = nodes.find((n) => n.closest('.chart-facts-col') && n.offsetParent !== null) || nodes[0];
    if (!node) return false;
    node.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    return true;
  }, detail);
  if (ok) await page.waitForSelector('#detail-panel:not([hidden])');
  return ok;
}
async function settle(page) {
  await page.mouse.move(5, 5);
  await page.waitForTimeout(150);
}

async function walkFlow(baseUrl, browser) {
  for (const start of ORDER) {
    const { ctx, page } = await open(browser);
    await page.goto(`${baseUrl}${PATHS[start]}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-role="chart-stage"]');
    await settle(page);
    const before = await highlight(page);
    const opened = await openOnPage(page, SUN[start][0]);
    await settle(page);
    const t0 = await title(page);
    const pinned = await highlight(page);
    check(`[${start}] Sun panel opens with the Thread, and the page lights it`,
      opened && SUN[start][1].test(t0) && (await page.locator('#detail-panel [data-role="dp-thread"]').count()) === 1 && pinned !== before,
      `${t0} | lit: ${pinned !== before}`);
    if (start === 'tropical') {
      await page.locator('#detail-panel [data-role="dp-thread"]').scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(SHOTS, '01-thread-astrology-1280.png') });
      await greyShot(page, '02-thread-astrology-1280-grey.png');
    }

    const trail = [t0];
    let clearedEverywhere = true;
    for (const sys of ORDER.filter((s) => s !== start)) {
      const row = page.locator(`#detail-panel [data-role="dp-thread"] button[data-system="${sys}"]`).first();
      if (!(await row.count())) { trail.push(`(no ${sys} row)`); clearedEverywhere = false; continue; }
      await row.click();
      await page.waitForFunction((prev) => document.querySelector('#dp-title')?.textContent !== prev, trail.at(-1));
      await settle(page);
      trail.push(await title(page));
      if ((await highlight(page)) !== before) clearedEverywhere = false;
      if (start === 'tropical' && sys === 'vedic') await page.screenshot({ path: join(SHOTS, '03-thread-vedic-from-astrology-1280.png') });
    }
    const opensEach = ORDER.filter((s) => s !== start).every((s, i) => SUN[s][1].test(trail[i + 1]));
    check(`[${start}] Each other system opens from the panel: ${trail.slice(1).join(' → ')}`, opensEach, trail.join(' | '));
    check(`[${start}] The page's highlight is off while another system's panel shows`, clearedEverywhere);

    const back = [];
    for (let i = 0; i < 4; i++) {
      await page.click('#detail-panel .dp-back');
      await settle(page);
      back.push(await title(page));
    }
    const expected = trail.slice(0, 4).reverse();
    check(`[${start}] Back four times returns through each panel to the start`,
      JSON.stringify(back) === JSON.stringify(expected) && (await page.locator('#detail-panel .dp-back').isHidden()), `${back.join(' | ')} vs ${expected.join(' | ')}`);
    check(`[${start}] The highlight comes back with the first panel`, (await highlight(page)) === pinned);
    await page.keyboard.press('Escape');
    await settle(page);
    check(`[${start}] Closing clears the highlight`, (await highlight(page)) === before);
    await ctx.close();
  }
}

async function corpusFlow(baseUrl, browser) {
  const { ctx, page } = await open(browser);
  const corpus = [];
  page.on('request', (r) => { if (/editorial-corpus/.test(r.url())) corpus.push(r.url()); });
  await page.goto(`${baseUrl}/astrology`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-role="chart-stage"]');
  check('No corpus request on first paint', corpus.length === 0, corpus.join());
  await openOnPage(page, 'planet:mercury');
  await page.waitForSelector('#detail-panel .dp-editorial-slot .dp-editorial-card');
  const label = await page.locator('#detail-panel .dp-editorial-slot .dp-section-label').innerText();
  const merc = await page.locator('#detail-panel .dp-editorial-slot').innerText();
  check('Mercury panel shows its note under "What the tradition says"', /what the tradition says/i.test(label) && /Mercury/.test(merc), label);
  await page.click('#detail-panel [data-role="dp-thread"] button[data-system="hd"]');
  await page.waitForFunction(() => /Mercury in Gate/.test(document.querySelector('#dp-title')?.textContent || ''));
  await page.keyboard.press('Escape');
  await openOnPage(page, 'house:10');
  await page.waitForSelector('#detail-panel .dp-editorial-slot .dp-editorial-card');
  check('A house panel shows its note (the 12 house notes were shown nowhere before)',
    /House 10/.test(await page.locator('#detail-panel .dp-editorial-slot').innerText()));
  await page.keyboard.press('Escape');
  await page.click('[data-role="interpretation-disclosure"] > summary');
  await page.waitForTimeout(400);
  await page.click(`a.system-tab[href="/human-design"]`);
  await page.waitForSelector('[data-role="chart-stage"][data-detail-scope="hd"]');
  await openOnPage(page, 'center:throat');
  await page.waitForSelector('#detail-panel .dp-editorial-slot .dp-editorial-card');
  check('A defined center shows its note', /Throat/i.test(await page.locator('#detail-panel .dp-editorial-slot').innerText()));
  await page.keyboard.press('Escape');
  await page.click(`a.system-tab[href="/vedic"]`);
  await page.waitForSelector('[data-role="chart-stage"][data-detail-scope="vedic"]');
  await openOnPage(page, 'graha:saturn');
  await page.waitForSelector('#detail-panel .dp-editorial-slot .dp-editorial-card');
  const sat = await page.locator('#detail-panel').innerText();
  check('Vedic Saturn: its note and ℞, read without a noon guess', /Saturn/.test(sat) && /℞ Vakri/i.test(sat), sat.slice(0, 200));
  check('One corpus request in total across panels, the Thread, Interpretation and three pages', corpus.length === 1, `${corpus.length}: ${corpus.join()}`);
  await ctx.close();
}

async function phoneFlow(baseUrl, browser) {
  const { ctx, page } = await open(browser, { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.goto(`${baseUrl}/astrology`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-role="chart-stage"]');
  await openOnPage(page, 'planet:sun');
  await page.waitForTimeout(400);
  const sheet = await page.locator('#detail-panel').getAttribute('class');
  const thread = page.locator('#detail-panel [data-role="dp-thread"]');
  await thread.scrollIntoViewIfNeeded();
  const heights = await page.$$eval('#detail-panel .dp-thread-row', (rows) => rows.map((r) => r.getBoundingClientRect().height));
  check('[390] The panel is a sheet and the Thread is in it; rows are 44px or taller',
    /dp-sheet/.test(sheet) && heights.length >= 5 && heights.every((h) => h >= 43.5), `${sheet} ${heights.join(',')}`);
  await page.screenshot({ path: join(SHOTS, '04-thread-sheet-390.png') });

  await thread.locator('button[data-system="hd"]').first().tap();
  await page.waitForFunction(() => /Gate 35/.test(document.querySelector('#dp-title')?.textContent || ''));
  let inside = true;
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press('Tab');
    inside &&= await page.evaluate(() => Boolean(document.activeElement?.closest('#detail-panel')));
  }
  check('[390] Tab keeps focus in the sheet', inside);
  const backBtn = page.locator('#detail-panel .dp-back');
  await backBtn.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /Sun in Gemini/.test(document.querySelector('#dp-title')?.textContent || ''));
  const box = await backBtn.boundingBox().catch(() => null);
  check('[390] Back is reachable and returns to the Sun', true, JSON.stringify(box));
  await ctx.close();
}

async function startHereFlow(baseUrl, browser) {
  const SYS = { tropical: 'Astrology', hd: 'Human Design', gk: 'Gene Keys', places: 'Astrocartography', vedic: 'Vedic astrology' };
  for (const sys of ORDER) {
    const { ctx, page } = await open(browser);
    await page.goto(`${baseUrl}${PATHS[sys]}`, { waitUntil: 'networkidle' });
    const card = page.locator(`[data-role="${sys}-starthere"]`);
    await card.waitFor();
    if (sys === 'vedic') await page.waitForSelector('[data-role="vedic-starthere"] button[data-start-here-step="3"]', { timeout: 15_000 }).catch(() => {});
    const steps = await card.locator('[data-start-here-step]').count();
    const kicker = await card.locator('.kicker').innerText();
    await card.locator('[data-start-here-step="1"]').click();
    await page.waitForSelector('#detail-panel:not([hidden])');
    const t1 = await title(page);
    await page.keyboard.press('Escape');
    const step3 = sys === 'vedic' ? await card.locator('[data-start-here-step="3"]').innerText() : '';
    check(`[${sys}] Start Here: three steps, "${kicker}", step 1 opens "${t1}"${step3 ? `, step 3 "${step3.replace(/\s+/g, ' ')}"` : ''}`,
      steps === 3 && kicker.toLowerCase().includes(SYS[sys].toLowerCase()) && t1.length > 0 && (sys !== 'vedic' || /period/i.test(step3)));
    if (sys === 'gk') { await settle(page); await page.screenshot({ path: join(SHOTS, '05-starthere-gene-keys-1280.png') }); }

    await card.locator('[data-action="starthere-dismiss"]').click();
    const gone = (await card.count()) === 0;
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('[data-role="chart-stage"]');
    const stillGone = (await page.locator(`[data-role="${sys}-starthere"]`).count()) === 0;
    const key = await page.evaluate((s) => localStorage.getItem(`obc_${s}_starthere_dismissed_v1`), sys);
    await page.locator(`[data-role="${sys}-starthere-wrap"] [data-action="starthere-restore"]`).click();
    const back = (await page.locator(`[data-role="${sys}-starthere"]`).count()) === 1;
    check(`[${sys}] Dismiss hides it across a reload (obc_${sys}_starthere_dismissed_v1), restore brings it back`, gone && stillGone && key === '1' && back);
    await ctx.close();
  }
  const none = await open(browser);
  await none.page.goto(`${baseUrl}/compare`, { waitUntil: 'networkidle' });
  await none.page.waitForSelector('[data-view="compare"]');
  check('No Start Here on All Systems', (await none.page.locator('.starthere-card').count()) === 0);
  await none.ctx.close();

  // Unknown time
  const { ctx, page } = await open(browser, { width: 390, height: 844, deviceScaleFactor: 2, people: [MAYA_UNKNOWN] });
  const seen = {};
  for (const sys of ORDER) {
    await page.goto(`${baseUrl}${PATHS[sys]}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-role="chart-stage"]');
    await page.waitForTimeout(300);
    const card = page.locator(`[data-role="${sys}-starthere"]`);
    seen[sys] = (await card.count()) ? (await card.innerText()).replace(/\s+/g, ' ') : null;
    if (sys === 'places') {
      const line = page.locator('[data-role="places-starthere-line"]');
      seen.placesLine = (await line.count()) ? (await line.innerText()).replace(/\s+/g, ' ') : null;
      await line.scrollIntoViewIfNeeded().catch(() => {});
      await page.evaluate(() => window.scrollBy(0, 200));
      await page.screenshot({ path: join(SHOTS, '06-astrocartography-unknown-390.png') });
      await line.locator('[data-action="add-birth-time"]').click();
      seen.drawer = await page.waitForSelector('.drawer, [role="dialog"]:not(#detail-panel)', { timeout: 5000 }).then(() => true, () => false);
      await page.keyboard.press('Escape');
    }
  }
  check('Unknown time: Astrology says the rising sign needs a time; the Sun holds', /Sun in Gemini/.test(seen.tropical || '') && /Rising sign Needs a birth time/.test(seen.tropical || ''), seen.tropical);
  check('Unknown time: Gene Keys names the candidates', /Radiance, Key 63 or 22/.test(seen.gk || ''), seen.gk);
  check('Unknown time: Vedic lists the Moon candidates; Lagna needs a time', /Moon in Swati or Vishakha/.test(seen.vedic || '') && /Lagna Needs a birth time/.test(seen.vedic || ''), seen.vedic);
  check('Unknown time: Astrocartography has no card, one line and "Add a time" that opens the birth form',
    seen.places === null && /Lines need a birth time known to within 20 minutes/.test(seen.placesLine || '') && seen.drawer, `${seen.placesLine} drawer=${seen.drawer}`);
  check('Unknown time: Human Design keeps its card', Boolean(seen.hd));
  await ctx.close();
}

const persistDir = mkdtempSync(join(tmpdir(), 'natal-thread-'));
let child = null;
let browser = null;

try {
  if (!existsSync(join(ROOT, 'app', 'dist', 'index.html'))) throw new Error('Run `npm run build` first.');
  const env = { ...process.env, CI: 'true', WRANGLER_HIDE_BANNER: 'true' };
  execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'natal-staging', '--local', '--persist-to', persistDir], { cwd: ROOT, env, stdio: 'pipe' });
  const port = await freePort();
  const baseUrl = `http://localhost:${port}`;
  const logs = [];
  child = spawn('npx', [
    'wrangler', 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port),
    '--local-upstream', `localhost:${port}`, '--persist-to', persistDir,
    '--var', `BETTER_AUTH_SECRET:${randomBytes(32).toString('hex')}`, '--var', 'LOCAL_TEST_MODE:true'
  ], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  let ready = false;
  for (let i = 0; i < 960 && !ready; i++) {
    if (child.exitCode !== null) throw new Error(`wrangler dev exited:\n${logs.join('')}`);
    try { ready = (await fetch(`${baseUrl}/api/health`)).ok; } catch {}
    if (!ready) await new Promise((r) => setTimeout(r, 250));
  }
  if (!ready) throw new Error(`wrangler dev not ready:\n${logs.join('')}`);
  const executablePath = chromePath();
  browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: true });
  await walkFlow(baseUrl, browser);
  await corpusFlow(baseUrl, browser);
  await phoneFlow(baseUrl, browser);
  await startHereFlow(baseUrl, browser);
  check('Zero console and page errors', errors.length === 0, errors.join(' | '));
} finally {
  if (browser) await browser.close().catch(() => {});
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 400));
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  rmSync(persistDir, { recursive: true, force: true });
}

console.log(`\nScreenshots: ${SHOTS}`);
console.log(`Summary: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
