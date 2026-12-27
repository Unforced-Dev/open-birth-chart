#!/usr/bin/env node
/**
 * Real-browser end-to-end sign-in + sync test against local `wrangler dev --local`.
 *
 * Proves:
 *   1. Local D1 migrations apply cleanly twice before booting the Worker.
 *   2. `run_worker_first` routes browser navigations to /authorize and /auth/verify
 *      to the Worker (NOT SPA index.html), while / serves the SPA shell.
 *   3. Real Chromium completes a full magic-link sign-in:
 *      POST /api/auth/sign-in/magic-link → /auth/verify interstitial → click
 *      "Sign in to Open Birth Chart" → /api/auth/magic-link/verify → session cookie set →
 *      redirect to / → session persists across page.reload().
 *   4. Authenticated POST /api/sync writes a person, pulls it back, tombstones it,
 *      and returns a bare tombstone with personal fields cleared.
 *   5. OAuth consent for a notes-only client grants exactly what is ticked.
 *   6. Unauthenticated /mcp returns 401 and PKCE-less /oauth/token returns 400.
 *
 * Usage:
 *   node tests/e2e/auth.mjs
 */

import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const APP_DIST = join(ROOT, 'app', 'dist');
const APP_INDEX = join(APP_DIST, 'index.html');

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) {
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
  return undefined; // fall back to playwright-core bundled executable
}

async function waitForHealth(baseUrl, child, logChunks) {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) {
      throw new Error(`wrangler dev exited early (${child.exitCode}):\n${logChunks.join('')}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return await res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`wrangler dev did not become ready at ${baseUrl}:\n${logChunks.join('')}`);
}

const persistDir = mkdtempSync(join(tmpdir(), 'natal-auth-e2e-'));
const createdDist = !existsSync(APP_INDEX);
const createdDistDir = !existsSync(APP_DIST);
let child = null;
let browser = null;
let cbServer = null;

try {
  // Ensure an SPA index.html asset exists so we genuinely prove run_worker_first
  // prevents SPA hijacking of /auth/* and /authorize.
  if (createdDist) {
    mkdirSync(APP_DIST, { recursive: true });
    writeFileSync(
      APP_INDEX,
      '<!doctype html><html><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Natal SPA Shell</title></head><body><div id="spa-shell">Natal SPA Shell</div></body></html>\n'
    );
  }

  // Whatever index.html is in place (ours or a real build) is the SPA shell to tell apart.
  const SPA_HTML = readFileSync(APP_INDEX, 'utf8');

  // 1. Apply migrations twice on isolated local D1
  const migOpts = {
    cwd: ROOT,
    env: { ...process.env, CI: 'true', WRANGLER_HIDE_BANNER: 'true' },
    encoding: 'utf8'
  };
  execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'natal-staging', '--local', '--persist-to', persistDir], migOpts);
  const mig2 = execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'natal-staging', '--local', '--persist-to', persistDir], migOpts);
  check('D1 migrations applied cleanly twice', /No migrations to apply/.test(mig2));

  // 2. Start local wrangler dev on an ephemeral loopback port
  const port = await getFreePort();
  const baseUrl = `http://localhost:${port}`;
  const secret = randomBytes(32).toString('hex');
  const logChunks = [];

  child = spawn(
    'npx',
    [
      'wrangler', 'dev',
      '--local',
      '--ip', '127.0.0.1',
      '--port', String(port),
      '--local-upstream', `localhost:${port}`,
      '--persist-to', persistDir,
      '--var', `BETTER_AUTH_SECRET:${secret}`,
      '--var', 'LOCAL_TEST_MODE:true'
    ],
    {
      cwd: ROOT,
      env: { ...process.env, WRANGLER_HIDE_BANNER: 'true', CI: 'true' },
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  child.stdout.on('data', (d) => logChunks.push(d.toString()));
  child.stderr.on('data', (d) => logChunks.push(d.toString()));

  const health = await waitForHealth(baseUrl, child, logChunks);
  check('GET /api/health reports ok + staging + openBeta + D1 ok',
    health.ok === true && health.service === 'natal-staging' && health.staging === true && health.openBeta === true && health.db === 'ok',
    JSON.stringify(health));

  const healthHeadersRes = await fetch(`${baseUrl}/api/health`);
  check('Worker responses carry X-Robots-Tag: noindex, nofollow in staging',
    healthHeadersRes.headers.get('x-robots-tag') === 'noindex, nofollow');

  const robotsRes = await fetch(`${baseUrl}/robots.txt`);
  const robotsTxt = await robotsRes.text();
  check('GET /robots.txt disallows all while staging', /Disallow: \//.test(robotsTxt), robotsTxt);

  const mcpUnauth = await fetch(`${baseUrl}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  check('Unauthenticated /mcp is rejected with 401', mcpUnauth.status === 401, `status=${mcpUnauth.status}`);

  const noPkce = await fetch(`${baseUrl}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: 'fake', client_id: 'fake' })
  });
  check('POST /oauth/token without PKCE code_verifier returns 400', noPkce.status === 400, `status=${noPkce.status}`);

  // 3. Real headless Chromium browser flow
  const executablePath = findChromePath();
  browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true
  });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' || /Content Security Policy/i.test(m.text())) pageErrors.push(m.text());
  });

  // Verify run_worker_first serves Worker HTML (not SPA shell) on browser navigation to /authorize
  const authNav = await page.goto(`${baseUrl}/authorize`, { waitUntil: 'domcontentloaded' });
  const authHtml = (await authNav?.text()) ?? '';
  check('Browser navigation to /authorize hits Worker (not SPA shell)',
    authHtml !== SPA_HTML && /Nothing to connect/.test(authHtml),
    authHtml.slice(0, 200));

  // Navigate to SPA root / (worker/exports.js injects runtime meta tags + <link rel="describedby">)
  const rootNav = await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
  const rootStatus = rootNav?.status() ?? 0;
  const rootContentType = rootNav?.headers()?.['content-type'] || '';
  const rootHtml = (await rootNav?.text()) ?? '';
  const builtScripts = SPA_HTML.match(/<script\s+type="module"[^>]*><\/script>/gi) || [];
  const builtStyles = SPA_HTML.match(/<link\s+rel="stylesheet"[^>]*>/gi) || [];
  const hasSpaRoot = /<div\s+id="(?:app|spa-shell)"/i.test(rootHtml);
  const hasBuiltAssets = (createdDist || (builtScripts.length > 0 && builtStyles.length > 0))
    && builtScripts.every((tag) => rootHtml.includes(tag))
    && builtStyles.every((tag) => rootHtml.includes(tag));
  const hasDescribedBy = new RegExp(`<link\\s+rel="describedby"\\s+type="text/markdown"\\s+href="${baseUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/llms\\.txt">`, 'i').test(rootHtml);
  check('Browser navigation to / serves SPA shell with runtime describedby link',
    rootStatus === 200 && rootContentType.includes('text/html') && hasSpaRoot && hasBuiltAssets && hasDescribedBy,
    JSON.stringify({ rootStatus, rootContentType, hasSpaRoot, hasBuiltAssets, hasDescribedBy, scripts: builtScripts.length, styles: builtStyles.length }));

  // Request magic link from inside the real browser
  const email = `auth-e2e-${Date.now()}@example.test`;
  const magicReqResult = await page.evaluate(async (targetEmail) => {
    const res = await fetch('/api/auth/sign-in/magic-link', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email: targetEmail, callbackURL: '/' })
    });
    return { status: res.status, ok: res.ok, body: await res.text() };
  }, email);
  check('POST /api/auth/sign-in/magic-link succeeds from browser',
    magicReqResult.ok, JSON.stringify(magicReqResult));

  // Retrieve captured magic link in local test mode
  let magicLink = null;
  for (let i = 0; i < 20 && !magicLink; i++) {
    const devRes = await fetch(`${baseUrl}/api/dev/magic-link?email=${encodeURIComponent(email)}`);
    if (devRes.ok) {
      const data = await devRes.json();
      magicLink = data.url;
    } else {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  check('Captured magic link targets /auth/verify interstitial (not raw verify)',
    typeof magicLink === 'string' && new URL(magicLink).pathname === '/auth/verify',
    String(magicLink));

  // Real browser navigation to /auth/verify — MUST NOT be hijacked by SPA fallback!
  const verifyNav = await page.goto(magicLink, { waitUntil: 'domcontentloaded' });
  const verifyIsSpa = (await verifyNav?.text()) === SPA_HTML;
  const verifyH1 = await page.textContent('h1');
  const signInLinkCount = await page.locator('a:has-text("Sign in to Open Birth Chart")').count();
  check('Browser navigation to /auth/verify serves Worker interstitial (run_worker_first works)',
    /Finish signing in/.test(verifyH1 || '') && signInLinkCount === 1 && !verifyIsSpa,
    `h1=${verifyH1}, linkCount=${signInLinkCount}`);

  // Click the interstitial button to verify token, set session cookie, and redirect back to /
  await Promise.all([
    page.waitForURL((u) => u.pathname === '/', { timeout: 10_000 }),
    page.click('a:has-text("Sign in to Open Birth Chart")')
  ]);
  await page.waitForLoadState('domcontentloaded');
  check('Clicking interstitial redirects back to /', new URL(page.url()).pathname === '/', page.url());

  // Reload page to verify session cookie persists across navigations
  await page.reload({ waitUntil: 'domcontentloaded' });
  const session = await page.evaluate(async () => {
    const res = await fetch('/api/auth/get-session', { credentials: 'include' });
    return { status: res.status, data: await res.json() };
  });
  check('Session persists after reload with matching user email',
    session.status === 200 && session.data?.user?.email === email,
    JSON.stringify(session));

  // OAuth consent for a notes-only client: boxes start ticked, an empty
  // submit is refused with a way back, a ticked submit grants exactly notes:read.
  const cbPort = await getFreePort();
  cbServer = createHttpServer((_req, res) => res.end('ok'));
  await new Promise((r) => cbServer.listen(cbPort, '127.0.0.1', r));
  const redirectUri = `http://127.0.0.1:${cbPort}/cb`;
  const reg = await fetch(`${baseUrl}/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Notes Client', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none' })
  }).then((r) => r.json());
  if (!reg.client_id) throw new Error(`/oauth/register failed: ${JSON.stringify(reg)}`);
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const authorizeUrl = `${baseUrl}/authorize?` + new URLSearchParams({
    response_type: 'code', client_id: reg.client_id, redirect_uri: redirectUri,
    scope: 'notes:read notes:write', state: 's0', code_challenge: challenge, code_challenge_method: 'S256'
  });
  await page.goto(authorizeUrl, { waitUntil: 'domcontentloaded' });
  const notesBox = page.locator('input[name=scope][value="notes:read"]');
  check('Notes-only consent: notes:read ticked, notes:write opt-in, no Charts block',
    (await notesBox.isChecked()) &&
    !(await page.locator('input[name=scope][value="notes:write"]').isChecked()) &&
    !(await page.locator('h2:has-text("Charts")').count()));
  await notesBox.uncheck();
  const errorsBefore400 = pageErrors.length;
  const [emptyResp] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/authorize') && r.request().method() === 'POST'),
    page.waitForEvent('console', { predicate: (m) => /status of 400/.test(m.text()), timeout: 10_000 }),
    page.click('button:has-text("Connect")')
  ]);
  // The browser logs the deliberate 400 as a console error; it is expected here.
  const i400 = pageErrors.findIndex((m, i) => i >= errorsBefore400 && /status of 400/.test(m));
  if (i400 !== -1) pageErrors.splice(i400, 1);
  check('Consent with nothing ticked is refused (400) with a link back',
    emptyResp.status() === 400 && (await page.locator('a:has-text("Back to the choices")').count()) === 1,
    `status=${emptyResp.status()}`);
  await page.click('a:has-text("Back to the choices")');
  await page.waitForLoadState('domcontentloaded');
  await Promise.all([
    page.waitForURL((u) => u.href.startsWith(redirectUri), { timeout: 10_000 }),
    page.click('button:has-text("Connect")')
  ]);
  const code = new URL(page.url()).searchParams.get('code');
  const token = await fetch(`${baseUrl}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: code || '', client_id: reg.client_id,
      redirect_uri: redirectUri, code_verifier: verifier })
  }).then((r) => r.json());
  check('Ticked consent issues a token scoped to exactly notes:read',
    typeof token.access_token === 'string' && token.scope === 'notes:read', JSON.stringify({ ...token, access_token: token.access_token ? '…' : undefined, refresh_token: undefined }));
  await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });

  // Authenticated /api/sync round-trip: save person → pull → tombstone → pull
  const syncWrite = await page.evaluate(async () => {
    const now = new Date().toISOString();
    const res = await fetch('/api/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        since: '',
        changes: [{
          id: 'auth-ada',
          name: 'Ada Lovelace',
          birthDate: '1815-12-10',
          birthTime: '13:00',
          location: { lat: 51.5074, lon: -0.1278, timezone: 0, iana: 'Europe/London', name: 'London' },
          aiAccess: false,
          updatedAt: now
        }]
      })
    });
    return { status: res.status, data: await res.json() };
  });
  const savedAda = syncWrite.data?.changes?.find((c) => c.id === 'auth-ada');
  check('Authenticated POST /api/sync saves and echoes person record',
    syncWrite.status === 200 && savedAda?.name === 'Ada Lovelace' && savedAda?.birthDate === '1815-12-10',
    JSON.stringify(syncWrite));

  // Pull after reload
  await page.reload({ waitUntil: 'domcontentloaded' });
  const syncPull = await page.evaluate(async () => {
    const res = await fetch('/api/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ since: '', changes: [] })
    });
    return { status: res.status, data: await res.json() };
  });
  check('Saved person persists in D1 across page reload',
    syncPull.status === 200 && syncPull.data?.changes?.some((c) => c.id === 'auth-ada' && c.name === 'Ada Lovelace'),
    JSON.stringify(syncPull));

  // Tombstone round-trip
  const syncTombstone = await page.evaluate(async () => {
    const later = new Date(Date.now() + 60_000).toISOString();
    const res = await fetch('/api/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        since: '',
        changes: [{ id: 'auth-ada', deletedAt: later, updatedAt: later }]
      })
    });
    return { status: res.status, data: await res.json() };
  });
  const deadAda = syncTombstone.data?.changes?.find((c) => c.id === 'auth-ada');
  check('Tombstone clears personal fields and returns bare tombstone',
    syncTombstone.status === 200 && !!deadAda?.deletedAt && !deadAda.name && !deadAda.birthDate,
    JSON.stringify(deadAda));

  check('Zero browser page errors or CSP violations', pageErrors.length === 0, pageErrors.join(' | '));
} finally {
  if (cbServer) cbServer.close();
  if (browser) await browser.close().catch(() => {});
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 400));
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  rmSync(persistDir, { recursive: true, force: true });
  if (createdDist) {
    rmSync(APP_INDEX, { force: true });
    if (createdDistDir) rmSync(APP_DIST, { recursive: true, force: true });
  }
}

console.log(failures ? `\n${failures} FAILED` : '\nS0 auth & sync e2e passed end to end.');
process.exit(failures ? 1 : 0);
