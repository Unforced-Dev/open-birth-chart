// Gene Keys plate: the eleven spheres and the paths between them, drawn as geometry, with a table
// of sphere, planet source, Key.Line and Codon Ring. DOM-free.
//
//   renderGeneKeysPlate(envelope, { frame?: 'compare', codonRings?: true, highlight?, idPrefix?,
//                                   name?, showName?, theme? }) → '<svg…>'
//
// Labels policy: the standard Gene Keys terms (sphere names, the Activation, Venus and
// Pearl Sequences, Codon Ring names) and the Shadow · Gift · Siddhi labels may show, as labels only,
// with the genekeys.com credit (GK_CREDIT_SHORT) on the same plate. The full plate carries the credit
// in its notes and shows the labels in its table and per-sphere <title>s. The bare plate (the app's
// interactive one) shows sphere names in aria-labels only; the app's tooltips and table carry the
// labels and the credit beside it. Every rendered plate passes assertNeutralText in the tests.

import { GK_SOURCES, GK_SPHERE_NAMES, GK_CREDIT_SHORT, seg, formatValue, spectrumOf, ringNameOf } from '@natal/contract';
import { getHighlightedCalcIds } from './chord.js';
import {
  COLOR, FONT, TYPE, DASH, PLATE_WIDTH, escSvg, num, tag, glyph, BODY_LABEL,
  checkEnvelope, systemData, makeContext, frame, header, footer, hatch, isTS, notesFor, textWidth,
  gateLongitude, alternativesNote, spreadAngles
} from './common.js';

// Normalised positions (−1…1) of the eleven spheres.
const SPHERE_XY = Object.freeze({
  lifeWork: [0, -1], pearl: [0, -0.49], vocation: [-0.42, -0.25], culture: [0.42, -0.25],
  radiance: [-1, 0], sq: [0, 0], evolution: [1, 0], iq: [-0.42, 0.24], eq: [0.42, 0.24],
  attraction: [0, 0.48], purpose: [0, 1]
});
// The paths between spheres and the three dashed spokes, as natalengine draws them
// (geometry.pathways / geometry.spokes). Used when the envelope carries no geometry.
const PATHWAYS = Object.freeze([
  ['lifeWork', 'evolution', 1], ['evolution', 'radiance', 1, 'dashed'], ['radiance', 'purpose', 1],
  ['purpose', 'attraction', 2], ['attraction', 'iq', 2], ['iq', 'eq', 2], ['eq', 'sq', 2], ['sq', 'vocation', 2],
  ['vocation', 'culture', 3], ['culture', 'lifeWork', 3], ['lifeWork', 'vocation', 3]
]);
const SPOKES = Object.freeze([['pearl', 'lifeWork'], ['pearl', 'vocation'], ['pearl', 'culture']]);
const GROUP_OF_SEQUENCE = { activation: 1, venus: 2, pearl: 3 };
const ALIAS = { core: 'vocation', brand: 'lifeWork' };

// The three sequences. Quiet tints; never ochre. In the legend each is also named, so they read in greyscale.
const GROUP = Object.freeze({
  1: { stroke: '#6f8a5c', tint: '#eef2e8', label: 'Activation Sequence' },
  2: { stroke: '#97586f', tint: '#f5ebef', label: 'Venus Sequence' },
  3: { stroke: '#4f6396', tint: '#ebeef6', label: 'Pearl Sequence' }
});
const DARK_GROUP = Object.freeze({
  1: { stroke: '#95b87c', tint: '#1f281b', label: 'Activation Sequence' },
  2: { stroke: '#c9859e', tint: '#2c1d24', label: 'Venus Sequence' },
  3: { stroke: '#849cd4', tint: '#1b2233', label: 'Pearl Sequence' }
});
// The planets the spheres are read from, for the glyph key.
const GLYPH_KEY = ['sun', 'earth', 'moon', 'venus', 'mars', 'jupiter'];
// Which sequences each sphere belongs to (two halves where it belongs to two).
const SPHERE_GROUPS = Object.freeze({
  lifeWork: [1, 3], evolution: [1], radiance: [1], purpose: [1, 2], attraction: [2], iq: [2], eq: [2],
  sq: [2], vocation: [2, 3], culture: [3], pearl: [3]
});
const TABLE_ORDER = ['lifeWork', 'evolution', 'radiance', 'purpose', 'attraction', 'iq', 'eq', 'sq', 'vocation', 'culture', 'pearl'];

function keyText(f) {
  if (!f) return { text: '—', inside: '—', slot: true };
  if (f.value?.key) return { text: `${f.value.key}.${f.value.line}`, inside: `${f.value.key}.${f.value.line}` };
  const alts = (f.alternatives ?? []).filter((a) => a?.key);
  if (f.stable?.key) {
    const lines = alts.map((a) => a.line).filter(Boolean);
    return { text: lines.length ? lines.map((l) => `${f.stable.key}.${l}`).join(' / ') : `${f.stable.key}`, inside: `${f.stable.key}` };
  }
  if (alts.length && alts.length <= 3) return { text: alts.map((a) => a.line ? `${a.key}.${a.line}` : a.key).join(' / '), inside: alts.map((a) => a.key).join('/'), several: true };
  return { text: 'needs birth time', inside: '?', slot: true };
}

export function renderGeneKeysPlate(envelope, options = {}) {
  checkEnvelope(envelope);
  const sd = systemData(envelope, 'gk');
  if (!sd) throw new RangeError('renderGeneKeysPlate: the envelope carries no Gene Keys facts (use a profile or a chart for system "gk")');
  const useCompare = options.frame === 'compare' && sd.compare;
  const facts = useCompare ? sd.compare.facts : sd.facts;
  const frameInfo = useCompare ? sd.compare.frame : envelope.frames?.gk;
  const lit = options.highlight ? getHighlightedCalcIds(envelope, options.highlight) : [];
  if (options.activeChapter?.id) lit.push(...getHighlightedCalcIds(envelope, options.activeChapter));
  const ctx = makeContext('gk', envelope, options, lit);
  const C = ctx.C || COLOR;
  const grp = ctx.theme === 'dark' ? DARK_GROUP : GROUP;
  const interactive = Boolean(options.bare);
  const W = PLATE_WIDTH;
  const factOf = (sphere) => facts.find((f) => f.id === `natal.gk.${seg(sphere)}`) ?? null;
  const planetOf = (sphere) => seg(GK_SOURCES[sphere][1]);
  const sideOf = (sphere) => GK_SOURCES[sphere][0];
  const sourceLabel = (sphere) => `${sideOf(sphere) === 'design' ? 'Design' : 'Personality'} ${BODY_LABEL[planetOf(sphere)]}`;
  const nameOf = (sphere) => GK_SPHERE_NAMES[sphere] ?? sourceLabel(sphere);
  const keyOf = (f) => f?.value?.key ?? f?.stable?.key ?? null;
  const ringOfFact = (f) => {
    const r = f?.value?.codonRing;
    return r ? { ...r, name: r.name ?? ringNameOf(r.id) } : null;
  };

  const plateTitle = 'Gene Keys';
  const head = header(ctx, { title: plateTitle, sub: useCompare ? 'eleven spheres · comparison frame' : 'eleven spheres and their paths', frameInfo, width: W });
  let y = head.height + 6;
  let body = head.svg;

  const hasRing = Boolean(options.codonRings);
  const R = hasRing ? 20 : 23;                                // sphere radius
  const ringR = 156;
  const labelR = 172;
  const span = hasRing ? 114 : (W - 32) / 2 - R - 2;          // half width of the figure
  const vSpan = hasRing ? 114 : 150;
  const cx = W / 2;
  const cy = hasRing ? y + labelR + 10 : y + vSpan + R + 4;
  const P = (s) => { const [nx, ny] = SPHERE_XY[ALIAS[s] ?? s]; return [cx + nx * span, cy + ny * vSpan]; };

  // Optional codon overlay: a ring of the 64 gate positions, the person's keys on it, and chords
  // between keys that share an amino acid. Drawn first, behind the figure, cleanly outside all spheres.
  if (hasRing) {
    let ring = `<g data-role="codon-overlay">` + tag('circle', { cx, cy, r: ringR, fill: 'none', stroke: C.rule, 'stroke-width': 1 });
    const pos = {};
    const labelByKey = new Map();
    const ringByKey = new Map();
    for (const sphere of TABLE_ORDER) {
      const f = factOf(sphere);
      const key = f?.value?.key ?? f?.stable?.key;
      if (!key) continue;
      const deg = gateLongitude(key);
      const a = (deg - 90) * Math.PI / 180;
      pos[sphere] = [cx + ringR * Math.cos(a), cy + ringR * Math.sin(a), f, key];
      if (!labelByKey.has(key)) labelByKey.set(key, deg);
      if (f?.value?.codonRing?.id && !ringByKey.has(key)) ringByKey.set(key, f.value.codonRing);
    }
    const groups = new Map();
    for (const [sphere, [, , f]] of Object.entries(pos)) {
      const ringId = f.value?.codonRing?.id;
      if (!ringId) continue;
      if (!groups.has(ringId)) groups.set(ringId, { aminoAcid: f.value.codonRing.aminoAcid || ringId, members: [] });
      groups.get(ringId).members.push(sphere);
    }
    for (const [ringId, info] of groups.entries()) {
      const { members, aminoAcid } = info;
      for (let i = 0; i < members.length - 1; i++) {
        const [x1, y1, f1] = pos[members[i]], [x2, y2, f2] = pos[members[i + 1]];
        if (f1.value.key === f2.value.key) continue;
        const d = `M${num(x1)} ${num(y1)} Q${num((x1 + x2) / 2 * 0.6 + cx * 0.4)} ${num((y1 + y2) / 2 * 0.6 + cy * 0.4)} ${num(x2)} ${num(y2)}`;
        const chordInner = tag('path', ctx.mark({
          d, fill: 'none', stroke: C.ink3, 'stroke-width': 0.9, 'stroke-opacity': 0.6,
          class: 'gk-codon-stroke'
        }, { ids: [f1.id, f2.id] })) + (interactive
          ? tag('path', { d, fill: 'none', stroke: 'transparent', 'stroke-width': 10, class: 'hit-target' })
          : '');
        ring += tag('g', {
          class: 'gk-codon-chord',
          'data-codon-ring': ringId,
          'data-detail': `codon:${ringId}`,
          ...(interactive ? {
            tabindex: '0',
            role: 'button',
            'aria-label': `${aminoAcid} Codon Ring`
          } : {})
        }, chordInner);
      }
    }
    for (const [sphere, [x, yy, f, key]] of Object.entries(pos)) {
      const ringInfo = f?.value?.codonRing || ringByKey.get(key);
      const ringId = ringInfo?.id || null;
      ring += tag('circle', ctx.mark({
        cx: x, cy: yy, r: 3, fill: C.ink3,
        'data-codon-ring': ringId,
        'data-detail': ringId ? `codon:${ringId}` : `hexagram:${key}`
      }, { ids: [f.id], planet: planetOf(sphere), ts: isTS(f) }));
    }
    const uniqueKeys = [...labelByKey.entries()];
    const dispDegs = spreadAngles(uniqueKeys.map(([, deg]) => deg), 7);
    uniqueKeys.forEach(([key], i) => {
      const a = (dispDegs[i] - 90) * Math.PI / 180;
      const lx = cx + labelR * Math.cos(a), ly = cy + labelR * Math.sin(a) + 4;
      const ringInfo = ringByKey.get(key);
      const ringId = ringInfo?.id || null;
      ring += tag('text', {
        x: lx, y: ly, 'text-anchor': 'middle', 'font-size': TYPE.small, fill: C.ink2,
        'data-codon-label': String(key),
        'data-codon-ring': ringId,
        'data-detail': ringId ? `codon:${ringId}` : `hexagram:${key}`,
        ...(interactive ? {
          tabindex: '0',
          role: 'button',
          'aria-label': ringInfo?.aminoAcid ? `${ringInfo.aminoAcid} key ${key}` : `Key ${key}`
        } : {})
      }, String(key));
    });
    body += ring + '</g>';
  }

  // Paths and spokes.
  const geo = sd.geometry && !useCompare ? sd.geometry : null;
  const paths = geo?.pathways?.length
    ? geo.pathways.map((p) => [ALIAS[p.from] ?? p.from, ALIAS[p.to] ?? p.to, GROUP_OF_SEQUENCE[p.sequence] ?? 2, p.style === 'dashed' ? 'dashed' : null])
    : PATHWAYS;
  const spokes = geo?.spokes?.length ? geo.spokes.map((s) => [ALIAS[s.from] ?? s.from, ALIAS[s.to] ?? s.to]) : SPOKES;
  body += '<g data-role="pathways">';
  // Dotted spokes first, so the solid paths draw over them.
  for (const [a, b] of spokes) {
    const [x1, y1] = P(a), [x2, y2] = P(b);
    const fa = factOf(a), fb = factOf(b);
    const aSlug = seg(a), bSlug = seg(b);
    const pathId = `${aSlug}--${bSlug}`;
    const factRefs = [fa?.id, fb?.id].filter(Boolean).join(' ') || null;
    const spokeInner = tag('line', ctx.mark({
      x1, y1, x2, y2, stroke: grp[3].stroke, 'stroke-width': 1.3, 'stroke-opacity': 0.9,
      'stroke-dasharray': DASH.structural, 'stroke-linecap': 'round',
      'data-path': `${a}-${b}`, 'data-spoke': 'true',
      class: 'gk-pathway-line'
    }, { ids: [fa?.id, fb?.id], planet: [planetOf(a), planetOf(b)], ts: isTS(fa) || isTS(fb) })) + (interactive
      ? tag('line', { x1, y1, x2, y2, stroke: 'transparent', 'stroke-width': 12, 'stroke-linecap': 'round', class: 'hit-target' })
      : '');
    body += tag('g', {
      class: 'gk-pathway-group',
      'data-pathway-id': pathId,
      'data-spheres': `${aSlug} ${bSlug}`,
      'data-spoke-group': 'true',
      'data-fact-ref': factRefs,
      'data-detail': `pathway:${pathId}`,
      ...(interactive ? {
        tabindex: '0',
        role: 'button',
        'aria-label': `Pathway between ${nameOf(a)} and ${nameOf(b)}`
      } : {})
    }, spokeInner);
  }
  for (const [a, b, group, style] of paths) {
    if (!SPHERE_XY[a] || !SPHERE_XY[b]) continue;
    const [x1, y1] = P(a), [x2, y2] = P(b);
    const fa = factOf(a), fb = factOf(b);
    const ts = isTS(fa) || isTS(fb);
    const aSlug = seg(a), bSlug = seg(b);
    const pathId = `${aSlug}--${bSlug}`;
    const factRefs = [fa?.id, fb?.id].filter(Boolean).join(' ') || null;
    const lineInner = tag('line', ctx.mark({
      x1, y1, x2, y2, stroke: grp[group].stroke, 'stroke-width': 1.8, 'stroke-opacity': 0.95,
      'stroke-dasharray': style === 'dashed' ? DASH.structural : null, 'stroke-linecap': 'round',
      'data-path': `${a}-${b}`,
      class: 'gk-pathway-line'
    }, { ids: [fa?.id, fb?.id], planet: [planetOf(a), planetOf(b)], ts })) + (interactive
      ? tag('line', { x1, y1, x2, y2, stroke: 'transparent', 'stroke-width': 12, 'stroke-linecap': 'round', class: 'hit-target' })
      : '');
    body += tag('g', {
      class: 'gk-pathway-group',
      'data-pathway-id': pathId,
      'data-spheres': `${aSlug} ${bSlug}`,
      'data-fact-ref': factRefs,
      'data-detail': `pathway:${pathId}`,
      ...(interactive ? {
        tabindex: '0',
        role: 'button',
        'aria-label': `Pathway between ${nameOf(a)} and ${nameOf(b)}`
      } : {})
    }, lineInner);
  }
  body += '</g>';

  // Spheres.
  body += '<g data-role="spheres">';
  for (const sphere of TABLE_ORDER) {
    const [x, yy] = P(sphere);
    const f = factOf(sphere);
    const k = keyText(f);
    const ts = isTS(f);
    const groups = SPHERE_GROUPS[sphere];
    const ids = f ? [f.id] : [];
    const planet = planetOf(sphere);
    const slug = seg(sphere);
    const ringId = f?.value?.codonRing?.id || null;
    const sphereKey = f?.value?.key ?? f?.stable?.key ?? null;
    const sphereAttrs = {
      class: 'gk-sphere-group',
      'data-sphere': slug,
      'data-fact-ref': f ? f.id : `natal.gk.${slug}`,
      'data-body-id': planet,
      'data-key': sphereKey != null ? String(sphereKey) : null,
      'data-codon-ring': ringId,
      'data-detail': `sphere:${slug}`,
      ...(interactive ? {
        tabindex: '0',
        role: 'button',
        'aria-label': `${nameOf(sphere)}, ${sourceLabel(sphere)}, Key ${k.inside}`
      } : {})
    };
    // The full plate (an export, no app tooltip) names each sphere on hover: name, Key.Line, labels.
    let sphereInner = '';
    if (!interactive) {
      const tri = sphereKey != null ? spectrumOf(sphereKey) : null;
      sphereInner += `<title>${escSvg([`${nameOf(sphere)} · Key ${k.text}`, tri ? `${tri.shadow} · ${tri.gift} · ${tri.siddhi}` : ''].filter(Boolean).join(' — '))}</title>`;
    }
    if (groups.length === 2 && !k.slot) {
      // Split disc: left half one group, right half the other.
      sphereInner += tag('path', { d: `M${num(x)} ${num(yy - R)} A${R} ${R} 0 0 0 ${num(x)} ${num(yy + R)} Z`, fill: grp[groups[0]].tint });
      sphereInner += tag('path', { d: `M${num(x)} ${num(yy - R)} A${R} ${R} 0 0 1 ${num(x)} ${num(yy + R)} Z`, fill: grp[groups[1]].tint });
      sphereInner += tag('line', { x1: x, y1: yy - R, x2: x, y2: yy + R, stroke: C.plate, 'stroke-width': 1 });
    }
    const fill = k.slot ? C.plate : k.several ? hatch(ctx) : groups.length === 2 ? 'none' : grp[groups[0]].tint;
    const stroke = k.slot ? C.undefined : ts ? C.uncertain : grp[groups[0]].stroke;
    // Keep strictly ONE <circle> child inside <g data-sphere="..."> (verified by craft.test.js).
    sphereInner += tag('circle', ctx.mark({ cx: x, cy: yy, r: R, fill, stroke, 'stroke-width': 1.5, 'stroke-dasharray': ts || k.slot ? DASH.uncertain : null, class: 'gk-sphere-circle' }, { ids, planet, ts }));
    const size = k.inside.length > 5 ? 10.5 : 13.5;
    sphereInner += tag('text', ctx.mark({ x, y: yy + 4.5, 'text-anchor': 'middle', 'font-size': size, 'font-weight': 700, fill: k.slot ? C.ink3 : C.ink, 'font-variant-numeric': 'tabular-nums' }, { ids, kind: 'text' }), escSvg(k.inside));
    // The source planet on a small badge at the upper right of the sphere: a plate-filled halo
    // ringed in its side's color, so it reads cleanly over paths and in greyscale.
    const sideInk = sideOf(sphere) === 'design' ? C.design : C.personality;
    const bx = x + R * 0.76, by = yy - R * 0.76, br = 8.5;
    // Its own <g>, so the sphere group keeps exactly one <circle> child.
    sphereInner += tag('g', { 'data-role': 'planet-badge', 'data-side': sideOf(sphere) },
      tag('circle', { cx: bx, cy: by, r: br, fill: C.plate, stroke: sideInk, 'stroke-width': 1.25 })
      + tag('text', { x: bx, y: by + 4, 'font-family': FONT.glyph, 'font-size': 11.5, 'font-weight': 700, fill: sideInk, 'text-anchor': 'middle' }, glyph(planet)));
    body += tag('g', sphereAttrs, sphereInner);
  }
  body += '</g>';
  y = hasRing ? cy + labelR + 22 : cy + vSpan + R + 18;

  // Key: the three groups, then every other visual cue (badges, dashed outline, split disc, dotted spoke).
  const anyTs = TABLE_ORDER.some((sp) => isTS(factOf(sp)));
  const keyItems = [
    ...[1, 2, 3].map((g) => ({
      w: 14,
      label: grp[g].label,
      mark: (lx, ly) => tag('line', { x1: lx, y1: ly, x2: lx + 14, y2: ly, stroke: grp[g].stroke, 'stroke-width': 2.4, 'stroke-linecap': 'round' })
    })),
    {
      w: 14,
      label: 'In two sequences',
      mark: (lx, ly) => tag('path', { d: `M${num(lx + 7)} ${num(ly - 6)} A6 6 0 0 0 ${num(lx + 7)} ${num(ly + 6)} Z`, fill: grp[1].tint, stroke: grp[1].stroke, 'stroke-width': 1 })
        + tag('path', { d: `M${num(lx + 7)} ${num(ly - 6)} A6 6 0 0 1 ${num(lx + 7)} ${num(ly + 6)} Z`, fill: grp[3].tint, stroke: grp[3].stroke, 'stroke-width': 1 })
    },
    // The planet badge's ring colour: a plain ring and a short bar, so it never reads as the Sun glyph.
    ...[['Personality badge', C.personality], ['Design badge', C.design]].map(([label, ink]) => ({
      w: 18,
      label,
      mark: (lx, ly) => tag('rect', { x: lx, y: ly - 6, width: 18, height: 12, rx: 6, fill: C.plate, stroke: ink, 'stroke-width': 1.6 })
    })),
    {
      w: 16,
      label: 'Dotted: spoke or side path',
      mark: (lx, ly) => tag('line', { x1: lx, y1: ly, x2: lx + 16, y2: ly, stroke: C.ink2, 'stroke-width': 1.4, 'stroke-dasharray': DASH.structural })
    },
    ...(anyTs ? [{
      w: 14,
      label: 'Dashed ring: varies in birth-time window',
      mark: (lx, ly) => tag('circle', { cx: lx + 7, cy: ly, r: 6, fill: 'none', stroke: C.uncertain, 'stroke-width': 1.25, 'stroke-dasharray': DASH.uncertain })
    }] : []),
    // Glyph key: the six planets the spheres are read from.
    ...GLYPH_KEY.map((planet, i) => ({
      w: 12,
      row: i === 0,
      label: BODY_LABEL[planet],
      glyphKey: planet,
      mark: (lx, ly) => tag('text', { x: lx + 6, y: ly + 4.5, 'font-family': FONT.glyph, 'font-size': 13, 'text-anchor': 'middle', fill: C.ink2 }, glyph(planet))
    }))
  ];
  body += '<g data-role="legend">';
  let lx = 16;
  const rowH = 20;
  for (const item of keyItems) {
    const gap = item.glyphKey ? 3 : 6;
    const itemW = item.w + gap + textWidth(item.label, TYPE.small);
    // The glyph key starts its own row.
    if (lx > 16 && (item.row || lx + itemW > W - 16)) { lx = 16; y += rowH; }
    body += item.glyphKey ? `<g data-glyph-key="${escSvg(item.glyphKey)}">` : '';
    body += item.mark(lx, y);
    body += tag('text', { x: lx + item.w + gap, y: y + 4, 'font-size': TYPE.small, fill: C.ink2 }, escSvg(item.label));
    body += item.glyphKey ? '</g>' : '';
    lx += itemW + (item.glyphKey ? 10 : 14);
  }
  body += '</g>';
  y += 18;

  if (!options.bare) {
    // Table: sphere (name over planet source) · Key.Line · Codon Ring (name over amino acid).
    const head = (x, label, anchor) => tag('text', { x, y: y + 13.5, 'font-size': TYPE.small, 'font-weight': 700, fill: C.ink3, 'letter-spacing': 0.6, 'text-anchor': anchor || null }, label);
    body += '<g data-role="table">';
    body += head(16, 'SPHERE') + head(206, 'KEY.LINE', 'end') + head(222, 'CODON RING');
    y += 22;
    for (const sphere of TABLE_ORDER) {
      const f = factOf(sphere);
      const k = keyText(f);
      const ts = isTS(f);
      const ids = f ? [f.id] : [];
      const planet = planetOf(sphere);
      const side = sideOf(sphere);
      const litRow = ctx.isLit(ids);
      const ring = ringOfFact(f);
      const sphereKey = keyOf(f);
      const tri = sphereKey != null ? spectrumOf(sphereKey) : null;
      const rowH2 = tri ? 46 : 34;
      body += `<g data-sphere-row="${escSvg(seg(sphere))}"${f ? ` data-calc-id="${escSvg(f.id)}"` : ''} data-planet="${escSvg(planet)}"${ts ? ' data-time-sensitive="true"' : ''}${litRow ? ' class="is-lit"' : ''}>`;
      if (litRow) body += tag('rect', { x: 12, y: y - 2, width: W - 24, height: rowH2 - 2, rx: 3, fill: C.ochreSoft, stroke: C.ochre, 'stroke-width': 1.25 });
      else if (ts) body += tag('rect', { x: 12, y: y - 2, width: W - 24, height: rowH2 - 2, rx: 3, fill: hatch(ctx, true), stroke: C.uncertain, 'stroke-dasharray': DASH.fine, 'stroke-width': 0.75 });
      body += tag('text', { x: 16, y: y + 13.5, 'font-family': FONT.glyph, 'font-size': 14, fill: side === 'design' ? C.design : C.personality }, glyph(planet));
      body += tag('text', { x: 34, y: y + 13, 'font-size': TYPE.label, 'font-weight': 600, fill: C.ink }, escSvg(nameOf(sphere)));
      body += tag('text', { x: 34, y: y + 27, 'font-size': TYPE.small - 1.5, fill: C.ink2 }, escSvg(sourceLabel(sphere)));
      body += tag('text', ctx.mark({ x: 206, y: y + 13, 'text-anchor': 'end', 'font-size': TYPE.label, 'font-weight': 600, fill: k.slot ? C.ink3 : C.ink, 'font-variant-numeric': 'tabular-nums' }, { ids, kind: 'text' }), escSvg(k.text));
      body += tag('text', { x: 222, y: y + 13, 'font-size': TYPE.label, fill: C.ink }, escSvg(ring?.name ?? '—'));
      if (ring?.aminoAcid) body += tag('text', { x: 222, y: y + 27, 'font-size': TYPE.small - 1.5, fill: C.ink2 }, escSvg(ring.aminoAcid));
      if (tri) {
        body += tag('text', {
          x: 34, y: y + 40, 'font-size': TYPE.small - 1.5, fill: C.ink3, 'data-role': 'spectrum-triad'
        }, escSvg(`${tri.shadow} · ${tri.gift} · ${tri.siddhi}`));
      }
      body += '</g>';
      y += rowH2;
    }
    body += '</g>';
  }

  const notes = [];
  if (useCompare) notes.push(`Drawn in the ${frameInfo.label} sidereal frame for comparison. The standard chart uses the tropical frame.`);
  notes.push(...notesFor(envelope, ['gene keys', 'birth time is unknown']).slice(0, 2));
  const alsoGk = alternativesNote(facts, formatValue);
  if (alsoGk) notes.push(alsoGk);
  if (!options.bare) notes.push(`${GK_CREDIT_SHORT}. Names and labels only; all other words are our own.`);
  const foot = footer(y + 4, notes, { width: W, C });
  body += foot.svg;
  const height = y + 4 + foot.height + 12;
  return frame(ctx, {
    width: W, height, body,
    title: `${plateTitle} positions`,
    desc: `Eleven spheres read from the Personality and Design placements${frameInfo?.label ? `, ${frameInfo.label} frame` : ''}.`
  });
}
