/**
 * Public entry point for @natal/editorial.
 * Pure, DOM-free, clock-free exports safe for Node, Cloudflare Workers, and browsers.
 * Run `npm --workspace=packages/editorial run build` to compile `dist/corpus.json` and `dist/corpus.js`.
 */

export {
  ENTRY_KINDS,
  TRADITIONS,
  STATUSES,
  BOND_CONTEXTS,
  LICENSE,
  ALLOWED_FIELDS,
  ID_GRAMMAR_RE,
  extractFactSlots,
  normalizeEntry,
  validateEntry,
  validateCorpus
} from './schema.js';

export {
  STYLE_LIMITS,
  BANNED_WOO_AND_PREDICTION,
  BANNED_AI_CLICHES,
  BANNED_CONTRIVED_AND_SELFHELP,
  HEADLINE_SHAPES,
  BANNED_DOOM_HEADLINE_WORDS,
  BANNED_PROSE_JARGON,
  splitSentences,
  countSyllables,
  computeReadingGrade,
  findCertaintyAboutReader,
  scanTextForIpViolations,
  checkIpWall,
  lintEntry
} from './lint.js';

export {
  CYCLE_LOOKUP,
  candidatesForId,
  selectCorpus,
  resolve,
  getContextQuestion
} from './resolve.js';

export {
  SLOW_TRANSIT_BODIES,
  TRANSIT_NATAL_POINTS,
  ASPECT_FAMILIES,
  CYCLE_NAMES,
  DASHA_LORDS,
  ZODIAC_SIGNS,
  HD_TYPES,
  HD_AUTHORITIES,
  HD_PROFILES,
  VEDIC_NAKSHATRAS,
  SYSTEM_PLATES,
  HD_CHANNELS,
  BOND_HD_KEYS,
  BOND_SYN_BODIES,
  BOND_TIMING_STATES,
  PLACES_BODIES,
  PLACES_ANGLES,
  TAXONOMY,
  TAXONOMY_BY_ID,
  FAMILIES,
  SLICES,
  TAXONOMY_COUNTS,
  EXEMPLAR_IDS,
  isKnownTaxonomyId,
  getSliceManifest
} from './taxonomy.js';

// The compiled corpus is a build output (dist/ is gitignored), so it is not re-exported here:
// a fresh checkout must be able to import this module. After `npm run build`, import
// `@natal/editorial/corpus` (ES module) or `@natal/editorial/corpus.json`. The build itself
// (`@natal/editorial/build`) uses node:fs and stays out of this browser- and Worker-safe entry.
