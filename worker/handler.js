/**
 * Core HTTP request handler for Open Birth Chart (Web Fetch API, zero cloudflare:* imports
 * so it runs unchanged in workerd and in Node unit tests).
 *
 * Mounted as `defaultHandler` inside OAuthProvider in worker/index.js.
 */

import { SessionLookupError, createAuth, getSession, readDevMagicLink } from './auth.js';
import { handleSync } from './sync.js';
import { handleAuthorize, verifyInterstitial } from './oauth-ui.js';
import { authBaseURL, getTrustedOrigins, resolveOrigin, serviceName, shouldNoindex, siteDomain } from './security.js';
import { handleLlmsTxt } from './llms.js';
import { allowReviewedForEnv } from './editorial.js';
import { checkExportRateLimit, handleExport, handleSharePage, isExportPath, isSharePagePath, serveSpaAssetWithMeta } from './exports.js';
import { handlePlacesRequest } from './places.js';
import { handleOgChart, handleChartSvg } from './og.js';
import { handleSeoPage, handleSitemap, isSeoPath } from './seo.js';
import { handleAsk } from './ask.js';
import { handleReadings } from './readings.js';
import { handleDigestApi, handleDigestConfirm, handleDigestUnsubscribe } from './digest.js';
import { handleTimingIcs } from './ics.js';
import { handleAccount } from './account.js';
import {
  handleApiBond,
  handleApiChart,
  handleApiTiming,
  handleCalendarToken,
  handleEditorialCorpus,
  handleEditorialLookup,
  handleGuideContext,
  handleMe,
  handleNotes,
  handleOAuthGrants,
  handlePreferences,
  handleReadingContext,
  handleRelationalTiming
} from './api.js';

const CALC_API_PATHS = new Set([
  '/api/v1/chart',
  '/api/v1/timing',
  '/api/v1/bond',
  '/api/v1/places',
  '/api/timing.ics',
  '/api/v1/timing.ics'
]);

// /api CORS: credentialed, allowlisted origins only (Vite dev against wrangler dev, plus env.EXTRA_HOSTS).
const allowedOrigin = (origin, env) => getTrustedOrigins(env).includes(origin);

export function apiCors(request, env = null) {
  const origin = request.headers.get('Origin');
  if (!origin || !allowedOrigin(origin, env)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-OBC-Account',
    'Access-Control-Allow-Credentials': 'true',
    'Vary': 'Origin'
  };
}

export function withHeaders(response, extra) {
  if (!Object.keys(extra).length) return response;
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return new Response(response.body, { status: response.status, headers });
}

function checkCsrfOrigin(request, url, env = null) {
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin && !allowedOrigin(origin, env)) {
    return Response.json({ error: 'bad origin' }, { status: 403 });
  }
  return null;
}

/** Private calendar addresses: the route that makes them, and any feed opened with one. */
function isCalendarTokenRequest(url) {
  return url.pathname === '/api/v1/calendar-token'
    || ((url.pathname === '/api/timing.ics' || url.pathname === '/api/v1/timing.ics') && url.searchParams.has('token'));
}

/** decodeURIComponent that returns undefined for malformed escapes instead of throwing. */
function safeDecode(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

/** The page asking belongs to another account than the one this browser is signed in to now. */
class AccountChangedError extends Error {}

/**
 * The session, or null when signed out or without a database. An outage throws and becomes a 503 below.
 * A page still open from an earlier account names it (`x-obc-account`): its request must never read or
 * write the account signed in since, so it is refused with a 412.
 */
async function tryGetSession(env, request) {
  const session = env?.DB ? await getSession(env, request) : null;
  const pageAccount = request.headers.get('x-obc-account');
  if (session?.user?.id && pageAccount && pageAccount !== session.user.id) throw new AccountChangedError();
  return session;
}

/** For a request that carries its own birth data: an outage counts as signed out, since no account is needed. */
async function optionalSession(env, request) {
  try {
    return await tryGetSession(env, request);
  } catch (err) {
    if (err instanceof SessionLookupError || err instanceof AccountChangedError) return null;
    throw err;
  }
}

function sessionUnavailable(request, env, url) {
  const message = 'Your account can\u2019t be reached right now. Try again in a minute.';
  const headers = { 'retry-after': '30', 'cache-control': 'no-store' };
  return url.pathname.startsWith('/api/')
    ? Response.json({ error: 'temporarily_unavailable', message }, { status: 503, headers: { ...headers, ...apiCors(request, env) } })
    : new Response(message, { status: 503, headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' } });
}

async function handleHealth(env) {
  let db = 'unbound';
  if (env?.DB) {
    try {
      const row = await env.DB.prepare('SELECT 1 AS ok').first();
      db = row?.ok === 1 ? 'ok' : 'error';
    } catch {
      db = 'error';
    }
  }
  return Response.json({
    ok: db !== 'error',
    service: serviceName(env),
    domain: siteDomain(env),
    staging: env?.STAGING === 'true',
    reviewedNotes: allowReviewedForEnv(env),
    openBeta: env?.PERSONAL_OPEN_BETA === 'true',
    db
  }, { status: db === 'error' ? 503 : 200 });
}

function handleRobots(url, env) {
  const body = env?.STAGING === 'true'
    ? 'User-agent: *\nDisallow: /\n'
    : `User-agent: *\nAllow: /\nSitemap: ${resolveOrigin(url, env)}/sitemap.xml\n`;
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, max-age=86400'
    }
  });
}

async function dispatchRequest(request, env, url) {
  const { pathname } = url;

  if (pathname === '/robots.txt') {
    return handleRobots(url, env);
  }

  if (pathname === '/sitemap.xml') {
    return handleSitemap(request, env);
  }

    if (pathname === '/llms.txt') {
      return handleLlmsTxt(request, env);
    }

    if (isExportPath(pathname)) {
      return handleExport(request, env);
    }

    if (pathname === '/chart.svg') {
      const rateErr = await checkExportRateLimit(request, env);
      if (rateErr) return rateErr;
      return handleChartSvg(request, env);
    }

    if (pathname === '/og/chart.svg' || pathname === '/og/card.svg') {
      // Same per-IP calc budget as the exports: a preview card runs the same math.
      const rateErr = await checkExportRateLimit(request, env);
      if (rateErr) return rateErr;
      return handleOgChart(request, env);
    }

    if (pathname === '/editorial/corpus.json') {
      return handleEditorialCorpus(request, env);
    }

    if (pathname === '/authorize') {
      return handleAuthorize(request, env);
    }

    if (pathname === '/auth/verify') {
      return verifyInterstitial(request);
    }

    if (pathname === '/digest/confirm') {
      return handleDigestConfirm(request, env);
    }

    if (pathname === '/digest/unsubscribe') {
      return handleDigestUnsubscribe(request, env);
    }

    if (pathname.startsWith('/api/')) {
      const cors = apiCors(request, env);
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: cors });
      }

      if (pathname === '/api/health' && request.method === 'GET') {
        return withHeaders(await handleHealth(env), cors);
      }

      if (pathname === '/api/guide-context.txt' && request.method === 'GET') {
        return withHeaders(handleGuideContext(), cors);
      }

      if (pathname === '/api/reading-context.txt' && request.method === 'GET') {
        return withHeaders(handleReadingContext(), cors);
      }

      if (pathname === '/api/dev/magic-link' && request.method === 'GET') {
        const devResp = await readDevMagicLink(env, request);
        if (devResp) return withHeaders(devResp, cors);
        return withHeaders(Response.json({ error: 'not found' }, { status: 404 }), cors);
      }

      if (pathname.startsWith('/api/auth/')) {
        const auth = createAuth(env, authBaseURL(url));
        return withHeaders(await auth.handler(request), cors);
      }

      if (pathname === '/api/sync' && request.method === 'POST') {
        // CSRF: JSON only and no foreign Origin, on top of SameSite=Lax.
        const originErr = checkCsrfOrigin(request, url, env);
        if (originErr) return originErr;
        if ((request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          return withHeaders(Response.json({ error: 'expected application/json' }, { status: 415 }), cors);
        }
        const session = await tryGetSession(env, request);
        if (!session) {
          return withHeaders(Response.json({ error: 'unauthorized' }, { status: 401 }), cors);
        }
        return withHeaders(await handleSync(env, session, request), cors);
      }

      if (pathname === '/api/me' && request.method === 'GET') {
        const session = await tryGetSession(env, request);
        return withHeaders(await handleMe(env, session), cors);
      }

      if (pathname === '/api/ask' || pathname === '/api/v1/ask') {
        if (request.method !== 'GET') {
          const originErr = checkCsrfOrigin(request, url, env);
          if (originErr) return originErr;
        }
        const session = await tryGetSession(env, request);
        return withHeaders(await handleAsk(request, env, session), cors);
      }

      if (
        pathname === '/api/readings' ||
        pathname.startsWith('/api/readings/') ||
        pathname === '/api/v1/readings' ||
        pathname.startsWith('/api/v1/readings/')
      ) {
        if (request.method !== 'GET') {
          const originErr = checkCsrfOrigin(request, url, env);
          if (originErr) return originErr;
        }
        const session = await tryGetSession(env, request);
        if (!session) {
          return withHeaders(Response.json({ error: 'unauthorized' }, { status: 401 }), cors);
        }
        const prefix = pathname.startsWith('/api/v1/readings/')
          ? '/api/v1/readings/'
          : pathname.startsWith('/api/readings/')
            ? '/api/readings/'
            : null;
        const readingId = prefix ? safeDecode(pathname.slice(prefix.length)) : null;
        if (readingId === undefined) return withHeaders(Response.json({ error: 'invalid_id' }, { status: 400 }), cors);
        return withHeaders(await handleReadings(request, env, session, readingId), cors);
      }

      if (pathname === '/api/digest' || pathname === '/api/v1/digest') {
        if (request.method !== 'GET') {
          const originErr = checkCsrfOrigin(request, url, env);
          if (originErr) return originErr;
        }
        const session = await tryGetSession(env, request);
        if (!session) {
          return withHeaders(Response.json({ error: 'unauthorized' }, { status: 401 }), cors);
        }
        return withHeaders(await handleDigestApi(request, env, session), cors);
      }

      if (pathname === '/api/v1/calendar-token') {
        if (request.method !== 'GET') {
          const originErr = checkCsrfOrigin(request, url, env);
          if (originErr) return originErr;
        }
        const session = await tryGetSession(env, request);
        if (!session) {
          return withHeaders(Response.json({ error: 'unauthorized' }, { status: 401 }), cors);
        }
        return withHeaders(await handleCalendarToken(env, session, request), cors);
      }

      if (
        pathname === '/api/notes' ||
        pathname.startsWith('/api/notes/') ||
        pathname === '/api/v1/notes' ||
        pathname.startsWith('/api/v1/notes/')
      ) {
        if (request.method !== 'GET') {
          const originErr = checkCsrfOrigin(request, url, env);
          if (originErr) return originErr;
        }
        const session = await tryGetSession(env, request);
        if (!session) {
          return withHeaders(Response.json({ error: 'unauthorized' }, { status: 401 }), cors);
        }
        const prefix = pathname.startsWith('/api/v1/notes/')
          ? '/api/v1/notes/'
          : pathname.startsWith('/api/notes/')
            ? '/api/notes/'
            : null;
        const noteId = prefix ? safeDecode(pathname.slice(prefix.length)) : null;
        if (noteId === undefined) return withHeaders(Response.json({ error: 'invalid_id' }, { status: 400 }), cors);
        return withHeaders(await handleNotes(env, session, request, noteId), cors);
      }

      if (pathname === '/api/preferences') {
        if (request.method !== 'GET') {
          const originErr = checkCsrfOrigin(request, url, env);
          if (originErr) return originErr;
        }
        const session = await tryGetSession(env, request);
        if (!session) {
          return withHeaders(Response.json({ error: 'unauthorized' }, { status: 401 }), cors);
        }
        return withHeaders(await handlePreferences(env, session, request), cors);
      }

      if (pathname === '/api/account') {
        if (request.method !== 'GET') {
          const originErr = checkCsrfOrigin(request, url, env);
          if (originErr) return originErr;
        }
        const session = await tryGetSession(env, request);
        if (!session) {
          return withHeaders(Response.json({ error: 'unauthorized' }, { status: 401 }), cors);
        }
        return withHeaders(await handleAccount(env, session, request), cors);
      }

      if (pathname === '/api/oauth/grants' || pathname.startsWith('/api/oauth/grants/')) {
        if (request.method !== 'GET') {
          const originErr = checkCsrfOrigin(request, url, env);
          if (originErr) return originErr;
        }
        const session = await tryGetSession(env, request);
        if (!session) {
          return withHeaders(Response.json({ error: 'unauthorized' }, { status: 401 }), cors);
        }
        const grantId = pathname.startsWith('/api/oauth/grants/')
          ? safeDecode(pathname.slice('/api/oauth/grants/'.length))
          : null;
        if (grantId === undefined) return withHeaders(Response.json({ error: 'invalid_id' }, { status: 400 }), cors);
        return withHeaders(await handleOAuthGrants(env, session, request, grantId), cors);
      }

      const isIcs = pathname === '/api/timing.ics' || pathname === '/api/v1/timing.ics';
      if (CALC_API_PATHS.has(pathname) && (request.method === 'GET' || request.method === 'POST' || (isIcs && request.method === 'HEAD'))) {
        // Open chart math shares the exports' per-IP budget (60/min). Place search
        // gets its own bucket so typing a city does not spend the chart budget.
        const bucket = pathname === '/api/v1/places' ? 'places' : 'calc';
        const rateErr = await checkExportRateLimit(request, env, bucket);
        if (rateErr) return withHeaders(rateErr, cors);
      }

      if (isIcs) {
        // A private address is its own key: the visitor's session plays no part in it.
        const session = url.searchParams.has('token')
          ? null
          : await (url.searchParams.has('d') ? optionalSession : tryGetSession)(env, request);
        return withHeaders(await handleTimingIcs(request, env, session), cors);
      }

      if (pathname === '/api/v1/places' && request.method === 'GET') {
        return withHeaders(await handlePlacesRequest(request, env), cors);
      }

      if (pathname === '/api/v1/editorial' && request.method === 'GET') {
        return withHeaders(await handleEditorialLookup(request, env), cors);
      }

      if (pathname === '/api/v1/chart' && (request.method === 'GET' || request.method === 'POST')) {
        return withHeaders(await handleApiChart(request, env), cors);
      }

      if (pathname === '/api/v1/timing' && (request.method === 'GET' || request.method === 'POST')) {
        return withHeaders(await handleApiTiming(request, env), cors);
      }

      if (pathname === '/api/v1/bond' && (request.method === 'GET' || request.method === 'POST')) {
        // A bond request always carries both births; the session only decides the plan.
        const session = await optionalSession(env, request);
        return withHeaders(await handleApiBond(request, env, session), cors);
      }

      if (pathname === '/api/v1/relational-timing' && (request.method === 'GET' || request.method === 'POST')) {
        if (request.method === 'POST') {
          const originErr = checkCsrfOrigin(request, url, env);
          if (originErr) return originErr;
        }
        const session = await tryGetSession(env, request);
        if (!session) {
          return withHeaders(Response.json({ error: 'unauthorized' }, { status: 401 }), cors);
        }
        return withHeaders(await handleRelationalTiming(env, session, request), cors);
      }

      if (pathname.startsWith('/api/v1/')) {
        return withHeaders(
          Response.json({ error: 'not_implemented', path: pathname }, { status: 501 }),
          cors
        );
      }

      return withHeaders(Response.json({ error: 'not found' }, { status: 404 }), cors);
    }

    if (isSeoPath(pathname)) {
      return handleSeoPage(request, env);
    }

    if (isSharePagePath(pathname)) {
      return handleSharePage(request, env);
    }

    // Static assets (SPA) — wrangler serves env.ASSETS with SPA fallback and runtime meta tags.
    if (env?.ASSETS) {
      return serveSpaAssetWithMeta(request, env);
    }
    return new Response('Not found', { status: 404 });
}

export const defaultHandler = {
  async fetch(request, env) {
    const url = new URL(request.url);
    let response;
    try {
      response = await dispatchRequest(request, env, url);
    } catch (err) {
      if (err instanceof AccountChangedError) {
        response = Response.json({ error: 'account_changed', message: 'Another account is signed in to this browser now.' }, { status: 412, headers: apiCors(request, env) });
      } else if (err instanceof SessionLookupError) {
        response = sessionUnavailable(request, env, url);
      } else {
        throw err; // worker/index.js answers the rest with a 500
      }
    }
    const extra = {};
    // Default Cache-Control: no-store on /api/* unless a route explicitly opted into a cache policy
    // (e.g. /api/v1/places, /api/v1/editorial, static context .txt, public /api/timing.ics).
    if (url.pathname.startsWith('/api/') && !response.headers.has('cache-control')) {
      extra['Cache-Control'] = 'no-store';
    }
    // Whatever answered (a 401, a rate limit, an outage), nothing about a private address is kept.
    if (isCalendarTokenRequest(url)) extra['Cache-Control'] = 'private, no-store';
    if (shouldNoindex(url, env) && response.headers.get('X-Robots-Tag') !== 'noindex, nofollow') {
      extra['X-Robots-Tag'] = 'noindex, nofollow';
    }
    return withHeaders(response, extra);
  }
};
