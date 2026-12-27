// Human Design bodygraph plate. Geometry from natalengine's bodygraph tables (9 centers, 64 gate
// half-paths, gate circles); drawing, attributes and uncertainty are natal's. DOM-free.
//
//   renderBodygraphPlate(envelope, { frame?: 'compare', highlight?, activeChapter?, transits?,
//                                    idPrefix?, name?, showName? }) → '<svg…>'
//
// Every center, gate path, gate circle and column row carries `data-calc-id` (the fact ids it
// shows, space-separated) and `data-planet`. Time-sensitive facts are dashed and carry
// `data-time-sensitive="true"`; a slot with more than three candidates says "needs birth time".

import { GATE_PATHS, INTEGRATION_BRIDGE_PATHS, CENTER_SHAPES, GATE_CIRCLE_POSITIONS } from 'natalengine/bodygraph-data';
import { getHighlightedCalcIds } from './chord.js';
import {
  COLOR, FONT, TYPE, STROKE, DASH, PLATE_WIDTH, escSvg, num, tag, glyph, BODY_LABEL, bodyOf,
  checkEnvelope, systemData, makeContext, frame, header, footer, hatch, isTS, notesFor, textWidth, wrap
} from './common.js';
import { CENTER_FILL } from './tokens.js';
import { formatValue } from '@natal/contract';
import { alternativesNote } from './common.js';

const DARK_CENTER_FILL = Object.freeze({
  head: '#f0c040', ajna: '#5ebd6e', throat: '#c4884a', g: '#f0c040', heart: '#e74c3c',
  spleen: '#c4884a', solar: '#c4884a', sacral: '#e74c3c', root: '#c4884a'
});

const VIEW_W = 851.41, VIEW_H = 1309.4;
const SHAPE_KEY = { Head: 'head', Ajna: 'ajna', Throat: 'throat', G: 'g', Ego: 'heart', Sacral: 'sacral', Spleen: 'spleen', SolarPlexus: 'solar', Root: 'root' };
const COLUMN_ORDER = ['sun', 'earth', 'north-node', 'south-node', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto'];

// The 36 channels (gate pairs), as the engine defines them.
export const CHANNELS = Object.freeze([
  [1, 8], [2, 14], [3, 60], [4, 63], [5, 15], [6, 59], [7, 31], [9, 52], [10, 20], [10, 34], [10, 57],
  [11, 56], [12, 22], [13, 33], [16, 48], [17, 62], [18, 58], [19, 49], [20, 34], [20, 57], [21, 45],
  [23, 43], [24, 61], [25, 51], [26, 44], [27, 50], [28, 38], [29, 46], [30, 41], [32, 54], [34, 57],
  [35, 36], [37, 40], [39, 55], [42, 53], [47, 64]
]);

/** Gate (and line) candidates a fact draws. { gates: [{gate,line?}], certain: bool, tooMany: bool } */
function activationOf(fact) {
  if (fact.value && fact.value.gate) return { gates: [{ gate: fact.value.gate, line: fact.value.line }], exact: true };
  if (fact.stable?.gate) return { gates: [{ gate: fact.stable.gate }], exact: false, lines: (fact.alternatives ?? []).map((a) => a.line).filter(Boolean) };
  const alts = (fact.alternatives ?? []).filter((a) => a && a.gate);
  if (alts.length && alts.length <= 3) return { gates: alts, exact: false, several: true };
  return { gates: [], exact: false, tooMany: alts.length > 3 };
}

function chapterTransit(chapter, transits) {
  const out = [...(transits ?? [])];
  if (chapter && chapter.kind === 'transit' && typeof chapter.cause === 'string' && chapter.cause.startsWith('sky.')) {
    const body = chapter.cause.slice(4);
    const lens = (chapter.lenses ?? []).find((l) => l.system === 'hd');
    const m = lens && /is in gate (\d{1,2})(?:\.(\d))?/.exec(lens.label ?? '');
    if (m) out.push({ body, gate: +m[1], line: m[2] ? +m[2] : null });
  }
  return out.filter((t) => Number.isInteger(t.gate) && t.gate >= 1 && t.gate <= 64);
}

export function renderBodygraphPlate(envelope, options = {}) {
  checkEnvelope(envelope);
  const sd = systemData(envelope, 'hd');
  if (!sd) throw new RangeError('renderBodygraphPlate: the envelope carries no Human Design facts (use a profile or a chart for system "hd")');
  const useCompare = options.frame === 'compare' && sd.compare;
  const facts = useCompare ? sd.compare.facts : sd.facts;
  const frameInfo = useCompare ? sd.compare.frame : envelope.frames?.hd;
  const lit = options.highlight ? getHighlightedCalcIds(envelope, options.highlight) : [];
  if (options.activeChapter?.id) lit.push(...getHighlightedCalcIds(envelope, options.activeChapter));
  const ctx = makeContext('hd', envelope, options, lit);
  const C = ctx.C || COLOR;
  const dark = ctx.theme === 'dark';
  const centerPalette = dark ? DARK_CENTER_FILL : CENTER_FILL;
  const W = PLATE_WIDTH;
  const byId = new Map(facts.map((f) => [f.id, f]));

  // Activations by gate.
  const gateInfo = new Map();   // gate → { p: bool, d: bool, ids: [], planets: [], ts: bool, maybe: bool }
  const info = (g) => { if (!gateInfo.has(g)) gateInfo.set(g, { p: false, d: false, ids: [], planets: [], ts: false, maybe: false }); return gateInfo.get(g); };
  const rows = { personality: [], design: [] };
  for (const side of ['personality', 'design']) {
    for (const body of COLUMN_ORDER) {
      const f = byId.get(`natal.hd.${side}.${body}`);
      if (!f) { rows[side].push({ body, fact: null }); continue; }
      const act = activationOf(f);
      rows[side].push({ body, fact: f, act });
      for (const g of act.gates) {
        const gi = info(g.gate);
        if (side === 'personality') gi.p = true; else gi.d = true;
        gi.ids.push(f.id); gi.planets.push(body);
        if (isTS(f)) gi.ts = true;
        if (act.several) gi.maybe = true;
      }
    }
  }
  const channels = facts.filter((f) => f.id.startsWith('natal.hd.channel.'));
  for (const ch of channels) {
    const gates = ch.value?.gates ?? ch.id.split('.').pop().split('-').map(Number);
    for (const g of gates) { const gi = info(g); gi.ids.push(ch.id); if (isTS(ch)) gi.ts = true; }
  }

  const head = header(ctx, { title: 'Human Design', sub: useCompare ? 'bodygraph · comparison frame' : 'bodygraph', frameInfo, width: W });
  let y = head.height;
  let body = head.svg;

  const colW = (W - 32) / 2;
  if (!options.bare) {
    // Header metadata: Type, Authority, Profile, Definition.
    const meta = [['Type', 'natal.hd.type'], ['Authority', 'natal.hd.authority'], ['Profile', 'natal.hd.profile'], ['Definition', 'natal.hd.definition']];
    body += '<g data-role="meta">';
    const cells = meta.map(([label, id]) => {
      const f = byId.get(id);
      const ts = isTS(f);
      const value = !f ? 'needs birth time' : f.value != null ? String(f.value) : (f.alternatives?.length ? 'one of: ' + f.alternatives.join(' · ') : 'needs birth time');
      return { label, f, ts, size: ts ? TYPE.label : TYPE.body, lines: wrap(value, colW - 12, ts ? TYPE.label : TYPE.body).slice(0, 3) };
    });
    for (let r = 0; r < 2; r++) {
      const pair = cells.slice(r * 2, r * 2 + 2);
      pair.forEach((c, k) => {
        const x = 16 + k * colW;
        body += tag('text', { x, y: y + 13.5, 'font-size': TYPE.small, fill: C.ink3, 'letter-spacing': 0.4 }, escSvg(c.label.toUpperCase()));
        c.lines.forEach((l, li) => {
          const ly = y + 28 + li * 15;
          body += tag('text', ctx.mark({ x, y: ly, 'font-size': c.size, 'font-weight': 600, fill: c.ts ? C.ink2 : C.ink }, { ids: c.f ? [c.f.id] : [], ts: c.ts, kind: 'text' }), escSvg(l));
          if (c.ts) body += tag('line', { x1: x, y1: ly + 3, x2: x + Math.min(colW - 12, textWidth(l, c.size)), y2: ly + 3, stroke: C.uncertain, 'stroke-dasharray': DASH.fine, 'data-time-sensitive': 'true' });
        });
      });
      y += 28 + (Math.max(...pair.map((c) => c.lines.length)) - 1) * 15 + 12;
    }
    body += '</g>';
    y += 4;
  }

  // The graph.
  const s = (W - 32) / VIEW_W;
  const gx = 16, gy = y;
  const transits = chapterTransit(options.activeChapter, options.transits);
  const vfx = { 'vector-effect': 'non-scaling-stroke' };
  let g = `<g data-role="bodygraph" transform="translate(${num(gx)} ${num(gy)}) scale(${s.toFixed(5)})">`;
  const stripe = `url(#${ctx.idp}-pd)`;
  g += `<defs><pattern id="${ctx.idp}-pd" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
    `<rect width="10" height="10" fill="${C.personality}"/><rect width="5" height="10" fill="${C.design}"/></pattern></defs>`;
  const fillFor = (gi) => !gi || (!gi.p && !gi.d) ? C.sunken : gi.p && gi.d ? stripe : gi.p ? C.personality : C.design;

  // Paths: quiet ones first, active on top.
  g += '<g data-layer="paths">';
  const entries = Object.entries(GATE_PATHS).map(([k, d]) => [+k, d]);
  for (const wantActive of [false, true]) {
    for (const [gate, d] of entries) {
      const gi = gateInfo.get(gate);
      const active = !!(gi && (gi.p || gi.d));
      if (active !== wantActive) continue;
      const a = { d, fill: gi?.maybe ? hatch(ctx) : fillFor(gi), 'data-gate': gate, ...vfx };
      if (!active) a.opacity = 0.9;
      if (gi?.ts) { a.stroke = C.uncertain; a['stroke-dasharray'] = DASH.uncertain; a['stroke-width'] = 1; }
      g += tag('path', ctx.mark(a, { ids: gi?.ids ?? [], planet: gi?.planets, ts: gi?.ts }));
    }
  }
  const has = (n) => { const gi = gateInfo.get(n); return !!(gi && (gi.p || gi.d)); };
  const bridgeOn = (has(10) || has(20)) && (has(34) || has(57));
  const side = (a, b) => ({ p: gateInfo.get(a)?.p || gateInfo.get(b)?.p, d: gateInfo.get(a)?.d || gateInfo.get(b)?.d });
  g += tag('path', { d: bridgeOn && has(10) && !has(20) ? INTEGRATION_BRIDGE_PATHS.upperWith10Elbow : INTEGRATION_BRIDGE_PATHS.upper, fill: bridgeOn ? fillFor(side(10, 20)) : C.sunken, 'data-bridge': 'upper' });
  g += tag('path', { d: bridgeOn && has(34) && !has(57) ? INTEGRATION_BRIDGE_PATHS.lowerWith34Elbow : INTEGRATION_BRIDGE_PATHS.lower, fill: bridgeOn ? fillFor(side(34, 57)) : C.sunken, 'data-bridge': 'lower' });
  g += '</g>';

  // Centers.
  g += '<g data-layer="centers">';
  for (const [shapeKey, shape] of Object.entries(CENTER_SHAPES)) {
    const key = SHAPE_KEY[shapeKey];
    const f = byId.get(`natal.hd.center.${key}`);
    const defined = f?.value === 'defined';
    const unsure = f && f.value == null;
    const a = { d: shape.path, fill: defined ? centerPalette[key] : unsure ? hatch(ctx) : C.plate, stroke: defined ? (dark ? '#ffffff22' : '#00000022') : C.undefined, 'stroke-width': 1.25, 'data-center': key, ...vfx };
    if (isTS(f)) { a.stroke = C.uncertain; a['stroke-dasharray'] = DASH.uncertain; }
    g += tag('path', ctx.mark(a, { ids: f ? [f.id] : [], ts: isTS(f) }));
  }
  g += '</g>';

  // Gate circles and numbers.
  g += '<g data-layer="gates">';
  for (const [k, c] of Object.entries(GATE_CIRCLE_POSITIONS)) {
    const gate = +k;
    const gi = gateInfo.get(gate);
    const active = !!(gi && (gi.p || gi.d));
    const a = { cx: c.cx, cy: c.cy, r: 16, fill: active ? (gi.maybe ? C.plate : fillFor(gi)) : C.plate, stroke: active ? (gi.maybe ? C.uncertain : 'none') : C.undefined, 'stroke-width': 1, 'data-gate': gate, ...vfx };
    if (gi?.ts) { a.stroke = C.uncertain; a['stroke-dasharray'] = DASH.fine; a['stroke-width'] = 1.25; }
    g += tag('circle', ctx.mark(a, { ids: gi?.ids ?? [], planet: gi?.planets, ts: gi?.ts }));
    const activeTextFill = dark && gi?.p && !gi?.d ? '#16130f' : '#ffffff';
    const inactiveTextFill = dark ? C.ink3 : '#9c938a';
    g += tag('text', { x: c.cx, y: c.cy + 7, 'text-anchor': 'middle', 'font-size': 21, 'font-weight': active ? 700 : 500, fill: active && !gi.maybe ? activeTextFill : active ? C.ink : inactiveTextFill, 'pointer-events': 'none' }, String(gate));
  }
  g += '</g>';

  // Transit gates: dashed teal outline.
  for (const t of transits) {
    const c = GATE_CIRCLE_POSITIONS[t.gate];
    const d = GATE_PATHS[t.gate];
    if (!c || !d) continue;
    const ids = [`sky.${t.body}`, options.activeChapter?.id].filter(Boolean);
    g += `<g data-role="transit">` +
      tag('path', ctx.mark({ d, fill: 'none', stroke: C.transit, 'stroke-width': 1.75, 'stroke-dasharray': DASH.transit, ...vfx }, { ids, transit: t.body })) +
      tag('circle', ctx.mark({ cx: c.cx, cy: c.cy, r: 20, fill: 'none', stroke: C.transit, 'stroke-width': 1.75, 'stroke-dasharray': DASH.transit, ...vfx }, { ids, transit: t.body })) +
      `</g>`;
  }
  g += '</g>';
  body += g;
  y += VIEW_H * s + 10;

  if (!options.bare) {
    // Planet columns: Design (left, red) and Personality (right, ink).
    const colX = { design: 16, personality: 16 + colW + 0 };
    body += '<g data-role="columns">';
    for (const sideKey of ['design', 'personality']) {
      const x = colX[sideKey];
      const color = sideKey === 'design' ? C.design : C.personality;
      body += tag('text', { x, y: y + 13.5, 'font-size': TYPE.small, 'font-weight': 700, fill: color, 'letter-spacing': 1 }, sideKey.toUpperCase());
      rows[sideKey].forEach((r, i) => {
        const yy = y + 22 + i * 21;
        const f = r.fact;
        const ts = isTS(f);
        const ids = f ? [f.id] : [];
        let text, slot = null;
        if (!f) text = '—';
        else if (r.act.exact) text = `${r.act.gates[0].gate}.${r.act.gates[0].line}`;
        else if (r.act.several) text = r.act.gates.map((a) => a.line ? `${a.gate}.${a.line}` : a.gate).join(' / ');
        else if (r.act.gates.length) text = r.act.lines?.length ? r.act.lines.map((l) => `${r.act.gates[0].gate}.${l}`).join(' / ') : `gate ${r.act.gates[0].gate}`;
        else { text = null; slot = 'needs birth time'; }
        const rowLit = ctx.isLit(ids);
        body += `<g${attrsOf(ctx.mark({}, { ids, planet: r.body, ts, kind: 'group' }))}>`;
        if (rowLit) body += tag('rect', { x: x - 3, y: yy - 1, width: colW - 14, height: 19, rx: 3, fill: C.ochreSoft, stroke: C.ochre, 'stroke-width': 1.25 });
        else if (ts) body += tag('rect', { x: x - 3, y: yy - 1, width: colW - 14, height: 19, rx: 3, fill: hatch(ctx, true), stroke: C.uncertain, 'stroke-dasharray': DASH.fine, 'stroke-width': 0.75 });
        body += tag('text', { x, y: yy + 13.5, 'font-family': FONT.glyph, 'font-size': 14, fill: C.ink2 }, glyph(r.body));
        body += tag('text', { x: x + 20, y: yy + 13.5, 'font-size': TYPE.small, fill: C.ink3 }, escSvg(BODY_LABEL[r.body]));
        body += tag('text', ctx.mark({ x: x + colW - 22, y: yy + 13.5, 'text-anchor': 'end', 'font-size': TYPE.label, 'font-weight': 600, fill: slot ? C.ink3 : color, 'font-variant-numeric': 'tabular-nums' }, { ids, kind: 'text' }), escSvg(text ?? slot));
        body += '</g>';
      });
    }
    body += '</g>';
    y += 22 + COLUMN_ORDER.length * 21 + 8;
  }

  // Legend.
  body += '<g data-role="legend">' + legendItem(16, y, C.personality, 'Personality', C) + legendItem(112, y, C.design, 'Design', C) +
    legendSwatch(196, y, ctx, C, envelope.uncertainty?.birthTime?.certainty === 'exact' ? 'near boundary' : 'time-sensitive') + (transits.length ? legendTransit(300, y, C) : '') + '</g>';
  y += 20;

  const shownFacts = facts.filter((f) => f.id !== 'natal.hd.variable');
  const certainty = envelope.uncertainty?.birthTime?.certainty;
  const notes = [];
  if (useCompare) notes.push(`Drawn in the ${frameInfo.label} sidereal frame for comparison. The standard chart uses the tropical frame.`);
  if (certainty === 'exact') {
    const nominal = envelope.uncertainty?.birthTime?.nominal;
    const lead = nominal ? `Birth time ${nominal} is recorded as exact.` : 'Birth time is recorded as exact.';
    const tsShown = shownFacts.filter((f) => isTS(f));
    notes.push(tsShown.length > 0
      ? `${lead} ${tsShown.length} Human Design ${tsShown.length === 1 ? 'fact sits' : 'facts sit'} near a boundary (would shift only if the time were 15 min off).`
      : `${lead} Nothing shown here would shift within ±15 minutes.`);
  } else if (certainty === 'approximate') {
    const approxNote = notesFor(envelope, ['approximate'])[0];
    const lead = approxNote ? approxNote.split(';')[0] : 'The birth time is approximate';
    const tsShown = shownFacts.filter((f) => isTS(f));
    notes.push(tsShown.length > 0
      ? `${lead}; ${tsShown.length} Human Design ${tsShown.length === 1 ? 'fact changes' : 'facts change'} across this range.`
      : `${lead}; nothing shown here changes across this range.`);
  } else {
    // The general unknown-time note and the Moon's line note; not the Variable, angles, houses or Places omissions.
    notes.push(...notesFor(envelope, ['birth time is unknown', "moon's line"])
      .filter((n) => !/\bvariable\b|rising sign|houses are left out|places lines/i.test(n)).slice(0, 2));
  }
  const alsoHd = alternativesNote(shownFacts, formatValue);
  if (alsoHd) notes.push(alsoHd);
  const foot = footer(y, notes, { width: W, theme: ctx.theme, C });
  body += foot.svg;
  const height = y + foot.height + 12;
  const typeFact = byId.get('natal.hd.type');
  return frame(ctx, {
    width: W, height, body,
    title: 'Human Design bodygraph',
    desc: [typeFact?.value ? `Type ${typeFact.value}.` : 'Type depends on the birth time.', `${channels.filter((c) => c.value?.state === 'defined').length} channels defined.`, frameInfo?.label ? `Frame: ${frameInfo.label}.` : ''].join(' ').trim()
  });
}

function attrsOf(o) {
  let s = '';
  for (const [k, v] of Object.entries(o)) if (v != null && v !== false) s += ` ${k}="${escSvg(v)}"`;
  return s;
}
function legendItem(x, y, color, label, C = COLOR) {
  return tag('rect', { x, y: y + 2, width: 12, height: 8, rx: 2, fill: color }) + tag('text', { x: x + 17, y: y + 10, 'font-size': TYPE.small, fill: C.ink2 }, label);
}
function legendSwatch(x, y, ctx, C = COLOR, label = 'time-sensitive') {
  return tag('rect', { x, y: y + 1, width: 14, height: 10, rx: 2, fill: hatch(ctx), stroke: C.uncertain, 'stroke-dasharray': DASH.fine, 'stroke-width': 0.75 }) +
    tag('text', { x: x + 19, y: y + 10, 'font-size': TYPE.small, fill: C.ink2 }, label);
}
function legendTransit(x, y, C = COLOR) {
  return tag('line', { x1: x, y1: y + 6, x2: x + 16, y2: y + 6, stroke: C.transit, 'stroke-width': 1.75, 'stroke-dasharray': DASH.transit }) +
    tag('text', { x: x + 21, y: y + 10, 'font-size': TYPE.small, fill: C.ink2 }, 'sky today');
}
