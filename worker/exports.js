/**
 * Zero-auth stateless share-URL exports & agent discovery.
 *
 * Routes:
 *   GET /chart.json   · GET /chart.md
 *   GET /timing.json  · GET /timing.md
 *   GET /bond.json    · GET /bond.md
 *   GET /             · GET /chart · GET /timing · GET /bond
 *   GET /astrology · GET /human-design · GET /gene-keys · GET /astrocartography · GET /vedic · GET /compare  (HTML + Link discovery; /hexagrams -> /gene-keys, /places -> /astrocartography)
 *
 * Query extras: `detail=full` (every field, aspects, era), `interpretations=1` (every matching
 * CC BY 4.0 editorial entry, hydrated; Markdown adds `## Grounded Tradition Notes & Interpretations`),
 * `interpretations=0` (raw facts only; omits editorial hydration and prose sections),
 * and on /chart.* `system=hd|gk|tropical|vedic|places` for one system instead of the whole profile.
 *
 * Guarantees:
 * - Rejects any `labels` / `geneKeysLabels` query param with HTTP 400.
 * - Runs `assertNeutral` / `assertNeutralText` on every byte returned.
 * - Respects `?private=1` (strips all birth details cleanly via `@natal/contract`).
 * - Emits `Link:` headers and `<link rel="alternate">` head tags so web-fetch agents
 *   discover `.json`/`.md` in <= 2 fetches.
 * - Optional per-IP D1 rate limit (60/min); nothing is cached server-side, browsers keep an hour.
 */

import {
  buildEnvelope,
  buildBondEnvelope,
  withTimingSky,
  renderMarkdown,
  decodeShareUrl,
  anyPrivateFlag,
  isPrivateKey,
  encodeShareUrl,
  normalizePerson,
  subjectRef,
  entitlementsFor,
  assertNeutral,
  assertNeutralText,
  NeutralityError,
  HOUSE_SYSTEMS,
  SYSTEMS,
  withInterpretations
} from '@natal/contract';
import { allowReviewedForEnv, loadContractCorpus } from './editorial.js';
import { namesTypedPlace, resolvePlace } from './places.js';
import { clientIp, overRateLimit } from './rate-limit.js';
import { resolveOrigin, siteDomain } from './security.js';

const EXPORT_PATHS = new Set([
  '/chart.json', '/chart.md',
  '/timing.json', '/timing.md',
  '/bond.json', '/bond.md'
]);

const SYSTEM_SHARE_ROUTES = Object.freeze({
  'human-design': 'Human Design',
  astrology: 'Astrology',
  vedic: 'Vedic',
  astrocartography: 'Astrocartography',
  'gene-keys': 'Gene Keys',
  compare: 'All Systems',
  'all-systems': 'All Systems'
});

/** Other names for a page; each redirects for good, keeping its query. */
const PAGE_ALIASES = Object.freeze({
  '/hexagrams': '/gene-keys',
  '/places': '/astrocartography'
});

const SHARE_PAGE_PATHS = new Set([
  '/', '/chart', '/timing', '/bond', '/connections', ...Object.keys(PAGE_ALIASES),
  ...Object.keys(SYSTEM_SHARE_ROUTES).map((slug) => `/${slug}`)
]);

const EXPORT_RATE_LIMIT = 60; // requests per 60s window

const escAttr = (s) => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/"/g, '&quot;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

export function isExportPath(pathname) {
  return EXPORT_PATHS.has(pathname);
}

export function isSharePagePath(pathname) {
  return SHARE_PAGE_PATHS.has(pathname);
}

/** True when the request URL asks for a private answer (any spelling `anyPrivateFlag` accepts). */
export function isPrivateQuery(url) {
  return Boolean(url?.searchParams) && anyPrivateFlag(url.searchParams);
}

/** Ensure `?private=1` responses always carry `Cache-Control: private, no-store`. */
export function withPrivateNoStore(response, isPrivate) {
  if (!isPrivate || !response) return response;
  const headers = new Headers(response.headers);
  headers.set('cache-control', 'private, no-store');
  return new Response(response.body, { status: response.status, headers });
}

/** Reject any `labels`, `geneKeysLabels`, or `includeSpectrum` query param. */
export function rejectLabelsQuery(url) {
  if (
    url.searchParams.has('labels') ||
    url.searchParams.has('geneKeysLabels') ||
    url.searchParams.has('includeSpectrum')
  ) {
    return Response.json(
      {
        error: 'labels_not_supported',
        message: 'Gene Keys labels already come with every Gene Keys fact, credited to genekeys.com; the engine\'s labels option is not supported.'
      },
      {
        status: 400,
        ...(isPrivateQuery(url) ? { headers: { 'cache-control': 'private, no-store' } } : {})
      }
    );
  }
  return null;
}

/** Build RFC 8288 `Link` header from explicit `.json` and `.md` URLs. */
export function buildLinksFromUrls(jsonUrl, mdUrl, origin) {
  const llmsUrl = `${origin}/llms.txt`;
  return {
    jsonUrl,
    mdUrl,
    llmsUrl,
    headerValue: [
      `<${jsonUrl}>; rel="alternate"; type="application/json"`,
      `<${mdUrl}>; rel="alternate"; type="text/markdown"`,
      `<${llmsUrl}>; rel="describedby"; type="text/markdown"`
    ].join(', ')
  };
}

/**
 * Build RFC 8288 `Link` header pointing at `.json` and `.md` alternates for a share route.
 */
export function buildAlternateLinks(url, route, origin) {
  const base = `${origin}/${route}`;
  const qs = url.search || '';
  return buildLinksFromUrls(`${base}.json${qs}`, `${base}.md${qs}`, origin);
}

/**
 * Omit `.json`/`.md` `rel="alternate"` links on `?private=1` responses: ref-only
 * `?p=p_<ref>&private=1` URLs carry no birth data and return HTTP 400 (`private_link_no_birth_data`).
 * Keep only `rel="describedby"` pointing at `/llms.txt` so zero birth params leak and no link 400s.
 */
function buildPrivateAlternateLinks(origin) {
  const llmsUrl = `${origin}/llms.txt`;
  return {
    jsonUrl: null,
    mdUrl: null,
    llmsUrl,
    headerValue: `<${llmsUrl}>; rel="describedby"; type="text/markdown"`
  };
}

/** Worker-authoritative runtime meta tags injected into served SPA HTML. */
export function buildRuntimeMetaTags(env) {
  const staging = env?.STAGING === 'true' ? 'true' : 'false';
  const openBeta = env?.PERSONAL_OPEN_BETA === 'true' ? 'true' : 'false';
  return [
    `<meta name="natal-staging" content="${staging}">`,
    `<meta name="natal-reviewed-notes" content="${allowReviewedForEnv(env)}">`,
    `<meta name="natal-open-beta" content="${openBeta}">`
  ];
}

/**
 * Resolve `person.place` when `utcOffset` and `iana` are both omitted.
 */
export async function enrichPersonPlace(person, env) {
  if (!person || typeof person !== 'object') return person;
  if (person.utcOffset != null || person.iana || !person.place) return person;
  const timeStr = person.time?.certainty === 'exact' ? person.time.time : '12:00';
  const { candidates } = await resolvePlace(person.place, {
    date: person.date,
    time: timeStr,
    limit: 1,
    env
  });
  const top = candidates[0];
  // Only a place that is clearly the one typed: a fuzzy neighbour ("Kent" -> Tashkent) would
  // convert the birth time in the wrong zone, so leave it unknown (reported as assumed UTC).
  if (!top || !namesTypedPlace(person.place, top)) return person;
  return {
    ...person,
    lat: person.lat ?? top.lat,
    lon: person.lon ?? top.lon,
    ...(top.iana ? { iana: top.iana } : {}),
    ...(Number.isFinite(top.utcOffset) ? { utcOffset: top.utcOffset } : {})
  };
}

/**
 * Decode a share URL for export routes, supporting `?private=1` both when birth
 * parameters are supplied (compute then strip via `includeBirth: false`) and when
 * only a ref (`p=...`) is supplied (returns null person).
 */
export function decodeExportQuery(url) {
  const isPrivate = isPrivateQuery(url);
  if (!isPrivate) {
    return decodeShareUrl(url.pathname + url.search);
  }
  // Parse with private stripped so we can inspect any supplied birth data,
  // while keeping `private: true` so the caller passes `includeBirth: false`.
  const copy = new URL(url.toString());
  for (const key of [...copy.searchParams.keys()].filter(isPrivateKey)) copy.searchParams.delete(key);
  const decoded = decodeShareUrl(copy.pathname + copy.search);
  return { ...decoded, private: true };
}

/**
 * Per-IP rate limiter backed by D1 `rateLimit` table (`calc:<ip>`), 60 req/min.
 * Gracefully skipped if D1 is unbound or the `rateLimit` table is absent.
 */
export async function checkExportRateLimit(request, env, bucket = 'calc') {
  const ip = clientIp(request);
  if (!ip) return null; // local/test requests without Cloudflare IP header
  const retryAfter = await overRateLimit(env, `${bucket}:${ip}`, EXPORT_RATE_LIMIT);
  if (retryAfter == null) return null;
  return Response.json(
    { error: 'rate_limited', message: 'Too many chart calculation requests. Try again shortly.' },
    {
      status: 429,
      headers: {
        'retry-after': String(retryAfter),
        'cache-control': isPrivateQuery(new URL(request.url)) ? 'private, no-store' : 'no-store'
      }
    }
  );
}

export function collectMaskStrings(envelope) {
  const mask = [];
  const subjects = Array.isArray(envelope.subject) ? envelope.subject : [envelope.subject];
  for (const s of subjects) {
    if (!s) continue;
    if (s.name) mask.push(s.name);
    if (s.birth?.place) mask.push(s.birth.place);
  }
  return mask;
}

function hydrateMarkdownEditorial(envelope, corpus, context = null) {
  if (!corpus?.entries || !envelope?.editorial) return envelope;
  const idsToHydrate = new Set();
  if (envelope.kind === 'bond') {
    for (const id of Object.keys(envelope.editorial)) idsToHydrate.add(id);
  } else {
    for (const c of envelope.data?.chapters || []) {
      for (const id of c.resolved || []) idsToHydrate.add(id);
    }
    for (const id of envelope.data?.lead?.resolved || []) idsToHydrate.add(id);
    const insightEdId = envelope.data?.rightNow?.natalInsightRef?.editorialId || envelope.data?.natalInsightRef?.editorialId;
    if (insightEdId) idsToHydrate.add(insightEdId);
  }
  if (idsToHydrate.size === 0) return envelope;
  const editorial = { ...envelope.editorial };
  for (const id of idsToHydrate) {
    const e = corpus.entries[id];
    if (!e || !e.headline) continue;
    const question = (context && e.byContext?.[context]) || e.question;
    editorial[id] = {
      id,
      headline: e.headline,
      tension: e.tension,
      question,
      tradition: e.tradition,
      layer: 'tradition',
      license: e.license
    };
  }
  return { ...envelope, editorial };
}

/**
 * Handle zero-auth stateless export routes:
 * `/chart.json`, `/chart.md`, `/timing.json`, `/timing.md`, `/bond.json`, `/bond.md`.
 */
export async function handleExport(request, env) {
  const url = new URL(request.url);
  const res = await handleExportInner(request, env, url);
  return withPrivateNoStore(res, isPrivateQuery(url));
}

async function handleExportInner(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return Response.json({ error: 'method_not_allowed' }, { status: 405, headers: { allow: 'GET, HEAD' } });
  }

  const labelsErr = rejectLabelsQuery(url);
  if (labelsErr) return labelsErr;

  const rateErr = await checkExportRateLimit(request, env);
  if (rateErr) return rateErr;

  let decoded;
  try {
    decoded = decodeExportQuery(url);
  } catch (err) {
    return Response.json(
      { error: 'invalid_query', message: err?.message || 'Invalid share URL parameters.' },
      { status: 400 }
    );
  }

  const houseSystem = url.searchParams.get('houseSystem') || url.searchParams.get('hs') || 'whole-sign';
  if (!HOUSE_SYSTEMS.includes(houseSystem)) {
    return Response.json(
      { error: 'invalid_house_system', message: `houseSystem must be one of: ${HOUSE_SYSTEMS.join(', ')}` },
      { status: 400 }
    );
  }

  const rawInterp = (url.searchParams.get('interpretations') || '').toLowerCase();
  const noInterpretations = rawInterp === '0' || rawInterp === 'false';
  const interpretations = rawInterp === '1' || rawInterp === 'true';
  const system = url.searchParams.get('system');
  if (system != null && (decoded.route !== 'chart' || !SYSTEMS.includes(system))) {
    return Response.json(
      { error: 'invalid_system', message: `system works on /chart.json and /chart.md and must be one of: ${SYSTEMS.join(', ')}` },
      { status: 400 }
    );
  }

  const now = env?.NOW ?? new Date();
  const asOfParam = url.searchParams.get('asOf') || undefined;
  const corpus = noInterpretations ? null : await loadContractCorpus(env);
  const origin = resolveOrigin(url, env);
  let links = buildAlternateLinks(url, decoded.route, origin);

  const includeBirth = !decoded.private;
  const neutralNames = decoded.neutral || decoded.private;

  let envelope;
  let computedTimingPerson = null;
  let timingAsOf = null;
  try {
    if (decoded.route === 'bond') {
      if (!decoded.a || !decoded.b) {
        return Response.json(
          {
            error: decoded.private ? 'private_link_no_birth_data' : 'missing_birth_data',
            message: decoded.private
              ? 'Private bond link carries no birth details; supply a.d/b.d with private=1 to redact or use authenticated MCP.'
              : 'Bond export requires both a.d and b.d birth dates.'
          },
          { status: 400, ...(decoded.private ? { headers: { 'cache-control': 'private, no-store' } } : {}) }
        );
      }
      const a = await enrichPersonPlace(decoded.a, env);
      const b = await enrichPersonPlace(decoded.b, env);
      envelope = buildBondEnvelope({
        a,
        b,
        context: decoded.context,
        now,
        asOf: asOfParam,
        detail: decoded.detail,
        houseSystem,
        // Zero-auth bond export NEVER includes Personal relational timeline.
        entitlements: entitlementsFor(null, env),
        includeTiming: true,
        corpus,
        neutralNames,
        includeBirth,
        origin
      });
    } else {
      if (!decoded.person) {
        return Response.json(
          {
            error: decoded.private ? 'private_link_no_birth_data' : 'missing_birth_data',
            message: decoded.private
              ? 'Private share link carries only a person ref and no birth details; supply d=... with private=1 to redact or use authenticated MCP.'
              : 'Export requires at least ?d=YYYY-MM-DD.'
          },
          { status: 400, ...(decoded.private ? { headers: { 'cache-control': 'private, no-store' } } : {}) }
        );
      }
      const person = await enrichPersonPlace(decoded.person, env);
      const kind = decoded.route === 'timing' ? 'timing' : system ? 'chart' : 'profile';
      const scan = kind === 'timing'
        ? (decoded.from || decoded.to ? { from: decoded.from, to: decoded.to } : 'full')
        : undefined;

      envelope = buildEnvelope({
        kind,
        person,
        now,
        asOf: asOfParam,
        detail: decoded.detail,
        houseSystem,
        compare: decoded.frame,
        ...(system ? { system } : {}),
        scan,
        cursor: decoded.cursor ?? undefined,
        corpus,
        neutralNames,
        includeBirth,
        origin
      });
      if (kind === 'timing') {
        computedTimingPerson = person;
        timingAsOf = envelope.asOf;
      }
    }
  } catch (err) {
    if (err instanceof NeutralityError) {
      return Response.json(
        { error: 'neutrality_violation', message: 'Output blocked by server-side neutrality check.' },
        { status: 500 }
      );
    }
    return Response.json(
      { error: 'calculation_error', message: err?.message || 'Unable to compute envelope.' },
      { status: 400 }
    );
  }

  if (interpretations) {
    try {
      envelope = withInterpretations(envelope, corpus);
    } catch (err) {
      if (err instanceof NeutralityError) {
        return Response.json(
          { error: 'neutrality_violation', message: 'Output blocked by server-side neutrality check.' },
          { status: 500 }
        );
      }
      throw err;
    }
  }

  if (decoded.private) {
    links = buildPrivateAlternateLinks(origin);
  }

  if (computedTimingPerson && timingAsOf) {
    // Today's sky (daily note, HD activations, Gene Keys pulse): shared with the app's copy button.
    envelope = withTimingSky(envelope, computedTimingPerson, { corpus, detail: decoded.detail, houseSystem });
  }

  let bodyText;
  try {
    assertNeutral(envelope);
    if (decoded.ext === 'md') {
      const mdEnvelope = decoded.detail === 'summary' && !interpretations && !noInterpretations
        ? hydrateMarkdownEditorial(envelope, corpus, decoded.route === 'bond' ? decoded.context : null)
        : envelope;
      bodyText = renderMarkdown(mdEnvelope, { detail: decoded.detail, interpretations });
      assertNeutralText(bodyText, { mask: collectMaskStrings(envelope) });
    } else {
      bodyText = JSON.stringify(envelope, null, 2);
      assertNeutralText(bodyText, { mask: collectMaskStrings(envelope) });
    }
  } catch (err) {
    if (err instanceof NeutralityError) {
      return Response.json(
        { error: 'neutrality_violation', message: 'Output blocked by server-side neutrality check.' },
        { status: 500 }
      );
    }
    throw err;
  }

  const isMd = decoded.ext === 'md';
  return new Response(request.method === 'HEAD' ? null : bodyText, {
    status: 200,
    headers: {
      'content-type': isMd ? 'text/markdown; charset=utf-8' : 'application/json; charset=utf-8',
      'cache-control': decoded.private ? 'private, no-store' : 'public, max-age=3600',
      'link': links.headerValue
    }
  });
}

export function injectHeadTags(html, tagsHtml) {
  if (/<\/head>/i.test(html)) {
    // Function replacement: `$&`, `$'` and `` $` `` from a share URL must stay literal.
    return html.replace(/<\/head>/i, () => `${tagsHtml}\n</head>`);
  }
  return `${tagsHtml}\n${html}`;
}

function replaceTitleTag(html, title) {
  const tag = `<title>${escAttr(title)}</title>`;
  if (/<title>[\s\S]*?<\/title>/i.test(html)) {
    return html.replace(/<title>[\s\S]*?<\/title>/i, () => tag);
  }
  return injectHeadTags(html, tag);
}

function sanitizeShareName(raw) {
  if (typeof raw !== 'string') return '';
  const clean = raw
    .replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029\u200b]+/g, ' ')
    // Bidi controls and invisible fillers; ZWJ/ZWNJ (\u200c, \u200d) and variation selectors stay.
    .replace(/[\u00ad\u034f\u061c\u180e\u200e\u200f\u202a-\u202e\u2060-\u206f\u3164\uffa0\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean.replace(/[\u115f\u1160\u200c\u200d\s]/g, '')) return '';
  return Array.from(clean).slice(0, 80).join('').replace(/[\s\u200c\u200d]+$/, '');
}

/**
 * Fetch an HTML asset we are about to rewrite. Conditional headers are dropped: the rewritten
 * body carries no ETag, so a 304 against the raw asset would revalidate a page without the
 * runtime tags (and a 304 cannot carry the rewritten body anyway).
 */
function fetchAssetForRewrite(request, env) {
  if (!request.headers.has('if-none-match') && !request.headers.has('if-modified-since')) {
    return env.ASSETS.fetch(request);
  }
  const headers = new Headers(request.headers);
  headers.delete('if-none-match');
  headers.delete('if-modified-since');
  return env.ASSETS.fetch(new Request(request, { headers }));
}

const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);

export async function serveSpaAssetWithMeta(request, env) {
  const accept = request.headers.get('accept') || '';
  const assetRes = accept.includes('text/html') || request.headers.get('sec-fetch-mode') === 'navigate'
    ? await fetchAssetForRewrite(request, env)
    : await env.ASSETS.fetch(request);
  const ct = assetRes.headers.get('content-type') || '';
  if (!ct.includes('text/html') || NULL_BODY_STATUS.has(assetRes.status)) {
    return assetRes;
  }
  const baseHtml = await assetRes.text();
  const headers = new Headers(assetRes.headers);
  headers.delete('content-length');
  headers.delete('etag');
  const rewritten = injectHeadTags(baseHtml, buildRuntimeMetaTags(env).join('\n'));
  return new Response(request.method === 'HEAD' ? null : rewritten, { status: assetRes.status, headers });
}

/**
 * Serve HTML share routes (`/`, `/chart`, `/timing`, `/bond`, and single-system / compare
 * routes `/astrology`, `/human-design`, `/gene-keys`, `/astrocartography`, `/vedic`, `/compare`)
 * with `<link rel="alternate">` head tags, system-aware `<title>` / OG preview tags, and
 * `Link:` HTTP headers so web-fetch agents discover `.json` / `.md` in <= 2 fetches.
 * Legacy `/hexagrams` redirects permanently to `/gene-keys`, and `/places` to `/astrocartography`,
 * preserving query parameters.
 */
export async function handleSharePage(request, env) {
  const url = new URL(request.url);
  const res = await handleSharePageInner(request, env, url);
  return withPrivateNoStore(res, isPrivateQuery(url));
}

async function handleSharePageInner(request, env, url) {
  const origin = resolveOrigin(url, env);
  const labelsErr = rejectLabelsQuery(url);
  if (labelsErr) return labelsErr;

  const alias = PAGE_ALIASES[url.pathname];
  if (alias) {
    const dest = new URL(alias, origin);
    dest.search = url.search;
    return Response.redirect(dest.toString(), 301);
  }

  const route = url.pathname === '/' ? null : url.pathname.slice(1);
  const systemLabel = route ? (SYSTEM_SHARE_ROUTES[route] || null) : null;
  // /connections is the Connections page's name for /bond: same bond export.
  const exportRoute = systemLabel ? 'chart' : (route === 'connections' ? 'bond' : route);
  const headTags = [...buildRuntimeMetaTags(env)];
  let linkHeader = `<${origin}/llms.txt>; rel="describedby"; type="text/markdown"`;
  const isPrivate = isPrivateQuery(url);
  const isNeutral = url.searchParams.get('neutral') === '1';
  let pageTitle = null;

  if (route) {
    const links = isPrivate
      ? buildPrivateAlternateLinks(origin)
      : buildAlternateLinks(url, exportRoute, origin);
    linkHeader = links.headerValue;
    if (links.jsonUrl) headTags.push(`<link rel="alternate" type="application/json" href="${escAttr(links.jsonUrl)}">`);
    if (links.mdUrl) headTags.push(`<link rel="alternate" type="text/markdown" href="${escAttr(links.mdUrl)}">`);
    headTags.push(`<link rel="describedby" type="text/markdown" href="${escAttr(links.llmsUrl)}">`);

    const ogUrl = isPrivate
      ? `${origin}/og/chart.svg?private=1`
      : (url.search ? `${origin}/og/chart.svg${url.search}` : `${origin}/og/chart.svg`);

    if (route === 'chart') {
      const personName = (!isPrivate && !isNeutral) ? sanitizeShareName(url.searchParams.get('n')) : '';
      const ogTitle = personName ? `${personName} — Natal Chart` : `Natal Chart — ${siteDomain(env)}`;
      const ogDesc = 'Deterministic birth chart across Astrology, Human Design, Gene Keys, Astrocartography, and Jyotish.';
      if (url.search) headTags.push(`<meta property="og:image" content="${escAttr(ogUrl)}">`);
      headTags.push(`<meta property="og:type" content="website">`);
      headTags.push(`<meta property="og:title" content="${escAttr(ogTitle)}">`);
      headTags.push(`<meta property="og:description" content="${escAttr(ogDesc)}">`);
      headTags.push(`<meta name="twitter:card" content="summary_large_image">`);
    } else if (route === 'timing') {
      const personName = (!isPrivate && !isNeutral) ? sanitizeShareName(url.searchParams.get('n')) : '';
      const ogTitle = personName ? `${personName} — Now` : 'Now — Open Birth Chart';
      const ogDesc = 'Active transit chapters, Annual Profection, Vimshottari Dasha, Human Design sky, and Gene Keys pulse.';
      pageTitle = ogTitle;
      headTags.push(`<meta property="og:image" content="${escAttr(ogUrl)}">`);
      headTags.push(`<meta property="og:type" content="website">`);
      headTags.push(`<meta property="og:title" content="${escAttr(ogTitle)}">`);
      headTags.push(`<meta property="og:description" content="${escAttr(ogDesc)}">`);
      headTags.push(`<meta name="twitter:card" content="summary_large_image">`);
    } else if (route === 'bond' || route === 'connections') {
      const nameA = (!isPrivate && !isNeutral) ? sanitizeShareName(url.searchParams.get('a.n')) : '';
      const nameB = (!isPrivate && !isNeutral) ? sanitizeShareName(url.searchParams.get('b.n')) : '';
      const ogTitle = (nameA && nameB) ? `${nameA} & ${nameB} — Connections` : 'Connections — Open Birth Chart';
      const ogDesc = 'Two charts, one connection across Human Design, synastry, Gene Keys, and Jyotish — no compatibility scores.';
      pageTitle = ogTitle;
      headTags.push(`<meta property="og:image" content="${escAttr(ogUrl)}">`);
      headTags.push(`<meta property="og:type" content="website">`);
      headTags.push(`<meta property="og:title" content="${escAttr(ogTitle)}">`);
      headTags.push(`<meta property="og:description" content="${escAttr(ogDesc)}">`);
      headTags.push(`<meta name="twitter:card" content="summary_large_image">`);
    } else if (systemLabel) {
      const personName = (!isPrivate && !isNeutral) ? sanitizeShareName(url.searchParams.get('n')) : '';
      pageTitle = personName ? `${personName} — ${systemLabel}` : `${systemLabel} — Open Birth Chart`;
      const ogDesc = `Deterministic ${systemLabel} view alongside Astrology, Human Design, Gene Keys, Astrocartography, and Jyotish.`;
      if (url.search) {
        headTags.push(`<meta property="og:image" content="${escAttr(ogUrl)}">`);
      }
      headTags.push(`<meta property="og:type" content="website">`);
      headTags.push(`<meta property="og:title" content="${escAttr(pageTitle)}">`);
      headTags.push(`<meta property="og:description" content="${escAttr(ogDesc)}">`);
      headTags.push(`<meta name="twitter:card" content="summary_large_image">`);
    }
  } else {
    headTags.push(`<link rel="describedby" type="text/markdown" href="${escAttr(`${origin}/llms.txt`)}">`);
  }

  let baseHtml;
  let status = 200;
  let headers;

  if (env?.ASSETS) {
    const assetRes = await fetchAssetForRewrite(request, env);
    const ct = assetRes.headers.get('content-type') || '';
    if (!ct.includes('text/html') || NULL_BODY_STATUS.has(assetRes.status)) {
      const outHeaders = new Headers(assetRes.headers);
      outHeaders.set('link', linkHeader);
      return new Response(assetRes.body, { status: assetRes.status, headers: outHeaders });
    }
    baseHtml = await assetRes.text();
    status = assetRes.status;
    headers = new Headers(assetRes.headers);
  } else {
    const noindex = env?.STAGING === 'true' ? '<meta name="robots" content="noindex">' : '';
    baseHtml = `<!doctype html><html><head><meta charset="utf-8">${noindex}<title>Open Birth Chart</title></head><body><div id="app">Open Birth Chart</div></body></html>`;
    headers = new Headers({ 'content-type': 'text/html; charset=utf-8' });
  }

  headers.set('link', linkHeader);
  // The body is rewritten per query string: the asset's length and ETag no longer describe it.
  headers.delete('content-length');
  headers.delete('etag');
  const titledHtml = pageTitle ? replaceTitleTag(baseHtml, pageTitle) : baseHtml;
  const rewritten = injectHeadTags(titledHtml, headTags.join('\n'));
  return new Response(request.method === 'HEAD' ? null : rewritten, { status, headers });
}
