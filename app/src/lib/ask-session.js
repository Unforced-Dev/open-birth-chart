/**
 * Recent Ask exchanges for this browser tab, so an answer is never lost by clicking away.
 *
 * - A question runs here, not in the drawer: closing the drawer doesn't cancel it, and the answer
 *   lands in this list when it arrives.
 * - Finished exchanges are kept in sessionStorage (this tab only, gone when it closes), stamped with
 *   the account they belong to. Signing out, signing in, or switching account clears them, and a
 *   reply that comes back after such a change is dropped. While the account isn't known (still
 *   loading, unreachable, or /api/me couldn't be read) nothing is cleared, and stored answers wait.
 * - An exchange about a saved person who has since been removed is dropped.
 * - While the account is unknown, new answers live in memory only and storage isn't rewritten; it is
 *   brought up to date (people removed meanwhile filtered out) once the account is known.
 * - The chart context an exchange was asked from (envelope, people) stays in memory only, to ask
 *   again or continue in your own AI; it is never written to storage.
 */

import { getState, getLivePeople, subscribe } from './store.js';

const STORAGE_KEY = 'natal_ask_recent_v1';
const MAX_KEPT = 6;

let owner = null; // account key the list belongs to; null until the account is known
let generation = 0; // goes up whenever the list is cleared, so late replies for an old list are dropped
let exchanges = []; // newest first
const contexts = new Map(); // exchange id -> the chart context (memory only)
const pending = new Map(); // exchange id -> promise that settles when it finishes
const listeners = new Set();

/** The account key Ask history belongs to, or null while it isn't known. */
export function askOwnerKey(auth) {
  if (!auth?.loaded || auth.unreachable || auth.offline) return null;
  if (!auth.authenticated) return 'signed-out';
  return `acct:${auth.user?.id || auth.user?.email || 'account'}`;
}

function storage() {
  try { return globalThis.sessionStorage || null; } catch { return null; }
}

function persist() {
  const s = storage();
  // Until the account is known, the tab's stored answers are left as they are: they may be this
  // account's, and an offline page load must not wipe them.
  if (!s || !owner) return;
  try {
    const live = new Set(getLivePeople().map((p) => p.id));
    const done = exchanges.filter((x) => x.status !== 'pending' && (x.personIds || []).every((id) => live.has(id)));
    if (!done.length) s.removeItem(STORAGE_KEY);
    else s.setItem(STORAGE_KEY, JSON.stringify({ owner, exchanges: done }));
  } catch { /* storage full or blocked: memory still has it */ }
}

function restore() {
  const s = storage();
  if (!s) return { owner: null, exchanges: [] };
  try {
    const data = JSON.parse(s.getItem(STORAGE_KEY) || 'null');
    if (!data || typeof data.owner !== 'string' || !Array.isArray(data.exchanges)) return { owner: null, exchanges: [] };
    return { owner: data.owner, exchanges: data.exchanges.filter((x) => x && typeof x.id === 'string' && typeof x.question === 'string') };
  } catch {
    return { owner: null, exchanges: [] };
  }
}

// What a previous page load in this tab left, waiting for the account to be known.
let restored = restore();

function notify() {
  for (const fn of listeners) {
    try { fn(); } catch {}
  }
}

function clearAll() {
  exchanges = [];
  contexts.clear();
  pending.clear();
  generation++;
}

/** Follow the account: a different account (or signing in or out) clears the list. */
export function followAccount(auth = getState().auth) {
  const key = askOwnerKey(auth);
  if (key === null || key === owner) return;
  if (owner === null) {
    // First time the account is known on this page: keep what this tab had for the same account,
    // and anything asked while it was loading.
    const kept = restored.owner === key ? restored.exchanges : [];
    restored = { owner: null, exchanges: [] };
    const ids = new Set(exchanges.map((x) => x.id));
    exchanges = [...exchanges, ...kept.filter((x) => !ids.has(x.id))].slice(0, MAX_KEPT);
    owner = key;
  } else {
    owner = key;
    clearAll();
  }
  persist();
  notify();
}

/** Drop exchanges about a saved person who has been removed, from memory and from the tab. */
function dropRemovedPeople() {
  const live = new Set(getLivePeople().map((p) => p.id));
  const kept = exchanges.filter((x) => (x.personIds || []).every((id) => live.has(id)));
  if (kept.length === exchanges.length) return;
  exchanges = kept;
  for (const key of contexts.keys()) if (!exchanges.some((x) => x.id === key)) contexts.delete(key);
  persist();
  notify();
}

subscribe(() => {
  followAccount();
  dropRemovedPeople();
});

/** Exchanges shown now (newest first): none while the account is unknown or about a removed person. */
export function getAskExchanges() {
  if (owner === null && !exchanges.length) return [];
  const live = new Set(getLivePeople().map((p) => p.id));
  return exchanges.filter((x) => (x.personIds || []).every((id) => live.has(id)));
}

export function getAskExchange(id) {
  return getAskExchanges().find((x) => x.id === id) || null;
}

export function getAskContext(id) {
  return contexts.get(id) || null;
}

/** Settles when the exchange finishes (at once if it already has, or is unknown). */
export function whenAskSettles(id) {
  return pending.get(id) || Promise.resolve();
}

export function onAskChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function update(id, patch) {
  const idx = exchanges.findIndex((x) => x.id === id);
  if (idx < 0) return;
  exchanges[idx] = { ...exchanges[idx], ...patch };
  persist();
  notify();
}

export function markAskSeen(id) {
  const x = exchanges.find((e) => e.id === id);
  if (x && !x.seen && x.status !== 'pending') update(id, { seen: true });
}

export function markAskSaved(id) {
  update(id, { saved: true });
}

let seq = 0;

/**
 * Start an exchange. `run()` does the request and resolves to the finished fields
 * (`{ status, answer?, message?, remainingDay?, note? }`); it is not cancelled when a view closes.
 * Returns the exchange id; `whenAskSettles(id)` waits for it.
 */
export function startAsk({ question, targetLabel = null, personIds = [], context = null }, run) {
  const id = `ask_${Date.now().toString(36)}_${(++seq).toString(36)}`;
  const gen = generation;
  exchanges = [{
    id,
    question: String(question),
    targetLabel: targetLabel ? String(targetLabel) : null,
    personIds: personIds.filter(Boolean),
    status: 'pending',
    seen: false,
    saved: false,
    at: Date.now()
  }, ...exchanges].slice(0, MAX_KEPT);
  if (context) contexts.set(id, context);
  for (const key of contexts.keys()) if (!exchanges.some((x) => x.id === key)) contexts.delete(key);
  notify();
  const done = Promise.resolve()
    .then(run)
    .catch(() => ({ status: 'failed' }))
    .then((result) => {
      pending.delete(id);
      if (gen !== generation) return; // the account changed meanwhile: this answer isn't theirs to see
      update(id, { ...result, status: result?.status || 'failed' });
    });
  pending.set(id, done);
  return id;
}

/** Forget this page's list and read the tab's storage again, as a fresh page load would (tests). */
export function resetAskSession() {
  clearAll();
  owner = null;
  restored = restore();
  notify();
}
