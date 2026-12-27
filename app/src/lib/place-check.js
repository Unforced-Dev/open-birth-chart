/**
 * Place and time zone consistency checks for imported and saved people.
 *
 * Pure logic, no DOM: `classifyPlaceHits` decides whether a place search clearly resolved,
 * needs the person to choose, or found nothing; `findPlaceIssues` lists saved people whose
 * chart would be computed from a guessed location or an assumed UTC+0.
 */

import { resolveOffsetLocal } from './places.js';

const TRANSLIT = { ø: 'o', æ: 'ae', œ: 'oe', ł: 'l', đ: 'd', ß: 'ss', ð: 'd', þ: 'th', ı: 'i' };
function foldPlace(str) {
  return String(str ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[øæœłđßðþı]/g, (ch) => TRANSLIT[ch]).replace(/[.,]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * The one candidate a typed place clearly means, or null. The name must match what was typed
 * (so "Kent" never silently becomes Tashkent), and among several same-name towns only an exact
 * label match counts; otherwise the person picks from the list.
 * The single copy: entry.js re-exports it. No DOM imports, so node tests can load it.
 */
export function clearPlaceMatch(typed, candidates) {
  if (!Array.isArray(candidates) || !candidates.length) return null;
  const folded = foldPlace(typed);
  const head = foldPlace(String(typed).split(',')[0]);
  const heads = new Set([head, head.replace(/^ft /, 'fort ').replace(/^st /, 'saint ')]);
  const byLabel = candidates.find((c) => foldPlace(c.label) === folded);
  if (byLabel) return byLabel;
  if (candidates.length === 1 && heads.has(foldPlace(candidates[0].name || String(candidates[0].label).split(',')[0]))) {
    return candidates[0];
  }
  return null;
}

export const MAX_PLACE_CANDIDATES = 5;

/**
 * Sort a place search's hits into one of three outcomes:
 * - `resolved`: a clear match (exact label, or the only hit and its name matches what was typed)
 * - `ambiguous`: several hits, or one hit whose name differs from what was typed; the person picks
 * - `unresolved`: no hits
 * `candidates` holds up to five hits to offer in a picker.
 */
export function classifyPlaceHits(typed, hits) {
  const list = Array.isArray(hits) ? hits.filter(Boolean) : [];
  if (!list.length) return { status: 'unresolved', best: null, candidates: [] };
  const best = clearPlaceMatch(typed, list);
  const candidates = list.slice(0, MAX_PLACE_CANDIDATES);
  if (best) return { status: 'resolved', best, candidates };
  return { status: 'ambiguous', best: null, candidates };
}

/** "Evanston, Illinois, United States": name, region, country (falls back to the hit's label). */
export function candidateLabel(hit) {
  if (!hit) return '';
  const parts = [hit.name, hit.region || hit.admin1, hit.country].filter((s) => s && String(s).trim());
  if (parts.length >= 2) {
    return parts.filter((s, i) => i === 0 || s !== parts[i - 1]).join(', ');
  }
  return String(hit.label || hit.name || '');
}

/** The local time used to look up a birth's UTC offset: the exact time, else noon. */
export function offsetTimeFor(person) {
  const t = person?.time;
  return t?.certainty === 'exact' && /^\d{2}:\d{2}$/.test(t.time || '') ? t.time : '12:00';
}

/** Describe a DST overlap/gap message for a wall-time status. */
function dstMessageFor(wallStatus, dstAmbiguous) {
  if (wallStatus === 'overlap') return 'Clocks fell back at this time (occurred twice); verify UTC offset.';
  if (wallStatus === 'gap') return 'Clocks sprang forward over this time (nonexistent local time); verify time and offset.';
  return dstAmbiguous ? 'DST boundary time; verify UTC offset.' : null;
}

/** The place fields a chosen hit gives a person: label, coordinates, IANA zone, offset at birth, and DST status. */
export function placeFieldsFromHit(hit, person) {
  const time = offsetTimeFor(person);
  const tz = hit.iana ? resolveOffsetLocal(person?.date, time, hit.iana) : { utcOffset: null, ambiguous: false, wallTimeStatus: 'ok' };
  const utcOffset = tz.utcOffset ?? (typeof hit.utcOffset === 'number' ? hit.utcOffset : null);
  const wallStatus = tz.wallTimeStatus && tz.wallTimeStatus !== 'ok'
    ? tz.wallTimeStatus
    : (hit.wallTimeStatus && hit.wallTimeStatus !== 'ok' ? hit.wallTimeStatus : null);
  const dstAmbiguous = Boolean(hit.ambiguous || tz.ambiguous || wallStatus);
  const dstMessage = dstMessageFor(wallStatus, dstAmbiguous);
  return {
    place: hit.label || hit.name || person?.place || null,
    lat: hit.lat,
    lon: hit.lon,
    iana: hit.iana || null,
    utcOffset,
    dstAmbiguous,
    ...(dstMessage ? { dstMessage } : {}),
    ...(Array.isArray(hit.offsetOptions) ? { offsetOptions: hit.offsetOptions } : {})
  };
}

/** Non-blocking DST overlap/gap check for an exact birth time in an IANA zone. */
export function checkDstAmbiguity(person) {
  if (!person || person.deletedAt || String(person.id || '').startsWith('sample-')) {
    return { dstAmbiguous: false, wallTimeStatus: 'ok', dstMessage: null };
  }
  const hasExact = person.time?.certainty === 'exact' && /^\d{2}:\d{2}$/.test(person.time.time || '');
  const hasIana = typeof person.iana === 'string' && person.iana.trim() !== '';
  if (hasExact && hasIana && person.date) {
    const tz = resolveOffsetLocal(person.date, person.time.time, person.iana);
    if (tz.ambiguous) {
      const ws = tz.wallTimeStatus && tz.wallTimeStatus !== 'ok' ? tz.wallTimeStatus : null;
      return { dstAmbiguous: true, wallTimeStatus: ws || 'ambiguous', dstMessage: dstMessageFor(ws, true) };
    }
    return { dstAmbiguous: false, wallTimeStatus: 'ok', dstMessage: null };
  }
  if (person.dstAmbiguous === true) {
    return { dstAmbiguous: true, wallTimeStatus: 'ambiguous', dstMessage: dstMessageFor(null, true) };
  }
  return { dstAmbiguous: false, wallTimeStatus: 'ok', dstMessage: null };
}

/** Saved people whose exact birth time lands on a DST overlap or gap (non-blocking warning). */
export function findDstWarnings(people) {
  const out = [];
  for (const p of Array.isArray(people) ? people : []) {
    const check = checkDstAmbiguity(p);
    if (check.dstAmbiguous) {
      out.push({ id: p.id, name: p.name || 'Unnamed', person: p, ...check });
    }
  }
  return out;
}

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Saved people whose place or time zone can't be trusted. Samples are skipped.
 * Returns `[{ id, name, person, reasons: [{ code, text }] }]`; codes are
 * `missing-coords`, `missing-iana` and `assumed-utc` (a timed birth with no zone and no offset).
 * A date-only chart with no place is skipped: nothing about it depends on a place.
 */
export function findPlaceIssues(people) {
  const out = [];
  for (const p of Array.isArray(people) ? people : []) {
    if (!p || p.deletedAt || String(p.id || '').startsWith('sample-')) continue;
    const reasons = [];
    const hasPlace = typeof p.place === 'string' && p.place.trim() !== '';
    const timed = p.time?.certainty === 'exact' || p.time?.certainty === 'approximate';
    // A date-only chart with no place has nothing to resolve: no zone or coordinates are used.
    if (!hasPlace && !timed) continue;
    if (!isNum(p.lat) || !isNum(p.lon)) {
      reasons.push({ code: 'missing-coords', text: 'No coordinates' });
    }
    const hasIana = typeof p.iana === 'string' && p.iana.trim() !== '';
    // An explicit offset (even 0) was chosen; only a missing one means UTC+0 was assumed.
    if (!hasIana) {
      if (timed && !isNum(p.utcOffset)) reasons.push({ code: 'assumed-utc', text: 'Unverified time zone (resolve place before relying on houses/Rising)' });
      else if (hasPlace) reasons.push({ code: 'missing-iana', text: 'No time zone' });
    }
    if (reasons.length) out.push({ id: p.id, name: p.name || 'Unnamed', person: p, reasons });
  }
  return out;
}

/**
 * After a place was saved: null when nothing is left to fix, 'needs-zone' when only the time zone
 * is missing, else 'unresolved' (coordinates still missing).
 */
export function statusAfterSave(person) {
  const [issue] = findPlaceIssues([person]);
  if (!issue) return null;
  return issue.reasons.every((r) => r.code === 'missing-iana' || r.code === 'assumed-utc') ? 'needs-zone' : 'unresolved';
}
