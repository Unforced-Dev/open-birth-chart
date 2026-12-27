/**
 * Editorial corpus loader & resolver for the SPA.
 *
 * Dynamically imports the compiled editorial corpus (`packages/editorial/dist/corpus.json`)
 * ONLY when editorial prose is actually requested (Interpretation disclosures, `/timing`,
 * `/bond`, `/folio`, or `/compare` Why drawer), so cold single-system chart loads do not
 * download or parse 554 kB of prose on initial paint.
 *
 * Selects entries via shared `selectCorpus(raw, { allowReviewed })` WITHOUT
 * mutating `entry.status`, and reads whether reviewed notes show strictly from the
 * Worker-injected `<meta name="natal-reviewed-notes">` tag (and `/api/health` when
 * refreshed) — NEVER from the browser hostname. Draft entries are NEVER rendered.
 */

import { selectCorpus, resolve, getContextQuestion } from '@natal/editorial/resolve';

export const TRADITION_LABELS = Object.freeze({
  western: 'Western astrology',
  vedic: 'Jyotish',
  'human-design': 'Human Design',
  'i-ching': 'I Ching',
  'natal-own': 'Open Birth Chart'
});

function readReviewedMeta() {
  if (typeof document === 'undefined') return false;
  const el = document.querySelector('meta[name="natal-reviewed-notes"]');
  return el?.getAttribute('content') === 'true';
}

function readOpenBetaMeta() {
  if (typeof document === 'undefined') return false;
  const el = document.querySelector('meta[name="natal-open-beta"]');
  return el?.getAttribute('content') === 'true';
}

let reviewedEnabled = readReviewedMeta();
let openBetaEnabled = readOpenBetaMeta();

export function setAllowReviewed(enabled) {
  reviewedEnabled = Boolean(enabled);
}

export function isAllowReviewed() {
  return reviewedEnabled;
}

export function isOpenBetaMeta() {
  return openBetaEnabled;
}

export function applyHealthFlags(health) {
  if (!health || typeof health !== 'object') return;
  if (typeof health.reviewedNotes === 'boolean') {
    reviewedEnabled = health.reviewedNotes;
  }
  if (typeof health.openBeta === 'boolean') {
    openBetaEnabled = health.openBeta;
  }
}

export async function refreshStagingFromHealth(fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== 'function') return reviewedEnabled;
  try {
    const res = await fetchImpl('/api/health', { headers: { accept: 'application/json' } });
    if (!res.ok) return reviewedEnabled;
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) return reviewedEnabled;
    const data = await res.json();
    applyHealthFlags(data);
  } catch {
    // Keep meta-derived flag when offline or in static preview.
  }
  return reviewedEnabled;
}

let rawCorpusCache = null;
let contractCorpusStaging = null;
let contractCorpusApproved = null;
let loadPromise = null;

export function isCorpusLoaded() {
  return rawCorpusCache !== null;
}

export async function loadCorpus() {
  if (rawCorpusCache) return getContractCorpus();
  if (!loadPromise) {
    loadPromise = import('@natal/editorial/corpus.json')
      .then((mod) => {
        rawCorpusCache = mod.default ?? mod;
        contractCorpusStaging = selectCorpus(rawCorpusCache, { allowReviewed: true });
        contractCorpusApproved = selectCorpus(rawCorpusCache, { allowReviewed: false });
        return getContractCorpus();
      })
      .catch((err) => {
        loadPromise = null;
        throw err;
      });
  }
  return loadPromise;
}

// One counter for the whole app: main.js bumps it on every route render, so a corpus
// load that finishes after the user has moved on never paints over the newer view.
let viewToken = 0;

export function beginView() {
  return ++viewToken;
}

/**
 * Render `render()` now if the corpus is loaded; otherwise show a quiet loading line,
 * load it, and render only if no other route has rendered in the meantime. A failed
 * load still renders (views fall back to facts without editorial notes).
 */
export function renderWhenCorpusReady(container, render) {
  if (isCorpusLoaded()) {
    render();
    return;
  }
  const token = viewToken;
  if (typeof document !== 'undefined') {
    const note = document.createElement('p');
    note.className = 'muted small';
    note.textContent = 'Loading…';
    container.append(note);
  }
  loadCorpus()
    .catch(() => null)
    .then(() => {
      if (token === viewToken) render();
    });
}

export function getContractCorpus() {
  if (!rawCorpusCache) return null;
  return reviewedEnabled ? contractCorpusStaging : contractCorpusApproved;
}

export function getRawCorpus() {
  return rawCorpusCache;
}

export function resolveEntry(calcId) {
  const corpus = getContractCorpus();
  if (!corpus) return { entry: null, entries: [] };
  return resolve(calcId, corpus, { allowReviewed: reviewedEnabled });
}

export function resolveWithContext(calcId, context) {
  const res = resolveEntry(calcId);
  if (!res.entry) return res;
  const question = getContextQuestion(res.entry, context);
  return {
    ...res,
    entry: { ...res.entry, question }
  };
}

export function traditionName(tradition) {
  return TRADITION_LABELS[tradition] ?? tradition ?? 'Tradition';
}
