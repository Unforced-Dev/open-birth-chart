#!/usr/bin/env node
/**
 * The Reveal flow, end to end against the built app on `wrangler dev --local`:
 *   - every link the Reveal handles, with and without a saved chart
 *   - the entry form: no system question, impossible dates refused, the coordinates toggle says its state
 *   - All Systems: five plates and lines in order, at 1280, 900 and 390 wide; controls still work
 *   - unknown time: nothing time-dependent, never "12:00"
 *   - no corpus request until Interpretation opens
 *   - greyscale screenshots at 1280 and 390
 *
 * Usage: npm run build && node tests/e2e/reveal.mjs [--save-walkthrough]
 * Screenshots: $TMPDIR/reveal-shots/ (or walkthrough/reveal/ with --save-walkthrough).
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
const SHOTS = SAVE ? join(ROOT, 'walkthrough', 'reveal') : join(process.env.TMPDIR || tmpdir(), 'reveal-shots');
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

const HEADING = 'One birthday. Your chart in five systems.';
const SHARE = 'd=1990-06-05&t=09:30&tz=-4&n=Maya&place=New%20York&lat=40.7128&lon=-74.006&iana=America/New_York';
const MAYA = {
  id: 'per_maya', name: 'Maya', date: '1990-06-05', time: { certainty: 'exact', time: '09:30' }, place: 'New York, United States',
  iana: 'America/New_York', utcOffset: -4, lat: 40.7128, lon: -74.006, relationship: null, isSelf: true, aiAccess: false,
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', deletedAt: null
};

async function open(browser, { width = 1280, height = 900, people = null, lastSystem = null, ...rest } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, ...rest });
  if (people) {
    await ctx.addInitScript(([json, active, last]) => {
      if (sessionStorage.getItem('seeded')) return;
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem('obc_people_v1', json);
      localStorage.setItem('obc_active_person_id_v1', active);
      if (last) localStorage.setItem('obc_last_system_v1', last);
    }, [JSON.stringify(people), people[0].id, lastSystem]);
  }
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  return { ctx, page };
}
const errors = [];

const where = (page) => page.evaluate(() => ({
  path: location.pathname,
  view: document.querySelector('[data-view]')?.dataset.view,
  heading: document.querySelector('[data-view="entry"] h1')?.textContent || null
}));

/** Screen as a greyscale device shows it. */
async function greyShot(page, name, opts = {}) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setEmulatedVisionDeficiency', { type: 'achromatopsia' });
  await page.screenshot({ path: join(SHOTS, name), ...opts });
  await cdp.send('Emulation.setEmulatedVisionDeficiency', { type: 'none' });
  await cdp.detach();
}

async function linksFlow(baseUrl, browser) {
  const FORM = {
    '/': ['/', HEADING], '/chart': ['/chart', HEADING],
    '/compare': ['/compare', 'All Systems chart'], '/all-systems': ['/all-systems', 'All Systems chart'],
    '/astrology': ['/astrology', 'Astrology chart'], '/human-design': ['/human-design', 'Human Design chart'],
    '/gene-keys': ['/gene-keys', 'Gene Keys chart'], '/astrocartography': ['/astrocartography', 'Astrocartography chart'],
    '/vedic': ['/vedic', 'Vedic chart'], '/hexagrams': ['/gene-keys', 'Gene Keys chart'],
    '/places': ['/astrocartography', 'Astrocartography chart']
  };
  const LANDS = { '/': '/compare', '/chart': '/compare', '/all-systems': '/compare', '/hexagrams': '/gene-keys', '/places': '/astrocartography' };
  for (const [link, [path, heading]] of Object.entries(FORM)) {
    const { ctx, page } = await open(browser);
    await page.goto(`${baseUrl}${link}`, { waitUntil: 'networkidle' });
    const at = await where(page);
    await page.click('[data-role="sample-disclosure"] summary');
    await page.click('[data-sample-id="sample-exact-tromso"]');
    await page.waitForSelector('[data-role="identity-bar"]');
    const landed = (await where(page)).path;
    check(`No chart, ${link}: the form "${heading}", then ${LANDS[link] || link}`,
      at.view === 'entry' && at.path === path && at.heading === heading && landed === (LANDS[link] || link), JSON.stringify({ at, landed }));
    await ctx.close();
  }

  const bare = await open(browser);
  await bare.page.goto(`${baseUrl}/connections`, { waitUntil: 'networkidle' });
  const bond = await where(bare.page);
  check('No chart, /connections opens Connections', bond.path === '/connections' && bond.view === 'bond', JSON.stringify(bond));
  await bare.ctx.close();

  // Shared links carry their own birth, so they open with or without a saved chart.
  const SHARED = {
    [`/?${SHARE}`]: '/human-design', [`/?${SHARE}&view=vedic`]: '/vedic', [`/?${SHARE}&view=places`]: '/astrocartography',
    [`/?${SHARE}&view=compare`]: '/compare', [`/chart?${SHARE}&frame=lahiri`]: '/human-design',
    [`/places?${SHARE}`]: '/astrocartography', [`/hexagrams?${SHARE}`]: '/gene-keys', [`/compare?${SHARE}`]: '/compare'
  };
  for (const people of [null, [{ ...MAYA, id: 'per_other', name: 'Someone Else', date: '1970-02-02' }]]) {
    for (const [link, path] of Object.entries(SHARED)) {
      const { ctx, page } = await open(browser, { people });
      await page.goto(`${baseUrl}${link}`, { waitUntil: 'networkidle' });
      const at = await where(page);
      const who = await page.locator('[data-role="identity-bar"]').innerText().catch(() => '');
      check(`${people ? 'Saved chart' : 'No chart'}, shared ${link.replace(SHARE, 'd=…')} opens ${path} for the shared person`,
        at.path === path && /Maya/.test(who) && !/Someone Else/.test(who), JSON.stringify({ at, who: who.slice(0, 80) }));
      await ctx.close();
    }
  }

  const SAVED = {
    '/': '/compare', '/chart': '/compare', '/compare': '/compare', '/all-systems': '/all-systems', '/astrology': '/astrology',
    '/human-design': '/human-design', '/gene-keys': '/gene-keys', '/astrocartography': '/astrocartography', '/vedic': '/vedic',
    '/hexagrams': '/gene-keys', '/places': '/astrocartography', '/connections': '/connections'
  };
  for (const [link, path] of Object.entries(SAVED)) {
    const { ctx, page } = await open(browser, { people: [MAYA] });
    await page.goto(`${baseUrl}${link}`, { waitUntil: 'networkidle' });
    const at = await where(page);
    const view = link === '/connections' ? 'bond' : ['/compare', '/all-systems'].includes(path) ? 'compare' : 'chart';
    check(`Saved chart, ${link} opens ${path}`, at.path === path && at.view === view, JSON.stringify(at));
    await ctx.close();
  }

  const { ctx, page } = await open(browser, { people: [MAYA], lastSystem: 'vedic' });
  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  check('A returning person keeps their last system', (await where(page)).path === '/vedic');
  await page.click('[data-system-tab="compare"]');
  await page.waitForSelector('[data-view="compare"]');
  await page.goto(`${baseUrl}/chart`, { waitUntil: 'networkidle' });
  check('All Systems counts as the last view', (await where(page)).path === '/compare');
  await ctx.close();
}

async function entryFlow(baseUrl, browser) {
  const { ctx, page } = await open(browser, { width: 390, height: 844, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  const a = await page.evaluate(() => ({
    pickers: document.querySelectorAll('[data-system-pick], [data-role="system-picker"]').length,
    submitBottom: Math.round(document.querySelector('[data-action="submit-birth"]').getBoundingClientRect().bottom),
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    small: [...document.querySelectorAll('[data-view="entry"] :is(button, summary, input, a)')]
      .filter((n) => n.offsetParent && n.getBoundingClientRect().height < 43.5).map((n) => n.textContent.trim() || n.id)
  }));
  check('Phone entry: no system question, submit above the fold, no sideways scroll, targets >= 44px',
    a.pickers === 0 && a.submitBottom <= 844 && a.overflow <= 0 && !a.small.length, JSON.stringify(a));
  await greyShot(page, '01-entry-390-grey.png');

  const toggle = page.locator('[data-action="toggle-coordinates"]');
  const state = async () => `${await toggle.innerText()} | ${await toggle.getAttribute('aria-expanded')} | ${await page.locator('#bf-tz').isVisible()}`;
  const closed = await state();
  await toggle.click();
  const opened = await state();
  await toggle.click();
  check('The coordinates toggle renames itself and says whether it is open',
    closed === 'Enter coordinates or UTC offset | false | false' && opened === 'Hide coordinates and UTC offset | true | true' && (await state()) === closed,
    `${closed} → ${opened}`);

  // The date control refuses impossible days itself; a browser without one hands over plain text.
  await page.evaluate(() => { const d = document.querySelector('#bf-date'); d.type = 'text'; d.value = '1990-02-31'; });
  await page.click('[data-certainty="unknown"]');
  await page.click('[data-action="submit-birth"]');
  const refused = await page.locator('.form-error').innerText();
  check('An impossible date (1990-02-31) is refused', /valid birth date/.test(refused) && (await where(page)).view === 'entry', refused);
  await page.evaluate(() => { document.querySelector('#bf-date').value = '1990-02-28'; });
  await page.click('[data-action="submit-birth"]');
  await page.waitForSelector('[data-view="compare"]');
  check('With a real date the form opens All Systems', (await where(page)).path === '/compare');
  await ctx.close();
}

/** Plates in reading order, with their lines and boxes. */
const plates = (page) => page.evaluate(() => {
  const cards = [...document.querySelectorAll('[data-plate-card]')].map((c) => {
    const b = c.getBoundingClientRect();
    return { sys: c.dataset.plateCard, line: c.querySelector('[data-role="plate-line"]').textContent, top: Math.round(b.top), left: Math.round(b.left), width: Math.round(b.width) };
  });
  const tops = [...new Set(cards.map((c) => c.top))].sort((x, y) => x - y);
  return {
    order: cards.map((c) => c.sys).join(),
    lines: Object.fromEntries(cards.map((c) => [c.sys, c.line])),
    rows: tops.map((t) => cards.filter((c) => c.top === t).map((c) => c.sys).join('+')).join(' / '),
    mapWidth: Number(document.querySelector('svg[data-plate="places"]').getAttribute('viewBox').split(' ')[2]),
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    tracerBelow: document.querySelector('[data-role="chord-panel"]').getBoundingClientRect().top > Math.max(...tops)
  };
});

async function revealFlow(baseUrl, browser) {
  for (const [width, height, rows, wideMap] of [
    [1280, 900, 'tropical+hd+gk / places+vedic', true],
    [900, 900, 'tropical+hd / gk+places / vedic', false],
    [390, 844, 'tropical / hd / gk / places / vedic', false]
  ]) {
    const { ctx, page } = await open(browser, { width, height, deviceScaleFactor: 2, people: [MAYA] });
    const corpus = [];
    page.on('request', (r) => { if (/editorial/i.test(r.url())) corpus.push(r.url()); });
    await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-view="compare"]');
    const p = await plates(page);
    check(`[${width}] Five plates in order, laid out ${rows}, tracer below, no sideways scroll`,
      p.order === 'tropical,hd,gk,places,vedic' && p.rows === rows && (p.mapWidth >= 800) === wideMap && p.tracerBelow && p.overflow <= 0, JSON.stringify(p));
    check(`[${width}] The five lines read as written`, JSON.stringify(p.lines) === JSON.stringify({
      tropical: 'Sun in Gemini, Moon in Scorpio, Leo rising', hd: 'Manifesting Generator, 4/6', gk: "Life's Work: Key 35, line 4",
      places: 'Nearest line to your birthplace: Venus MC, about 1,050 km', vedic: 'Moon in Swati'
    }), JSON.stringify(p.lines));
    await greyShot(page, `02-all-systems-${width}-grey.png`);
    if (width !== 900) {
      await greyShot(page, `03-all-systems-full-${width}-grey.png`, { fullPage: true });
      if (width === 1280) await page.screenshot({ path: join(SHOTS, '04-all-systems-1280.png') });
    }
    if (width === 390) {
      const small = await page.evaluate(() => [...document.querySelectorAll('[data-view="compare"] :is(button, select, summary, a.btn, a.btn-text, a.system-tab)')]
        .filter((n) => n.offsetParent && n.getBoundingClientRect().height < 43.5).map((n) => `${n.textContent.trim().slice(0, 20)}=${n.getBoundingClientRect().height}`));
      check('[390] All Systems: targets >= 44px', !small.length, small.join(', '));
    }
    if (width === 1280) {
      // The moved controls still work, and the Human Design line follows the frame its plate draws.
      await page.selectOption('.plate-foot [data-control="hd-compare"]', 'lahiri');
      const sidereal = (await plates(page)).lines;
      const drawn = await page.locator('figure[data-system="hd"] svg').textContent();
      check('Lahiri comparison: the Human Design line follows the plate, the others stay',
        sidereal.hd !== p.lines.hd && sidereal.vedic === p.lines.vedic && /Sidereal comparison/.test(await page.locator('[data-plate-card="hd"]').innerText()),
        `${p.lines.hd} → ${sidereal.hd} | ${drawn.slice(0, 80)}`);
      await page.selectOption('.plate-foot [data-control="hd-compare"]', '');
      await page.selectOption('.plate-foot [data-control="house-system"]', 'placidus');
      check('Back to tropical and on to Placidus: the lines are as before', JSON.stringify((await plates(page)).lines) === JSON.stringify(p.lines));
      await page.selectOption('.plate-foot [data-control="house-system"]', 'whole-sign');
    }
    check(`[${width}] No corpus request while the page is only read`, corpus.length === 0, corpus.join());
    await page.click('[data-role="interpretation-disclosure"] > summary');
    await page.waitForTimeout(800);
    check(`[${width}] Opening Interpretation fetches it`, corpus.length > 0);
    await ctx.close();
  }

  const { ctx, page } = await open(browser, { width: 390, height: 844, deviceScaleFactor: 2 });
  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await page.click('[data-role="sample-disclosure"] summary');
  await page.click('[data-sample-id="sample-unknown-mumbai"]');
  await page.waitForSelector('[data-view="compare"]');
  const text = await page.locator('[data-view="compare"]').innerText();
  const sam = (await plates(page)).lines;
  check('Unknown time: candidates and what is missing, no rising sign, no line distance, no "12:00" anywhere',
    /Rising sign needs a birth time/.test(sam.tropical) && sam.places === 'Lines need a birth time' && / or /.test(sam.hd)
      && !/12:00|\brising\b|Nearest line/.test(text), JSON.stringify(sam));
  await page.waitForFunction(() => !/Loaded sample/.test(document.body.innerText), null, { timeout: 10_000 });
  await greyShot(page, '05-all-systems-unknown-390-grey.png');
  await ctx.close();
}

const persistDir = mkdtempSync(join(tmpdir(), 'natal-reveal-'));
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
  await linksFlow(baseUrl, browser);
  await entryFlow(baseUrl, browser);
  await revealFlow(baseUrl, browser);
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
