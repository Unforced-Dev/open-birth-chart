// Calculation ids and their resolution chain into the editorial corpus.
// One id links a drawn element (data-calc-id), a corpus entry, a note anchor, a reading citation
// and an MCP argument. Ids are lowercase, dot-separated, hyphen inside a segment, and carry no
// personal data.
//
// Engine keys are camelCase (`northNode`, `lifeWork`); ids use the hyphen form (`north-node`,
// `life-work`). seg() and engineKey() convert both ways.

const SEGMENT = '[a-z0-9]+(?:-[a-z0-9]+)*';
const BASE_RE = new RegExp(`^${SEGMENT}(?:\\.${SEGMENT})*$`);
const DATE = '\\d{4}-\\d{2}-\\d{2}';
const INSTANCE_RE = new RegExp(`^(${SEGMENT}(?:\\.${SEGMENT})*)@(${DATE})$`);

/** One id segment from an engine key or a display value: 'northNode' → 'north-node', '2/5' → '2-5'. */
export function seg(value) {
  const s = String(value)
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!s) throw new RangeError(`Cannot make an id segment from ${JSON.stringify(value)}`);
  return s;
}

/** The engine's camelCase key for an id segment: 'north-node' → 'northNode'. */
export function engineKey(segment) {
  return String(segment).replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
}

function join(...parts) {
  return parts.filter((p) => p !== undefined && p !== null && p !== '').map(seg).join('.');
}

export const ASPECTS = Object.freeze(['conjunction', 'opposition', 'square', 'trine', 'sextile']);
export const ASPECT_ANGLE = Object.freeze({ conjunction: 0, opposition: 180, square: 90, trine: 120, sextile: 60 });

/** conjunction | hard (square, opposition) | soft (trine, sextile). */
export function aspectFamily(aspect) {
  if (aspect === 'conjunction') return 'conjunction';
  if (aspect === 'square' || aspect === 'opposition') return 'hard';
  if (aspect === 'trine' || aspect === 'sextile') return 'soft';
  throw new RangeError(`Unknown aspect "${aspect}"`);
}

/** Self-aspects that are life cycles. Key: '<body>.<aspect>' in id form. */
export const CYCLES = Object.freeze({
  'jupiter.conjunction': 'cycle.jupiter.return',
  'saturn.conjunction': 'cycle.saturn.return',
  'saturn.opposition': 'cycle.saturn.opposition',
  'saturn.square': 'cycle.saturn.square',
  'uranus.square': 'cycle.uranus.square',
  'uranus.opposition': 'cycle.uranus.opposition',
  'uranus.conjunction': 'cycle.uranus.return',
  'neptune.square': 'cycle.neptune.square',
  'pluto.square': 'cycle.pluto.square',
  'chiron.conjunction': 'cycle.chiron.return',
  'north-node.conjunction': 'cycle.nodal.return',
  'north-node.opposition': 'cycle.nodal.reversal'
});

/** The cycle a self-aspect stands for, or null. */
export function cycleFor(body, aspect, point) {
  const b = seg(body);
  if (b !== seg(point)) return null;
  return CYCLES[`${b}.${aspect}`] ?? null;
}

/** Fixed order of the six personal bodies in a synastry id. */
export const SYNASTRY_BODIES = Object.freeze(['sun', 'moon', 'mercury', 'venus', 'mars', 'saturn']);

function channelPair(a, b) {
  const x = Number(a), y = Number(b);
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 1 || y < 1 || x > 64 || y > 64) {
    throw new RangeError(`Bad channel gates ${a}, ${b}`);
  }
  return x < y ? `${x}-${y}` : `${y}-${x}`;
}

function assertDate(date) {
  if (!new RegExp(`^${DATE}$`).test(date)) throw new RangeError(`Bad date "${date}", want YYYY-MM-DD`);
  return date;
}

export const ids = Object.freeze({
  /** natal.<system>.<body>[.<facet>] — `natal.tropical.sun`, `natal.hd.personality.sun`, `natal.gk.life-work`. */
  natal: (system, ...rest) => join('natal', system, ...rest),
  /** natal.hd.channel.<a>-<b> (gates ascending). */
  hdChannel: (a, b) => `natal.hd.channel.${channelPair(a, b)}`,
  /** natal.hd.center.<key>. */
  hdCenter: (key) => join('natal', 'hd', 'center', key),
  /** sky.<body>: the transiting body as a cause. */
  sky: (body) => join('sky', body),
  /** transit.<body>.<aspect>.<point>. */
  transit: (body, aspect, point) => {
    if (!ASPECTS.includes(aspect)) throw new RangeError(`Unknown aspect "${aspect}"`);
    return join('transit', body, aspect, point);
  },
  /** dasha.<lord>[.<sublord>]. */
  dasha: (lord, sublord) => join('dasha', lord, sublord),
  /** hd.channel.<a>-<b>.em: a channel that two gate holders (a person and the sky, or two people) complete. */
  hdChannelEm: (a, b) => `hd.channel.${channelPair(a, b)}.em`,
  /** bond.hd.<n>-<9-n>, or bond.hd.open when five or fewer centers are defined together. */
  bondDefinition: (definedTogether) => {
    if (!Number.isInteger(definedTogether) || definedTogether < 0 || definedTogether > 9) {
      throw new RangeError(`definedTogether must be 0–9, got ${definedTogether}`);
    }
    return definedTogether <= 5 ? 'bond.hd.open' : `bond.hd.${definedTogether}-${9 - definedTogether}`;
  },
  /** bond.hd.<type>: electromagnetic | compromise | dominance | companionship. */
  bondChannelType: (type) => join('bond', 'hd', type),
  /** bond.syn.<a>.<family>.<b>, bodies in the fixed order of SYNASTRY_BODIES whoever holds which. */
  bondSynastry: (bodyA, aspect, bodyB) => {
    const a = seg(bodyA), b = seg(bodyB);
    const ia = SYNASTRY_BODIES.indexOf(a), ib = SYNASTRY_BODIES.indexOf(b);
    if (ia < 0 || ib < 0) throw new RangeError(`Synastry ids cover ${SYNASTRY_BODIES.join(', ')} only`);
    const [first, second] = ia <= ib ? [a, b] : [b, a];
    return `bond.syn.${first}.${aspectFamily(aspect)}.${second}`;
  },
  /** bond.timing.<state>: both-active | one-active | both-quiet. */
  bondTiming: (state) => join('bond', 'timing', state),
  /** hexagram.<1–64>. */
  hexagram: (n) => {
    if (!Number.isInteger(n) || n < 1 || n > 64) throw new RangeError(`Hexagram must be 1–64, got ${n}`);
    return `hexagram.${n}`;
  },
  /** daily.gate.<1–64>: deterministic daily sky contemplation gate entry. */
  dailyGate: (n) => {
    if (!Number.isInteger(n) || n < 1 || n > 64) throw new RangeError(`Daily gate must be 1–64, got ${n}`);
    return `daily.gate.${n}`;
  },
  /** <id>@<start date>: one occurrence. */
  instance: (id, startDate) => `${id}@${assertDate(startDate)}`,
  /** ch:<lead instance>. */
  chapter: (leadId, startDate) => `ch:${leadId}@${assertDate(startDate)}`,
  /** ov:<a's instance>+<b's instance>: one overlap of two people's chapters. */
  overlap: (chapterIdA, chapterIdB) => `ov:${chapterIdA.replace(/^ch:/, '')}+${chapterIdB.replace(/^ch:/, '')}`
});

/** True for a well-formed base id, instance, chapter or overlap id. */
export function isCalcId(id) {
  if (typeof id !== 'string') return false;
  if (id.startsWith('ch:')) return INSTANCE_RE.test(id.slice(3));
  if (id.startsWith('ov:')) {
    const parts = id.slice(3).split('+');
    return parts.length === 2 && parts.every((p) => INSTANCE_RE.test(p));
  }
  return BASE_RE.test(id) || INSTANCE_RE.test(id);
}

/**
 * Split an id. Returns { form: 'base'|'instance'|'chapter', base, date, family, parts } and, for the
 * families that have fields, those fields. Throws on anything that is not a calc id.
 */
export function parseId(id) {
  if (!isCalcId(id) || id.startsWith('ov:')) throw new RangeError(`Not a calculation id: ${JSON.stringify(id)}`);
  let form = 'base', rest = id, date = null;
  if (rest.startsWith('ch:')) { form = 'chapter'; rest = rest.slice(3); }
  const m = INSTANCE_RE.exec(rest);
  if (m) { if (form === 'base') form = 'instance'; rest = m[1]; date = m[2]; }
  const parts = rest.split('.');
  const out = { form, base: rest, date, family: parts[0], parts };
  if (parts[0] === 'transit' && parts.length === 4) {
    Object.assign(out, { body: parts[1], aspect: parts[2], point: parts[3] });
  } else if (parts[0] === 'dasha') {
    Object.assign(out, { lord: parts[1], sublord: parts[2] ?? null });
  } else if (parts[0] === 'sky') {
    out.body = parts[1];
  } else if (parts[0] === 'natal') {
    Object.assign(out, { system: parts[1], rest: parts.slice(2) });
  } else if (parts[0] === 'hd' && parts[1] === 'channel') {
    out.gates = parts[2].split('-').map(Number);
  } else if (parts[0] === 'hexagram') {
    out.number = Number(parts[1]);
  }
  return out;
}

/**
 * Where an id looks in the corpus. Returns slots; each slot is a fallback chain, first
 * approved entry wins. A sub-period has two slots (period, then sub-period).
 *   transit.saturn.square.sun        → [['transit.saturn.hard.sun']]
 *   transit.pluto.conjunction.moon   → [['transit.pluto.conjunction.moon']]
 *   transit.saturn.conjunction.saturn→ [['cycle.saturn.return']]
 *   dasha.saturn.mercury             → [['dasha.saturn'], ['antardasha.mercury']]
 *   anything else                    → [[id]]
 */
export function editorialTargets(id) {
  const p = parseId(id);
  if (p.family === 'transit' && p.aspect) {
    const cycle = cycleFor(p.body, p.aspect, p.point);
    if (cycle) return [[cycle]];
    const family = aspectFamily(p.aspect);
    const general = `transit.${p.body}.${family}.${p.point}`;
    return [p.base === general ? [general] : [p.base, general]];
  }
  if (p.base === 'cycle.saturn.return-first' || p.base === 'cycle.saturn.return-second') {
    return [[p.base, 'cycle.saturn.return']];
  }
  if (p.base === 'cycle.nodal.opposition') {
    return [['cycle.nodal.reversal']];
  }
  if (p.family === 'dasha' && p.sublord) return [[`dasha.${p.lord}`], [`antardasha.${p.sublord}`]];
  return [[p.base]];
}

/**
 * Resolve an id against corpus entries. Accepts either an entries map (`{ [id]: Entry }`)
 * or a corpus object returned by `selectCorpus` (`{ entries, allowReviewed }`).
 * By default only `approved` entries resolve; `reviewed` entries resolve ONLY when
 * `allowReviewed === true` (either in `options` or on the corpus object). `draft` NEVER resolves.
 * Returns { entries: Entry[], path: string[] }; nothing allowed → both empty.
 */
export function resolveEditorial(id, entriesOrCorpus, options = {}) {
  const found = [], path = [];
  if (!entriesOrCorpus || typeof entriesOrCorpus !== 'object') return { entries: found, path };
  const isCorpusObj =
    Object.prototype.hasOwnProperty.call(entriesOrCorpus, 'entries') &&
    entriesOrCorpus.entries &&
    typeof entriesOrCorpus.entries === 'object' &&
    !Array.isArray(entriesOrCorpus.entries);
  const entries = isCorpusObj ? entriesOrCorpus.entries : entriesOrCorpus;
  const allowReviewed = typeof options?.allowReviewed === 'boolean'
    ? options.allowReviewed
    : (isCorpusObj && entriesOrCorpus.allowReviewed === true);
  if (!entries) return { entries: found, path };
  for (const chain of editorialTargets(id)) {
    for (const candidate of chain) {
      const entry = entries[candidate];
      if (entry && (entry.status === 'approved' || (allowReviewed && entry.status === 'reviewed'))) {
        found.push(entry);
        path.push(candidate);
        break;
      }
    }
  }
  return { entries: found, path };
}
