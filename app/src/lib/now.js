/**
 * Now (`/timing`, the returning home): today's sky in one line, what is active for you across
 * Astrology, Human Design and Gene Keys, and what changed since your last visit.
 *
 * Pure and DOM-free. The last-visit snapshot lives only in this browser's localStorage, keyed by
 * a hash of the birth data; it holds item ids, short labels and dates, never notes, and is never
 * sent anywhere.
 */

import { ZODIAC_SIGNS, isCertainlyActive, scoreOn, limits } from '@natal/contract';

const NAMES = Object.freeze({
  sun: 'Sun', earth: 'Earth', moon: 'Moon', northNode: 'North Node', southNode: 'South Node',
  mercury: 'Mercury', venus: 'Venus', mars: 'Mars', jupiter: 'Jupiter', saturn: 'Saturn',
  uranus: 'Uranus', neptune: 'Neptune', pluto: 'Pluto'
});
const bodyName = (b) => NAMES[b] || b;


/** Tropical sign of an ecliptic longitude. */
export function signOf(longitude) {
  if (!Number.isFinite(longitude)) return null;
  const i = Math.floor((((longitude % 360) + 360) % 360) / 30);
  return ZODIAC_SIGNS[i];
}

/**
 * Today's sky in one line, from the same 12:00 UTC sky every lens reads:
 * 'Sun in Capricorn · Moon in Leo · Sun in Gate 38.2, Earth in Gate 39.2'.
 */
export function skyLine(sky) {
  const parts = [];
  for (const b of ['sun', 'moon']) {
    const s = signOf(sky?.[b]?.longitude);
    if (s) parts.push(`${bodyName(b)} in ${s}`);
  }
  const gates = ['sun', 'earth'].filter((b) => sky?.[b]?.keyLine).map((b) => `${bodyName(b)} in Gate ${sky[b].keyLine}`);
  if (gates.length) parts.push(gates.join(', '));
  return parts.join(' · ');
}

/**
 * What is active for you on `date`, in three systems. Each item: { id, system, label, phase?, peaks? }.
 * - Astrology: the Western chapters Right Now counts (certainly active, score at or above the
 *   chapter threshold), strongest first. None of them is the Quiet Sky.
 * - Human Design: channels the sky completes with one of your gates. The Moon is left out: it
 *   changes gate about every ten hours, too often to call a change in your chart.
 * - Gene Keys: the Sun or Earth on one of your sphere keys.
 */
export function activeItems({ chapters = [], date = null, headlineOf = (c) => c.id, hdReport = null, gkHits = [] } = {}) {
  const items = [];
  const western = date
    ? chapters
      .filter((ch) => ch?.kind !== 'period' && isCertainlyActive(ch, date))
      .map((ch) => ({ ch, score: scoreOn(ch, date) }))
      .filter((x) => x.score >= limits.CHAPTER_THRESHOLD)
      .sort((a, b) => b.score - a.score || (a.ch.id < b.ch.id ? -1 : 1))
    : [];
  for (const { ch } of western) {
    items.push({ id: ch.id, system: 'astrology', label: headlineOf(ch), phase: ch.phase, peaks: ch.peaks || [] });
  }
  for (const c of hdReport?.personal || []) {
    const bodies = (c.bodies || []).filter((b) => b !== 'moon');
    if (!bodies.length) continue;
    items.push({
      id: `hd:channel:${c.gates.join('-')}`,
      system: 'hd',
      label: `Channel ${c.gates.join('–')} ${c.name}: your Gate ${c.natalGate}, with ${bodies.map(bodyName).join(' and ')} in Gate ${c.transitGate}`
    });
  }
  const seen = new Set();
  for (const r of gkHits || []) {
    if (r.kind !== 'key' || (r.body !== 'sun' && r.body !== 'earth')) continue;
    const id = `gk:${r.slug}:${r.key}`;
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({ id, system: 'gene-keys', label: `${bodyName(r.body)} on Key ${r.key}, your ${r.sphereName}` });
  }
  return items;
}

/** The Vedic period as a snapshot item (folded: it counts as a change, never as "active"). */
export function vedicItem(era, title) {
  const m = era?.mahadasha?.lord;
  if (!m) return null;
  const a = era?.antardasha?.lord;
  return { id: `dasha:${m}${a ? `.${a}` : ''}`, system: 'vedic', label: title(era) };
}

/** A short, stable, non-reversible key for a birth (no birth data is written as the key). */
export function visitKey(person, houseSystem = '') {
  const t = person?.time || {};
  const raw = [person?.date, t.time || t.certainty || '', t.window?.start || '', t.window?.end || '', person?.lat, person?.lon, person?.iana || '', houseSystem || ''].join('|');
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `obc_now_visit_v1_${h.toString(36)}`;
}

const snap = (items) => items.map(({ id, system, label }) => ({ id, system, label }));

function validSnapshot(s) {
  if (!s || typeof s !== 'object' || typeof s.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s.date) || !Array.isArray(s.items)) return null;
  // An item from an older format or a hand edit is dropped, never trusted
  const items = s.items.filter((i) => i && typeof i.id === 'string' && typeof i.label === 'string');
  return { ...s, items };
}

/**
 * Compare today's items with the last visit before today.
 * The stored record is { date, items, prior: { date, items } | null }: `prior` keeps the visit
 * before today, so coming back twice in a day still shows what changed since the day before.
 * Returns { visit: { kind: 'first' | 'same' | 'changed', since, changes }, record } where
 * `record` is what to store now. A change is { kind: 'began' | 'peaked' | 'ended' | 'eased', id, system, label, date? }:
 * an item that left the list is 'ended' when `isOver(id)` says so (by default always), else
 * 'eased' (a chapter still running, below what counts as active).
 */
export function compareVisit(stored, items, todayIso, isOver = () => true) {
  const s = validSnapshot(stored);
  let prior = null;
  if (s && s.date < todayIso) prior = { date: s.date, items: s.items };
  else if (s && s.date === todayIso) prior = validSnapshot(s.prior);
  // A stored date after today (a pinned demo date, a clock change) is not a past visit.
  const record = { date: todayIso, items: snap(items), prior };
  if (!prior) return { visit: { kind: 'first', since: null, changes: [] }, record };

  const before = new Map(prior.items.map((i) => [i.id, i]));
  const now = new Map(items.map((i) => [i.id, i]));
  const changes = [];
  for (const i of items) {
    const peak = (i.peaks || []).filter((d) => d > prior.date && d <= todayIso).pop();
    // A chapter that began and peaked in the gap is told once, by its peak.
    if (peak) changes.push({ kind: 'peaked', id: i.id, system: i.system, label: i.label, date: peak });
    else if (!before.has(i.id)) changes.push({ kind: 'began', id: i.id, system: i.system, label: i.label });
  }
  for (const i of prior.items) {
    if (!now.has(i.id)) changes.push({ kind: isOver(i.id) ? 'ended' : 'eased', id: i.id, system: i.system, label: i.label });
  }
  return { visit: { kind: changes.length ? 'changed' : 'same', since: prior.date, changes }, record };
}

/** Read and write the snapshot; storage failures (private mode, quota) leave Now as a first visit. */
export function readVisit(key, storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function writeVisit(key, record, storage = globalThis.localStorage) {
  try { storage?.setItem(key, JSON.stringify(record)); } catch {}
}

/** One question to sit with: the first active Astrology item whose note carries a question, else null. */
export function pickQuestion(items, questionOf) {
  for (const i of items) {
    if (i.system !== 'astrology') continue;
    const q = questionOf(i.id);
    if (typeof q === 'string' && q.trim()) return { id: i.id, label: i.label, question: q.trim() };
  }
  return null;
}
