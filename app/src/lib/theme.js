/**
 * Theme Controller (`system` | `light` | `dark`) for Open Birth Chart.
 *
 * Persists preference under `obc_theme_v1`, resolves against
 * `prefers-color-scheme: dark` when set to `'system'`, updates
 * `<html data-theme="light|dark">`, and notifies subscribers (header toggle,
 * settings select, and active SVG plates).
 */

export const THEME_STORAGE_KEY = 'obc_theme_v1';
export const LEGACY_OHD_THEME_KEY = 'bodygraph-theme';
const VALID_PREFS = new Set(['system', 'light', 'dark']);
const VALID_LEGACY_PREFS = new Set(['light', 'dark']);

let currentPref = 'system';
let printing = false; // while printing, everything (pages and plates) resolves to light
let mediaQuery = null;
let mediaBound = false;
let printBound = false;
const listeners = new Set();

function readStoredPref() {
  try {
    const raw = globalThis.localStorage?.getItem(THEME_STORAGE_KEY);
    if (raw && VALID_PREFS.has(raw)) return raw;
    const legacy = globalThis.localStorage?.getItem(LEGACY_OHD_THEME_KEY);
    if (legacy && VALID_LEGACY_PREFS.has(legacy)) return legacy;
  } catch {}
  return 'system';
}

function writeStoredPref(pref) {
  try {
    globalThis.localStorage?.setItem(THEME_STORAGE_KEY, pref);
  } catch {}
}

function systemPrefersDark() {
  try {
    if (typeof globalThis.matchMedia === 'function') {
      if (!mediaQuery) mediaQuery = globalThis.matchMedia('(prefers-color-scheme: dark)');
      return Boolean(mediaQuery.matches);
    }
  } catch {}
  return false;
}

function resolveTheme(pref = currentPref) {
  if (printing) return 'light';
  if (pref === 'dark') return 'dark';
  if (pref === 'light') return 'light';
  return systemPrefersDark() ? 'dark' : 'light';
}

function applyThemeToDom(resolved) {
  const root = globalThis.document?.documentElement;
  if (!root) return;
  root.setAttribute('data-theme', resolved);
  // The browser bar (and an installed app's status bar) follows the app's theme, not the OS
  const doc = globalThis.document;
  let meta = doc.querySelector?.('meta[name="theme-color"]');
  if (!meta && doc.createElement && doc.head) {
    meta = doc.createElement('meta');
    meta.setAttribute('name', 'theme-color');
    doc.head.append(meta);
  }
  meta?.setAttribute('content', resolved === 'dark' ? '#141210' : '#FAF8F4');
}

function notify(resolved, pref) {
  for (const cb of [...listeners]) {
    try { cb(resolved, pref); } catch {}
  }
}

function handleSystemChange() {
  if (currentPref !== 'system') return;
  const resolved = resolveTheme('system');
  applyThemeToDom(resolved);
  notify(resolved, currentPref);
}

/**
 * Read saved theme preference and apply synchronously before first paint.
 */
export function initTheme() {
  currentPref = readStoredPref();
  const resolved = resolveTheme(currentPref);
  applyThemeToDom(resolved);

  if (!mediaBound && typeof globalThis.matchMedia === 'function') {
    try {
      mediaQuery = globalThis.matchMedia('(prefers-color-scheme: dark)');
      if (mediaQuery.addEventListener) mediaQuery.addEventListener('change', handleSystemChange);
      else mediaQuery.addListener?.(handleSystemChange); // Safari < 14
      mediaBound = true;
    } catch {}
  }
  if (!printBound && typeof globalThis.addEventListener === 'function') {
    printBound = true;
    // Plates are drawn with the theme baked in, so re-draw them light for paper and back afterwards.
    const setPrinting = (on) => {
      if (printing === on) return;
      const before = resolveTheme();
      printing = on;
      const after = resolveTheme();
      applyThemeToDom(after);
      if (after !== before) notify(after, currentPref);
    };
    globalThis.addEventListener('beforeprint', () => setPrinting(true));
    globalThis.addEventListener('afterprint', () => setPrinting(false));
  }
  return resolved;
}

/** Returns user preference: `'system' | 'light' | 'dark'`. */
export function getThemePref() {
  return currentPref;
}

/** Returns currently active resolved theme: `'light' | 'dark'`. */
export function getResolvedTheme() {
  return resolveTheme(currentPref);
}

/** Set preference (`'system' | 'light' | 'dark'`), persist, apply, and notify. */
export function setThemePref(pref) {
  const nextPref = VALID_PREFS.has(pref) ? pref : 'system';
  const prevPref = currentPref;
  const prevResolved = resolveTheme(prevPref);
  printing = false; // a user choice always ends a print that never sent afterprint
  currentPref = nextPref;
  writeStoredPref(nextPref);
  const nextResolved = resolveTheme(nextPref);
  applyThemeToDom(nextResolved);
  if (nextPref !== prevPref || nextResolved !== prevResolved) {
    notify(nextResolved, nextPref);
  }
  return nextResolved;
}

/** Toggle immediately between resolved `'light'` and `'dark'`. */
export function toggleTheme() {
  const next = getResolvedTheme() === 'dark' ? 'light' : 'dark';
  return setThemePref(next);
}

/** Subscribe to theme changes: `cb(resolvedTheme, themePref)`. Returns unsubscribe fn. */
export function onThemeChange(cb) {
  if (typeof cb !== 'function') return () => {};
  listeners.add(cb);
  return () => listeners.delete(cb);
}
