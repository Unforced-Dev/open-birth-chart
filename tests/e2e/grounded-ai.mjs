#!/usr/bin/env node
/**
 * Grounded AI exports end to end, in Chromium against `wrangler dev --local` (the real app and worker).
 *   1. Connect your AI (1280): links ask for detail=full&interpretations=1; "Copy full chart +
 *      meanings" copies the nameless chart with its notes; honest privacy line           → 01
 *   2. Connect your AI (390): same card, no overflow                                       → 02
 *   3. The chart link's .md for an exact time: reading guide, "near a boundary", notes      → 03
 *   4. Ask AI: tighter Markdown spacing; an unsafe link shows only its label               → 04
 *   5. All Systems guide: the exact chart with a boundary rising sign says so; "Notes"      → 05
 *   6. Mobile: the reopen pill floats clear of the last row                                → 06
 * The model behind Ask is the one thing faked (page.route).
 * Screenshots: walkthrough/grounded-ai/.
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
const SHOTS = join(ROOT, 'walkthrough', 'grounded-ai');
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

const INGRID = { id: 'sample-exact-tromso', name: 'Ingrid Solheim', date: '1985-12-21', time: { certainty: 'exact', time: '10:15' }, iana: 'Europe/Oslo', lat: 69.6492, lon: 18.9553, place: 'Tromsø, Norway', relationship: 'self', isSelf: true };
const NOW = '2026-12-22T15:00:00Z';

// What a real model answer looks like: headings, bold, bullets, a link, a line break.
const AI_ANSWER = [
  '## The short version',
  'Your **Sun in Capricorn** in the 10th house asks for *steady, visible work*.',
  'It is a long game, not a sprint.',
  '',
  '### What to try this week',
  '- Pick **one** project to show',
  '- Rest before the push',
  '  - a real evening off counts',
  '',
  'More on the method: [how charts are computed](https://natal.unforced.dev/method).',
  '',
  '<img src=x onerror="window.__xss=1"> [bad](javascript:window.__xss=2)'
].join('\n');

async function seed(page, people, activeId) {
  await page.clock.setFixedTime(new Date(NOW));
  await page.addInitScript(({ ppl, active }) => {
    if (!localStorage.getItem('obc_people_v1')) {
      localStorage.setItem('obc_people_v1', JSON.stringify(ppl.map((p) => ({ ...p, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }))));
      if (active) localStorage.setItem('obc_active_person_id_v1', active);
    }
  }, { ppl: people, active: activeId });
}

/** The model call is the one system outside our control: answer it here, after `delayMs`. */
async function fakeAsk(page, { delayMs = 0 } = {}) {
  let release = null;
  const gate = delayMs < 0 ? new Promise((r) => { release = r; }) : null;
  await page.route('**/api/v1/ask', async (route) => {
    if (gate) await gate; else if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ answer: `${AI_ANSWER}\n\nContinue in your own AI →`, remaining: { day: 9 } }) });
  });
  return () => release?.();
}

async function audit(page) {
  return page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    // An empty style="" is left on form fields Chromium has filled; any real inline style counts.
    styles: [...document.querySelectorAll('[style]')].filter((n) => n.getAttribute('style').trim()).length,
    xss: window.__xss || 0
  }));
}

const persistDir = mkdtempSync(join(tmpdir(), 'natal-grounded-ai-e2e-'));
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

  // 1, 3, 4, 5 at 1280.
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseUrl });
    const page = await context.newPage();
    await seed(page, [INGRID], INGRID.id);
    await fakeAsk(page);

    // 5. The guide on All Systems, first visit: honest about the boundary rising sign.
    await page.goto(`${baseUrl}/compare`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-role="primer-mine"]');
    const pr = await page.evaluate(() => ({
      mine: document.querySelector('[data-role="primer-mine"]').textContent,
      text: document.querySelector('[data-role="primer"]').innerText,
      asc: [...document.querySelectorAll('body *')].some((n) => n.childElementCount === 0 && /29\.52/.test(n.textContent || ''))
    }));
    check('[primer] Exact chart with a boundary rising sign says so', pr.mine === 'Your chart has an exact time. Your rising sign sits right on a boundary (Taurus or Gemini), so we note both sides.', pr.mine);
    check('[primer] No "all of it holds"; "Notes (beside Ask AI)" matches the header', !/all of it holds/.test(pr.text) && /Notes \(beside Ask AI\)/.test(pr.text) && !/Notebook \(under More\)/.test(pr.text));
    check('[primer] The header button is called Notes', /^Notes/.test((await page.locator('[data-action="open-notes"]').first().innerText().catch(() => '')).trim()));
    await page.locator('[data-role="primer"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SHOTS, '05-primer-exact-boundary-1280.png'), fullPage: false });

    // 4. Ask AI: rendered Markdown, the unsafe link as its label only.
    await page.click('[data-action="chart-ask"]');
    await page.waitForSelector('[data-drawer="ask"] input');
    await page.fill('[data-drawer="ask"] input', 'What does my Sun ask of me this year?');
    await page.click('[data-drawer="ask"] button[type="submit"]');
    await page.waitForSelector('[data-drawer="ask"] [data-role="ask-answer"] .md-body');
    const md = await page.evaluate(() => {
      const body = document.querySelector('[data-drawer="ask"] [data-role="ask-answer"] .md-body');
      const h = body.querySelector('h4, h5');
      const after = h.nextElementSibling;
      const list = body.querySelector('ul');
      return {
        text: body.textContent,
        links: [...body.querySelectorAll('a')].map((n) => n.getAttribute('href')),
        headGap: Math.round(after.getBoundingClientRect().top - h.getBoundingClientRect().bottom),
        listGap: list.nextElementSibling ? Math.round(list.nextElementSibling.getBoundingClientRect().top - list.getBoundingClientRect().bottom) : null
      };
    });
    check('[ask] The unsafe link shows only its label, no raw syntax', /\bbad\b/.test(md.text) && !/javascript:|\]\(/.test(md.text), md.text.slice(-120));
    check('[ask] Only the safe link is a link', md.links.length === 1 && md.links[0] === 'https://natal.unforced.dev/method', JSON.stringify(md.links));
    check('[ask] Heading sits close to its paragraph (gap ≤ 6px)', md.headGap <= 6, `gap=${md.headGap}`);
    check('[ask] A list and the paragraph after read as one block (gap ≤ 8px)', md.listGap !== null && md.listGap <= 8, `gap=${md.listGap}`);
    check('[ask] No script ran', (await audit(page)).xss === 0);
    await page.screenshot({ path: join(SHOTS, '04-ask-markdown-spacing-1280.png'), fullPage: false });
    await page.click('[data-drawer="ask"] .ask-drawer-close');

    // 1. Connect your AI.
    await page.goto(`${baseUrl}/connect-ai`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-role="connect-copy-full"]');
    const c = await page.evaluate(() => {
      const card = document.querySelector('[data-role="connect-md-links"]');
      return {
        urls: [...card.querySelectorAll('code')].map((n) => n.textContent),
        buttons: [...card.querySelectorAll('[data-role="connect-copy-full"] button')].map((b) => b.textContent),
        privacy: card.querySelector('[data-role="md-link-privacy"]')?.textContent || ''
      };
    });
    check('[connect] Chart and timing links ask for detail=full&interpretations=1, no name',
      c.urls.length === 2 && c.urls.every((u) => /detail=full&interpretations=1/.test(u) && /neutral=1/.test(u) && !/Ingrid|[?&]n=/.test(u)), JSON.stringify(c.urls));
    check('[connect] "Copy full chart + meanings" and "Copy what’s active now + meanings"',
      c.buttons.join('|') === 'Copy full chart + meanings|Copy what’s active now + meanings', c.buttons.join('|'));
    check('[connect] Privacy line covers links and copies', /links and copies carry your birth date, time, and place \(no name\)/.test(c.privacy), c.privacy);
    await page.locator('[data-role="connect-md-links"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SHOTS, '01-connect-ai-grounded-1280.png'), fullPage: false });
    await page.click('[data-action="copy-full-chart"]');
    await page.waitForFunction(() => /copied/i.test(document.body.innerText), null, { timeout: 30000 }).catch(() => {});
    const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''));
    check('[connect] The copy is the whole chart with meanings and no name',
      /^# Birth chart: This chart/.test(clip) && /## How to read this \(for an AI\)/.test(clip) && /## Grounded Tradition Notes/.test(clip) && /Applies to: /.test(clip) && !/Ingrid/.test(clip) && clip.length > 20000,
      `len=${clip.length} head=${clip.slice(0, 80)}`);
    check('[connect] The copy says the exact time plainly', /Birth time 10:15 is recorded as exact/.test(clip) && !/time-sensitive|timeSensitive/.test(clip));

    // 3. What the chart link serves: the exact-time .md, grounded.
    const res = await fetch(c.urls[0]);
    const doc = await res.text();
    check('[chart.md] 200, reading guide before the facts, notes with "Applies to"',
      res.status === 200 && doc.indexOf('## How to read this (for an AI)') > 0 && doc.indexOf('## How to read this') < doc.indexOf('## What is certain') && /Applies to: /.test(doc), `status=${res.status}`);
    check('[chart.md] "recorded as exact" and "near a boundary", never "time-sensitive"',
      /Birth time 10:15 is recorded as exact, so all placements below are calculated for that minute\./.test(doc) && /sit near a boundary \(±15m\)/.test(doc) && !/time-sensitive|timeSensitive|taken as exact/.test(doc));
    check('[chart.md] No name', !/Ingrid/.test(doc));
    await page.goto(c.urls[0], { waitUntil: 'load' });
    await page.screenshot({ path: join(SHOTS, '03-chart-md-exact-preview-1280.png'), fullPage: false });
    const a = await audit(page);
    check('[1280] Zero overflow on the .md', a.overflow <= 0, JSON.stringify(a));
    await context.close();
  }

  // 2 and 6 at 390.
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light', hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await seed(page, [INGRID], INGRID.id);
    const release = await fakeAsk(page, { delayMs: -1 });

    await page.goto(`${baseUrl}/connect-ai`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-role="connect-copy-full"]');
    await page.locator('[data-role="connect-copy-full"]').scrollIntoViewIfNeeded();
    const m = await audit(page);
    const fits = await page.evaluate(() => [...document.querySelectorAll('[data-role="connect-copy-full"] button')].every((b) => b.getBoundingClientRect().right <= window.innerWidth));
    check('[390] Connect: zero overflow, zero inline [style], buttons inside the screen', m.overflow <= 0 && m.styles === 0 && fits, JSON.stringify({ ...m, fits }));
    await page.screenshot({ path: join(SHOTS, '02-connect-ai-390.png'), fullPage: false });

    // 6. The pill floats above the last row once you reach the end of a page.
    await page.goto(`${baseUrl}/astrology`, { waitUntil: 'networkidle' });
    await page.click('[data-action="chart-ask"]');
    await page.waitForSelector('[data-drawer="ask"] input');
    await page.fill('[data-drawer="ask"] input', 'Where should I put my energy?');
    await page.click('[data-drawer="ask"] button[type="submit"]');
    await page.waitForSelector('[data-role="ask-pending"]');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-action="ask-pill"]');
    release();
    await page.waitForSelector('[data-action="ask-pill"][data-state="ready"]');
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(300);
    const p = await page.evaluate(() => {
      const pill = document.querySelector('[data-action="ask-pill"]').getBoundingClientRect();
      const main = document.querySelector('.app-main');
      // Visible content only: a folded <details> still reports boxes for what it hides.
      const bottomOf = (root) => [...root.querySelectorAll('*')].filter((n) => n.getBoundingClientRect().height > 0 && n.checkVisibility())
        .reduce((m, n) => Math.max(m, n.getBoundingClientRect().bottom), 0);
      const last = Math.max(bottomOf(main), bottomOf(document.querySelector('.site-footer')));
      const bar = document.querySelector('.mobile-tabbar')?.getBoundingClientRect();
      return { pillTop: Math.round(pill.top), pillBottom: Math.round(pill.bottom), lastBottom: Math.round(last), barTop: bar ? Math.round(bar.top) : null, pad: getComputedStyle(document.querySelector('.site-footer')).paddingBottom };
    });
    check('[390] At the end of the page the last row and the footer links end above the pill', p.lastBottom <= p.pillTop, JSON.stringify(p));
    check('[390] The pill sits above the bottom bar', p.barTop === null || p.pillBottom <= p.barTop, JSON.stringify(p));
    await page.screenshot({ path: join(SHOTS, '06-ask-pill-padding-390.png'), fullPage: false });
    const a = await audit(page);
    check('[390] Zero inline [style], zero overflow', a.styles === 0 && a.overflow <= 0, JSON.stringify(a));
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

console.log(`\ngrounded-AI e2e: ${passes} passed, ${failures} failed.`);
process.exit(failures ? 1 : 0);
