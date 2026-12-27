/**
 * Strict schema validator for @natal/editorial entries.
 * Pure, DOM-free, clock-free module safe for Node, Cloudflare Workers, and browsers.
 *
 * Editorial entry fields:
 * - id, kind, tradition, status, headline, tension, fact, evidenceSlots
 * - sources, license ('CC-BY-4.0'), author, reviewedBy (or reviewed_by), version, updatedAt
 * - optional: question (string | null), byContext (bonds & hd-channel), uncertaintyNote
 */

export const ENTRY_KINDS = Object.freeze([
  'transit',
  'cycle',
  'dasha',
  'antardasha',
  'hd-channel',
  'bond-hd',
  'bond-syn',
  'bond-timing',
  'hexagram',
  'daily-gate',
  'natal',
  'places',
  'system',
  'quiet'
]);

export const TRADITIONS = Object.freeze([
  'western',
  'vedic',
  'human-design',
  'i-ching',
  'natal-own'
]);

export const STATUSES = Object.freeze(['draft', 'reviewed', 'approved']);

export const BOND_CONTEXTS = Object.freeze([
  'romantic',
  'friend',
  'family',
  'cofounder'
]);

export const LICENSE = 'CC-BY-4.0';

export const ALLOWED_FIELDS = Object.freeze([
  'id',
  'kind',
  'tradition',
  'status',
  'headline',
  'tension',
  'question',
  'fact',
  'evidenceSlots',
  'byContext',
  'uncertaintyNote',
  'sources',
  'license',
  'author',
  'reviewedBy',
  'reviewed_by',
  'version',
  'updatedAt'
]);

const ALLOWED_FIELD_SET = new Set(ALLOWED_FIELDS);
const ENTRY_KIND_SET = new Set(ENTRY_KINDS);
const TRADITION_SET = new Set(TRADITIONS);
const STATUS_SET = new Set(STATUSES);
const BOND_CONTEXT_SET = new Set(BOND_CONTEXTS);
const CONTEXT_KINDS = new Set(['bond-hd', 'bond-syn', 'bond-timing', 'hd-channel']);

export const ID_GRAMMAR_RE = /^[a-z0-9]+(\.[a-z0-9-]+)+$/;
const SLOT_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_.]*$/;
const FACT_PLACEHOLDER_RE = /\{([a-zA-Z0-9_.]+)\}/g;
const ISO_DATE_OR_TS_RE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/;

const KIND_ID_PATTERNS = Object.freeze({
  transit: /^transit\.[a-z-]+\.[a-z-]+\.[a-z-]+$/,
  cycle: /^cycle\.[a-z-]+\.[a-z-]+$/,
  dasha: /^dasha\.[a-z-]+$/,
  antardasha: /^antardasha\.[a-z-]+$/,
  'hd-channel': /^hd\.channel\.\d+-\d+\.(?:em|natal)$/,
  'bond-hd': /^bond\.hd\.[a-z0-9-]+$/,
  'bond-syn': /^bond\.syn\.[a-z-]+\.[a-z-]+\.[a-z-]+$/,
  'bond-timing': /^bond\.timing\.[a-z-]+$/,
  hexagram: /^hexagram\.([1-9]|[1-5]\d|6[0-4])$/,
  'daily-gate': /^daily\.gate\.([1-9]|[1-5]\d|6[0-4])$/,
  natal:
    /^(?:natal\.[a-z0-9-]+(\.[a-z0-9-]+)+|hd\.center\.(?:head|ajna|throat|g|heart|sacral|solar-plexus|spleen|root)\.(?:defined|undefined)|hd\.strategy\.(?:generator|manifesting-generator|projector|manifestor|reflector)|hd\.definition\.(?:single|split|triple-split|quadruple-split|none)|vedic\.lagna\.(?:mesha|vrishabha|mithuna|karka|simha|kanya|tula|vrishchika|dhanu|makara|kumbha|meena)|vedic\.graha\.(?:sun|mercury|venus|mars|jupiter|saturn|rahu|ketu)|tropical\.mc\.(?:aries|taurus|gemini|cancer|leo|virgo|libra|scorpio|sagittarius|capricorn|aquarius|pisces)|tropical\.house\.(?:[1-9]|1[0-2])|tropical\.planet\.(?:mercury|venus|mars|jupiter|saturn|uranus|neptune|pluto|north-node))$/,
  places: /^places\.([a-z-]+|angle\.[a-z-]+)$/,
  system: /^system\.[a-z-]+$/,
  quiet: /^quiet\.[0-9]+$/
});

/**
 * Extract unique `{slot}` names referenced in a `fact` template string.
 * @param {string} fact
 * @returns {string[]}
 */
export function extractFactSlots(fact) {
  if (typeof fact !== 'string') return [];
  const slots = [];
  const seen = new Set();
  for (const match of fact.matchAll(FACT_PLACEHOLDER_RE)) {
    const slot = match[1];
    if (!seen.has(slot)) {
      seen.add(slot);
      slots.push(slot);
    }
  }
  return slots;
}

/**
 * Check whether an ISO date or UTC timestamp represents a real calendar date.
 * Pure arithmetic (no implicit clock).
 * @param {string} str
 * @returns {boolean}
 */
function isValidIsoDateString(str) {
  if (typeof str !== 'string' || !ISO_DATE_OR_TS_RE.test(str)) return false;
  const year = Number(str.slice(0, 4));
  const month = Number(str.slice(5, 7));
  const day = Number(str.slice(8, 10));
  if (month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) return false;
  if (str.length > 10) {
    const hour = Number(str.slice(11, 13));
    const min = Number(str.slice(14, 16));
    const sec = Number(str.slice(17, 19));
    if (hour > 23 || min > 59 || sec > 59) return false;
  }
  return true;
}

/**
 * Return a normalized shallow copy of an entry (canonicalizing `reviewed_by` to `reviewedBy`).
 * Does not mutate input.
 * @param {Record<string, unknown>} raw
 * @returns {Record<string, unknown>}
 */
export function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const out = { ...raw };
  if (out.reviewedBy === undefined && out.reviewed_by !== undefined) {
    out.reviewedBy = out.reviewed_by;
  }
  delete out.reviewed_by;
  return out;
}

/**
 * Strictly validate a single editorial entry against the schema.
 * @param {unknown} entry
 * @returns {{ valid: boolean, errors: Array<{ entryId: string, field: string, code: string, message: string }> }}
 */
export function validateEntry(entry) {
  const errors = [];
  const entryId =
    entry && typeof entry === 'object' && typeof entry.id === 'string' && entry.id.trim()
      ? entry.id.trim()
      : '<unknown>';

  const push = (field, code, message) => {
    errors.push({ entryId, field, code, message });
  };

  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    push('$', 'SCHEMA_NOT_OBJECT', 'Editorial entry must be a plain JSON object.');
    return { valid: false, errors };
  }

  for (const key of Object.keys(entry)) {
    if (!ALLOWED_FIELD_SET.has(key)) {
      push(key, 'SCHEMA_UNKNOWN_FIELD', `Unknown field "${key}" is not allowed in editorial entries.`);
    }
  }

  // id
  if (typeof entry.id !== 'string' || !entry.id.trim()) {
    push('id', 'SCHEMA_REQUIRED', 'Field "id" must be a non-empty string.');
  } else if (!ID_GRAMMAR_RE.test(entry.id)) {
    push(
      'id',
      'SCHEMA_INVALID_ID',
      `Entry id "${entry.id}" must follow lowercase dot-separated grammar (hyphens inside segments).`
    );
  }

  // kind
  if (typeof entry.kind !== 'string' || !ENTRY_KIND_SET.has(entry.kind)) {
    push(
      'kind',
      'SCHEMA_INVALID_ENUM',
      `Field "kind" must be one of: ${ENTRY_KINDS.join(', ')}.`
    );
  } else if (typeof entry.id === 'string' && ID_GRAMMAR_RE.test(entry.id)) {
    const pattern = KIND_ID_PATTERNS[entry.kind];
    if (pattern && !pattern.test(entry.id)) {
      push(
        'id',
        'SCHEMA_ID_KIND_MISMATCH',
        `Entry id "${entry.id}" does not match expected pattern for kind "${entry.kind}".`
      );
    }
  }

  // tradition
  if (typeof entry.tradition !== 'string' || !TRADITION_SET.has(entry.tradition)) {
    push(
      'tradition',
      'SCHEMA_INVALID_ENUM',
      `Field "tradition" must be one of: ${TRADITIONS.join(', ')}.`
    );
  }

  // status
  if (typeof entry.status !== 'string' || !STATUS_SET.has(entry.status)) {
    push(
      'status',
      'SCHEMA_INVALID_ENUM',
      `Field "status" must be one of: ${STATUSES.join(', ')}.`
    );
  }

  // Required non-empty prose strings
  for (const field of ['headline', 'tension', 'fact', 'author']) {
    if (typeof entry[field] !== 'string' || entry[field].trim().length === 0) {
      push(field, 'SCHEMA_REQUIRED', `Field "${field}" must be a non-empty string.`);
    } else if (entry[field] !== entry[field].trim()) {
      push(field, 'SCHEMA_WHITESPACE', `Field "${field}" must not have leading or trailing whitespace.`);
    }
  }

  // question (optional: null, undefined, empty string, or non-empty trimmed string)
  if (entry.question !== undefined && entry.question !== null) {
    if (typeof entry.question !== 'string') {
      push('question', 'SCHEMA_INVALID_TYPE', 'Optional field "question" must be a string or null.');
    } else if (entry.question.length > 0 && entry.question !== entry.question.trim()) {
      push('question', 'SCHEMA_WHITESPACE', 'Field "question" must not have leading or trailing whitespace.');
    }
  }

  // evidenceSlots
  if (!Array.isArray(entry.evidenceSlots)) {
    push('evidenceSlots', 'SCHEMA_REQUIRED', 'Field "evidenceSlots" must be an array of slot names.');
  } else {
    const seenSlots = new Set();
    for (let i = 0; i < entry.evidenceSlots.length; i++) {
      const slot = entry.evidenceSlots[i];
      if (typeof slot !== 'string' || !SLOT_NAME_RE.test(slot)) {
        push(
          `evidenceSlots[${i}]`,
          'SCHEMA_INVALID_SLOT',
          `Evidence slot "${String(slot)}" must be a valid identifier string.`
        );
      } else if (seenSlots.has(slot)) {
        push(
          `evidenceSlots[${i}]`,
          'SCHEMA_DUPLICATE_SLOT',
          `Duplicate evidence slot "${slot}".`
        );
      } else {
        seenSlots.add(slot);
      }
    }
    if (typeof entry.fact === 'string') {
      const factSlots = extractFactSlots(entry.fact);
      for (const slot of factSlots) {
        if (!seenSlots.has(slot)) {
          push(
            'evidenceSlots',
            'SCHEMA_MISSING_FACT_SLOT',
            `Placeholder "{${slot}}" in "fact" must be listed in "evidenceSlots".`
          );
        }
      }
    }
  }

  // byContext (optional, restricted to bond and hd-channel kinds)
  if (entry.byContext !== undefined) {
    if (!entry.byContext || typeof entry.byContext !== 'object' || Array.isArray(entry.byContext)) {
      push('byContext', 'SCHEMA_INVALID_TYPE', 'Field "byContext" must be a plain object.');
    } else {
      const keys = Object.keys(entry.byContext);
      if (keys.length > 0 && typeof entry.kind === 'string' && !CONTEXT_KINDS.has(entry.kind)) {
        push(
          'byContext',
          'SCHEMA_DISALLOWED_CONTEXT',
          `Field "byContext" is only allowed for kinds: ${[...CONTEXT_KINDS].join(', ')}.`
        );
      }
      for (const ctx of keys) {
        if (!BOND_CONTEXT_SET.has(ctx)) {
          push(
            `byContext.${ctx}`,
            'SCHEMA_INVALID_ENUM',
            `Context key "${ctx}" must be one of: ${BOND_CONTEXTS.join(', ')}.`
          );
        } else if (
          typeof entry.byContext[ctx] !== 'string' ||
          entry.byContext[ctx].trim().length === 0
        ) {
          push(
            `byContext.${ctx}`,
            'SCHEMA_REQUIRED',
            `Field "byContext.${ctx}" must be a non-empty string.`
          );
        }
      }
    }
  }

  // uncertaintyNote (optional)
  if (entry.uncertaintyNote !== undefined) {
    if (typeof entry.uncertaintyNote !== 'string' || entry.uncertaintyNote.trim().length === 0) {
      push(
        'uncertaintyNote',
        'SCHEMA_INVALID_TYPE',
        'Optional field "uncertaintyNote" must be a non-empty string when provided.'
      );
    } else if (entry.uncertaintyNote.length > 240) {
      push(
        'uncertaintyNote',
        'SCHEMA_MAX_LENGTH',
        `Field "uncertaintyNote" exceeds 240 characters (${entry.uncertaintyNote.length}).`
      );
    }
  }

  // sources
  if (!Array.isArray(entry.sources) || entry.sources.length === 0) {
    push('sources', 'SCHEMA_REQUIRED', 'Field "sources" must be a non-empty array of attribution strings.');
  } else {
    for (let i = 0; i < entry.sources.length; i++) {
      if (typeof entry.sources[i] !== 'string' || entry.sources[i].trim().length === 0) {
        push(`sources[${i}]`, 'SCHEMA_REQUIRED', `Field "sources[${i}]" must be a non-empty string.`);
      }
    }
  }

  // license
  if (entry.license !== LICENSE) {
    push('license', 'SCHEMA_INVALID_LICENSE', `Field "license" must be "${LICENSE}".`);
  }

  // reviewedBy / reviewed_by
  const hasCamel = Object.prototype.hasOwnProperty.call(entry, 'reviewedBy');
  const hasSnake = Object.prototype.hasOwnProperty.call(entry, 'reviewed_by');
  if (hasCamel && hasSnake && entry.reviewedBy !== entry.reviewed_by) {
    push(
      'reviewedBy',
      'SCHEMA_CONFLICT',
      'Both "reviewedBy" and "reviewed_by" are set with different values.'
    );
  }
  const reviewer = hasCamel ? entry.reviewedBy : entry.reviewed_by;
  if (!hasCamel && !hasSnake) {
    push('reviewedBy', 'SCHEMA_REQUIRED', 'Field "reviewedBy" must be present (string or null for draft).');
  } else if (reviewer !== null && (typeof reviewer !== 'string' || reviewer.trim().length === 0)) {
    push(
      'reviewedBy',
      'SCHEMA_INVALID_TYPE',
      'Field "reviewedBy" must be a non-empty string or null.'
    );
  } else if ((entry.status === 'reviewed' || entry.status === 'approved') && reviewer === null) {
    push(
      'reviewedBy',
      'SCHEMA_REVIEWER_REQUIRED',
      `Entries with status "${entry.status}" must have a non-null "reviewedBy".`
    );
  }

  // version
  if (!Number.isInteger(entry.version) || entry.version < 1) {
    push('version', 'SCHEMA_INVALID_VERSION', 'Field "version" must be a positive integer (>= 1).');
  }

  // updatedAt
  if (typeof entry.updatedAt !== 'string' || !isValidIsoDateString(entry.updatedAt)) {
    push(
      'updatedAt',
      'SCHEMA_INVALID_DATE',
      'Field "updatedAt" must be a valid ISO-8601 date (YYYY-MM-DD) or UTC timestamp.'
    );
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Validate an array of editorial entries, checking individual schemas and duplicate IDs.
 * @param {unknown[]} entries
 * @returns {{ valid: boolean, errors: Array<{ entryId: string, field: string, code: string, message: string }> }}
 */
export function validateCorpus(entries) {
  const errors = [];
  if (!Array.isArray(entries)) {
    return {
      valid: false,
      errors: [
        {
          entryId: '<corpus>',
          field: '$',
          code: 'SCHEMA_NOT_ARRAY',
          message: 'Corpus entries must be an array.'
        }
      ]
    };
  }

  const seenIds = new Set();
  for (const entry of entries) {
    const res = validateEntry(entry);
    errors.push(...res.errors);
    if (entry && typeof entry === 'object' && typeof entry.id === 'string') {
      if (seenIds.has(entry.id)) {
        errors.push({
          entryId: entry.id,
          field: 'id',
          code: 'SCHEMA_DUPLICATE_ID',
          message: `Duplicate editorial entry id "${entry.id}".`
        });
      }
      seenIds.add(entry.id);
    }
  }

  return { valid: errors.length === 0, errors };
}
