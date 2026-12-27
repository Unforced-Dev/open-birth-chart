// Ported from open-human-design@6b619a4 worker/oauth-ui.js
/**
 * OAuth authorize flow + magic-link verification interstitial for Open Birth Chart (/mcp).
 *
 * GET /authorize  → no session: magic-link sign-in page. When the email goes
 *                   out (rate-limited), the OAuth request is parked in KV under
 *                   a short id and the link returns to /authorize?pending=<id>
 *                 → session, but the account has no chart marked Me: once through the app at
 *                   /connect?finish=<id>, which saves this browser's chart or asks for one
 *                 → session: consent page for the requesting MCP client
 * GET /authorize?pending=<id>[&finish=1] → the parked request (finish: back from the app, don't go again)
 * POST /authorize → completeAuthorization → redirect back to the client; or Cancel → access_denied
 * GET /auth/verify → magic-link interstitial (defeats mail-scanner prefetch)
 *
 * Identity comes from better-auth (same session as the web app).
 */

import { getSession } from './auth.js';
import { errorKind, logEvent } from './log.js';
import { SITE, SCOPES, getEmailFrom } from './security.js';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const CHART_SCOPES = ['charts:read', 'charts:write'];
const NOTE_SCOPES = ['notes:read', 'notes:write'];

const SCOPE_TEXT = {
  'charts:read': 'See my chart',
  'charts:write': 'Save new people when I ask',
  'notes:read': 'Read notes I mark “Let my AI read this”',
  'notes:write': 'Add notes when I ask'
};

const PENDING_TTL = 900; // 15 min, the magic link's lifetime
const pendingKey = (id) => `natal:pending-authorize:${id}`;
const legacyPendingKey = (id) => `ohd:pending-authorize:${id}`;

/** Keep an OAuth request for 15 minutes under a short id. Null when it isn't one we'd send anywhere. */
async function parkAuthorize(env, qs) {
  if (typeof qs !== 'string' || !qs.startsWith('?') || qs.length > 4096) return null;
  const id = crypto.randomUUID().replace(/-/g, '');
  await env.OAUTH_KV.put(pendingKey(id), qs, { expirationTtl: PENDING_TTL });
  return id;
}

/**
 * Called from better-auth's sendMagicLink (after rate limiting): park the
 * OAuth query under a short id and point callbackURL at /authorize?pending=<id>.
 */
export async function parkPendingAuthorize(env, link, metadata) {
  const id = await parkAuthorize(env, metadata?.oauthQuery);
  if (!id) return link;
  const url = new URL(link);
  url.searchParams.set('callbackURL', `/authorize?pending=${id}`);
  return url.toString();
}

// Hosts we know are the AI apps people connect; anything else gets a warning.
const KNOWN_CLIENT_HOSTS = new Set(['claude.ai', 'claude.com', 'chatgpt.com', 'chat.openai.com']);

const PAGE = (title, body, nonce = '') => new Response(`<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)} — ${esc(SITE.name)}</title>
<style>
  body{font-family:Inter,system-ui,sans-serif;background:#faf8f5;color:#1a1714;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}
  .card{background:#fff;border:1px solid #e5e0da;border-radius:12px;padding:28px;max-width:480px;width:calc(100% - 24px);box-sizing:border-box;box-shadow:0 2px 8px rgba(0,0,0,.08)}
  h1{font-size:20px;font-weight:600;margin:0 0 6px} p{color:#6b6560;font-size:14px;line-height:1.55}
  strong{color:#1a1714}
  .field{display:block;margin:14px 0 0;font-size:14px;font-weight:600}
  input[type=email]{width:100%;box-sizing:border-box;padding:11px 12px;border:1px solid #8a8178;border-radius:8px;font:400 16px/1.4 inherit;font-family:inherit;margin:6px 0 12px}
  button,.btn{display:block;box-sizing:border-box;width:100%;min-height:44px;padding:11px;background:#9a5e1c;color:#fff;border:1px solid #9a5e1c;border-radius:8px;font:600 15px/1.4 inherit;font-family:inherit;text-align:center;text-decoration:none;cursor:pointer}
  button:hover,.btn:hover{background:#7f4c15}
  button.quiet{background:#fff;color:#1a1714;border-color:#8a8178;margin-top:8px} button.quiet:hover{background:#f3eee7}
  button.link{display:inline;width:auto;min-height:0;padding:0;background:none;border:none;color:#7a4b12;font-size:14px;font-weight:600;text-decoration:underline} button.link:hover{background:none}
  a{color:#7a4b12;font-weight:600} a.btn{color:#fff}
  :focus-visible{outline:2px solid #1a1714;outline-offset:2px}
  [hidden]{display:none}
  .scopes{background:#faf8f5;border:1px solid #ede9e3;border-radius:8px;padding:12px 14px;margin:12px 0;font-size:13.5px}
  .scopes label{display:flex;gap:10px;align-items:flex-start;padding:6px 0;line-height:1.45;cursor:pointer}
  .scopes input[type=checkbox]{flex:none;width:18px;height:18px;margin:1px 0 0;accent-color:#7a4b12}
  .group{padding:8px 0;border-top:1px solid #ede9e3} .group:first-of-type{border-top:none;padding-top:0}
  .gl{display:flex;justify-content:space-between;gap:8px;margin:0 0 2px;color:#1a1714;font-weight:600;font-size:13.5px}
  .tag{font-weight:600;font-size:11.5px;color:#4a443e;border:1px solid #c9c0b2;border-radius:999px;padding:1px 8px;white-space:nowrap}
  .scopes .note{margin:2px 0 0;font-size:13px}
  .muted{font-size:13px;color:#6b6560;margin-top:14px}
  .every{color:#1a1714;margin:12px 0}
  .host{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:15px;font-weight:600;color:#1a1714;background:#faf8f5;border:1px solid #e5e0da;border-radius:8px;padding:8px 12px;margin:8px 0;word-break:break-all}
  .warn{background:#f5e6d0;border:1px solid #e5c69c;color:#7a4b12;border-radius:8px;padding:10px 12px;font-size:13px;line-height:1.5}
  .err{color:#b3261e;font-size:14px;font-weight:600}
</style></head><body><div class="card">${body}</div></body></html>`,
  {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; script-src ${nonce ? `'nonce-${nonce}'` : "'none'"}; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'`
    }
  });

const newNonce = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
const scriptJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c');

const LINK_USED = 'That sign-in link has expired or was already used. Enter your email for a new one.';

/** `notice`: why they are seeing this page (again), above the email box. */
function signInPage(env, oauthQuery, notice = '') {
  const nonce = newNonce();
  return PAGE('Sign in', `
    <h1>Sign in to connect your AI</h1>
    <div id="ask">
      ${notice ? `<p class="warn" role="status">${esc(notice)}</p>` : `<p>An AI assistant is asking to connect to your charts on ${esc(SITE.name)}.</p>`}
      <form id="f">
        <label class="field" for="email">Your email</label>
        <input type="email" id="email" name="email" autocomplete="email" placeholder="you@example.com" required autofocus>
        <button type="submit" id="send">Email me a sign-in link</button>
      </form>
      <p class="err" id="err" role="alert" hidden></p>
      <p class="muted">We save your birth details, not the finished chart. Next, you’ll choose what your AI can see.</p>
    </div>
    <div id="sent" hidden>
      <p><strong>Check your email.</strong> We sent a link to <strong id="to"></strong> from ${esc(SITE.name)} (${esc(getEmailFrom(env))}). It works once, for 15 minutes.</p>
      <p><strong>Open it in this browser</strong>, so you can finish connecting.</p>
      <p>Nothing after a minute? Check spam, or <button type="button" class="link" id="again">send another</button>.</p>
    </div>
    <script nonce="${nonce}">
      const $ = (id) => document.getElementById(id);
      $('f').addEventListener('submit', async (e) => {
        e.preventDefault();
        $('err').hidden = true;
        $('send').disabled = true;
        const email = $('email').value.trim();
        let res;
        try {
          res = await fetch('/api/auth/sign-in/magic-link', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ email, callbackURL: '/authorize', metadata: { oauthQuery: ${scriptJson(oauthQuery)} } })
          });
        } catch {}
        $('send').disabled = false;
        if (res && res.ok) {
          $('to').textContent = email;
          $('ask').hidden = true;
          $('sent').hidden = false;
          return;
        }
        $('err').textContent = res && res.status === 429
          ? 'Too many sign-in emails just now. Wait a minute, then try again.'
          : 'We couldn’t send the email. Try again in a minute.';
        $('err').hidden = false;
      });
      $('again').addEventListener('click', () => {
        $('sent').hidden = true;
        $('ask').hidden = false;
        $('email').focus();
      });
    </script>
  `, nonce);
}

/** "claude.ai", or "cursor://anysphere…" for non-web redirect URIs. */
function redirectLabel(redirectUri) {
  try {
    const u = new URL(redirectUri);
    return /^https?:$/.test(u.protocol) ? u.host : `${u.protocol}//${u.host}`;
  } catch {
    return redirectUri;
  }
}

/** Scopes available to grant: supported requested scopes, or default chart scopes. */
export function grantedScopes(requested) {
  const ok = (requested || []).filter((s) => SCOPES.includes(s));
  return ok.length ? ok : [...CHART_SCOPES];
}

/** Only S256 PKCE (the provider already refuses plain/missing methods). */
const pkceMissing = ({ codeChallenge, codeChallengeMethod }) => !codeChallenge || codeChallengeMethod !== 'S256';

const nothingToConnect = () => PAGE('Connect', `<h1>Nothing to connect</h1>
        <p>This page opens when an AI asks to connect to ${esc(SITE.name)}. To connect yours, start on the
        <a href="/connect">Connect your AI</a> page.</p>`);

/** Why an OAuth request was refused, for our logs; the person gets the page above. */
function refused(why) {
  logEvent('authorize_refused', why, 'warn');
  return nothingToConnect();
}

function isLoopback(redirectUri) {
  try {
    const u = new URL(redirectUri);
    return /^https?:$/.test(u.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

/** "Jun 15, 1990" from a stored date. */
function birthDay(iso) {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * The account's own chart, as the permission page shows it: { id, name, birth_date }, null when no
 * chart is marked Me, undefined when it could not be read.
 */
async function findMe(env, userId) {
  try {
    return await env.DB.prepare(`
      SELECT p.id, p.name, p.birth_date FROM people p
      JOIN obc_person_meta m ON m.user_id = p.user_id AND m.person_id = p.id AND m.deleted_at IS NULL
      WHERE p.user_id = ?1 AND p.deleted_at IS NULL AND m.is_self = 1
      ORDER BY p.updated_at DESC LIMIT 1
    `).bind(userId).first() ?? null;
  } catch (err) {
    logEvent('authorize_me_failed', errorKind(err));
    return undefined;
  }
}

/**
 * Turn on "Let my AI see my chart" for the one person the page named, if they are still Me. The row is
 * stamped as edited, so every device takes it. Nobody else changes, and nothing is ever turned off here.
 */
async function letAiSeeMe(env, userId, personId) {
  await env.DB.prepare(`
    UPDATE people SET ai_access = 1, updated_at = ?3
    WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL AND ai_access = 0
      AND EXISTS (SELECT 1 FROM obc_person_meta m
        WHERE m.user_id = ?1 AND m.person_id = ?2 AND m.is_self = 1 AND m.deleted_at IS NULL)
  `).bind(userId, personId, new Date(env?.NOW ?? Date.now()).toISOString()).run();
}

export function consentPage(clientName, { id: userId, email }, qs, redirectUri, scopes, me = null) {
  const host = redirectLabel(redirectUri);
  const local = isLoopback(redirectUri);
  const known = local || KNOWN_CLIENT_HOSTS.has(host);
  const chartList = scopes.filter((s) => CHART_SCOPES.includes(s));
  const noteList = scopes.filter((s) => NOTE_SCOPES.includes(s));
  const seesChart = chartList.includes('charts:read');
  const label = (s) => (s === 'charts:read' && me
    ? `See my chart: <strong>${esc(me.name)} · ${esc(birthDay(me.birth_date))}</strong>`
    : esc(SCOPE_TEXT[s]));

  return PAGE('Connect', `
    <h1>Connect “${esc(clientName)}”?</h1>
    <p>Signed in as <strong>${esc(email)}</strong>. This connects to:</p>
    <div class="host" id="redirect-host">${esc(host)}</div>${local ? '<p class="muted">An app on this computer.</p>' : ''}
    ${known ? '' : `<p class="warn"><strong>Check this address.</strong> The name above is chosen by the app itself and is not verified. Only connect if you started this from your AI assistant and recognise <strong>${esc(host)}</strong>.</p>`}
    <form method="post" action="/authorize">
      <input type="hidden" name="qs" value="${esc(qs)}">
      <input type="hidden" name="account" value="${esc(userId)}">
      ${seesChart && me ? `<input type="hidden" name="me" value="${esc(me.id)}">` : ''}
      <div class="scopes">
        ${chartList.length ? `<div class="group" data-group="chart">
          <p class="gl"><span>My chart</span></p>
          ${chartList.map((s) => `<label><input type="checkbox" name="scope" value="${esc(s)}" checked><span>${label(s)}</span></label>`).join('')}
          ${seesChart && !me ? '<p class="note">You haven’t added your chart yet. Your AI sees it once you do.</p>' : ''}
        </div>` : ''}
        ${noteList.length ? `<div class="group" data-group="notes">
          <p class="gl"><span>My notes</span>${chartList.length ? '<span class="tag">Off until you choose</span>' : ''}</p>
          ${noteList.map((s) => `<label><input type="checkbox" name="scope" value="${esc(s)}"${!chartList.length && s === 'notes:read' ? ' checked' : ''}><span>${label(s)}</span></label>`).join('')}
        </div>` : ''}
        ${chartList.length ? `<div class="group" data-group="people">
          <p class="gl"><span>Other people</span><span class="tag">Hidden</span></p>
          <p class="note">Turn them on one at a time in People.</p>
        </div>` : ''}
      </div>
      ${seesChart ? '<p class="every">Your chart becomes visible to <strong>every AI you connect</strong>. You can hide it in People or disconnect an AI on the Connect page.</p>' : '<p class="every">You can disconnect an AI any time on the Connect page.</p>'}
      <button type="submit">Connect</button>
      <button type="submit" class="quiet" name="decision" value="cancel">Cancel</button>
    </form>
  `);
}

function safeCallbackURL(raw) {
  if (typeof raw !== 'string' || !/^\/(?![/\\])/.test(raw)) return '/';
  return raw;
}

/**
 * Magic-link interstitial — emails link HERE instead of the raw verify
 * endpoint. Mail scanners prefetch GETs and would consume the single-use
 * token before the human clicks; a deliberate button press spends it.
 */
export function verifyInterstitial(request) {
  const url = new URL(request.url);
  const token = url.searchParams.get('token') || '';
  const callbackURL = safeCallbackURL(url.searchParams.get('callbackURL') || '/');
  if (!token || !/^[A-Za-z0-9_-]+$/.test(token)) {
    return PAGE('Sign in', `<h1>Link incomplete</h1><p>Part of this sign-in link is missing.</p><a class="btn" href="/settings">Get a new link</a>`);
  }
  const verifyHref = `/api/auth/magic-link/verify?token=${encodeURIComponent(token)}&callbackURL=${encodeURIComponent(callbackURL)}`;
  return PAGE('Sign in', `
    <h1>Finish signing in</h1>
    <p>One tap and you’re in. This link works once.</p>
    <a class="btn" href="${esc(verifyHref)}">Sign in to ${esc(SITE.name)}</a>
    <p class="muted">Didn't request this? You can safely close this page.</p>
  `);
}

/** The request an AI sent the person here with, checked: { oauthReqInfo, client }, or { page } saying why not. */
async function readAuthorize(env, origin, qs) {
  try {
    const oauthReqInfo = await env.OAUTH_PROVIDER.parseAuthRequest(new Request(`${origin}/authorize${qs}`, { method: 'GET' }));
    const client = await env.OAUTH_PROVIDER.lookupClient(oauthReqInfo.clientId);
    if (!client) return { page: refused({ reason: 'unknown_client' }) };
    if (pkceMissing(oauthReqInfo)) return { page: refused({ reason: 'no_pkce' }) };
    return { oauthReqInfo, client };
  } catch (err) {
    return { page: refused(errorKind(err)) };
  }
}

/** Back to the AI with the standard "declined" answer. */
function declined({ redirectUri, state }) {
  const url = new URL(redirectUri);
  url.searchParams.set('error', 'access_denied');
  url.searchParams.set('error_description', 'The user chose not to connect.');
  if (state) url.searchParams.set('state', state);
  return new Response(null, { status: 302, headers: { location: url.toString(), 'cache-control': 'no-store' } });
}

export async function handleAuthorize(request, env) {
  const url = new URL(request.url);

  if (request.method === 'GET') {
    let qs = url.search;
    let finished = false;
    const pending = url.searchParams.get('pending');
    if (pending) {
      // Back from the magic link or from the app: resume the parked OAuth request.
      qs = null;
      if (/^[A-Za-z0-9_-]{16,64}$/.test(pending)) {
        qs = await env.OAUTH_KV.get(pendingKey(pending));
        if (!qs) qs = await env.OAUTH_KV.get(legacyPendingKey(pending));
      }
      if (!qs) {
        const signedIn = await getSession(env, request);
        return PAGE('Connect', `<h1>This connect link has expired</h1>
          <p>Go back to your AI app and start connecting ${esc(SITE.name)} again.${signedIn ? ' You’re signed in now, so it takes one click.' : ''}</p>`);
      }
      finished = url.searchParams.has('finish');
    }

    // Validate the OAuth request early so broken clients fail clearly
    const { oauthReqInfo, client, page } = await readAuthorize(env, url.origin, qs);
    if (page) return page;

    const session = await getSession(env, request);
    if (!session) return signInPage(env, qs, pending && url.searchParams.has('error') ? LINK_USED : '');

    const scopes = grantedScopes(oauthReqInfo.scope);
    const me = await findMe(env, session.user.id);
    if (me === null && !finished && scopes.includes('charts:read')) {
      // The chart may be in this browser, not yet on the account: the app saves it, or asks for one.
      const id = pending || await parkAuthorize(env, qs);
      if (id) return Response.redirect(`${url.origin}/connect?finish=${id}`, 302);
    }
    return consentPage(client.clientName || 'AI assistant', session.user, qs, oauthReqInfo.redirectUri, scopes, me);
  }

  if (request.method === 'POST') {
    // Same-origin guard for the consent form.
    if (request.headers.get('Origin') !== url.origin) return new Response('Bad origin', { status: 403 });

    const form = await request.formData();
    const qs = String(form.get('qs') || '');
    const { oauthReqInfo, client, page } = await readAuthorize(env, url.origin, qs);
    if (page) return page;
    if (form.get('decision') === 'cancel') return declined(oauthReqInfo);

    const session = await getSession(env, request);
    if (!session) return signInPage(env, qs, 'You were signed out. Sign in to finish connecting.');
    // Another account signed in since the page was drawn: show the page again, naming that one.
    if (form.get('account') !== session.user.id) return Response.redirect(`${url.origin}/authorize${qs}`, 303);

    const scopes = grantedScopes(oauthReqInfo.scope);
    const allowed = new Set(scopes);
    const chosen = form.getAll('scope').filter((s) => typeof s === 'string' && allowed.has(s));
    if (!chosen.length) {
      const empty = PAGE('Connect', `<h1>Nothing selected</h1>
        <p>Tick at least one item to connect.</p>
        <p><a href="/authorize${esc(qs)}">Back to the choices</a></p>`);
      return new Response(empty.body, { status: 400, headers: empty.headers });
    }
    const clientName = client.clientName || oauthReqInfo.clientId || 'AI assistant';
    const shownMe = form.get('me');
    if (chosen.includes('charts:read')) {
      // Someone else was chosen as Me since the page was drawn: ask again, naming them.
      const me = await findMe(env, session.user.id);
      if (me && me.id !== shownMe) return consentPage(clientName, session.user, qs, oauthReqInfo.redirectUri, scopes, me);
    }

    // RFC 8707: when `/authorize` omits `resource`, bind the grant & token audience to `<origin>/mcp`.
    // When `resource` IS supplied (e.g. wrong/root resource), keep it so strict audience checks catch it.
    const effectiveResource = oauthReqInfo.resource || `${url.origin}/mcp`;

    const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
      request: { ...oauthReqInfo, resource: effectiveResource },
      userId: session.user.id,
      metadata: { email: session.user.email, clientName },
      scope: chosen,
      props: {
        userId: session.user.id,
        email: session.user.email,
        scope: chosen,
        clientId: oauthReqInfo.clientId,
        clientName,
        audience: effectiveResource
      }
    });
    // The app's registration starts its year again, so it is kept longer than the connection just made.
    await env.OAUTH_PROVIDER.updateClient(oauthReqInfo.clientId, {}).catch((err) => logEvent('client_renew_failed', errorKind(err)));
    // Only once connected. If this one write fails, the AI is told the chart is hidden and where to turn it on.
    if (chosen.includes('charts:read') && shownMe) {
      await letAiSeeMe(env, session.user.id, String(shownMe)).catch((err) => logEvent('authorize_me_failed', errorKind(err)));
    }
    return Response.redirect(redirectTo, 302);
  }

  return new Response('Method not allowed', { status: 405 });
}
