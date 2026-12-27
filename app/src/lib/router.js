/**
 * Client-side History API router + share-URL decoding.
 */

import { decodeShareUrl } from '@natal/contract';

export const KNOWN_ROUTES = Object.freeze([
  '/', '/chart', '/human-design', '/astrology', '/vedic', '/astrocartography', '/places', '/gene-keys', '/hexagrams', '/compare', '/all-systems',
  '/timing', '/bond', '/connections', '/team', '/people', '/notebook',
  '/connect', '/connect-ai', '/folio', '/personal', '/settings', '/privacy', '/method'
]);

const listeners = new Set();

export function currentLocation() {
  const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
  const search = window.location.search || '';
  const hash = window.location.hash || '';
  return { pathname, search, hash, params: new URLSearchParams(search) };
}

export function navigate(to, { replace = false } = {}) {
  const url = typeof to === 'string' ? to : '/';
  if (replace) window.history.replaceState({}, '', url);
  else window.history.pushState({}, '', url);
  window.scrollTo({ top: 0, behavior: 'auto' });
  for (const fn of listeners) fn(currentLocation());
}

/** One `key=value` of a location hash (`#chapter=…&x=…`), decoded; null when absent or malformed. */
export function hashParam(hash, key) {
  for (const part of String(hash || '').replace(/^#/, '').split('&')) {
    const i = part.indexOf('=');
    if (i < 0 || part.slice(0, i) !== key) continue;
    try {
      return decodeURIComponent(part.slice(i + 1)) || null;
    } catch {
      return null;
    }
  }
  return null;
}

export function onRouteChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function startRouter() {
  window.addEventListener('popstate', () => {
    for (const fn of listeners) fn(currentLocation());
  });
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target?.closest?.('a[href]');
    if (!a) return;
    if (a.target === '_blank' || a.hasAttribute('download') || a.dataset.native === 'true') return;
    const href = a.getAttribute('href');
    if (!href || href.startsWith('http://') || href.startsWith('https://') || href.startsWith('mailto:') || href.startsWith('#')) return;
    const pathOnly = href.split('?')[0].replace(/\/+$/, '') || '/';
    if (!KNOWN_ROUTES.includes(pathOnly)) return;
    e.preventDefault();
    navigate(href);
  });
}

const CHART_SHARE_PATHS = new Set([
  '/chart', '/human-design', '/astrology', '/vedic', '/astrocartography', '/places', '/gene-keys', '/hexagrams', '/compare', '/all-systems', '/team'
]);

const OHD_VIEW_TO_PATH = Object.freeze({
  chart: '/human-design',
  hd: '/human-design',
  'human-design': '/human-design',
  bodygraph: '/human-design',
  team: '/team',
  astrology: '/astrology',
  tropical: '/astrology',
  vedic: '/vedic',
  jyotish: '/vedic',
  astrocartography: '/astrocartography',
  places: '/astrocartography',
  'gene-keys': '/gene-keys',
  hexagrams: '/gene-keys',
  gk: '/gene-keys',
  compare: '/compare',
  'all-systems': '/compare',
  transits: '/timing',
  timeline: '/timing',
  timing: '/timing',
  connection: '/bond',
  connections: '/bond',
  bond: '/bond'
});

const BOND_CONTEXT_SET = new Set(['romantic', 'friend', 'family', 'cofounder']);
const LEGACY_BIRTH_KEYS = ['d', 't', 'tz', 'n', 'place', 'lat', 'lon', 'iana', 'tu', 'tc', 'tw'];

/** Pad 1-digit hour strings like `9:30` -> `09:30` for legacy OHD share links. */
export function padLegacyTime(raw) {
  if (typeof raw !== 'string') return raw;
  const m = /^\s*(\d):([0-5]\d)\s*$/.exec(raw);
  return m ? `0${m[1]}:${m[2]}` : raw;
}

/**
 * Normalize legacy OHD query params (1-digit `t` hours, `city` alias for `place`)
 * into a fresh URLSearchParams instance without mutating the caller's input.
 */
export function normalizeShareParams(search) {
  const params = new URLSearchParams(typeof search === 'string' ? search : (search || ''));
  for (const prefix of ['', 'a.', 'b.']) {
    const tKey = `${prefix}t`;
    if (params.has(tKey)) {
      const padded = padLegacyTime(params.get(tKey));
      if (padded !== params.get(tKey)) params.set(tKey, padded);
    }
    const cityKey = `${prefix}city`;
    const placeKey = `${prefix}place`;
    if (params.has(cityKey) && !params.has(placeKey)) {
      const city = params.get(cityKey);
      if (city) params.set(placeKey, city);
      params.delete(cityKey);
    }
  }
  return params;
}

/**
 * Pure decoder for legacy OHD root share links hitting `/` with `?d=...`
 * (or partner pair `?a.d=...&b.d=...`), including `t=9:30`, `city=...`,
 * `view=...`, and `connect=1`.
 *
 * Returns null for bare `/` or any non-root / non-birth URL so `/` keeps its
 * exact existing behavior when no `?d=` birth payload is present.
 */
export function resolveLegacyOhdRootShare(pathname, search) {
  const path = String(pathname || '/').replace(/\/+$/, '') || '/';
  if (path !== '/' || !search) return null;

  const params = normalizeShareParams(search);
  const hasSingleBirth = params.has('d');
  const hasBondPair = params.has('a.d') && params.has('b.d');
  if (!hasSingleBirth && !hasBondPair) return null;

  const isConnectInvite = params.get('connect') === '1';
  const legacyView = (params.get('view') || '').trim().toLowerCase() || null;

  params.delete('connect');
  params.delete('view');

  let targetPath = '/human-design';
  if (isConnectInvite || hasBondPair) {
    targetPath = '/bond';
  } else if (legacyView && OHD_VIEW_TO_PATH[legacyView]) {
    targetPath = OHD_VIEW_TO_PATH[legacyView];
  }

  try {
    if (targetPath === '/bond') {
      const hasPartner = hasBondPair || (hasSingleBirth && params.has('b.d'));
      if (hasPartner) {
        if (hasSingleBirth && !params.has('a.d')) {
          for (const key of LEGACY_BIRTH_KEYS) {
            if (params.has(key)) {
              params.set(`a.${key}`, params.get(key));
              params.delete(key);
            }
          }
        }
        const qs = params.toString();
        const decoded = decodeShareUrl(`/bond?${qs}`);
        if (!decoded.a || !decoded.b) return null;
        return {
          targetPath: '/bond',
          targetUrl: `/bond?${qs}`,
          route: 'bond',
          decoded,
          isConnectInvite,
          legacyView
        };
      }
      // Single-birth OHD invite (`/?d=...&connect=1` or `/?d=...&view=connection`):
      // decode the sender as Person B so `/bond` compares against the viewer's chart.
      const qs = params.toString();
      const decoded = decodeShareUrl(`/chart?${qs}`);
      if (!decoded.person) return null;
      const rawCtx = params.get('ctx');
      const context = rawCtx && BOND_CONTEXT_SET.has(rawCtx) ? rawCtx : 'friend';
      return {
        targetPath: '/bond',
        targetUrl: '/bond',
        route: 'bond',
        decoded: {
          ...decoded,
          route: 'bond',
          a: null,
          b: decoded.person,
          context
        },
        isConnectInvite: true,
        legacyView
      };
    }

    const qs = params.toString();
    const decodeRoute = targetPath === '/timing' ? '/timing' : '/chart';
    const decoded = decodeShareUrl(`${decodeRoute}?${qs}`);
    if (!decoded.person) return null;
    return {
      targetPath,
      targetUrl: `${targetPath}?${qs}`,
      route: decoded.route,
      decoded,
      isConnectInvite: false,
      legacyView
    };
  } catch {
    return null;
  }
}

/** Pure share-URL decoder for known chart, timing, and bond paths. */
export function tryDecodeShareUrl(pathname, search) {
  if (!search) return null;
  const path = String(pathname || '/').replace(/\/+$/, '') || '/';
  const decodePath = CHART_SHARE_PATHS.has(path)
    ? '/chart'
    : (path === '/timing' ? '/timing' : (path === '/bond' || path === '/connections' ? '/bond' : null));
  if (!decodePath) return null;
  const qs = normalizeShareParams(search).toString();
  if (!qs) return null;
  try {
    return decodeShareUrl(`${decodePath}?${qs}`);
  } catch {
    return null;
  }
}

/**
 * Safely decode a natal share URL (`/chart?...`, single-system routes, `/timing?...`, `/bond?...`).
 * Returns null if the current path is not a share URL or has no birth params.
 */
export function tryDecodeCurrentShareUrl() {
  const { pathname, search } = currentLocation();
  return tryDecodeShareUrl(pathname, search);
}
