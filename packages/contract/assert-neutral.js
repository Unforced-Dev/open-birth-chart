// The IP wall, made mechanical.
//
// Allowed out: the standard Gene Keys chart terms (sphere names, the Activation, Venus and Pearl
// Sequences, Programming Partner), codon ring names ("Ring of …") and the 3-word Shadow / Gift /
// Siddhi spectrum labels of natalengine's GENE_KEY_SPECTRUM — as labels, with the credit line
// (GENE_KEYS_LABELS_CREDIT, which names Richard Rudd and genekeys.com) in the same payload.
// Everything we explain or reflect in is our own words.
//
// assertNeutral() runs before any envelope, Markdown export, prompt card or MCP payload leaves, and
// throws when it finds:
//   1. prose:  label words woven into a sentence ("the Shadow of W1 becomes the Gift of W2 when…"),
//              the shape copied book text takes; a spectrum field holding anything but its own word;
//   2. spectrum: a { shadow, gift, siddhi } that is not exactly one key's triad in order, or a ring
//              name that is not one of the engine's ring names;
//   3. attribution: spectrum labels or ring names with no credit line (Rudd + genekeys.com) anywhere
//              in the payload;
//   4. description: anything shaped like GENE_KEY_DESCRIPTIONS (a `descriptions` key, or a record
//              carrying both `hexagram` and `codonRingId`), which is never bundled or emitted;
//   5. term:   Gene Keys programme names this project does not use (Golden Path, Hologenetic Profile).
// It is never applied to names, places or a person's own notes: `subject`, `links` and `limits`
// (which hold names) are skipped by default, and callers can skip more keys or mask strings.

import { guardedLabels } from './engine.js';

/** Keys that would carry Gene Keys book text. */
export const FORBIDDEN_KEYS = Object.freeze(['descriptions', 'geneKeyDescriptions', 'description_text']);
export const SPECTRUM_KEYS = Object.freeze(['shadow', 'gift', 'siddhi']);
export const DEFAULT_SKIP_KEYS = Object.freeze(['subject', 'links', 'limits']);

/** A string is the credit line when it names Rudd and genekeys.com (GENE_KEYS_LABELS_CREDIT does). */
const CREDIT_RE = /Rudd[\s\S]*genekeys\.com|genekeys\.com[\s\S]*Rudd/i;
export const hasCredit = (text) => CREDIT_RE.test(String(text));

/** Terms that stay out: Gene Keys programme names that are excluded from output. Run on text with decoration removed. */
export const NEUTRAL_TERMS = Object.freeze([
  { term: 'Golden Path', re: /\bgolden path\b/i },
  { term: 'Hologenetic', re: /\bhologenetic\b/i }
]);

const plain = (text) => text.replace(/[*_`"“”‘’]/g, ' ');   // a space, so decoration never glues two words into one

let labelCache = null;
function labels() {
  if (!labelCache) {
    const { triads, ringNames } = guardedLabels();
    const byWord = new Map();
    triads.forEach((words, t) => { for (const w of new Set(words)) { byWord.set(w, t); byWord.set(w.toUpperCase(), t); } });
    labelCache = {
      all: triads,
      triads: triads.map((words) => [...new Set(words)]),
      words: [...new Set(triads.flat())],
      byWord,
      ringNames: new Set(ringNames),
      ringList: ringNames
    };
  }
  return labelCache;
}

/**
 * How label word `w` appears in `text`: 'term', 'opener' or null.
 * A term is the word capitalised in the middle of a sentence, in capitals, or alone on its line.
 * An opener only starts a sentence that goes on in ordinary words ("Commitment comes first."): plain English.
 */
function usedAs(text, w) {
  const upper = w.toUpperCase();
  let opener = false;
  for (const form of upper === w ? [w] : [w, upper]) {
    for (let i = text.indexOf(form); i >= 0; i = text.indexOf(form, i + form.length)) {
      const before = text.slice(0, i), after = text.slice(i + form.length);
      if (/[A-Za-z]$/.test(before) || /^[A-Za-z]/.test(after)) continue;       // inside a longer word
      if (form !== w) return 'term';                                            // capitals
      const lead = before.replace(/[\s([]+$/, '');
      const opens = lead === '' || /[.!?:]$/.test(lead) || /(?:^|\n|[.!?]\s)\s*(?:[-•>]|#+|\d+[.)])$/.test(lead);
      if (!opens || !/^,?[ \t]+[a-z]/.test(after)) return 'term';
      opener = true;
    }
  }
  return opener ? 'opener' : null;
}

/** Distinct label words used as terms in `text`. */
function labelTerms(text) {
  const found = [];
  for (const w of labels().words) if (usedAs(text, w) === 'term') found.push(w);
  return found;
}

/** Spectrum labels present as labels: two of one triad, or two label words as terms, in one string. */
function labelsIn(texts) {
  const { triads } = labels();
  const termsAcross = triads.map(() => new Set());
  let all = 0;
  for (const text of texts.map(plain)) {
    let termsHere = 0;
    for (let t = 0; t < triads.length; t++) {
      let present = 0, terms = 0;
      for (const w of triads[t]) {
        const how = usedAs(text, w);
        if (!how) continue;
        present++;
        if (how === 'term') { terms++; termsAcross[t].add(w); }
      }
      if (present >= 2 && terms >= 1) return true;
      termsHere += terms;
    }
    if (termsHere >= 2) return true;
  }
  for (const set of termsAcross) all += set.size;
  return all >= 3 || termsAcross.some((set) => set.size >= 2);
}

/** Strings that are each exactly a label word: `min` of them from any triads, or two of one triad. */
function bareLabelWords(strings, min) {
  const { byWord } = labels();
  const seen = new Map();
  for (const s of strings) { const k = plain(s).trim(); const t = byWord.get(k); if (t !== undefined) seen.set(k.toUpperCase(), t); }
  if (seen.size >= min) return true;
  const perTriad = new Map();
  for (const t of seen.values()) perTriad.set(t, (perTriad.get(t) ?? 0) + 1);
  return [...perTriad.values()].some((n) => n >= 2);
}
/** String leaves down to `depth` levels below a node. */
function leavesOf(node, depth, out = []) {
  if (typeof node === 'string') out.push(node);
  else if (depth > 0 && node !== null && typeof node === 'object') for (const v of Object.values(node)) leavesOf(v, depth - 1, out);
  return out;
}

const ringNameIn = (text) => /\bRing [Oo]f (?:[Tt]he |[Aa]n? )?[A-Z]|\bRING OF\b/.test(text);
const GENERIC = /\bsiddhis?\b|(?<=[a-z,;:]\s+)(?:Shadow|Gift)s?\b|\b(?:SHADOW|GIFT)S?\b/;

/**
 * Label words woven into a sentence: at least five ordinary lowercase words, and two label words
 * used as terms, or one with Shadow / Gift / Siddhi named as a term. A label line
 * ("W1 · W2 · W3", "Shadow: W1", "Shadow of W1, Gift of W2") has too few ordinary words to count;
 * so does a table row, read cell by cell.
 */
function proseHit(text) {
  // Sentences, and the cells of a table or a `·` label line, are read one at a time.
  // JSON text: each quoted value is its own run, so neighbouring fields are never read as one sentence.
  let t = plain(text.replace(/[{}[\]"]/g, '\n'));
  for (const ring of labels().ringList) if (t.includes(ring)) t = t.split(ring).join(' ring ');   // "Ring of Light" is a name, not a label word
  for (const sentence of t.split(/(?<=[.!?])\s+|[\n|·•→]/)) {
    const ordinary = sentence.match(/(?<![A-Za-z])[a-z][a-z'’-]*/g)?.length ?? 0;
    if (ordinary < 5) continue;
    const terms = labelTerms(sentence).length;
    if (terms >= 2 || (terms >= 1 && GENERIC.test(sentence))) return true;
  }
  return false;
}

function scanText(text, path, out) {
  const clean = plain(text);
  for (const { term, re } of NEUTRAL_TERMS) {
    if (re.test(clean)) out.push({ path, rule: 'term', detail: term });
  }
  if (proseHit(text)) out.push({ path, rule: 'prose', detail: 'spectrum labels woven into a sentence' });
}

/** Is `node` exactly one key's triad, in order, under shadow / gift / siddhi? */
function validSpectrum(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
  const keys = Object.keys(node);
  if (keys.length !== 3 || !SPECTRUM_KEYS.every((k) => typeof node[k] === 'string')) return false;
  return labels().all.some((t) => t[0] === node.shadow && t[1] === node.gift && t[2] === node.siddhi);
}

/**
 * Walk a value and list every violation as { path, rule, detail }. Never includes the leaked words.
 * @param {unknown} value
 * @param {{ skipKeys?: string[] }} [options]  keys whose whole subtree is not engine-derived
 */
export function findNeutralViolations(value, { skipKeys = DEFAULT_SKIP_KEYS } = {}) {
  const out = [];
  const skip = new Set(skipKeys);
  let usesLabels = false, credited = false;
  const strings = [];
  const walk = (node, path, parentKey) => {
    if (typeof node === 'string') {
      scanText(node, path, out);
      strings.push(node);
      if (hasCredit(node)) credited = true;
      return;
    }
    if (node === null || typeof node !== 'object') return;
    const isList = Array.isArray(node);
    if (!isList) {
      const keys = Object.keys(node);
      if (keys.includes('hexagram') && keys.includes('codonRingId')) out.push({ path, rule: 'description', detail: 'GENE_KEY_DESCRIPTIONS record' });
      const spectrumKeys = keys.filter((k) => SPECTRUM_KEYS.includes(k.toLowerCase()));
      if (spectrumKeys.length) {
        usesLabels = true;
        if (!validSpectrum(node)) out.push({ path, rule: 'spectrum', detail: 'shadow/gift/siddhi must be exactly one key\'s three labels' });
      }
    }
    for (const [k, v] of Object.entries(node)) {
      const at = isList ? `${path}[${k}]` : path ? `${path}.${k}` : k;
      if (!isList) {
        if (FORBIDDEN_KEYS.includes(k)) out.push({ path: at, rule: 'description', detail: k });
        if (k === 'spectrum' && !validSpectrum(v)) out.push({ path: at, rule: 'spectrum', detail: 'spectrum must be { shadow, gift, siddhi } of one key' });
        if (parentKey === 'codonRing' && k === 'name') {
          usesLabels = true;
          if (!labels().ringNames.has(v)) out.push({ path: at, rule: 'spectrum', detail: 'codonRing.name must be an engine ring name' });
        }
        if (skip.has(k)) continue;
      }
      walk(v, at, isList ? parentKey : k);
    }
    // Label words used as labels: side by side, spread across neighbouring items, or as keys.
    if (!usesLabels) {
      const kept = Object.entries(node).filter(([k]) => isList || !skip.has(k)).map(([, v]) => v);
      const own = kept.filter((v) => typeof v === 'string');
      usesLabels = (own.length >= 2 && (labelsIn(own) || bareLabelWords(own, 2)))
        || (kept.some((v) => v !== null && typeof v === 'object') && bareLabelWords(leavesOf(kept, 3), 3))
        || (!isList && bareLabelWords(Object.keys(node), 2));
    }
  };
  walk(value, '', null);
  if (!usesLabels) usesLabels = strings.some(ringNameIn) || labelsIn(strings.filter((s) => s.length < 400));
  if (usesLabels && !credited) out.push({ path: '', rule: 'attribution', detail: 'Gene Keys labels without the genekeys.com credit' });
  return out;
}

export class NeutralityError extends Error {
  constructor(violations) {
    super(`Neutrality check failed (${violations.length}): ` + violations.slice(0, 5).map((v) => `${v.rule} at ${v.path || '(text)'}: ${v.detail}`).join('; '));
    this.name = 'NeutralityError';
    this.violations = violations;
    this.status = 500;
  }
}

/** Throw NeutralityError if an envelope or payload leaks; return it unchanged otherwise. */
export function assertNeutral(value, options) {
  const violations = findNeutralViolations(value, options);
  if (violations.length) throw new NeutralityError(violations);
  return value;
}

/**
 * The same wall for text (a Markdown export, a prompt card, a reading).
 * `mask` lists strings that are not ours to judge (names, places, a person's notes); they are
 * removed before scanning.
 */
export function findNeutralTextViolations(text, { mask = [] } = {}) {
  let t = String(text);
  for (const m of mask) if (m) t = t.split(m).join(' ');
  const out = [];
  const lines = t.split('\n');
  lines.forEach((line, i) => scanText(line, `line ${i + 1}`, out));
  const usesLabels = ringNameIn(t) || lines.some((l) => labelsIn([l])) || lines.some((_, i) => labelsIn(lines.slice(i, i + 3)));
  if (usesLabels && !hasCredit(t)) out.push({ path: '(text)', rule: 'attribution', detail: 'Gene Keys labels without the genekeys.com credit' });
  return out;
}

export function assertNeutralText(text, options) {
  const violations = findNeutralTextViolations(text, options);
  if (violations.length) throw new NeutralityError(violations);
  return text;
}
