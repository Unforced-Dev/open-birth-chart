#!/usr/bin/env node
/**
 * Now, the returning home on /timing, in Chromium against `wrangler dev --local`
 * serving the real built `app/dist/` (or SMOKE_BASE_URL).
 *
 * The browser clock is set, so "today" moves between visits as it would for a person:
 *   1. first visit (Nov 20): "First visit"; screenshot 04 at 390px
 *   2. return (Dec 22): what began, peaked, eased or ended since Nov 20; screenshots 01 (1280) and 02 (390)
 *   3. the Quiet Sky sample person on its quiet date: Quiet Sky, no empty question; screenshot 03
 * On each: heading "Now", today's sky line, order (sky → active → since → return → lenses), the
 * calendar feed (webcal, no name, no asOf) answers 200 text/calendar, the .ics download link still
 * works, zero inline [style], zero horizontal overflow, zero requests to other origins, and the
 * install manifest and icon load.
 *
 * Run: npm run build && node tests/e2e/timing-now.mjs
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
const SHOTS = join(ROOT, 'walkthrough', 'timing-now');
mkdirSync(SHOTS, { recursive: true });

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !detail ? '' : ` — ${detail}`}`);
  if (!ok) failures++;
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

const SAMPLES = {
  tromso: { id: 'sample-exact-tromso', name: 'Ingrid Solheim', date: '1985-12-21', time: { certainty: 'exact', time: '10:15' }, iana: 'Europe/Oslo', lat: 69.6492, lon: 18.9553, place: 'Tromsø, Norway', relationship: 'friend' },
  quiet: { id: 'sample-quiet-nyc', name: 'Ada Lindqvist', date: '1990-06-15', time: { certainty: 'exact', time: '14:30' }, iana: 'America/New_York', lat: 40.7128, lon: -74.006, place: 'New York, United States', relationship: 'friend', isSelf: false }
};

/** A person saved on this device, as the store keeps it; the page clock is set before load. */
async function openNow(context, baseUrl, person, isoNow) {
  const page = await context.newPage();
  const foreign = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (!['http:', 'https:'].includes(u.protocol)) return;
    if (u.origin !== new URL(baseUrl).origin) foreign.push(r.url());
  });
  await page.clock.setFixedTime(new Date(isoNow));
  await page.addInitScript(({ p }) => {
    if (!localStorage.getItem('obc_people_v1')) {
      localStorage.setItem('obc_people_v1', JSON.stringify([{ ...p, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }]));
      localStorage.setItem('obc_active_person_id_v1', p.id);
    }
  }, { p: person });
  await page.goto(`${baseUrl}/timing?system=all`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-role="now-home"]');
  return { page, foreign };
}

async function audit(page, foreign, label, baseUrl) {
  const a = await page.evaluate(() => {
    const order = ['now-sky-line', 'now-home', 'timing-lens-switcher', 'time-travel', 'timing-lens-panel']
      .map((r) => document.querySelector(`[data-role="${r}"]`));
    const nowOrder = ['now-active', 'now-quiet', 'now-since', 'now-question', 'now-return']
      .map((r) => [r, document.querySelector(`[data-role="${r}"]`)]).filter(([, n]) => n);
    const before = (x, y) => Boolean(x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING);
    return {
      h1: document.querySelector('[data-view="timing"] h1')?.textContent,
      sky: document.querySelector('[data-role="now-sky-line"]')?.textContent || '',
      pageOrder: order.every(Boolean) && order.every((n, i) => i === 0 || before(order[i - 1], n)),
      nowOrder: nowOrder.map(([r]) => r),
      nowOrdered: nowOrder.every(([, n], i) => i === 0 || before(nowOrder[i - 1][1], n)),
      styles: document.querySelectorAll('[data-view="timing"] [style]').length,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      emptyQuestion: [...document.querySelectorAll('[data-role="now-question"] p')].some((p) => !p.textContent.trim()),
      feed: document.querySelector('[data-action="now-subscribe"]')?.getAttribute('href') || '',
      ics: document.querySelector('[data-action="timing-ics"]')?.getAttribute('href') || '',
      manifest: document.querySelector('link[rel="manifest"]')?.getAttribute('href') || '',
      themeColor: [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => m.getAttribute('content')),
      banned: /\b(streak|badge|you'?re missing|horoscope|countdown)\b/i.test(document.querySelector('[data-role="now-home"]').textContent)
    };
  });
  check(`[${label}] Heading says Now`, a.h1 === 'Now', a.h1);
  check(`[${label}] Today's sky in one line (Sun, Moon, gates)`, /^Today’s sky Sun in \w+ · Moon in \w+ · Sun in Gate \d+\.\d, Earth in Gate \d+\.\d$/.test(a.sky), a.sky);
  check(`[${label}] Order: sky line, Now, lenses, Time Travel, lens panel`, a.pageOrder);
  check(`[${label}] Now order: active or quiet, since, (question), return`, a.nowOrdered && a.nowOrder[a.nowOrder.length - 1] === 'now-return', a.nowOrder.join(','));
  check(`[${label}] One theme-color, from the app's light theme`, a.themeColor.length === 1 && a.themeColor[0] === '#FAF8F4', JSON.stringify(a.themeColor));
  check(`[${label}] Zero inline [style]`, a.styles === 0, String(a.styles));
  check(`[${label}] Zero horizontal overflow`, a.overflow <= 0, `${a.overflow}px`);
  check(`[${label}] No empty question paragraph`, !a.emptyQuestion);
  check(`[${label}] No streak, badge, countdown or horoscope words`, !a.banned);
  check(`[${label}] Zero requests to other origins`, foreign.length === 0, foreign.slice(0, 3).join(' '));
  const feedUrl = new URL(a.feed.replace(/^webcal:/, 'http:'));
  check(`[${label}] Feed is webcal, no name, no asOf`, a.feed.startsWith('webcal://') && !feedUrl.searchParams.has('n') && !feedUrl.searchParams.has('asOf') && feedUrl.searchParams.get('neutral') === '1', a.feed);
  const feedRes = await fetch(`${baseUrl}${feedUrl.pathname}${feedUrl.search}`);
  const feedBody = await feedRes.text();
  check(`[${label}] Feed answers 200 text/calendar with no name in it`, feedRes.ok && /text\/calendar/.test(feedRes.headers.get('content-type')) && /BEGIN:VCALENDAR/.test(feedBody) && !/Ingrid|Ada Lindqvist/.test(feedBody), String(feedRes.status));
  const icsRes = await fetch(`${baseUrl}${a.ics}`);
  check(`[${label}] Download .ics still answers`, /\/api\/timing\.ics\?/.test(a.ics) && icsRes.ok && /BEGIN:VCALENDAR/.test(await icsRes.text()), a.ics);
  const man = await fetch(`${baseUrl}${a.manifest}`);
  const manJson = man.ok ? await man.json() : null;
  const icon = manJson ? await fetch(`${baseUrl}${manJson.icons.find((i) => i.sizes === '512x512').src}`) : null;
  check(`[${label}] Manifest and 512px icon load`, Boolean(manJson?.display === 'standalone' && icon?.ok && /image\/png/.test(icon.headers.get('content-type'))), a.manifest);
}

const persistDir = mkdtempSync(join(tmpdir(), 'natal-timing-now-e2e-'));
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

  for (const width of [390, 1280]) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: 'light' });
    // 1. First visit, Nov 20
    const first = await openNow(context, baseUrl, SAMPLES.tromso, '2026-11-20T15:00:00Z');
    const firstSince = await first.page.locator('[data-role="now-since"]').innerText();
    check(`[${width}] First visit says so`, /First visit\. We’ll note what shifts next time\./.test(firstSince), firstSince);
    await audit(first.page, first.foreign, `${width} first`, baseUrl);
    if (width === 390) await first.page.screenshot({ path: join(SHOTS, '04-now-first-visit-390.png'), fullPage: false });
    await first.page.close();

    // 2. Back on Dec 22: what changed since Nov 20
    const back = await openNow(context, baseUrl, SAMPLES.tromso, '2026-12-22T15:00:00Z');
    const since = await back.page.evaluate(() => ({
      visit: document.querySelector('[data-role="now-since"]')?.dataset.visit,
      text: document.querySelector('[data-role="now-since"]')?.innerText || '',
      changes: [...document.querySelectorAll('[data-now-change]')].map((n) => n.dataset.nowChange),
      active: document.querySelectorAll('[data-role="now-active"] [data-now-item]').length,
      systems: [...new Set([...document.querySelectorAll('[data-role="now-home"] [data-system-badge]')].map((n) => n.dataset.systemBadge))]
    }));
    check(`[${width}] Return visit lists what changed since Nov 20`, since.visit === 'changed' && /Last here on Nov 20, 2026\./.test(since.text) && since.changes.length > 0, JSON.stringify(since));
    check(`[${width}] Active for you lists items`, since.active > 0, String(since.active));
    // A same-day revisit keeps the comparison with Nov 20
    await back.page.reload({ waitUntil: 'networkidle' });
    await back.page.waitForSelector('[data-role="now-since"]');
    const again = await back.page.locator('[data-role="now-since"]').innerText();
    check(`[${width}] Same-day revisit still compares with Nov 20`, /Last here on Nov 20, 2026\./.test(again), again);
    await audit(back.page, back.foreign, `${width} return`, baseUrl);
    // A chapter name opens its detail panel, for today even when Time Travel was elsewhere
    await back.page.click('[data-jump-days="90"]');
    await back.page.click('[data-role="now-active"] .now-item-link');
    const delta = await back.page.locator('[data-role="scrub-delta"]').textContent();
    check(`[${width}] Opening a Now chapter brings Time Travel back to today`, delta === 'Today', delta);
    const panel = await back.page.waitForSelector('[data-role="detail-panel"], .detail-panel', { timeout: 5000 }).catch(() => null);
    check(`[${width}] A chapter in Now opens its detail panel`, Boolean(panel));
    await back.page.keyboard.press('Escape');
    await back.page.waitForTimeout(300);
    // All lens: Astrology, Human Design and Gene Keys together; Vedic folded
    const all = await back.page.evaluate(() => ({
      western: Boolean(document.querySelector('[data-role="timing-lens-panel"] [data-role="timing-lead-card"], [data-role="timing-lens-panel"] [data-role="timing-quiet-card"]')),
      sky: document.querySelector('[data-role="timing-sky-summary"] h2')?.textContent || '',
      vedicFolded: document.querySelector('[data-role="vedic-disclosure"]')?.open === false
    }));
    check(`[${width}] All lens: Astrology, Human Design & Gene Keys, Vedic folded`, all.western && /Human Design & Gene Keys/.test(all.sky) && all.vedicFolded, JSON.stringify(all));
    await back.page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
    await back.page.screenshot({ path: join(SHOTS, width === 1280 ? '01-now-1280.png' : '02-now-390.png'), fullPage: false });
    await back.page.close();
    await context.close();
  }

  // 3. Quiet Sky sample on its quiet date
  const qctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  const quiet = await openNow(qctx, baseUrl, SAMPLES.quiet, '2026-12-16T09:00:00Z');
  const q = await quiet.page.evaluate(() => ({
    quiet: document.querySelector('[data-role="now-quiet"]')?.innerText || '',
    question: Boolean(document.querySelector('[data-role="now-question"]')),
    active: Boolean(document.querySelector('[data-role="now-active"]'))
  }));
  check('[1280 quiet] Quiet Sky shows with its next chapter by name, nothing pressing', /Quiet Sky/.test(q.quiet) && /No slow planet is close to your chart today\./.test(q.quiet) && /Next chapter: [A-Z][^:@]+, from \w{3} \d+, \d{4}\./.test(q.quiet) && !/ch:|@/.test(q.quiet) && !q.active, q.quiet);
  check('[1280 quiet] No question block when no note carries one', !q.question);
  await audit(quiet.page, quiet.foreign, '1280 quiet', baseUrl);
  await quiet.page.screenshot({ path: join(SHOTS, '03-now-quiet-sky-1280.png'), fullPage: false });
  await qctx.close();
} finally {
  await browser?.close().catch(() => {});
  if (child) {
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 500));
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  rmSync(persistDir, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll Now checks passed');
process.exit(failures ? 1 : 0);
