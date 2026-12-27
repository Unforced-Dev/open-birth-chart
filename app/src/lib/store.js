/**
 * Local-first state store (`localStorage`) + optional signed-in Worker sync.
 *
 * Manages:
 * - activePerson & savedPeople (unlimited local; up to 100 synced via /api/sync)
 * - notes (`obc_notes` shape; local-first + sync via /api/notes when entitled)
 * - prefs (`obc_preferences` shape; local + sync via /api/preferences)
 * - account / entitlements (`/api/me`, fallback to `entitlementsFor(null, ...)`)
 * - whose data this browser holds: another account's is set aside, never uploaded
 * - demoDate / clock override so sample Quiet Sky charts work predictably
 */

import { BOND_CONTEXTS, entitlementsFor, limits, normalizePerson, subjectRef } from '@natal/contract';
import { refreshStagingFromHealth } from './corpus.js';
import { PINNED_CITY_CAP, addPinnedCity } from './places.js';
import { defaultSystemForHost } from './systems.js';

const KEY_PEOPLE = 'obc_people_v1';
const KEY_ACTIVE = 'obc_active_person_id_v1';
const KEY_NOTES = 'obc_notes_v1';
const KEY_PREFS = 'obc_prefs_v1';
const KEY_NEW_NOTES_OFF = 'obc_new_notes_off_unsaved_v1';
const KEY_UNANSWERED = 'obc_unanswered_saves_v1';
const KEY_SYNC_CURSOR = 'obc_sync_cursor_v1';
const KEY_ACCOUNT = 'obc_account_v1';           // whose data this browser holds: { id, joined, out }
const KEY_GUEST_IDS = 'obc_signed_out_ids_v1';  // people and notes added here since that account signed out
const KEY_SET_ASIDE = 'obc_set_aside_v1';       // other accounts' data, by account id: { people, notes }
const KEY_LAST_SYSTEM = 'obc_last_system_v1';
const KEY_LAST_ACTIVE_SYSTEM = 'obc_last_active_system_v1';
const ACTIVE_SYSTEMS = new Set(['tropical', 'hd', 'gk', 'places', 'vedic', 'compare']);
const KEY_PINNED_CITIES = 'obc_pinned_cities_v1';
export const KEY_OHD_MIGRATED = 'obc_ohd_migrated_v1';
const LEGACY_OHD_PROFILES_KEY = 'natalengine_profiles';
const LEGACY_OHD_LAST_ID_KEY = 'ohd-last-person-id';
const LEGACY_OHD_AI_ACCESS_KEY = 'ohd-ai-access';
const VALID_SYSTEM_SLUGS = new Set(['compare', 'human-design', 'astrology', 'vedic', 'astrocartography', 'gene-keys']);

function normalizeStoredSystem(slug) {
  if (slug === 'hexagrams') return 'gene-keys';
  return slug;
}

export const DEFAULT_PREFS = Object.freeze({
  houseSystem: 'whole-sign',
  vedicAyanamsa: 'lahiri',
  hdCompare: null,
  gkDisplay: 'numbers',
  newNotesVisibleToAi: false,
  promptCardNames: 'first-name',
  vedicStyle: 'south'
});

export const SAMPLE_CHARTS = Object.freeze([
  {
    id: 'sample-exact-tromso',
    tag: 'Exact time · active chapter',
    subtitle: 'Dec 21, 1985 · 10:15 · Tromsø',
    demoNow: '2026-12-16T09:00:00Z',
    person: {
      id: 'sample-exact-tromso',
      name: 'Ingrid Solheim',
      date: '1985-12-21',
      time: { certainty: 'exact', time: '10:15' },
      iana: 'Europe/Oslo',
      lat: 69.6492,
      lon: 18.9553,
      place: 'Tromsø, Norway',
      relationship: 'friend'
    }
  },
  {
    id: 'sample-quiet-nyc',
    tag: 'Quiet Sky demo date',
    subtitle: 'Jun 15, 1990 · 14:30 · New York',
    demoNow: '2026-12-16T09:00:00Z',
    person: {
      id: 'sample-quiet-nyc',
      name: 'Ada Lindqvist',
      date: '1990-06-15',
      time: { certainty: 'exact', time: '14:30' },
      iana: 'America/New_York',
      lat: 40.7128,
      lon: -74.006,
      place: 'New York, United States',
      relationship: 'friend',
      isSelf: false
    }
  },
  {
    id: 'sample-unknown-mumbai',
    tag: 'Unknown birth time',
    subtitle: 'Nov 5, 1975 · Time unknown · Mumbai',
    demoNow: '2026-12-16T09:00:00Z',
    person: {
      id: 'sample-unknown-mumbai',
      name: 'Sam Deshmukh',
      date: '1975-11-05',
      time: { certainty: 'unknown' },
      iana: 'Asia/Kolkata',
      lat: 19.076,
      lon: 72.8777,
      place: 'Mumbai, India',
      relationship: 'family',
      isSelf: false
    }
  }
]);

function readItem(key, storage = globalThis.localStorage) {
  try {
    return storage?.getItem?.(key) ?? null;
  } catch {
    return null;
  }
}

function readJson(key, fallback, storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJson(key, value, storage = globalThis.localStorage) {
  try {
    storage?.setItem?.(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function removeItem(key, storage = globalThis.localStorage) {
  try { storage?.removeItem?.(key); } catch {}
}

export function makeId(prefix = 'id') {
  if (crypto?.randomUUID) return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  return `${prefix}_${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
}

function finiteOrNull(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function nonEmptyStringOrNull(v) {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function parseLegacyOhdTime(rawTime, timeUnknown) {
  if (timeUnknown) return { certainty: 'unknown' };
  if (typeof rawTime !== 'string' || !rawTime.trim()) return { certainty: 'unknown' };
  const trimmed = rawTime.trim();
  const oneDigit = /^(\d):([0-5]\d)$/.exec(trimmed);
  const normalized = oneDigit ? `0${oneDigit[1]}:${oneDigit[2]}` : trimmed;
  if (/^([01]\d|2[0-3]):([0-5]\d)$/.test(normalized)) {
    return { certainty: 'exact', time: normalized };
  }
  return { certainty: 'unknown' };
}

function personFingerprint(record) {
  try {
    const normalized = normalizePerson(toContractPerson(record));
    const ref = subjectRef(normalized);
    const nameKey = String(record.name || '').trim().toLowerCase();
    return `${ref}|${nameKey}`;
  } catch {
    return null;
  }
}

/**
 * One-time, idempotent localStorage importer for legacy Open Human Design
 * profiles (`natalengine_profiles`, `ohd-last-person-id`, `ohd-ai-access`).
 *
 * - Runs at most once per browser (gated by `obc_ohd_migrated_v1` sentinel).
 * - Deduplicates cleanly against any already-saved `obc_people_v1` entries.
 * - Sets `obc_active_person_id_v1` only if currently empty.
 * - NEVER deletes or mutates legacy `natalengine_profiles` / `ohd-*` keys
 *   so rolling back to OHD remains 100% lossless.
 */
export function migrateOhdLocalStorage(storage = globalThis.localStorage) {
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') {
    return { skipped: true, reason: 'no-storage', imported: 0, activePersonId: null };
  }
  try {
    if (storage.getItem(KEY_OHD_MIGRATED)) {
      return { skipped: true, reason: 'already-migrated', imported: 0, activePersonId: readItem(KEY_ACTIVE, storage) };
    }
    const rawProfiles = storage.getItem(LEGACY_OHD_PROFILES_KEY);
    if (!rawProfiles) {
      return { skipped: true, reason: 'no-legacy-profiles', imported: 0, activePersonId: readItem(KEY_ACTIVE, storage) };
    }

    let legacyProfiles;
    try {
      legacyProfiles = JSON.parse(rawProfiles);
    } catch {
      storage.setItem(KEY_OHD_MIGRATED, '1');
      return { skipped: false, imported: 0, activePersonId: readItem(KEY_ACTIVE, storage) };
    }
    if (!Array.isArray(legacyProfiles)) {
      storage.setItem(KEY_OHD_MIGRATED, '1');
      return { skipped: false, imported: 0, activePersonId: readItem(KEY_ACTIVE, storage) };
    }

    const ohdLastId = nonEmptyStringOrNull(storage.getItem(LEGACY_OHD_LAST_ID_KEY));
    const rawAiAccess = readJson(LEGACY_OHD_AI_ACCESS_KEY, {}, storage);
    const aiAccessMap = rawAiAccess && typeof rawAiAccess === 'object' && !Array.isArray(rawAiAccess) ? rawAiAccess : {};

    const rawExisting = readJson(KEY_PEOPLE, [], storage);
    const existingPeople = Array.isArray(rawExisting) ? rawExisting : [];
    const existingIds = new Set(existingPeople.map((p) => p?.id).filter(Boolean));
    const existingFingerprints = new Set();
    let hasSelf = false;
    for (const p of existingPeople) {
      if (!p || p.deletedAt) continue;
      if (p.isSelf) hasSelf = true;
      const fp = personFingerprint(p);
      if (fp) existingFingerprints.add(fp);
    }

    const now = new Date().toISOString();
    const imported = [];
    for (const raw of legacyProfiles) {
      if (!raw || typeof raw !== 'object') continue;
      const date = nonEmptyStringOrNull(raw.birthDate || raw.date);
      if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;

      const id = nonEmptyStringOrNull(raw.id) || makeId('per');
      if (existingIds.has(id)) continue;

      const loc = raw.location && typeof raw.location === 'object' ? raw.location : {};
      const lat = finiteOrNull(loc.lat) ?? finiteOrNull(raw.lat);
      const lon = finiteOrNull(loc.lon) ?? finiteOrNull(raw.lon);
      const utcOffset = finiteOrNull(loc.timezone) ?? finiteOrNull(raw.timezone) ?? finiteOrNull(raw.utcOffset);
      const iana = nonEmptyStringOrNull(loc.iana) || nonEmptyStringOrNull(raw.iana);
      const place = nonEmptyStringOrNull(loc.name) || nonEmptyStringOrNull(loc.city)
        || nonEmptyStringOrNull(raw.city) || nonEmptyStringOrNull(raw.place);

      const candidate = {
        id,
        name: nonEmptyStringOrNull(raw.name) || 'Unnamed',
        date,
        time: parseLegacyOhdTime(raw.birthTime, Boolean(raw.timeUnknown)),
        place,
        iana,
        utcOffset,
        lat,
        lon,
        relationship: null,
        isSelf: false,
        aiAccess: Boolean(aiAccessMap[id] ?? raw.aiAccess),
        createdAt: nonEmptyStringOrNull(raw.createdAt) || now,
        updatedAt: nonEmptyStringOrNull(raw.updatedAt) || nonEmptyStringOrNull(raw.createdAt) || now,
        deletedAt: null
      };

      const fp = personFingerprint(candidate);
      if (!fp || existingFingerprints.has(fp)) continue;

      existingIds.add(id);
      existingFingerprints.add(fp);
      imported.push(candidate);
    }

    if (!hasSelf && imported.length > 0) {
      const selfPick = (ohdLastId && imported.find((p) => p.id === ohdLastId))
        || imported.find((p) => p.name.toLowerCase() === 'me')
        || imported[0];
      selfPick.isSelf = true;
    }

    const merged = imported.length > 0 ? [...existingPeople, ...imported] : existingPeople;
    if (imported.length > 0) {
      writeJson(KEY_PEOPLE, merged, storage);
    }

    let activePersonId = nonEmptyStringOrNull(storage.getItem(KEY_ACTIVE));
    if (!activePersonId) {
      const liveMerged = merged.filter((p) => p && !p.deletedAt);
      const preferred = (ohdLastId && liveMerged.find((p) => p.id === ohdLastId))
        || imported[0]
        || null;
      if (preferred) {
        activePersonId = preferred.id;
        storage.setItem(KEY_ACTIVE, activePersonId);
      }
    }

    storage.setItem(KEY_OHD_MIGRATED, '1');
    return { skipped: false, imported: imported.length, activePersonId };
  } catch {
    return { skipped: true, reason: 'storage-error', imported: 0, activePersonId: null };
  }
}

// Run one-time legacy OHD localStorage migration before loading initial store state.
migrateOhdLocalStorage();

const listeners = new Set();

const state = {
  people: readJson(KEY_PEOPLE, []),
  activePersonId: readItem(KEY_ACTIVE) || null,
  ephemeralPerson: null, // Used for share URLs before saving
  notes: readJson(KEY_NOTES, []),
  prefs: { ...DEFAULT_PREFS, ...readJson(KEY_PREFS, {}) },
  syncCursor: readItem(KEY_SYNC_CURSOR) || '',
  setAside: readJson(KEY_SET_ASIDE, {}),
  era: 0, // goes up when the data here changes hands; pages showing it must be drawn again
  accountRead: -1, // the `era` whose people have come from the account
  peopleRead: false, // this page has heard from the account who is on it (or that it can't)
  syncFailed: false, // the last save of people did not reach the account
  signedInNews: null, // what signing in did, to say once: { added, me, demoted }
  nowIso: null, // Optional pinned instant (for Quiet Sky sample or ?asOf)
  auth: {
    loaded: false,
    authenticated: false,
    unreachable: false, // the server is up but its database is not: neither signed in nor signed out
    user: null,
    entitlements: entitlementsFor(null, { PERSONAL_OPEN_BETA: 'true' }),
    usage: {
      month: new Date().toISOString().slice(0, 7),
      deepThisMonth: 0,
      mcpUnitsThisMonth: 0,
      mcpUnitsLimit: limits.MCP_UNITS_PER_MONTH
    }
  },
  notesNotSynced: new Map(), // note id → why the server turned it down; such a note stays on this device
  bondPair: { aId: null, bId: null, context: 'romantic' },
  bondEphemeral: null, // { a, b, context } from share URL
  teamUnsaved: [], // Team members not saved as people: { id, person }
  frameOverride: null // HD comparison frame from a share URL; this visit only, never saved
};

/**
 * The account this browser's people and notes belong to, or null when they are nobody's yet. `joined`:
 * its first sync here is done. `id` is null for a browser that synced before accounts were remembered.
 */
let browserAccount = readJson(KEY_ACCOUNT, null) ?? (state.syncCursor ? { id: null, joined: false } : null);
let guestIds = new Set(readJson(KEY_GUEST_IDS, []));
/** Goes up when this browser's data changes hands: an answer to an earlier request is then dropped. */
let era = 0;

function setBrowserAccount(next) {
  browserAccount = next;
  if (next) writeJson(KEY_ACCOUNT, next);
  else removeItem(KEY_ACCOUNT);
}

function setGuestIds(ids) {
  guestIds = new Set(ids);
  if (guestIds.size) writeJson(KEY_GUEST_IDS, [...guestIds]);
  else removeItem(KEY_GUEST_IDS);
}

/**
 * A record made here since the last account signed out belongs to whoever signs in next. While that account
 * just can't be reached (offline, an outage, not answered yet) the record is still its own.
 */
function markIfGuest(id) {
  if (browserAccount?.out && !guestIds.has(id)) setGuestIds([...guestIds, id]);
}

/** The account this browser is signed in to, as far as it knows: also while it can't be reached. */
const accountHere = () => state.auth.user?.id ?? (browserAccount?.out ? null : browserAccount?.id) ?? null;

/** The account signed out and its copy stays here. The next person's first notes don't take its "let my AI read new notes". */
function accountIsOut() {
  state.prefs = { ...state.prefs, newNotesVisibleToAi: false };
  writeJson(KEY_PREFS, state.prefs);
  setBrowserAccount({ ...browserAccount, out: true }); // last: other tabs follow this key
}

const joined = () => Boolean(state.auth.authenticated && browserAccount?.joined && browserAccount.id === state.auth.user?.id);

function notify() {
  for (const fn of listeners) {
    try { fn(state); } catch {}
  }
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getState() {
  state.era = era;
  return state;
}

export function getNow() {
  return state.nowIso ? new Date(state.nowIso) : new Date();
}

export function getTodayIso() {
  return getNow().toISOString().slice(0, 10);
}

export function getLastSystem() {
  try {
    const raw = localStorage.getItem(KEY_LAST_SYSTEM);
    const saved = normalizeStoredSystem(raw);
    if (saved && VALID_SYSTEM_SLUGS.has(saved)) {
      if (saved !== raw) localStorage.setItem(KEY_LAST_SYSTEM, saved);
      return saved;
    }
  } catch {}
  return defaultSystemForHost();
}

export function setLastSystem(slug) {
  const normalized = normalizeStoredSystem(slug);
  if (!VALID_SYSTEM_SLUGS.has(normalized)) return;
  try {
    localStorage.setItem(KEY_LAST_SYSTEM, normalized);
  } catch {}
}

/**
 * The chart system last on screen ('tropical' | 'hd' | 'gk' | 'places' | 'vedic' | 'compare'),
 * or null. Timing opens on the matching lens.
 */
export function getLastActiveSystem() {
  try {
    const v = localStorage.getItem(KEY_LAST_ACTIVE_SYSTEM);
    return ACTIVE_SYSTEMS.has(v) ? v : null;
  } catch {
    return null;
  }
}

export function setLastActiveSystem(system) {
  if (!ACTIVE_SYSTEMS.has(system)) return;
  try {
    localStorage.setItem(KEY_LAST_ACTIVE_SYSTEM, system);
  } catch {}
}

/**
 * Pin key for a chart with no saved id (a shared link): its birth date and place.
 * Null when those are incomplete, so such charts never share one pin list.
 */
export function unsavedChartPinKey(rec) {
  if (!rec?.date || !Number.isFinite(rec.lat) || !Number.isFinite(rec.lon)) return null;
  return `eph:${rec.date}:${rec.lat}:${rec.lon}`;
}

/** Cities pinned on one person's Astrocartography map (this device only). A null key has none. */
export function getPinnedCities(personId) {
  if (!personId) return [];
  const all = readJson(KEY_PINNED_CITIES, {});
  const list = all && typeof all === 'object' ? all[String(personId)] : null;
  return Array.isArray(list)
    ? list.filter((c) => c && c.id && Number.isFinite(c.lat) && Number.isFinite(c.lon)).slice(0, PINNED_CITY_CAP)
    : [];
}

export function setPinnedCities(personId, cities) {
  if (!personId) return;
  const all = readJson(KEY_PINNED_CITIES, {});
  const map = all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  const key = String(personId);
  const list = (Array.isArray(cities) ? cities : []).slice(0, PINNED_CITY_CAP);
  if (list.length) map[key] = list;
  else delete map[key];
  writeJson(KEY_PINNED_CITIES, map);
}

/**
 * When an unsaved chart is saved, its pins follow it to the new id: merged with the same
 * dedupe rule as adding a city. Anything over the cap stays under the old key (it shows again
 * if that shared link is reopened unsaved).
 */
export function movePinnedCities(fromKey, toKey) {
  if (!fromKey || !toKey || fromKey === toKey) return;
  const carried = getPinnedCities(fromKey);
  if (!carried.length) return;
  let merged = getPinnedCities(toKey);
  const left = [];
  for (const c of carried) {
    const r = addPinnedCity(merged, c);
    if (r.added) merged = [...r.list.slice(0, -1), { ...r.added, id: c.id }];
    else if (r.full) left.push(c);
  }
  setPinnedCities(toKey, merged);
  setPinnedCities(fromKey, left);
}

export function setPinnedNow(isoOrNull) {
  state.nowIso = isoOrNull || null;
  notify();
}

export function getLivePeople() {
  return state.people.filter((p) => !p.deletedAt);
}

export function getActivePerson() {
  if (state.ephemeralPerson) return state.ephemeralPerson;
  const live = getLivePeople();
  if (state.activePersonId) {
    const found = live.find((p) => p.id === state.activePersonId);
    if (found) return found;
  }
  return live.find((p) => p.isSelf) || live[0] || null;
}

/** The chart on screen when it is a saved person (not a shared link that was never saved), else null. */
export function getSavedActivePerson() {
  if (state.ephemeralPerson) return null;
  const p = getActivePerson();
  return p?.id && getLivePeople().some((x) => x.id === p.id) ? p : null;
}

export function setActivePersonId(id) {
  state.ephemeralPerson = null;
  state.activePersonId = id;
  try {
    if (id) localStorage.setItem(KEY_ACTIVE, id);
    else localStorage.removeItem(KEY_ACTIVE);
  } catch {}
  notify();
}

export function setFrameOverride(frame) {
  state.frameOverride = frame || null;
  notify();
}

/** The HD comparison frame in effect: a shared link's frame wins for this visit, else the saved preference. */
export function getHdCompare() {
  return state.frameOverride ?? state.prefs.hdCompare ?? null;
}

/** Saved people whose contract ref matches a private share link's ref. */
export function findPersonByRef(ref) {
  if (!ref) return null;
  return getLivePeople().find((p) => {
    try { return subjectRef(normalizePerson(toContractPerson(p))) === ref; } catch { return false; }
  }) || null;
}

export function setEphemeralPerson(person) {
  state.ephemeralPerson = person;
  notify();
}

export function setBondPair(patch) {
  state.bondEphemeral = null;
  // Opened from a card, a chart or a note, the pair keeps how the two are saved as related.
  const [a, b] = [patch.aId, patch.bId].map((id) => id && getLivePeople().find((p) => p.id === id));
  state.bondPair = { ...state.bondPair, ...(a && b ? { context: savedBondContext(a, b) } : null), ...patch };
  notify();
}

/** How two saved people are related, when one of them is Me; otherwise 'friend'. A private link does not say. */
export function savedBondContext(a, b) {
  const other = a.isSelf ? b : b.isSelf ? a : null;
  const context = other?.relationship === 'partner' ? 'romantic' : other?.relationship;
  return BOND_CONTEXTS.includes(context) ? context : 'friend';
}

export function setBondEphemeral(pair, { fromLink = false } = {}) {
  state.bondEphemeral = pair;
  if (pair && !fromLink) unsavedOf = accountHere();
  notify();
}

export function toContractPerson(record) {
  if (!record) return null;
  const base = {
    date: record.date,
    time: record.time || { certainty: 'unknown' }
  };
  if (record.name) base.name = record.name;
  if (record.place) base.place = record.place;
  if (record.iana) base.iana = record.iana;
  if (typeof record.utcOffset === 'number' && Number.isFinite(record.utcOffset)) base.utcOffset = record.utcOffset;
  if (typeof record.lat === 'number' && Number.isFinite(record.lat) && typeof record.lon === 'number' && Number.isFinite(record.lon)) {
    base.lat = record.lat;
    base.lon = record.lon;
  }
  return normalizePerson(base);
}

/** A request that never ends would hold up every later one. */
const SEND_TIMEOUT_MS = 30_000;

/** `record`, edited here while an older version was being saved: dated just after the server's stamp for that one. */
function datedAfter(record, serverStamp) {
  const after = new Date(Date.parse(serverStamp) + 1).toISOString();
  const updatedAt = record.updatedAt > after ? record.updatedAt : after;
  return { ...record, updatedAt, ...(record.deletedAt ? { deletedAt: updatedAt } : {}) };
}

/**
 * What was sent and not answered yet, for notes and people: id → hashes of the contents. The server may
 * have saved it, with a later stamp than an edit made here since. Kept over a reload, which also loses
 * answers; hashes, so a deleted note's words do not stay behind.
 */
const unanswered = (() => {
  const kept = readJson(KEY_UNANSWERED, {});
  return { notes: new Map(kept.notes), people: new Map(kept.people) };
})();

function writeUnanswered() {
  writeJson(KEY_UNANSWERED, { notes: [...unanswered.notes], people: [...unanswered.people] });
}

function rememberSent(kind, records, contentOf) {
  for (const r of records) {
    if (r.deletedAt) continue;
    const content = contentHash(contentOf(r));
    const sent = unanswered[kind].get(r.id) ?? [];
    if (!sent.includes(content)) unanswered[kind].set(r.id, [...sent, content]);
  }
  writeUnanswered();
}

/** Forget these saves: `entries` are [id, hashes]. Others of the same record, sent since, stay. */
function forgetSent(kind, entries) {
  for (const [id, contents] of entries) {
    const rest = (unanswered[kind].get(id) ?? []).filter((c) => !contents.includes(c));
    if (rest.length) unanswered[kind].set(id, rest);
    else unanswered[kind].delete(id);
  }
  writeUnanswered();
}

/** 53 bits (cyrb53): plenty to tell apart the few saves of one record. */
function contentHash(text) {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return 4294967296 * (2097151 & b) + (a >>> 0);
}

/**
 * The record here, changed since the server's row was sent, dated after that row. The row may also be
 * another device's choice, so AI access stays on only when both sides say so.
 */
function keptOverRow(local, row) {
  const kept = datedAfter(local, row.updatedAt);
  return kept.deletedAt ? kept : { ...kept, aiAccess: Boolean(local.aiAccess && row.aiAccess) };
}

/**
 * The record here, edited while an older version was being saved, against the row that came back.
 * `ours`: the row is that save. Else another device wrote it, and a deletion later than the edit stands.
 */
function editedOverRow(local, row, ours) {
  if (ours) return datedAfter(local, row.updatedAt);
  return row.deletedAt && row.updatedAt > local.updatedAt ? null : keptOverRow(local, row);
}

/**
 * The stamp for an edit: now, but always later than the stored record. The server stamps what it
 * saves, so on a device whose clock is slow a plain "now" would look older and the edit be undone.
 */
function stampAfter(record) {
  const now = Date.now();
  const last = Date.parse(record?.updatedAt ?? '');
  return new Date(last >= now ? last + 1 : now).toISOString();
}

export function savePerson(input, { makeActive = true } = {}) {
  const now = new Date().toISOString();
  const id = input.id || makeId('per');
  const existingIdx = state.people.findIndex((p) => p.id === id);
  const existing = existingIdx >= 0 ? state.people[existingIdx] : null; // may be a removed one, put back
  const isSample = String(id).startsWith('sample-');
  const livePeople = getLivePeople();
  // The first real (non-sample) person defaults to Me; a sample never does.
  const hasRealPeople = livePeople.some((p) => !String(p.id).startsWith('sample-'));
  const defaultSelf = !isSample && !hasRealPeople;
  const record = {
    id,
    name: (input.name || '').trim() || 'Unnamed',
    date: input.date,
    time: input.time || { certainty: 'unknown' },
    place: input.place || null,
    iana: input.iana || null,
    utcOffset: typeof input.utcOffset === 'number' && Number.isFinite(input.utcOffset) ? input.utcOffset : null,
    lat: typeof input.lat === 'number' && Number.isFinite(input.lat) ? input.lat : null,
    lon: typeof input.lon === 'number' && Number.isFinite(input.lon) ? input.lon : null,
    relationship: input.relationship || existing?.relationship || null,
    isSelf: input.isSelf ?? existing?.isSelf ?? defaultSelf,
    aiAccess: input.aiAccess ?? existing?.aiAccess ?? false,
    notes: input.notes === undefined
      ? (existing?.notes ?? null)
      : (typeof input.notes === 'string' && input.notes.trim() !== '' ? input.notes.trim() : null),
    createdAt: existing?.createdAt || input.createdAt || now,
    updatedAt: stampAfter(existing),
    deletedAt: null
  };

  // Validate against contract normalizer before storing
  normalizePerson(toContractPerson(record));

  if (!record.isSelf && record.relationship === 'self') record.relationship = null; // only one Me
  if (record.isSelf) {
    for (let i = 0; i < state.people.length; i++) {
      if (state.people[i].id !== record.id && !state.people[i].deletedAt && state.people[i].isSelf) {
        const was = state.people[i];
        const { relationship } = was;
        state.people[i] = { ...was, isSelf: false, relationship: relationship === 'self' ? null : relationship, updatedAt: stampAfter(was) };
        // Signed out, whoever is here may not be the account's owner: remember who its Me is (accountsMeBack).
        if (!state.auth.authenticated && browserAccount?.out && !browserAccount.me && !guestIds.has(was.id)) {
          setBrowserAccount({ ...browserAccount, me: { id: was.id, relationship, updatedAt: was.updatedAt, changedAt: state.people[i].updatedAt } });
        }
      }
    }
  }
  if (existingIdx >= 0) {
    state.people[existingIdx] = record;
  } else {
    state.people.unshift(record);
    markIfGuest(id);
  }
  writeJson(KEY_PEOPLE, state.people);
  // Saved for the first time (shared link, edit drawer, entry form): the cities pinned on this
  // birth date and place follow it. Only after the record is valid and written.
  if (!input.id) movePinnedCities(unsavedChartPinKey(input), id);
  if (makeActive) {
    state.ephemeralPerson = null;
    state.activePersonId = record.id;
    try { localStorage.setItem(KEY_ACTIVE, record.id); } catch {}
  }
  notify();
  if (state.auth.authenticated) {
    syncPeopleWithServer().catch(() => {});
  }
  return record;
}

/**
 * Remove a person here and on the account. Returns a function that puts them back as they were (false when it can't any more), or
 * null when there was nobody to remove.
 */
export function deletePerson(id) {
  const idx = state.people.findIndex((p) => p.id === id);
  if (idx < 0 || state.people[idx].deletedAt) return null;
  const removed = state.people[idx];
  const pins = getPinnedCities(id);
  const wasActive = state.activePersonId === id;
  const at = era;
  const now = stampAfter(state.people[idx]);
  state.people[idx] = { id, updatedAt: now, deletedAt: now };
  writeJson(KEY_PEOPLE, state.people);
  setPinnedCities(id, []);
  if (state.activePersonId === id) {
    const next = getLivePeople()[0];
    state.activePersonId = next?.id || null;
    try {
      if (state.activePersonId) localStorage.setItem(KEY_ACTIVE, state.activePersonId);
      else localStorage.removeItem(KEY_ACTIVE);
    } catch {}
  }
  notify();
  if (state.auth.authenticated) {
    syncPeopleWithServer().catch(() => {});
  }
  return () => {
    if (at !== era) return false; // another account's browser by now
    // Someone else may have been chosen as Me meanwhile: they stay.
    const isSelf = removed.isSelf && !getLivePeople().some((p) => p.isSelf);
    savePerson({ ...removed, isSelf }, { makeActive: wasActive });
    setPinnedCities(id, pins);
    return true;
  };
}

export function updatePrefs(patch) {
  state.prefs = { ...state.prefs, ...patch };
  writeJson(KEY_PREFS, state.prefs);
  markPrefsEdited(Object.keys(patch));
  // "New notes hidden from AI" holds over a reload until the account has it: the old value must not undo it.
  if ('newNotesVisibleToAi' in patch) writeJson(KEY_NEW_NOTES_OFF, patch.newNotesVisibleToAi ? false : (state.auth.user?.id ?? 'anyone'));
  notify();
  syncPrefs();
}

/** Preferences the account keeps. The Vedic chart style stays on this device, and the ayanamsa has one choice. */
const ACCOUNT_PREFS = ['houseSystem', 'hdCompare', 'gkDisplay', 'newNotesVisibleToAi', 'promptCardNames'];
const prefEdits = new Map(); // account preference → the number of its last edit on this visit
let prefEdit = 0;            // the last edit's number
let prefsSaved = 0;          // the account has every edit up to this one
let prefsRead = false;       // the account's preferences are in `state.prefs`
let prefsFailed = 0;         // the last edit in a save that failed
let prefsStamp;              // when the account's preferences were last written, as far as this page knows
let prefsSync = null;        // the read or save under way, if any

function markPrefsEdited(keys) {
  const kept = keys.filter((k) => ACCOUNT_PREFS.includes(k));
  if (kept.length) prefEdit++;
  for (const k of kept) prefEdits.set(k, prefEdit);
}

/**
 * Read the account's preferences, then save what was edited here. One request at a time, so an older
 * choice can't land after a newer one, and an answer in flight can't undo an edit.
 */
function syncPrefs({ reread = false } = {}) {
  if (reread && prefsSync) return prefsSync.then(() => syncPrefs({ reread }));
  if (reread) prefsRead = false;
  prefsSync ??= (async () => {
    while (state.auth.authenticated && (!prefsRead || prefsSaved < prefEdit)) {
      const edit = prefEdit;
      const at = era;
      const done = await (prefsRead ? savePrefs() : readPrefs()).catch(() => false);
      if (!done && edit === prefEdit && at === era) return; // the next edit or load tries again
    }
  })().finally(() => { prefsSync = null; });
  return prefsSync;
}

async function readPrefs() {
  const at = era;
  const res = await accountFetch('/api/preferences', { signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
  if (!res.ok) return false;
  const { prefs, updatedAt } = await res.json();
  if (at !== era) return false;
  if (['anyone', state.auth.user?.id].includes(readJson(KEY_NEW_NOTES_OFF, false))) {
    state.prefs = { ...state.prefs, newNotesVisibleToAi: false };
    markPrefsEdited(['newNotesVisibleToAi']);
  }
  if (updatedAt == null) {
    // Brand-new account: it takes this device's preferences instead of the server's defaults.
    markPrefsEdited(ACCOUNT_PREFS);
  } else {
    const unsaved = Object.fromEntries([...prefEdits].filter(([, n]) => n > prefsSaved).map(([k]) => [k, state.prefs[k]]));
    // Written by someone else since: an "on" that was never saved does not undo a newer "off".
    const failed = prefEdits.get('newNotesVisibleToAi') <= prefsFailed;
    if (failed && prefsStamp !== updatedAt && !prefs.newNotesVisibleToAi) delete unsaved.newNotesVisibleToAi;
    state.prefs = { ...state.prefs, ...prefs, ...unsaved };
    writeJson(KEY_PREFS, state.prefs);
    notify();
  }
  prefsStamp = updatedAt;
  prefsRead = true;
  return true;
}

async function savePrefs() {
  const edit = prefEdit;
  // The AI default only when it was changed here: this page's copy may be older than another device's "off".
  const keys = ACCOUNT_PREFS.filter((k) => k !== 'newNotesVisibleToAi' || prefEdits.get(k) > prefsSaved);
  const at = era;
  const res = await accountFetch('/api/preferences', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    body: JSON.stringify(Object.fromEntries(keys.map((k) => [k, state.prefs[k]])))
  }).catch(() => null);
  const reply = await res?.json().catch(() => null);
  if (at !== era) return false;
  if (!res?.ok || !reply) {
    prefsFailed = edit;
    prefsRead = false; // read again before the next try: another device may have changed them by then
    return false;
  }
  prefsStamp = reply.updatedAt;
  prefsSaved = edit;
  if (prefEdits.get('newNotesVisibleToAi') <= edit) writeJson(KEY_NEW_NOTES_OFF, false);
  // Another device may have changed the AI default: new notes here follow the account, unless it was edited since.
  const { newNotesVisibleToAi } = reply.prefs;
  if (!(prefEdits.get('newNotesVisibleToAi') > edit) && state.prefs.newNotesVisibleToAi !== newNotesVisibleToAi) {
    state.prefs = { ...state.prefs, newNotesVisibleToAi };
    writeJson(KEY_PREFS, state.prefs);
    notify();
  }
  return true;
}

// ---------- Notes (obc_notes shape) ----------

export function getLiveNotes() {
  return state.notes
    .filter((n) => !n.deletedAt)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

/** A chapter id without its occurrence date: `ch:transit.x@2026-03-01` → `ch:transit.x`, so a note
 * pinned to one pass of a cycle shows again when the cycle returns. */
export function anchorFamily(anchorId) {
  return String(anchorId ?? '').replace(/^ch:/, '').replace(/@\d{4}-\d{2}-\d{2}$/, '');
}

/**
 * Live notes pinned to one item for one saved person: an exact calc id, or any pass of a chapter.
 * Never matches without an anchor id or a person, so a general note or another chart's note stays out.
 */
export function getPinnedNotes({ anchorKind, anchorId, personId, otherPersonId = null } = {}) {
  if (!anchorKind || !anchorId || !personId) return [];
  const want = anchorKind === 'chapter' ? anchorFamily(anchorId) : String(anchorId);
  return getLiveNotes().filter((n) => {
    if (n.anchorKind !== anchorKind || !n.anchorId || n.personId !== personId) return false;
    if ((n.otherPersonId ?? null) !== (otherPersonId ?? null)) return false;
    return (anchorKind === 'chapter' ? anchorFamily(n.anchorId) : n.anchorId) === want;
  });
}

export function saveNote(input) {
  const now = new Date().toISOString();
  const id = input.id || makeId('note');
  const idx = state.notes.findIndex((n) => n.id === id);
  const existing = idx >= 0 ? state.notes[idx] : null;
  const bodyChanged = existing && existing.body !== input.body;
  const note = {
    id,
    personId: input.personId ?? existing?.personId ?? null,
    otherPersonId: input.otherPersonId ?? existing?.otherPersonId ?? null,
    anchorKind: input.anchorKind ?? existing?.anchorKind ?? null,
    anchorId: input.anchorId ?? existing?.anchorId ?? null,
    anchorLabel: input.anchorLabel ?? existing?.anchorLabel ?? null,
    anchorDate: input.anchorDate ?? existing?.anchorDate ?? getTodayIso(),
    body: String(input.body || '').trim(),
    author: bodyChanged ? 'person' : (input.author ?? existing?.author ?? 'person'),
    aiClient: bodyChanged ? null : (input.aiClient ?? existing?.aiClient ?? null),
    aiAccess: input.aiAccess !== undefined
      ? Boolean(input.aiAccess)
      : (existing ? Boolean(existing.aiAccess) : Boolean(state.prefs.newNotesVisibleToAi)),
    createdAt: existing?.createdAt || now,
    updatedAt: stampAfter(existing),
    deletedAt: null
  };
  if (!note.body) throw new Error('Note text cannot be empty.');
  if (idx >= 0) state.notes[idx] = note;
  else {
    state.notes.unshift(note);
    markIfGuest(id);
  }
  writeJson(KEY_NOTES, state.notes);
  notify();

  sendNote(id);
  return note;
}

const canSendNotes = () => joined() && state.auth.entitlements.notebookSync;
const sendingNotes = new Set(); // ids of the notes whose save is on its way

/**
 * Send one note as it is now: its text, or its deletion. One save at a time per note: an edit made
 * meanwhile goes in the next round, so the server never sees two edits out of order.
 */
async function sendNote(id) {
  if (sendingNotes.has(id)) return;
  sendingNotes.add(id);
  try {
    for (let again = true; again && canSendNotes();) {
      const sent = state.notes.find((n) => n.id === id);
      if (!sent) return;
      const earlier = unanswered.notes.get(id) ?? [];
      rememberSent('notes', [sent], noteContent);
      const at = era;
      const row = await (sent.deletedAt ? deleteNoteOnServer(sent) : postNote(sent)).catch(() => null);
      if (at !== era) return;
      again = settleNote(sent, row, earlier);
      if (row) {
        forgetSent('notes', [[id, unanswered.notes.get(id) ?? []]]);
        writeJson(KEY_NOTES, state.notes);
        notify();
      }
    }
  } finally {
    sendingNotes.delete(id);
  }
}

/** Save one note. Returns the row the server now has, or null when it turned the note down. */
async function postNote(note) {
  const res = await accountFetch('/api/notes', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    body: JSON.stringify(note)
  });
  const reply = await res.json();
  if (res.status === 400 || res.status === 409) {
    recordNoteSync([], [{ id: note.id, message: reply.message }]);
    forgetSent('notes', [[note.id, [contentHash(noteContent(note))]]]);
  }
  if (!res.ok) return null;
  recordNoteSync([note.id]);
  return reply.note ?? null;
}

async function deleteNoteOnServer({ id }) {
  const res = await accountFetch(`/api/notes/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS)
  });
  const reply = await res.json();
  if (res.status === 404) forgetSent('notes', [[id, unanswered.notes.get(id) ?? []]]); // never saved there
  if (!res.ok) return null;
  recordNoteSync([id]);
  return { id, updatedAt: reply.deletedAt, deletedAt: reply.deletedAt };
}

/** What a note says, whoever stamped it and when. */
function noteContent(n) {
  return JSON.stringify([n.personId, n.otherPersonId, n.anchorKind, n.anchorId, n.anchorDate, n.body, Boolean(n.aiAccess)].map((v) => v ?? null));
}

/** True when the server's row says what one of the `unsure` saves of this note said, and the note has changed since. */
function isOwnOlderNote(local, row, unsure = []) {
  const content = noteContent(row);
  return content !== noteContent(local) && unsure.includes(contentHash(content));
}

/** This device's note with the server's row laid over it. */
function withServerNote(local, row) {
  return { ...local, ...row, ...(row.deletedAt ? { body: '', aiAccess: false } : {}) };
}

/**
 * Take the server's answer for the note `sent`. The server stamps what it saves with its own, later
 * time: left alone, an edit made during the save (AI access off again) would look older and be undone.
 * `unsure` are saves from before this one that got no answer. True when the note has to go again.
 */
function settleNote(sent, row, unsure) {
  const idx = state.notes.findIndex((n) => n.id === sent.id);
  if (idx < 0) return false;
  const local = state.notes[idx];
  if (local.updatedAt !== sent.updatedAt) {
    // Edited meanwhile. A row that says something else than was sent is another device's.
    const kept = row && editedOverRow(local, row, noteContent(row) === noteContent(sent));
    if (row) state.notes[idx] = kept || withServerNote(local, row);
    return !row || Boolean(kept);
  }
  if (!row) return false;
  const older = isOwnOlderNote(local, row, unsure);
  state.notes[idx] = older ? keptOverRow(local, row) : withServerNote(local, row);
  return older;
}

/** Remember which notes the server took and which it turned down, so the notebook can say so. */
function recordNoteSync(savedIds, skipped = []) {
  const map = state.notesNotSynced;
  const before = map.size;
  let changed = false;
  for (const id of savedIds) changed = map.delete(id) || changed;
  for (const { id, message } of skipped) {
    if (!id) continue;
    changed ||= map.get(id) !== message;
    map.set(id, message);
  }
  if (changed || map.size !== before) notify();
}

export function deleteNote(id) {
  const idx = state.notes.findIndex((n) => n.id === id);
  if (idx < 0) return;
  const now = stampAfter(state.notes[idx]);
  state.notes[idx] = { ...state.notes[idx], body: '', aiAccess: false, updatedAt: now, deletedAt: now };
  state.notesNotSynced.delete(id);
  writeJson(KEY_NOTES, state.notes);
  notify();
  sendNote(id);
}

export function exportNotesMarkdown() {
  const notes = getLiveNotes();
  const peopleById = new Map(getLivePeople().map((p) => [p.id, p.name]));
  const lines = [
    '# Open Birth Chart — Notebook Export',
    '',
    `Exported ${new Date().toISOString().slice(0, 10)} · ${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`,
    ''
  ];
  if (!notes.length) {
    lines.push('_No notes yet._', '');
    return lines.join('\n');
  }
  for (const n of notes) {
    const personName = n.personId ? (peopleById.get(n.personId) || n.personId) : 'General';
    const otherName = n.otherPersonId ? (peopleById.get(n.otherPersonId) || n.otherPersonId) : null;
    const who = otherName ? `${personName} & ${otherName}` : personName;
    const head = n.anchorLabel || n.anchorId || n.anchorDate || 'Reflection';
    lines.push(`## ${head}`, '');
    lines.push(`- Subject: ${who}`);
    if (n.anchorKind) lines.push(`- Anchor: ${n.anchorKind}${n.anchorId ? ` (\`${n.anchorId}\`)` : ''}`);
    if (n.anchorDate) lines.push(`- Date: ${n.anchorDate}`);
    lines.push(`- Author: ${n.author === 'ai' ? `AI (${n.aiClient || 'connected client'})` : 'You'}`);
    lines.push(`- Visible to connected AI: ${n.aiAccess ? 'yes' : 'no'}`);
    lines.push(`- Updated: ${n.updatedAt}`, '');
    lines.push(n.body, '', '---', '');
  }
  return lines.join('\n');
}

// ---------- Server Sync & Account Hydration ----------

function windowMidpoint(start, end) {
  const [sh, sm] = String(start).split(':').map(Number);
  const [eh, em] = String(end).split(':').map(Number);
  if (!Number.isFinite(sh) || !Number.isFinite(sm) || !Number.isFinite(eh) || !Number.isFinite(em)) return '12:00';
  const sMin = sh * 60 + sm;
  let eMin = eh * 60 + em;
  if (eMin <= sMin) eMin += 1440;
  const mid = Math.floor((sMin + eMin) / 2) % 1440;
  return `${String(Math.floor(mid / 60)).padStart(2, '0')}:${String(mid % 60).padStart(2, '0')}`;
}

export function personToSyncWire(p) {
  if (p.deletedAt) return { id: p.id, updatedAt: p.updatedAt, deletedAt: p.deletedAt };
  const rawCertainty = p.time?.certainty || 'unknown';
  const windowStart = rawCertainty === 'approximate' ? (p.time?.window?.start ?? p.time?.windowStart ?? null) : null;
  const windowEnd = rawCertainty === 'approximate' ? (p.time?.window?.end ?? p.time?.windowEnd ?? null) : null;
  // Approximate without a full window is treated as unknown everywhere (the contract does too).
  const certainty = rawCertainty === 'approximate' && !(windowStart && windowEnd) ? 'unknown' : rawCertainty;
  const nominal = certainty === 'exact'
    ? (p.time?.time || '12:00')
    : (certainty === 'approximate' && windowStart && windowEnd
      ? windowMidpoint(windowStart, windowEnd)
      : '12:00');
  const wireTime = certainty === 'approximate'
    ? { certainty: 'approximate', windowStart, windowEnd }
    : { certainty };
  return {
    id: p.id,
    name: p.name,
    birthDate: p.date,
    birthTime: nominal,
    // Migration 0005: people.time_unknown = 1 ONLY when certainty === 'unknown' (never 'approximate').
    timeUnknown: certainty === 'unknown',
    time: wireTime,
    relationship: p.relationship ?? null,
    isSelf: Boolean(p.isSelf),
    location: (p.lat != null || p.place || p.iana) ? {
      lat: p.lat,
      lon: p.lon,
      timezone: p.utcOffset,
      iana: p.iana,
      name: p.place
    } : null,
    aiAccess: Boolean(p.aiAccess),
    createdAt: p.createdAt,
    updatedAt: p.updatedAt
  };
}

export function wireToPerson(w, existing) {
  if (w.deletedAt) return { id: w.id, updatedAt: w.updatedAt, deletedAt: w.deletedAt };
  let time;
  if (w.time && typeof w.time === 'object') {
    const cert = w.time.certainty;
    const ws = w.time.windowStart ?? w.time.window?.start ?? null;
    const we = w.time.windowEnd ?? w.time.window?.end ?? null;
    if (cert === 'approximate' && ws && we) {
      time = { certainty: 'approximate', window: { start: ws, end: we } };
    } else if (cert === 'unknown' || cert === 'approximate') {
      time = { certainty: 'unknown' };
    } else {
      time = { certainty: 'exact', time: w.birthTime || '12:00' };
    }
  } else {
    time = existing?.time?.certainty === 'approximate' && w.timeUnknown && w.birthDate === existing.date
      ? existing.time
      : (w.timeUnknown ? { certainty: 'unknown' } : { certainty: 'exact', time: w.birthTime || '12:00' });
  }
  return {
    id: w.id,
    name: w.name || 'Unnamed',
    date: w.birthDate,
    time,
    place: w.location?.name ?? null,
    iana: w.location?.iana ?? null,
    utcOffset: w.location?.timezone ?? null,
    lat: w.location?.lat ?? null,
    lon: w.location?.lon ?? null,
    relationship: w.relationship !== undefined ? w.relationship : (existing?.relationship ?? null),
    isSelf: w.isSelf !== undefined ? Boolean(w.isSelf) : (existing?.isSelf ?? false),
    aiAccess: Boolean(w.aiAccess),
    notes: existing?.notes ?? null,
    createdAt: w.createdAt || w.updatedAt,
    updatedAt: w.updatedAt,
    deletedAt: null
  };
}

let peopleSync = null; // the sync under way, if any
let peopleSyncAgain = false;

/**
 * Push this device's people and take the server's. One at a time: a call made while a sync is under
 * way joins it, and it goes round again to carry what changed in the meantime.
 */
export function syncPeopleWithServer() {
  if (!state.auth.authenticated) return Promise.resolve(null);
  if (peopleSync) {
    peopleSyncAgain = true;
    return peopleSync;
  }
  peopleSync = (async () => {
    try {
      for (;;) {
        peopleSyncAgain = false;
        const at = era;
        try {
          const data = await syncPeopleOnce();
          if (at === era) setSyncFailed(!data);
          if (!peopleSyncAgain || !state.auth.authenticated) return data;
        } catch (err) {
          if (at === era) setSyncFailed(true);
          if (!peopleSyncAgain || !state.auth.authenticated) throw err; // an edit that joined this round still gets its own
        }
      }
    } finally {
      peopleSync = null;
    }
  })();
  return peopleSync;
}

function setSyncFailed(failed) {
  const now = failed && state.auth.authenticated;
  if (state.syncFailed === now && state.peopleRead) return;
  state.peopleRead = true;
  state.syncFailed = now;
  notify();
}

const PEOPLE_PER_PUSH = 100; // the server's limit is 200 changes and 256 KB

/** What a person's record says, whoever stamped it and when. */
function personContent(p, isSelf = Boolean(p.isSelf)) {
  return JSON.stringify({ ...personToSyncWire(p), isSelf, createdAt: null, updatedAt: null });
}

/**
 * The person here when the server's row `w` says what one of the `unsure` saves said and something has
 * changed here since, else null. A row that was sent as Me and is not any more: someone else was chosen
 * (`otherMe`: the reply names them), unless the save that said Me never arrived.
 */
function personOverOwnSave(local, w, unsure = [], otherMe = false) {
  const row = wireToPerson(w, local);
  const saved = (isSelf) => unsure.includes(contentHash(personContent(row, isSelf)));
  const noLongerMe = !row.isSelf && saved(true) && (otherMe || !saved(false));
  if (personContent(row, false) === personContent(local, false)) {
    return local.isSelf && !row.isSelf && saved(false) && !noLongerMe ? keptOverRow(local, w) : null;
  }
  if (noLongerMe) return keptOverRow(local.deletedAt ? local : { ...local, isSelf: false }, w);
  return saved(row.isSelf) ? keptOverRow(local, w) : null;
}

/**
 * One round: everyone, in as many pushes as it takes. Deleted people keep a row, so there can be over
 * 100. Newest edits first: they arrive soonest, and a new Me goes with the old one, edited by the same choice.
 */
async function syncPeopleOnce() {
  const first = !joined();
  const news = first ? await joinAccount() : null;
  if (first && !news) return null;
  const ids = [...state.people].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).map((p) => p.id);
  const at = era;
  const saved = new Set();
  let data = null;
  for (let i = 0; i === 0 || (i < ids.length && state.auth.authenticated); i += PEOPLE_PER_PUSH) {
    data = await pushPeople(new Set(ids.slice(i, i + PEOPLE_PER_PUSH)));
    if (!data || at !== era) return null;
    for (const w of data.changes) if (!w.deletedAt) saved.add(w.id);
  }
  if (news) {
    if (news.signedIn) state.signedInNews = { added: news.added.filter((id) => saved.has(id)).length, ...whoGaveWay(news) };
    notify();
    await pullNotesFromServer().catch(() => {});
  }
  return data;
}

/** Who is Me on this account, and who chosen here is not, once. */
function whoGaveWay({ me = null, demoted = null, merged = new Map() } = {}) {
  const here = gaveWay && !merged.has(gaveWay.id) ? gaveWay : null;
  gaveWay = null;
  return { me: me ?? here?.me ?? null, demoted: demoted ?? here?.demoted ?? null };
}

/** POST /api/sync: send `changes`, get what changed since `since`. Null when it didn't work. */
async function requestSync(changes, since) {
  const res = await accountFetch('/api/sync', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    body: JSON.stringify({ since, changes })
  });
  return res.ok ? res.json() : null;
}

/**
 * This browser's first sync with an account: read what the account has before sending anything.
 * The account's Me stays Me, and someone entered here who is already saved there (same name and birth
 * details) becomes that saved person, with the account's AI switch. Returns what changed, or null when
 * the account could not be read.
 */
async function joinAccount() {
  const at = era;
  const reply = await requestSync([], '');
  if (!reply || at !== era) return null;
  takeFromOtherTabs();
  const rows = new Map(reply.changes.map((w) => [w.id, w]));
  // Everyone's sample charts have the same ids, so they say nothing about whose browser this was.
  const here = state.people.filter((p) => !String(p.id).startsWith('sample-'));
  if (browserAccount?.id === null && (here.length || state.notes.length) && !here.some((p) => rows.has(p.id))) {
    setAside('earlier'); // synced with an account once, and nothing of it is in this one
  }
  const live = reply.changes.filter((w) => !w.deletedAt);
  const theirMe = live.find((w) => w.isSelf);
  const twins = new Map(live.map((w) => [personFingerprint(wireToPerson(w)), w.id]));
  // Me here and Me there, born at the same moment and place, are one person whatever name was typed.
  const theirBirth = theirMe && birthOf(wireToPerson(theirMe));
  const merged = new Map(); // id here → id on the account
  const added = [];
  let demoted = null;
  const people = [];
  for (const p of state.people) {
    const onAccount = rows.has(p.id);
    if (!onAccount && p.deletedAt) continue;
    const print = personFingerprint(p); // null when the birth details can't be read: that matches no one
    const twin = onAccount ? null : (print && twins.get(print)) || (p.isSelf && theirBirth && birthOf(p) === theirBirth ? theirMe.id : null);
    if (twin) {
      merged.set(p.id, twin);
      continue;
    }
    const givesWay = p.isSelf && theirMe && theirMe.id !== p.id;
    if (givesWay && !onAccount) demoted = p.name;
    people.push(givesWay ? { ...p, isSelf: false, relationship: p.relationship === 'self' ? null : p.relationship } : p);
    if (!onAccount) added.push(p.id);
  }
  const byId = new Map(people.map((p) => [p.id, p]));
  for (const w of reply.changes) {
    const local = byId.get(w.id);
    if (!local || w.updatedAt >= local.updatedAt) byId.set(w.id, wireToPerson(w, local));
  }
  for (const [here, there] of merged) {
    const said = state.people.find((p) => p.id === here)?.notes;
    if (said && !byId.get(there).notes) byId.set(there, { ...byId.get(there), notes: said });
  }
  // Me here, saved there without anyone being Me: they are Me.
  const mine = !theirMe && state.people.find((p) => p.isSelf && merged.has(p.id));
  if (mine) {
    const twin = byId.get(merged.get(mine.id));
    byId.set(twin.id, { ...twin, isSelf: true, relationship: 'self', updatedAt: stampAfter(twin) });
  }
  state.people = [...byId.values()];
  followMerged(merged);
  const signedIn = browserAccount?.id !== null; // else an update reached a browser that was signed in all along
  state.syncCursor = reply.now || '';
  writeJson(KEY_PEOPLE, state.people);
  writeJson(KEY_NOTES, state.notes);
  try { localStorage.setItem(KEY_SYNC_CURSOR, state.syncCursor); } catch {}
  setGuestIds([]);
  setBrowserAccount({ id: state.auth.user.id, joined: true });
  notify();
  return { signedIn, added, merged, me: theirMe?.name ?? null, demoted };
}

/** What another tab of this account saved here while this one waited: the newest of each record. */
function takeFromOtherTabs() {
  if (!browserAccount?.id || readJson(KEY_ACCOUNT, null)?.id !== browserAccount.id) return;
  const newest = (here, key) => {
    const byId = new Map(here.map((r) => [r.id, r]));
    for (const r of readJson(key, [])) if (!byId.has(r.id) || r.updatedAt > byId.get(r.id).updatedAt) byId.set(r.id, r);
    return [...byId.values()];
  };
  state.people = newest(state.people, KEY_PEOPLE);
  state.notes = newest(state.notes, KEY_NOTES);
}

/** Notes, pinned cities and what is on screen follow people who turned out to be saved already. */
function followMerged(merged) {
  if (!merged.size) return;
  const to = (id) => merged.get(id) ?? id;
  state.notes = state.notes.map((n) => {
    const anchorId = [...merged].reduce((s, [here, there]) => s?.replaceAll(here, there), n.anchorId ?? undefined) ?? null;
    if (to(n.personId) === n.personId && to(n.otherPersonId) === n.otherPersonId && anchorId === (n.anchorId ?? null)) return n;
    return { ...n, personId: to(n.personId), otherPersonId: to(n.otherPersonId), anchorId, updatedAt: stampAfter(n) };
  });
  for (const [here, there] of merged) movePinnedCities(here, there);
  state.bondPair = { ...state.bondPair, aId: to(state.bondPair.aId), bId: to(state.bondPair.bId) };
  if (merged.has(state.activePersonId)) {
    state.activePersonId = to(state.activePersonId);
    try { localStorage.setItem(KEY_ACTIVE, state.activePersonId); } catch {}
  }
}

async function pushPeople(ids) {
  const at = era;
  const pushed = state.people.filter((p) => ids.has(p.id));
  // Everyone's stamp, not only theirs: the answer can carry a row from another push (Me moving on).
  const stamps = new Map(state.people.map((p) => [p.id, p.updatedAt]));
  const said = new Map(pushed.map((p) => [p.id, { content: personContent(p, false), isSelf: p.isSelf }]));
  const earlier = new Map(unanswered.people); // what this push says is answered by its own reply
  rememberSent('people', pushed, (p) => personContent(p));
  const data = await requestSync(pushed.map(personToSyncWire), state.syncCursor);
  if (!data || at !== era) return null;
  const byId = new Map(state.people.map((p) => [p.id, p]));
  const otherMe = (id) => data.changes.some((o) => o.isSelf && o.id !== id);
  for (const w of data.changes || []) {
    const local = byId.get(w.id);
    // Edited here before its own push went out: that push carries the edit.
    if (local && !said.has(w.id) && local.updatedAt !== stamps.get(w.id) && w.updatedAt < local.updatedAt) continue;
    const editedMeanwhile = local && stamps.has(w.id) && local.updatedAt !== stamps.get(w.id);
    // The edit made here wins and goes on the next round, over the row this push saved or another device's.
    const sentAs = said.get(w.id);
    const kept = !local ? null
      : !editedMeanwhile ? personOverOwnSave(local, w, earlier.get(w.id), otherMe(w.id))
        : editedOverRow(
          // Sent as Me and Me no more: someone else was chosen elsewhere, and an edit here does not undo that.
          local.isSelf && sentAs?.isSelf && !w.isSelf && otherMe(w.id) ? { ...local, isSelf: false } : local,
          w, personContent(wireToPerson(w, local), false) === sentAs?.content
        );
    if (kept) {
      byId.set(w.id, kept);
      peopleSyncAgain = true;
    } else if (!local || w.updatedAt > local.updatedAt || w.updatedAt >= data.now) {
      // A row stamped during this sync is the current one even when a fast clock here says otherwise.
      // An older row than that is one whose edit the server turned down: keep the edit.
      byId.set(w.id, wireToPerson(w, local));
    }
  }
  forgetSent('people', [...unanswered.people].filter(([id]) => ids.has(id)));
  state.people = [...byId.values()];
  state.syncCursor = data.now || state.syncCursor;
  writeJson(KEY_PEOPLE, state.people);
  try { localStorage.setItem(KEY_SYNC_CURSOR, state.syncCursor); } catch {}
  notify();
  return data;
}

/** Every note the account has, by id, or null when they can't be read. */
async function readServerNotes() {
  // includeDeleted so notes removed on another device (or by an AI client) disappear here too.
  // Follow composite keyset nextCursor until hasMore === false so > 200 notes sync completely.
  const byId = new Map();
  let cursor = null;
  for (let page = 0; page < 50; page++) {
    const qs = new URLSearchParams({ limit: '200', includeDeleted: '1' });
    if (cursor) qs.set('cursor', cursor);
    const res = await accountFetch(`/api/notes?${qs.toString()}`);
    if (!res.ok) return null;
    const data = await res.json();
    for (const n of data.notes || []) byId.set(n.id, n);
    if (!data.hasMore || !data.nextCursor) break;
    cursor = data.nextCursor;
  }
  return byId;
}

export async function pullNotesFromServer() {
  if (!joined()) return; // until the first sync, a note here can still name a person who is about to be merged
  const at = era;
  const unsure = new Map(unanswered.notes);
  const remoteById = await readServerNotes();
  if (!remoteById || at !== era) return;
  const byId = new Map(state.notes.map((n) => [n.id, n]));
  for (const remote of remoteById.values()) {
    const existing = byId.get(remote.id);
    if (sendingNotes.has(remote.id)) continue; // its own save settles which one is newer
    if (existing && isOwnOlderNote(existing, remote, unsure.get(remote.id))) {
      byId.set(remote.id, keptOverRow(existing, remote)); // sent again below
    } else if (!existing || remote.updatedAt > existing.updatedAt) byId.set(remote.id, withServerNote(existing, remote));
  }
  state.notes = [...byId.values()];
  writeJson(KEY_NOTES, state.notes);
  // The pull showed what the server has: that settles them, but not what is on its way now.
  forgetSent('notes', [...unsure].filter(([id]) => !sendingNotes.has(id)));
  notify();

  // Push what this device has that the server lacks: notes written before
  // sign-in or before Personal, and edits whose earlier POST failed.
  if (!state.auth.entitlements.notebookSync) return;
  const newer = (n) => {
    const remote = remoteById.get(n.id);
    return !remote || n.updatedAt > remote.updatedAt;
  };
  const toSave = state.notes.filter((n) => !n.deletedAt && newer(n)).map((n) => n.id);
  const toDelete = state.notes.filter((n) => n.deletedAt && remoteById.has(n.id) && !remoteById.get(n.id).deletedAt && newer(n));
  for (let i = 0; i < toSave.length && canSendNotes(); i += 100) await sendNoteBatch(new Set(toSave.slice(i, i + 100)));
  for (const n of toDelete) await sendNote(n.id);
}

/** Save up to 100 notes in one request. An edit made meanwhile is sent on its own afterwards. */
async function sendNoteBatch(ids) {
  const sent = state.notes.filter((n) => ids.has(n.id) && !n.deletedAt && !sendingNotes.has(n.id));
  if (!sent.length) return;
  for (const n of sent) sendingNotes.add(n.id);
  const earlier = new Map(unanswered.notes);
  rememberSent('notes', sent, noteContent);
  const at = era;
  let edited = [];
  try {
    const rows = await accountFetch('/api/notes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      body: JSON.stringify({ notes: sent })
    }).then(async (r) => {
      if (!r.ok) return new Map();
      const { notes, skipped } = await r.json();
      recordNoteSync((notes || []).map((n) => n.id), skipped);
      return new Map((notes || []).map((n) => [n.id, n]));
    }).catch(() => new Map());
    if (at !== era) return;
    edited = sent.filter((n) => settleNote(n, rows.get(n.id), earlier.get(n.id)));
    forgetSent('notes', [...unanswered.notes].filter(([id]) => rows.has(id)));
    writeJson(KEY_NOTES, state.notes);
    notify();
  } finally {
    for (const n of sent) sendingNotes.delete(n.id);
  }
  await Promise.all(edited.map((n) => sendNote(n.id)));
}

/**
 * A request about the account this page is signed in to, or would be if it could be reached. The server
 * refuses it (412) once the browser is on another.
 */
export async function accountFetch(path, init = {}) {
  const id = accountHere() ?? '';
  const res = await fetch(path, {
    ...init,
    credentials: 'include',
    headers: { 'x-obc-account': id, ...init.headers } // a caller can name the account it is for
  });
  if (res.status === 412) hydrateAccount().catch(() => {});
  return res;
}

let gaveWay = null; // { id, me, demoted }: a Me chosen here that gave way on signing in, until the news says so
const notMe = (p) => ({ ...p, isSelf: false, relationship: p.relationship === 'self' ? null : p.relationship, updatedAt: stampAfter(p) });
/** The moment and place of birth, whatever name was typed. */
const birthOf = (p) => personFingerprint({ ...p, name: '' });

/**
 * `me` is the account's Me. Anyone else marked Me here gives way: added while signed out (`guests`) with
 * the same birth, they are the same person; otherwise they stay as someone else.
 */
function oneMe(me, guests) {
  const same = new Map();
  for (const p of state.people) {
    if (p === me || !p.isSelf || p.deletedAt) continue;
    if (guests.has(p.id) && birthOf(p) && birthOf(p) === birthOf(me)) {
      same.set(p.id, me.id);
      me.notes ||= p.notes;
    }
    else gaveWay = { id: p.id, me: me.name, demoted: p.name };
  }
  state.people = state.people.filter((p) => !same.has(p.id)).map((p) => (p !== me && p.isSelf && !p.deletedAt ? notMe(p) : p));
  followMerged(same);
}

/**
 * Choosing a Me while signed out doesn't change who the account's Me is: put them back before the
 * account's people are saved (`returning`: that account signs in again) or set aside.
 */
function accountsMeBack(returning) {
  const { me, ...rest } = browserAccount;
  if (!me) return;
  setBrowserAccount(rest);
  const was = state.people.find((p) => p.id === me.id && !p.deletedAt && !p.isSelf);
  if (!was) return;
  const back = { ...was, isSelf: true, relationship: me.relationship, updatedAt: was.updatedAt === me.changedAt ? me.updatedAt : stampAfter(was) };
  state.people = state.people.map((p) => (p === was ? back : !returning && p.isSelf && !p.deletedAt && !guestIds.has(p.id) ? notMe(p) : p));
  if (returning) oneMe(back, guestIds);
  writeJson(KEY_PEOPLE, state.people);
  writeJson(KEY_NOTES, state.notes);
}

/** The account that is signed in now takes over this browser. Another account's data is set aside first. */
function ownBrowser(userId) {
  if (browserAccount?.id === userId) {
    accountsMeBack(true);
    if (guestIds.size) setGuestIds([]);
    if (browserAccount.out) setBrowserAccount({ id: userId, joined: browserAccount.joined });
    return;
  }
  if (browserAccount?.id) {
    accountsMeBack(false);
    setAside(browserAccount.id);
  }
  // Claimed before the first sync, which may not get through: what is added from now on is this account's.
  if (browserAccount?.id !== null) setBrowserAccount({ id: userId, joined: false });
  const mine = state.setAside[userId];
  if (mine) {
    const guests = new Set(state.people.map((p) => p.id));
    const have = new Set([...state.people, ...state.notes].map((r) => r.id));
    state.people = [...state.people, ...mine.people.filter((p) => !have.has(p.id))];
    state.notes = [...state.notes, ...mine.notes.filter((n) => !have.has(n.id))];
    const me = state.people.find((p) => p.isSelf && !p.deletedAt && !guests.has(p.id));
    if (me) oneMe(me, guests);
    writeSetAside({ ...state.setAside, [userId]: undefined });
    writeJson(KEY_PEOPLE, state.people);
    writeJson(KEY_NOTES, state.notes);
  }
}

function writeSetAside(next) {
  state.setAside = Object.fromEntries(Object.entries(next).filter(([, v]) => v?.people.length || v?.notes.length));
  if (Object.keys(state.setAside).length) writeJson(KEY_SET_ASIDE, state.setAside);
  else removeItem(KEY_SET_ASIDE);
}

/**
 * Put everything here that belongs to `accountId` out of the way: off the screen and never uploaded.
 * What was added since that account signed out stays, for whoever is signing in.
 */
function setAside(accountId) {
  const stays = (r) => guestIds.has(r.id);
  const notesStay = (n) => stays(n) && [n.personId, n.otherPersonId].every((id) => !id || guestIds.has(id));
  const isReal = (p) => !String(p.id).startsWith('sample-');
  const before = state.setAside[accountId] ?? { people: [], notes: [] };
  const people = state.people.filter((p) => isReal(p) && !stays(p));
  const notes = state.notes.filter((n) => !notesStay(n)); // removals too, or they would come back with the account
  const ids = new Set([...people, ...notes].map((r) => r.id));
  writeSetAside({
    ...state.setAside,
    [accountId]: {
      people: [...people, ...before.people.filter((p) => !ids.has(p.id))],
      notes: [...notes, ...before.notes.filter((n) => !ids.has(n.id))]
    }
  });
  const keptPeople = state.people.filter(stays);
  const keptNotes = state.notes.filter(notesStay);
  forgetBrowserData();
  state.people = keptPeople;
  state.notes = keptNotes;
  state.activePersonId = keptPeople.find((p) => !p.deletedAt)?.id ?? null;
  writeJson(KEY_PEOPLE, state.people);
  writeJson(KEY_NOTES, state.notes);
  if (state.activePersonId) try { localStorage.setItem(KEY_ACTIVE, state.activePersonId); } catch {}
}

let unsavedOf = null; // the account that the charts open here without being saved belong to; null: a visitor's, or a shared link's

/** Unsaved charts go with their account. A visitor's become `userId`'s on signing in. */
function unsavedNowOf(userId) {
  if (unsavedOf && unsavedOf !== userId && (state.ephemeralPerson || state.bondEphemeral || state.teamUnsaved.length)) {
    dropUnsaved();
    era++; // one may be on screen
  }
  unsavedOf = userId;
}

/** Someone typed into Team without saving them. */
export function addUnsavedMember(member) {
  state.teamUnsaved = [...state.teamUnsaved, member];
  unsavedOf = accountHere();
}

function dropUnsaved() {
  unsavedOf = null;
  state.ephemeralPerson = null;
  state.bondEphemeral = null;
  state.teamUnsaved = [];
}

/** Drop the people, notes, preferences and unfinished saves held here, in memory and in storage. */
function forgetBrowserData() {
  era++;
  gaveWay = null;
  state.people = [];
  state.notes = [];
  state.activePersonId = null;
  state.syncCursor = '';
  state.syncFailed = false;
  state.peopleRead = false;
  state.signedInNews = null;
  state.notesNotSynced = new Map();
  state.bondPair = { aId: null, bId: null, context: 'romantic' };
  unanswered.notes.clear();
  unanswered.people.clear();
  // The next account must not inherit "let my AI read new notes" from this one.
  state.prefs = { ...DEFAULT_PREFS, vedicStyle: state.prefs.vedicStyle };
  prefEdits.clear();
  prefsSaved = prefEdit;
  prefsRead = false;
  prefsStamp = undefined;
  for (const key of [KEY_PEOPLE, KEY_NOTES, KEY_ACTIVE, KEY_PREFS, KEY_NEW_NOTES_OFF, KEY_UNANSWERED, KEY_SYNC_CURSOR]) removeItem(key);
  setGuestIds([]);
}

/** Removals another account hasn't heard of yet stay for it, whatever becomes of the rest. They hold no birth details. */
function removalsOnly() {
  const gone = (r) => r.deletedAt;
  return Object.fromEntries(Object.entries(state.setAside).map(([id, { people, notes }]) => [id, { people: people.filter(gone), notes: notes.filter(gone) }]));
}

/** What another account left in this browser: how many charts and notes. */
export function setAsideCount() {
  const all = Object.values(state.setAside);
  return {
    people: all.reduce((n, a) => n + a.people.filter((p) => !p.deletedAt).length, 0),
    notes: all.reduce((n, a) => n + a.notes.filter((x) => !x.deletedAt).length, 0)
  };
}

/** Add what another account left here to this one. Hidden from AI again, and nobody in it is Me. Returns how many, or null when this account can't be reached. */
export async function addSetAside() {
  if (!joined()) await syncPeopleWithServer().catch(() => {});
  if (!joined()) return null;
  const added = { people: 0, notes: 0 };
  const now = new Date().toISOString();
  const mine = new Map(getLivePeople().map((p) => [personFingerprint(p), p.id]));
  const moved = new Map();
  const have = new Map([...state.people, ...state.notes].map((r) => [r.id, r]));
  for (const { people, notes } of Object.values(state.setAside)) {
    for (const p of people) {
      if (p.deletedAt) continue;
      const print = personFingerprint(p);
      const twin = print && mine.get(print); // no print: birth details that can't be read match no one
      if (twin && twin !== p.id) moved.set(p.id, twin);
      if (twin || (have.has(p.id) && !have.get(p.id).deletedAt)) continue;
      const relationship = p.relationship === 'self' ? null : p.relationship;
      added.people++;
      mine.set(print, p.id);
      state.people = [
        ...state.people.filter((x) => x.id !== p.id),
        { ...p, relationship, isSelf: false, aiAccess: false, updatedAt: stampAfter(have.get(p.id) ?? { updatedAt: now }) }
      ];
      have.set(p.id, p);
    }
    for (const n of notes) {
      if (n.deletedAt || (have.has(n.id) && !have.get(n.id).deletedAt)) continue;
      added.notes++;
      state.notes = [...state.notes.filter((x) => x.id !== n.id), { ...n, aiAccess: false, updatedAt: stampAfter(have.get(n.id) ?? { updatedAt: now }) }];
      have.set(n.id, n);
    }
  }
  followMerged(moved);
  writeSetAside(removalsOnly());
  writeJson(KEY_PEOPLE, state.people);
  writeJson(KEY_NOTES, state.notes);
  notify();
  await syncPeopleWithServer().catch(() => {});
  await pullNotesFromServer().catch(() => {});
  return added;
}

export function removeSetAside() {
  const have = new Set(state.people.map((p) => p.id));
  for (const { people } of Object.values(state.setAside)) {
    for (const p of people) if (!have.has(p.id)) setPinnedCities(p.id, []);
  }
  writeSetAside(removalsOnly());
  notify();
}

/**
 * What would be lost by clearing this browser: people and notes the account doesn't have as they are
 * here. `checked` is false when the account could not be asked.
 */
export async function onlyOnThisDevice() {
  if (!state.auth.authenticated) return { checked: true, people: getLivePeople().length, notes: getLiveNotes().length };
  try {
    await syncPeopleWithServer();
    await pullNotesFromServer();
    const [reply, notesById] = await Promise.all([requestSync([], ''), readServerNotes()]);
    if (!reply || !notesById) return { checked: false, people: 0, notes: 0 };
    const rows = new Map(reply.changes.map((w) => [w.id, w]));
    const saved = (p) => rows.has(p.id) && !rows.get(p.id).deletedAt && personContent(wireToPerson(rows.get(p.id), p)) === personContent(p);
    const people = getLivePeople().filter((p) => !saved(p)).length;
    // Text that came with an imported person is kept on this device only.
    const imported = getLivePeople().filter((p) => p.notes).length;
    const notes = getLiveNotes().filter((n) => !notesById.has(n.id) || noteContent(notesById.get(n.id)) !== noteContent(n)).length;
    return { checked: true, people, notes: notes + imported };
  } catch {
    return { checked: false, people: 0, notes: 0 };
  }
}

/** Settings about how the site looks here, not about anyone's charts: clearing the browser leaves them. */
const KEPT_ON_CLEAR = /theme|primer|starthere|lens|last_system|last_active_system/;

/** Delete every chart, note and account trace from this browser. The account itself is untouched. */
export function clearBrowser() {
  dropUnsaved();
  forgetBrowserData();
  writeSetAside({});
  for (const storage of ['localStorage', 'sessionStorage']) {
    try {
      const s = globalThis[storage];
      const keys = Array.from({ length: s.length }, (_, i) => s.key(i));
      for (const key of keys) {
        if (/^(obc_|natal|ohd-)/.test(key) && !KEPT_ON_CLEAR.test(key) && key !== KEY_ACCOUNT) s.removeItem(key);
      }
    } catch {}
  }
  setBrowserAccount(null); // last: other tabs follow this key
  notify();
}

const signedOutAuth = () => ({
  ...state.auth, authenticated: false, unreachable: false, offline: false, user: null,
  entitlements: entitlementsFor(null, { PERSONAL_OPEN_BETA: 'true' })
});

/** End the session, then clear this browser if asked. False when the server could not be told: nothing changed. */
export async function signOut({ clear = false } = {}) {
  const res = await fetch('/api/auth/sign-out', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: '{}'
  }).catch(() => null);
  await res?.text().catch(() => {});
  if (!res?.ok) return false;
  era++;
  unsavedNowOf(null);
  state.auth = signedOutAuth();
  if (clear) clearBrowser();
  else if (browserAccount) accountIsOut();
  notify();
  await hydrateAccount();
  return true;
}

// Another tab signed in, signed out or cleared this browser: show what is here now, not the last account's.
globalThis.addEventListener?.('storage', (e) => {
  if (e.key !== KEY_ACCOUNT && e.key !== null) return;
  const next = readJson(KEY_ACCOUNT, null);
  const same = (next?.id ?? null) === (browserAccount?.id ?? null);
  // The other tab's first sync merged what is here into the account: this tab's list is an old one.
  const merged = next?.joined && !browserAccount?.joined;
  const wasOut = Boolean(browserAccount?.out);
  browserAccount = next;
  if (same && next && !merged && Boolean(next.out) === wasOut) return;
  era++;
  gaveWay = null;
  if (next) unsavedNowOf(next.out ? null : next.id ?? null);
  else dropUnsaved();
  state.peopleRead = false;
  state.people = readJson(KEY_PEOPLE, []);
  state.notes = readJson(KEY_NOTES, []);
  state.activePersonId = readItem(KEY_ACTIVE) || null;
  state.prefs = { ...DEFAULT_PREFS, ...readJson(KEY_PREFS, {}) };
  state.syncCursor = readItem(KEY_SYNC_CURSOR) || '';
  state.setAside = readJson(KEY_SET_ASIDE, {});
  state.notesNotSynced = new Map();
  guestIds = new Set(readJson(KEY_GUEST_IDS, []));
  if (!same || !next) { // what the same account has not answered yet is still to be saved
    unanswered.notes.clear();
    unanswered.people.clear();
  }
  prefEdits.clear();
  prefsSaved = prefEdit;
  prefsRead = false;
  state.auth = { ...signedOutAuth(), loaded: false };
  notify();
  hydrateAccount().catch(() => {});
});

export async function hydrateAccount() {
  const at = era;
  try {
    refreshStagingFromHealth().catch(() => {});
    const res = await fetch('/api/me', {
      credentials: 'include',
      headers: { accept: 'application/json' }
    });
    if (res.status === 503) {
      const seconds = Number(res.headers.get('retry-after') ?? NaN);
      state.auth = { ...state.auth, loaded: true, unreachable: true, retryAfterMs: (Number.isFinite(seconds) ? seconds : 30) * 1000 };
      notify();
      return;
    }
    if (!res.ok) throw new Error('offline');
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) throw new Error('not-json');
    const data = await res.json();
    if (at !== era) return; // signed out or switched since: a newer load answers
    unsavedNowOf(data.authenticated && data.user ? data.user.id : null);
    const back = browserAccount?.out; // signed out here, or found signed out, and now signed in again
    if (data.authenticated && data.user) ownBrowser(data.user.id);
    else if (browserAccount && !browserAccount.out) accountIsOut();
    state.auth = {
      loaded: true,
      authenticated: Boolean(data.authenticated),
      emailFrom: data.emailFrom ?? state.auth.emailFrom,
      unreachable: false,
      user: data.user || null,
      entitlements: data.entitlements || entitlementsFor(null, { PERSONAL_OPEN_BETA: 'true' }),
      usage: data.usage || state.auth.usage
    };
    notify();
    if (state.auth.authenticated) {
      // A browser this account already knows needs no first sync before its notes.
      const known = joined();
      if (known && back) {
        state.signedInNews = { added: 0, ...whoGaveWay() };
      }
      await Promise.allSettled([
        syncPeopleWithServer(), // a first sync brings the notes too
        known ? pullNotesFromServer() : null,
        syncPrefs({ reread: true })
      ]);
      if (state.auth.user?.id === data.user.id && !state.syncFailed) {
        state.accountRead = era;
        notify();
      }
    }
  } catch {
    // Graceful fallback for static Vite preview without Worker. `offline`: the account wasn't read,
    // so nobody can say who is signed in (Ask history keeps its owner until it can).
    state.auth = {
      ...state.auth,
      loaded: true,
      unreachable: false,
      offline: true
    };
    notify();
  }
}

/** Load the account. In an outage, try again when the server says to, up to `retries` times. */
export async function hydrateAccountWithRetry(retries = 3) {
  await hydrateAccount();
  for (let left = retries; left > 0 && state.auth.unreachable; left--) {
    await new Promise((resolve) => setTimeout(resolve, state.auth.retryAfterMs));
    if (state.auth.unreachable) await hydrateAccount(); // Settings can have tried already
  }
}

/** What the account button in the header says. */
export function accountLabel(auth) {
  if (auth.unreachable) return 'Can\u2019t reach your account';
  return auth.authenticated && auth.user ? (auth.user.email?.split('@')[0] || 'Account') : 'Sign in';
}
