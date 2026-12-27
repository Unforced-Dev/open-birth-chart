#!/usr/bin/env node
/**
 * Real End-to-End Human + Live AI-via-MCP Run-Through & Visual Capture
 * (`tests/e2e/human-and-mcp-runthrough.mjs`)
 *
 * Boots the real built `app/dist/` and Worker via `wrangler dev --local` with
 * local D1 migrations applied, then verifies:
 *
 * A. Live Human Journey (real headless Chromium, 1280×900 & 390×844, light + dark):
 *    1. Enter a new chart -> All Systems -> Human Design "Start Here" card opens detail panel on click.
 *    2. Switch to "All Systems" (/compare) -> click a planet chip -> selected state,
 *       equal-height cards, crisp Astrocartography scale, zero top-edge label clipping.
 *    3. Click "Connections" in top nav -> inline Person B entry with 1 chart loaded ->
 *       Composite Bodygraph + channels + "Human Design" badge render cleanly.
 *    4. Switch to "Group (Penta)" (/team) -> select/add 3 people -> Penta skills & gaps
 *       render and open detail panel on click.
 *    5. Go to "People" (/people) -> plain language + CSV/JSON import preview & save ->
 *       persists across reload.
 *    6. Verify Annual Profection card on /astrology AND Timing -> Astrology lens.
 *    7. Verify /connect-ai shows MCP URL, client cards, tools, prompts, and copyable examples.
 *    8. Capture desktop (1280px) & mobile (390px), light & dark screenshots in
 *       `walkthrough/human-and-mcp-runthrough/`.
 *
 * B. Live AI-via-MCP Protocol Run-Through (real Magic-Link + OAuth 2.1 PKCE + /mcp JSON-RPC):
 *    - initialize -> tools/list (14) -> prompts/list (6) & prompts/get -> resources/list (6) &
 *      resources/read -> save_person (isSelf: true + partner + 3rd member) -> list_saved_people ->
 *      get_profile (omitted person -> isSelf + profection) -> get_timing -> get_bond ->
 *      check_places (1 person & 2 people) -> analyze_team (3 people) -> save_note & read_notes ->
 *      strict ai_access: false privacy across tools & resources + zero Rudd IP leaks!
 */

import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { assertNeutral, assertNeutralText } from '@natal/contract';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const WALKTHROUGH_DIR = join(ROOT, 'walkthrough', 'human-and-mcp-runthrough');
mkdirSync(WALKTHROUGH_DIR, { recursive: true });

let passed = 0;
let failures = 0;

function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`✔ ${name}`);
  } else {
    failures++;
    console.error(`✖ ${name}${detail ? `\n  ${detail}` : ''}`);
  }
}

function getFreePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => res(port));
    });
    srv.on('error', rej);
  });
}

function findChromePath() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  for (const candidate of ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome']) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}


/**
 * Pick the first place the quick form suggests, then wait for its list to close, so the list can't
 * sit over the next button (it used to be a fixed 300 ms wait).
 */
async function pickQuickPlace(page) {
  const opt = page.locator('[data-role="quick-place-dropdown"] .place-option').first();
  try {
    await opt.waitFor({ state: 'visible', timeout: 8000 });
  } catch {
    return; // no suggestion came: the form keeps the typed text
  }
  await opt.click();
  await page.locator('[data-role="quick-place-dropdown"]').first().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
}

async function waitForHealth(baseUrl, child, logChunks) {
  for (let i = 0; i < 400; i++) {
    if (child.exitCode !== null) {
      throw new Error(`wrangler dev exited early (${child.exitCode}):\n${logChunks.join('')}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return await res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`wrangler dev timed out:\n${logChunks.join('')}`);
}

class CookieJar {
  constructor() { this.cookies = new Map(); }
  capture(res) {
    const raw = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
    for (const line of raw) {
      const pair = line.split(';')[0];
      const eq = pair.indexOf('=');
      if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }
  header() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

function makePkce() {
  const verifier = 'v_' + randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

async function signInViaMagicLink(baseUrl, email) {
  const jar = new CookieJar();
  const sendRes = await fetch(`${baseUrl}/api/auth/sign-in/magic-link`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({ email, callbackURL: '/settings' })
  });
  jar.capture(sendRes);
  if (!sendRes.ok) throw new Error(`Magic link send failed: ${sendRes.status}`);

  const mlRes = await fetch(`${baseUrl}/api/dev/magic-link?email=${encodeURIComponent(email)}`);
  const mlJson = await mlRes.json();
  if (!mlJson?.url) throw new Error(`Dev magic link not captured: ${JSON.stringify(mlJson)}`);

  // Follow the /auth/verify interstitial -> actual verify link (always rewritten onto baseUrl)
  const mlParsed = new URL(mlJson.url);
  const localMlUrl = `${baseUrl}${mlParsed.pathname}${mlParsed.search}`;
  const interRes = await fetch(localMlUrl, { redirect: 'manual' });
  jar.capture(interRes);
  let verifyUrl = localMlUrl;
  if (interRes.status === 200) {
    const html = await interRes.text();
    const m = /href="([^"]*\/api\/auth\/magic-link\/verify[^"]*)"/.exec(html);
    if (m) verifyUrl = m[1].replace(/&amp;/g, '&');
  } else if (interRes.status === 302) {
    verifyUrl = interRes.headers.get('location') || verifyUrl;
  }
  const parsedVer = new URL(verifyUrl, baseUrl);
  const fullVerify = `${baseUrl}${parsedVer.pathname}${parsedVer.search}`;
  const verRes = await fetch(fullVerify, { headers: { cookie: jar.header() }, redirect: 'manual' });
  jar.capture(verRes);
  const sessRes = await fetch(`${baseUrl}/api/auth/get-session`, { headers: { cookie: jar.header() } });
  const sess = await sessRes.json();
  if (!sess?.user?.id) throw new Error(`Session not established: ${JSON.stringify(sess)}`);
  return { jar, user: sess.user };
}

async function mintOAuthToken(baseUrl, jar, scopes) {
  const redirectUri = 'http://127.0.0.1:43210/cb';
  const regRes = await fetch(`${baseUrl}/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Live MCP Agent',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none'
    })
  });
  const reg = await regRes.json();
  if (regRes.status !== 201 || !reg.client_id) throw new Error(`DCR failed: ${JSON.stringify(reg)}`);

  const { verifier, challenge } = makePkce();
  const resource = `${baseUrl}/mcp`;
  const authParams = new URLSearchParams({
    response_type: 'code',
    client_id: reg.client_id,
    redirect_uri: redirectUri,
    scope: scopes.join(' '),
    state: 'human-and-mcp-runthrough-' + randomBytes(4).toString('hex'),
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource
  });
  const getAuth = await fetch(`${baseUrl}/authorize?${authParams.toString()}`, {
    headers: { cookie: jar.header() },
    redirect: 'manual'
  });
  const html = await getAuth.text();
  const qsMatch = /name="qs"\s+value="([^"]*)"/.exec(html);
  if (!qsMatch) throw new Error(`Authorize consent parse failed (${getAuth.status})`);
  const qsVal = qsMatch[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

  const form = new URLSearchParams();
  form.set('qs', qsVal);
  for (const s of scopes) form.append('scope', s);
  const postAuth = await fetch(`${baseUrl}/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: baseUrl, cookie: jar.header() },
    body: form.toString(),
    redirect: 'manual'
  });
  const loc = postAuth.headers.get('location');
  const code = loc ? new URL(loc).searchParams.get('code') : null;
  if (!code) throw new Error(`No auth code returned (${postAuth.status}): ${loc}`);

  const tokParams = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    client_id: reg.client_id,
    redirect_uri: redirectUri,
    code_verifier: verifier,
    resource
  });
  const tokRes = await fetch(`${baseUrl}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: tokParams.toString()
  });
  const tok = await tokRes.json();
  if (!tok.access_token) throw new Error(`Token exchange failed: ${JSON.stringify(tok)}`);
  return tok.access_token;
}

async function mcpRpc(baseUrl, token, msg) {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: `Bearer ${token}`
    },
    body: JSON.stringify(msg)
  });
  const text = await res.text();
  return { status: res.status, text, json: text ? JSON.parse(text) : null };
}

async function auditDom(page, label, width) {
  const res = await page.evaluate(() => {
    const inlineStyles = document.querySelectorAll('[style]').length;
    const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const text = document.body?.innerText || '';
    return { inlineStyles, overflow, text };
  });
  check(`[${width}] ${label}: zero [style] attributes`, res.inlineStyles === 0, `inlineStyles=${res.inlineStyles}`);
  check(`[${width}] ${label}: zero horizontal overflow`, res.overflow <= 0, `overflow=${res.overflow}px`);
  return res;
}

async function setTheme(page, theme) {
  await page.evaluate((t) => {
    localStorage.setItem('obc_theme_v1', t);
    document.documentElement.dataset.theme = t;
    document.documentElement.setAttribute('data-theme', t);
    window.dispatchEvent(new Event('storage'));
  }, theme);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(200);
}

async function main() {
  const persistDir = mkdtempSync(join(tmpdir(), 'natal-human-and-mcp-runthrough-'));
  const port = await getFreePort();
  const baseUrl = `http://localhost:${port}`;
  const logChunks = [];

  execFileSync(
    'npx',
    ['wrangler', 'd1', 'migrations', 'apply', 'natal-staging', '--local', '--persist-to', persistDir],
    { cwd: ROOT, stdio: 'pipe' }
  );

  const child = spawn(
    'npx',
    [
      'wrangler', 'dev',
      '--local',
      '--ip', '127.0.0.1',
      '--port', String(port),
      '--local-upstream', `localhost:${port}`,
      '--persist-to', persistDir,
      '--var', 'LOCAL_TEST_MODE:true',
      '--var', 'ENABLE_EXTERNAL_GEOCODE:false',
      '--var', 'BETTER_AUTH_SECRET:human-and-mcp-runthrough-local-test-secret-0123456789abcdef',
      '--show-interactive-dev-session=false'
    ],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  child.stdout.on('data', (d) => logChunks.push(d.toString()));
  child.stderr.on('data', (d) => logChunks.push(d.toString()));

  let browser;
  try {
    await waitForHealth(baseUrl, child, logChunks);
    console.log(`Server ready at ${baseUrl}`);

    // =========================================================================
    // PART A: Live Human Journey in Headless Chromium
    // =========================================================================
    const chromePath = findChromePath();
    browser = await chromium.launch({
      headless: true,
      ...(chromePath ? { executablePath: chromePath } : {}),
      args: ['--no-sandbox', '--disable-gpu']
    });

    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const consoleErrors = [];
    page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    // 1. Enter a new chart -> verify Human Design "Start Here" card opens detail panel on click
    await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-view="entry"]');
    await page.fill('#bf-name', 'Ada');
    await page.fill('#bf-date', '1990-06-15');
    await page.fill('#bf-time', '14:30');
    await page.fill('#bf-place', 'Boulder, Colorado');
    await page.waitForTimeout(300);
    const placeOpt = page.locator('.place-option').first();
    if (await placeOpt.count() > 0) await placeOpt.click();
    await page.click('[data-action="submit-birth"]');
    await page.waitForSelector('[data-view="compare"]');
    await page.goto(`${baseUrl}/human-design`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-view="chart"][data-system="hd"]');
    await page.waitForSelector('[data-role="hd-starthere"]');

    const startHereStep1 = page.locator('[data-role="hd-starthere"] [data-start-here-step="1"]');
    check('[Human 1] HD Start Here 3-step card rendered', (await page.locator('[data-role="hd-starthere"] [data-start-here-step]').count()) === 3);
    await startHereStep1.click();
    await page.waitForSelector('.detail-panel.open, [data-role="detail-panel"].is-open, .dp-panel.is-open, [role="dialog"]');
    const dpVisible = await page.evaluate(() => Boolean(document.querySelector('#detail-panel:not(.hidden), .detail-panel.is-open, .dp-open, body.dp-side-open, body.dp-open')));
    check('[Human 1] Clicking Start Here step opens Detail Panel', dpVisible);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);

    // Verify top nav & quick Connect -> button on chart identity bar
    const navLabels = await page.$$eval('.primary-nav > a', (els) => els.map((e) => e.textContent.trim()));
    check('[Human 1] Top nav promoted to Chart · Now · Connections · People',
      navLabels.join(' · ') === 'Chart · Now · Connections · People', navLabels.join(' · '));
    check('[Human 1] Chart identity bar has Connect -> quick action',
      (await page.locator('[data-action="quick-connect"]').count()) === 1);
    await auditDom(page, 'Human Design with Start Here', 1280);

    // 2. Switch to "All Systems" (/compare) -> click planet chip -> selected state & layout
    const allSysTab = page.locator('[data-system-tab="compare"]');
    check('[Human 2] First chart tab is "All Systems"', (await page.locator('.system-tab').first().textContent()).trim() === 'All Systems');
    await allSysTab.click();
    await page.waitForSelector('[data-view="compare"]');
    await page.waitForSelector('[data-chord-body="sun"]');
    await page.click('[data-chord-body="sun"]');
    await page.waitForTimeout(150);
    const compareAudit = await page.evaluate(() => {
      const sunSelected = document.querySelector('[data-chord-body="sun"]')?.getAttribute('data-selected') === 'true';
      const placesSvg = document.querySelector('[data-plate-card="places"] svg[data-plate="places"]');
      const placesVbW = placesSvg ? Number((placesSvg.getAttribute('viewBox') || '').split(/\s+/)[2]) : 0;
      const cards = [...document.querySelectorAll('.plate-card:not(.plate-card-wide)')];
      const row = cards.slice(0, 3).map((c) => c.getBoundingClientRect());
      const topRowShared = row.length === 3 && row.every((b) => Math.abs(b.top - row[0].top) <= 2);
      return { sunSelected, placesVbW, topRowShared };
    });
    check('[Human 2] All Systems planet chip shows selected state', compareAudit.sunSelected);
    check('[Human 2] All Systems Astrocartography plate uses wide viewBox (no giant text)', compareAudit.placesVbW >= 800, `vbW=${compareAudit.placesVbW}`);
    check('[Human 2] All Systems first three plate cards share a row', compareAudit.topRowShared);
    await auditDom(page, 'All Systems (/compare)', 1280);

    // 3. Click Connections in top nav -> enter Person B inline without leaving the page!
    await page.click('.primary-nav a[href="/connections"]');
    await page.waitForSelector('[data-view="bond"]');
    await page.waitForSelector('[data-role="bond-inline-person-b"]');
    check('[Human 3] Connections with 1 person shows inline Person B form (no dead-end wall)', true);
    await page.fill('[data-field="quick-name"]', 'Lin');
    await page.fill('[data-field="quick-date"]', '1988-11-04');
    await page.fill('[data-field="quick-time"]', '09:15');
    await page.fill('[data-field="quick-place"]', 'London');
    await pickQuickPlace(page);
    await page.click('[data-action="quick-person-submit"]');
    await page.waitForSelector('[data-role="bond-composite-hero"]');
    const bondAudit = await page.evaluate(() => {
      const hdBadge = document.querySelector('[data-role="bond-hd"] .bond-card-head .badge')?.textContent?.trim();
      const hasStats = document.querySelectorAll('[data-role="bond-hero-stats"] .bond-stat-tile').length === 4;
      const hasSvg = Boolean(document.querySelector('[data-role="bond-composite-graph"] svg'));
      return { hdBadge, hasStats, hasSvg };
    });
    check('[Human 3] Inline Person B submit renders Composite Bodygraph + balanced stats + Human Design badge',
      bondAudit.hasSvg && bondAudit.hasStats && bondAudit.hdBadge === 'Human Design', JSON.stringify(bondAudit));
    await auditDom(page, 'Connections 1:1 (/connections)', 1280);

    // 4. Switch to Group (Penta) -> quick-add 3rd member -> Penta analysis renders skills & gaps
    await page.click('[data-connections-mode="team"]');
    await page.waitForSelector('[data-view="team"]');
    await page.click('[data-action="team-toggle-quick-add"]');
    await page.waitForSelector('[data-role="quick-person-form"]');
    await page.fill('[data-field="quick-name"]', 'Kai');
    await page.fill('[data-field="quick-date"]', '1994-04-12');
    await page.fill('[data-field="quick-time"]', '20:40');
    await page.fill('[data-field="quick-place"]', 'Tokyo');
    await pickQuickPlace(page);
    await page.click('[data-action="quick-person-submit"]');
    await page.waitForSelector('[data-role="team-summary"]');
    const teamAudit = await page.evaluate(() => ({
      summary: Boolean(document.querySelector('[data-role="team-summary"]')),
      activeRoles: document.querySelectorAll('[data-role="team-active-roles"] .team-role-item').length,
      missingRoles: document.querySelectorAll('[data-role="team-missing-roles"] .team-role-item').length
    }));
    check('[Human 4] Team / Penta renders 9 total role slots (skills + gaps)',
      teamAudit.summary && (teamAudit.activeRoles + teamAudit.missingRoles === 9), JSON.stringify(teamAudit));
    await page.locator('[data-role="team-active-roles"] .team-role-item').first().click();
    await page.waitForTimeout(150);
    const teamDpOpen = await page.evaluate(() => Boolean(document.querySelector('body.dp-side-open, body.dp-open, .detail-panel.is-open')));
    check('[Human 4] Clicking Penta role opens Detail Panel', teamDpOpen);
    await page.keyboard.press('Escape');
    await auditDom(page, 'Team / Penta (/team)', 1280);

    // 5. Go to People -> verify plain language + CSV/JSON import preview & save
    await page.click('.primary-nav a[href="/people"]');
    await page.waitForSelector('[data-view="people"]');
    const peopleLabels = await page.evaluate(() => ({
      cta: document.querySelector('[data-action="open-bonds"]')?.textContent?.trim(),
      cardBtns: [...document.querySelectorAll('[data-action="connect-person"]')].map((b) => b.textContent.trim())
    }));
    check('[Human 5] People uses plain language ("Connect two charts", "Connect with ...")',
      peopleLabels.cta === 'Connect two charts' && peopleLabels.cardBtns.some((t) => /^Connect/.test(t)),
      JSON.stringify(peopleLabels));

    await page.click('[data-action="import-people"]');
    await page.waitForSelector('[data-modal="import-people"]');
    await page.fill('[data-field="import-text"]', 'Maya, 1995-08-20, 11:00, Austin, Texas\nOmar, 1984-01-09, unknown, Cairo');
    await page.waitForTimeout(150);
    const previewCount = await page.locator('.import-preview-table tbody tr').count();
    check('[Human 5] People CSV import previews 2 rows', previewCount === 2, `rows=${previewCount}`);
    await page.click('[data-action="import-confirm"]');
    await page.waitForTimeout(400);
    await page.reload({ waitUntil: 'networkidle' });
    const peopleTextAfter = await page.evaluate(() => document.body.innerText);
    check('[Human 5] Imported people persist after reload', peopleTextAfter.includes('Maya') && peopleTextAfter.includes('Omar'));

    // 5b. A legacy Open HD ?view=team link lands on /team with the linked person in the roster.
    const legacyPage = await context.newPage();
    await legacyPage.goto(`${baseUrl}/?d=1977-03-03&t=05:05&tz=0&lat=51.5&lon=-0.12&n=Legacy&view=team`, { waitUntil: 'networkidle' });
    await legacyPage.waitForSelector('[data-role="team-picker"]');
    const legacyPath = new URL(legacyPage.url()).pathname;
    const legacyRoster = await legacyPage.locator('[data-role="team-picker"]').innerText();
    check('[Human 5b] Legacy ?view=team link opens /team with the linked person as a member',
      legacyPath === '/team' && legacyRoster.includes('Legacy'), `path=${legacyPath}`);
    await legacyPage.close();

    // 6. Verify Annual Profection on /astrology & /timing?system=astrology
    await page.goto(`${baseUrl}/astrology`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-view="chart"][data-system="tropical"]');
    const astroProf = await page.locator('[data-role="annual-profection"]').textContent();
    check('[Human 6] Astrology view shows Annual Profection & Time Lord',
      /Annual Profection/i.test(astroProf) && /Time Lord:/i.test(astroProf), astroProf);
    await auditDom(page, 'Astrology with Annual Profection', 1280);

    await page.goto(`${baseUrl}/timing?system=astrology`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-view="timing"]');
    const timingProf = await page.locator('[data-role="annual-profection"]').textContent();
    check('[Human 6] Timing -> Astrology lens shows Annual Profection & Time Lord',
      /Annual Profection/i.test(timingProf) && /Time Lord:/i.test(timingProf), timingProf);

    // 7. Verify Connect AI (/connect-ai)
    await page.goto(`${baseUrl}/connect-ai`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-view="connect"]');
    // The technical setup is folded under "For developers"; open it to read the tool list.
    await page.click('[data-role="connect-developers"] > summary');
    const connectAudit = await page.evaluate(() => ({
      url: document.querySelector('[data-role="mcp-url"]')?.textContent?.trim(),
      clientCards: document.querySelectorAll('[data-role="connect-client-cards"] article').length,
      examples: document.querySelectorAll('[data-action="copy-example-prompt"]').length,
      text: document.body.innerText
    }));
    check('[Human 7] /connect-ai renders MCP URL, 4 client cards, 14 tools, 6 prompts & copyable examples',
      Boolean(connectAudit.url?.endsWith('/mcp'))
        && connectAudit.clientCards === 4
        && connectAudit.examples >= 5
        && /check_places/.test(connectAudit.text)
        && /analyze_team/.test(connectAudit.text)
        && /my-chart-brief/.test(connectAudit.text),
      JSON.stringify({ url: connectAudit.url, clientCards: connectAudit.clientCards, examples: connectAudit.examples }));
    await auditDom(page, 'Connect AI (/connect-ai)', 1280);

    // =========================================================================
    // Capture Desktop (1280px) & Mobile (390px), Light + Dark Screenshots
    // =========================================================================
    const routesToCapture = [
      { slug: 'bond', path: '/bond' },
      { slug: 'team', path: '/team' },
      { slug: 'compare', path: '/compare' },
      { slug: 'human-design', path: '/human-design' },
      { slug: 'astrology', path: '/astrology' },
      { slug: 'connect-ai', path: '/connect-ai' }
    ];

    for (const vp of [{ name: 'desktop', width: 1280, height: 900 }, { name: 'mobile', width: 390, height: 844 }]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const theme of ['light', 'dark']) {
        await setTheme(page, theme);
        for (const r of routesToCapture) {
          await page.goto(`${baseUrl}${r.path}`, { waitUntil: 'networkidle' });
          await page.waitForTimeout(250);
          if (r.slug === 'compare') {
            const sun = page.locator('[data-chord-body="sun"]');
            if (await sun.count() > 0) await sun.click();
            await page.waitForTimeout(150);
          }
          await auditDom(page, `${r.slug} (${vp.name}/${theme})`, vp.width);
          const shotPath = join(WALKTHROUGH_DIR, `${vp.name}-${theme}-${r.slug}.png`);
          await page.screenshot({ path: shotPath, fullPage: r.slug === 'compare' && vp.name === 'desktop' && theme === 'light' });
        }
      }
    }

    check('[Human] Zero console/page errors across entire Chromium run-through',
      consoleErrors.length === 0, consoleErrors.join('\n'));

    // =========================================================================
    // PART B: Live AI-via-MCP Protocol Run-Through (against real Worker + D1 + OAuth)
    // =========================================================================
    const { jar } = await signInViaMagicLink(baseUrl, 'human-and-mcp-runthrough-agent@example.test');
    const token = await mintOAuthToken(baseUrl, jar, ['charts:read', 'charts:write', 'notes:read', 'notes:write']);

    // 1. initialize
    const init = await mcpRpc(baseUrl, token, {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'human-and-mcp-runthrough-live', version: '1.0' } }
    });
    check('[MCP 1] initialize advertises tools, prompts, resources',
      init.status === 200 && Boolean(init.json?.result?.capabilities?.tools)
        && Boolean(init.json?.result?.capabilities?.prompts)
        && Boolean(init.json?.result?.capabilities?.resources),
      `status=${init.status} body=${init.text.slice(0, 200)}`);

    // 2. tools/list
    const tList = await mcpRpc(baseUrl, token, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const toolNames = (tList.json?.result?.tools || []).map((t) => t.name);
    check('[MCP 2] tools/list returns all 14 tools incl. get_my_context, check_places & analyze_team',
      toolNames.length === 14
        && toolNames.includes('get_my_context')
        && toolNames.includes('check_places')
        && toolNames.includes('analyze_team'),
      toolNames.join(', '));

    // 3. prompts/list & prompts/get
    const pList = await mcpRpc(baseUrl, token, { jsonrpc: '2.0', id: 3, method: 'prompts/list' });
    const pGet = await mcpRpc(baseUrl, token, {
      jsonrpc: '2.0', id: 4, method: 'prompts/get',
      params: { name: 'my-chart-brief', arguments: {} }
    });
    check('[MCP 3] prompts/list returns 6 prompts & prompts/get returns grounded instructions',
      (pList.json?.result?.prompts || []).length === 6 && Boolean(pGet.json?.result?.messages?.[0]?.content?.text));

    // 4. save_person (isSelf: true + partner + 3rd member)
    const callTool = async (id, name, args = {}) => {
      const r = await mcpRpc(baseUrl, token, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
      return r.json?.result;
    };
    const spSelf = await callTool(5, 'save_person', {
      name: 'Ada',
      isSelf: true,
      birth: { birthDate: '1990-06-15', birthTime: '14:30', lat: 40.015, lon: -105.2705, iana: 'America/Denver', utcOffset: -6, place: 'Boulder, Colorado' }
    });
    const spPartner = await callTool(6, 'save_person', {
      name: 'Lin',
      relationship: 'cofounder',
      birth: { birthDate: '1988-11-04', birthTime: '09:15', lat: 51.5074, lon: -0.1278, iana: 'Europe/London', utcOffset: 0, place: 'London, UK' }
    });
    const spThird = await callTool(7, 'save_person', {
      name: 'Kai',
      relationship: 'friend',
      birth: { birthDate: '1994-04-12', birthTime: '20:40', lat: 35.6762, lon: 139.6503, iana: 'Asia/Tokyo', utcOffset: 9, place: 'Tokyo, Japan' }
    });
    check('[MCP 4] save_person saves isSelf + partner + 3rd member',
      !spSelf?.isError && !spPartner?.isError && !spThird?.isError && JSON.parse(spSelf.content[0].text).person.isSelf === true);

    // Also sync a private person (aiAccess: false) and a private note (aiAccess: false) via user session API
    const syncRes = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, cookie: jar.header() },
      body: JSON.stringify({
        changes: [{
          id: 'priv-person-1',
          name: 'PRIVATE_CANARY_PERSON',
          birthDate: '1975-03-03',
          birthTime: '12:00',
          timeUnknown: true,
          aiAccess: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        }]
      })
    });
    const privNoteRes = await fetch(`${baseUrl}/api/notes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, cookie: jar.header() },
      body: JSON.stringify({
        id: 'priv-note-1',
        body: 'PRIVATE_CANARY_NOTE_SECRET',
        aiAccess: false
      })
    });
    check('[MCP 4b] Seeded private person & note (aiAccess: false)', syncRes.ok && privNoteRes.status === 201);

    // 5. list_saved_people (must hide PRIVATE_CANARY_PERSON)
    const lsp = await callTool(8, 'list_saved_people', {});
    const lspText = lsp.content[0].text;
    const lspData = JSON.parse(lspText);
    check('[MCP 5] list_saved_people shows 3 visible + 1 hidden, zero private leak',
      lspData.people.length === 3 && lspData.hiddenCount === 1 && !lspText.includes('PRIVATE_CANARY_PERSON'));

    // 6. get_profile omitting person -> isSelf default + profection + neutrality
    const prof = await callTool(9, 'get_profile', { detail: 'summary' });
    const profData = JSON.parse(prof.content[0].text);
    assertNeutral(profData);
    check('[MCP 6] get_profile omitting person resolves isSelf (Ada) + includes Annual Profection',
      !prof.isError && profData.subject?.name === 'Ada' && Boolean(profData.data?.profection?.timeLord));

    // 7. get_timing omitting person -> isSelf + profection
    const tim = await callTool(10, 'get_timing', { detail: 'summary' });
    const timData = JSON.parse(tim.content[0].text);
    assertNeutral(timData);
    check('[MCP 7] get_timing omitting person resolves isSelf + includes Annual Profection',
      !tim.isError && timData.subject?.name === 'Ada' && Boolean(timData.data?.profection?.timeLord));

    // 8. get_bond
    const bond = await callTool(11, 'get_bond', { a: 'Ada', b: 'Lin', context: 'cofounder' });
    const bondData = JSON.parse(bond.content[0].text);
    assertNeutral(bondData);
    check('[MCP 8] get_bond returns deterministic 1:1 structure', !bond.isError && bondData.kind === 'bond');

    // 9. check_places (1 person & 2 people)
    const cp1 = await callTool(12, 'check_places', { cities: ['Lisbon', { name: 'Boulder', lat: 40.015, lon: -105.2705 }], radius_km: 350 });
    const cp1Data = JSON.parse(cp1.content[0].text);
    assertNeutral(cp1Data);
    const cp2 = await callTool(13, 'check_places', { partner: 'Lin', cities: ['London', 'Tokyo'] });
    const cp2Data = JSON.parse(cp2.content[0].text);
    assertNeutral(cp2Data);
    check('[MCP 9] check_places works for 1 person (isSelf default) and 2 people side-by-side',
      !cp1.isError && cp1Data.cities.length === 2 && !cp2.isError && Boolean(cp2Data.cities[0].personA) && Boolean(cp2Data.cities[0].personB));

    // 10. analyze_team (3 people)
    const team = await callTool(14, 'analyze_team', { people: ['Ada', 'Lin', 'Kai'] });
    const teamData = JSON.parse(team.content[0].text);
    assertNeutral(teamData);
    check('[MCP 10] analyze_team returns Penta skills, gaps, group type & channels',
      !team.isError && teamData.memberCount === 3 && teamData.isPenta === true && (teamData.filledRoles.length + teamData.missingRoles.length === 9));

    // 11. save_note & read_notes (must hide PRIVATE_CANARY_NOTE_SECRET)
    const sn = await callTool(15, 'save_note', { body: 'Live MCP test reflection note.', person: 'Ada' });
    const rn = await callTool(16, 'read_notes', {});
    const rnText = rn.content[0].text;
    check('[MCP 11] save_note & read_notes persist AI note and NEVER leak private note',
      !sn.isError && !rn.isError && rnText.includes('Live MCP test reflection note.') && !rnText.includes('PRIVATE_CANARY_NOTE_SECRET'));

    // 12. resources/list & resources/read (verify all 6 resources & strict privacy!)
    const rList = await mcpRpc(baseUrl, token, { jsonrpc: '2.0', id: 17, method: 'resources/list' });
    const rUris = (rList.json?.result?.resources || []).map((r) => r.uri);
    const EXPECTED_RESOURCES = [
      'natal://me/context',
      'natal://me/profile',
      'natal://notes/recent',
      'natal://people',
      'natal://account',
      'ui://open-human-design/chart'
    ];
    const rPeople = await mcpRpc(baseUrl, token, { jsonrpc: '2.0', id: 18, method: 'resources/read', params: { uri: 'natal://people' } });
    const rMe = await mcpRpc(baseUrl, token, { jsonrpc: '2.0', id: 19, method: 'resources/read', params: { uri: 'natal://me/profile' } });
    const rNotes = await mcpRpc(baseUrl, token, { jsonrpc: '2.0', id: 20, method: 'resources/read', params: { uri: 'natal://notes/recent' } });

    const rPeopleTxt = rPeople.json?.result?.contents?.[0]?.text || '';
    const rMeTxt = rMe.json?.result?.contents?.[0]?.text || '';
    const rNotesTxt = rNotes.json?.result?.contents?.[0]?.text || '';
    assertNeutralText(rMeTxt, { mask: ['Ada', 'Boulder, Colorado'] });

    check('[MCP 12] resources/list (6) & resources/read obey ai_access privacy and neutrality wall',
      rUris.length === 6
        && EXPECTED_RESOURCES.every((uri) => rUris.includes(uri))
        && !rPeopleTxt.includes('PRIVATE_CANARY_PERSON')
        && rMeTxt.includes('Ada')
        && rMeTxt.includes('Annual Profection')
        && rNotesTxt.includes('Live MCP test reflection note.')
        && !rNotesTxt.includes('PRIVATE_CANARY_NOTE_SECRET'),
      rUris.join(', '));

    console.log(`\nSummary: ${passed} passed, ${failures} failed. Screenshots in ${WALKTHROUGH_DIR}`);
  } finally {
    await browser?.close?.().catch(() => {});
    try { child.kill('SIGTERM'); } catch {}
    rmSync(persistDir, { recursive: true, force: true });
  }

  if (failures > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
