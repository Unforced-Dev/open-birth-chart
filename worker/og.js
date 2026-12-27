/**
 * Open Graph preview card SVG renderer for Open Birth Chart.
 *
 * Serves `GET /og/chart.svg` (and `/og/card.svg`):
 * - Clean 1200x630 vector SVG card using Open Birth Chart's design tokens.
 * - Never leaks birth date, time, place, coordinates, timezone, or name when `?private=1`.
 * - Rejects `labels` / `geneKeysLabels` with HTTP 400.
 * - XML-escapes every dynamic value and enforces `assertNeutralText` on the rendered SVG.
 */

import {
  ENGINE,
  buildEnvelope,
  buildBondEnvelope,
  formatFact,
  formatChapterDates,
  assertNeutralText,
  NeutralityError,
  AYANAMSA_IDS,
  anyPrivateFlag
} from '@natal/contract';
import { renderBodygraphPlate } from '@natal/plates';
import { edgeCache, edgeCacheKey } from './edge-cache.js';
import { loadContractCorpus } from './editorial.js';
import { decodeExportQuery, enrichPersonPlace, isPrivateQuery, rejectLabelsQuery, withPrivateNoStore } from './exports.js';
import { SITE, resolveOrigin, siteDomain } from './security.js';

const BOND_CONTEXT_LABEL = Object.freeze({
  romantic: 'Romantic',
  friend: 'Friend',
  family: 'Family',
  cofounder: 'Co-founder'
});

const cacheControlFor = (isPrivate) => (isPrivate ? 'private, no-store' : 'public, max-age=3600');

const escXml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const clip = (s, max) => {
  const str = String(s ?? '').trim();
  return str.length > max ? `${str.slice(0, max - 1)}…` : str;
};

function renderCardSvg({ title, subtitle, eyebrow, headline, datesLine, cells, footerNote, domain }) {
  const cellBoxes = cells.slice(0, 4).map((cell, idx) => {
    const x = 64 + idx * 272;
    return `
      <rect x="${x}" y="388" width="252" height="132" rx="10" fill="#ffffff" stroke="#e5e0da" stroke-width="1.5"/>
      <text x="${x + 20}" y="422" font-family="Inter,system-ui,sans-serif" font-size="13" font-weight="600" fill="#6b6560" letter-spacing="0.06em">${escXml(cell.kicker.toUpperCase())}</text>
      <text x="${x + 20}" y="458" font-family="Inter,system-ui,sans-serif" font-size="20" font-weight="600" fill="#1a1714">${escXml(clip(cell.primary, 22))}</text>
      <text x="${x + 20}" y="488" font-family="Inter,system-ui,sans-serif" font-size="14" fill="#6b6560">${escXml(clip(cell.secondary, 30))}</text>
    `;
  }).join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="${escXml(title)}">
  <rect width="1200" height="630" fill="#faf8f5"/>
  <rect x="36" y="36" width="1128" height="558" rx="16" fill="#ffffff" stroke="#e5e0da" stroke-width="1.5"/>
  <line x1="64" y1="120" x2="1136" y2="120" stroke="#ede9e3" stroke-width="1.5"/>

  <text x="64" y="92" font-family="Inter,system-ui,sans-serif" font-size="22" font-weight="600" fill="#1a1714">${escXml(clip(title, 56))}</text>
  <text x="1136" y="92" text-anchor="end" font-family="Inter,system-ui,sans-serif" font-size="16" fill="#6b6560">${escXml(clip(subtitle, 48))}</text>

  <rect x="64" y="152" width="1072" height="204" rx="12" fill="#faf8f5" stroke="#ede9e3" stroke-width="1.5"/>
  <circle cx="92" cy="190" r="6" fill="#c47a2a"/>
  <text x="110" y="195" font-family="Inter,system-ui,sans-serif" font-size="14" font-weight="600" fill="#9a5e1c" letter-spacing="0.08em">${escXml(eyebrow.toUpperCase())}</text>
  <text x="86" y="256" font-family="Crimson Pro,Georgia,serif" font-size="42" font-weight="600" fill="#1a1714">${escXml(clip(headline, 46))}</text>
  <text x="86" y="308" font-family="Inter,system-ui,sans-serif" font-size="18" fill="#6b6560">${escXml(clip(datesLine, 84))}</text>

  ${cellBoxes}

  <text x="64" y="566" font-family="Inter,system-ui,sans-serif" font-size="15" fill="#6f675f">${escXml(clip(footerNote, 84))}</text>
  <text x="1136" y="566" text-anchor="end" font-family="Inter,system-ui,sans-serif" font-size="15" font-weight="600" fill="#1a1714">${escXml(domain)}</text>
</svg>`;
}

function factVal(list, id, fallback = 'Needs birth time') {
  const f = (list || []).find((x) => x.id === id);
  return f ? formatFact(f) : fallback;
}

/** `GET /og/chart.svg` (and `/og/card.svg`) */
export async function handleOgChart(request, env) {
  const url = new URL(request.url);
  const res = await handleOgChartInner(request, env, url);
  return withPrivateNoStore(res, isPrivateQuery(url));
}

async function handleOgChartInner(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
  }

  const labelsErr = rejectLabelsQuery(url);
  if (labelsErr) return labelsErr;

  const isPrivate = isPrivateQuery(url);
  const origin = resolveOrigin(url, env);
  const cacheControl = cacheControlFor(isPrivate);
  const hasBondPair = url.searchParams.has('a.d') && url.searchParams.has('b.d');

  // 2-person Connections / Bond OG card when both a.d and b.d are supplied.
  if (hasBondPair) {
    let bondEnv;
    let corpus = null;
    try {
      const synthetic = new URL(url.toString());
      synthetic.pathname = '/bond.json';
      const decoded = decodeExportQuery(synthetic);
      const [personA, personB] = await Promise.all([
        enrichPersonPlace(decoded.a, env),
        enrichPersonPlace(decoded.b, env)
      ]);
      corpus = await loadContractCorpus(env);
      bondEnv = buildBondEnvelope({
        a: personA,
        b: personB,
        context: decoded.context || 'friend',
        now: env?.NOW ?? new Date(),
        asOf: url.searchParams.get('asOf') || undefined,
        detail: 'summary',
        entitlements: { bondTiming: false },
        includeTiming: false,
        corpus,
        neutralNames: decoded.neutral || isPrivate,
        includeBirth: !isPrivate,
        origin
      });
    } catch (err) {
      if (err instanceof NeutralityError) {
        return Response.json({ error: 'neutrality_violation' }, { status: 500 });
      }
      return Response.json({ error: 'invalid_query', message: err?.message || 'Invalid bond parameters.' }, { status: 400 });
    }

    const subjA = bondEnv.subject?.[0] || {};
    const subjB = bondEnv.subject?.[1] || {};
    const nameA = isPrivate ? 'Person A' : (subjA.name || 'Person A');
    const nameB = isPrivate ? 'Person B' : (subjB.name || 'Person B');
    const ctxLabel = BOND_CONTEXT_LABEL[bondEnv.data?.context] || 'Connection';
    const st = bondEnv.data?.structure || {};
    const def = st.definition;
    const channels = st.channels || [];
    const emCount = channels.filter((c) => c.type === 'electromagnetic').length;
    const compCount = channels.filter((c) => c.type === 'compromise').length;
    const synastry = st.synastry || [];
    const gk = st.geneKeys || {};
    const sharedCount = (gk.sharedKeys || []).length;
    const partnerCount = (gk.partners || []).length;
    const ringCount = (gk.sharedRings || []).length;
    const defPrimary = def?.id
      ? `${def.definedTogether}/9 defined`
      : (def?.range ? `${def.range[0]}–${def.range[1]}/9 defined` : 'Needs birth time');
    const topSyn = synastry[0];

    const svg = renderCardSvg({
    domain: siteDomain(env),
      title: isPrivate ? 'Private Connection' : `${nameA} & ${nameB} — Connections`,
      subtitle: isPrivate ? `Private · ${ctxLabel} · ${bondEnv.asOf}` : `${ctxLabel} · ${bondEnv.asOf}`,
      eyebrow: isPrivate ? 'Private Connection Link' : 'Two Charts, One Connection',
      headline: isPrivate ? 'Birth details withheld' : `${nameA} + ${nameB}`,
      datesLine: isPrivate
        ? 'Derived structure only — no birth dates, times, or places carried in this link.'
        : `${channels.length} composite channel${channels.length === 1 ? '' : 's'} · ${synastry.length} synastry aspect${synastry.length === 1 ? '' : 's'} · ${sharedCount} shared Gene Key${sharedCount === 1 ? '' : 's'}`,
      cells: [
        {
          kicker: 'Human Design',
          primary: defPrimary,
          secondary: `${emCount} EM · ${compCount} compromise`
        },
        {
          kicker: 'Synastry',
          primary: `${synastry.length} aspect${synastry.length === 1 ? '' : 's'}`,
          secondary: topSyn ? `${topSyn.a} ${topSyn.aspect} ${topSyn.b}` : 'Tropical frame'
        },
        {
          kicker: 'Gene Keys',
          primary: `${sharedCount} shared key${sharedCount === 1 ? '' : 's'}`,
          secondary: `${partnerCount} partner · ${ringCount} ring${ringCount === 1 ? '' : 's'}`
        },
        {
          kicker: 'Frames',
          primary: 'HD · GK · West',
          secondary: 'Tropical default · Jyotish Lahiri'
        }
      ],
      footerNote: isPrivate
        ? `Private preview · birth details stripped · ${bondEnv.id}`
        : `No compatibility scores · ${bondEnv.provenance.engine} · ${bondEnv.id}`
    });

    const mask = [subjA.name, subjA.birth?.place, subjB.name, subjB.birth?.place].filter(Boolean);
    try {
      assertNeutralText(svg, { mask });
    } catch (err) {
      if (err instanceof NeutralityError) {
        return Response.json({ error: 'neutrality_violation' }, { status: 500 });
      }
      throw err;
    }

    return new Response(request.method === 'HEAD' ? null : svg, {
      status: 200,
      headers: {
        'content-type': 'image/svg+xml; charset=utf-8',
        'cache-control': cacheControl
      }
    });
  }

  // Generic card if no birth date is supplied (or private ref-only link)
  if (!url.searchParams.has('d')) {
    const svg = renderCardSvg({
    domain: siteDomain(env),
      title: isPrivate ? 'Private Natal Chart' : `${SITE.name} — Five Charts, One Sky`,
      subtitle: 'natal.calc/1',
      eyebrow: isPrivate ? 'Private Share Link' : 'Active Chapter & Five Plates',
      headline: isPrivate ? 'Birth details withheld' : 'See what is active right now',
      datesLine: isPrivate
        ? 'Derived placements only — no birth date, time, or place carried in this link.'
        : 'Human Design · Gene Keys structure · Tropical · Jyotish · Places',
      cells: [
        { kicker: 'Human Design', primary: 'Bodygraph', secondary: 'Tropical default' },
        { kicker: 'Gene Keys', primary: 'Numbers & Lines', secondary: 'Neutral structure' },
        { kicker: 'Western', primary: 'Tropical Wheel', secondary: 'Active transits' },
        { kicker: 'Jyotish', primary: 'Lahiri Sidereal', secondary: 'Vimshottari Dasha' }
      ],
      footerNote: isPrivate ? 'Private preview · birth details omitted' : `Deterministic astronomy · ${ENGINE}`
    });
    assertNeutralText(svg);
    return new Response(request.method === 'HEAD' ? null : svg, {
      status: 200,
      headers: {
        'content-type': 'image/svg+xml; charset=utf-8',
        'cache-control': cacheControl
      }
    });
  }

  let envelope;
  let corpus = null;
  try {
    const synthetic = new URL(url.toString());
    synthetic.pathname = '/chart.json';
    const decoded = decodeExportQuery(synthetic);
    const person = await enrichPersonPlace(decoded.person, env);
    corpus = await loadContractCorpus(env);
    envelope = buildEnvelope({
      kind: 'profile',
      person,
      now: env?.NOW ?? new Date(),
      asOf: url.searchParams.get('asOf') || undefined,
      detail: 'summary',
      compare: decoded.frame,
      corpus,
      neutralNames: decoded.neutral || isPrivate,
      includeBirth: !isPrivate,
      origin
    });
  } catch (err) {
    if (err instanceof NeutralityError) {
      return Response.json({ error: 'neutrality_violation' }, { status: 500 });
    }
    return Response.json({ error: 'invalid_query', message: err?.message || 'Invalid chart parameters.' }, { status: 400 });
  }

  const d = envelope.data;
  const rn = d.rightNow;
  let eyebrow = 'Right Now';
  let headline = 'Quiet Sky';
  let datesLine = `As of ${envelope.asOf}`;

  if (rn.chapterId) {
    const ch = d.chapters.find((c) => c.id === rn.chapterId);
    if (ch) {
      const ed = ch.resolved
        .map((id) => envelope.editorial[id]?.headline ? envelope.editorial[id] : corpus?.entries?.[id])
        .find((e) => e?.headline);
      headline = ed?.headline || ch.lenses[0]?.label || ch.id;
      datesLine = formatChapterDates(ch);
    }
  } else {
    eyebrow = 'Quiet Sky';
    headline = 'No slow planet close right now';
    datesLine = rn.next ? `Next chapter starts ${rn.next.start}` : `As of ${envelope.asOf}`;
  }

  const title = isPrivate || !envelope.subject.name ? 'Natal Chart' : `${envelope.subject.name} — Natal Chart`;
  const subtitle = isPrivate ? `Private · ${envelope.asOf}` : `As of ${envelope.asOf}`;
  const certainty = envelope.uncertainty?.birthTime?.certainty || 'exact';
  const footerNote = isPrivate
    ? `Private preview · birth details stripped · ${envelope.id}`
    : `Birth time: ${certainty} · ${envelope.provenance.engine} · ${envelope.id}`;

  const svg = renderCardSvg({
    domain: siteDomain(env),
    title,
    subtitle,
    eyebrow,
    headline,
    datesLine,
    cells: [
      {
        kicker: 'Human Design',
        primary: factVal(d.systems.hd, 'natal.hd.type'),
        secondary: `Profile ${factVal(d.systems.hd, 'natal.hd.profile', '—')}`
      },
      {
        kicker: 'Tropical',
        primary: `Sun ${factVal(d.systems.tropical, 'natal.tropical.sun')}`,
        secondary: `Moon ${factVal(d.systems.tropical, 'natal.tropical.moon')}`
      },
      {
        kicker: 'Jyotish (Lahiri)',
        primary: factVal(d.systems.vedic, 'natal.vedic.moon'),
        secondary: d.systems.vedic.find((f) => f.lord)?.lord
          ? `Era: ${d.systems.vedic.find((f) => f.lord).lord}`
          : 'Vimshottari Dasha'
      },
      {
        kicker: 'Gene Keys',
        primary: `Key ${factVal(d.systems.gk, 'natal.gk.life-work', '—')}`,
        secondary: `Evolution ${factVal(d.systems.gk, 'natal.gk.evolution', '—')}`
      }
    ],
    footerNote
  });

  const mask = [envelope.subject?.name, envelope.subject?.birth?.place].filter(Boolean);
  try {
    assertNeutralText(svg, { mask });
  } catch (err) {
    if (err instanceof NeutralityError) {
      return Response.json({ error: 'neutrality_violation' }, { status: 500 });
    }
    throw err;
  }

  return new Response(request.method === 'HEAD' ? null : svg, {
    status: 200,
    headers: {
      'content-type': 'image/svg+xml; charset=utf-8',
      'cache-control': cacheControl
    }
  });
}

const VALID_FRAME_SET = new Set(AYANAMSA_IDS || []);
const CHART_SVG_FIXED_NOW = '2026-01-01T00:00:00Z';

function isValidCalendarDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const da = Number(m[3]);
  if (y < 1800 || y > 2150 || mo < 1 || mo > 12 || da < 1 || da > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, da));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === da;
}

/**
 * Parse `/chart.svg` query params (back-compat with 1-digit hours like `t=9:30`).
 * Never silently fabricates `UTC+0` or noon:
 *   - Missing `t` (unless `tu=1`) yields `{ certainty: 'unknown' }`.
 *   - Missing `tz` without `iana` or `place` returns `{ error }` (HTTP 400).
 *   - Non-numeric or out-of-range `tz` (`< -12` or `> 14`) returns `{ error }` (HTTP 400).
 *   - `?private=1` sets `isPrivate: true` and strips `name` so SVG/headers never leak birth data.
 */
export function parseChartSvgParams(searchParams) {
  const d = (searchParams.get('d') || '').trim();
  if (!d || !isValidCalendarDate(d)) {
    return { error: 'missing or invalid chart params (need ?d=YYYY-MM-DD)' };
  }

  const timeUnknown = searchParams.get('tu') === '1' || searchParams.get('tu') === 'true';
  const rawT = searchParams.get('t');
  let time;
  if (timeUnknown) {
    time = { certainty: 'unknown' };
  } else if (rawT != null && rawT.trim() !== '') {
    const tm = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(rawT);
    if (!tm) return { error: 'invalid birth time (expected t=HH:MM)' };
    const hh = Number(tm[1]);
    const mm = Number(tm[2]);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) {
      return { error: 'invalid birth time (expected 00:00–23:59)' };
    }
    time = {
      certainty: 'exact',
      time: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
    };
  } else {
    time = { certainty: 'unknown' };
  }

  const iana = (searchParams.get('iana') || '').trim();
  const place = (searchParams.get('place') || searchParams.get('city') || '').trim();
  const rawTz = searchParams.get('tz');
  let hasTz = false;
  let utcOffset;
  if (rawTz != null && rawTz.trim() !== '') {
    const parsedTz = Number(rawTz.trim());
    if (!Number.isFinite(parsedTz) || parsedTz < -12 || parsedTz > 14) {
      return { error: 'invalid timezone offset (expected tz between -12 and 14)' };
    }
    hasTz = true;
    utcOffset = parsedTz;
  } else if (!iana && !place) {
    return { error: 'missing timezone (expected tz=<offset>, iana=<zone>, or place=<city>)' };
  }

  const isPrivate = anyPrivateFlag(searchParams);
  const name = isPrivate ? null : ((searchParams.get('n') || '').trim().slice(0, 60) || null);
  const theme = searchParams.get('theme') === 'dark' ? 'dark' : 'light';
  const bare = searchParams.get('columns') === 'false';
  const rawFrame = (searchParams.get('frame') || '').trim();
  const frame = rawFrame && VALID_FRAME_SET.has(rawFrame) ? rawFrame : null;

  const person = {
    ...(name ? { name } : {}),
    date: d,
    time,
    ...(hasTz ? { utcOffset } : {})
  };
  if (iana) person.iana = iana;
  if (place) person.place = place;

  return { person, name, theme, bare, frame, isPrivate };
}

/**
 * `GET /chart.svg?d=YYYY-MM-DD&t=HH:MM&tz=...`
 * Deterministic, edge-cacheable Human Design bodygraph SVG rendered via `@natal/plates`.
 * When `?private=1` is set: strips birth date/time/place/name, sets `Cache-Control: private, no-store`,
 * and bypasses `caches.default` completely.
 */
export async function handleChartSvg(request, env = null) {
  const url = new URL(request.url);
  const res = await handleChartSvgInner(request, env, url);
  return withPrivateNoStore(res, isPrivateQuery(url));
}

async function handleChartSvgInner(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
  }

  const labelsErr = rejectLabelsQuery(url);
  if (labelsErr) return labelsErr;

  const parsed = parseChartSvgParams(url.searchParams);
  if (parsed.error) {
    return Response.json({ error: 'invalid_query', message: parsed.error }, { status: 400 });
  }

  const origin = resolveOrigin(url, env);
  const isPrivate = parsed.isPrivate;
  const cache = isPrivate ? null : edgeCache();
  const cacheKey = cache && request.method === 'GET'
    ? edgeCacheKey(origin, url.pathname, url.search)
    : null;
  if (cacheKey) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  let svg;
  try {
    const person = env ? await enrichPersonPlace(parsed.person, env) : parsed.person;
    if (person.utcOffset == null && !person.iana) {
      return Response.json(
        { error: 'invalid_query', message: 'Could not resolve timezone for place; pass tz=<offset> or iana=<zone>.' },
        { status: 400 }
      );
    }
    const envelope = buildEnvelope({
      kind: 'chart',
      system: 'hd',
      person,
      now: CHART_SVG_FIXED_NOW,
      detail: 'standard',
      ...(parsed.frame ? { compare: parsed.frame } : {}),
      neutralNames: isPrivate,
      includeBirth: !isPrivate,
      origin
    });
    svg = renderBodygraphPlate(envelope, {
      theme: parsed.theme,
      bare: parsed.bare,
      ...(parsed.frame ? { frame: 'compare' } : {}),
      ...(!isPrivate && parsed.name ? { name: parsed.name, showName: true } : { showName: false })
    });
    assertNeutralText(svg, { mask: !isPrivate && parsed.name ? [parsed.name] : [] });
  } catch (err) {
    if (err instanceof NeutralityError) {
      return Response.json({ error: 'neutrality_violation' }, { status: 500 });
    }
    return Response.json({ error: 'invalid_query', message: err?.message || 'Invalid chart parameters.' }, { status: 400 });
  }

  const response = new Response(request.method === 'HEAD' ? null : svg, {
    status: 200,
    headers: {
      'content-type': 'image/svg+xml; charset=utf-8',
      'cache-control': isPrivate ? cacheControlFor(true) : 'public, max-age=86400, stale-while-revalidate=604800'
    }
  });
  if (cacheKey) {
    await cache.put(cacheKey, response.clone());
  }
  return response;
}
