/**
 * Editorial corpus loader and status filter for the Worker.
 *
 * Rules:
 * - By default renders ONLY `approved` entries.
 * - Staging (`env.STAGING === 'true'`), or a site with `env.SHOW_REVIEWED_NOTES === 'true'`, permits
 *   `reviewed` entries too, and says so (`editorialStatus`) in the metadata.
 * - `draft` entries are NEVER rendered in any environment.
 * - Uses dynamic import of `@natal/editorial/corpus` so a fresh checkout before
 *   `npm run build:editorial` does not fail to load Worker modules.
 */

import { resolve as resolveEntry, selectCorpus } from '@natal/editorial/resolve';
import { assertNeutral, NO_CORPUS } from '@natal/contract';

const EMPTY_CORPUS = Object.freeze({
  version: NO_CORPUS,
  license: 'CC-BY-4.0',
  counts: { total: 0, draft: 0, reviewed: 0, approved: 0, taxonomyTotal: 0 },
  entries: {}
});

let cachedCorpus = null;

/**
 * Load the compiled editorial corpus (or an injected test corpus from `env.EDITORIAL_CORPUS`).
 * Never throws if `dist/corpus.js` has not been built yet.
 */
export async function loadRawCorpus(env = null) {
  if (env?.EDITORIAL_CORPUS && typeof env.EDITORIAL_CORPUS === 'object') {
    return env.EDITORIAL_CORPUS;
  }
  if (cachedCorpus) return cachedCorpus;
  try {
    const mod = await import('@natal/editorial/corpus');
    if (mod?.corpus && typeof mod.corpus === 'object') {
      cachedCorpus = mod.corpus;
      return cachedCorpus;
    }
  } catch {
    // Compiled corpus not built yet (e.g. fresh checkout before `npm run build:editorial`).
  }
  return EMPTY_CORPUS;
}

/** Whether `reviewed` editorial entries show too, not only `approved` ones. */
export function allowReviewedForEnv(env = null) {
  return env?.STAGING === 'true' || env?.SHOW_REVIEWED_NOTES === 'true';
}

/**
 * Load the status-filtered corpus view for `@natal/contract` (`buildEnvelope` /
 * `buildBondEnvelope`) via shared `selectCorpus(raw, { allowReviewed })`.
 * Never mutates `entry.status`; `draft` is always excluded.
 */
export async function loadContractCorpus(env = null) {
  const raw = await loadRawCorpus(env);
  return selectCorpus(raw, { allowReviewed: allowReviewedForEnv(env) });
}

const publicCorpusBodies = new WeakMap(); // raw corpus → { [allowReviewed]: JSON }

/**
 * The public corpus as JSON: filtered by the status gate (`draft` is always excluded) and
 * neutrality-checked. Checking every entry takes about 290 ms, and the corpus only changes with a
 * build, so each isolate does it once per corpus and status gate.
 */
export async function publicCorpusJson(env = null) {
  const raw = await loadRawCorpus(env);
  const allowReviewed = allowReviewedForEnv(env);
  const bodies = publicCorpusBodies.get(raw) ?? {};
  if (!bodies[allowReviewed]) {
    const selected = selectCorpus(raw, { allowReviewed });
    bodies[allowReviewed] = JSON.stringify(assertNeutral({
      version: selected.version || NO_CORPUS,
      license: selected.license || 'CC-BY-4.0',
      editorialStatus: selected.editorialStatus,
      stagingPreview: selected.allowReviewed,
      counts: {
        returned: selected.counts.returned,
        approved: selected.counts.approved,
        reviewed: selected.counts.reviewed,
        totalInCorpus: selected.counts.totalInCorpus
      },
      entries: selected.entries
    }));
    publicCorpusBodies.set(raw, bodies);
  }
  return bodies[allowReviewed];
}

/**
 * Resolve 1–20 editorial IDs using `@natal/editorial/resolve` with status gating.
 * Also normalizes `gk.<N>` and `gate.<N>` (1–64) aliases to `hexagram.<N>`.
 */
function normalizeEditorialAlias(id) {
  const m = /^(?:gk|gate)\.(\d{1,2})$/i.exec(id);
  if (m) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 64) return `hexagram.${n}`;
  }
  return id;
}

export async function resolveEditorialIds(ids, env = null) {
  const selected = await loadContractCorpus(env);
  const entries = {};
  const resolved = {};
  const unresolved = [];

  for (const id of ids) {
    const lookupId = normalizeEditorialAlias(id);
    const res = resolveEntry(lookupId, selected, { allowReviewed: selected.allowReviewed });
    if (res.fallback || !res.entries.length) {
      unresolved.push(id);
      continue;
    }
    resolved[id] = res.entries.map((e) => e.id);
    for (const e of res.entries) {
      entries[e.id] = {
        id: e.id,
        kind: e.kind,
        tradition: e.tradition,
        status: e.status,
        headline: e.headline,
        tension: e.tension,
        question: e.question,
        fact: e.fact,
        ...(e.byContext ? { byContext: e.byContext } : {}),
        license: e.license || 'CC-BY-4.0',
        version: e.version ?? 1
      };
    }
  }

  const payload = {
    version: selected.version || NO_CORPUS,
    license: selected.license || 'CC-BY-4.0',
    editorialStatus: selected.editorialStatus,
    stagingPreview: selected.allowReviewed,
    resolved,
    entries,
    unresolved
  };

  return assertNeutral(payload);
}
