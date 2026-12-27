// Canonical share URLs. The birth rides in the query, in Open HD's parameter
// names so links keep one shape:
//   d date · t time · tz UTC offset · n name · place · lat · lon · iana · tu=1 (time unknown)
// natal adds:
//   tc=exact|approx|unknown · tw=HH:MM-HH:MM (the window) · frame=<ayanamsa id> (sidereal comparison)
//   neutral=1 (no names) · private=1 (no birth details at all; only the derived person ref `p`)
// A Bond uses the same names with `a.` and `b.` prefixes, plus ctx= (left out of a private link).
// Adding `.json` or `.md` to the path gives the machine-readable form of the same link.
//
// Encoding is canonical: fixed parameter order, so one request has one URL. Decoding ignores
// unknown parameters (`labels` among them).

import { AYANAMSA_IDS } from './engine.js';
import { normalizeBirthTime } from './uncertainty.js';
import { DETAIL_LEVELS } from './limits.js';

/** The address links get when a caller gives none. Every page and route passes its own. */
export const ORIGIN = 'https://natal.unforced.dev';
export const ROUTES = Object.freeze(['chart', 'timing', 'bond']);
export const EXTENSIONS = Object.freeze(['', 'json', 'md']);
export const BOND_CONTEXTS = Object.freeze(['romantic', 'friend', 'family', 'cofounder']);

const BIRTH_KEYS = ['d', 't', 'tz', 'n', 'place', 'lat', 'lon', 'iana', 'tu', 'tc', 'tw'];
const REF_RE = /^p_[a-z2-7]{12}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const enc = (v) => encodeURIComponent(String(v));
const num = (n) => String(Math.round(n * 10000) / 10000);

function personParams(person, { neutral }) {
  const out = [['d', person.date]];
  const time = normalizeBirthTime(person.time);
  if (time.certainty === 'exact') out.push(['t', time.time]);
  // An offset that was only assumed (no zone given) is not written: the link must not turn it into a stated one.
  if (person.utcOffset != null && person.timezone?.source !== 'assumed-utc') out.push(['tz', num(person.utcOffset)]);
  if (!neutral && person.name) out.push(['n', person.name]);
  if (person.place) out.push(['place', person.place]);
  if (person.lat != null && person.lon != null) out.push(['lat', num(person.lat)], ['lon', num(person.lon)]);
  if (person.iana) out.push(['iana', person.iana]);
  if (time.certainty === 'unknown') out.push(['tu', '1'], ['tc', 'unknown']);
  if (time.certainty === 'approximate') out.push(['tc', 'approx'], ['tw', `${time.window.start}-${time.window.end}`]);
  return out;
}

/**
 * Build a share URL.
 * @param {object} o
 *   route    'chart' | 'timing' | 'bond'
 *   ext      '' | 'json' | 'md'
 *   person   a person (chart, timing); or `a` and `b` (bond)
 *   ref      'p_…' (or `refA`, `refB`): required when private, since no birth is carried
 *   context  bond context
 *   frame    ayanamsa id of the sidereal comparison
 *   neutral  drop names
 *   private  drop every birth detail; the link then opens only where the person is already saved
 *   detail, from, to, cursor   passed through for .json / .md
 *   interpretations  true/1: add `interpretations=1` (the grounded tradition notes in the export);
 *            false/0: `interpretations=0`; left out by default. Read by the export route, not by
 *            decodeShareUrl, so existing links decode as before.
 *   origin   the site's address (default ORIGIN); '' gives a path-only URL
 */
export function encodeShareUrl(o) {
  const { route, ext = '', origin = ORIGIN } = o;
  if (!ROUTES.includes(route)) throw new RangeError(`Unknown route ${JSON.stringify(route)}`);
  if (!EXTENSIONS.includes(ext)) throw new RangeError(`Unknown extension ${JSON.stringify(ext)}`);
  const params = [];
  const one = (prefix, person, ref) => {
    if (o.private) {
      if (!REF_RE.test(ref ?? '')) throw new RangeError('A private link needs the person ref (p_…); it carries no birth details');
      params.push([`${prefix}p`, ref]);
    } else {
      if (!person) throw new TypeError('A share link needs a person');
      for (const [k, v] of personParams(person, { neutral: !!o.neutral })) params.push([`${prefix}${k}`, v]);
    }
  };
  if (route === 'bond') {
    one('a.', o.a, o.refA);
    one('b.', o.b, o.refB);
    const ctx = o.context ?? 'friend';
    if (!BOND_CONTEXTS.includes(ctx)) throw new RangeError(`Unknown bond context ${JSON.stringify(ctx)}`);
    // A private link does not say how the two are related.
    if (!o.private) params.push(['ctx', ctx]);
  } else {
    one('', o.person, o.ref);
  }
  if (o.frame != null) {
    if (!AYANAMSA_IDS.includes(o.frame)) throw new RangeError(`Unknown frame ${JSON.stringify(o.frame)}`);
    params.push(['frame', o.frame]);
  }
  if (o.neutral) params.push(['neutral', '1']);
  if (o.private) params.push(['private', '1']);
  if (o.detail != null && o.detail !== 'summary') {
    if (!DETAIL_LEVELS.includes(o.detail)) throw new RangeError(`Unknown detail ${JSON.stringify(o.detail)}`);
    params.push(['detail', o.detail]);
  }
  for (const k of ['from', 'to']) {
    if (o[k] != null) {
      if (!DATE_RE.test(o[k])) throw new RangeError(`${k} must be YYYY-MM-DD`);
      params.push([k, o[k]]);
    }
  }
  if (o.cursor != null) params.push(['cursor', o.cursor]);
  if (o.interpretations != null) params.push(['interpretations', o.interpretations === true || o.interpretations === 1 || o.interpretations === '1' ? '1' : '0']);
  const query = params.map(([k, v]) => `${k}=${enc(v)}`).join('&');
  return `${origin}/${route}${ext ? '.' + ext : ''}${query ? '?' + query : ''}`;
}

/**
 * True when a query asks for privacy: `private` in any case, bare or with any value but `0` or
 * `false`. A repeated or oddly spelled flag must not fail open and publish the birth details the
 * sender meant to hide.
 * @param {Iterable<[string, string]>} params  key and value pairs, such as a URLSearchParams
 */
export function anyPrivateFlag(params) {
  return [...params].some(([k, v]) => isPrivateKey(k) && !['0', 'false'].includes(v.trim().toLowerCase()));
}

/** Is this query parameter name the `private` flag, whatever its case? */
export function isPrivateKey(key) {
  return key.trim().toLowerCase() === 'private';
}

function* queryPairs(query, { keepBroken = false } = {}) {
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const i = pair.indexOf('=');
    const rawKey = i < 0 ? pair : pair.slice(0, i);
    const rawVal = i < 0 ? '' : pair.slice(i + 1);
    let k, v;
    try {
      k = decodeURIComponent(rawKey.replace(/\+/g, ' '));
      v = decodeURIComponent(rawVal.replace(/\+/g, ' '));
    } catch {
      if (!keepBroken) continue; // a malformed escape is dropped, not guessed
      [k, v] = [rawKey, rawVal];
    }
    yield [k, v];
  }
}

function parseQuery(query) {
  const map = new Map();
  for (const [k, v] of queryPairs(query)) if (!map.has(k)) map.set(k, v);   // first wins
  return map;
}

function personFrom(q, prefix) {
  const get = (k) => q.get(prefix + k);
  const date = get('d');
  if (!date) return null;
  if (!DATE_RE.test(date)) throw new RangeError(`${prefix}d must be YYYY-MM-DD`);
  const tc = get('tc');
  let time;
  if (tc === 'unknown' || (tc == null && get('tu') === '1')) time = { certainty: 'unknown' };
  else if (tc === 'approx') {
    const m = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(get('tw') ?? '');
    if (!m) throw new RangeError(`${prefix}tw must be HH:MM-HH:MM when tc=approx`);
    time = { certainty: 'approximate', window: { start: m[1], end: m[2] } };
  } else if (tc === 'exact' && !get('t')) {
    throw new RangeError(`${prefix}tc=exact needs ${prefix}t`);
  } else if (tc == null || tc === 'exact') {
    time = get('t') ? { certainty: 'exact', time: get('t') } : { certainty: 'unknown' };
  } else {
    throw new RangeError(`${prefix}tc must be exact, approx or unknown`);
  }
  time = normalizeBirthTime(time);
  const person = { date, time };
  const number = (k) => {
    const raw = get(k);
    if (raw == null || raw.trim() === '') return undefined;
    // A decimal number. Number() alone would also take ' ' (as 0), '0x10' and '0b11'. An unencoded
    // '+' arrives as a space, so surrounding spaces are allowed.
    const text = raw.trim();
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) throw new RangeError(`${prefix}${k} must be a number`);
    const n = Number(text);
    return n;
  };
  const tz = number('tz'), lat = number('lat'), lon = number('lon');
  if (tz !== undefined) person.utcOffset = tz;
  if (lat !== undefined && lon !== undefined) { person.lat = lat; person.lon = lon; }
  if (get('n')) person.name = get('n');
  if (get('place')) person.place = get('place');
  if (get('iana')) person.iana = get('iana');
  return person;
}

/**
 * Read a share URL (absolute, or path and query).
 * @returns {{ route, ext, private, neutral, frame, detail, from, to, cursor,
 *             person?, ref?, a?, b?, refA?, refB?, context? }}
 * With private=1 no birth detail is returned even if the URL carries some, and `context` is null
 * unless the link states one.
 */
export function decodeShareUrl(url) {
  const m = /^(?:[a-z][a-z0-9+.-]*:\/\/[^/?#]*)?\/(chart|timing|bond)(?:\.(json|md))?(?:\?([^#]*))?(?:#.*)?$/i.exec(String(url));
  if (!m) throw new RangeError(`Not a natal share URL: ${JSON.stringify(url)}`);
  const route = m[1].toLowerCase(), ext = (m[2] ?? '').toLowerCase();
  const q = parseQuery(m[3] ?? '');
  const isPrivate = anyPrivateFlag(queryPairs(m[3] ?? '', { keepBroken: true }));
  const out = { route, ext, private: isPrivate, neutral: q.get('neutral') === '1', frame: null, detail: 'summary', from: null, to: null, cursor: null };

  const frame = q.get('frame');
  if (frame != null && frame !== '') {
    if (!AYANAMSA_IDS.includes(frame)) throw new RangeError(`Unknown frame ${JSON.stringify(frame)}`);
    out.frame = frame;
  }
  const detail = q.get('detail');
  if (detail != null && detail !== '') {
    if (!DETAIL_LEVELS.includes(detail)) throw new RangeError(`Unknown detail ${JSON.stringify(detail)}`);
    out.detail = detail;
  }
  for (const k of ['from', 'to']) {
    const v = q.get(k);
    if (v != null && v !== '') {
      if (!DATE_RE.test(v)) throw new RangeError(`${k} must be YYYY-MM-DD`);
      out[k] = v;
    }
  }
  if (q.get('cursor')) out.cursor = q.get('cursor');

  const side = (prefix) => {
    const ref = q.get(`${prefix}p`);
    if (ref != null && !REF_RE.test(ref)) throw new RangeError(`${prefix}p is not a person ref`);
    const person = isPrivate ? null : personFrom(q, prefix);
    if (person && out.neutral) delete person.name;
    return { person, ref: ref ?? null };
  };
  if (route === 'bond') {
    const a = side('a.'), b = side('b.');
    out.a = a.person; out.b = b.person; out.refA = a.ref; out.refB = b.ref;
    const ctx = q.get('ctx') ?? (isPrivate ? null : 'friend');
    if (ctx != null && !BOND_CONTEXTS.includes(ctx)) throw new RangeError(`Unknown bond context ${JSON.stringify(ctx)}`);
    out.context = ctx;
  } else {
    const s = side('');
    out.person = s.person; out.ref = s.ref;
  }
  return out;
}

/** True when a query string still carries any birth detail. Used to prove redaction. */
export function carriesBirthDetails(url) {
  const q = parseQuery((String(url).split('?')[1] ?? '').split('#')[0]);
  for (const k of q.keys()) {
    const bare = k.replace(/^[ab]\./, '');
    if (BIRTH_KEYS.includes(bare)) return true;
  }
  return false;
}
