#!/usr/bin/env node
/**
 * Private calendar address end to end, in Chromium against `wrangler dev --local` and a local D1.
 *   1. Signed out: Now offers the birth-details address and the download, as before
 *   2. Signed in at 1280: create (shown once), fetch the feed with no cookie, copy, rotate (the old
 *      address stops), reload (metadata only); screenshot 01
 *      and a redraw when the account finishes loading keeps a new address on screen
 *   3. Settings: the Calendar feed card beside the digest card; screenshot 03; revoke there ends the feed
 *   4. Signed in at 390: no overflow, 44px targets; screenshot 02
 *   5. The addresses or the account can't be read: Now says so, and never puts the birth-details address
 *      first; signed out elsewhere, a press says so and the page follows
 * Screenshots: walkthrough/calendar-token/.
 *
 * Run: npm run build && node tests/e2e/calendar-token.mjs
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
const SHOTS = join(ROOT, 'walkthrough', 'calendar-token');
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

const INGRID = { id: 'calendar-token-ingrid', name: 'Ingrid Solheim', date: '1985-12-21', time: { certainty: 'exact', time: '10:15' }, iana: 'Europe/Oslo', lat: 69.6492, lon: 18.9553, place: 'Tromsø, Norway', isSelf: true, relationship: 'self' };
const BIRTH = /1985|10:15|10%3A15|69\.6|Troms/;

async function newPage(width) {
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: 'light' });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await context.newPage();
  await page.addInitScript((p) => {
    if (!localStorage.getItem('obc_people_v1')) {
      localStorage.setItem('obc_people_v1', JSON.stringify([{ ...p, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }]));
      localStorage.setItem('obc_active_person_id_v1', p.id);
    }
  }, INGRID);
  return { context, page };
}

async function signIn(page, path, email) {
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

const act = (name) => `[data-action="cal-token-${name}"]`;
const CAL = '[data-role="now-calendar"]';
/** The feed as a calendar app fetches it: no cookie, no page. */
const fetchFeed = async (address) => {
  const res = await fetch(address);
  return { status: res.status, type: res.headers.get('content-type') || '', cache: res.headers.get('cache-control'), text: await res.text() };
};
const focused = (page) => page.evaluate(() => document.activeElement?.dataset?.action || document.activeElement?.tagName);
const layout = (page, scope) => page.evaluate((sel) => ({
  overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  styles: document.querySelectorAll('[style]').length,
  small: [...document.querySelectorAll(`${sel} button, ${sel} a, ${sel} summary, ${sel} input`)]
    .filter((n) => n.getClientRects().length && n.getBoundingClientRect().height < 44).map((n) => `${n.textContent || n.tagName} ${n.getBoundingClientRect().height}`)
}), scope);
const settle = (page) => page.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 10000 }).catch(() => {});

const persistDir = mkdtempSync(join(tmpdir(), 'natal-calendar-token-e2e-'));
let child = null;
let browser = null;
let baseUrl = process.env.SMOKE_BASE_URL || null;
try {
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

  const { context, page } = await newPage(1280);

  // 1. Signed out: as before, without waiting for the account answer
  let answer;
  const asked = new Promise((r) => { answer = r; });
  await page.route('**/api/me', async (r) => { await asked; await r.continue(); });
  await page.goto(`${baseUrl}/timing`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-action="now-subscribe"]');
  check('[signed out] The calendar row is there before the account answers', true);
  answer();
  await page.waitForLoadState('networkidle');
  await page.unroute('**/api/me');
  const out = await page.locator(CAL).innerText();
  check('[signed out] Subscribe, Copy address, Download .ics and what the address carries',
    ['Subscribe in your calendar', 'Copy address', 'Download .ics', 'What the address carries'].every((s) => out.includes(s)), out);
  check('[signed out] No private address offered', await page.locator(act('create')).count() === 0);

  // 2. Signed in: create, use, rotate
  await signIn(page, '/timing', 'ingrid@example.test');
  await page.waitForSelector(act('create'), { timeout: 15000 });
  check('[now] Says what the address holds before it is made', (await page.locator(CAL).innerText()).includes('This private address holds no birth details and can be revoked anytime.'));
  check('[now] The birth-details address is folded away', await page.locator('[data-action="now-subscribe"]').count() === 0 && !(await page.locator('[data-action="now-copy-feed"]').isVisible()));
  await page.click(act('create'));
  await page.waitForSelector('.cal-token-url');
  const first = await page.inputValue('.cal-token-url');
  const webcal = await page.getAttribute(act('subscribe'), 'href');
  check('[now] The address is the token and nothing else', /\/api\/timing\.ics\?token=[0-9a-f]{64}$/.test(first) && !BIRTH.test(first), first.replace(/token=.*/, 'token=…'));
  check('[now] Subscribe is the same address as webcal', webcal === first.replace(/^http:/, 'webcal:'));
  check('[now] Focus moves to Copy address', (await focused(page)) === 'cal-token-copy', await focused(page));
  await page.click(act('copy'));
  check('[now] Copy address copies it', (await page.evaluate(() => navigator.clipboard.readText())) === first);
  const feed = await fetchFeed(first);
  check('[feed] Opens with no cookie: text/calendar, private, with chapters',
    feed.status === 200 && /^text\/calendar/.test(feed.type) && feed.cache === 'private, no-store' && /BEGIN:VEVENT/.test(feed.text), `${feed.status} ${feed.type} ${feed.cache}`);
  check('[feed] No birth date, time or place in it', !/19851221|1985-12-21|10:15|Troms/.test(feed.text));
  await settle(page);

  await page.click(act('rotate'));
  check('[now] Rotate asks first, with focus on the answer', /old one stops working/.test(await page.locator('[data-role="cal-token"]').innerText()) && (await focused(page)) === 'cal-token-confirm');
  await page.click(act('cancel'));
  check('[now] Cancel keeps the address and returns focus', (await page.inputValue('.cal-token-url')) === first && (await focused(page)) === 'cal-token-rotate', await focused(page));
  await page.click(act('rotate'));
  await page.click(act('confirm'));
  await page.waitForFunction((old) => { const v = document.querySelector('.cal-token-url')?.value; return v && v !== old; }, first);
  const second = await page.inputValue('.cal-token-url');
  check('[feed] After Rotate the old address is a 404 and the new one works', (await fetchFeed(first)).status === 404 && (await fetchFeed(second)).status === 200);
  await settle(page);
  const wide = await layout(page, CAL);
  check('[now 1280] Zero overflow, zero inline [style]', wide.overflow <= 0 && wide.styles === 0, JSON.stringify(wide));
  await page.evaluate(() => { document.activeElement?.blur(); window.getSelection()?.removeAllRanges(); });
  await page.locator(CAL).evaluate((n) => n.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: join(SHOTS, '01-now-calendar-token-1280.png') });

  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector(act('rotate'));
  const again = await page.locator('[data-role="cal-token"]').innerText();
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  check('[now] After a reload: when it was made, Rotate and Revoke, never the address',
    /Private address made \w{3} \d+, \d{4}/.test(again) && await page.locator('.cal-token-url').count() === 0 && !(await page.content()).includes(second.split('token=')[1]), again);
  check('[now] The address is not kept in the browser', !stored.includes(second.split('token=')[1]));

  // The page redraws once the account has loaded: an address made just before must survive it
  let release;
  const held = new Promise((r) => { release = r; });
  await page.route('**/api/preferences', async (r) => { await held; await r.continue(); });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.click(act('rotate'));
  await page.click(act('confirm'));
  await page.waitForSelector('.cal-token-url');
  const third = await page.inputValue('.cal-token-url');
  await page.locator(CAL).evaluate((n) => { n.dataset.before = '1'; });
  release();
  await page.waitForFunction((sel) => { const n = document.querySelector(sel); return n && !n.dataset.before; }, CAL, { timeout: 15000 });
  await page.waitForLoadState('networkidle');
  check('[now] A redraw keeps the new address on screen', await page.locator('.cal-token-url').count() === 1 && (await page.inputValue('.cal-token-url')) === third && (await fetchFeed(third)).status === 200);
  await page.unroute('**/api/preferences');

  // 3. Settings
  await page.goto(`${baseUrl}/settings`, { waitUntil: 'networkidle' });
  const card = page.locator('[data-role="calendar-feed-card"]');
  await card.locator(act('revoke')).waitFor();
  check('[settings] The card names the person and the date', /Ingrid Solheim/.test(await card.innerText()) && /Private address made/.test(await card.innerText()), await card.innerText());
  await page.waitForFunction(() => /^Now: /.test(document.querySelector('[data-role="digest-state"]')?.textContent || ''), null, { timeout: 15000 });
  await page.locator('[data-role="digest-card"]').evaluate((n) => n.scrollIntoView({ block: 'start' }));
  await page.evaluate(() => window.scrollBy(0, -90));
  await page.screenshot({ path: join(SHOTS, '03-settings-calendar-feed-1280.png') });
  // A second person's address: a failed press returns to that person's button, not the first one's
  const made = await page.evaluate(async () => {
    const now = new Date().toISOString();
    const bo = { id: 'calendar-token-bo', name: 'Bo Reyes' };
    const people = JSON.parse(localStorage.getItem('obc_people_v1'));
    localStorage.setItem('obc_people_v1', JSON.stringify([...people, { ...people[0], ...bo, isSelf: false, relationship: 'friend', createdAt: now, updatedAt: now }]));
    return bo.id;
  });
  // The person has to reach the account before an address can be made for them
  const [synced] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/sync') && (r.request().postData() || '').includes(made), { timeout: 60000 }),
    page.reload({ waitUntil: 'networkidle' })
  ]);
  check('[settings] The second person syncs', synced.ok(), String(synced.status()));
  check('[settings] A second person gets their own address', await page.evaluate(async (id) => (await fetch('/api/v1/calendar-token', {
    method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ personId: id })
  })).status, made) === 201);
  await page.reload({ waitUntil: 'networkidle' });
  const bo = card.locator(`[data-person-id="${made}"]`);
  await bo.waitFor();
  await page.waitForTimeout(1000); // past the redraw that follows loading the account
  await page.route('**/api/v1/calendar-token?*', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"message":"Try again in a minute."}' }));
  await bo.locator(act('revoke')).click();
  await bo.locator(act('confirm')).click();
  await page.waitForFunction(() => document.activeElement?.dataset?.action === 'cal-token-revoke', null, { timeout: 10000 }).catch(() => {});
  check('[settings] A failed Revoke says so and goes back to that person’s button',
    (await page.evaluate(() => document.activeElement?.closest('[data-role="cal-token"]')?.dataset.personId)) === made && /Try again in a minute/.test((await page.locator('.toast').allTextContents()).join(' ')));
  await page.unroute('**/api/v1/calendar-token?*');
  await bo.locator(act('revoke')).click();
  await bo.locator(act('confirm')).click();
  await bo.waitFor({ state: 'detached' });
  check('[feed] Revoking one person’s address leaves the other’s', (await fetchFeed(third)).status === 200);

  await card.locator(act('revoke')).click();
  await card.locator(act('confirm')).click();
  await page.waitForFunction(() => /No private address yet/.test(document.querySelector('[data-role="calendar-feed-card"]')?.textContent || ''));
  check('[feed] Revoked in Settings: 404 at once', (await fetchFeed(third)).status === 404);

  // 5. The addresses can't be read
  await page.route('**/api/v1/calendar-token', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
  await page.goto(`${baseUrl}/timing`, { waitUntil: 'networkidle' });
  await page.waitForSelector(act('retry'));
  await page.waitForTimeout(1000); // past the redraw that follows loading the account
  check('[outage] Says it can’t be read, offers no Create', await page.locator(act('create')).count() === 0);
  await page.unroute('**/api/v1/calendar-token');
  await page.click(act('retry'));
  await page.waitForSelector(act('create'));
  check('[outage] Try again brings it back', true);
  let fail;
  const failing = new Promise((r) => { fail = r; });
  await page.route('**/api/me', async (r) => { await failing; await r.fulfill({ status: 500, body: '' }); });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector(CAL, { state: 'attached' });
  check('[outage] Before the account answers, a device that has synced is offered nothing', await page.locator('[data-action="now-subscribe"], [data-action="now-copy-feed"]').count() === 0);
  fail();
  await page.waitForFunction((sel) => /Can’t reach your account/.test(document.querySelector(sel)?.textContent || ''), CAL);
  check('[outage] An account check that fails with a 500 is not a sign-out either', await page.locator('[data-action="now-subscribe"]').count() === 0);
  await page.unroute('**/api/me');
  await page.route('**/api/me', (r) => r.fulfill({ status: 503, headers: { 'retry-after': '4' }, contentType: 'application/json', body: '{}' }));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction((sel) => /Can’t reach your account/.test(document.querySelector(sel)?.textContent || ''), CAL);
  check('[outage] Account unreachable: the birth-details address is not the main button', await page.locator('[data-action="now-subscribe"]').count() === 0 && !(await page.locator('[data-action="now-copy-feed"]').isVisible()));
  await page.unroute('**/api/me');
  await page.waitForSelector(act('create'), { timeout: 30000 });
  check('[outage] The account comes back: so does the private address', true);
  await page.waitForTimeout(1000);

  await page.evaluate(() => fetch('/api/auth/sign-out', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: '{}' }));
  await page.click(act('create'));
  await page.waitForSelector('[data-action="now-subscribe"]', { timeout: 15000 });
  check('[signed out elsewhere] A press says so, and Now follows', /signed out/i.test((await page.locator('.toast').allTextContents()).join(' ')), (await page.locator('.toast').allTextContents()).join(' '));
  await context.close();

  // 4. Phone
  {
    const { context: ctx, page: phone } = await newPage(390);
    await phone.goto(`${baseUrl}/settings`, { waitUntil: 'networkidle' });
    check('[settings signed out] Says to sign in', /Sign in above to use a private calendar address/.test(await phone.locator('[data-role="calendar-feed-card"]').innerText()));
    await signIn(phone, '/timing', 'phone@example.test');
    await phone.waitForSelector(act('create'), { timeout: 15000 });
    await phone.click(act('create'));
    await phone.waitForSelector('.cal-token-url');
    await settle(phone);
    const a = await layout(phone, CAL);
    check('[now 390] Zero overflow, zero inline [style]', a.overflow <= 0 && a.styles === 0, JSON.stringify(a));
    check('[now 390] Every control is at least 44px tall', a.small.length === 0, a.small.join(', '));
    await phone.mouse.move(0, 0);
    await phone.evaluate(() => { document.activeElement?.blur(); window.getSelection()?.removeAllRanges(); });
    await phone.locator(CAL).evaluate((n) => n.scrollIntoView({ block: 'center' }));
    await phone.screenshot({ path: join(SHOTS, '02-now-calendar-token-390.png') });
    await phone.click(`${CAL} summary`);
    const open = await layout(phone, CAL);
    check('[now 390] Other ways opens without overflow and keeps the download', open.overflow <= 0 && open.small.length === 0 && await phone.locator('[data-action="timing-ics"]').isVisible(), JSON.stringify(open));
    await ctx.close();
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

console.log(`\ncalendar token e2e: ${passes} passed, ${failures} failed.`);
process.exit(failures ? 1 : 0);
