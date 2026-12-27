#!/usr/bin/env node
/**
 * Connections and Team in plain words, and map, Vedic and phone polish, against the built app
 * on `wrangler dev --local`:
 *   - Bond: the plain sentence sits above the counts; the Share menu says what the link carries, and
 *     the share sheet opens as the note says; an untouched pair starts from the saved relationship
 *   - Team: plain words beside Penta, open roles instead of missing ones, no deficit wording
 *   - Astrocartography: zoom control clear of the map, IC and DC dashed in the legend, AC/DC names,
 *     nothing showing through (or focusable under) the "needs birth time" box
 *   - Vedic: the graha table fits its column, for the longest nakshatra names, with the House column on screen
 *   - Phone: thread rows, close button and inline links at least 44px tall; no page overflow
 *
 * Usage: npm run build && node tests/e2e/chart-layout.mjs [--save-walkthrough]
 * Screenshots: $TMPDIR/chart-layout-shots/ (or walkthrough/chart-layout/ with --save-walkthrough).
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
const SHOTS = SAVE ? join(ROOT, 'walkthrough', 'chart-layout') : join(process.env.TMPDIR || tmpdir(), 'chart-layout-shots');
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

const NY = {
  place: 'New York, United States', iana: 'America/New_York', lat: 40.7128, lon: -74.006, relationship: null, isSelf: false,
  aiAccess: false, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', deletedAt: null
};
const MAYA = { ...NY, id: 'per_maya', name: 'Maya', date: '1990-06-05', time: { certainty: 'exact', time: '09:30' }, utcOffset: -4, isSelf: true };
const JON = { ...NY, id: 'per_jon', name: 'Jon', date: '1988-11-19', time: { certainty: 'exact', time: '21:10' }, utcOffset: -5, relationship: 'family' };
const MAYA_UNKNOWN = { ...MAYA, id: 'per_maya_u', name: 'Maya (no time)', time: { certainty: 'unknown' } };
// Three charts that leave Penta roles open.
const OPEN_TEAM = [
  { ...NY, id: 'per_a', name: 'Ana', date: '1978-01-27', time: { certainty: 'exact', time: '14:00' }, utcOffset: -5, isSelf: true },
  { ...NY, id: 'per_b', name: 'Ben', date: '1978-05-19', time: { certainty: 'exact', time: '15:00' }, utcOffset: -4 },
  { ...NY, id: 'per_c', name: 'Cleo', date: '1979-01-24', time: { certainty: 'exact', time: '14:00' }, utcOffset: -5 }
];
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const BANNED = /\b(agree|agrees|agreement|confirm|confirms|score|rating|compatib\w*|soulmate)\b|\d+\s*%/i;

const errors = [];
async function open(browser, path, ready, { width = 1280, height = 900, people = [MAYA, JON], ...rest } = {}) {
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
  await page.goto(path, { waitUntil: 'load', timeout: 60_000 });
  await page.waitForSelector(ready, { timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  return { ctx, page };
}
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const shot = (page, name) => page.screenshot({ path: join(SHOTS, name) });

async function bondFlow(baseUrl, browser) {
  const { ctx, page } = await open(browser, `${baseUrl}/bond`, '[data-role="bond-lead"]');
  const lead = await page.locator('[data-role="bond-lead"]').innerText();
  const order = await page.evaluate(() => {
    const l = document.querySelector('[data-role="bond-lead"]').getBoundingClientRect();
    return l.bottom <= document.querySelector('[data-role="bond-hero-stats"]').getBoundingClientRect().top;
  });
  check(`Bond opens with one plain sentence above the counts: "${lead}"`, order && /^Maya and Jon /.test(lead) && !/\d/.test(lead) && !BANNED.test(lead));
  check('An untouched pair starts from the saved relationship (family), not Romantic',
    (await page.locator('[data-view="bond"]').getAttribute('data-context')) === 'family');

  await page.click('[data-action="bond-share-menu"]');
  const note = await page.locator('[data-role="bond-link-privacy"]').innerText();
  const described = await page.evaluate(() => {
    const id = document.querySelector('[data-action="bond-copy-link"]').getAttribute('aria-describedby');
    return document.getElementById(id)?.dataset.role;
  });
  check('Beside "Copy bond link": the note names names, dates, times and places, and is read with the button',
    /names, birth dates, times and places left out/.test(note) && /code made from each birth/.test(note) && described === 'bond-link-privacy', note);
  await page.locator('[data-role="bond-composite-hero"]').evaluate((n) => window.scrollTo(0, n.getBoundingClientRect().top + window.scrollY - 330));
  await shot(page, '01-bond-plain-lead-1280.png');
  await page.click('[data-action="bond-copy-link"]');
  const sheet = await page.evaluate(() => ({
    details: document.querySelector('[data-option="hide-details"]').checked,
    names: document.querySelector('[data-option="hide-names"]').checked,
    url: document.querySelector('[data-role="share-url-preview"]').textContent
  }));
  check('The share sheet opens the way the note says: details and names hidden', sheet.details && sheet.names && !/Maya|Jon|1990|1988|New/.test(sheet.url), JSON.stringify(sheet));
  await ctx.close();

  const linked = await open(browser, `${baseUrl}/bond?a.d=1990-06-05&a.t=09:30&a.tz=-4&b.d=1988-11-19&b.t=21:10&b.tz=-5&ctx=cofounder`, '[data-role="bond-lead"]');
  check('A link that says how two people are related still opens that way',
    (await linked.page.locator('[data-view="bond"]').getAttribute('data-context')) === 'cofounder');
  await linked.ctx.close();

  const phone = await open(browser, `${baseUrl}/bond`, '[data-role="bond-lead"]', PHONE);
  await phone.page.click('[data-action="bond-share-menu"]');
  const box = await phone.page.locator('[data-role="bond-share-menu"]').boundingBox();
  check('[390] The Share menu and its note stay on screen', box.x >= 0 && box.x + box.width <= 390, JSON.stringify(box));
  await phone.page.click('[data-action="bond-share-menu"]');
  check('[390] Bond has no sideways overflow', (await overflow(phone.page)) <= 0);
  const links = await phone.page.$$eval('[data-view="bond"] .inline-tap, [data-view="bond"] .gk-credit a', (ns) => ns.map((n) => Math.round(n.getBoundingClientRect().height)));
  check('[390] Links inside a line of text are at least 43px tall to a thumb', links.length >= 2 && links.every((h) => h >= 43), links.join());
  await phone.page.locator('[data-role="bond-lead"]').evaluate((n) => window.scrollTo(0, n.getBoundingClientRect().top + window.scrollY - 220));
  await phone.page.mouse.move(385, 60); // off the tiles, so none shows a hover
  await shot(phone.page, '02-bond-390.png');
  await phone.ctx.close();
}

async function teamFlow(baseUrl, browser) {
  const { ctx, page } = await open(browser, `${baseUrl}/team`, '[data-role="team-missing-roles"]', { people: OPEN_TEAM, height: 1000 });
  const plain = await page.locator('[data-role="team-plain"]').innerText();
  check(`Team says what a Penta is: "${plain}"`, /small group/.test(plain));
  const text = await page.locator('[data-view="team"]').innerText();
  check('Nothing on Team is "missing", a "gap" or "critical"', !/\b(missing|gaps?|critical|struggle|lacks?)\b/i.test(text) && !BANNED.test(text), text.match(/.{30}\b(missing|gaps?|critical|struggle|lacks?)\b.{30}/i)?.[0]);
  const openRoles = page.locator('[data-role="team-missing-roles"] .team-role-item');
  check('Open roles are listed', (await openRoles.count()) > 0 && /open roles/i.test(await page.locator('[data-role="team-missing-roles"] h2').innerText()));
  await page.locator('[data-role="team-summary"]').evaluate((n) => window.scrollTo(0, n.getBoundingClientRect().top + window.scrollY - 80));
  await shot(page, '03-team-plain-copy-1280.png');
  await openRoles.first().click();
  await page.waitForSelector('#detail-panel:not([hidden])');
  check('The open role panel says so', /open role · (not carried in this group|defined only together)/i.test(await page.locator('#detail-panel .detail-label').innerText()));
  await ctx.close();
}

async function placesFlow(baseUrl, browser) {
  const { ctx, page } = await open(browser, `${baseUrl}/astrocartography`, '[data-role="places-panzoom-controls"]', { people: [MAYA] });
  const clear = await page.evaluate(() => {
    const c = document.querySelector('[data-role="places-panzoom-controls"]').getBoundingClientRect();
    const m = document.querySelector('svg[data-plate="places"]').getBoundingClientRect();
    return { above: c.bottom <= m.top, c: c.bottom, m: m.top };
  });
  check('The zoom control sits clear of the map, so no polar line runs under it', clear.above, JSON.stringify(clear));
  const legend = await page.locator('[data-role="places-legend"]').innerText();
  const ic = await page.locator('.places-legend-ic').evaluate((n) => ({ bg: getComputedStyle(n).backgroundImage, h: n.getBoundingClientRect().height }));
  check('The legend names MC, IC, AC and DC, and IC is dashed', /MC\s+IC\s+AC\s+DC/.test(legend) && /repeating-linear-gradient/.test(ic.bg) && ic.h >= 16, `${legend} ${JSON.stringify(ic)}`);
  const names = await page.evaluate(() => [...document.querySelectorAll('[data-view="chart"] td, [data-view="chart"] .starthere-title, svg[data-plate="places"] [aria-label]')]
    .map((n) => n.getAttribute('aria-label') || n.textContent).filter((t) => /\b(ASC|DSC)\b/.test(t)));
  check('Map, tables and Start Here write AC and DC, never ASC or DSC', names.length === 0, names.slice(0, 3).join(' | '));
  await page.click('[data-pz="in"]');
  check('Zoom still works from its new place', (await page.locator('[data-role="pz-zoom"]').innerText()) !== '1.0×');
  await page.click('[data-pz="reset"]');
  await page.mouse.move(5, 5);
  await shot(page, '04-astrocartography-legend-1280.png');
  await ctx.close();

  const u = await open(browser, `${baseUrl}/astrocartography`, 'svg[data-plate="places"] [data-role="empty-state"]', { ...PHONE, people: [MAYA_UNKNOWN] });
  const under = await u.page.evaluate(() => {
    const svg = document.querySelector('svg[data-plate="places"]');
    const rect = svg.querySelector('[data-role="empty-state"] rect');
    const pin = svg.querySelector('[data-pin-id="birth"]');
    return { opacity: rect.getAttribute('fill-opacity'), label: svg.querySelectorAll('[data-pin-label]').length, focus: pin.hasAttribute('tabindex'), hidden: pin.getAttribute('aria-hidden') };
  });
  check('[390] Time unknown: the box is opaque, with no city name and no hidden button under it',
    under.opacity === null && under.label === 0 && !under.focus && under.hidden === 'true', JSON.stringify(under));
  await u.page.locator('svg[data-plate="places"]').evaluate((n) => window.scrollTo(0, n.getBoundingClientRect().top + window.scrollY - 260));
  await shot(u.page, '05-astrocartography-unknown-390.png');
  await u.ctx.close();
}

async function vedicFlow(baseUrl, browser) {
  // 1997-08-20: Rahu in Purva Phalguni and lords with long names, the widest rows.
  for (const [label, opts] of [['390', PHONE], ['1024', { width: 1024 }], ['1280', {}]]) {
    const { ctx, page } = await open(browser, `${baseUrl}/vedic`, '[data-role="vedic-graha-table"] [data-graha="rahu"]', { ...opts, people: [{ ...MAYA, date: '1997-08-20' }] });
    const fit = await page.evaluate(() => {
      const t = document.querySelector('[data-role="vedic-graha-table"]');
      const s = t.closest('.table-scroll');
      const rahu = t.querySelector('[data-graha="rahu"]');
      const cell = rahu.querySelector('.nak-link-cell');
      return { over: s.scrollWidth - s.clientWidth, nak: cell.textContent, cut: cell.scrollWidth - cell.clientWidth, right: rahu.lastElementChild.getBoundingClientRect().right - s.getBoundingClientRect().right };
    });
    check(`[${label}] Rahu's nakshatra reads in full (${fit.nak}) and House stays in the column`, /Purva Phalguni P\d/.test(fit.nak) && fit.over <= 1 && fit.cut <= 0 && fit.right <= 1, JSON.stringify(fit));
    if (label === '390') {
      await page.locator('[data-role="vedic-graha-table"]').evaluate((n) => window.scrollTo(0, n.getBoundingClientRect().top + window.scrollY - 110));
      await shot(page, '06-vedic-rahu-390.png');
    }
    await ctx.close();
  }
}

async function threadFlow(baseUrl, browser) {
  for (const [label, opts] of [['390', PHONE], ['820', { width: 820 }]]) {
    const { ctx, page } = await open(browser, `${baseUrl}/vedic`, '[data-role="vedic-graha-table"]', { ...opts, people: [MAYA] });
    await page.locator('[data-role="vedic-graha-table"] [data-graha="sun"] td').first().click();
    await page.waitForSelector('#detail-panel.open [data-role="dp-thread"]');
    const s = await page.evaluate(() => {
      const h = (sel) => [...document.querySelectorAll(`#detail-panel ${sel}`)].map((n) => n.getBoundingClientRect().height);
      const thread = document.querySelector('#detail-panel [data-role="dp-thread"]');
      const kids = [...thread.children];
      const note = kids.findIndex((n) => n.classList.contains('dp-thread-note'));
      const design = kids.findIndex((n) => n.classList.contains('dp-thread-design'));
      return { rows: h('.dp-thread-row'), close: h('.dp-close'), note, design, sheet: document.querySelector('#detail-panel').classList.contains('dp-sheet'), pad: parseFloat(getComputedStyle(document.querySelector('#detail-panel .dp-body')).paddingBottom) };
    });
    check(`[${label}] The sheet's Thread rows and × are at least 44px, with room under the last line`,
      s.sheet && s.rows.length >= 5 && [...s.rows, ...s.close].every((x) => x >= 43.5) && s.pad >= 40, JSON.stringify(s));
    check(`[${label}] The Vedic note sits above the Design divider`, s.note > 0 && s.design > s.note, JSON.stringify(s));
    await ctx.close();
  }
  const { ctx, page } = await open(browser, `${baseUrl}/gene-keys`, '[data-role="gk-starthere"]', { people: [MAYA] });
  const card = await page.locator('[data-role="gk-starthere"]').innerText();
  check('Gene Keys Start Here says "opposite your Sun" and "about three months before birth"', /opposite your Sun/.test(card) && /about three months before birth/.test(card), card);
  await ctx.close();
}

const persistDir = mkdtempSync(join(tmpdir(), 'natal-chart-layout-'));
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
  await bondFlow(baseUrl, browser);
  await teamFlow(baseUrl, browser);
  await placesFlow(baseUrl, browser);
  await vedicFlow(baseUrl, browser);
  await threadFlow(baseUrl, browser);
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
