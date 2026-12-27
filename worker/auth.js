// Ported from open-human-design@6b619a4 worker/auth.js
/**
 * better-auth on Workers + D1 for Open Birth Chart.
 *
 * IMPORTANT: the auth instance is built PER REQUEST via createAuth(env) —
 * a module-singleton breaks on Workers because D1 bindings differ per request.
 *
 * Sign-in method: magic link (no passwords). Delivered via Cloudflare Email
 * Service (SEND_EMAIL) when bound; in explicit local test mode on loopback,
 * the generated interstitial link is also captured in OAUTH_KV so automated
 * browser tests can drive the real sign-in flow end-to-end.
 */

import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { getSessionCookie } from 'better-auth/cookies';
import { magicLink } from 'better-auth/plugins';
import { D1Dialect } from 'kysely-d1';
import { SITE, authBaseURL, getEmailFrom, getTrustedOrigins, isLocalHost, isTestSite } from './security.js';
import { parkPendingAuthorize } from './oauth-ui.js';
import { errorKind, logEvent } from './log.js';

const DEV_LINK_TTL = 300;
const devMagicLinkKey = (email) => `natal:dev-magic-link:${String(email).trim().toLowerCase()}`;
const escAttr = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function isLocalTestMode(env, url) {
  return env?.LOCAL_TEST_MODE === 'true' && isLocalHost(url.hostname);
}

async function captureLocalMagicLink(env, { email, url }) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (!isLocalTestMode(env, parsed)) return;
  if (env.OAUTH_KV) {
    await env.OAUTH_KV.put(
      devMagicLinkKey(email),
      JSON.stringify({ email, url, createdAt: new Date().toISOString() }),
      { expirationTtl: DEV_LINK_TTL }
    );
  }
}

export async function sendMagicLinkEmail(env, { email, url }) {
  await captureLocalMagicLink(env, { email, url });
  try {
    await trySendEmail(env, { email, url });
  } catch (err) {
    let isLocal = false;
    try { isLocal = isLocalHost(new URL(url).hostname); } catch {}
    if (isLocal) {
      // Local dev: the link in the logs stands in for the email.
      console.warn(`[magic-link] email send failed (${err.message}); link for ${email} → ${url}`);
      return;
    }
    // Never the link or the mail service's message (it can quote the address) off loopback. The person
    // is told, whoever they are: this says nothing about whether an account exists.
    logEvent('magic_link_failed', errorKind(err));
    throw new APIError('SERVICE_UNAVAILABLE', { code: 'EMAIL_NOT_SENT', message: 'We couldn\u2019t send the email. Try again in a minute.' });
  }
}

async function trySendEmail(env, { email, url }) {
  let isLocal = false;
  try { isLocal = isLocalHost(new URL(url).hostname); } catch {}

  if (env.SEND_EMAIL) {
    await env.SEND_EMAIL.send({
      to: email,
      from: { email: getEmailFrom(env), name: SITE.emailName },
      subject: `Your ${SITE.name} sign-in link`,
      text: [
        `Sign in to ${SITE.name}:`,
        '',
        url,
        '',
        "This link works once, for 15 minutes. Open it in the browser you started from. If you didn't request it, you can safely ignore this email."
      ].join('\n'),
      html: [
        '<div style="font-family:system-ui,sans-serif;max-width:420px;margin:0 auto;padding:24px">',
        `<h2 style="font-weight:500">Sign in to ${SITE.name}</h2>`,
        `<p><a href="${escAttr(url)}" style="display:inline-block;background:#9a5e1c;color:#fff;text-decoration:none;padding:10px 22px;border-radius:8px">Sign in</a></p>`,
        '<p style="color:#6b6560;font-size:13px">This link works once, for 15 minutes. Open it in the browser you started from. If you didn’t request it, you can safely ignore this email.</p>',
        '</div>'
      ].join('')
    });
    if (isLocal) console.log(`[magic-link] ${email} → ${url}`);
    return;
  }

  // Local dev without SEND_EMAIL bound: surface the link in logs.
  if (!isLocal) throw new Error('SEND_EMAIL is not bound');
  console.log(`[magic-link] ${email} → ${url}`);
}

/**
 * Local test helper for GET /api/dev/magic-link?email=...
 * Strictly gated to BOTH env.LOCAL_TEST_MODE === 'true' AND loopback host.
 */
export async function readDevMagicLink(env, request) {
  const url = new URL(request.url);
  if (!isLocalTestMode(env, url)) return null;
  const email = (url.searchParams.get('email') || '').trim().toLowerCase();
  if (!email) return Response.json({ error: 'missing email' }, { status: 400 });
  if (!env.OAUTH_KV) return Response.json({ error: 'kv unavailable' }, { status: 503 });
  const raw = await env.OAUTH_KV.get(devMagicLinkKey(email));
  if (!raw) return Response.json({ error: 'not found' }, { status: 404 });
  return new Response(raw, {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });
}

export function createAuth(env, baseURL) {
  // Without one the library signs sessions with its own published default, which anyone could forge.
  if (!env.BETTER_AUTH_SECRET && !isTestSite(env)) throw new Error('auth: BETTER_AUTH_SECRET is not set');
  const trustedOrigins = getTrustedOrigins(env);
  try {
    const parsed = new URL(baseURL);
    if (isLocalHost(parsed.hostname) && !trustedOrigins.includes(parsed.origin)) {
      trustedOrigins.push(parsed.origin);
    }
  } catch {}

  return betterAuth({
    baseURL,
    basePath: '/api/auth',
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins,
    database: {
      dialect: new D1Dialect({ database: env.DB }),
      type: 'sqlite'
    },
    session: {
      expiresIn: 60 * 60 * 24 * 90, // 90 days — low-stakes data, low friction
      updateAge: 60 * 60 * 24
    },
    // Client IP from Cloudflare's own header: X-Forwarded-For is client-
    // supplied, so keying on it would let anyone rotate past the limit.
    advanced: { ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] } },
    // Stored in D1 (migrations/0004_rate_limit.sql) so limits hold across isolates.
    rateLimit: {
      enabled: true,
      storage: 'database',
      customRules: {
        '/sign-in/magic-link': { window: 60, max: 5 }, // per IP; each one sends an email
        '/get-session': false                         // every page load; not worth a D1 write
      }
    },
    plugins: [
      magicLink({
        // 15 min — interstitial adds a human step, so give comfortable slack
        expiresIn: 900,
        sendMagicLink: async ({ email, url, metadata }) => {
          // Email the styled interstitial (/auth/verify), not the raw
          // endpoint: mail scanners prefetch links and would consume the
          // single-use token before the human clicks.
          const link = await parkPendingAuthorize(env, url, metadata);
          const interstitial = link.replace('/api/auth/magic-link/verify', '/auth/verify');
          return sendMagicLinkEmail(env, { email, url: interstitial });
        }
      })
    ]
  });
}

/** The session could not be looked up (a database or auth outage): not the same as being signed out. */
export class SessionLookupError extends Error {}

/** Session for an incoming request, or null when signed out. Throws SessionLookupError on an outage. */
export async function getSession(env, request) {
  // Without a cookie there is nothing to look up, so an outage never touches signed-out visitors.
  if (!getSessionCookie(request)) return null;
  try {
    const auth = createAuth(env, authBaseURL(new URL(request.url)));
    return await auth.api.getSession({ headers: request.headers });
  } catch (err) {
    logEvent('session_lookup_failed', errorKind(err));
    throw new SessionLookupError('session lookup failed');
  }
}
