// Birth-time uncertainty, first-class. A birth time is exact, approximate (a window) or
// unknown. Everything is computed at sample instants across the interval and compared:
//   invariant      every sample agrees at the level shown (sign, gate, line, house)
//   timeSensitive  samples disagree; the fact carries the other candidates
//   omitted        showing any single value would be a guess; the fact is absent and named in notes
// Noon is never used as a silent stand-in for an unknown time.

import { utcOffsetFor } from './engine.js';
import {
  WINDOW_MIN_MINUTES, WINDOW_MAX_MINUTES, PLACES_BAND_MAX_MINUTES,
  SPREAD_DAY_MAX, SPREAD_APPROX_MAX
} from './limits.js';

const DAY_MIN = 1440;
const DAY_MS = 86400000;

// ---------------------------------------------------------------------------------------------
// Dates and times (pure arithmetic; no clock)

export function parseDate(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date));
  if (!m) throw new RangeError(`Bad date ${JSON.stringify(date)}: want YYYY-MM-DD`);
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== +m[1] || back.getUTCMonth() !== +m[2] - 1 || back.getUTCDate() !== +m[3]) {
    throw new RangeError(`Bad date ${JSON.stringify(date)}: no such calendar day`);
  }
  return ms;
}
export function formatDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}
export function addDays(date, days) {
  return formatDate(parseDate(date) + days * DAY_MS);
}
/** Whole days from a to b (b − a). */
export function daysBetween(a, b) {
  return Math.round((parseDate(b) - parseDate(a)) / DAY_MS);
}
export function parseTime(time) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(time));
  if (!m) throw new RangeError(`Bad time ${JSON.stringify(time)}: want HH:MM (24 h)`);
  return +m[1] * 60 + +m[2];
}
export function formatTime(minutes) {
  const m = ((Math.round(minutes) % DAY_MIN) + DAY_MIN) % DAY_MIN;
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

// ---------------------------------------------------------------------------------------------
// Input

/** Normalise a BirthTime. Accepts the three shapes (exact, approximate, unknown); returns a frozen copy. */
export function normalizeBirthTime(time) {
  if (time == null || time.certainty === 'unknown') return Object.freeze({ certainty: 'unknown' });
  if (time.certainty === 'exact') {
    return Object.freeze({ certainty: 'exact', time: formatTime(parseTime(time.time)) });
  }
  if (time.certainty === 'approximate') {
    const start = parseTime(time.window?.start), end = parseTime(time.window?.end);
    const length = (end - start + DAY_MIN) % DAY_MIN;
    if (length < WINDOW_MIN_MINUTES || length > WINDOW_MAX_MINUTES) {
      throw new RangeError(`Birth-time window must be ${WINDOW_MIN_MINUTES} minutes to ${WINDOW_MAX_MINUTES / 60} hours; got ${length} minutes`);
    }
    return Object.freeze({ certainty: 'approximate', window: Object.freeze({ start: formatTime(start), end: formatTime(end) }) });
  }
  throw new RangeError(`Unknown birth-time certainty ${JSON.stringify(time.certainty)}`);
}

/** Minutes (from local midnight of the birth date) of the interval and its nominal instant. */
export function interval(birthTime) {
  if (birthTime.certainty === 'exact') {
    const t = parseTime(birthTime.time);
    return { start: t, end: t, length: 0, nominal: t };
  }
  if (birthTime.certainty === 'approximate') {
    const start = parseTime(birthTime.window.start);
    const length = (parseTime(birthTime.window.end) - start + DAY_MIN) % DAY_MIN;
    // A window that wraps midnight starts on the birth date and ends on the next day.
    return { start, end: start + length, length, nominal: start + length / 2 };
  }
  return { start: 0, end: DAY_MIN - 1, length: DAY_MIN, nominal: null };
}

/**
 * Sample instants.
 *   natal   exact: t−15, t, t+15 · approximate: both ends, the midpoint, every min(15, window/8) min
 *           · unknown: 00:00–23:45 every 15 min plus 23:59 (97)
 *   timing  three only: start, midpoint, end (exact: the one time)
 * Each sample is { minutes, date, hour } with the date rolled when the minutes leave the birth day.
 * `nominal` indexes the sample whose values are reported (null for unknown).
 */
export function samplePlan(date, birthTime) {
  const iv = interval(birthTime);
  let minutes, stepMinutes;
  if (birthTime.certainty === 'exact') {
    stepMinutes = 15;
    minutes = [iv.nominal - 15, iv.nominal, iv.nominal + 15];
  } else if (birthTime.certainty === 'approximate') {
    stepMinutes = Math.min(15, iv.length / 8);
    const set = new Set([iv.start, iv.nominal, iv.end]);
    for (let m = iv.start; m < iv.end; m += stepMinutes) set.add(m);
    minutes = [...set].sort((a, b) => a - b);
  } else {
    stepMinutes = 15;
    minutes = [];
    for (let m = 0; m < DAY_MIN; m += 15) minutes.push(m);
    minutes.push(DAY_MIN - 1);
  }
  const at = (m) => {
    const dayShift = Math.floor(m / DAY_MIN);
    return { minutes: m, date: dayShift === 0 ? date : addDays(date, dayShift), hour: (m - dayShift * DAY_MIN) / 60 };
  };
  const natal = minutes.map(at);
  const nominal = iv.nominal == null ? null : minutes.indexOf(iv.nominal);
  const timing = birthTime.certainty === 'exact'
    ? [nominal]
    : birthTime.certainty === 'approximate'
      ? [0, nominal, natal.length - 1]
      : [0, minutes.indexOf(720), natal.length - 1];
  return { natal, nominal, stepMinutes, timing, interval: iv };
}

// ---------------------------------------------------------------------------------------------
// Time zone

function offsetAtUtc(utcMs, iana) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: iana, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  }).formatToParts(new Date(utcMs));
  const get = (t) => parts.find((p) => p.type === t)?.value;
  const hour = get('hour') === '24' ? '00' : get('hour');
  const wall = Date.parse(`${get('year')}-${get('month')}-${get('day')}T${hour}:${get('minute')}:${get('second')}Z`);
  return (wall - utcMs) / 3600000;
}

/** 'ok' | 'gap' (the wall time never happened) | 'overlap' (it happened twice). */
export function wallTimeStatus(date, minutes, iana) {
  const wall = parseDate(date) + minutes * 60000;
  const before = offsetAtUtc(wall - 36 * 3600000, iana);
  const after = offsetAtUtc(wall + 36 * 3600000, iana);
  if (before === after) return 'ok';
  const valid = [before, after].filter((o) => offsetAtUtc(wall - o * 3600000, iana) === o).length;
  return valid === 0 ? 'gap' : valid === 2 ? 'overlap' : 'ok';
}

function resolveTimezone(input, date, iv) {
  const iana = input.iana ?? null;
  let given = input.utcOffset ?? null;
  if (given != null && (typeof given !== 'number' || !Number.isFinite(given) || given < -12 || given > 14)) {
    throw new RangeError(`utcOffset must be a number of hours from −12 to +14; got ${JSON.stringify(given)}`);
  }
  // An already-normalized person keeps its assumed UTC: normalizing twice must not turn the
  // stand-in 0 into an offset the person "gave".
  if (!iana && given === 0 && input.timezone?.source === 'assumed-utc') given = null;
  if (!iana) {
    return given == null
      ? { iana: null, utcOffset: 0, source: 'assumed-utc', ambiguous: false }
      : { iana: null, utcOffset: given, source: 'user-offset', ambiguous: false };
  }
  let nominalOffset, startOffset, endOffset;
  const wallOffset = (m) => {
    const dayShift = Math.floor(m / DAY_MIN);
    return utcOffsetFor(addDays(date, dayShift), formatTime(Math.floor(m)), iana);
  };
  try {
    nominalOffset = wallOffset(iv.nominal ?? 720);
    startOffset = wallOffset(iv.start);
    endOffset = wallOffset(iv.nominal == null ? DAY_MIN - 1 : iv.end);
  } catch (err) {
    throw new RangeError(`Unknown IANA time zone ${JSON.stringify(iana)}`);
  }
  let ambiguous = startOffset !== endOffset;
  if (!ambiguous && iv.nominal != null) {
    // The nominal time and both ends of the window: any of them may fall in a gap or a repeated hour.
    ambiguous = [iv.start, iv.nominal, iv.end].some((m) => wallTimeStatus(addDays(date, Math.floor(m / DAY_MIN)), Math.floor(m) % DAY_MIN, iana) !== 'ok');
  }
  if (given == null) return { iana, utcOffset: nominalOffset, source: 'iana-historical', ambiguous };
  return { iana, utcOffset: given, source: given === nominalOffset ? 'iana-historical' : 'user-offset', ambiguous };
}

/**
 * Validate and normalise a person.
 * Input: { name?, date, time?: BirthTime, utcOffset?, iana?, lat?, lon?, place?, houseSystem? }.
 * `lat` and `lon` come together or not at all. With `iana` and no `utcOffset`, the historical
 * offset is resolved. With neither, UTC is assumed and said so.
 */
export function normalizePerson(input) {
  if (!input || typeof input !== 'object') throw new TypeError('A person needs at least a birth date');
  parseDate(input.date);
  const time = normalizeBirthTime(input.time);
  const hasLat = input.lat != null, hasLon = input.lon != null;
  if (hasLat !== hasLon) throw new RangeError('lat and lon must be given together');
  if (hasLat && (typeof input.lat !== 'number' || Math.abs(input.lat) > 90 || !Number.isFinite(input.lat))) {
    throw new RangeError(`lat must be −90 to 90; got ${JSON.stringify(input.lat)}`);
  }
  if (hasLon && (typeof input.lon !== 'number' || Math.abs(input.lon) > 180 || !Number.isFinite(input.lon))) {
    throw new RangeError(`lon must be −180 to 180; got ${JSON.stringify(input.lon)}`);
  }
  const timezone = resolveTimezone(input, input.date, interval(time));
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : null;
  const place = typeof input.place === 'string' && input.place.trim() ? input.place.trim() : null;
  // Coordinates are kept to 4 decimals (about 11 m) so a share link carries exactly the person computed.
  const r4 = (n) => Math.round(n * 10000) / 10000;
  return Object.freeze({
    name, date: input.date, time,
    utcOffset: timezone.utcOffset, iana: timezone.iana,
    lat: hasLat ? r4(input.lat) : null, lon: hasLon ? r4(input.lon) : null, place,
    timezone: Object.freeze(timezone)
  });
}

// ---------------------------------------------------------------------------------------------
// Natal facts across samples

const key = (shown) => JSON.stringify(shown);

function stableParts(shownList) {
  const first = shownList[0];
  if (first === null || typeof first !== 'object' || Array.isArray(first)) return null;
  const out = {};
  for (const k of Object.keys(first)) {
    const v = JSON.stringify(first[k]);
    if (shownList.every((s) => s && JSON.stringify(s[k]) === v)) out[k] = first[k];
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Compare one fact across samples.
 * @param {Array<{shown: unknown, value: unknown, level?: unknown}|null>} perSample  the fact at each
 *   sample (null = absent there). `shown` is what is compared, `value` adds that sample's finer
 *   detail (a degree), `level` is `shown` plus anything that follows from it alone (a gate's center).
 * @param {number|null} nominal  index of the reported sample, null when the time is unknown
 * @returns {{ sensitivity, value, alternatives?, stable? }}
 *   exact / approximate: value at the nominal sample; alternatives = the other candidates.
 *   unknown: an invariant fact has its value at the level shown; a time-sensitive one has
 *   value null and every candidate in alternatives.
 */
export function compareSamples(perSample, nominal) {
  const present = perSample.filter(Boolean);
  const seen = new Map();
  for (const s of perSample) {
    const k = s ? key(s.shown) : 'absent';
    if (!seen.has(k)) seen.set(k, s ? s.shown : null);
  }
  if (seen.size === 1) {
    // No nominal sample (unknown time): report only the level every sample agrees on, never one
    // sample's finer detail (a degree, a longitude).
    if (!present.length) return { sensitivity: 'invariant', value: null };
    return { sensitivity: 'invariant', value: nominal == null ? (present[0].level ?? present[0].shown) : perSample[nominal].value };
  }
  const out = { sensitivity: 'timeSensitive' };
  if (nominal == null) {
    out.value = null;
    out.alternatives = [...seen.values()];
  } else {
    const nom = perSample[nominal];
    out.value = nom ? nom.value : null;
    const nomKey = nom ? key(nom.shown) : 'absent';
    out.alternatives = [...seen.entries()].filter(([k]) => k !== nomKey).map(([, v]) => v);
  }
  if (present.length === perSample.length) {
    const stable = stableParts(present.map((s) => s.shown));
    if (stable) out.stable = stable;
  }
  return out;
}

/** The weaker of two sensitivities (a Bond fact takes the weaker of the two people). */
export function weaker(a, b) {
  const rank = { invariant: 0, timeSensitive: 1, omitted: 2 };
  return rank[a] >= rank[b] ? a : b;
}

function missingPlaceReason(ctx) {
  const label = typeof ctx.placeLabel === 'string' ? ctx.placeLabel.trim() : '';
  return label ? `no coordinates were given for ${label}` : 'no birth place was given';
}

/**
 * The fixed omission rules, as data. Each returns a reason string when a group of facts
 * must be left out for this person, else null. `ctx` = { certainty, hasPlace, placeLabel?,
 * windowMinutes, risingCandidates, risingInvariant }.
 */
export const OMISSION_RULES = Object.freeze({
  angles(ctx) {
    if (!ctx.hasPlace) return missingPlaceReason(ctx);
    if (ctx.certainty === 'unknown') return 'the birth time is unknown';
    if (ctx.certainty === 'approximate' && ctx.risingCandidates > 2) {
      return `the rising sign has ${ctx.risingCandidates} candidates inside the birth-time window`;
    }
    return null;
  },
  houses(ctx) {
    if (!ctx.hasPlace) return missingPlaceReason(ctx);
    if (ctx.certainty === 'unknown') return 'the birth time is unknown';
    if (ctx.certainty === 'approximate' && !ctx.risingInvariant) return 'the rising sign changes inside the birth-time window';
    return null;
  },
  variable(ctx) {
    return ctx.certainty === 'exact' ? null : 'it needs an exact birth time';
  },
  moonLine(ctx) {
    return ctx.certainty === 'unknown' ? 'the birth time is unknown' : null;
  },
  places(ctx) {
    if (ctx.certainty === 'unknown') return 'the birth time is unknown';
    if (ctx.certainty === 'approximate' && ctx.windowMinutes > PLACES_BAND_MAX_MINUTES) {
      return `the birth-time window is wider than ${PLACES_BAND_MAX_MINUTES} minutes`;
    }
    return null;
  }
});

// ---------------------------------------------------------------------------------------------
// Timing across the three samples

export function datePrecision(spreadDays) {
  return spreadDays <= SPREAD_DAY_MAX ? 'day' : spreadDays <= SPREAD_APPROX_MAX ? 'approx' : 'month';
}

function overlapDays(a, b) {
  const start = a.start > b.start ? a.start : b.start;
  const end = a.end < b.end ? a.end : b.end;
  return start > end ? -1 : daysBetween(start, end);
}

/**
 * Merge the chapter lists of the timing samples into one list.
 * @param {Array<Array<object>>} samples  raw chapters per timing sample: [only] or [start, midpoint, end]
 * @param {{ certainty: string, anglesOmitted: boolean }} ctx
 * A chapter exists only if its arc is present at every sample. start = earliest start, end = latest
 * end, peaks from the midpoint sample. `certain` lists the stretches on which every sample agrees it is active.
 */
export function mergeChapterSamples(samples, ctx) {
  const mid = samples.length === 1 ? samples[0] : samples[1];
  const others = samples.length === 1 ? [] : [samples[0], samples[2]];

  // Passes less than 45 days apart are one chapter, and that gap can open or close as the birth time
  // moves: two chapters at the midpoint may be one at another sample, or the reverse. So chapters
  // are matched as sets. Every other-sample chapter of the same event that overlaps a midpoint chapter
  // belongs with it, and midpoint chapters that share one belong together.
  const overlapping = (ch, list) => list.filter((cand) => cand.editorialId === ch.editorialId && overlapDays(cand, ch) >= 0);
  const groups = [];   // { mids: [], parts: [Set, Set] }
  for (const ch of mid) {
    const parts = others.map((list) => overlapping(ch, list));
    const joined = groups.filter((g) => g.mids[0].editorialId === ch.editorialId && g.parts.some((set, k) => parts[k].some((c) => set.has(c))));
    const group = joined[0] ?? { mids: [], parts: others.map(() => new Set()) };
    if (!joined.length) groups.push(group);
    for (const extra of joined.slice(1)) {          // this chapter links two groups: fold the later into the first
      group.mids.push(...extra.mids);
      extra.parts.forEach((set, k) => set.forEach((c) => group.parts[k].add(c)));
      groups.splice(groups.indexOf(extra), 1);
    }
    group.mids.push(ch);
    parts.forEach((list, k) => list.forEach((c) => group.parts[k].add(c)));
  }

  const byStart = (a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
  const hull = (list) => ({ start: list.reduce((m, c) => (c.start < m ? c.start : m), list[0].start), end: list.reduce((m, c) => (c.end > m ? c.end : m), list[0].end) });
  const intersect = (A, B) => {
    const res = [];
    for (const a of A) for (const b of B) {
      const start = a.start > b.start ? a.start : b.start, end = a.end < b.end ? a.end : b.end;
      if (start <= end) res.push({ start, end });
    }
    return res.sort(byStart);
  };

  const out = [];
  for (const g of groups) {
    const pieces = [g.mids, ...g.parts.map((set) => [...set])];
    if (pieces.some((list) => list.length === 0)) continue;         // not present at every sample
    const hulls = pieces.map(hull);
    const first = [...g.mids].sort(byStart)[0];
    const ch = { ...first, peaks: [...new Set(g.mids.flatMap((m) => m.peaks))].sort() };
    const starts = hulls.map((h) => h.start).sort();
    const ends = hulls.map((h) => h.end).sort();
    const spread = Math.max(daysBetween(starts[0], starts[starts.length - 1]), daysBetween(ends[0], ends[ends.length - 1]));
    // Certain: every stretch on which all samples have the chapter active. Between two passes that
    // only some samples join, nothing is claimed.
    const certain = pieces.map((list) => list.map((c) => ({ start: c.start, end: c.end }))).reduce(intersect);

    if (ch.point === 'moon') {
      if (ctx.certainty === 'unknown') continue;
      if (ctx.certainty === 'approximate' && spread > SPREAD_APPROX_MAX) continue;
    }
    if (ch.point === 'ascendant' || ch.point === 'midheaven') {
      if (ctx.anglesOmitted || spread > SPREAD_APPROX_MAX) continue;
    }
    if (ch.kind === 'period' && spread > SPREAD_APPROX_MAX) continue;

    const precision = datePrecision(spread);
    out.push({
      ...ch,
      start: starts[0],
      end: ends[ends.length - 1],
      peaks: precision === 'month' ? [] : ch.peaks,
      datePrecision: precision,
      dateSpreadDays: spread,
      sensitivity: spread <= SPREAD_DAY_MAX ? 'invariant' : 'timeSensitive',
      // empty when the samples never all agree the chapter is active on one day
      certain
    });
  }
  return unionOverlapping(out);
}

/**
 * Last guard: chapters of one event whose final windows overlap are one chapter. The set matching
 * above already joins them in every case found; this keeps chapter ids unique whatever the samples do.
 */
function unionOverlapping(list) {
  const groups = new Map();
  for (const c of list) {
    if (!groups.has(c.editorialId)) groups.set(c.editorialId, []);
    groups.get(c.editorialId).push(c);
  }
  const out = [];
  for (const group of groups.values()) {
    group.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.end < b.end ? -1 : 1));
    let cur = null;
    for (const c of group) {
      if (cur && c.start <= cur.end) {
        const spread = Math.max(cur.dateSpreadDays, c.dateSpreadDays);
        const precision = datePrecision(spread);
        // Each part was certain over its own stretches; the joined chapter keeps them all.
        const certain = [];
        for (const s of [...cur.certain, ...c.certain].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0))) {
          const last = certain[certain.length - 1];
          if (last && s.start <= last.end) { if (s.end > last.end) last.end = s.end; } else certain.push({ ...s });
        }
        cur = {
          ...cur,
          end: c.end > cur.end ? c.end : cur.end,
          peaks: precision === 'month' ? [] : [...new Set([...cur.peaks, ...c.peaks])].sort(),
          datePrecision: precision, dateSpreadDays: spread,
          sensitivity: spread <= SPREAD_DAY_MAX ? 'invariant' : 'timeSensitive',
          certain
        };
      } else {
        if (cur) out.push(cur);
        cur = c;
      }
    }
    if (cur) out.push(cur);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The Uncertainty block

/**
 * A fact's birth-time sensitivity in plain words, for the person reading the export.
 * The JSON keeps `sensitivity: 'invariant' | 'timeSensitive'`; prose says what that means for this
 * birth time. With an exact time, `timeSensitive` means only that the placement sits near a boundary.
 * @param {'invariant'|'timeSensitive'|'omitted'} sensitivity
 * @param {'exact'|'approximate'|'unknown'} certainty
 */
export function sensitivityWords(sensitivity, certainty) {
  if (sensitivity === 'omitted') return 'left out';
  if (certainty === 'exact') return sensitivity === 'timeSensitive' ? 'near boundary (±15m)' : 'exact';
  if (certainty === 'approximate') return sensitivity === 'timeSensitive' ? 'varies within birth window' : 'holds across birth window';
  return sensitivity === 'timeSensitive' ? 'varies by time of day' : 'holds all day';
}

/**
 * @param {object} person  normalised
 * @param {object} plan    samplePlan()
 * @param {{ invariant: number, timeSensitive: number }} counts
 * @param {Array<{ ids: string[], what: string, reason: string, count?: number }>} omissions
 *   `ids` are fact ids or id prefixes ('natal.places' covers every line); `count` is the number of
 *   facts the entry stands for when that is not ids.length
 * @param {string[]} [extraNotes]
 */
export function buildUncertainty(person, plan, counts, omissions, extraNotes = [], { withBirth = true } = {}) {
  const { time, timezone } = person;
  // withBirth: false is the block for an envelope that must carry no birth detail: the same
  // certainty, counts and omissions, with no clock time, window, zone or offset in any field.
  const zoneName = withBirth ? timezone.iana : "the birth place's time zone";
  const omitted = omissions.flatMap((o) => o.ids);
  const notes = [];
  const exactLead = withBirth
    ? `Birth time ${time.time} is recorded as exact, so all placements below are calculated for that minute.`
    : 'The birth time is recorded as exact, so all placements below are calculated for that minute.';
  if (time.certainty === 'exact') {
    const n = counts.timeSensitive;
    notes.push(n > 0
      ? `${exactLead} (${n} ${n === 1 ? 'placement sits' : 'placements sit'} close to a boundary: ${n === 1 ? 'it' : 'they'} would shift only if the recorded clock time were off by 15 minutes, and ${n === 1 ? 'it is' : 'are'} marked 'near boundary'.)`
      : `${exactLead} Nothing shown would shift even if the clock time were 15 minutes off.`);
  } else if (time.certainty === 'approximate') {
    notes.push(`${withBirth ? `Birth time is approximate: ${time.window.start} to ${time.window.end}. Values are for the midpoint, ${formatTime(plan.interval.nominal)}` : 'The birth time is approximate. Values are for the middle of the window given'}; ${counts.timeSensitive} ${counts.timeSensitive === 1 ? 'fact changes' : 'facts change'} inside the window and ${counts.timeSensitive === 1 ? 'is' : 'are'} marked time-sensitive with the other candidates.`);
  } else {
    notes.push('The birth time is unknown. Nothing here assumes noon: a fact that holds for the whole day is given, a fact that changes during the day lists every candidate, and the rest are left out.');
  }
  const placeReason = !withBirth && person.place ? `no coordinates were given for ${person.place}` : null;
  for (const o of omissions) {
    const reason = placeReason && o.reason === placeReason ? 'no coordinates were given for the birth place' : o.reason;
    notes.push(`${o.what} left out: ${reason}.`);
  }
  if (timezone.source === 'assumed-utc') notes.push('No time zone was given, so UTC was assumed. Add the birth place to fix this.');
  if (timezone.source === 'user-offset' && timezone.iana) notes.push(`The UTC offset was set by hand and differs from the historical offset for ${zoneName}.`);
  if (timezone.ambiguous) notes.push(`The UTC offset is ambiguous for this time in ${zoneName}: the clocks changed. Check the offset.`);
  notes.push(...extraNotes);

  // One line for prompt cards, where the full notes would not fit.
  const left = omissions.map((o) => o.short).filter(Boolean);
  // It never states the time itself: a card carries derived placements, not birth data.
  let brief = time.certainty === 'exact'
    ? (counts.timeSensitive > 0
      ? `Birth time recorded as exact; ${counts.timeSensitive} near a boundary.`
      : 'Birth time recorded as exact.')
    : time.certainty === 'approximate'
      ? `Birth time approximate; values for the window's middle; ${counts.timeSensitive} ${counts.timeSensitive === 1 ? 'varies' : 'vary'} within it.`
      : 'Birth time unknown; noon is not assumed.';
  if (left.length) brief += ` Left out (unknown, do not estimate): ${left.join(', ')}.`;
  if (timezone.source === 'assumed-utc') brief += ' UTC assumed.';
  if (timezone.ambiguous) brief += ' UTC offset ambiguous.';
  return {
    birthTime: {
      certainty: time.certainty,
      nominal: !withBirth || plan.interval.nominal == null ? null : formatTime(plan.interval.nominal),
      window: withBirth && time.certainty === 'approximate' ? { start: time.window.start, end: time.window.end } : null,
      // The number of samples and their spacing give the length of the window away.
      samples: withBirth ? plan.natal.length : null,
      stepMinutes: withBirth ? plan.stepMinutes : null
    },
    timezone: { iana: withBirth ? timezone.iana : null, utcOffset: withBirth ? timezone.utcOffset : null, source: timezone.source, ambiguous: timezone.ambiguous },
    counts: {
      invariant: counts.invariant, timeSensitive: counts.timeSensitive,
      omitted: omissions.reduce((n, o) => n + (o.count ?? o.ids.length), 0)
    },
    omitted,
    notes,
    brief
  };
}
