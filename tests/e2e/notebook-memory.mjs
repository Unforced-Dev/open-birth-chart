#!/usr/bin/env node
/**
 * Notebook & pinned-notes memory end to end, against local `wrangler dev --local` serving the built app.
 *
 *  1. /connect-ai: three plain steps, "For developers" folded, no protocol words above the fold.
 *  2. Gene Keys: pin a note to Life's Work from its panel; the note box carries the one question and
 *     "Let my AI read this" (off); reopening the panel shows the note.
 *  3. /bond: Reading, Ask, Note, and Share (bond link, Copy for AI); keyboard opens and closes Share.
 *  4. Signed in: a bond reading and an Ask answer saved to the notebook both show on /notebook.
 *  5. Every page: no horizontal overflow, no inline [style], no page errors.
 * Screenshots go to walkthrough/notebook-memory/.
 *
 * Usage: npm run build && node tests/e2e/notebook-memory.mjs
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
const SHOTS = join(ROOT, 'walkthrough', 'notebook-memory');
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
const RAVI = {
  ...MAYA, id: 'per_ravi', name: 'Ravi', date: '1988-11-02', time: { certainty: 'exact', time: '06:15' }, place: 'Mumbai, India',
  iana: 'Asia/Kolkata', utcOffset: 5.5, lat: 19.076, lon: 72.8777, isSelf: false
};

const errors = [];
/** No sideways scroll and no inline style attributes on the page. */
async function layoutOk(page, label) {
  const r = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    styled: [...document.querySelectorAll('#app [style], [data-modal] [style], #detail-panel [style]')].map((n) => n.outerHTML.slice(0, 80))
  }));
  check(`${label}: no horizontal overflow, no inline [style]`, r.overflow <= 0 && r.styled.length === 0, JSON.stringify(r));
}

const persistDir = mkdtempSync(join(tmpdir(), 'natal-notebook-memory-'));
let child = null;
let browser = null;
try {
  execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'natal-staging', '--local', '--persist-to', persistDir],
    { cwd: ROOT, env: { ...process.env, CI: 'true', WRANGLER_HIDE_BANNER: 'true' }, stdio: 'pipe' });
  const port = await freePort();
  const baseUrl = `http://localhost:${port}`;
  const logs = [];
  child = spawn('npx', ['wrangler', 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port), '--local-upstream', `localhost:${port}`,
    '--persist-to', persistDir, '--var', `BETTER_AUTH_SECRET:${randomBytes(32).toString('hex')}`, '--var', 'LOCAL_TEST_MODE:true'],
  { cwd: ROOT, env: { ...process.env, WRANGLER_HIDE_BANNER: 'true', CI: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; ; i++) {
    if (child.exitCode !== null) throw new Error(`wrangler dev exited:\n${logs.join('')}`);
    try { if ((await fetch(`${baseUrl}/api/health`)).ok) break; } catch {}
    if (i > 960) throw new Error(`wrangler dev not ready:\n${logs.join('')}`);
    await new Promise((r) => setTimeout(r, 250));
  }

  browser = await chromium.launch({ executablePath: chromePath(), headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(([people, active]) => {
    if (localStorage.getItem('memory_seeded')) return;
    localStorage.setItem('memory_seeded', '1');
    localStorage.setItem('obc_people_v1', people);
    localStorage.setItem('obc_active_person_id_v1', active);
  }, [JSON.stringify([MAYA, RAVI]), MAYA.id]);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 40[134]/.test(m.text())) errors.push(`console: ${m.text()}`); });

  // 1. Connect AI
  for (const [width, shot] of [[1280, '01-connect-ai-1280.png'], [390, '02-connect-ai-390.png']]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto(`${baseUrl}/connect-ai`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-view="connect"]');
    const c = await page.evaluate(() => {
      const dev = document.querySelector('[data-role="connect-developers"]');
      return { h1: document.querySelector('h1')?.innerText, devOpen: dev?.open, visible: document.querySelector('[data-view="connect"]').innerText };
    });
    check(`[${width}] /connect-ai leads with "Connect your AI" and three steps; For developers folded`,
      c.h1 === 'Connect your AI' && c.devOpen === false && /Pick your AI/.test(c.visible) && /Copy this address/.test(c.visible) && /Try one question/.test(c.visible), JSON.stringify({ h1: c.h1, devOpen: c.devOpen }));
    check(`[${width}] no protocol words on screen until For developers opens`, !/\bRFC\b|OAuth|PKCE|MCP|mcp\.json/.test(c.visible), c.visible.match(/.{0,40}(RFC|OAuth|PKCE|MCP|mcp\.json).{0,40}/)?.[0]);
    await layoutOk(page, `[${width}] /connect-ai`);
    await page.screenshot({ path: join(SHOTS, shot), fullPage: true });
  }
  await page.click('[data-action="pick-ai"][data-ai="chatgpt"]');
  check('Picking ChatGPT shows its steps', /Copy my chart for ChatGPT[\s\S]*Plugins/.test(await page.innerText('[data-role="connect-how"]')));
  await page.click('[data-role="connect-developers"] > summary');
  check('For developers opens to the setup details', /RFC 9728/.test(await page.innerText('[data-role="connect-developers"]')));

  // 2. Pin a note to Life's Work from its panel, at phone width (the note box screenshot).
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${baseUrl}/gene-keys`, { waitUntil: 'networkidle' });
  await page.locator('[data-detail="sphere:life-work"]:visible').first().click();
  await page.waitForSelector('#detail-panel:not([hidden]) [data-role="dp-pinned-notes"]');
  check('Life\'s Work panel offers "Pin a note here" and no question outside the note box',
    (await page.locator('#detail-panel [data-action="dp-pin-note"]').innerText()) === 'Pin a note here'
      && (await page.locator('#detail-panel .dp-editorial-question').count()) === 0);
  await page.click('#detail-panel [data-action="dp-pin-note"]');
  await page.waitForSelector('[data-modal="note-composer"]');
  const modal = await page.evaluate(() => {
    const m = document.querySelector('[data-modal="note-composer"]');
    return { text: m.innerText, questions: m.querySelectorAll('[data-role="note-question"]').length, ai: m.querySelector('#nm-ai-access').checked };
  });
  // The library has no sphere questions yet (hexagram questions are empty): no empty question paragraph.
  check('Note box: "Let my AI read this" (off), at most one question, no protocol words',
    /Let my AI read this/.test(modal.text) && !modal.ai && modal.questions <= 1 && !/MCP|notes:read/.test(modal.text), JSON.stringify(modal));
  await page.fill('#nm-body', 'Work that feels like play shows up when I stop proving myself.');
  await layoutOk(page, '[390] note box');
  await page.screenshot({ path: join(SHOTS, '04-note-modal-390.png') });
  await page.click('[data-action="save-note"]');
  await page.waitForSelector('#detail-panel [data-role="dp-pinned-notes"] .dp-note');
  check('The pinned note shows in the panel right away', /stop proving myself/.test(await page.innerText('#detail-panel [data-role="dp-pinned-notes"]')));
  await page.keyboard.press('Escape');
  await page.goto(`${baseUrl}/gene-keys`, { waitUntil: 'networkidle' });
  await page.locator('[data-detail="sphere:life-work"]:visible').first().click();
  await page.waitForSelector('#detail-panel [data-role="dp-pinned-notes"] .dp-note');
  check('Coming back to Life\'s Work shows the note again', /stop proving myself/.test(await page.innerText('#detail-panel [data-role="dp-pinned-notes"]')));
  await page.keyboard.press('Escape');

  // 2b. A timing chapter: its question shows in the note box only, never in the panel.
  await page.goto(`${baseUrl}/timing?system=all`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-detail^="chapter:"]', { timeout: 20000 }).catch(() => {});
  const chapterTrigger = page.locator('[data-detail^="chapter:"]:visible').first();
  if (await chapterTrigger.count()) {
    await chapterTrigger.click();
    await page.waitForSelector('#detail-panel:not([hidden]) [data-action="dp-write-note"]');
    await page.waitForFunction(() => !document.querySelector('#detail-panel .dp-editorial-slot')?.innerText?.includes('Loading'), null, { timeout: 10000 }).catch(() => {});
    const inPanel = await page.locator('#detail-panel .dp-editorial-question').count();
    await page.click('#detail-panel [data-action="dp-write-note"]');
    await page.waitForSelector('[data-modal="note-composer"]');
    const q = await page.evaluate(() => [...document.querySelectorAll('[data-modal="note-composer"] .hero-question')].map((n) => n.textContent.trim()));
    // The library carries no questions today (all null), so the box has none; never an empty paragraph.
    check('Timing chapter: no question in the panel, at most one in the note box, never empty', inPanel === 0 && q.length <= 1 && q.every(Boolean), JSON.stringify({ inPanel, q }));
    await page.click('[data-modal="note-composer"] button:has-text("Cancel")');
    await page.keyboard.press('Escape');
  } else {
    check('Timing chapter trigger found', false, 'no [data-detail^="chapter:"] on /timing');
  }

  // 3. Bond actions
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${baseUrl}/bond`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.bond-toolbar');
  const labels = await page.$$eval('.bond-toolbar > button, .bond-toolbar > .menu-wrap > button', (bs) => bs.map((b) => b.innerText.trim()));
  check('Bond row: Reading, Ask, Note, Share', JSON.stringify(labels) === JSON.stringify(['Reading', 'Ask', 'Note', 'Share ▾']), JSON.stringify(labels));
  await page.focus('[data-action="bond-share-menu"]');
  await page.keyboard.press('ArrowDown');
  const focused = await page.evaluate(() => document.activeElement?.dataset?.action);
  check('Keyboard: ArrowDown opens Share and focuses its first item', focused === 'bond-copy-link', focused);
  await page.keyboard.press('ArrowDown');
  check('Keyboard: ArrowDown moves to Copy for AI', (await page.evaluate(() => document.activeElement?.dataset?.action)) === 'bond-prompt-card');
  await layoutOk(page, '[1280] /bond');
  await page.locator('.bond-toolbar').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, '05-bond-actions-1280.png') });
  await page.keyboard.press('Escape');
  check('Escape closes Share and returns focus to it',
    (await page.evaluate(() => document.activeElement?.dataset?.action)) === 'bond-share-menu'
      && (await page.locator('[data-role="bond-share-menu"]').isHidden()));

  // 4. Sign in, make a bond reading and save an Ask answer, then find both in the Notebook.
  const email = `notebook-memory-${Date.now()}@example.test`;
  await page.evaluate(async (e) => fetch('/api/auth/sign-in/magic-link', {
    method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'include', body: JSON.stringify({ email: e, callbackURL: '/bond' })
  }), email);
  let link = null;
  for (let i = 0; i < 40 && !link; i++) {
    const r = await fetch(`${baseUrl}/api/dev/magic-link?email=${encodeURIComponent(email)}`);
    if (r.ok) link = (await r.json()).url; else await new Promise((res) => setTimeout(res, 150));
  }
  await page.goto(link, { waitUntil: 'domcontentloaded' });
  await Promise.all([page.waitForURL((u) => u.pathname === '/bond', { timeout: 15000 }), page.click('a:has-text("Sign in to")')]);
  await page.waitForSelector('.bond-toolbar');
  await page.waitForFunction(() => !document.querySelector('.account-chip')?.textContent?.includes('Sign in'), null, { timeout: 5000 }).catch(() => {});

  await page.click('[data-action="bond-reading"]');
  await page.waitForSelector('[data-modal="reading-sheet"]');
  const gen = page.locator('[data-modal="reading-sheet"] button:has-text("Generate reading")');
  if (await gen.count()) {
    await gen.click();
    await page.waitForFunction(() => {
      const t = document.querySelector('[data-modal="reading-sheet"]')?.innerText || '';
      return /Written by an AI model|resting|could not|allowance|still being written/i.test(t);
    }, null, { timeout: 30000 }).catch(() => {});
  }
  const readingText = await page.locator('[data-modal="reading-sheet"]').innerText().catch(() => '');
  check('A bond reading is generated (mock gateway)', /Written by an AI model/.test(readingText), readingText.slice(0, 200));
  await page.keyboard.press('Escape');

  await page.click('[data-action="bond-ask"]');
  await page.waitForSelector('[data-drawer="ask"] input');
  await page.fill('[data-drawer="ask"] input', 'Where do we meet most easily?');
  await page.press('[data-drawer="ask"] input', 'Enter');
  await page.waitForSelector('[data-drawer="ask"] [data-role="ask-answer"], [data-drawer="ask"] .card-sunken', { timeout: 30000 });
  const hasSave = await page.locator('[data-drawer="ask"] [data-action="ask-save-note"]').count();
  check('Ask answer offers "Save to notebook"', hasSave === 1, await page.locator('[data-drawer="ask"]').innerText());
  if (hasSave) {
    await page.click('[data-drawer="ask"] [data-action="ask-save-note"]');
    check('Saving says so and links to the Notebook', /Saved to your notebook/.test(await page.innerText('[data-drawer="ask"] [data-role="ask-saved"]')));
    await page.click('[data-drawer="ask"] [data-link="ask-open-notebook"]');
  } else {
    await page.goto(`${baseUrl}/notebook`, { waitUntil: 'networkidle' });
  }
  await page.waitForSelector('[data-view="notebook"]');
  check('"Open Notebook" closes the Ask drawer', (await page.locator('[data-drawer="ask"]').count()) === 0);
  await page.waitForFunction(() => !/Loading your readings/.test(document.querySelector('[data-role="past-readings"]')?.innerText || ''), null, { timeout: 15000 });
  const nb = await page.evaluate(() => ({
    h1: document.querySelector('h1')?.innerText,
    readings: document.querySelectorAll('[data-role="past-readings"] details').length,
    readingsText: document.querySelector('[data-role="past-readings"]')?.innerText,
    notes: document.querySelector('[data-role="note-list"]')?.innerText
  }));
  const stored = await page.evaluate(async () => (await (await fetch('/api/v1/readings', { credentials: 'include' })).json()).readings?.[0]);
  check('The reading is stored under the saved people\'s ids', stored?.personId === 'per_maya' && stored?.otherPersonId === 'per_ravi', JSON.stringify({ personId: stored?.personId, otherPersonId: stored?.otherPersonId }));
  check('Notebook is titled "Notebook"', nb.h1 === 'Notebook', nb.h1);
  check("Past readings lists the bond reading, named by the people in it", nb.readings >= 1 && /Maya & Ravi/.test(nb.readingsText), nb.readingsText);
  check('Notes list holds the saved Ask answer and the pinned note',
    /Asked: Where do we meet most easily\?/.test(nb.notes) && /stop proving myself/.test(nb.notes), nb.notes?.slice(0, 400));
  await layoutOk(page, '[1280] /notebook');
  await page.screenshot({ path: join(SHOTS, '03-notebook-1280.png'), fullPage: true });

  check('Zero page errors or CSP violations', errors.length === 0, errors.join('\n'));
} catch (err) {
  failed++;
  console.error(err);
} finally {
  await browser?.close().catch(() => {});
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 400));
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  rmSync(persistDir, { recursive: true, force: true });
}
console.log(`\nmemory e2e: ${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
