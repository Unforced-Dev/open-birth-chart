/**
 * Personalized Living Calendar Feed (RFC 5545 iCalendar `.ics` export).
 *
 * Routes:
 *   GET /api/timing.ics
 *   GET /api/v1/timing.ics
 *
 * Supports:
 * - Stateless birth query parameters (`?d=YYYY-MM-DD&t=HH:MM&tz=...&place=...`)
 * - Signed-in saved person (`?personId=<id>`, `?person=<id|name>`, or signed-in `is_self` person)
 * - Private address (`?token=<opaque>`, made at `/api/v1/calendar-token`): one saved person, no
 *   session. An unknown, malformed or revoked token, a deleted person and a deleted account all get
 *   the same 404, so an address never says which it was. A database outage is a 503, so a calendar
 *   app keeps what it has and tries again. A token never falls back to birth params or a session.
 *
 * Guarantees:
 * - Strict RFC 5545 formatting: `Content-Type: text/calendar; charset=utf-8`, CRLF (`\r\n`)
 *   line endings everywhere, §3.3.11 text escaping (`\\`, `\;`, `\,`, `\n`), control-char
 *   stripping (CRLF injection defense), and §3.1 75-octet UTF-8-safe line folding.
 * - Calm, transparent (`TRANSP:TRANSPARENT`) all-day markers for upcoming peak transit windows,
 *   major Milestone Return chapters, and Vimshottari Dasha shifts over the next 12 months.
 * - Zero private journal leaks (`obc_notes` is never queried or included).
 * - Zero Gene Keys IP leaks (`rejectLabelsQuery`, `assertNeutral`, and unfolded `assertNeutralText`).
 * - Honors editorial status gating via `loadContractCorpus(env)`.
 */

import {
  buildEnvelope,
  peakScore,
  formatChapterDates,
  assertNeutral,
  assertNeutralText,
  NeutralityError,
  HOUSE_SYSTEMS,
  limits
} from '@natal/contract';
import { loadContractCorpus } from './editorial.js';
import { errorKind, logEvent } from './log.js';
import { SITE, resolveOrigin, siteDomain } from './security.js';
import { collectMaskStrings, decodeExportQuery, enrichPersonPlace, isPrivateQuery, rejectLabelsQuery, withPrivateNoStore } from './exports.js';

const CRLF = '\r\n';
const DAY_MS = 86_400_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_LINE_OCTETS = 75;
const UTF8 = new TextEncoder();

const TRADITION_LABEL = Object.freeze({
  western: 'Western astrology',
  vedic: 'Jyotish',
  'human-design': 'Human Design',
  'i-ching': 'I Ching',
  'natal-own': SITE.name
});

const LENS_SYSTEM_LABEL = Object.freeze({
  tropical: 'Astrology',
  vedic: 'Vedic',
  hd: 'Human Design',
  gk: 'Gene Keys'
});

function buildEventCategories(base, chapter) {
  const cats = [...base];
  const seen = new Set(cats);
  const add = (label) => {
    if (label && !seen.has(label)) {
      seen.add(label);
      cats.push(label);
    }
  };
  for (const lens of chapter.lenses || []) {
    add(LENS_SYSTEM_LABEL[lens?.system]);
    if (lens?.system === 'hd' && /\bis in gate \d+\.\d+/.test(String(lens.label || ''))) {
      add('Gene Keys');
    }
  }
  return cats.join(',');
}

/**
 * RFC 5545 §3.3.11 text escaping with control-character stripping to prevent
 * property/CRLF injection from user-supplied names or places.
 */
export function escapeIcsText(value) {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

/**
 * RFC 5545 §3.1 content line folding: no physical line exceeds 75 UTF-8 octets,
 * continuation lines start with a single SPACE (0x20), and multi-byte UTF-8 code points
 * are never split mid-character.
 */
export function foldIcsLine(line) {
  const clean = String(line ?? '').replace(/[\r\n]/g, '');
  if (UTF8.encode(clean).byteLength <= MAX_LINE_OCTETS) return clean;

  const chunks = [];
  let cur = '';
  let curBytes = 0;
  let limit = MAX_LINE_OCTETS;

  for (const ch of clean) {
    const chBytes = UTF8.encode(ch).byteLength;
    if (curBytes + chBytes > limit && cur.length > 0) {
      chunks.push(cur);
      cur = ch;
      curBytes = chBytes;
      limit = MAX_LINE_OCTETS - 1; // continuation line prefix SPACE consumes 1 octet
    } else {
      cur += ch;
      curBytes += chBytes;
    }
  }
  if (cur.length > 0) chunks.push(cur);
  return chunks.map((part, idx) => (idx === 0 ? part : ` ${part}`)).join(CRLF);
}

/** Unfold RFC 5545 folded lines (`CRLF` followed by SPACE or HTAB). */
export function unfoldIcs(icsText) {
  return String(icsText ?? '').replace(/\r\n[ \t]/g, '');
}

function addDaysIso(iso, days) {
  const ms = Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

function compactDate(iso) {
  return iso.replace(/-/g, '');
}

function formatUtcStamp(now) {
  const d = now instanceof Date ? now : new Date(now);
  const iso = d.toISOString(); // YYYY-MM-DDTHH:MM:SS.sssZ
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
}

function sanitizeUidToken(str) {
  return String(str ?? '').replace(/[^A-Za-z0-9._-]/g, '-');
}

/**
 * A UID that survives daily refreshes. Not `chapter.id`: it carries the chapter's start date,
 * which moves forward each day for a chapter that began before the engine's 365-day look-back,
 * so subscribed calendars would delete and re-add the event. The lead id plus the event date is stable.
 */
function eventUid(subjectRef, chapter, date, tag, uidHost) {
  const lead = String(chapter.id ?? '').replace(/^ch:/, '').replace(/@.*$/, '') || chapter.editorialId;
  return `${sanitizeUidToken(subjectRef)}-${sanitizeUidToken(lead)}-${tag ? `${tag}-` : ''}${compactDate(date)}@${uidHost}`;
}

function chapterHeadline(chapter, editorial) {
  const resolvedEntry = (chapter.resolved || [])
    .map((id) => editorial?.[id])
    .find((e) => e?.headline);
  if (chapter.milestone?.label && resolvedEntry?.headline) {
    return `${chapter.milestone.label} — ${resolvedEntry.headline}`;
  }
  if (resolvedEntry?.headline) return resolvedEntry.headline;
  if (chapter.milestone?.label) return chapter.milestone.label;
  return chapter.lenses?.[0]?.label || chapter.editorialId;
}

function buildEventDescription(chapter, editorial, extraNote = null, assumedUtcNote = null) {
  const parts = [];
  const lenses = Array.isArray(chapter.lenses) ? chapter.lenses : [];
  const lead = lenses[0]?.label;
  if (lead) parts.push(`Fact: ${lead}`);
  for (const lens of lenses.slice(1)) {
    if (!lens?.label) continue;
    const label = LENS_SYSTEM_LABEL[lens.system] || lens.system || 'Lens';
    parts.push(`${label}: ${lens.label}`);
    if (lens.system === 'hd' && !lenses.some((l) => l?.system === 'gk')) {
      const m = /\bis in gate (\d+\.\d+)/.exec(String(lens.label));
      if (m) parts.push(`Gene Keys: Key ${m[1]}`);
    }
  }
  parts.push(`Window: ${formatChapterDates(chapter)}`);
  if (extraNote) parts.push(extraNote);
  if (assumedUtcNote) parts.push(assumedUtcNote);

  const entries = (chapter.resolved || [])
    .map((id) => editorial?.[id])
    .filter((e) => e && e.tension);

  for (const e of entries) {
    const trad = TRADITION_LABEL[e.tradition] || e.tradition || 'Tradition';
    parts.push(`${trad}: ${e.tension}`);
    if (e.question) parts.push(`Reflection: ${e.question}`);
  }

  parts.push(`A calm reminder from ${SITE.name}, for personal reflection only.`);
  return parts.join('\n\n');
}

/**
 * Render a deterministic `timing` envelope into an RFC 5545 iCalendar (`.ics`) string.
 * Throws `NeutralityError` if the envelope or rendered calendar fails neutrality checks.
 */
export function renderTimingIcs(envelope, { now, privateMode = false, uidHost = siteDomain() } = {}) {
  assertNeutral(envelope);
  if (envelope.kind !== 'timing') {
    throw new RangeError('renderTimingIcs requires a timing envelope');
  }

  const stamp = formatUtcStamp(now ?? envelope.generatedAt);
  const subjectRef = envelope.subject?.ref || 'person';
  const subjectName = !privateMode && envelope.subject?.name ? envelope.subject.name : null;
  const calName = subjectName ? `${SITE.name}: ${subjectName}` : SITE.name;
  const from = envelope.data?.range?.from || envelope.asOf;
  const to = envelope.data?.range?.to || addDaysIso(envelope.asOf, 365);
  const isAssumedUtc = envelope.uncertainty?.timezone?.source === 'assumed-utc';
  const assumedUtcNote = isAssumedUtc
    ? (envelope.uncertainty?.notes?.find((n) => /No time zone was given/i.test(n))
        || 'No time zone was given, so UTC was assumed. Add the birth place to fix this.')
    : null;
  const calDesc = `Calm all-day timing markers for peak transit windows, life milestones, and Dasha shifts (${from} to ${to}).${assumedUtcNote ? ` ${assumedUtcNote}` : ''}`;

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:-//${SITE.name}//Living Timing 1.0//EN`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
    `X-WR-CALDESC:${escapeIcsText(calDesc)}`,
    'REFRESH-INTERVAL;VALUE=DURATION:P1D',
    'X-PUBLISHED-TTL:P1D'
  ];

  const chapters = envelope.data?.chapters || [];
  const editorial = envelope.editorial || {};
  const events = [];

  for (const chapter of chapters) {
    if (chapter.kind === 'period') {
      const shiftDate = chapter.peaks?.[0];
      if (!shiftDate || shiftDate < from || shiftDate > to) continue;
      const isMaha = chapter.editorialId.split('.').length === 2;
      const prefix = isMaha ? 'Dasha Shift' : 'Sub-Period Shift';
      const title = chapterHeadline(chapter, editorial);
      events.push({
        date: shiftDate,
        uid: eventUid(subjectRef, chapter, shiftDate, null, uidHost),
        summary: `${prefix}: ${title}`,
        description: buildEventDescription(chapter, editorial, null, assumedUtcNote),
        categories: buildEventCategories(isMaha ? [SITE.name, 'Dasha', 'Milestone'] : [SITE.name, 'Dasha'], chapter)
      });
      continue;
    }

    if (peakScore(chapter) < limits.CHAPTER_THRESHOLD) continue;

    const title = chapterHeadline(chapter, editorial);
    const peaksInRange = (chapter.peaks || []).filter((d) => d >= from && d <= to);

    if (peaksInRange.length > 0) {
      const totalPasses = chapter.peaks.length;
      for (const peakDate of peaksInRange) {
        const passIdx = chapter.peaks.indexOf(peakDate) + 1;
        const passTag = totalPasses > 1 ? ` (Peak ${passIdx}/${totalPasses})` : '';
        const extraNote = totalPasses > 1
          ? `Peak pass ${passIdx} of ${totalPasses} inside this chapter window.`
          : null;
        events.push({
          date: peakDate,
          uid: eventUid(subjectRef, chapter, peakDate, null, uidHost),
          summary: `${title}${passTag}`,
          description: buildEventDescription(chapter, editorial, extraNote, assumedUtcNote),
          categories: buildEventCategories(chapter.milestone ? [SITE.name, 'Milestone', 'Timing'] : [SITE.name, 'Timing'], chapter)
        });
      }
    } else if (chapter.start >= from && chapter.start <= to) {
      // Month-precision chapter (unknown birth time): mark window opening honestly without inventing a peak.
      events.push({
        date: chapter.start,
        uid: eventUid(subjectRef, chapter, chapter.start, 'open', uidHost),
        summary: `${title} (Window Opens)`,
        description: buildEventDescription(
          chapter,
          editorial,
          'Exact peak day depends on birth time; this marker notes the approximate start of the window.',
          assumedUtcNote
        ),
        categories: buildEventCategories(chapter.milestone ? [SITE.name, 'Milestone', 'Timing'] : [SITE.name, 'Timing'], chapter)
      });
    }
  }

  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.uid < b.uid ? -1 : 1));

  for (const ev of events) {
    const dtStart = compactDate(ev.date);
    const dtEnd = compactDate(addDaysIso(ev.date, 1));
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${ev.uid}`);
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(`DTSTART;VALUE=DATE:${dtStart}`);
    lines.push(`DTEND;VALUE=DATE:${dtEnd}`);
    lines.push(`SUMMARY:${escapeIcsText(ev.summary)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(ev.description)}`);
    lines.push(`CATEGORIES:${ev.categories}`);
    lines.push('TRANSP:TRANSPARENT');
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');

  const ics = lines.map(foldIcsLine).join(CRLF) + CRLF;
  const mask = collectMaskStrings(envelope);
  assertNeutralText(unfoldIcs(ics), { mask });
  return ics;
}

function savedRowToPerson(row) {
  const certainty = row.time_certainty || (row.time_unknown ? 'unknown' : 'exact');
  let time;
  if (certainty === 'unknown' || row.time_unknown) {
    time = { certainty: 'unknown' };
  } else if (certainty === 'approximate' && row.time_window_start && row.time_window_end) {
    time = {
      certainty: 'approximate',
      window: { start: row.time_window_start, end: row.time_window_end }
    };
  } else if (certainty === 'approximate') {
    time = { certainty: 'unknown' };
  } else if (row.birth_time && TIME_RE.test(row.birth_time)) {
    time = { certainty: 'exact', time: row.birth_time };
  } else {
    time = { certainty: 'unknown' };
  }

  const person = { date: row.birth_date, time, name: row.name };
  if (row.loc_lat != null && row.loc_lon != null) {
    person.lat = row.loc_lat;
    person.lon = row.loc_lon;
  }
  if (row.loc_timezone != null) person.utcOffset = row.loc_timezone;
  if (row.loc_iana) person.iana = row.loc_iana;
  if (row.loc_name) person.place = row.loc_name;
  return person;
}

// 32 random bytes in hex. Hex, not base64url: Cloudflare's own request logs always blank out a run
// of 32 or more hex digits, while a base64url token only looks like an ID most of the time.
const CALENDAR_TOKEN_RE = /^[0-9a-f]{64}$/;

const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

export function newCalendarToken() {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}

/** What D1 keeps instead of the token. The token is 256 random bits, so a plain SHA-256 can't be guessed back. */
export async function hashCalendarToken(token) {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))));
}

/**
 * The person a private address opens, or null when it opens nothing. Throws when D1 can't answer.
 * Deleting a person revokes their address for good (worker/sync.js); the join on people is the same
 * promise kept a second time.
 */
async function lookupTokenPerson(env, token) {
  if (!CALENDAR_TOKEN_RE.test(token)) return null;
  if (!env?.DB) throw new Error('no database');
  const row = await env.DB.prepare(`
    SELECT p.id, p.name, p.birth_date, p.birth_time, p.time_unknown,
           p.loc_lat, p.loc_lon, p.loc_timezone, p.loc_iana, p.loc_name,
           m.time_certainty, m.time_window_start, m.time_window_end
    FROM obc_calendar_tokens t
    JOIN "user" u ON u.id = t.user_id
    JOIN people p ON p.user_id = t.user_id AND p.id = t.person_id AND p.deleted_at IS NULL
    LEFT JOIN obc_person_meta m
      ON m.user_id = p.user_id AND m.person_id = p.id AND m.deleted_at IS NULL
    WHERE t.token_hash = ?1 AND t.revoked_at IS NULL
  `).bind(await hashCalendarToken(token)).first();
  return row ? savedRowToPerson(row) : null;
}

/** A calendar app or a person can try again; the database's own message stays out of the answer. */
function calendarUnavailable(err) {
  logEvent('calendar_lookup_failed', errorKind(err));
  return Response.json(
    { error: 'temporarily_unavailable', message: 'This calendar can\u2019t be read right now. Try again in a minute.' },
    { status: 503, headers: { 'retry-after': '30', 'cache-control': 'private, no-store' } }
  );
}

async function lookupSignedInPerson(env, userId, query) {
  if (!env?.DB || !userId) return null;
  if (query) {
    // Never queries obc_notes; only birth metadata from people + obc_person_meta.
    const row = await env.DB.prepare(`
      SELECT p.id, p.name, p.birth_date, p.birth_time, p.time_unknown,
             p.loc_lat, p.loc_lon, p.loc_timezone, p.loc_iana, p.loc_name,
             m.time_certainty, m.time_window_start, m.time_window_end
      FROM people p
      LEFT JOIN obc_person_meta m
        ON m.user_id = p.user_id AND m.person_id = p.id AND m.deleted_at IS NULL
      WHERE p.user_id = ?1
        AND p.deleted_at IS NULL
        AND (p.id = ?2 OR p.name = ?2 COLLATE NOCASE)
      LIMIT 1
    `).bind(userId, query).first();
    return row ? savedRowToPerson(row) : null;
  }
  const selfRow = await env.DB.prepare(`
    SELECT p.id, p.name, p.birth_date, p.birth_time, p.time_unknown,
           p.loc_lat, p.loc_lon, p.loc_timezone, p.loc_iana, p.loc_name,
           m.time_certainty, m.time_window_start, m.time_window_end
    FROM people p
    LEFT JOIN obc_person_meta m
      ON m.user_id = p.user_id AND m.person_id = p.id AND m.deleted_at IS NULL
    WHERE p.user_id = ?1
      AND p.deleted_at IS NULL
    ORDER BY COALESCE(m.is_self, 0) DESC, p.created_at ASC
    LIMIT 1
  `).bind(userId).first();
  return selfRow ? savedRowToPerson(selfRow) : null;
}

/**
 * HTTP handler for `GET /api/timing.ics` and `GET /api/v1/timing.ics`.
 */
export async function handleTimingIcs(request, env, session = null) {
  const url = new URL(request.url);
  const res = await handleTimingIcsInner(request, env, session, url);
  return withPrivateNoStore(res, isPrivateQuery(url) || url.searchParams.has('token'));
}

async function handleTimingIcsInner(request, env, session, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return Response.json({ error: 'method_not_allowed' }, { status: 405, headers: { allow: 'GET, HEAD' } });
  }

  const labelsErr = rejectLabelsQuery(url);
  if (labelsErr) return labelsErr;

  const houseSystem = url.searchParams.get('houseSystem') || url.searchParams.get('hs') || 'whole-sign';
  if (!HOUSE_SYSTEMS.includes(houseSystem)) {
    return Response.json(
      { error: 'invalid_house_system', message: `houseSystem must be one of: ${HOUSE_SYSTEMS.join(', ')}` },
      { status: 400 }
    );
  }

  const asOfParam = url.searchParams.get('asOf') || undefined;
  if (asOfParam !== undefined && !DATE_RE.test(asOfParam)) {
    return Response.json({ error: 'invalid_as_of', message: 'asOf must be YYYY-MM-DD.' }, { status: 400 });
  }

  const rawMonths = url.searchParams.get('months');
  let daysForward = 365;
  if (rawMonths != null && rawMonths !== '') {
    const m = Number(rawMonths);
    if (!Number.isFinite(m) || m < 1 || m > 12) {
      return Response.json({ error: 'invalid_months', message: 'months must be a number between 1 and 12.' }, { status: 400 });
    }
    daysForward = Math.min(limits.TIME_TRAVEL_DAYS, Math.round(m * 30.5));
  }

  const isPrivate = isPrivateQuery(url);
  const personQuery = (url.searchParams.get('personId') || url.searchParams.get('person') || '').trim();
  const token = url.searchParams.get('token');
  const hasBirthQuery = token === null && url.searchParams.has('d');

  let person = null;
  let fromSavedPerson = false;

  // Saved people come from D1 first, so an outage is a 503 and never an "invalid request".
  if (!hasBirthQuery) {
    try {
      if (token !== null) person = await lookupTokenPerson(env, token);
      else if (session?.user?.id) person = await lookupSignedInPerson(env, session.user.id, personQuery || null);
    } catch (err) {
      return calendarUnavailable(err);
    }
    fromSavedPerson = person !== null;
  }

  let neutralNames = isPrivate;
  let includeBirth = !isPrivate;

  try {
    if (token !== null) {
      if (!person) {
        return Response.json(
          { error: 'calendar_not_found', message: 'This calendar address doesn\u2019t work. Make a new one on the Now page of Open Birth Chart.' },
          { status: 404 }
        );
      }
    } else if (hasBirthQuery) {
      const synthetic = new URL(url.toString());
      synthetic.pathname = '/timing.json';
      const decoded = decodeExportQuery(synthetic);
      if (!decoded.person) {
        return Response.json({ error: 'missing_birth_data', message: 'Provide ?d=YYYY-MM-DD or sign in with ?personId=...' }, { status: 400 });
      }
      person = await enrichPersonPlace(decoded.person, env);
      neutralNames = decoded.neutral || decoded.private;
      includeBirth = !decoded.private;
    } else if (personQuery) {
      if (!session?.user?.id) {
        return Response.json(
          { error: 'unauthorized', message: 'Sign in to export a saved person calendar, or pass birth query params (?d=YYYY-MM-DD).' },
          { status: 401 }
        );
      }
      if (!person) {
        return Response.json({ error: 'person_not_found', message: `Saved person "${personQuery}" was not found.` }, { status: 404 });
      }
    } else if (session?.user?.id) {
      if (!person) {
        return Response.json({ error: 'missing_birth_data', message: 'No saved person found; provide ?d=YYYY-MM-DD.' }, { status: 400 });
      }
    } else {
      return Response.json(
        { error: 'missing_birth_data', message: 'Provide birth query params (?d=YYYY-MM-DD) or sign in with a saved person.' },
        { status: 400 }
      );
    }

    const now = env?.NOW ?? new Date();
    const nowIsoDay = new Date(now).toISOString().slice(0, 10);
    const effectiveAsOf = asOfParam || nowIsoDay;
    const to = addDaysIso(effectiveAsOf, daysForward);
    const corpus = await loadContractCorpus(env);

    const envelopeArgs = {
      kind: 'timing',
      person,
      now,
      asOf: effectiveAsOf,
      detail: 'full',
      houseSystem,
      scan: { from: effectiveAsOf, to },
      corpus,
      neutralNames,
      includeBirth,
      origin: resolveOrigin(url, env)
    };
    const envelope = buildEnvelope(envelopeArgs);
    // A timing envelope is paged (TIMING_PAGE_LIMIT.full); a calendar needs every chapter.
    for (let cursor = envelope.page?.cursor; cursor; ) {
      const next = buildEnvelope({ ...envelopeArgs, cursor });
      envelope.data.chapters.push(...next.data.chapters);
      envelope.editorial = { ...(envelope.editorial ?? {}), ...(next.editorial ?? {}) };
      cursor = next.page?.cursor;
    }

    const icsText = renderTimingIcs(envelope, { now, privateMode: isPrivate || neutralNames, uidHost: siteDomain(env) });

    return new Response(request.method === 'HEAD' ? null : icsText, {
      status: 200,
      headers: {
        'content-type': 'text/calendar; charset=utf-8',
        'content-disposition': 'inline; filename="open-birth-chart-timing.ics"',
        'cache-control': fromSavedPerson || isPrivate ? 'private, no-store' : 'public, max-age=3600'
      }
    });
  } catch (err) {
    if (err instanceof NeutralityError) {
      return Response.json(
        { error: 'neutrality_violation', message: 'Calendar output blocked by server-side neutrality check.' },
        { status: 500 }
      );
    }
    if (token !== null && asOfParam && err instanceof RangeError) {
      return Response.json({ error: 'invalid_request', message: 'Check the asOf date.' }, { status: 400 });
    }
    if (token !== null) {
      // Whoever holds the address sees no detail: a message can quote the birth data.
      logEvent('calendar_failed', errorKind(err));
      return Response.json({ error: 'server_error', message: 'Unable to generate timing calendar.' }, { status: 500 });
    }
    return Response.json(
      { error: 'invalid_request', message: err?.message || 'Unable to generate timing calendar.' },
      { status: 400 }
    );
  }
}
