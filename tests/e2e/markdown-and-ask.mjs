#!/usr/bin/env node
/**
 * Live Ask Markdown, pill, and Notebook polish end to end, in Chromium against `wrangler dev --local`.
 *   1. Ask AI renders Markdown (headings, bold, nested bullets, a safe link); HTML stays text  → 01
 *   2. Mobile: Esc while the answer is coming keeps it; the pill says so and reopens it        → 02
 *   3. Notebook renders the saved answer and a Markdown note                                   → 03
 *   4. The plain-English guide on All Systems: open the first time, folded after               → 04
 *   5. Connect your AI: chart/timing .md links above For developers, with the privacy line     → 05
 *   6. Settings: the digest card in plain words                                                → 06
 * The model behind Ask is the one thing faked (page.route); everything else is the real app.
 * Screenshots: walkthrough/markdown-and-ask/.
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
const SHOTS = join(ROOT, 'walkthrough', 'markdown-and-ask');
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

const persistDir = mkdtempSync(join(tmpdir(), 'natal-markdown-and-ask-e2e-'));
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

  // 1. Ask AI renders Markdown (1280), then Notebook shows the saved answer and a Markdown note.
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
    const page = await context.newPage();
    await seed(page, [INGRID], INGRID.id);
    await fakeAsk(page);
    await page.goto(`${baseUrl}/compare`, { waitUntil: 'networkidle' });

    // 4. The plain-English guide is open on a first visit to All Systems.
    await page.waitForSelector('[data-role="primer"]');
    const primer = await page.evaluate(() => {
      const d = document.querySelector('[data-role="primer"]');
      const plate = document.querySelector('[data-view="compare"] .plate-grid, [data-view="compare"] [data-plate-card]');
      return {
        open: d.open,
        text: d.innerText,
        plateTop: plate ? Math.round(plate.getBoundingClientRect().top) : null
      };
    });
    check('[primer] Open on the first All Systems visit', primer.open);
    check('[primer] Names the five lenses, birth time and how to use it',
      ['Astrology', 'Human Design', 'Gene Keys', 'Astrocartography', 'Vedic', 'Exact time', 'Rough time', 'No time', 'Ask AI', 'Notes'].every((w) => primer.text.includes(w)), primer.text.slice(0, 200));
    check('[primer] Charts still start on the first screen (plates top < 900px)', primer.plateTop !== null && primer.plateTop < 900, `plateTop=${primer.plateTop}`);
    await page.locator('[data-role="primer"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SHOTS, '04-primer-box-1280.png'), fullPage: false });

    // Ask AI: rendered headings, bold, bullets, links; HTML stays text.
    await page.click('[data-action="chart-ask"]');
    await page.waitForSelector('[data-drawer="ask"] input');
    await page.fill('[data-drawer="ask"] input', 'What does my Sun ask of me this year?');
    await page.click('[data-drawer="ask"] button[type="submit"]');
    await page.waitForSelector('[data-drawer="ask"] [data-role="ask-answer"] .md-body');
    const md = await page.evaluate(() => {
      const a = document.querySelector('[data-drawer="ask"] [data-role="ask-answer"]');
      return {
        h: [...a.querySelectorAll('h4, h5')].map((n) => n.textContent),
        strong: [...a.querySelectorAll('strong')].map((n) => n.textContent),
        li: a.querySelectorAll('li').length,
        nested: a.querySelectorAll('li ul').length,
        links: [...a.querySelectorAll('a')].map((n) => n.getAttribute('href')),
        img: a.querySelectorAll('img').length,
        raw: /\*\*|##/.test(a.querySelector('.md-body').textContent),
        footer: /Continue in your own AI →\s*$/.test(a.querySelector('.md-body').textContent)
      };
    });
    check('[ask] Headings render as headings', md.h.join('|') === 'The short version|What to try this week', md.h.join('|'));
    check('[ask] Bold renders as <strong>', md.strong.includes('Sun in Capricorn') && md.strong.includes('one'), md.strong.join('|'));
    check('[ask] Bullets render as a nested list', md.li === 3 && md.nested === 1, `li=${md.li} nested=${md.nested}`);
    check('[ask] Only the safe link is a link', md.links.length === 1 && md.links[0] === 'https://natal.unforced.dev/method', JSON.stringify(md.links));
    check('[ask] HTML and javascript: links stay inert text', md.img === 0 && (await audit(page)).xss === 0);
    check('[ask] No raw ** or ## left', !md.raw);
    await page.screenshot({ path: join(SHOTS, '01-ask-markdown-1280.png'), fullPage: false });

    // Save it, then add a Markdown note in the Notebook.
    await page.click('[data-drawer="ask"] [data-action="ask-save-note"]');
    await page.waitForSelector('[data-role="ask-saved"]');
    await page.click('[data-link="ask-open-notebook"]');
    await page.waitForSelector('[data-view="notebook"]');
    await page.fill('#nb-body', '### What I noticed\nThe **10th house** line rang true.\n\n- Show one thing\n- Then rest');
    await page.click('[data-action="create-note"]');
    await page.waitForSelector('[data-role="note-list"] .note-body h5');
    const nb = await page.evaluate(() => {
      const bodies = [...document.querySelectorAll('[data-role="note-list"] .note-body')];
      return {
        count: bodies.length,
        headings: bodies.flatMap((b) => [...b.querySelectorAll('h4, h5')].map((n) => n.textContent)),
        strong: bodies.flatMap((b) => [...b.querySelectorAll('strong')].map((n) => n.textContent)),
        raw: bodies.some((b) => /\*\*|##/.test(b.textContent)),
        img: document.querySelectorAll('[data-role="note-list"] img').length
      };
    });
    check('[notebook] The saved answer and the new note both show', nb.count === 2, `count=${nb.count}`);
    check('[notebook] Both render their Markdown', nb.headings.includes('What I noticed') && nb.headings.includes('The short version') && nb.strong.includes('10th house'), JSON.stringify(nb));
    check('[notebook] No raw markers, no HTML from the answer', !nb.raw && nb.img === 0);
    await page.screenshot({ path: join(SHOTS, '03-notebook-markdown-1280.png'), fullPage: false });
    const a = await audit(page);
    check('[1280] Zero inline [style], zero overflow', a.styles === 0 && a.overflow <= 0, JSON.stringify(a));

    // 4b. A second visit folds the guide to one quiet line.
    await page.goto(`${baseUrl}/compare`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-role="primer"]');
    check('[primer] Folded for a returning reader, with "Plain-English guide"', await page.evaluate(() => {
      const d = document.querySelector('[data-role="primer"]');
      return !d.open && d.querySelector('summary').innerText.includes('Plain-English guide');
    }));
    await page.goto(`${baseUrl}/astrology`, { waitUntil: 'networkidle' });
    check('[primer] Reachable from a system page', await page.locator('[data-role="primer"] summary').isVisible());

    // 5. Connect your AI: .md links above For developers.
    await page.goto(`${baseUrl}/connect-ai`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-role="connect-md-links"]');
    const c = await page.evaluate(() => {
      const card = document.querySelector('[data-role="connect-md-links"]');
      const dev = document.querySelector('[data-role="connect-developers"]');
      return {
        above: Boolean(card.compareDocumentPosition(dev) & Node.DOCUMENT_POSITION_FOLLOWING),
        heading: card.querySelector('h2').textContent,
        urls: [...card.querySelectorAll('code')].map((n) => n.textContent),
        privacy: card.querySelector('[data-role="md-link-privacy"]')?.textContent || ''
      };
    });
    check('[connect] Link card sits above For developers', c.above);
    check('[connect] Heading reads "Or copy a chart link to paste into any AI"', c.heading === 'Or copy a chart link to paste into any AI', c.heading);
    check('[connect] Chart and timing .md links for the chart on screen, no name',
      c.urls.length === 2 && /\/chart\.md\?d=1985-12-21/.test(c.urls[0]) && /\/timing\.md\?/.test(c.urls[1]) && c.urls.every((u) => !/Ingrid|[?&]n=/.test(u)), JSON.stringify(c.urls));
    check('[connect] Honest privacy line', c.privacy === 'These links and copies carry your birth date, time, and place (no name), so only paste them into an AI you trust.', c.privacy);
    const md1 = await (await fetch(c.urls[0])).text();
    check('[connect] The chart link serves the full chart as Markdown', /^#/m.test(md1) && md1.length > 2000 && !/Ingrid/.test(md1), `len=${md1.length}`);
    await page.locator('[data-role="connect-md-links"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SHOTS, '05-connect-ai-md-links-1280.png'), fullPage: false });

    // 6. Settings: the digest card in plain words (signed out, the wording still shows).
    await page.goto(`${baseUrl}/settings`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-role="digest-card"]');
    const d = await page.evaluate(() => {
      const card = document.querySelector('[data-role="digest-card"]');
      const sel = card.querySelector('#pref-digest');
      return {
        text: card.innerText,
        options: [...sel.options].map((o) => o.textContent),
        label: card.querySelector('label[for="pref-digest"]')?.textContent,
        fits: sel.scrollWidth <= sel.clientWidth + 1,
        selW: Math.round(sel.getBoundingClientRect().width)
      };
    });
    check('[settings] Options read "Off" and "On (confirm by email first)"', d.options.join('|') === 'Off|On (confirm by email first)', d.options.join('|'));
    check('[settings] Visible label', d.label === 'Peak emails', d.label);
    check('[settings] "within 3 days", no "±" or "double opt-in"', /within 3 days/.test(d.text) && !/±|double opt-in/.test(d.text));
    await page.selectOption('#pref-digest', 'peaks', { force: true }).catch(() => {});
    await page.locator('[data-role="digest-card"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SHOTS, '06-settings-digest-1280.png'), fullPage: false });
    await context.close();
  }

  // 2. Mobile: click away while the answer is coming; the pill keeps it and reopens it.
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light', hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await seed(page, [INGRID], INGRID.id);
    const release = await fakeAsk(page, { delayMs: -1 });
    await page.goto(`${baseUrl}/compare`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-role="primer"]');
    const mp = await page.evaluate(() => {
      const d = document.querySelector('[data-role="primer"]');
      return { open: d.open, summary: d.querySelector('summary').innerText.trim(), h: Math.round(d.getBoundingClientRect().height) };
    });
    check('[390] First visit on a phone: the guide is one clear "New to charts? Start here" line', !mp.open && /New to charts\? Start here/.test(mp.summary) && mp.h < 70, JSON.stringify(mp));
    await page.click('[data-action="chart-ask"]');
    await page.waitForSelector('[data-drawer="ask"] input');
    await page.fill('[data-drawer="ask"] input', 'Where should I put my energy?');
    await page.click('[data-drawer="ask"] button[type="submit"]');
    await page.waitForSelector('[data-role="ask-pending"]');
    await page.keyboard.press('Escape'); // or a tap outside
    await page.waitForSelector('[data-drawer="ask"]', { state: 'detached' });
    await page.waitForSelector('[data-action="ask-pill"][data-state="pending"]');
    check('[390] Closing while it runs shows "Answer coming"', /Answer coming/.test(await page.locator('[data-action="ask-pill"]').innerText()));
    release();
    await page.waitForSelector('[data-action="ask-pill"][data-state="ready"]');
    const pill = await page.evaluate(() => {
      const p = document.querySelector('[data-action="ask-pill"]').getBoundingClientRect();
      const bar = document.querySelector('.mobile-tabbar')?.getBoundingClientRect();
      return { text: document.querySelector('[data-action="ask-pill"]').innerText, bottom: p.bottom, barTop: bar?.top ?? null, w: p.width };
    });
    check('[390] The finished answer waits: "Answer ready"', /Answer ready/.test(pill.text), pill.text);
    check('[390] The pill sits above the bottom bar', pill.barTop === null || pill.bottom <= pill.barTop, JSON.stringify(pill));
    const a = await audit(page);
    check('[390] Zero inline [style], zero overflow', a.styles === 0 && a.overflow <= 0, JSON.stringify(a));
    await page.screenshot({ path: join(SHOTS, '02-ask-minimized-pill-390.png'), fullPage: false });

    // A reload of the tab keeps it.
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('[data-action="ask-pill"][data-state="ready"]', { timeout: 10000 }).catch(() => {});
    check('[390] After a reload the answer is still one tap away', await page.locator('[data-action="ask-pill"]').count() === 1);
    await page.click('[data-action="ask-pill"]');
    await page.waitForSelector('[data-drawer="ask"] [data-role="ask-answer"] h4');
    check('[390] The pill reopens straight to that answer', /You asked: Where should I put my energy\?/.test(await page.locator('[data-drawer="ask"]').innerText()));
    await page.click('[data-drawer="ask"] .ask-drawer-close');
    check('[390] Once read, the pill is gone', await page.locator('[data-action="ask-pill"]').count() === 0);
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

console.log(`\npolish-loop e2e: ${passes} passed, ${failures} failed.`);
process.exit(failures ? 1 : 0);
