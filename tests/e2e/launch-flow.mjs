#!/usr/bin/env node
/**
 * End-to-end launch flow in Chromium against `wrangler dev --local` and a local D1.
 *   1. A phone, signed out: enter a chart, read /connect, follow the AI's link, sign in from its page,
 *      press Connect; the AI asks what is active this week and gets that person's chart
 *   2. A second device with the same birth details signs in: one person, one Me, and the AI still answers
 *   3. Sign out and clear, then someone else signs in; on the other device sign out and keep a copy, then
 *      someone else signs in: no account holds another's charts or notes
 *   4. A new person with no chart is asked for it on the way to connecting; what is added while the account
 *      can't be reached stays that account's, and an open tab follows a sign-in made on an AI's page
 *   5. People: Me, hide from AI, Remove and Undo; Settings: the calendar address; delete the account
 * Screenshots at 390 and 1280: walkthrough/launch-flow/.
 *
 * Run: npm run build && node tests/e2e/launch-flow.mjs
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHOTS = join(ROOT, 'walkthrough', 'launch-flow');
mkdirSync(SHOTS, { recursive: true });

let failures = 0;
let passes = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !detail ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  if (ok) passes++; else failures++;
}

function getFreePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => res(port)); });
    srv.on('error', rej);
  });
}

async function waitForHealth(child, log) {
  for (let i = 0; i < 960; i++) {
    if (child.exitCode !== null) throw new Error(`wrangler dev exited early:\n${log.join('')}`);
    try { if ((await fetch(`${baseUrl}/api/health`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`wrangler dev did not become ready:\n${log.join('')}`);
}

const ADA = { name: 'Ada', date: '1990-06-15', time: '14:30', lat: '40.7128', lon: '-74.006', iana: 'America/New_York' };
const BO = { name: 'Bo', date: '1984-02-11', time: '07:05', lat: '51.5072', lon: '-0.1276', iana: 'Europe/London' };
const CY = { name: 'Cy', date: '1979-10-30', time: '22:40', lat: '35.6762', lon: '139.6503', iana: 'Asia/Tokyo' };
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

async function newDevice(width) {
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: 'light', reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.on('pageerror', (e) => check(`no script error (${e.message})`, false));
  return page;
}

async function fillBirth(page, b) {
  await page.fill('#bf-name', b.name);
  await page.fill('#bf-date', b.date);
  await page.fill('#bf-time', b.time);
  if (!await page.locator('#bf-lat').isVisible()) await page.click('[data-action="toggle-coordinates"]');
  await page.fill('#bf-lat', b.lat);
  await page.fill('#bf-lon', b.lon);
  await page.fill('#bf-iana', b.iana);
  await page.click('[data-action="submit-birth"]');
}
async function enterChart(page, b) {
  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await fillBirth(page, b);
  await page.waitForURL((u) => u.pathname !== '/');
}

/** Open the newest emailed link and press its button. */
async function followMail(page, email) {
  let link = null;
  for (let i = 0; i < 60 && !link; i++) {
    const r = await fetch(`${baseUrl}/api/dev/magic-link?email=${encodeURIComponent(email)}`);
    if (r.ok) link = (await r.json()).url; else await new Promise((res) => setTimeout(res, 150));
  }
  await page.goto(link, { waitUntil: 'domcontentloaded' });
  await page.click('a:has-text("Sign in to")');
}

const quiet = async (page) => { await page.waitForLoadState('networkidle'); await page.waitForTimeout(400); };

async function signInFromSettings(page, email) {
  await page.goto(`${baseUrl}/settings`, { waitUntil: 'networkidle' });
  await page.fill('#auth-email', email);
  await page.click('[data-role="sign-in-form"] button[type="submit"]');
  await page.waitForSelector('[data-role="link-sent"]');
  await followMail(page, email);
  await page.waitForURL((u) => u.pathname === '/chart' || u.pathname === '/');
  await quiet(page);
}

const account = (page) => page.evaluate(async () => {
  const id = (await (await fetch('/api/me')).json()).user?.id;
  const data = await (await fetch('/api/account', { headers: { 'x-obc-account': id } })).json();
  return { id, data };
});
const cards = (page) => page.locator('.person-card strong').allInnerTexts();

/** What an AI app does: register, send the person to `/authorize`, trade the code, call tools. */
async function connector() {
  const reg = await (await fetch(`${baseUrl}/oauth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' })
  })).json();
  const verifier = randomBytes(32).toString('base64url');
  const link = `${baseUrl}/authorize?${new URLSearchParams({
    response_type: 'code', client_id: reg.client_id, redirect_uri: CALLBACK, scope: 'charts:read charts:write notes:read notes:write', state: 'st4te',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${baseUrl}/mcp`
  })}`;
  return {
    link,
    async tools(code) {
      const token = (await (await fetch(`${baseUrl}/oauth/token`, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: CALLBACK, code_verifier: verifier, resource: `${baseUrl}/mcp` })
      })).json()).access_token;
      return async (name, args = {}) => {
        const res = await fetch(`${baseUrl}/mcp`, {
          method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
        });
        if (!res.ok) return { status: res.status, text: '' };
        const { result } = await res.json();
        return { status: 200, isError: Boolean(result?.isError), text: result?.content?.[0]?.text ?? '' };
      };
    }
  };
}
/** Press a button on the permission page; resolves to what the AI's site is sent back with. The site itself is never reached. */
async function pressAndReturn(page, label) {
  const [request] = await Promise.all([page.waitForRequest((r) => r.url().startsWith(CALLBACK)), page.click(`button:has-text("${label}")`)]);
  return new URL(request.url()).searchParams;
}

const layout = (page, scope = 'main') => page.evaluate((sel) => ({
  overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  styles: document.querySelectorAll('[style]').length,
  small: [...document.querySelectorAll(`${sel} button, ${sel} a.btn, ${sel} input:not([type=checkbox])`)]
    .filter((n) => n.getClientRects().length && n.getBoundingClientRect().height < 43.5).map((n) => `${(n.textContent || n.id).trim()} ${n.getBoundingClientRect().height}`)
}), scope);
const settle = (page) => page.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 12000 }).catch(() => {});
async function shot(page, name, { full = true } = {}) {
  await settle(page);
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: full, caret: 'initial' });
}
/** The same page at the other width, with whatever is on it. */
async function both(page, name, opts) {
  const { width } = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, `${name}-phone`, opts);
  const l = await layout(page);
  check(`[${name}] fits a phone, no inline styles`, l.overflow <= 0 && l.styles === 0, l);
  await page.setViewportSize({ width: 1280, height: 900 });
  await shot(page, `${name}-desktop`, opts);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  return l;
}

const persistDir = mkdtempSync(join(tmpdir(), 'natal-launch-flow-e2e-'));
let child = null;
let browser = null;
let baseUrl = null;
try {
  if (!existsSync(join(ROOT, 'app/dist/index.html'))) throw new Error('Run `npm run build` first.');
  execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'natal-staging', '--local', '--persist-to', persistDir],
    { cwd: ROOT, env: { ...process.env, CI: 'true', WRANGLER_HIDE_BANNER: 'true' }, stdio: 'pipe' });
  const port = await getFreePort();
  baseUrl = `http://localhost:${port}`;
  const log = [];
  child = spawn('npx', ['wrangler', 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port), '--local-upstream', `localhost:${port}`,
    '--persist-to', persistDir, '--var', `BETTER_AUTH_SECRET:${randomBytes(32).toString('hex')}`, '--var', 'LOCAL_TEST_MODE:true', '--var', 'DISABLE_RATE_LIMIT:true'],
  { cwd: ROOT, env: { ...process.env, WRANGLER_HIDE_BANNER: 'true', CI: 'true' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  child.stdout.on('data', (d) => log.push(d.toString()));
  child.stderr.on('data', (d) => log.push(d.toString()));
  await waitForHealth(child, log);

  const executablePath = [process.env.CHROME_PATH, '/usr/bin/chromium', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
  browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: true, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'] });

  // 1. Signed out on a phone → chart → /connect → the AI's link → sign in → Connect → the AI answers
  const phone = await newDevice(390);
  await phone.goto(`${baseUrl}/connect`, { waitUntil: 'networkidle' });
  check('[connect, no chart] says to enter birth details first', /First, enter your birth details/.test(await phone.locator('[data-role="connect-status"]').innerText()));
  await enterChart(phone, ADA);
  await phone.goto(`${baseUrl}/connect`, { waitUntil: 'networkidle' });
  check('[connect, signed out] says the chart is here and when you’ll sign in', /Ada’s chart is in this browser\. You’ll sign in when your AI asks\./.test(await phone.locator('[data-role="connect-status"]').innerText()));
  const small = (await both(phone, '01-connect')).small;
  check('[connect] buttons are finger-sized on a phone', small.length === 0, small);
  await phone.click('[data-ai="chatgpt"]');
  check('[connect, ChatGPT] leads with Copy my chart', /^Copy your chart/.test(await phone.locator('[data-role="connect-how"]').innerText()));
  await both(phone, '02-connect-chatgpt', { full: false });

  const claude = await connector();
  await phone.goto(claude.link, { waitUntil: 'networkidle' });
  await both(phone, '03-ai-sign-in');
  await phone.fill('#email', 'ada@example.test');
  await phone.click('#send');
  await phone.waitForSelector('#sent:not([hidden])');
  await both(phone, '04-check-your-email');
  await followMail(phone, 'ada@example.test');
  await phone.waitForSelector('.scopes', { timeout: 30000 });
  const consent = await phone.locator('body').innerText();
  check('[permission] names the chart, and that every AI sees it', /See my chart: Ada · /.test(consent) && /every AI you connect/.test(consent), consent);
  check('[permission] nothing private in the address', !/1990|14:30|40\.7/.test(phone.url()), phone.url());
  await both(phone, '05-permission');
  const code = (await pressAndReturn(phone, 'Connect')).get('code');
  const ask = await claude.tools(code);
  const week = await ask('get_timing', { detail: 'summary' });
  const who = await ask('get_my_context');
  check('[AI] “What is active for me this week?” answers from Ada’s chart', week.status === 200 && !week.isError && /1990-06-15|Ada/.test(week.text) && /Ada/.test(who.text), week.text.slice(0, 300));

  await phone.goto(`${baseUrl}/connect`, { waitUntil: 'networkidle' });
  await phone.waitForSelector('[data-role="connected-ai"]', { timeout: 15000 }).catch(() => {});
  check('[connect, connected] ready, and the AI is listed with its date',
    /Ready\. Your AI can see Ada’s chart\./.test(await phone.locator('[data-role="connect-status"]').innerText())
      && /reads charts.*Connected /s.test(await phone.locator('[data-role="connected-ai"]').innerText()), await phone.locator('main').innerText());
  await both(phone, '06-connected');

  // 2. A second device: the same birth details entered again, then signed in
  const laptop = await newDevice(1280);
  await enterChart(laptop, { ...ADA, name: 'Me' });
  await signInFromSettings(laptop, 'ada@example.test');
  await laptop.goto(`${baseUrl}/people`, { waitUntil: 'networkidle' });
  check('[second device] one person, one Me', (await cards(laptop)).length === 1 && await laptop.locator('[data-role="me-badge"]').count() === 1, await cards(laptop));
  const again = await ask('get_timing', { detail: 'summary' });
  check('[second device] the AI still answers', !again.isError && again.status === 200, `${again.status} ${again.text.slice(0, 300)}`);
  const adaNow = await account(laptop);
  check('[second device] the account holds one chart', adaNow.data.people.length === 1, adaNow.data.people?.map((p) => p.name));

  // 3a. Ada writes a note, signs out clearing the phone; Bo signs in there
  await phone.evaluate(() => { location.href = '/notebook'; });
  await quiet(phone);
  await phone.locator('main textarea').first().fill('Ada’s private note');
  await phone.locator('main form button[type="submit"]').first().click();
  await quiet(phone);
  check('[note] is on Ada’s account', /Ada’s private note/.test(JSON.stringify((await account(phone)).data.notes)));
  await phone.goto(`${baseUrl}/settings`, { waitUntil: 'networkidle' });
  await phone.click('[data-action="sign-out"]');
  await phone.waitForSelector('[data-action="sign-out-clear"]');
  await both(phone, '07-sign-out', { full: false });
  await phone.click('[data-action="sign-out-clear"]');
  await phone.waitForSelector('#auth-email');
  await quiet(phone);
  const left = await phone.evaluate(() => JSON.stringify({ ...localStorage }));
  check('[sign out, clear] nothing of Ada is left in the browser', !/Ada|1990-06-15|ada@/.test(left), left);

  await enterChart(phone, BO);
  await signInFromSettings(phone, 'bo@example.test');
  const bo = await account(phone);
  check('[Bo] holds only Bo, and no note', bo.data.people.map((p) => p.name).join() === 'Bo' && bo.data.notes.length === 0, bo.data);

  // 3b. Ada signs out on the laptop but keeps a copy; Cy signs in there
  const tab = await laptop.context().newPage(); // Ada's edit form is open in another tab
  await tab.goto(`${baseUrl}/people`, { waitUntil: 'networkidle' });
  await tab.click('.person-card button:has-text("Edit")');
  await tab.waitForSelector('[data-modal="birth-entry"]');
  await laptop.goto(`${baseUrl}/settings`, { waitUntil: 'networkidle' });
  await laptop.click('[data-action="sign-out"]');
  await laptop.click('[data-action="sign-out-keep"]');
  await laptop.waitForSelector('#auth-email');
  await signInFromSettings(laptop, 'cy@example.test');
  await tab.waitForFunction(() => !document.querySelector('[data-modal="birth-entry"]'), null, { timeout: 5000 }).catch(() => {});
  check('[other tab] Ada’s open form closes when someone else signs in', await tab.locator('[data-modal="birth-entry"]').count() === 0);
  await tab.close();
  const cy = await account(laptop);
  check('[Cy] signs in where Ada kept a copy: nothing of Ada’s joins', cy.data.people.length === 0 && cy.data.notes.length === 0, cy.data);
  await laptop.goto(`${baseUrl}/people`, { waitUntil: 'networkidle' });
  check('[Cy] sees no one of Ada’s', !/Ada/.test((await cards(laptop)).join()), await cards(laptop));
  await both(laptop, '08-set-aside');

  // 4. Cy has no chart: asked for it on the way to connecting
  const forCy = await connector();
  await laptop.goto(forCy.link, { waitUntil: 'domcontentloaded' });
  await laptop.waitForSelector('[data-view="connect-finish"] #bf-name', { timeout: 30000 });
  await both(laptop, '09-add-your-chart');
  await fillBirth(laptop, CY);
  await laptop.waitForSelector('.scopes', { timeout: 30000 });
  check('[new person] comes back to the permission page with the chart just entered', /See my chart: Cy · /.test(await laptop.locator('body').innerText()));
  const cancelled = await pressAndReturn(laptop, 'Cancel');
  check('[Cancel] goes back to the AI without connecting', cancelled.get('error') === 'access_denied' && !cancelled.get('code') && cancelled.get('state') === 'st4te', String(cancelled));

  // Ada again, on a fresh device: her account is as she left it
  const desk = await newDevice(1280);
  await signInFromSettings(desk, 'ada@example.test');
  const ada = await account(desk);
  check('[Ada] still holds only her own chart and note', ada.data.people.map((p) => p.name).length === 1 && ada.data.notes.length === 1 && !/Bo|Cy/.test(JSON.stringify(ada.data.people)), ada.data);

  // Someone signs in from an AI's page, which never loads the app: Ada had added a chart while her account
  // couldn't be reached, and the next account's owner has a tab open that isn't told.
  const shared = await newDevice(1280);
  await shared.waitForTimeout(61_000); // five sign-in emails a minute from one address, and the steps above sent them
  const signInFromAi = async (email) => {
    await shared.context().clearCookies();
    const aiTab = await shared.context().newPage();
    await aiTab.goto((await connector()).link, { waitUntil: 'networkidle' });
    await aiTab.fill('#email', email);
    await aiTab.click('#send');
    await aiTab.waitForSelector('#sent:not([hidden])');
    await followMail(aiTab, email);
    await aiTab.waitForSelector('.scopes', { timeout: 30000 });
    await aiTab.close();
  };
  await signInFromSettings(shared, 'ada@example.test');
  await shared.route('**/api/me', (r) => r.abort());
  await shared.goto(`${baseUrl}/?new=1`, { waitUntil: 'networkidle' });
  await fillBirth(shared, { ...CY, name: 'Eve' });
  await shared.waitForURL((u) => u.pathname !== '/');
  await shared.unroute('**/api/me');
  await signInFromAi('bo@example.test');
  await shared.goto(`${baseUrl}/people`, { waitUntil: 'networkidle' });
  await quiet(shared);
  const boToo = await account(shared);
  check('[account out of reach] what Ada added then stays out of Bo’s account, and is named', boToo.data.people.map((p) => p.name).join() === 'Bo'
    && /2 charts from another account|2 charts and 1 note from another account/.test(await shared.locator('[data-role="set-aside"]').innerText()), boToo.data.people);
  await signInFromAi('cy@example.test');
  check('[stale tab] still shows Bo until it asks for something', /Bo/.test((await cards(shared)).join()));
  await shared.evaluate(() => { history.pushState(null, '', '/notebook'); dispatchEvent(new PopStateEvent('popstate')); });
  await quiet(shared);
  await shared.evaluate(() => { history.pushState(null, '', '/people'); dispatchEvent(new PopStateEvent('popstate')); });
  await shared.locator('.person-card', { hasText: 'Cy' }).waitFor({ timeout: 20000 }).catch(() => {});
  check('[stale tab] opening the Notebook moves it to Cy', (await cards(shared)).join() === 'Cy', await cards(shared));

  // 5. People and Settings
  await desk.goto(`${baseUrl}/people`, { waitUntil: 'networkidle' });
  check('[People] says it is saved', /Saved to your account\./.test(await desk.locator('[data-role="people-saved"]').innerText()));
  await both(desk, '10-people');
  await desk.click('[data-action="remove-person"]');
  check('[Remove] takes the card away', await desk.locator('.person-card').count() === 0);
  await desk.click('.toast-action');
  check('[Undo] brings the person back as Me', await desk.locator('.person-card [data-role="me-badge"]').count() === 1);
  await quiet(desk);
  await desk.locator('.person-card input[type="checkbox"]').click();
  await quiet(desk);
  const hidden = await ask('get_profile');
  check('[hidden] the AI is told why, and where to change it', /hidden/i.test(hidden.text) && /\/people|\/connect/.test(hidden.text), hidden.text.slice(0, 300));
  await desk.goto(`${baseUrl}/connect`, { waitUntil: 'networkidle' });
  await desk.click('[data-action="let-ai-see-me"]');
  await quiet(desk);
  check('[Let my AI see it] works from Connect', !(await ask('get_profile')).isError);

  await desk.goto(`${baseUrl}/timing`, { waitUntil: 'networkidle' });
  await desk.click('[data-action="cal-token-create"]');
  await desk.waitForSelector('.cal-token-url');
  const feed = await desk.locator('.cal-token-url').inputValue();
  await desk.evaluate(() => { history.pushState(null, '', '/settings'); dispatchEvent(new PopStateEvent('popstate')); });
  await desk.waitForSelector('[data-role="calendar-feed-card"] .cal-token');
  check('[Settings] a new calendar address names its person', /Ada|Me/.test(await desk.locator('.cal-token-row strong').innerText()), await desk.locator('[data-role="calendar-feed-card"]').innerText());
  const cal = (await both(desk, '11-settings')).small.filter((t) => /Rotate|Revoke/.test(t));
  check('[Settings] Rotate and Revoke are finger-sized on a phone', cal.length === 0, cal);
  await desk.click('[data-action="cal-token-revoke"]');
  check('[Revoke] asks first', /Revoke this address\?/.test(await desk.locator('[data-role="calendar-feed-card"]').innerText()) && (await fetch(feed)).status === 200);
  await desk.click('[data-action="cal-token-cancel"]');
  await desk.click('[data-action="ask-delete-account"]');
  await desk.waitForSelector('[role="dialog"] .btn-danger');
  await both(desk, '12-delete-account', { full: false });
  await desk.click('[role="dialog"] .btn-danger');
  await desk.waitForSelector('#auth-email', { timeout: 20000 });
  await quiet(desk);
  const cut = await ask('get_my_context');
  check('[delete account] the AI and the calendar address stop', cut.status === 401 && (await fetch(feed)).status === 404, `${cut.status}`);
  const me = await desk.evaluate(async () => (await fetch('/api/me')).json());
  check('[delete account] signed out, and nothing left in this browser', !me.user && !/1990-06-15/.test(await desk.evaluate(() => JSON.stringify({ ...localStorage }))), me);

  // The sign-in email as it is sent
  const { sendMagicLinkEmail } = await import('../../worker/auth.js');
  let mail = null;
  await sendMagicLinkEmail({ SITE_ORIGIN: 'https://openbirthchart.com', EMAIL_FROM: 'hello@openbirthchart.com', SEND_EMAIL: { async send(m) { mail = m; } } },
    { email: 'ada@example.test', url: 'https://openbirthchart.com/auth/verify?token=preview' });
  const inbox = await newDevice(390);
  await inbox.setContent(`<!doctype html><meta name="viewport" content="width=device-width"><p>From: ${mail.from.name} &lt;${mail.from.email}&gt;<br>Subject: <b>${mail.subject}</b></p><hr>${mail.html}`);
  check('[email] is from Open Birth Chart', mail.from.name === 'Open Birth Chart' && /openbirthchart\.com/.test(mail.from.email), mail.from);
  await inbox.screenshot({ path: join(SHOTS, '13-email-phone.png') });
  await inbox.setViewportSize({ width: 1280, height: 600 });
  await inbox.screenshot({ path: join(SHOTS, '13-email-desktop.png') });
} catch (err) {
  console.error(err);
  failures++;
  for (const [i, p] of (browser?.contexts() ?? []).flatMap((c) => c.pages()).entries()) {
    console.error(`page ${i}: ${p.url()}`);
    await p.screenshot({ path: join(tmpdir(), `launch-flow-fail-${i}.png`) }).catch(() => {});
  }
} finally {
  await browser?.close();
  if (child) { try { process.kill(-child.pid, 'SIGTERM'); } catch {} }
  rmSync(persistDir, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
