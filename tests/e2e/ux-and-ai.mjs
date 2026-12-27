#!/usr/bin/env node
/**
 * UX and AI end-to-end, against the built app on `wrangler dev --local`:
 *   - the brand mark opens Home: continue the active chart, switch to a saved one, or enter a new one
 *   - chart header: the name is the person switcher; Ask AI returns a grounded answer (HTTP 200) built
 *     from the person + whole chart; the Notes drawer adds and lists a note for this person
 *   - All Systems: tracing a planet fills the five-system readout and lights a pill on each plate
 *   - Connections: the 1:1 | Group toggle has the same box on /connections and /team (<= 1px), 1280 & 390
 *   - Export & AI: full detail + interpretations=1 carries complete placements and the tradition notes
 *   - People: the place & timezone check finds an unverified saved chart and resolves it
 *
 * Locally Ask runs on the deterministic mock gateway (no key); it is built from the same message
 * context the real gateway gets.
 *
 * Usage: npm run build && node tests/e2e/ux-and-ai.mjs [--save-walkthrough]
 * Screenshots: $TMPDIR/ux-and-ai-shots/ (or walkthrough/ux-and-ai/ with --save-walkthrough).
 */

import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SAVE = process.argv.includes('--save-walkthrough');
const SHOTS = SAVE ? join(ROOT, 'walkthrough', 'ux-and-ai') : join(process.env.TMPDIR || tmpdir(), 'ux-and-ai-shots');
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

const NOW = new Date().toISOString();
const person = (o) => ({ relationship: null, isSelf: false, aiAccess: false, createdAt: NOW, updatedAt: NOW, deletedAt: null, ...o });
const MAYA = person({
  id: 'per_maya', name: 'Maya Lin', date: '1990-04-12', time: { certainty: 'exact', time: '14:30' },
  place: 'New York, New York, United States', iana: 'America/New_York', utcOffset: -4, lat: 40.7128, lon: -74.006, isSelf: true
});
const RAVI = person({
  id: 'per_ravi', name: 'Ravi Shah', date: '1988-11-02', time: { certainty: 'exact', time: '06:15' },
  place: 'Mumbai, Maharashtra, India', iana: 'Asia/Kolkata', utcOffset: 5.5, lat: 19.076, lon: 72.8777
});
// Imported long ago: a place name but no coordinates or zone (the birth time was read as UTC).
const UNVERIFIED = person({
  id: 'per_lisbon', name: 'Ines Costa', date: '1979-03-21', time: { certainty: 'exact', time: '08:00' },
  place: 'Lisbon', iana: null, utcOffset: null, lat: null, lon: null
});

async function seed(ctx, people, activeId) {
  await ctx.addInitScript(([peopleJson, active]) => {
    if (sessionStorage.getItem('ux-and-ai-seeded')) return;
    sessionStorage.setItem('ux-and-ai-seeded', '1');
    localStorage.setItem('obc_people_v1', peopleJson);
    if (active) localStorage.setItem('obc_active_person_id_v1', active);
    else localStorage.removeItem('obc_active_person_id_v1');
    localStorage.removeItem('obc_notes_v1');
  }, [JSON.stringify(people), activeId]);
}

function watch(page, errors) {
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
}
const inlineStyles = (page) => page.evaluate(() => document.querySelectorAll('[style]').length);
const overflowX = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function desktopFlow(baseUrl, browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  await seed(ctx, [MAYA, RAVI], 'per_maya');
  const page = await ctx.newPage();
  const errors = [];
  watch(page, errors);

  // ---- Home ----
  await page.goto(`${baseUrl}/human-design`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-role="identity-bar"]');
  await page.click('.brand-link');
  await page.waitForSelector('[data-view="entry"][data-home="1"]');
  const home = await page.evaluate(() => ({
    url: location.pathname + location.search,
    continueText: document.querySelector('[data-role="home-continue"]')?.textContent || '',
    chips: [...document.querySelectorAll('[data-quick-person-id]')].map((b) => b.textContent.trim()),
    formVisible: Boolean(document.querySelector('#bf-date')?.offsetParent),
    importLink: document.querySelector('[data-link="import"]')?.getAttribute('href'),
    aiLink: document.querySelector('[data-link="connect-ai"]')?.getAttribute('href')
  }));
  check('Brand mark opens Home (/?home=1)', home.url === '/?home=1', home.url);
  check('Home: Continue card resumes the active chart (Maya Lin)', /Continue/.test(home.continueText) && /Maya Lin/.test(home.continueText), home.continueText);
  check('Home: saved charts are one click away (Ravi Shah chip)', home.chips.includes('Ravi Shah'), JSON.stringify(home.chips));
  check('Home: the new-chart form is open right there', home.formVisible);
  check('Home: Import CSV/JSON and Connect AI links', home.importLink === '/people?import=1' && home.aiLink === '/connect-ai', `${home.importLink} ${home.aiLink}`);
  await page.screenshot({ path: join(SHOTS, '01-home-1280.png') });
  await page.click('[data-role="home-continue"]');
  await page.waitForSelector('[data-view="chart"]');
  check('Continue lands back on the chart', /Maya Lin/.test(await page.locator('[data-role="identity-bar"]').innerText()));

  // ---- Chart header: person switcher ----
  await page.goto(`${baseUrl}/human-design`, { waitUntil: 'networkidle' });
  await page.click('[data-action="switch-person"]');
  const menu = await page.locator('[data-role="switch-person-menu"]').innerText();
  check('Name ▾ opens the switcher: people, + New chart, Edit birth details',
    /Maya Lin/.test(menu) && /Ravi Shah/.test(menu) && /\+ New chart/.test(menu) && /Edit birth details/.test(menu), menu);
  await page.click('[data-switch-person-id="per_ravi"]');
  await page.waitForFunction(() => /Ravi Shah/.test(document.querySelector('[data-action="switch-person"]')?.textContent || ''));
  check('Switching person redraws the chart for Ravi', true);
  await page.click('[data-action="switch-person"]');
  await page.click('[data-switch-person-id="per_maya"]');
  await page.waitForFunction(() => /Maya Lin/.test(document.querySelector('[data-action="switch-person"]')?.textContent || ''));
  const actions = await page.locator('[data-role="identity-bar"] .chart-identity-actions').innerText();
  check('Header actions read Ask AI · Notes · Compare · Export & AI ▾',
    /Ask AI/.test(actions) && /Notes/.test(actions) && /Compare/.test(actions) && /Export & AI/.test(actions), actions);
  const headerBox = await page.evaluate(() => {
    const bar = document.querySelector('[data-role="identity-bar"]');
    const acts = [...bar.querySelectorAll('.chart-identity-actions > *')].map((n) => Math.round(n.getBoundingClientRect().top));
    return { rows: new Set(acts).size };
  });
  check('Header actions sit on one row at 1280px', headerBox.rows === 1, JSON.stringify(headerBox));
  check('Edit birth details is one click (Edit beside the birth line)', (await page.locator('[data-action="edit-birth"]').count()) === 1);

  // ---- Ask AI ----
  await page.click('[data-action="chart-ask"]');
  await page.waitForSelector('[data-drawer="ask"]');
  check('Ask drawer offers "Continue in your own AI" and Connect AI',
    (await page.locator('[data-drawer="ask"] [data-action="ask-continue"]').count()) === 1
      && (await page.locator('[data-drawer="ask"] [data-link="connect-ai"]').count()) === 1);
  await page.fill('[data-drawer="ask"] input', 'What is my Human Design type and strategy?');
  const [askReq, askRes] = await Promise.all([
    page.waitForRequest((r) => r.url().includes('/api/v1/ask') && r.method() === 'POST'),
    page.waitForResponse((r) => r.url().includes('/api/v1/ask') && r.request().method() === 'POST'),
    page.click('[data-drawer="ask"] button[type="submit"]')
  ]);
  const sent = JSON.parse(askReq.postData() || '{}');
  const askJson = await askRes.json().catch(() => ({}));
  check('Ask sends the person (birth object) and focus { kind: chart, system: hd }',
    sent.person?.date === '1990-04-12' && sent.person?.lat === 40.7128 && sent.focus?.kind === 'chart' && sent.focus?.system === 'hd', JSON.stringify(sent));
  const factType = await page.evaluate(async () => {
    const res = await fetch('/api/v1/chart', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ person: { date: '1990-04-12', time: { certainty: 'exact', time: '14:30' }, lat: 40.7128, lon: -74.006, iana: 'America/New_York' }, system: 'hd' }) }).catch(() => null);
    const j = res && res.ok ? await res.json() : null;
    return j?.data?.facts?.find((f) => f.id === 'natal.hd.type')?.value || null;
  });
  const answer = askJson.answer || '';
  check('Ask answers HTTP 200', askRes.status() === 200, `${askRes.status()} ${JSON.stringify(askJson).slice(0, 300)}`);
  check('The answer is grounded in the chart (names the real Type and Strategy), not a refusal',
    /Type: /.test(answer) && /Strategy: /.test(answer) && (!factType || answer.includes(factType)) && !/can.t answer/i.test(answer),
    `type=${factType} answer=${answer.slice(0, 300)}`);
  await page.waitForSelector('[data-drawer="ask"] .serif');
  await page.screenshot({ path: join(SHOTS, '03-ask-answered-1280.png') });
  await page.keyboard.press('Escape');

  // ---- Notes drawer ----
  await page.click('[data-action="open-notes"]');
  await page.waitForSelector('[data-drawer="notes"]');
  await page.fill('#notes-quick-body', 'Waiting for the invitation felt right in the March talks.');
  await page.click('[data-action="save-quick-note"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-drawer="notes"] .note-mini').length === 1);
  const noteText = await page.locator('[data-drawer="notes"] [data-role="notes-list"]').innerText();
  check('Notes drawer adds the note and lists it pinned to this chart', /March talks/.test(noteText) && /Human Design chart/.test(noteText), noteText);
  await page.screenshot({ path: join(SHOTS, '02-chart-header-notes-1280.png') });
  await page.keyboard.press('Escape');
  check('Header Notes button shows the count', /Notes \(1\)/.test(await page.locator('[data-action="open-notes"]').innerText()));
  const storedNote = await page.evaluate(() => JSON.parse(localStorage.getItem('obc_notes_v1') || '[]')[0]);
  check('The note is saved for this person', storedNote?.personId === 'per_maya', JSON.stringify(storedNote));

  // ---- All Systems: trace a planet ----
  await page.goto(`${baseUrl}/all-systems`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-chord-body="sun"]');
  const intro = await page.locator('[data-role="chord-panel"] .chord-panel-intro').innerText();
  check('All Systems explains the planet bar', /Trace one planet across all 5 systems/.test(intro) && /Astrology, Human Design, Gene Keys, Astrocartography, and Vedic/.test(intro), intro);
  await page.click('[data-chord-body="sun"]');
  await page.waitForSelector('[data-role="chord-tracing"]');
  const trace = await page.evaluate(() => ({
    title: document.querySelector('[data-role="chord-tracing"]')?.textContent || '',
    cells: [...document.querySelectorAll('[data-trace-system]')].map((c) => `${c.dataset.traceSystem}=${c.textContent}`),
    pills: [...document.querySelectorAll('[data-role="chord-pill"]:not(.hidden)')].map((p) => `${p.dataset.system}=${p.textContent}`),
    litCards: [...document.querySelectorAll('[data-plate-card].chord-lit')].map((c) => c.dataset.plateCard)
  }));
  check('Readout says "Tracing Sun · <degree> <sign> (Tropical)"', /Tracing\s*Sun · \d+°\d\d′ Aries \(Tropical\)/.test(trace.title), trace.title);
  check('Five-system strip: Astrology, HD, Gene Keys, Astrocartography, Vedic', trace.cells.length === 5 && /^hd=.*Gate 42\.2/.test(trace.cells.find((c) => c.startsWith('hd=')) || ''), JSON.stringify(trace.cells));
  check('Every plate header shows what is lit there (5 pills, "☉ Sun: …")', trace.pills.length === 5 && trace.pills.every((p) => /=☉\uFE0E? Sun: /.test(p)), JSON.stringify(trace.pills));
  check('Lit plates get the ochre frame (>= 4 plates)', trace.litCards.length >= 4, JSON.stringify(trace.litCards));
  await page.screenshot({ path: join(SHOTS, '04-all-systems-traced-1280.png'), fullPage: false });
  await page.click('[data-chord-body="pluto"]');
  await page.waitForFunction(() => /Pluto/.test(document.querySelector('[data-role="chord-tracing"]')?.textContent || ''));
  const plutoGk = await page.locator('[data-trace-system="gk"]').innerText();
  check('A body a system does not use says so ("not mapped in Gene Keys")', /not mapped in Gene Keys/.test(plutoGk), plutoGk);
  // A house-system change redraws the readout, and Ask then sends the same house system.
  await page.click('[data-chord-body="mercury"]');
  await page.waitForFunction(() => /Mercury/.test(document.querySelector('[data-role="chord-tracing"]')?.textContent || ''));
  const wsHouse = await page.locator('[data-role="chord-pill"][data-system="tropical"]').innerText();
  await page.selectOption('[data-control="house-system"]', 'placidus');
  await page.waitForFunction(() => /House 9/.test(document.querySelector('[data-role="chord-pill"][data-system="tropical"]')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  const plHouse = await page.locator('[data-role="chord-pill"][data-system="tropical"]').innerText();
  check('Switching to Placidus redraws the traced house (Mercury: House 10 → House 9)', /House 10/.test(wsHouse) && /House 9/.test(plHouse), `${wsHouse} → ${plHouse}`);
  await page.click('[data-action="chart-ask"]');
  await page.waitForSelector('[data-drawer="ask"]');
  await page.fill('[data-drawer="ask"] input', 'Which house is my Mercury in?');
  const [hsReq] = await Promise.all([
    page.waitForRequest((r) => r.url().includes('/api/v1/ask') && r.method() === 'POST'),
    page.click('[data-drawer="ask"] button[type="submit"]')
  ]);
  const hsBody = JSON.parse(hsReq.postData() || '{}');
  check('Ask on All Systems sends the house system on screen (placidus) and focus profile', hsBody.houseSystem === 'placidus' && hsBody.focus?.kind === 'profile', JSON.stringify({ hs: hsBody.houseSystem, focus: hsBody.focus }));
  await page.keyboard.press('Escape');
  await page.selectOption('[data-control="house-system"]', 'whole-sign');

  // ---- Export & AI ----
  await page.goto(`${baseUrl}/human-design`, { waitUntil: 'networkidle' });
  await page.click('[data-action="export-menu"]');
  const menuText = await page.locator('[data-role="export-menu"]').innerText();
  check('Export & AI menu: share, .md, .json, options, Copy for AI, PNG, Print Folio',
    ['Copy share link', 'Download .md', 'Download .json', 'Full export & AI options', 'Copy for AI', 'Save PNG', 'Print Folio'].every((t) => menuText.includes(t)), menuText);
  const [quickMd] = await Promise.all([page.waitForEvent('download'), page.click('[data-export="md"]')]);
  const quickMdText = readFileSync(await quickMd.path(), 'utf8');
  check('One-click Download .md is full and carries the tradition notes', /## Grounded Tradition Notes & Interpretations/.test(quickMdText) && quickMdText.length > 6000, `${quickMdText.length} chars`);
  await page.click('[data-action="export-menu"]');
  await page.click('[data-export="options"]');
  await page.waitForSelector('[data-modal="export-options"]');
  const liveUrl = await page.locator('[data-role="export-live-url"]').innerText();
  check('Options default to all 5 systems, Full, with interpretations (live URL)', /detail=full/.test(liveUrl) && /interpretations=1/.test(liveUrl) && /\/chart\.md\?/.test(liveUrl), liveUrl);
  await page.screenshot({ path: join(SHOTS, '06-export-options-1280.png') });
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-export-action="md"]')]);
  const md = readFileSync(await dl.path(), 'utf8');
  const mdChecks = {
    notes: /## Grounded Tradition Notes & Interpretations/.test(md),
    channels: (md.match(/natal\.hd\.channel\./g) || []).length >= 3,
    spheres: (md.match(/natal\.gk\./g) || []).length >= 11,
    planets: ['natal.tropical.pluto', 'natal.tropical.houses', 'natal.vedic.ketu'].every((id) => md.includes(id))
  };
  check('Downloaded .md (all systems, full, notes) has complete placements + notes', Object.values(mdChecks).every(Boolean), JSON.stringify(mdChecks));
  const live = await page.evaluate(async (u) => {
    const r = await fetch(new URL(u).pathname + new URL(u).search);
    return { status: r.status, text: await r.text() };
  }, liveUrl);
  check('The live .md URL serves the same rich document (HTTP 200 + notes)', live.status === 200 && /## Grounded Tradition Notes & Interpretations/.test(live.text) && live.text.includes('natal.hd.channel.'), `${live.status} ${live.text.slice(0, 200)}`);
  await page.keyboard.press('Escape');

  check('Zero [style] attributes on the chart page', (await inlineStyles(page)) === 0);
  check('Zero page errors (desktop flow)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

async function toggleBox(page, url) {
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-role="connections-mode-toggle"]');
  return page.evaluate(() => {
    const r = document.querySelector('[data-role="connections-mode-toggle"]').getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
}
const boxDelta = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.w - b.w), Math.abs(a.h - b.h));

async function connectionsFlow(baseUrl, browser) {
  for (const [label, people] of [['0 people', []], ['2 saved people', [MAYA, RAVI]], ['3 saved people', [MAYA, RAVI, UNVERIFIED]]]) {
    for (const vp of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
      const ctx = await browser.newContext({ viewport: vp });
      await seed(ctx, people, people[0]?.id || null);
      const page = await ctx.newPage();
      const pair = await toggleBox(page, `${baseUrl}/connections`);
      if (label === '2 saved people') await page.screenshot({ path: join(SHOTS, `05-connections-1to1-${vp.width}.png`) });
      const group = await toggleBox(page, `${baseUrl}/team`);
      if (label === '2 saved people') await page.screenshot({ path: join(SHOTS, `05-connections-group-${vp.width}.png`) });
      const d = boxDelta(pair, group);
      check(`[${vp.width}] ${label}: 1:1 | Group toggle box identical on /connections and /team (Δ ${d.toFixed(2)}px)`, d <= 1, `${JSON.stringify(pair)} vs ${JSON.stringify(group)}`);
      check(`[${vp.width}] ${label}: no horizontal overflow on /team`, (await overflowX(page)) <= 0);
      await ctx.close();
    }
  }
}

async function mobileFlow(baseUrl, browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await seed(ctx, [MAYA, RAVI], 'per_maya');
  const page = await ctx.newPage();
  const errors = [];
  watch(page, errors);
  await page.goto(`${baseUrl}/?home=1`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-role="home-continue"]');
  check('[390] Home: no horizontal overflow', (await overflowX(page)) <= 0);
  await page.screenshot({ path: join(SHOTS, '01-home-390.png') });
  await page.goto(`${baseUrl}/human-design`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-role="identity-bar"]');
  const small = await page.evaluate(() => [...document.querySelectorAll('[data-role="identity-bar"] button')]
    .filter((b) => b.offsetParent && b.getBoundingClientRect().height < 44).map((b) => b.textContent.trim()));
  check('[390] Chart header: every button is a 44px touch target', small.length === 0, JSON.stringify(small));
  check('[390] Chart header: no horizontal overflow', (await overflowX(page)) <= 0);
  await page.screenshot({ path: join(SHOTS, '02-chart-header-390.png') });
  await page.click('[data-action="open-notes"]');
  await page.waitForSelector('[data-drawer="notes"]');
  await page.screenshot({ path: join(SHOTS, '02-notes-drawer-390.png') });
  await page.keyboard.press('Escape');
  await page.goto(`${baseUrl}/all-systems`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-chord-body="moon"]');
  await page.click('[data-chord-body="moon"]');
  await page.waitForSelector('[data-role="chord-tracing"]');
  check('[390] All Systems traced: no horizontal overflow', (await overflowX(page)) <= 0);
  await page.locator('[data-role="chord-notations"]').screenshot({ path: join(SHOTS, '04-all-systems-traced-390.png') });
  check('[390] Zero [style] attributes', (await inlineStyles(page)) === 0);
  check('[390] Zero page errors', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

async function peopleFlow(baseUrl, browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await seed(ctx, [MAYA, RAVI, UNVERIFIED], 'per_maya');
  const page = await ctx.newPage();
  const errors = [];
  watch(page, errors);
  await page.goto(`${baseUrl}/people`, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-role="place-check-banner"]', { timeout: 10000 }).catch(() => {});
  const banner = await page.locator('[data-role="place-check-banner"]').innerText().catch(() => '');
  check('People: the place & timezone check flags the 1 unverified chart', /\b1 saved chart/.test(banner), banner);
  await page.screenshot({ path: join(SHOTS, '07-people-place-check-1280.png') });
  await page.click('[data-action="resolve-saved-places"]');
  await page.waitForFunction(() => {
    const people = JSON.parse(localStorage.getItem('obc_people_v1') || '[]');
    const p = people.find((x) => x.id === 'per_lisbon');
    return Boolean(p?.iana && p?.lat != null) || Boolean(document.querySelector('[data-field="saved-place-choice"]'));
  }, null, { timeout: 20000 }).catch(() => {});
  let fixed = await page.evaluate(() => JSON.parse(localStorage.getItem('obc_people_v1') || '[]').find((x) => x.id === 'per_lisbon'));
  if (!fixed?.iana && (await page.locator('[data-field="saved-place-choice"]').count())) {
    const sel = page.locator('[data-field="saved-place-choice"]').first();
    const opts = await sel.locator('option').allTextContents();
    const idx = Math.max(1, opts.findIndex((t) => /Portugal/.test(t)));
    await sel.selectOption({ index: idx });
    await page.waitForTimeout(300);
    const apply = page.locator('[data-action="apply-saved-place"]');
    if (await apply.count()) await apply.first().click();
    await page.waitForTimeout(500);
    fixed = await page.evaluate(() => JSON.parse(localStorage.getItem('obc_people_v1') || '[]').find((x) => x.id === 'per_lisbon'));
  }
  check('Resolve places fixes Lisbon with a zone and coordinates (Europe/Lisbon)', fixed?.iana === 'Europe/Lisbon' && typeof fixed?.lat === 'number', JSON.stringify(fixed));
  check('Resolving keeps the person (same id, name)', fixed?.id === 'per_lisbon' && fixed?.name === 'Ines Costa');
  await page.screenshot({ path: join(SHOTS, '07-people-place-check-resolved-1280.png') });
  check('Zero page errors (people)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

const persistDir = mkdtempSync(join(tmpdir(), 'natal-ux-and-ai-'));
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
  const only = process.env.E2E_ONLY;
  if (!only || only === 'desktop') await desktopFlow(baseUrl, browser);
  if (!only || only === 'mobile') await mobileFlow(baseUrl, browser);
  if (!only || only === 'connections') await connectionsFlow(baseUrl, browser);
  if (!only || only === 'people') await peopleFlow(baseUrl, browser);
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
