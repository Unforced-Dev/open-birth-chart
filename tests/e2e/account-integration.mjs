#!/usr/bin/env node
/**
 * Now + Memory joined, in Chromium against `wrangler dev --local`.
 *   1. /timing at 1280: the nav, title, heading and share preview say "Now"; screenshot 01
 *   2. /timing at 390: the bottom bar says "Now", zero overflow; screenshot 02
 *   3. /timing with no chart yet: the empty page says "Now"
 *   4. Signed in, Settings' digest card reads, saves and re-reads through the shared client; screenshot 03
 *   5. Two saved people who share a birth: a chapter reading on Now names the one on screen by record id
 * Screenshots: walkthrough/account-integration/.
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHOTS = join(ROOT, 'walkthrough', 'account-integration');
mkdirSync(SHOTS, { recursive: true });

let failures = 0;
let passes = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !detail ? '' : ` — ${detail}`}`);
  if (ok) passes++; else failures++;
}

function getFreePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => res(port)); });
    srv.on('error', rej);
  });
}

function findChromePath() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  return ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => existsSync(p));
}

async function waitForHealth(baseUrl, child, log) {
  for (let i = 0; i < 960; i++) {
    if (child.exitCode !== null) throw new Error(`wrangler dev exited early:\n${log.join('')}`);
    try { if ((await fetch(`${baseUrl}/api/health`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`wrangler dev did not become ready:\n${log.join('')}`);
}

const INGRID = { id: 'sample-exact-tromso', name: 'Ingrid Solheim', date: '1985-12-21', time: { certainty: 'exact', time: '10:15' }, iana: 'Europe/Oslo', lat: 69.6492, lon: 18.9553, place: 'Tromsø, Norway', relationship: 'friend' };
// Same birth, another saved record: the reading must name this one, not the first match by birth.
const TWIN = { ...INGRID, id: 'account-integration-twin', name: 'Ingrid Twin', isSelf: true, relationship: 'self' };
const NOW = '2026-12-22T15:00:00Z';

async function seed(page, people, activeId) {
  await page.clock.setFixedTime(new Date(NOW));
  await page.addInitScript(({ ppl, active }) => {
    if (!localStorage.getItem('obc_people_v1')) {
      localStorage.setItem('obc_people_v1', JSON.stringify(ppl.map((p) => ({ ...p, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }))));
      if (active) localStorage.setItem('obc_active_person_id_v1', active);
    }
  }, { ppl: people, active: activeId });
}

async function signIn(page, baseUrl, path) {
  const email = `account-integration-${Date.now()}@example.test`;
  await page.evaluate(async ({ e, cb }) => fetch('/api/auth/sign-in/magic-link', {
    method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'include', body: JSON.stringify({ email: e, callbackURL: cb })
  }), { e: email, cb: path });
  let link = null;
  for (let i = 0; i < 40 && !link; i++) {
    const r = await fetch(`${baseUrl}/api/dev/magic-link?email=${encodeURIComponent(email)}`);
    if (r.ok) link = (await r.json()).url; else await new Promise((res) => setTimeout(res, 150));
  }
  await page.goto(link, { waitUntil: 'domcontentloaded' });
  await Promise.all([page.waitForURL((u) => u.pathname === path, { timeout: 15000 }), page.click('a:has-text("Sign in to")')]);
  await page.waitForLoadState('networkidle');
}

const persistDir = mkdtempSync(join(tmpdir(), 'natal-account-integration-e2e-'));
let child = null;
let browser = null;
try {
  let baseUrl = process.env.SMOKE_BASE_URL || null;
  if (!baseUrl) {
    if (!existsSync(join(ROOT, 'app/dist/index.html'))) throw new Error('Run `npm run build` first.');
    execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'natal-staging', '--local', '--persist-to', persistDir],
      { cwd: ROOT, env: { ...process.env, CI: 'true', WRANGLER_HIDE_BANNER: 'true' }, stdio: 'pipe' });
    const port = await getFreePort();
    baseUrl = `http://localhost:${port}`;
    const log = [];
    child = spawn('npx', ['wrangler', 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port), '--local-upstream', `localhost:${port}`,
      '--persist-to', persistDir, '--var', `BETTER_AUTH_SECRET:${randomBytes(32).toString('hex')}`, '--var', 'LOCAL_TEST_MODE:true'],
    { cwd: ROOT, env: { ...process.env, WRANGLER_HIDE_BANNER: 'true', CI: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => log.push(d.toString()));
    child.stderr.on('data', (d) => log.push(d.toString()));
    await waitForHealth(baseUrl, child, log);
  }

  const executablePath = findChromePath();
  browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: true });

  // 1–2. Now in the nav, the title and the heading, at both widths
  for (const width of [1280, 390]) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: 'light' });
    const page = await context.newPage();
    await seed(page, [INGRID], INGRID.id);
    await page.goto(`${baseUrl}/timing?system=all`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-role="now-home"]');
    const a = await page.evaluate(() => {
      const visible = (n) => n && n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden';
      return {
        desktop: [...document.querySelectorAll('.nav-link')].filter(visible).map((n) => n.textContent.trim()),
        mobile: [...document.querySelectorAll('.mobile-tab')].filter(visible).map((n) => n.textContent.replace(/[^\p{L} ]/gu, '').trim()),
        activeTab: [...document.querySelectorAll('a.mobile-tab, a.nav-link')].filter((n) => visible(n) && n.classList.contains('is-active')).map((n) => n.textContent.replace(/[^\p{L} ]/gu, '').trim()),
        h1: document.querySelector('[data-view="timing"] h1')?.textContent,
        title: document.title,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        styles: document.querySelectorAll('[style]').length,
        timingWord: /\bTiming\b/.test([...document.querySelectorAll('header, nav, .mobile-tab, h1')].map((n) => n.textContent).join(' '))
      };
    });
    if (width === 1280) {
      check('[1280] Desktop nav reads Chart · Now · Connections · People · ⋯', a.desktop.join(' · ') === 'Chart · Now · Connections · People · ⋯', a.desktop.join(' · '));
    } else {
      check('[390] Bottom bar reads Chart · Now · Connections · People · More', a.mobile.join(' · ') === 'Chart · Now · Connections · People · More', a.mobile.join(' · '));
    }
    check(`[${width}] Now is the current tab`, a.activeTab.includes('Now'), JSON.stringify(a.activeTab));
    check(`[${width}] Heading says Now`, a.h1 === 'Now', a.h1);
    check(`[${width}] Title is "Now — Open Birth Chart"`, a.title === 'Now — Open Birth Chart', a.title);
    check(`[${width}] No "Timing" left in the nav or heading`, !a.timingWord);
    check(`[${width}] Zero horizontal overflow`, a.overflow <= 0, `overflow=${a.overflow}`);
    check(`[${width}] Zero inline [style]`, a.styles === 0, `styles=${a.styles}`);
    await page.screenshot({ path: join(SHOTS, width === 1280 ? '01-now-nav-1280.png' : '02-now-nav-390.png'), fullPage: false });
    await context.close();
  }

  // 3. No chart yet: the empty page is Now too
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await page.goto(`${baseUrl}/timing`, { waitUntil: 'networkidle' });
    const h1 = await page.locator('[data-view="timing"] h1').textContent();
    check('[empty] Heading says Now with no chart yet', h1 === 'Now', h1);
    await context.close();
  }

  // Share preview: the server-rendered title and og:title
  {
    const html = await (await fetch(`${baseUrl}/timing?d=1985-12-21&t=10:15&tz=1&n=Ingrid+Solheim&lat=69.6492&lon=18.9553`)).text();
    const og = html.match(/<meta property="og:title" content="([^"]*)"/)?.[1] || '';
    check('[share] og:title says Now', og === 'Ingrid Solheim — Now', og);
    const plain = await (await fetch(`${baseUrl}/timing`)).text();
    check('[share] Plain /timing title says Now', /<title>Now — Open Birth Chart<\/title>/.test(plain), plain.match(/<title>[^<]*<\/title>/)?.[0]);
  }

  // 4–5. Signed in: the digest card in Settings, then a chapter reading names the saved record
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
    const page = await context.newPage();
    await seed(page, [INGRID, TWIN], TWIN.id);
    await page.goto(`${baseUrl}/settings`, { waitUntil: 'networkidle' });
    await signIn(page, baseUrl, '/settings');
    const state = page.locator('[data-role="digest-state"]');
    await page.waitForFunction(() => /^Now: /.test(document.querySelector('[data-role="digest-state"]')?.textContent || ''), null, { timeout: 15000 });
    check('[settings] Digest card reads the account setting (off for a new account)', (await state.textContent()) === 'Now: off.', await state.textContent());
    check('[settings] Select and Update are on once read', await page.locator('#pref-digest').isEnabled() && await page.locator('button:has-text("Update digest")').isEnabled());
    await page.selectOption('#pref-digest', 'peaks');
    const [post] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/v1/digest') && r.request().method() === 'POST'),
      page.click('button:has-text("Update digest")')
    ]);
    await page.waitForSelector('.toast');
    const toast = (await page.locator('.toast').allTextContents()).join(' | ');
    check('[settings] Update digest posts once and says what the server said',
      post.request().postDataJSON()?.cadence === 'peaks' && (post.ok() ? /confirmation|queued|check your email/i.test(toast) : toast.length > 0),
      `HTTP ${post.status()} toast=${toast}`);
    if (post.ok()) {
      await page.waitForFunction(() => /waiting for you to confirm/.test(document.querySelector('[data-role="digest-state"]')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
      check('[settings] The card shows the saved setting', /waiting for you to confirm/.test(await state.textContent()), await state.textContent());
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForFunction(() => /^Now: /.test(document.querySelector('[data-role="digest-state"]')?.textContent || ''), null, { timeout: 15000 });
      check('[settings] After a reload it reads back the same', /waiting for you to confirm/.test(await state.textContent()) && (await page.locator('#pref-digest').inputValue()) === 'peaks', await state.textContent());
    }
    await page.locator('[data-role="digest-card"]').scrollIntoViewIfNeeded();
    await page.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 10000 }).catch(() => {}); // let the toast leave
    await page.screenshot({ path: join(SHOTS, '03-settings-digest-1280.png'), fullPage: false });

    // Chapter reading from Now, with two saved people of the same birth and the second on screen
    await page.goto(`${baseUrl}/timing?system=astrology`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-role="timing-lead-card"] [data-action="chapter-reading"]', { timeout: 15000 });
    await page.click('[data-role="timing-lead-card"] [data-action="chapter-reading"]');
    await page.waitForSelector('[data-modal="reading-sheet"]');
    const gen = page.locator('[data-modal="reading-sheet"] button:has-text("Generate reading")');
    if (await gen.count()) {
      const [req] = await Promise.all([
        page.waitForRequest((r) => /\/api\/(v1\/)?readings$/.test(new URL(r.url()).pathname) && r.method() === 'POST', { timeout: 15000 }),
        gen.click()
      ]);
      const body = req.postDataJSON();
      check('[reading] A chapter reading on Now names the saved person on screen, not the first with that birth',
        body?.personId === TWIN.id, `personId=${body?.personId}`);
    } else {
      check('[reading] Generate reading is offered when signed in', false, (await page.locator('[data-modal="reading-sheet"]').innerText()).slice(0, 200));
    }
    await context.close();
  }
} catch (err) {
  console.error(err);
  failures++;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 400));
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  rmSync(persistDir, { recursive: true, force: true });
}

console.log(`\nintegration e2e: ${passes} passed, ${failures} failed.`);
process.exit(failures ? 1 : 0);
