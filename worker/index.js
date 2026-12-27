/**
 * Open Birth Chart — Cloudflare Worker entry.
 *
 * Wrapped by @cloudflare/workers-oauth-provider:
 *   /mcp                                   → OAuth-protected MCP server (RFC 8707 audience enforced; metered)
 *   /oauth/token, /oauth/register,
 *   /.well-known/oauth-protected-resource,
 *   /.well-known/oauth-authorization-server → handled by OAuthProvider (RFC 9728 + RFC 8414)
 *   everything else                        → defaultHandler (worker/handler.js)
 */

import OAuthProvider from '@cloudflare/workers-oauth-provider';
import { apiCors, defaultHandler } from './handler.js';
import { errorKind, logEvent, routeLabel } from './log.js';
import { mcpHandler } from './mcp.js';
import { clientIp, overRateLimit, pruneRateLimits } from './rate-limit.js';
import { runDigestCron } from './digest.js';
import {
  SCOPES,
  buildProtectedResourceMetadata,
  httpsRedirect,
  rejectTokenWithoutVerifier,
  resolveOrigin,
  scopeTokenProps,
  siteOrigin,
  withSecurityHeaders,
  wwwRedirect
} from './security.js';

const DAY = 24 * 60 * 60;

const createOAuthProvider = (env) => new OAuthProvider({
  apiRoute: '/mcp',
  apiHandler: mcpHandler,
  defaultHandler,
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/oauth/token',
  clientRegistrationEndpoint: '/oauth/register',
  scopesSupported: SCOPES,
  // RFC 9728 metadata is served per origin in fetch() below; these defaults only fill gaps.
  resourceMetadata: { scopes_supported: SCOPES, resource_name: buildProtectedResourceMetadata().resource_name },
  // OAuth 2.1: S256 only. Without a code_challenge the method defaults to
  // "plain", so this also rejects authorize requests that skip PKCE.
  allowPlainPKCE: false,
  // Counted from the day of connecting; renewing doesn't extend it. The Connect page says "6 months".
  refreshTokenTTL: 180 * DAY,
  // Longer than a connection, so an AI can connect again without registering again. Each connection starts it again.
  clientRegistrationTTL: 365 * DAY,
  tokenExchangeCallback: (options) => scopeTokenProps(options, env)
});

// A deployment's settings never change while it runs, so one provider per site address is enough.
const oauthProviders = new Map();
function oauthProviderFor(env) {
  const origin = siteOrigin(env);
  if (!oauthProviders.has(origin)) oauthProviders.set(origin, createOAuthProvider({ SITE_ORIGIN: origin }));
  return oauthProviders.get(origin);
}

const PRM_PATHS = new Set(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']);
function isProtectedResourceMetadataPath(pathname) {
  return PRM_PATHS.has(pathname);
}

function isNoStoreOAuthPath(pathname) {
  return pathname === '/mcp' || pathname.startsWith('/oauth/');
}

function ensureNoStore(response, pathname) {
  if (!isNoStoreOAuthPath(pathname) || response.headers.has('cache-control')) return response;
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store');
  return new Response(response.body, { status: response.status, headers });
}

// Each registration writes a KV record that lasts a year. Hosted AI apps register many users' connectors from
// a few shared addresses, so the cap leaves them room.
const REGISTRATIONS_PER_MINUTE = 20;
// Every request from a Worker on another zone comes from 2a06:98c0:3600::103, so all AI apps hosted
// on Workers share it; Cloudflare names the calling Worker's zone in `CF-Worker`
// (developers.cloudflare.com/fundamentals/reference/http-headers). Each zone gets its own cap, so
// one Worker can't use up the others'; requests without the header share one. Written as `clientIp` keys it.
const WORKERS_EGRESS_IP = '2a06:98c0:3600:0000:0000:0000:0000:0000';
const WORKERS_REGISTRATIONS_PER_MINUTE = 200;

/** The rate-limit key for a registration: the address, or for a Worker its zone. */
export function registrationKey(request) {
  const ip = clientIp(request);
  if (ip !== WORKERS_EGRESS_IP) return ip ? `register:${ip}` : null;
  const zone = (request.headers.get('cf-worker') || '').trim().toLowerCase().slice(0, 253);
  return `register:${ip}:${zone || '-'}`;
}

async function limitClientRegistration(request, env, url) {
  if (url.pathname !== '/oauth/register' || request.method !== 'POST') return null;
  const key = registrationKey(request);
  const cap = clientIp(request) === WORKERS_EGRESS_IP ? WORKERS_REGISTRATIONS_PER_MINUTE : REGISTRATIONS_PER_MINUTE;
  const retryAfter = key ? await overRateLimit(env, key, cap) : null;
  if (retryAfter == null) return null;
  const origin = request.headers.get('Origin');
  return Response.json(
    { error: 'temporarily_unavailable', error_description: 'Too many client registrations from this address. Try again shortly.' },
    { status: 429, headers: { 'retry-after': String(retryAfter), ...(origin ? { 'access-control-allow-origin': origin } : {}) } }
  );
}

async function handleFetch(request, env, ctx) {
  const url = new URL(request.url);
  const upgrade = wwwRedirect(url, env) ?? httpsRedirect(url, env);
  if (upgrade) return upgrade;
  const noVerifier = await rejectTokenWithoutVerifier(request);
  if (noVerifier) return ensureNoStore(noVerifier, url.pathname);
  const tooMany = await limitClientRegistration(request, env, url);
  if (tooMany) return ensureNoStore(tooMany, url.pathname);
  const response = await oauthProviderFor(env).fetch(request, env, ctx);
  if (request.method === 'GET' && isProtectedResourceMetadataPath(url.pathname) && response.ok) {
    // Both well-known paths name the /mcp resource on this origin. The provider
    // would derive the bare origin for the unsuffixed path, an audience /mcp rejects.
    // Keep the provider's CORS headers; replace only the body.
    const headers = new Headers(response.headers);
    headers.delete('content-length');
    headers.set('Cache-Control', 'public, max-age=300');
    const body = JSON.stringify(buildProtectedResourceMetadata(resolveOrigin(url, env)));
    return new Response(body, { status: 200, headers });
  }
  return ensureNoStore(response, url.pathname);
}

/** Anything nobody caught: a plain answer, and one log line with the route and the kind of error. */
function serverError(request, env, err) {
  const { pathname } = new URL(request.url);
  logEvent('request_failed', { method: request.method, route: routeLabel(pathname), ...errorKind(err) });
  const message = 'Something went wrong on our side. Please try again.';
  const headers = { 'cache-control': 'no-store' };
  return /^\/(api|mcp|oauth)(\/|$)/.test(pathname)
    ? Response.json({ error: 'server_error', message }, { status: 500, headers: { ...headers, ...apiCors(request, env) } })
    : new Response(message, { status: 500, headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' } });
}

export default {
  async fetch(request, env, ctx) {
    let response;
    try {
      response = await handleFetch(request, env, ctx);
    } catch (err) {
      response = serverError(request, env, err);
    }
    return withSecurityHeaders(response, env, request);
  },

  async scheduled(_event, env, ctx) {
    // Digest queue cron (0 15 * * *)
    // Addresses are forgotten first, whatever happens to the digest.
    const work = pruneRateLimits(env).then(() => runDigestCron(env, ctx)).then(({ skipped, ...counts }) => {
      logEvent('digest_run', {
        checkedUsers: counts.checkedUsers, replanned: counts.replanned, sent: counts.sent,
        skippedCap: skipped.cap, skippedLate: skipped.late, skippedGone: skipped.gone, leftDue: counts.leftDue, errors: counts.errors
      }, counts.errors ? 'error' : 'log');
      return { ...counts, skipped };
    }, (err) => {
      logEvent('digest_failed', errorKind(err));
      throw err; // Cloudflare marks the run as failed
    });
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(work);
    }
    return work;
  }
};
