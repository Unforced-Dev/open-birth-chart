/**
 * Deterministic, DOM-free editorial ID resolver.
 * Zero DOM, zero fetch, zero implicit clock, zero fs, zero engine imports.
 *
 * Rules:
 * - Default `{ allowReviewed: false }` renders ONLY `approved` entries.
 * - `{ allowReviewed: true }` permits `reviewed` entries for staging/review/tests.
 * - `draft` entries are NEVER rendered by `resolve()`.
 * - Unresolved IDs return `{ entry: null, fallback: true }` (honest facts-only fallback).
 *   Never fabricates prose.
 */

const ASPECT_TO_FAMILY = Object.freeze({
  conjunction: 'conjunction',
  conjunct: 'conjunction',
  square: 'hard',
  opposition: 'hard',
  hard: 'hard',
  trine: 'soft',
  sextile: 'soft',
  soft: 'soft'
});

const TRANSIT_PHASES = new Set([
  'upcoming',
  'approaching',
  'peak',
  'integrating',
  'past'
]);

/**
 * Exact cycle folding table.
 * Keys use normalized lowercase hyphenated body names (`north-node`).
 */
export const CYCLE_LOOKUP = Object.freeze({
  'jupiter.conjunction.jupiter': 'cycle.jupiter.return',
  'saturn.conjunction.saturn': 'cycle.saturn.return',
  'saturn.opposition.saturn': 'cycle.saturn.opposition',
  'saturn.square.saturn': 'cycle.saturn.square',
  'uranus.square.uranus': 'cycle.uranus.square',
  'uranus.opposition.uranus': 'cycle.uranus.opposition',
  'uranus.conjunction.uranus': 'cycle.uranus.return',
  'neptune.square.neptune': 'cycle.neptune.square',
  'pluto.square.pluto': 'cycle.pluto.square',
  'chiron.conjunction.chiron': 'cycle.chiron.return',
  'north-node.conjunction.north-node': 'cycle.nodal.return',
  'north-node.opposition.north-node': 'cycle.nodal.reversal'
});

const BOND_SYN_ORDER = Object.freeze({
  sun: 0,
  moon: 1,
  mercury: 2,
  venus: 3,
  mars: 4,
  saturn: 5
});

function normalizeBody(body) {
  const lower = body.trim().toLowerCase().replace(/\s+/g, '-');
  if (lower === 'northnode' || lower === 'north_node') return 'north-node';
  if (lower === 'southnode' || lower === 'south_node') return 'south-node';
  return lower;
}

function normalizeSlug(segment) {
  return segment
    .trim()
    .replace(/([a-z])([A-Z])/g, '$1-$2')
    .replace(/[\/\s_]+/g, '-')
    .toLowerCase();
}

/**
 * Strip `ch:` chapter prefix and `@YYYY-MM-DD` instance suffix if present.
 * @param {string} rawId
 * @returns {string}
 */
function stripEnvelopeWrappers(rawId) {
  let id = rawId.trim();
  if (id.startsWith('ch:')) {
    id = id.slice(3);
  }
  const atIdx = id.indexOf('@');
  if (atIdx !== -1) {
    id = id.slice(0, atIdx);
  }
  return id;
}

/**
 * Compute the deterministic lookup ladder for a calculation ID.
 * @param {string} calcId
 * @returns {{ candidates: string[], compound: [string, string] | null }}
 */
export function candidatesForId(calcId) {
  if (typeof calcId !== 'string' || !calcId.trim()) {
    return { candidates: [], compound: null };
  }

  const candidates = [];
  const seen = new Set();
  const push = (id) => {
    if (id && !seen.has(id)) {
      seen.add(id);
      candidates.push(id);
    }
  };

  const trimmed = calcId.trim();
  const base = stripEnvelopeWrappers(trimmed);

  push(trimmed);
  push(base);

  const lowerBase = base.toLowerCase();
  push(lowerBase);

  const parts = base.split('.');

  // 1. Transit & Cycle resolution
  if (parts[0]?.toLowerCase() === 'transit' && (parts.length === 4 || parts.length === 5)) {
    let body = normalizeBody(parts[1]);
    let aspect = parts[2].toLowerCase();
    let point = normalizeBody(parts[3]);
    const maybePhase = parts[4]?.toLowerCase();

    if (parts.length === 5 && TRANSIT_PHASES.has(maybePhase)) {
      push(`transit.${body}.${aspect}.${point}`);
    }

    const cycleKey = `${body}.${aspect === 'conjunct' ? 'conjunction' : aspect}.${point}`;
    if (CYCLE_LOOKUP[cycleKey]) {
      push(CYCLE_LOOKUP[cycleKey]);
    }

    const family = ASPECT_TO_FAMILY[aspect];
    if (family) {
      push(`transit.${body}.${family}.${point}`);
    }
  }

  // 1b. Milestone return cycle aliases & fallbacks
  if (lowerBase === 'cycle.saturn.return-first' || lowerBase === 'cycle.saturn.return-second') {
    push('cycle.saturn.return');
  }
  if (lowerBase === 'cycle.nodal.opposition') {
    push('cycle.nodal.reversal');
  }

  // 2. Compound Dasha period + sub-period (`dasha.<lord>.<sublord>`)
  if (parts[0]?.toLowerCase() === 'dasha' && parts.length === 3) {
    const lord = normalizeSlug(parts[1]);
    const sublord = normalizeSlug(parts[2]);
    push(`dasha.${lord}.${sublord}`);
    return {
      candidates,
      compound: [`dasha.${lord}`, `antardasha.${sublord}`]
    };
  }

  // 3. Bond synastry (`bond.syn.<a>.<aspect>.<b>` or `bond.tropical.<a>.<aspect>.<b>`)
  if (
    parts[0]?.toLowerCase() === 'bond' &&
    (parts[1]?.toLowerCase() === 'syn' || parts[1]?.toLowerCase() === 'tropical') &&
    parts.length === 5
  ) {
    const a = normalizeBody(parts[2]);
    const aspect = parts[3].toLowerCase();
    const b = normalizeBody(parts[4]);
    const family = ASPECT_TO_FAMILY[aspect];
    if (family && a in BOND_SYN_ORDER && b in BOND_SYN_ORDER) {
      const [first, second] = BOND_SYN_ORDER[a] <= BOND_SYN_ORDER[b] ? [a, b] : [b, a];
      push(`bond.syn.${first}.${family}.${second}`);
    }
  }

  // 4. HD channel (`hd.channel.<a>-<b>[.em|.natal]` and `natal.hd.channel.<a>-<b>`)
  if (parts[0]?.toLowerCase() === 'hd' && parts[1]?.toLowerCase() === 'channel' && parts[2]) {
    const gateMatch = /^(\d+)-(\d+)$/.exec(parts[2]);
    if (gateMatch) {
      const g1 = Number(gateMatch[1]);
      const g2 = Number(gateMatch[2]);
      const [lo, hi] = g1 <= g2 ? [g1, g2] : [g2, g1];
      push(`hd.channel.${lo}-${hi}.em`);
    }
  }
  if (
    parts[0]?.toLowerCase() === 'natal' &&
    parts[1]?.toLowerCase() === 'hd' &&
    parts[2]?.toLowerCase() === 'channel' &&
    parts[3]
  ) {
    const gateMatch = /^(\d+)-(\d+)$/.exec(parts[3]);
    if (gateMatch) {
      const g1 = Number(gateMatch[1]);
      const g2 = Number(gateMatch[2]);
      const [lo, hi] = g1 <= g2 ? [g1, g2] : [g2, g1];
      push(`hd.channel.${lo}-${hi}.natal`);
    }
  }

  // 5. Natal slug normalization (e.g. `natal.hd.type.manifestingGenerator`, `natal.hd.profile.1/3`)
  if (parts[0]?.toLowerCase() === 'natal' && parts.length >= 4) {
    const normalized = parts.map((seg) => normalizeSlug(seg)).join('.');
    push(normalized);
  }

  return { candidates, compound: null };
}

/**
 * Normalize accepted corpus shapes (`{ entries: Record<string, Entry> }`, plain Record, or Array)
 * into a lookup map without mutating the caller's object.
 * @param {unknown} corpus
 * @returns {Record<string, any>}
 */
function indexCorpus(corpus) {
  if (!corpus || typeof corpus !== 'object') return {};
  if (Array.isArray(corpus)) {
    const map = {};
    for (const item of corpus) {
      if (item && typeof item === 'object' && typeof item.id === 'string') {
        map[item.id] = item;
      }
    }
    return map;
  }
  if (corpus.entries && typeof corpus.entries === 'object' && !Array.isArray(corpus.entries)) {
    return corpus.entries;
  }
  return corpus;
}

/**
 * Check whether an entry's status is allowed to render under the current options.
 * - `approved`: always allowed
 * - `reviewed`: allowed ONLY when `allowReviewed === true`
 * - `draft` (or anything else): NEVER allowed
 * @param {any} entry
 * @param {boolean} allowReviewed
 */
function isStatusAllowed(entry, allowReviewed) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.status === 'approved') return true;
  if (allowReviewed === true && entry.status === 'reviewed') return true;
  return false;
}

/**
 * Select a status-filtered corpus view for production (`allowReviewed: false`)
 * or staging preview (`allowReviewed: true`).
 *
 * - Never mutates `entry.status` (reviewed entries stay `status: 'reviewed'`).
 * - `draft` entries are ALWAYS excluded.
 * - Returns `{ version, license, counts, allowReviewed, editorialStatus, entries }`.
 *
 * @param {any} raw
 * @param {{ allowReviewed?: boolean }} [options]
 */
export function selectCorpus(raw, { allowReviewed = false } = {}) {
  const permitReviewed = Boolean(allowReviewed);
  const map = indexCorpus(raw);
  const entries = {};
  let approved = 0;
  let reviewed = 0;
  let totalInCorpus = 0;

  for (const [id, entry] of Object.entries(map)) {
    totalInCorpus++;
    if (!entry || typeof entry !== 'object') continue;
    if (entry.status === 'approved') {
      entries[id] = entry;
      approved++;
    } else if (permitReviewed && entry.status === 'reviewed') {
      entries[id] = entry;
      reviewed++;
    }
  }

  return {
    version: raw?.version || 'editorial@none',
    license: raw?.license || 'CC-BY-4.0',
    counts: {
      total: approved + reviewed,
      returned: approved + reviewed,
      approved,
      reviewed,
      draft: 0,
      totalInCorpus
    },
    allowReviewed: permitReviewed,
    editorialStatus: permitReviewed ? 'staging-reviewed' : 'approved-only',
    entries
  };
}

/**
 * Deterministically resolve a calculation ID against a compiled editorial corpus.
 *
 * @param {string} calcId
 * @param {Record<string, any> | { entries: Record<string, any> } | Array<any>} corpus
 * @param {{ allowReviewed?: boolean }} [options]
 * @returns {{
 *   entry: any | null,
 *   subEntry: any | null,
 *   entries: any[],
 *   id: string | null,
 *   path: string[],
 *   requestedId: string,
 *   fallback: boolean
 * }}
 */
export function resolve(calcId, corpus, options = {}) {
  const allowReviewed =
    typeof options?.allowReviewed === 'boolean'
      ? options.allowReviewed
      : corpus?.allowReviewed === true;
  const requestedId = typeof calcId === 'string' ? calcId : '';
  const map = indexCorpus(corpus);
  const { candidates, compound } = candidatesForId(requestedId);
  const path = [];

  for (const candidateId of candidates) {
    path.push(candidateId);
    const hit = Object.prototype.hasOwnProperty.call(map, candidateId) ? map[candidateId] : null;
    if (hit && isStatusAllowed(hit, allowReviewed)) {
      return {
        entry: hit,
        subEntry: null,
        entries: [hit],
        id: hit.id,
        path,
        requestedId,
        fallback: false
      };
    }
  }

  // Compound period + sub-period resolution (`dasha.<lord>.<sublord>`)
  if (compound) {
    const [primaryId, secondaryId] = compound;
    path.push(primaryId, secondaryId);

    const primaryRaw = Object.prototype.hasOwnProperty.call(map, primaryId) ? map[primaryId] : null;
    const secondaryRaw = Object.prototype.hasOwnProperty.call(map, secondaryId)
      ? map[secondaryId]
      : null;

    const primary = primaryRaw && isStatusAllowed(primaryRaw, allowReviewed) ? primaryRaw : null;
    const secondary =
      secondaryRaw && isStatusAllowed(secondaryRaw, allowReviewed) ? secondaryRaw : null;

    const entries = [primary, secondary].filter(Boolean);
    if (entries.length > 0) {
      // `entry` is always the first entry to show; `subEntry` is the sub-period only when both
      // resolved. Each entry carries its own `kind` (dasha | antardasha).
      return {
        entry: primary ?? secondary,
        subEntry: primary ? secondary : null,
        entries,
        id: (primary ?? secondary).id,
        path,
        requestedId,
        fallback: false
      };
    }
  }

  // Honest facts-only fallback (never fabricates prose)
  return {
    entry: null,
    subEntry: null,
    entries: [],
    id: null,
    path,
    requestedId,
    fallback: true
  };
}

/**
 * Return the context-specific question for a Bond/channel entry, falling back to its default question.
 * @param {any} entry
 * @param {'romantic'|'friend'|'family'|'cofounder'} [context]
 * @returns {string | null}
 */
export function getContextQuestion(entry, context) {
  if (!entry || typeof entry !== 'object') return null;
  if (context && entry.byContext && typeof entry.byContext[context] === 'string') {
    return entry.byContext[context];
  }
  return typeof entry.question === 'string' ? entry.question : null;
}
