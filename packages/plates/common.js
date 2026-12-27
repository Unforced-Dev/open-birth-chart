// Shared parts of every plate: reading facts out of a `natal.calc/1` envelope, the SVG frame, the
// header with its frame badge, the uncertainty footer and the element marker that writes
// `data-calc-id`, `data-planet` and `data-time-sensitive`. DOM-free, clock-free.

import { CONTRACT } from '@natal/contract';
import { COLOR, FONT, TYPE, STROKE, DASH, PLATE_WIDTH, FRAME_BADGE, themeColors, themeElements, themeFrameBadge, escSvg, num } from './tokens.js';

export const GLYPH = Object.freeze({
  sun: '☉', moon: '☽', mercury: '☿', venus: '♀', mars: '♂', jupiter: '♃', saturn: '♄',
  uranus: '♅', neptune: '♆', pluto: '♇', earth: '⊕', 'north-node': '☊', 'south-node': '☋',
  rahu: '☊', ketu: '☋'
});
// U+FE0E asks for the text form, so no platform draws an emoji.
export const glyph = (body) => (GLYPH[body] ? GLYPH[body] + '︎' : '');

export const BODY_LABEL = Object.freeze({
  sun: 'Sun', moon: 'Moon', mercury: 'Mercury', venus: 'Venus', mars: 'Mars', jupiter: 'Jupiter',
  saturn: 'Saturn', uranus: 'Uranus', neptune: 'Neptune', pluto: 'Pluto', earth: 'Earth',
  'north-node': 'North Node', 'south-node': 'South Node', rahu: 'Rahu', ketu: 'Ketu',
  ascendant: 'Ascendant', midheaven: 'Midheaven'
});

/** The body a natal fact id is about, in id form: 'natal.hd.design.north-node' → 'north-node'. */
export function bodyOf(id) {
  const parts = String(id).split('.');
  if (parts[0] === 'natal' && parts[1] === 'places') return parts[2];
  if (parts[0] === 'sky') return parts[1];
  return parts[parts.length - 1];
}

/** Vedic graha names → the body the Chord uses for them, so Rahu lights with the North Node. */
export const CHORD_BODY = Object.freeze({ rahu: 'north-node', ketu: 'south-node' });

/** Throw unless this is a natal.calc/1 envelope. */
export function checkEnvelope(envelope) {
  if (!envelope || typeof envelope !== 'object' || envelope.contract !== CONTRACT) {
    throw new TypeError(`plates: expected a ${CONTRACT} envelope`);
  }
  return envelope;
}

/**
 * The facts a plate draws for `system`, from a profile (`data.systems[system]`) or from a chart
 * envelope for that system (`data.facts`, plus `compare` and, at detail 'full', `geometry`).
 * Returns null when the envelope does not carry that system.
 */
export function systemData(envelope, system) {
  checkEnvelope(envelope);
  const d = envelope.data ?? {};
  if (envelope.kind === 'chart' && d.system === system) {
    return { facts: d.facts ?? [], compare: d.compare ?? null, geometry: d.geometry ?? null };
  }
  if (envelope.kind === 'profile' && Array.isArray(d.systems?.[system])) {
    return { facts: d.systems[system], compare: null, geometry: null };
  }
  return null;
}

export const isTS = (fact) => fact?.sensitivity === 'timeSensitive';
/** The value to draw: the value, else the part every sample agrees on (`stable`), else null. */
export const shown = (fact) => fact?.value ?? fact?.stable ?? null;

/** Was this fact left out? (absent from data, named in uncertainty.omitted) */
export function isOmitted(envelope, idOrPrefix) {
  const omitted = envelope.uncertainty?.omitted ?? [];
  return omitted.some((o) => o === idOrPrefix || idOrPrefix.startsWith(o + '.') || o.startsWith(idOrPrefix + '.'));
}

/** Uncertainty notes for one plate, matched by keywords. */
export function notesFor(envelope, words) {
  const notes = envelope.uncertainty?.notes ?? [];
  return notes.filter((n) => words.some((w) => n.toLowerCase().includes(w)));
}

/** A safe id prefix for <defs>, so several plates can share one document. */
export function idPrefix(plate, envelope, options) {
  const raw = options.idPrefix ?? `${plate}-${String(envelope.id ?? 'x').slice(5, 13)}`;
  return String(raw).toLowerCase().replace(/[^a-z0-9-]/g, '') || plate;
}

/** Attributes as a string; null, undefined and false are left out, everything is escaped. */
export function attrs(o) {
  let s = '';
  for (const [k, v] of Object.entries(o)) {
    if (v === null || v === undefined || v === false) continue;
    s += ` ${k}="${escSvg(typeof v === 'number' ? num(v) : v)}"`;
  }
  return s;
}
export const tag = (name, a, inner) => (inner === undefined ? `<${name}${attrs(a)}/>` : `<${name}${attrs(a)}>${inner}</${name}>`);

/** Rough text width in user units (Inter-like metrics). Used only to size badges and avoid overlap. */
export function textWidth(text, size) {
  let w = 0;
  for (const ch of String(text)) w += /[ilI.,:;'|·]/.test(ch) ? 0.28 : /[mwMW]/.test(ch) ? 0.82 : /[A-Z0-9]/.test(ch) ? 0.64 : 0.54;
  return w * size;
}

/** Greedy word wrap for a width in user units. */
export function wrap(text, width, size) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const next = line ? line + ' ' + w : w;
    if (line && textWidth(next, size) > width) { lines.push(line); line = w; } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Render context for one plate. `lit` is the set of calc ids lit by the Chord (from
 * options.highlight); `mark()` writes the data attributes and bakes the lit look in.
 */
export function makeContext(plate, envelope, options = {}, litIds) {
  const idp = idPrefix(plate, envelope, options);
  const lit = new Set(litIds ?? []);
  const theme = options?.theme === 'dark' ? 'dark' : 'light';
  const C = themeColors(theme);
  return {
    plate, envelope, options, idp, lit, theme, C,
    isLit(ids) { return (ids ?? []).some((i) => lit.has(i)); },
    /**
     * Data attributes for a drawn element.
     *   ids     calc ids this element shows (space-separated in data-calc-id, so `~=` selects)
     *   planet  body or bodies in id form (data-planet)
     *   ts      time-sensitive → data-time-sensitive="true"
     *   kind    'shape' (default), 'text' or 'group' (class only): how the lit look is baked in
     */
    mark(a, { ids = [], planet = null, ts = false, kind = 'shape', transit = null } = {}) {
      const out = { ...a };
      const list = [...new Set(ids.filter(Boolean))];
      if (list.length) out['data-calc-id'] = list.join(' ');
      const planets = [planet].flat().filter(Boolean);
      if (planets.length) out['data-planet'] = [...new Set(planets)].join(' ');
      if (transit) out['data-transit'] = transit;
      if (ts) out['data-time-sensitive'] = 'true';
      if (list.length && this.isLit(list)) {
        out.class = [out.class, 'is-lit'].filter(Boolean).join(' ');
        if (kind === 'text') out.fill = C.ochreStrong;
        else if (kind === 'group') { /* class only: children carry the look */ }
        else {
          out.stroke = C.ochre;
          // A lit gate, center or channel on the bodygraph wears a wider ring, so it reads across the plate.
          out['stroke-width'] = this.plate === 'hd' && a['vector-effect'] ? STROKE.litRing : STROKE.lit;
        }
      }
      return out;
    }
  };
}

/** The <svg> root, its paper card and the shared <defs> (hatch for time-sensitive slots). */
export function frame(ctx, { width = PLATE_WIDTH, height, title, desc, body }) {
  const { idp } = ctx;
  const C = ctx.C || COLOR;
  const frameless = Boolean(ctx.options?.bare && ctx.options?.frameless);
  const themeAttr = ctx.theme === 'dark' ? ' data-theme="dark"' : '';
  const defs = `<defs>` +
    `<pattern id="${idp}-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
    `<rect width="6" height="6" fill="${C.plate}"/><line x1="0" y1="0" x2="0" y2="6" stroke="${C.uncertain}" stroke-width="1.2" stroke-opacity="0.55"/></pattern>` +
    `<pattern id="${idp}-hatch-soft" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
    `<line x1="0" y1="0" x2="0" y2="6" stroke="${C.uncertain}" stroke-width="1" stroke-opacity="0.4"/></pattern>` +
    `</defs>`;
  const card = frameless
    ? ''
    : `<rect x="0.5" y="0.5" width="${num(width - 1)}" height="${num(height - 1)}" rx="8" fill="${C.plate}" stroke="${C.rule}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${num(width)} ${num(height)}" width="${num(width)}" height="${num(height)}"` +
    ` role="img" aria-labelledby="${idp}-title ${idp}-desc" data-plate="${escSvg(ctx.plate)}"${themeAttr}` +
    ` font-family="${escSvg(FONT.ui)}" text-rendering="geometricPrecision">` +
    `<title id="${idp}-title">${escSvg(title)}</title><desc id="${idp}-desc">${escSvg(desc)}</desc>` + defs +
    card + body + `</svg>`;
}

/** The hatch fill url for this plate. */
export const hatch = (ctx, soft = false) => `url(#${ctx.idp}-hatch${soft ? '-soft' : ''})`;

/** Name to show: options.name wins; else the envelope subject's name (absent when neutralNames). */
export function displayName(envelope, options) {
  if (options.showName === false) return '';
  const n = options.name ?? envelope.subject?.name ?? '';
  return typeof n === 'string' ? n.trim() : '';
}

/** A frame badge pill. `frameInfo` is an envelope frame ({ zodiac, label }). Right-aligned at x. */
export function frameBadge(xRight, y, frameInfo, theme = 'light') {
  if (!frameInfo || frameInfo.zodiac === 'n/a') return { svg: '', width: 0 };
  const sidereal = frameInfo.zodiac === 'sidereal';
  const label = sidereal ? `Sidereal · ${frameInfo.label}` : 'Tropical';
  const badges = theme === 'dark' ? themeFrameBadge('dark') : FRAME_BADGE;
  const style = badges[sidereal ? 'sidereal' : 'tropical'];
  const w = textWidth(label, TYPE.small) + 18;
  const x = xRight - w;
  const svg = `<g data-frame="${sidereal ? 'sidereal' : 'tropical'}"${sidereal ? ` data-ayanamsa="${escSvg(frameInfo.ayanamsa ?? '')}"` : ''}>` +
    tag('rect', { x, y, width: w, height: 20, rx: 10, fill: style.fill, stroke: style.stroke }) +
    tag('text', { x: x + w / 2, y: y + 14, 'text-anchor': 'middle', 'font-size': TYPE.small, 'font-weight': 600, fill: style.ink, 'letter-spacing': 0.2 }, escSvg(label)) +
    `</g>`;
  return { svg, width: w };
}

/**
 * Plate header: title in the reading face, a quiet second line (name · what is drawn) and the frame
 * badge at the right. Returns { svg, height }. With options.bare or showHeader: false the plate draws no header.
 */
export function header(ctx, { title, sub, frameInfo, width = PLATE_WIDTH }) {
  // A bare plate sits beside the app's own title and facts table, so it draws no heading;
  // showHeader: false drops only the heading and keeps the plate's own tables.
  if (ctx.options.bare || ctx.options.showHeader === false) return { svg: '', height: 10 };
  const C = ctx.C || COLOR;
  const badge = frameBadge(width - 16, 16, frameInfo, ctx.theme);
  const name = displayName(ctx.envelope, ctx.options);
  const subLine = [name, sub].filter(Boolean).join(' · ');
  const maxSub = width - 32;
  let svg = tag('text', { x: 16, y: 32, 'font-family': FONT.read, 'font-size': TYPE.head, 'font-weight': 600, fill: C.ink }, escSvg(title));
  let h = 40;
  if (subLine) {
    const lines = wrap(subLine, maxSub, TYPE.label).slice(0, 2);
    lines.forEach((l, i) => {
      svg += tag('text', { x: 16, y: 54 + i * 16, 'font-size': TYPE.label, fill: C.ink2, 'data-role': i === 0 && name ? 'subject' : null }, escSvg(l));
    });
    h = 54 + (lines.length - 1) * 16 + 8;
  }
  svg += badge.svg;
  return { svg, height: h + 6 };
}

/**
 * Footer: plain notes (uncertainty, credits) wrapped to the plate. Returns { svg, height }.
 */
export function footer(y, notes, { width = PLATE_WIDTH, theme = 'light', C } = {}) {
  const colors = C || themeColors(theme);
  const lines = notes.flatMap((n) => wrap(n, width - 32, TYPE.small));
  if (!lines.length) return { svg: '', height: 0 };
  let svg = tag('line', { x1: 16, y1: y + 4, x2: width - 16, y2: y + 4, stroke: colors.ruleSoft });
  lines.forEach((l, i) => {
    svg += tag('text', { x: 16, y: y + 22 + i * 15, 'font-size': TYPE.small, fill: colors.ink3 }, escSvg(l));
  });
  return { svg: `<g data-role="notes">${svg}</g>`, height: 22 + lines.length * 15 };
}

/** A "needs birth time" outline slot. */
export function needsBirthTime(x, y, w, h, label = 'needs birth time', a = {}, C = COLOR) {
  return `<g data-omitted="true">` +
    tag('rect', { x, y, width: w, height: h, rx: 6, fill: 'none', stroke: C.undefined, 'stroke-dasharray': DASH.uncertain, ...a }) +
    tag('text', { x: x + w / 2, y: y + h / 2 + 4, 'text-anchor': 'middle', 'font-size': TYPE.small, fill: C.ink3 }, escSvg(label)) +
    `</g>`;
}

export { COLOR, FONT, TYPE, STROKE, DASH, PLATE_WIDTH, themeColors, themeElements, escSvg, num };

// The 64 gates around the zodiac (the I Ching wheel Human Design and Gene Keys share), starting at
// gate 41, which begins at 302° tropical. Each gate spans 5.625°.
export const GATE_WHEEL = Object.freeze([
  41, 19, 13, 49, 30, 55, 37, 63, 22, 36, 25, 17, 21, 51, 42, 3, 27, 24, 2, 23, 8, 20, 16, 35, 45, 12,
  15, 52, 39, 53, 62, 56, 31, 33, 7, 4, 29, 59, 40, 64, 47, 6, 46, 18, 48, 57, 32, 50, 28, 44, 1, 43,
  14, 34, 9, 5, 26, 11, 10, 58, 38, 54, 61, 60
]);
export const GATE_WHEEL_START = 302;
/** The tropical longitude where a gate (and line, 1–6) begins; the middle when `mid`. */
export function gateLongitude(gate, line = null, mid = true) {
  const i = GATE_WHEEL.indexOf(gate);
  if (i < 0) return null;
  const span = 360 / 64;
  let lon = GATE_WHEEL_START + i * span;
  if (line) lon += (line - 1) * (span / 6) + (mid ? span / 12 : 0);
  else if (mid) lon += span / 2;
  return ((lon % 360) + 360) % 360;
}

/**
 * Why a fact was left out, from the contract's own note ("… are left out: no birth place was
 * given." → "no birth place was given"). Null when no note names it.
 */
export function omissionReason(envelope, noteStart) {
  const note = (envelope.uncertainty?.notes ?? []).find((n) => n.startsWith(noteStart) && n.includes('left out:'));
  return note ? note.slice(note.indexOf('left out:') + 9).trim().replace(/\.$/, '') : null;
}

/**
 * The other candidates of time-sensitive facts that do have a value (an approximate time: the
 * value is the window's midpoint). The plates draw the value dashed and list the rest here, so no
 * candidate the contract names is dropped. Null when there are none.
 */
export function alternativesNote(facts, format) {
  const parts = facts
    .filter((f) => isTS(f) && f.value != null && Array.isArray(f.alternatives) && f.alternatives.length)
    .map((f) => `${f.label} ${f.alternatives.map(format).join(', ')}`);
  return parts.length ? 'Also possible inside the birth-time window: ' + parts.join('; ') + '.' : null;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'YYYY-MM-DD' in words for a plate label: '2018-05-05' → 'May 5, 2018'. Anything else passes through. */
export function dayText(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''));
  return m ? `${MONTH_SHORT[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : String(iso ?? '');
}

const norm = (d) => ((d % 360) + 360) % 360;

/**
 * Spread items (sorted by angle) so neighbours are at least `minSep` degrees apart, keeping each as
 * close to its true angle as it can. Works on a circle; returns display angles.
 */
export function spreadAngles(angles, minSep) {
  const n = angles.length;
  if (n < 2) return angles.slice();
  if (n * minSep > 360) minSep = 360 / n;
  const order = angles.map((a, i) => [norm(a), i]).sort((p, q) => p[0] - q[0]);
  // Start the circle after the widest gap, so no cluster straddles the cut.
  let cut = 0, widest = -1;
  for (let k = 0; k < n; k++) {
    const gap = norm(order[(k + 1) % n][0] - order[k][0]) || (n === 1 ? 360 : 0);
    if (gap > widest) { widest = gap; cut = (k + 1) % n; }
  }
  const seq = [...order.slice(cut), ...order.slice(0, cut)];
  const base = seq[0][0];
  const pos = seq.map(([a]) => norm(a - base));
  // Cluster and centre: classic iterative relaxation on a line.
  for (let iter = 0; iter < 200; iter++) {
    let moved = false;
    for (let k = 1; k < n; k++) {
      const over = minSep - (pos[k] - pos[k - 1]);
      if (over > 1e-6) { pos[k - 1] -= over / 2; pos[k] += over / 2; moved = true; }
    }
    if (!moved) break;
  }
  const out = new Array(n);
  seq.forEach(([, i], k) => { out[i] = norm(pos[k] + base); });
  return out;
}
