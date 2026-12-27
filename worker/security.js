// Ported from open-human-design@6b619a4 worker/security.js
/**
 * Site identity, transport hardening, CSP, and OAuth PKCE/scope guards
 * for every Open Birth Chart Worker response.
 *
 *   - http:// on the staging/production host → 301 to https:// (before any
 *     auth code runs, so session cookies and magic links are https-only)
 *   - security headers on every route: CSP, HSTS, frame-ancestors / XFO,
 *     nosniff, Referrer-Policy, Permissions-Policy, and X-Robots-Tag: noindex
 *     while STAGING === 'true'
 *   - /oauth/token: authorization_code exchanges must carry a PKCE
 *     code_verifier (with allowPlainPKCE: false, /authorize only accepts S256)
 */

import { ORIGIN } from '@natal/contract';

/** What the site is called, wherever it runs. Its address, sender and service name come from the environment, below. */
export const SITE = {
  name: 'Open Birth Chart',
  emailName: 'Open Birth Chart',
  // The open-source calculation engine's home (`homepage` in natalengine's package.json).
  engineHome: 'https://natalengine.com'
};

// Used when a setting is missing. wrangler.jsonc sets all three for staging and for production, and
// scripts/ohd-drift.mjs checks them.
const DEFAULTS = {
  origin: ORIGIN,
  // Cloudflare Email Sending is onboarded on unforced.dev, not on the natal. subdomain.
  emailFrom: 'natal@unforced.dev',
  service: 'natal-staging'
};

const DEV_ORIGINS = ['http://localhost:5174', 'http://localhost:8787'];

/** The site's own address, from `env.SITE_ORIGIN` (`https://host`, nothing after it). */
export function siteOrigin(env = null) {
  const raw = typeof env?.SITE_ORIGIN === 'string' ? env.SITE_ORIGIN.trim() : '';
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && !url.port && VALID_HOST_RE.test(url.hostname)) return url.origin;
  } catch {}
  return DEFAULTS.origin;
}

/** Staging, or a local test run. Everything else is the real thing and must have its secrets set. */
export function isTestSite(env = null) {
  return env?.STAGING === 'true' || env?.LOCAL_TEST_MODE === 'true';
}

/** The site's host name: `openbirthchart.com`, or `natal.unforced.dev` on staging. */
export function siteDomain(env = null) {
  return new URL(siteOrigin(env)).hostname;
}

/** What `/api/health` calls this deployment, from `env.SERVICE_NAME`. */
export function serviceName(env = null) {
  const raw = typeof env?.SERVICE_NAME === 'string' ? env.SERVICE_NAME.trim() : '';
  return raw || DEFAULTS.service;
}

/** The MCP resource AI connections are bound to: the site's address + `/mcp`. */
export function mcpResource(env = null) {
  return `${siteOrigin(env)}/mcp`;
}

/** `www.` goes to the bare address, same path and query. Before anything else runs, so no session or AI connection starts on www. */
export function wwwRedirect(url, env = null) {
  if (url.hostname !== `www.${siteDomain(env)}`) return null;
  return Response.redirect(`${siteOrigin(env)}${url.pathname}${url.search}`, 301);
}

const EMAIL_RE = /^[^\s@<>"]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

/**
 * Sender address for every outgoing email (magic links, digests).
 * `env.EMAIL_FROM` (a wrangler var): each site sends from its own onboarded address.
 * An invalid one falls back to the default rather than breaking sends.
 */
export function getEmailFrom(env) {
  const raw = typeof env?.EMAIL_FROM === 'string' ? env.EMAIL_FROM.trim() : '';
  return raw && EMAIL_RE.test(raw) ? raw : DEFAULTS.emailFrom;
}

export const SCOPES = ['charts:read', 'charts:write', 'notes:read', 'notes:write'];
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const VALID_HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;

export function isLocalHost(hostname) {
  return LOCAL_HOSTS.has(hostname);
}

/**
 * Parse optional comma-separated `env.EXTRA_HOSTS` (e.g. `"example.com,www.example.com"`)
 * into normalized, validated hostnames for multi-host cutover readiness.
 */
export function parseExtraHosts(env = null) {
  const raw = typeof env === 'string' ? env : env?.EXTRA_HOSTS;
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const seen = new Set();
  const hosts = [];
  for (const part of raw.split(',')) {
    const host = part.trim().toLowerCase();
    if (!host || !VALID_HOST_RE.test(host) || seen.has(host)) continue;
    seen.add(host);
    hosts.push(host);
  }
  return hosts;
}

/** The hosts this deployment answers for: its own, plus any valid `env.EXTRA_HOSTS`. */
export function getProdHosts(env = null) {
  return new Set([siteDomain(env), ...parseExtraHosts(env)]);
}

/**
 * Origins that may send signed-in requests: the site's own, each extra host's, and the local dev
 * servers, except on a public site (one with its own `SITE_ORIGIN` that is not staging).
 */
export function getTrustedOrigins(env = null) {
  const isPublic = Boolean(env?.SITE_ORIGIN) && !isTestSite(env);
  return [...new Set([
    siteOrigin(env),
    ...(isPublic ? [] : DEV_ORIGINS),
    ...parseExtraHosts(env).map((host) => `https://${host}`)
  ])];
}

/**
 * Allowlisted origin for canonical links, OG metadata, sitemap URLs, and cache keys.
 * Local dev hosts preserve their origin; the site's own host and `env.EXTRA_HOSTS`
 * normalize to `https://<host>`; unknown/spoofed `Host` values fall back to `siteOrigin(env)`.
 */
export function resolveOrigin(requestOrUrl, env = null) {
  if (!requestOrUrl) return siteOrigin(env);
  const url = parseRequestUrl(requestOrUrl);
  if (!url) return siteOrigin(env);
  const hostname = url.hostname.toLowerCase();
  if (LOCAL_HOSTS.has(hostname)) return url.origin;
  if (getProdHosts(env).has(hostname)) return `https://${hostname}`;
  return siteOrigin(env);
}

/**
 * better-auth baseURL, pinned to https outside local dev so session cookies
 * are always Secure and magic links always https. Local dev keeps its origin.
 */
export function authBaseURL(url) {
  if (LOCAL_HOSTS.has(url.hostname)) return url.origin;
  return `https://${url.host}`;
}

export function httpsRedirect(url, env = null) {
  if (url.protocol !== 'http:' || !getProdHosts(env).has(url.hostname)) return null;
  const to = new URL(url);
  to.protocol = 'https:';
  return Response.redirect(to.toString(), 301);
}

// Strict same-origin CSP: place search goes through the Worker,
// so connect-src stays 'self' and no unsafe-hashes script exception is needed.
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'"
].join('; ');

const HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
};

const PRIVATE_ROBOTS_PREFIXES = ['/api', '/oauth', '/mcp', '/folio', '/settings', '/authorize', '/auth', '/digest'];

function parseRequestUrl(requestOrUrl) {
  if (!requestOrUrl) return null;
  if (requestOrUrl instanceof URL) return requestOrUrl;
  try {
    return new URL(typeof requestOrUrl === 'string' ? requestOrUrl : requestOrUrl.url);
  } catch {
    return null;
  }
}

/**
 * True when a response must carry `X-Robots-Tag: noindex, nofollow`:
 *   - staging (`env.STAGING === 'true'`), OR
 *   - private birth-data share link (`?d=`, `?a.d=`, `?b.d=`), OR
 *   - private/auth/API routes (`/api/*`, `/oauth/*`, `/mcp*`, `/folio*`, `/settings*`, `/authorize`, `/auth/*`, `/digest/*`).
 */
export function shouldNoindex(requestOrUrl = null, env = null) {
  if (env?.STAGING === 'true') return true;
  const url = parseRequestUrl(requestOrUrl);
  if (!url) return false;
  if (url.searchParams.has('d') || url.searchParams.has('a.d') || url.searchParams.has('b.d')) {
    return true;
  }
  const pathname = url.pathname || '/';
  return PRIVATE_ROBOTS_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/** Copy of `response` with security headers set (a page's own CSP wins). */
export function withSecurityHeaders(response, env = null, request = null) {
  const out = new Response(response.body, response);
  for (const [k, v] of Object.entries(HEADERS)) out.headers.set(k, v);
  if (!out.headers.has('Content-Security-Policy')) out.headers.set('Content-Security-Policy', CSP);
  if (shouldNoindex(request, env)) out.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return out;
}

/**
 * OAuthProvider tokenExchangeCallback: copy the token's scopes (a client may
 * downscope at /oauth/token) into its props for MCP tools.
 * The provider already passes the full grant when the client sends no scope,
 * and [] when it downscopes to nothing, so props never widen past the token.
 */
export function scopeTokenProps({ props, requestedScope }, env = null) {
  const scope = (requestedScope || []).filter((s) => SCOPES.includes(s));
  // RFC 8707 at /token: a grant made before /authorize bound an audience (or a refresh of one)
  // gets the canonical /mcp audience, so validateMcpAudience can require one without locking out
  // connectors authorised earlier. An audience already on the grant is kept as is.
  return { accessTokenProps: { ...props, scope, audience: props?.audience ?? mcpResource(env) } };
}

/** 400 for an authorization_code exchange with no code_verifier, else null. */
export async function rejectTokenWithoutVerifier(request) {
  const url = new URL(request.url);
  if (url.pathname !== '/oauth/token' || request.method !== 'POST') return null;
  let body;
  try {
    body = new URLSearchParams(await request.clone().text());
  } catch {
    return null; // let the provider produce its own error
  }
  if (body.get('grant_type') !== 'authorization_code' || body.get('code_verifier')) return null;
  return Response.json(
    { error: 'invalid_request', error_description: 'code_verifier is required (PKCE S256)' },
    { status: 400 }
  );
}

/**
 * RFC 9728 Protected Resource Metadata for Open Birth Chart's MCP server, for the
 * origin it is served from: `mcpResource(env)` on the site's own host, the
 * local origin under wrangler dev (so a local client never gets sent to prod).
 */
export function buildProtectedResourceMetadata(origin = siteOrigin()) {
  return {
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    scopes_supported: [...SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: SITE.name
  };
}

/** Build a RFC 9728 / RFC 6750 WWW-Authenticate challenge header for /mcp 401s. */
export function buildMcpWwwAuthenticate(requestUrl, { error = 'invalid_token', description = '' } = {}) {
  const url = requestUrl instanceof URL ? requestUrl : new URL(String(requestUrl));
  const metadataUrl = `${url.origin}/.well-known/oauth-protected-resource/mcp`;
  const parts = [`resource_metadata="${metadataUrl}"`];
  if (error) parts.push(`error="${error}"`);
  if (description) parts.push(`error_description="${description.replace(/"/g, "'")}"`);
  return `Bearer ${parts.join(', ')}`;
}

/**
 * Strict RFC 8707 audience check for `/mcp` requests:
 * The audience URI must match `/mcp` on the request's origin (or `mcpResource(env)`
 * on the site's own host). Root `/` or unrelated paths/origins are rejected.
 */
export function isValidMcpAudience(audience, requestUrl, env = null) {
  if (!audience) return false;
  const reqUrl = requestUrl instanceof URL ? requestUrl : new URL(String(requestUrl));
  const allowed = new Set([`${reqUrl.origin}/mcp`]);
  if (reqUrl.hostname === siteDomain(env)) allowed.add(mcpResource(env));
  const values = Array.isArray(audience) ? audience : [audience];
  if (!values.length) return false;
  return values.some((raw) => {
    if (typeof raw !== 'string') return false;
    try {
      const parsed = new URL(raw);
      if (parsed.hash) return false;
      const normalized = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
      return allowed.has(normalized);
    } catch {
      return false;
    }
  });
}

/**
 * Strict RFC 8707 audience guard for `/mcp` requests.
 * Returns a 401 Response with `WWW-Authenticate: Bearer resource_metadata=...`
 * if the token lacks a bound `/mcp` audience OR if any audience/resource on the
 * token or props does not match `<origin>/mcp`.
 */
export function validateMcpAudience(request, props = null, tokenAudience = null, env = null) {
  const url = new URL(request.url);
  const candidates = [];
  if (tokenAudience != null) candidates.push(tokenAudience);
  if (props?.audience != null) candidates.push(props.audience);
  if (props?.resource != null) candidates.push(props.resource);

  if (candidates.length === 0 || candidates.some((aud) => !isValidMcpAudience(aud, url, env))) {
    const missing = candidates.length === 0;
    return Response.json(
      {
        error: 'invalid_token',
        error_description: missing
          ? 'Token is missing a bound MCP resource audience'
          : 'Token audience does not match resource server'
      },
      {
        status: 401,
        headers: {
          'WWW-Authenticate': buildMcpWwwAuthenticate(url, {
            error: 'invalid_token',
            description: missing ? 'Missing audience' : 'Invalid audience'
          })
        }
      }
    );
  }
  return null;
}
