/**
 * Mechanical style linter and Gene Keys IP wall for @natal/editorial.
 * Pure, DOM-free, clock-free module safe for Node, Cloudflare Workers, and browsers.
 *
 * Exports:
 * - lintEntry(entry): runs style + IP wall checks and returns errors, warnings, and readability metrics
 * - checkIpWall(entry): runs the mechanical Gene Keys IP wall across every text field of an entry
 * - scanTextForIpViolations(text, options): reusable IP wall scanner (also used by worker/readings.js)
 * - computeReadingGrade(text): deterministic Flesch-Kincaid Grade Level calculator
 * - splitSentences(text): deterministic sentence splitter
 * - findCertaintyAboutReader(text): sentences that tell the reader something certain about themselves
 */

import {
  GK_SPECTRUM_TRIADS,
  GK_SPECTRUM_VARIANTS,
  GK_CODON_RING_NAMES,
  GK_EXTRA_RING_NAMES,
  GK_ALWAYS_BANNED_PHRASES,
  GK_COINAGE_WORDS,
  WILHELM_BAYNES_TITLES
} from './ip-wall-data.js';

// The one credit form a `sources` line may take to name the system (the plate credit).
const SOURCE_CREDIT_LINE_RE =
  /^Credit: Gene Keys(?:,| by) Richard Rudd(?: \(genekeys\.com(?:\/gene-key-\d{1,2}\/?)?\))?\.?$/;
// Engine labels for HD authority and bond structure (natalengine humandesign.js and
// compatibility/humandesign.js) that happen to be spectrum words; only these forms are exempt.
const FACT_ENGINE_LABEL_RE =
  /\b(?:Emotional|Sacral|Splenic|Ego\/Heart|Ego|Heart|Self-Projected|Mental|Lunar|Environmental)\s+Authority\b|\}\s+Authority\b|\b(?:Dominance|Compromise)\s+(?:connections?|channels?|patterns?)\b/g;

export const STYLE_LIMITS = Object.freeze({
  headlineMaxChars: 46,
  tensionMaxChars: 360,
  tensionMinSentences: 1,
  tensionMaxSentences: 4,
  questionMaxChars: 120,
  questionSentences: 1,
  gradeWarning: 9,
  gradeError: 11
});

/**
 * Zero-woo and predictive fortune-telling phrases banned in prose.
 */
export const BANNED_WOO_AND_PREDICTION = Object.freeze([
  'destiny',
  'destined',
  'fate',
  'fated',
  'the universe',
  'universe wants',
  'cosmic',
  'vibration',
  'vibrations',
  'vibrational',
  'frequency',
  'frequencies',
  'manifest',
  'manifesting',
  'manifestation',
  'soul contract',
  'soulmate',
  'soul mate',
  'twin flame',
  'karma',
  'karmic',
  'divine plan',
  'meant to be',
  'higher self',
  'ascension',
  'transmute',
  'transmuting',
  'transmutes',
  'transmutation',
  'octave',
  'energy shift',
  'spiritual awakening',
  'you will',
  "you'll",
  'you are meant to',
  "you're meant to",
  'you are destined',
  "you're destined",
  'will happen',
  'will bring',
  'will meet',
  'will find',
  'will lead to',
  'is guaranteed',
  'inevitably',
  'bound to happen',
  'certain to happen',
  'convergence'
]);

/**
 * AI-slop clichés banned in prose.
 */
export const BANNED_AI_CLICHES = Object.freeze([
  'delve',
  'delving',
  'tapestry',
  'cosmic dance',
  'embrace your journey',
  'embrace the journey',
  'embark on',
  'navigate the',
  'navigating the',
  'unlock your',
  'unleash your',
  'realm of',
  'testament to',
  'beacon of',
  'symphony of',
  'ever-evolving',
  'profound shift',
  'transformative journey',
  'lean into',
  'hold space',
  'step into your power',
  'dance of',
  'invite you to',
  'invites you to',
  'invitation to',
  'at its core',
  'a reminder that',
  'serves as a reminder',
  'sacred journey',
  'inner alchemy',
  'aligned with'
]);

/**
 * Doom titles banned in headlines.
 */
export const BANNED_DOOM_HEADLINE_WORDS = Object.freeze([
  'destruction',
  'crisis',
  'loss',
  'death',
  'doomed',
  'doom',
  'toxic',
  'disaster',
  'catastrophe',
  'ruin',
  'collapse',
  'curse',
  'tragedy',
  'breakdown',
  'failure',
  'betrayal',
  'suffering',
  'agony'
]);

/**
 * Contrived poetic / AI-self-help / manufactured-intimacy clichés, banned in every voice
 * (EXEMPLARS.md).
 */
export const BANNED_CONTRIVED_AND_SELFHELP = Object.freeze([
  'when the dream goes misty',
  'what holds under weight',
  'down to the ridge',
  'the charge across the gap',
  'choosing your own ground',
  'keeping what endures',
  'what the old scar teaches',
  'open water ahead',
  'slack in the line',
  'between two tides',
  'finished from the inside',
  'a full house together',
  'heat looking for a forge',
  'the weather one brings',
  'soft edges and fog',
  'deep water, no small talk',
  'what it feels like',
  'what it asks',
  'asks you to',
  'asks you both to',
  'this season tests',
  'this stretch tests',
  'this season asks',
  'this stretch asks',
  'quietly asking',
  'quietly holding you back',
  'borrowed rules',
  'borrowed aims',
  'old scaffolding',
  'without applause',
  'nobody claps',
  'only kept out of habit',
  'meeting a low wall',
  'bare ridge',
  'old tender spot',
  'hard-won steadiness',
  'tugs at you',
  'crowd out air',
  'pulling at your sleeve',
  'problem to fix',
  'for your notebook',
  'inner work',
  'deep healing',
  'emotional baggage',
  'your truth',
  'show up for yourself',
  'give yourself permission',
  'gentle reminder',
  'safe space',
  'sit with',
  'breathe into',
  'honor your',
  'honour your'
]);

const CONTRIVED_HEADLINE_PATTERNS = Object.freeze([
  { label: 'poetic "When the ..." headline', re: /^when\s+the\b/i },
  { label: 'poetic "What the ..." headline', re: /^what\s+the\b/i },
  { label: 'poetic "What Holds ..." headline', re: /^what\s+holds\b/i },
  { label: 'poetic "Where the ..." headline', re: /^where\s+the\b/i },
  { label: 'poetic "Down to the ..." headline', re: /^down\s+to\s+the\b/i },
  { label: 'poetic "How Your ..." headline', re: /^how\s+your\b/i }
]);

const BODY = '(?:Sun|Moon|Mercury|Venus|Mars|Jupiter|Saturn|Uranus|Neptune|Pluto|Chiron)';
const POINT = `(?:${BODY}|Ascendant|Midheaven)`;
const ASPECT = '(?:conjunct|square or opposite|trine or sextile|square|opposite|trine|sextile)';
const SIGN =
  '(?:Aries|Taurus|Gemini|Cancer|Leo|Virgo|Libra|Scorpio|Sagittarius|Capricorn|Aquarius|Pisces)';
const GRAHA = '(?:Sun|Moon|Mars|Mercury|Jupiter|Venus|Saturn|Rahu|Ketu)';

/**
 * Plain-label headline shapes per kind. A blocklist only catches poetry someone has
 * already written; this says what a headline must be, so a new metaphor title fails too.
 * `system` primers are free-form names of the five chart views and are not shape-checked.
 */
export const HEADLINE_SHAPES = Object.freeze({
  transit: new RegExp(`^${BODY} ${ASPECT} natal ${POINT}$`),
  cycle: new RegExp(
    `^(?:(?:First |Second )?(?:${BODY}|Lunar Nodes) (?:Return|Opposition)|${BODY} (?:square|opposite) natal ${BODY})$`
  ),
  dasha: new RegExp(`^${GRAHA} Mahadasha$`),
  antardasha: new RegExp(`^${GRAHA} Antardasha$`),
  'hd-channel': /^Channel \d{1,2}–\d{1,2}$/,
  hexagram: /^Hexagram \d{1,2}, [A-Z][a-z]+(?: [A-Z][a-z]+)?$/,
  'daily-gate': /^Hexagram \d{1,2}, [A-Z][a-z]+(?: [A-Z][a-z]+)?$/,
  'bond-syn': new RegExp(`^${POINT} ${ASPECT} ${POINT}$`),
  'bond-hd': /^(?:\d of 9 centers defined together|[A-Z][a-z]+ channel|Open composite centers)$/,
  'bond-timing': /^(?:Both charts|One chart) in (?:active timing|Quiet Sky)$/,
  natal: new RegExp(
    `^(?:(?:[A-Z][a-z-]+|Self-Projected|Ego\\/Heart) authority|Profile \\d/\\d|(?:Generator|Manifesting Generator|Manifestor|Projector|Reflector)(?: Strategy)?|(?:Defined|Undefined) (?:Head|Ajna|Throat|G|Heart|Sacral|Spleen|Solar Plexus|Root) Center|(?:Single|Split|Triple Split|Quadruple Split|No) Definition|${SIGN} (?:Ascendant|Midheaven)|(?:Mesha|Vrishabha|Mithuna|Karka|Simha|Kanya|Tula|Vrishchika|Dhanu|Makara|Kumbha|Meena) Lagna|House (?:[1-9]|1[0-2])|(?:Sun|Moon) in [A-Z][a-z]+(?: [A-Z][a-z]+)?|(?:Mercury|Venus|Mars|Jupiter|Saturn|Uranus|Neptune|Pluto|North Node)|Sun \\(Surya\\)|Mercury \\(Budha\\)|Venus \\(Shukra\\)|Mars \\(Mangala\\)|Jupiter \\(Guru\\)|Saturn \\(Shani\\)|Rahu \\(North Node\\)|Ketu \\(South Node\\))$`
  ),
  places: new RegExp(`^(?:${BODY}|Ascendant \\(ASC\\)|Descendant \\(DSC\\)|Midheaven \\(MC\\)|Imum Coeli \\(IC\\)) Line$`),
  quiet: /^Quiet Sky$/
});

/**
 * Deprecated: headlines and summaries may name astronomical, Vedic, Human Design and I Ching
 * structures in plain words, so nothing is banned here.
 * Kept exported as an empty frozen list for backward compatibility with downstream imports.
 */
export const BANNED_PROSE_JARGON = Object.freeze([]);

// A note may speak to "you", but it never says anything certain about the reader.
const READER_RE = /\b(?:you|your|yours|yourself)\b/i;
const CERTAINTY_RE = /\b(?:always|never|must|will|won['’]t|meant to|born to|bound to)\b|['’]ll\b/i;

// How a natal note names its tradition. Traditions without a line here are not checked.
const NATAL_TRADITION_NAMES = Object.freeze({
  western: 'Western astrology',
  vedic: 'Vedic astrology',
  'human-design': 'Human Design'
});

const YES_NO_OPENERS_RE =
  /^(?:am|is|are|was|were|do|does|did|can|could|will|would|should|shall|have|has|had|may|might|must)\b/i;

const IMPERATIVE_OPENERS_RE =
  /^(?:try|remember|embrace|focus|take|let go|make sure|be sure|don't|do not|stop|start|allow|trust|surrender|practice|learn|choose|avoid|keep|stay|be)\b/i;

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function makeWordPattern(phrase, flags = 'gi') {
  return new RegExp(`(?<![A-Za-z0-9])${escapeRegex(phrase)}(?![A-Za-z0-9])`, flags);
}

// Precompile all IP wall regexes once for deterministic, fast scanning.
const ALL_RING_NAMES = Object.freeze([
  ...Object.values(GK_CODON_RING_NAMES),
  ...GK_EXTRA_RING_NAMES
]);

const RING_REGEXES = Object.freeze(
  ALL_RING_NAMES.map((name) => ({ term: name, re: makeWordPattern(name, 'gi') }))
);

const GENERIC_RING_RE =
  /\bRing of (?:the )?[A-Z][a-z]+(?:\s+(?:and\s+)?[A-Z][a-z]+){0,3}\b/g;

const ALWAYS_BANNED_REGEXES = Object.freeze(
  GK_ALWAYS_BANNED_PHRASES.map((phrase) => ({ term: phrase, re: makeWordPattern(phrase, 'gi') }))
);

const COINAGE_REGEXES = Object.freeze(
  GK_COINAGE_WORDS.map((word) => ({ term: word, re: makeWordPattern(word, 'gi') }))
);

// Build deduplicated full list of all 192 spectrum words + US/UK spelling/hyphen variants.
const SPECTRUM_WORD_LIST = Object.freeze(
  Array.from(
    new Set([
      ...Object.values(GK_SPECTRUM_TRIADS).flat(),
      ...GK_SPECTRUM_VARIANTS
    ])
  )
);

const SPECTRUM_CI_REGEXES = Object.freeze(
  SPECTRUM_WORD_LIST.map((word) => ({ term: word, re: makeWordPattern(word, 'gi') }))
);

const SPECTRUM_CS_REGEXES = Object.freeze(
  SPECTRUM_WORD_LIST.map((word) => ({ term: word, re: makeWordPattern(word, 'g') }))
);

const TRIAD_ENTRY_MATCHERS = Object.freeze(
  Object.entries(GK_SPECTRUM_TRIADS).map(([key, triad]) => ({
    key: Number(key),
    words: Array.from(new Set(triad)).map((w) => ({
      term: w,
      re: makeWordPattern(w, 'i')
    }))
  }))
);

const WOO_REGEXES = Object.freeze(
  BANNED_WOO_AND_PREDICTION.map((phrase) => ({ term: phrase, re: makeWordPattern(phrase, 'i') }))
);

const CLICHE_REGEXES = Object.freeze(
  BANNED_AI_CLICHES.map((phrase) => ({ term: phrase, re: makeWordPattern(phrase, 'i') }))
);

const DOOM_REGEXES = Object.freeze(
  BANNED_DOOM_HEADLINE_WORDS.map((word) => ({ term: word, re: makeWordPattern(word, 'i') }))
);

const CONTRIVED_REGEXES = Object.freeze(
  BANNED_CONTRIVED_AND_SELFHELP.map((phrase) => ({ term: phrase, re: makeWordPattern(phrase, 'i') }))
);

/**
 * Split text into trimmed sentences.
 * @param {string} text
 * @returns {string[]}
 */
export function splitSentences(text) {
  if (typeof text !== 'string') return [];
  const trimmed = text.trim();
  if (!trimmed) return [];
  return trimmed
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Find sentences that address the reader and claim certainty about them ("You always ...").
 * Also checks the panel texts in app/src/lib/hd-glossary.js.
 * @param {string} text
 * @returns {Array<{ sentence: string, term: string }>}
 */
export function findCertaintyAboutReader(text) {
  return splitSentences(text)
    .filter((sentence) => READER_RE.test(sentence) && CERTAINTY_RE.test(sentence))
    .map((sentence) => ({ sentence, term: CERTAINTY_RE.exec(sentence)[0] }));
}

/**
 * Count English syllables in a single word (deterministic heuristic).
 * @param {string} word
 * @returns {number}
 */
export function countSyllables(word) {
  const clean = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!clean) return 0;
  if (clean.length <= 3) return 1;

  let working = clean;
  // Strip silent trailing 'e', keeping consonant + 'le' (e.g. 'table', 'simple')
  if (working.endsWith('e') && !working.endsWith('le')) {
    working = working.slice(0, -1);
  } else if (working.endsWith('le') && working.length > 2 && /[aeiouy]/.test(working[working.length - 3])) {
    working = working.slice(0, -1);
  }
  // Strip silent '-ed' except after 't' or 'd'
  if (working.endsWith('ed') && working.length > 3 && !/[td]ed$/.test(working)) {
    working = working.slice(0, -2);
  }

  const groups = working.match(/[aeiouy]+/g);
  return Math.max(1, groups ? groups.length : 1);
}

/**
 * Compute Flesch-Kincaid Grade Level for English text.
 * @param {string} text
 * @returns {number}
 */
export function computeReadingGrade(text) {
  if (typeof text !== 'string' || !text.trim()) return 0;
  const words = text.match(/[A-Za-z]+(?:'[A-Za-z]+)*/g) || [];
  if (words.length === 0) return 0;
  const sentences = Math.max(1, splitSentences(text).length);
  let syllables = 0;
  for (const w of words) {
    syllables += countSyllables(w);
  }
  const grade = 0.39 * (words.length / sentences) + 11.8 * (syllables / words.length) - 15.59;
  return Math.round(Math.max(0, grade) * 100) / 100;
}

/**
 * Return true if the match at `index` is at the start of a sentence (or start of text).
 * @param {string} text
 * @param {number} index
 */
function isSentenceStart(text, index) {
  const before = text.slice(0, index);
  if (/^\s*["'“(]*$/.test(before)) return true;
  return /[.!?]\s+["'“(]*$/.test(before);
}

/**
 * Scan arbitrary text against the mechanical Gene Keys IP wall.
 * Reusable by both editorial lint and AI reading validators (`worker/readings.js`).
 *
 * @param {string} text
 * @param {{
 *   entryId?: string,
 *   field?: string,
 *   gkContext?: boolean,
 *   hexagramNumber?: number | null,
 *   isHeadline?: boolean
 * }} [options]
 * @returns {Array<{ entryId: string, field: string, code: string, severity: 'error', term: string, message: string }>}
 */
export function scanTextForIpViolations(text, options = {}) {
  if (typeof text !== 'string' || !text) return [];
  const {
    entryId = '<text>',
    field = 'text',
    gkContext = false,
    hexagramNumber = null,
    isHeadline = false
  } = options;

  const violations = [];
  const reported = new Set();

  const add = (code, term, message) => {
    const dedupeKey = `${code}:${term.toLowerCase()}`;
    if (reported.has(dedupeKey)) return;
    reported.add(dedupeKey);
    violations.push({ entryId, field, code, severity: 'error', term, message });
  };

  // 1. Always-banned Gene Keys phrases, sequences, course names, trademark uses
  for (const { term, re } of ALWAYS_BANNED_REGEXES) {
    re.lastIndex = 0;
    const m = re.exec(text);
    if (m) {
      add(
        'IP_GK_RESTRICTED_PHRASE',
        m[0],
        `Restricted Gene Keys term "${m[0]}" is prohibited in "${field}".`
      );
    }
  }

  // 2. All 21+ Codon Ring names (case-insensitive) + generic "Ring of <TitleCase>"
  for (const { term, re } of RING_REGEXES) {
    re.lastIndex = 0;
    const m = re.exec(text);
    if (m) {
      add(
        'IP_GK_CODON_RING',
        term,
        `Gene Keys Codon Ring name "${term}" is prohibited in "${field}".`
      );
    }
  }
  GENERIC_RING_RE.lastIndex = 0;
  for (const m of text.matchAll(GENERIC_RING_RE)) {
    add(
      'IP_GK_CODON_RING',
      m[0],
      `Codon Ring-style name "${m[0]}" is prohibited in "${field}".`
    );
  }

  // 3. Distinctive Rudd coinages (always banned case-insensitively everywhere)
  for (const { term, re } of COINAGE_REGEXES) {
    re.lastIndex = 0;
    const m = re.exec(text);
    if (m) {
      add(
        'IP_GK_COINAGE',
        m[0],
        `Gene Keys restricted vocabulary "${m[0]}" is prohibited in "${field}".`
      );
    }
  }

  // 4. Spectrum words (all 192 + variants):
  //    - In GK/hexagram contexts: ALL 192 words banned case-insensitively
  //    - In non-GK contexts: banned when capitalised as a term mid-sentence
  if (gkContext) {
    if (hexagramNumber && GK_SPECTRUM_TRIADS[hexagramNumber]) {
      for (const word of GK_SPECTRUM_TRIADS[hexagramNumber]) {
        const re = makeWordPattern(word, 'i');
        const m = re.exec(text);
        if (m) {
          add(
            'IP_GK_OWN_TRIAD',
            word,
            `Hexagram ${hexagramNumber} must not use its Gene Keys spectrum word "${word}" in "${field}".`
          );
        }
      }
    }
    for (const { term, re } of SPECTRUM_CI_REGEXES) {
      re.lastIndex = 0;
      const m = re.exec(text);
      if (m) {
        add(
          'IP_GK_SPECTRUM_WORD',
          term,
          `Gene Keys spectrum word "${term}" is prohibited in GK/hexagram context ("${field}").`
        );
      }
    }
  } else if (!isHeadline) {
    // Non-GK prose: catch any of the 192 words capitalised as a term mid-sentence
    for (const { term, re } of SPECTRUM_CS_REGEXES) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        if (!isSentenceStart(text, m.index)) {
          add(
            'IP_GK_CAPITALISED_TERM',
            term,
            `Capitalised Gene Keys spectrum term "${term}" is prohibited mid-sentence in "${field}".`
          );
          break;
        }
      }
    }
  }

  // 5. Capitalised "Shadow" / "Gift" mid-sentence in non-headline text
  if (!isHeadline) {
    for (const term of ['Shadow', 'Gift']) {
      const re = makeWordPattern(term, 'g');
      let m;
      while ((m = re.exec(text)) !== null) {
        if (!isSentenceStart(text, m.index)) {
          add(
            'IP_GK_LEVEL_TERM',
            term,
            `Capitalised Gene Keys level term "${term}" is prohibited mid-sentence in "${field}".`
          );
          break;
        }
      }
    }
  } else {
    // In headlines, disallow explicit Shadow / Gift / Siddhi framing
    for (const term of ['Shadow', 'Gift', 'Siddhi']) {
      const re = makeWordPattern(term, 'i');
      const m = re.exec(text);
      if (m) {
        add(
          'IP_GK_LEVEL_TERM',
          m[0],
          `Gene Keys level term "${m[0]}" is prohibited in headline.`
        );
      }
    }
  }

  // 6. Wilhelm/Baynes copyrighted hexagram title on `hexagram.N` headline
  if (isHeadline && hexagramNumber && WILHELM_BAYNES_TITLES[hexagramNumber]) {
    const wbTitle = WILHELM_BAYNES_TITLES[hexagramNumber];
    // Multi-word titles are caught as a phrase anywhere in the headline; one-word titles
    // ("Peace", "The Well") only when the headline is that title, so ordinary words stay usable.
    // Any run of non-letters counts as one space, so hyphens, slashes and punctuation don't hide a title.
    const norm = (s) =>
      s.replace(/[^A-Za-z]+/g, ' ').trim().toLowerCase();
    const core = norm(wbTitle).replace(/^the /, '');
    const bare = norm(text).replace(/^the /, '');
    const hit = core.includes(' ') ? makeWordPattern(core, 'i').test(norm(text)) : bare === core;
    if (hit) {
      add(
        'IP_WILHELM_BAYNES_TITLE',
        wbTitle,
        `Hexagram ${hexagramNumber} headline must not reproduce the copyrighted Wilhelm/Baynes title "${wbTitle}".`
      );
    }
  }

  return violations;
}

/**
 * Collect every string field of an editorial entry for comprehensive IP wall scanning.
 * @param {Record<string, any>} entry
 * @returns {Array<{ field: string, value: string, isHeadline: boolean }>}
 */
function collectAllTextFields(entry) {
  const fields = [];
  if (!entry || typeof entry !== 'object') return fields;

  for (const key of ['headline', 'tension', 'question', 'fact', 'uncertaintyNote']) {
    if (typeof entry[key] === 'string') {
      fields.push({ field: key, value: entry[key], isHeadline: key === 'headline' });
    }
  }
  if (entry.byContext && typeof entry.byContext === 'object' && !Array.isArray(entry.byContext)) {
    for (const [ctx, val] of Object.entries(entry.byContext)) {
      if (typeof val === 'string') {
        fields.push({ field: `byContext.${ctx}`, value: val, isHeadline: false });
      }
    }
  }
  if (Array.isArray(entry.sources)) {
    entry.sources.forEach((src, i) => {
      if (typeof src === 'string') {
        fields.push({ field: `sources[${i}]`, value: src, isHeadline: false });
      }
    });
  }
  return fields;
}

/**
 * Run the mechanical Gene Keys IP wall across every text field of an entry.
 * @param {Record<string, any>} entry
 * @returns {{ passed: boolean, violations: Array<{ entryId: string, field: string, code: string, severity: 'error', term: string, message: string }> }}
 */
export function checkIpWall(entry) {
  const entryId = (entry && typeof entry.id === 'string' && entry.id) || '<unknown>';
  const violations = [];
  if (!entry || typeof entry !== 'object') {
    return { passed: true, violations };
  }

  const hexMatch = typeof entry.id === 'string' ? /^(?:hexagram|daily\.gate)\.(\d+)$/.exec(entry.id) : null;
  const hexagramNumber = hexMatch ? Number(hexMatch[1]) : null;
  const gkContext =
    entry.kind === 'hexagram' ||
    entry.kind === 'daily-gate' ||
    entry.id === 'system.gk' ||
    entry.tradition === 'i-ching';

  const textFields = collectAllTextFields(entry);
  for (const { field, value, isHeadline } of textFields) {
    // A `sources` line in the one fixed credit form may name the system and its author, as the
    // plate's credit line does. The fact line may carry the engine's Human Design labels ("Sacral Authority",
    // a "Dominance" bond), which happen to be spectrum words. Everything else is scanned in full.
    if (field.startsWith('sources[') && SOURCE_CREDIT_LINE_RE.test(value.trim())) continue;
    const scanned = field === 'fact' && !gkContext ? value.replace(FACT_ENGINE_LABEL_RE, ' ') : value;
    violations.push(
      ...scanTextForIpViolations(scanned, {
        entryId,
        field,
        gkContext,
        hexagramNumber,
        isHeadline
      })
    );
  }

  // Entry-wide cross-field check: reject co-occurrence of 2+ words from any single GK triad
  // OR co-occurrence of 2+ level words ({shadow, gift, siddhi}) anywhere in the entry.
  const combinedProse = textFields
    .filter((f) => !f.field.startsWith('sources['))
    .map((f) => (f.field === 'fact' && !gkContext ? f.value.replace(FACT_ENGINE_LABEL_RE, ' ') : f.value))
    .join(' ');

  if (combinedProse) {
    const levelHits = ['shadow', 'gift', 'siddhi'].filter((w) =>
      makeWordPattern(w, 'i').test(combinedProse)
    );
    if (levelHits.length >= 2) {
      violations.push({
        entryId,
        field: 'entry',
        code: 'IP_GK_LEVEL_PAIRING',
        severity: 'error',
        term: levelHits.join(' + '),
        message: `Entry combines Gene Keys spectrum level terms (${levelHits.join(', ')}).`
      });
    }

    if (!gkContext) {
      for (const triad of TRIAD_ENTRY_MATCHERS) {
        const matchedWords = triad.words
          .filter((w) => w.re.test(combinedProse))
          .map((w) => w.term);
        if (matchedWords.length >= 2) {
          violations.push({
            entryId,
            field: 'entry',
            code: 'IP_GK_TRIAD_PAIRING',
            severity: 'error',
            term: matchedWords.join(' + '),
            message: `Entry combines multiple words from Gene Keys triad ${triad.key} (${matchedWords.join(', ')}).`
          });
        }
      }
    }
  }

  return { passed: violations.length === 0, violations };
}

/**
 * Run both the mechanical style linter and the mechanical IP wall on an entry.
 * @param {Record<string, any>} entry
 * @returns {{
 *   passed: boolean,
 *   errors: Array<{ entryId: string, field: string, code: string, severity: 'error', term?: string, message: string }>,
 *   warnings: Array<{ entryId: string, field: string, code: string, severity: 'warning', term?: string, message: string }>,
 *   metrics: { headlineChars: number, tensionChars: number, tensionSentences: number, questionChars: number, gradeLevel: number }
 * }}
 */
export function lintEntry(entry) {
  const entryId = (entry && typeof entry.id === 'string' && entry.id) || '<unknown>';
  const errors = [];
  const warnings = [];

  const pushError = (field, code, message, term) => {
    const item = { entryId, field, code, severity: 'error', message };
    if (term !== undefined) item.term = term;
    errors.push(item);
  };
  const pushWarning = (field, code, message, term) => {
    const item = { entryId, field, code, severity: 'warning', message };
    if (term !== undefined) item.term = term;
    warnings.push(item);
  };

  const headline = typeof entry?.headline === 'string' ? entry.headline : '';
  const tension = typeof entry?.tension === 'string' ? entry.tension : '';
  const question = typeof entry?.question === 'string' ? entry.question : '';

  // 1. Lengths and punctuation
  if (headline.length > STYLE_LIMITS.headlineMaxChars) {
    pushError(
      'headline',
      'STYLE_HEADLINE_LENGTH',
      `Headline exceeds ${STYLE_LIMITS.headlineMaxChars} characters (${headline.length}).`
    );
  }
  if (/[.!]$/.test(headline)) {
    pushError(
      'headline',
      'STYLE_HEADLINE_PUNCTUATION',
      'Headline must not end with a period or exclamation mark.'
    );
  }
  if (headline.includes('!')) {
    pushError('headline', 'STYLE_EXCLAMATION', 'Headline must not contain exclamation marks.');
  }

  const maxTensionChars = entry?.kind === 'daily-gate' ? 180 : STYLE_LIMITS.tensionMaxChars;
  if (tension.length > maxTensionChars) {
    pushError(
      'tension',
      'STYLE_TENSION_LENGTH',
      `Tension exceeds ${maxTensionChars} characters (${tension.length}).`
    );
  }
  if (tension.includes('!')) {
    pushError('tension', 'STYLE_EXCLAMATION', 'Tension must not contain exclamation marks.');
  }
  const tensionSentences = splitSentences(tension);
  const minTensionSentences = STYLE_LIMITS.tensionMinSentences;
  const maxTensionSentences =
    entry?.kind === 'daily-gate' ? 1 : STYLE_LIMITS.tensionMaxSentences;
  if (
    tension &&
    (tensionSentences.length < minTensionSentences || tensionSentences.length > maxTensionSentences)
  ) {
    const expectedLabel =
      minTensionSentences === maxTensionSentences
        ? `exactly ${maxTensionSentences} sentence${maxTensionSentences === 1 ? '' : 's'}`
        : `${minTensionSentences} to ${maxTensionSentences} sentences`;
    pushError(
      'tension',
      'STYLE_TENSION_SENTENCES',
      `Tension must be ${expectedLabel} (found ${tensionSentences.length}).`
    );
  }
  for (let i = 0; i < tensionSentences.length; i++) {
    const s = tensionSentences[i];
    if (!s.endsWith('.')) {
      pushError(
        'tension',
        'STYLE_TENSION_PUNCTUATION',
        `Tension sentence ${i + 1} must end with a period.`
      );
    }
    if (IMPERATIVE_OPENERS_RE.test(s)) {
      const m = IMPERATIVE_OPENERS_RE.exec(s);
      pushError(
        'tension',
        'STYLE_IMPERATIVE_ADVICE',
        `Tension sentence ${i + 1} reads as imperative advice ("${m[0]}"). Name a tension instead.`,
        m[0]
      );
    }
  }

  for (const { sentence, term } of findCertaintyAboutReader(tension)) {
    pushError(
      'tension',
      'STYLE_CERTAIN_ABOUT_READER',
      `Tension is certain about the reader ("${term}"): "${sentence}" Use may, can, often, or tends to.`,
      term
    );
  }
  const traditionName = entry?.kind === 'natal' ? NATAL_TRADITION_NAMES[entry.tradition] : undefined;
  if (tension && traditionName && !tension.includes(traditionName)) {
    pushError(
      'tension',
      'STYLE_NO_TRADITION',
      `A natal note must name its tradition ("${traditionName}").`
    );
  }

  // Helper to lint any reflective question (`question` and `byContext.*`)
  const lintQuestionField = (fieldName, value) => {
    if (value.length > STYLE_LIMITS.questionMaxChars) {
      pushError(
        fieldName,
        'STYLE_QUESTION_LENGTH',
        `Field "${fieldName}" exceeds ${STYLE_LIMITS.questionMaxChars} characters (${value.length}).`
      );
    }
    if (value.includes('!')) {
      pushError(fieldName, 'STYLE_EXCLAMATION', `Field "${fieldName}" must not contain exclamation marks.`);
    }
    const qSentences = splitSentences(value);
    if (qSentences.length !== STYLE_LIMITS.questionSentences) {
      pushError(
        fieldName,
        'STYLE_QUESTION_SENTENCES',
        `Field "${fieldName}" must be exactly 1 sentence (found ${qSentences.length}).`
      );
    }
    if (!value.endsWith('?')) {
      pushError(fieldName, 'STYLE_QUESTION_MARK', `Field "${fieldName}" must end with a question mark.`);
    }
    if (YES_NO_OPENERS_RE.test(value)) {
      const m = YES_NO_OPENERS_RE.exec(value);
      pushError(
        fieldName,
        'STYLE_YES_NO_QUESTION',
        `Field "${fieldName}" appears to be a yes/no question ("${m[0]}..."). Use an open-ended question.`,
        m[0]
      );
    }
  };

  if (question) {
    lintQuestionField('question', question);
  }

  const proseFields = [
    { field: 'headline', value: headline },
    { field: 'tension', value: tension },
    { field: 'question', value: question }
  ];

  if (entry?.byContext && typeof entry.byContext === 'object' && !Array.isArray(entry.byContext)) {
    for (const [ctx, val] of Object.entries(entry.byContext)) {
      if (typeof val === 'string') {
        const fname = `byContext.${ctx}`;
        lintQuestionField(fname, val);
        proseFields.push({ field: fname, value: val });
      }
    }
  }

  // 2. Doom titles in headline
  for (const { term, re } of DOOM_REGEXES) {
    if (re.test(headline)) {
      pushError(
        'headline',
        'STYLE_DOOM_HEADLINE',
        `Headline contains banned doom word "${term}".`,
        term
      );
    }
  }

  // 3. Zero-woo / predictive absolutes & AI clichés across all prose fields (+ uncertaintyNote)
  const wooAndClicheFields = [...proseFields];
  if (typeof entry?.uncertaintyNote === 'string') {
    wooAndClicheFields.push({ field: 'uncertaintyNote', value: entry.uncertaintyNote });
  }

  const HD_TYPE_EXEMPT_RE = /\bManifesting Generators?\b/gi;

  for (const { field, value } of wooAndClicheFields) {
    if (!value) continue;
    const wooScanned = value.replace(HD_TYPE_EXEMPT_RE, ' ');
    for (const { term, re } of WOO_REGEXES) {
      const m = re.exec(wooScanned);
      if (m) {
        pushError(
          field,
          'STYLE_WOO_OR_PREDICTION',
          `Field "${field}" contains prohibited woo/predictive phrase "${m[0]}".`,
          m[0]
        );
      }
    }
    for (const { term, re } of CLICHE_REGEXES) {
      const m = re.exec(value);
      if (m) {
        pushError(
          field,
          'STYLE_AI_CLICHE',
          `Field "${field}" contains prohibited AI-slop cliché "${m[0]}".`,
          m[0]
        );
      }
    }
  }

  // 4. Reject contrived poetic titles & AI-self-help / manufactured-intimacy cadence
  for (const { label, re } of CONTRIVED_HEADLINE_PATTERNS) {
    const m = re.exec(headline);
    if (m) {
      pushError(
        'headline',
        'STYLE_CONTRIVED_CADENCE',
        `Headline uses contrived poetic framing (${label}): "${headline}". Use a plain structural label.`,
        m[0]
      );
    }
  }
  const shape = HEADLINE_SHAPES[entry?.kind];
  if (headline && shape && !shape.test(headline)) {
    pushError(
      'headline',
      'STYLE_HEADLINE_NOT_PLAIN',
      `Headline "${headline}" is not a plain ${entry.kind} label (expected e.g. "Saturn square natal Sun", "Venus Mahadasha", "Channel 10–20", "Hexagram 23, Bo").`,
      headline
    );
  }
  for (const { field, value } of wooAndClicheFields) {
    if (!value) continue;
    for (const { term, re } of CONTRIVED_REGEXES) {
      const m = re.exec(value);
      if (m) {
        pushError(
          field,
          'STYLE_CONTRIVED_CADENCE',
          `Field "${field}" contains contrived or self-help phrase "${m[0]}".`,
          m[0]
        );
      }
    }
  }

  // 5. Reading level (<= US grade 8; warning at 9, error at 11)
  const readingText = [tension, question].filter(Boolean).join(' ');
  const gradeLevel = computeReadingGrade(readingText);
  if (gradeLevel >= STYLE_LIMITS.gradeError) {
    pushError(
      'tension',
      'STYLE_READING_LEVEL',
      `Flesch-Kincaid reading grade ${gradeLevel} is >= ${STYLE_LIMITS.gradeError} (target <= 8).`
    );
  } else if (gradeLevel >= STYLE_LIMITS.gradeWarning) {
    pushWarning(
      'tension',
      'STYLE_READING_LEVEL',
      `Flesch-Kincaid reading grade ${gradeLevel} is >= ${STYLE_LIMITS.gradeWarning} (target <= 8).`
    );
  }

  // 6. Mechanical Gene Keys IP wall
  const ip = checkIpWall(entry);
  errors.push(...ip.violations);

  return {
    passed: errors.length === 0,
    errors,
    warnings,
    metrics: {
      headlineChars: headline.length,
      tensionChars: tension.length,
      tensionSentences: tensionSentences.length,
      questionChars: question.length,
      gradeLevel
    }
  };
}
