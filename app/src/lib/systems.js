/**
 * Canonical single-system chart routes, in the order the app shows them everywhere, after All Systems
 * (Astrology → Human Design → Gene Keys → Astrocartography → Vedic; Vedic last so it
 * stays available without getting in the way).
 */
export const SINGLE_SYSTEMS = Object.freeze([
  {
    slug: 'astrology',
    path: '/astrology',
    system: 'tropical',
    label: 'Astrology',
    entryTitle: 'Astrology chart',
    pageTitle: 'Astrology — Open Birth Chart'
  },
  {
    slug: 'human-design',
    path: '/human-design',
    system: 'hd',
    label: 'Human Design',
    entryTitle: 'Human Design chart',
    pageTitle: 'Human Design — Open Birth Chart'
  },
  {
    slug: 'gene-keys',
    path: '/gene-keys',
    system: 'gk',
    label: 'Gene Keys',
    entryTitle: 'Gene Keys chart',
    pageTitle: 'Gene Keys — Open Birth Chart'
  },
  {
    slug: 'astrocartography',
    path: '/astrocartography',
    system: 'places',
    label: 'Astrocartography',
    entryTitle: 'Astrocartography chart',
    pageTitle: 'Astrocartography — Open Birth Chart'
  },
  {
    slug: 'vedic',
    path: '/vedic',
    system: 'vedic',
    label: 'Vedic',
    entryTitle: 'Vedic chart',
    pageTitle: 'Vedic — Open Birth Chart'
  }
]);

export const COMPARE_TAB = Object.freeze({
  slug: 'compare',
  path: '/compare',
  system: 'compare',
  label: 'All Systems',
  entryTitle: 'All Systems chart',
  pageTitle: 'All Systems — Open Birth Chart'
});

/** All Systems comes first: it is where a new birth lands. */
export const ALL_CHART_TABS = Object.freeze([COMPARE_TAB, ...SINGLE_SYSTEMS]);

const HOST_DEFAULTS = Object.freeze({
  'openhumandesign.com': 'human-design',
  'www.openhumandesign.com': 'human-design'
});

/**
 * The view a first visit opens. All Systems everywhere; Human Design on openhumandesign.com, which
 * stays inert until that domain points at this app.
 */
export function defaultSystemForHost(hostname = globalThis.location?.hostname) {
  return Object.hasOwn(HOST_DEFAULTS, hostname ?? '') ? HOST_DEFAULTS[hostname] : COMPARE_TAB.slug;
}

export const CHART_PATHS = Object.freeze([
  '/chart',
  '/all-systems',
  '/places',
  ...ALL_CHART_TABS.map((t) => t.path)
]);

const LEGACY_SLUGS = Object.freeze({
  hexagrams: 'gene-keys',
  places: 'astrocartography',
  'all-systems': 'compare'
});

const BY_SLUG = new Map(ALL_CHART_TABS.map((t) => [t.slug, t]));
const BY_PATH = new Map(ALL_CHART_TABS.map((t) => [t.path, t]));

export function normalizeSystemSlug(slug) {
  if (!slug) return slug;
  return LEGACY_SLUGS[slug] || slug;
}

export function systemBySlug(slug) {
  return BY_SLUG.get(normalizeSystemSlug(slug)) || null;
}

export function systemByPath(pathname) {
  if (pathname === '/hexagrams') return BY_PATH.get('/gene-keys') || null;
  if (pathname === '/places') return BY_PATH.get('/astrocartography') || null;
  if (pathname === '/all-systems') return BY_PATH.get('/compare') || null;
  return BY_PATH.get(pathname) || null;
}

export function isSingleSystemSlug(slug) {
  const norm = normalizeSystemSlug(slug);
  return SINGLE_SYSTEMS.some((s) => s.slug === norm);
}

export function isChartRoute(pathname) {
  return pathname === '/hexagrams' || CHART_PATHS.includes(pathname);
}

/** Timing lenses, in the system order. `system` is the chart system each one follows. */
export const TIMING_LENSES = Object.freeze([
  Object.freeze({ id: 'all', label: 'All', system: null }),
  Object.freeze({ id: 'astrology', label: 'Astrology', system: 'tropical' }),
  Object.freeze({ id: 'hd', label: 'Human Design', system: 'hd' }),
  Object.freeze({ id: 'gene-keys', label: 'Gene Keys', system: 'gk' }),
  Object.freeze({ id: 'vedic', label: 'Vedic', system: 'vedic' })
]);
const LENS_ALIASES = Object.freeze({ 'human-design': 'hd', tropical: 'astrology', gk: 'gene-keys', genekeys: 'gene-keys' });

/** A `?system=` value as a lens id ('all' | 'astrology' | 'hd' | 'gene-keys' | 'vedic'), or null. */
export function normalizeTimingLens(value) {
  if (!value) return null;
  const v = LENS_ALIASES[String(value).toLowerCase()] || String(value).toLowerCase();
  return TIMING_LENSES.some((l) => l.id === v) ? v : null;
}

/** The lens Timing opens on after a chart system was viewed: its own lens, else All. */
export function timingLensForSystem(system) {
  return TIMING_LENSES.find((l) => l.system && l.system === system)?.id || 'all';
}
