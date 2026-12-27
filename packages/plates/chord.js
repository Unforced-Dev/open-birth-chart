// The Planetary Chord: one body, every plate. Resolves a planet, a calc id or a chapter
// id to the `data-calc-id` targets on all five plates, and draws the Chord strip.
//
//   getHighlightedCalcIds(envelope, target) → [calcId…]
//   chordTargets(envelope, calcIdsOrTarget) → { hd: [selector…], gk, tropical, vedic, places }
//   describeGaps(targets) → ['Places: no line involved', …]   (what the Why drawer says instead)
//   renderChordStripSVG(envelope, options) → '<svg…>'
//
// DOM-free: selectors are strings the app passes to querySelectorAll, adding class `is-lit`.

import { CHORD_BODIES, GK_SOURCES, seg, formatFact } from '@natal/contract';
import {
  COLOR, FONT, TYPE, STROKE, PLATE_WIDTH, escSvg, num, tag, glyph, BODY_LABEL, bodyOf, CHORD_BODY,
  checkEnvelope, systemData, makeContext, frame, header, footer, wrap, attrs
} from './common.js';

export const PLATE_SYSTEMS = Object.freeze(['hd', 'gk', 'tropical', 'vedic', 'places']);
const PLACES_BODIES = new Set(['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto']);
const VEDIC_BODIES = new Set(['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn']);
const HD_BODIES = new Set(['sun', 'earth', 'moon', 'north-node', 'south-node', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto']);
const TROPICAL_BODIES = new Set(['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto', 'north-node']);
const SAFE_ID = /^[a-z0-9][a-z0-9:@._-]*$/i;

/** The Chord body a target names, if any: a body name, or a natal position of one ('natal.tropical.saturn'). */
export function targetBody(value) {
  if (typeof value !== 'string') return null;
  const viaId = SAFE_ID.test(value.trim()) ? bodyOfId(value.trim()) : null;
  const b = bodyName(value) ?? (viaId ? bodyName(viaId) : null);
  return b && CHORD_BODIES.some((c) => seg(c) === b) ? b : null;
}

/** A body name in any case or form ('Saturn', 'northNode', 'north-node', 'rahu') → id form, else null. */
export function bodyName(value) {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z -]*$/.test(value.trim())) return null;
  const s = seg(value.trim());
  const b = CHORD_BODY[s] ?? s;
  return HD_BODIES.has(b) ? b : null;
}

/** Every calc id that shows `body` (id form) across the five plates. */
export function bodyCalcIds(body) {
  const b = CHORD_BODY[body] ?? body;
  const out = [];
  if (TROPICAL_BODIES.has(b)) out.push(`natal.tropical.${b}`);
  if (VEDIC_BODIES.has(b)) out.push(`natal.vedic.${b}`);
  if (b === 'north-node') out.push('natal.vedic.rahu');
  if (b === 'south-node') out.push('natal.vedic.ketu');
  if (HD_BODIES.has(b)) out.push(`natal.hd.personality.${b}`, `natal.hd.design.${b}`);
  for (const [sphere, [, src]] of Object.entries(GK_SOURCES)) {
    if (seg(src) === b) out.push(`natal.gk.${seg(sphere)}`);
  }
  if (PLACES_BODIES.has(b)) for (const a of ['mc', 'ic', 'asc', 'dsc']) out.push(`natal.places.${b}.${a}`);
  return out;
}

function findChapter(envelope, id) {
  const d = envelope.data ?? {};
  return [d.lead, ...(d.chapters ?? [])].find((c) => c && c.id === id) ?? null;
}

/** The body behind a calc id, if it names one. */
function bodyOfId(id) {
  if (id.startsWith('natal.gk.')) {
    const sphere = id.slice('natal.gk.'.length).replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
    return GK_SOURCES[sphere] ? seg(GK_SOURCES[sphere][1]) : null;
  }
  if (/^natal\.(tropical|vedic|hd\.(personality|design)|places)\./.test(id)) {
    const b = bodyOf(id);
    return CHORD_BODY[b] ?? b;
  }
  if (id.startsWith('sky.')) {
    return bodyName(id.slice(4));
  }
  if (id.startsWith('cycle.')) {
    const seg1 = id.split('.')[1] || '';
    if (seg1 === 'nodal') return 'north-node';
    return bodyName(seg1);
  }
  if (id.startsWith('transit.')) {
    const parts = id.split('.');
    return bodyName(parts[3] || '') ?? bodyName(parts[1] || '');
  }
  return null;
}

/**
 * The calc ids to light for a target: a planet ('saturn', 'northNode', 'north-node'), a calc id
 * ('natal.tropical.sun', 'natal.hd.channel.12-22', 'dasha.mercury'), a sky id ('sky.saturn') or a
 * chapter id ('ch:transit.saturn.square.sun@2026-01-03', looked up in envelope.data), or a chapter
 * object itself (so a chart envelope can be lit by a chapter from the timing envelope).
 * A planet or a natal position of a planet lights that body on every plate.
 */
export function getHighlightedCalcIds(envelope, target) {
  checkEnvelope(envelope);
  if (Array.isArray(target)) return [...new Set(target.flatMap((t) => getHighlightedCalcIds(envelope, t)))];
  // A chapter object (from a timing envelope) can light a chart envelope that does not list it.
  if (target && typeof target === 'object' && typeof target.id === 'string' && target.id.startsWith('ch:')) return chapterIds(target);
  if (typeof target !== 'string' || !target) return [];
  const t = target.trim();
  const body = bodyName(t);
  if (body) return bodyCalcIds(body);
  if (!SAFE_ID.test(t)) return [];
  if (t.startsWith('ch:')) {
    const ch = findChapter(envelope, t);
    return ch ? chapterIds(ch) : [t];
  }
  if (t.startsWith('dasha.')) return [...new Set([t, ...periodIds(t)])];
  const b = bodyOfId(t);
  return b ? [...new Set([t, ...bodyCalcIds(b)])] : [t];
}

function chapterIds(ch) {
  if (!SAFE_ID.test(ch.id)) return [];
  const ids = [ch.id, ch.cause].filter((x) => x && SAFE_ID.test(x));
  for (const lens of ch.lenses ?? []) {
    if (!lens.factId || !SAFE_ID.test(lens.factId)) continue;
    ids.push(lens.factId);
    // A lens on the moving body (`sky.saturn`) lights its transit marks, not the birth Saturn:
    // "Saturn trine Ascendant" touches the Ascendant, and the birth Saturn is not part of it.
    if (lens.factId.startsWith('sky.')) continue;
    const b = bodyOfId(lens.factId);
    if (b) ids.push(...bodyCalcIds(b));
  }
  if (ch.kind === 'period' && ch.editorialId) ids.push(...periodIds(ch.editorialId));
  return [...new Set(ids)];
}

function periodIds(id) {
  // dasha.mercury.moon → the strip segments and the lords' positions
  const parts = id.split('.').slice(1);
  const ids = [];
  for (let i = 1; i <= parts.length; i++) ids.push('dasha.' + parts.slice(0, i).join('.'));
  for (const lord of parts) {
    if (VEDIC_BODIES.has(lord)) ids.push(`natal.vedic.${lord}`);
    if (lord === 'rahu' || lord === 'ketu') ids.push(`natal.vedic.${lord}`);
  }
  return ids;
}

/** Which plate draws an id. sky.* transit markers appear on the wheel, the bodygraph and the square. */
function platesFor(id) {
  if (id.startsWith('natal.hd.')) return ['hd'];
  if (id.startsWith('natal.gk.')) return ['gk'];
  if (id.startsWith('natal.tropical.')) return ['tropical'];
  if (id.startsWith('natal.vedic.') || id.startsWith('dasha.')) return ['vedic'];
  if (id.startsWith('natal.places.')) return ['places'];
  if (id.startsWith('sky.')) {
    // Jyotish draws only the seven visible grahas and the nodes; Uranus, Neptune and Pluto never light the square.
    const b = id.slice(4);
    return VEDIC_BODIES.has(b) || ['rahu', 'ketu', 'north-node', 'south-node'].includes(b) ? ['tropical', 'hd', 'vedic'] : ['tropical', 'hd'];
  }
  if (id.startsWith('ch:')) return ['tropical'];
  return [];
}

/**
 * Selectors to light on each plate. An id is kept for a plate only when that plate's
 * facts are in this envelope and include it, or when the envelope does not carry that plate at all
 * (then the id grammar decides). An empty list means the plate has nothing to light.
 */
export function chordTargets(envelope, calcIds) {
  checkEnvelope(envelope);
  const ids = getHighlightedCalcIds(envelope, calcIds);
  const out = { hd: [], gk: [], tropical: [], vedic: [], places: [] };
  const present = {};
  for (const s of PLATE_SYSTEMS) {
    const d = systemData(envelope, s);
    // Places curves (AC/DC) are drawn only from geometry; without it the plate shows meridians only.
    const drawn = d && s === 'places' && !d.geometry?.lines?.length ? d.facts.filter((f) => f.value?.type === 'meridian') : d?.facts;
    present[s] = d ? new Set(drawn.map((f) => f.id)) : null;
  }
  for (const id of ids) {
    for (const plate of platesFor(id)) {
      const known = present[plate];
      const factLike = id.startsWith('natal.');
      if (factLike && known && !known.has(id)) continue;
      out[plate].push(`[data-calc-id~="${id}"]`);
    }
  }
  for (const k of Object.keys(out)) out[k] = [...new Set(out[k])];
  return out;
}

const PLATE_NAME = { hd: 'Human Design', gk: 'Gene Keys', tropical: 'Tropical wheel', vedic: 'Vedic square', places: 'Places' };
/** One plain line per plate that lights nothing, for the Why drawer. */
export function describeGaps(targets) {
  return PLATE_SYSTEMS.filter((s) => !targets[s]?.length)
    .map((s) => `${PLATE_NAME[s]}: ${s === 'places' ? 'no line involved' : 'nothing to light'}`);
}

/**
 * The Chord strip: eleven bodies as 44-unit targets, the chosen one lit. With a `chord` envelope
 * it adds the same body written in each system, one line per system.
 *
 * options: { selected?: body, columns?: 6 | 11, width?, idPrefix?, name?, showName? }
 */
export function renderChordStripSVG(envelope, options = {}) {
  checkEnvelope(envelope);
  const columns = options.columns === 11 ? 11 : 6;
  const width = options.width ?? (columns === 11 ? 640 : PLATE_WIDTH);
  const chordBody = envelope.kind === 'chord' ? envelope.data.body : null;
  const bodies = CHORD_BODIES.map((b) => seg(b));
  const wanted = options.selected != null ? bodyName(options.selected) : chordBody;
  const selected = bodies.includes(wanted) ? wanted : null;
  const ctx = makeContext('chord', envelope, options, selected ? bodyCalcIds(selected) : []);
  const C = ctx.C || COLOR;

  const head = header(ctx, { title: 'Planetary Chord', sub: 'one body, every system', width });
  let y = head.height + 4;
  const gap = 6, pad = 16;
  const cellW = (width - pad * 2 - gap * (columns - 1)) / columns;
  const cellH = 48;
  let body = head.svg + '<g data-role="chord-strip">';
  CHORD_BODIES.forEach((b, i) => {
    const id = seg(b);
    const col = i % columns, row = Math.floor(i / columns);
    const x = pad + col * (cellW + gap), yy = y + row * (cellH + gap);
    const on = id === selected;
    const short = id === 'north-node' ? 'Node' : BODY_LABEL[id];
    const chipFill = on ? C.ink : C.plate;
    const chipStroke = on ? C.ochreStrong : C.rule;
    const glyphFill = on ? C.plate : C.ink;
    const labelFill = on ? C.plate : C.ink2;
    body += `<g${attrs({
      'data-chord-body': id,
      'data-planet': id,
      'data-selected': on ? 'true' : null,
      role: 'button',
      tabindex: '0',
      'aria-pressed': on ? 'true' : 'false',
      'aria-label': BODY_LABEL[id],
      class: on ? 'chord-chip is-selected is-lit' : 'chord-chip'
    })}>` +
      tag('rect', { x, y: yy, width: cellW, height: cellH, rx: 8, fill: chipFill, stroke: chipStroke, 'stroke-width': on ? STROKE.lit : 1 }) +
      tag('text', { x: x + cellW / 2, y: yy + 22, 'text-anchor': 'middle', 'font-family': FONT.glyph, 'font-size': 17, fill: glyphFill }, glyph(id)) +
      tag('text', { x: x + cellW / 2, y: yy + 39, 'text-anchor': 'middle', 'font-size': columns === 11 ? 10.5 : TYPE.small, 'font-weight': on ? 600 : 500, fill: labelFill }, escSvg(short)) +
      `</g>`;
  });
  body += '</g>';
  y += Math.ceil(CHORD_BODIES.length / columns) * (cellH + gap) + 6;

  const notes = [];
  if (envelope.kind === 'chord') {
    body += '<g data-role="notations">';
    for (const n of envelope.data.notations ?? []) {
      const label = PLATE_NAME[n.system] ?? n.system;
      const facts = [n.fact, ...(n.also ?? [])].filter(Boolean);
      const value = facts.length ? facts.map((f) => `${f.label} ${formatFact(f)}`).join(' · ') : (n.note ?? '—');
      const ids = facts.map((f) => f.id);
      const lines = wrap(value, width - pad * 2 - 96, TYPE.label).slice(0, 3);
      body += tag('line', { x1: pad, y1: y, x2: width - pad, y2: y, stroke: C.ruleSoft });
      body += tag('text', ctx.mark({ x: pad, y: y + 18, 'font-size': TYPE.small, 'font-weight': 600, fill: C.ink2, 'letter-spacing': 0.3 }, { ids, kind: 'text' }), escSvg(label.toUpperCase()));
      lines.forEach((l, i) => {
        body += tag('text', ctx.mark({ x: pad + 96, y: y + 18 + i * 16, 'font-size': TYPE.label, fill: facts.length ? C.ink : C.ink3 }, { ids, planet: selected, ts: facts.some((f) => f.sensitivity === 'timeSensitive'), kind: 'text' }), escSvg(l));
      });
      y += 10 + Math.max(1, lines.length) * 16 + 6;
    }
    body += '</g>';
    notes.push(...(envelope.data.differs ?? []));
  }
  const foot = footer(y, notes, { width, C });
  body += foot.svg;
  const height = y + foot.height + 12;
  return frame(ctx, {
    width, height, body,
    title: 'Planetary Chord',
    desc: selected ? `${BODY_LABEL[selected]} lit across the five plates.` : 'Choose a body to light it across the five plates.'
  });
}

