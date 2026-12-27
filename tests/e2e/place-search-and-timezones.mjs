#!/usr/bin/env node
/**
 * Places & timezone end-to-end: birth place search, no silent UTC+0, offset in the identity bar,
 * and exact-time boundary centers on the Bodygraph.
 *
 * Boots the built app through `wrangler dev --local` (ENABLE_EXTERNAL_GEOCODE from wrangler.jsonc,
 * so small towns go to the real Open-Meteo API from the Worker) and drives headless Chromium.
 * Needs network for the Evanston step. Screenshots go to `$TMPDIR/place-search-shots/`
 * (WALKTHROUGH_DIR overrides, e.g. `WALKTHROUGH_DIR=walkthrough`).
 *
 * Usage: npm run build && node tests/e2e/place-search-and-timezones.mjs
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
const SHOTS = resolve(ROOT, process.env.WALKTHROUGH_DIR || join(process.env.TMPDIR || tmpdir(), 'place-search-shots'));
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

async function inlineStyles(page) {
  return page.evaluate(() => document.querySelectorAll('[style]').length);
}

async function run(baseUrl, browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  // 1. A suburb the offline index lacks resolves through Open-Meteo with its own zone.
  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await page.fill('#bf-date', '1985-07-04');
  await page.fill('#bf-time', '10:00');
  await page.fill('#bf-place', 'Evanston, IL');
  await page.waitForSelector('[data-role="place-searching"]', { timeout: 3000 }).catch(() => {});
  const sawSearching = await page.evaluate(() => Boolean(document.querySelector('[data-role="place-searching"]')) || Boolean(document.querySelector('.place-option')));
  check('Dropdown shows "Searching places…" while the lookup runs', sawSearching);
  await page.waitForSelector('.place-option', { timeout: 15000 });
  const firstOption = await page.locator('.place-option').first().textContent();
  check('"Evanston, IL" finds Evanston, Illinois (UTC−5, America/Chicago)',
    /Evanston, Illinois/.test(firstOption) && /UTC−5/.test(firstOption) && /America\/Chicago/.test(firstOption), firstOption);
  await page.screenshot({ path: join(SHOTS, '14-place-suburb-1280.png') });
  await page.locator('.place-option').first().click();
  await page.click('[data-action="submit-birth"]');
  await page.waitForSelector('[data-role="identity-bar"]', { timeout: 20000 });
  const meta = await page.locator('.chart-person-meta').textContent();
  check('Identity bar shows the resolved offset', /Jul 4, 1985 · 10:00 · UTC−5 · Evanston, Illinois/.test(meta), meta);
  check('No assumed-UTC badge when the zone is known', (await page.locator('[data-role="assumed-utc"]').count()) === 0);
  await page.screenshot({ path: join(SHOTS, '15-identity-offset-1280.png') });

  // 2. An unmatched place never submits as UTC+0.
  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await page.fill('#bf-date', '1985-07-04');
  await page.fill('#bf-time', '10:00');
  await page.fill('#bf-place', 'Qxzqvbnm Plkj');
  await page.waitForSelector('[data-role="place-no-match"]', { timeout: 15000 });
  await page.click('[data-action="submit-birth"]');
  await page.waitForSelector('.form-error:not(.hidden)', { timeout: 15000 });
  const blocked = await page.evaluate(() => ({
    onEntry: Boolean(document.querySelector('[data-view="entry"]')),
    error: document.querySelector('.form-error').textContent,
    manualOpen: !document.querySelector('#bf-tz').closest('.card-sunken').classList.contains('hidden'),
    saved: JSON.parse(localStorage.getItem('obc_people_v1') || '[]').length
  }));
  check('Unmatched place blocks submit with the UTC-offset message and opens the offset fields',
    blocked.onEntry && /Select your birth place/.test(blocked.error) && blocked.manualOpen && blocked.saved === 0, JSON.stringify(blocked));
  check('Entry form has zero inline style attributes', (await inlineStyles(page)) === 0);
  await page.screenshot({ path: join(SHOTS, '16-no-match-blocked-1280.png') });
  // Entering an offset by hand is enough to continue.
  await page.fill('#bf-tz', '-6');
  await page.click('[data-action="submit-birth"]');
  await page.waitForSelector('[data-role="identity-bar"]', { timeout: 20000 });
  check('A hand-entered offset submits and shows UTC−6', /UTC−6/.test(await page.locator('.chart-person-meta').textContent()));

  // 3. Editing a chart: typing a new place drops the old zone at once.
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await page.click('[data-role="sample-disclosure"] summary');
  await page.click('[data-sample-id="sample-exact-tromso"]');
  await page.waitForSelector('[data-action="edit-birth"]');
  await page.click('[data-action="edit-birth"]');
  await page.waitForSelector('#bf-place');
  const before = await page.evaluate(() => ({ iana: document.querySelector('#bf-iana').value, chip: Boolean(document.querySelector('[data-role="tz-chip"]')) }));
  await page.fill('#bf-place', 'Qxzqvbnm Plkj');
  const after = await page.evaluate(() => ({
    iana: document.querySelector('#bf-iana').value,
    tz: document.querySelector('#bf-tz').value,
    lat: document.querySelector('#bf-lat').value,
    chip: Boolean(document.querySelector('[data-role="tz-chip"]'))
  }));
  check('Edit: typing a new place clears the previous zone, offset, coordinates and chip',
    before.iana === 'Europe/Oslo' && before.chip && after.iana === '' && after.tz === '' && after.lat === '' && !after.chip,
    JSON.stringify({ before, after }));
  await page.waitForSelector('[data-role="place-no-match"]', { timeout: 15000 });
  await page.click('[data-action="submit-birth"]');
  await page.waitForSelector('.form-error:not(.hidden)', { timeout: 15000 });
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('obc_people_v1') || '[]').map((p) => p.iana));
  check('Edit: an unmatched new place is not saved in Norway\'s zone', !kept.includes(null) && kept.every((z) => z === 'Europe/Oslo'), JSON.stringify(kept));
  await page.keyboard.press('Escape');

  // 4. A stored chart with no zone says so in the identity bar, and the badge opens the editor.
  await page.evaluate(() => {
    const now = new Date().toISOString();
    localStorage.setItem('obc_people_v1', JSON.stringify([{
      id: 'per_noz', name: 'No Zone', date: '1990-06-15', time: { certainty: 'exact', time: '14:30' },
      place: null, iana: null, utcOffset: null, lat: null, lon: null, relationship: null, isSelf: true,
      aiAccess: false, createdAt: now, updatedAt: now, deletedAt: null
    }]));
    localStorage.setItem('obc_active_person_id_v1', 'per_noz');
  });
  await page.goto(`${baseUrl}/human-design`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-role="assumed-utc"]', { timeout: 20000 });
  const badge = await page.locator('[data-role="assumed-utc"]').textContent();
  check('Assumed-UTC chart shows "UTC+0 assumed · Set birth place"', badge === 'UTC+0 assumed · Set birth place', badge);
  check('Identity bar has zero inline style attributes', (await inlineStyles(page)) === 0);
  await page.screenshot({ path: join(SHOTS, '17-assumed-utc-badge-1280.png') });
  await page.click('[data-role="assumed-utc"]');
  await page.waitForSelector('#bf-place', { timeout: 5000 });
  check('The badge opens the birth editor', await page.locator('#bf-place').isVisible());
  await page.keyboard.press('Escape');

  // 4b. A hand-entered offset saved earlier survives a fix to the place text.
  await page.evaluate(() => {
    const now = new Date().toISOString();
    localStorage.setItem('obc_people_v1', JSON.stringify([{
      id: 'per_hand', name: 'Hand Offset', date: '1990-06-15', time: { certainty: 'exact', time: '14:30' },
      place: "Grandma's farm", iana: null, utcOffset: -6, lat: null, lon: null, relationship: null, isSelf: true,
      aiAccess: false, createdAt: now, updatedAt: now, deletedAt: null
    }]));
    localStorage.setItem('obc_active_person_id_v1', 'per_hand');
  });
  await page.goto(`${baseUrl}/human-design`, { waitUntil: 'networkidle' });
  await page.click('[data-action="edit-birth"]');
  await page.waitForSelector('#bf-place');
  await page.fill('#bf-place', "Grandma's farm, Kansas");
  check('Edit: a saved hand-entered offset is kept when the place text changes',
    (await page.inputValue('#bf-tz')) === '-6', await page.inputValue('#bf-tz'));
  await page.keyboard.press('Escape');

  // 5. Exact 09:00 Boulder birth: the Solar Plexus flips within 15 min but stays Defined.
  await page.evaluate(() => {
    const now = new Date().toISOString();
    localStorage.setItem('obc_people_v1', JSON.stringify([{
      id: 'per_bdr', name: 'Boundary', date: '1990-06-15', time: { certainty: 'exact', time: '09:00' },
      place: 'Boulder, Colorado, United States', iana: 'America/Denver', utcOffset: -6, lat: 40.015, lon: -105.2705,
      relationship: null, isSelf: true, aiAccess: false, createdAt: now, updatedAt: now, deletedAt: null
    }]));
    localStorage.setItem('obc_active_person_id_v1', 'per_bdr');
  });
  await page.goto(`${baseUrl}/human-design`, { waitUntil: 'networkidle' });
  await page.waitForSelector('svg [data-center="solar"]', { timeout: 20000 });
  const solar = await page.evaluate(() => {
    const svg = document.querySelector('svg [data-center="solar"]');
    const pills = [...document.querySelectorAll('[data-hd-center="solar"]')];
    return {
      defined: svg.getAttribute('data-defined'),
      dashed: svg.getAttribute('stroke-dasharray'),
      pills: pills.map((p) => `${p.className}|${p.textContent}`)
    };
  });
  check('Exact-time boundary center is drawn Defined (not hatched) on the Bodygraph',
    solar.defined === 'true' && !solar.dashed, JSON.stringify(solar));
  check('Its pill sits once, as Defined, with the * marker',
    solar.pills.length === 1 && /is-defined/.test(solar.pills[0]) && /is-ts/.test(solar.pills[0]) && /\*$/.test(solar.pills[0]), JSON.stringify(solar.pills));
  await page.screenshot({ path: join(SHOTS, '18-exact-boundary-center-1280.png') });

  check('Zero uncaught page errors', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

const persistDir = mkdtempSync(join(tmpdir(), 'natal-place-search-'));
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
  await run(baseUrl, browser);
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
