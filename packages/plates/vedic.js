// Vedic (sidereal) plate: South Indian square (or North Indian diamond) for D1 (Rāśi) and
// D9 (Navamsha), a nakshatra table and the Vimshottari strip. DOM-free; "today" is the
// envelope's asOf, never the clock.
//
//   renderVedicPlate(envelope, { style?: 'south' | 'north', varga?: 'D1' | 'D9',
//                                division?: 'd1' | 'd9', theme?: 'light' | 'dark',
//                                era?, timing?, highlight?, activeChapter?,
//                                idPrefix?, name?, showName?, bare?, frameless? }) → '<svg…>'
//
// `era` is `timing.data.era` ({ mahadasha, antardasha }); pass it, or the timing envelope as
// `timing`. Without a birth time the Lagna is not drawn (and the North Indian layout, which is
// built on it, falls back to the South Indian square); the period lord is shown only when the
// contract gives it.

import { getHighlightedCalcIds } from './chord.js';
import {
  COLOR, FONT, TYPE, DASH, PLATE_WIDTH, escSvg, num, tag, glyph, BODY_LABEL, CHORD_BODY,
  checkEnvelope, systemData, makeContext, frame, header, footer, hatch, isTS, notesFor,
  needsBirthTime, textWidth, omissionReason, wrap, alternativesNote, dayText
} from './common.js';
import { formatDegree } from './wheel.js';
import { formatValue } from '@natal/contract';

export const RASHI = Object.freeze(['Mesha', 'Vrishabha', 'Mithuna', 'Karka', 'Simha', 'Kanya', 'Tula', 'Vrishchika', 'Dhanu', 'Makara', 'Kumbha', 'Meena']);
export const WESTERN_RASHI = Object.freeze(['Aries', 'Taurus', 'Gemini', 'Cancer', 'Leo', 'Virgo', 'Libra', 'Scorpio', 'Sagittarius', 'Capricorn', 'Aquarius', 'Pisces']);
const GRAHAS = ['sun', 'moon', 'mars', 'mercury', 'jupiter', 'venus', 'saturn', 'rahu', 'ketu'];
const ABBR = { sun: 'Su', moon: 'Mo', mars: 'Ma', mercury: 'Me', jupiter: 'Ju', venus: 'Ve', saturn: 'Sa', rahu: 'Ra', ketu: 'Ke' };
// South Indian layout: fixed sign per cell (row, col).
const SOUTH_CELL = [[0, 1], [0, 2], [0, 3], [1, 3], [2, 3], [3, 3], [3, 2], [3, 1], [3, 0], [2, 0], [1, 0], [0, 0]];
// Parashara element start signs for Navamsha (D9):
// Fire (Mesha/Simha/Dhanu) -> Mesha(0), Earth -> Makara(9), Air -> Tula(6), Water -> Karka(3).
// Equivalent to: Movable starts at same sign, Fixed starts 9th, Dual starts 5th.
const NAVAMSHA_START = Object.freeze([0, 9, 6, 3]);
// North Indian diamond house hit-region vertices in unit-square [0..1] coordinates.
const NORTH_HOUSE_POLY = Object.freeze([
  [[0.5, 0], [0.75, 0.25], [0.5, 0.5], [0.25, 0.25]],
  [[0, 0], [0.5, 0], [0.25, 0.25]],
  [[0, 0], [0.25, 0.25], [0, 0.5]],
  [[0, 0.5], [0.25, 0.25], [0.5, 0.5], [0.25, 0.75]],
  [[0, 0.5], [0.25, 0.75], [0, 1]],
  [[0, 1], [0.25, 0.75], [0.5, 1]],
  [[0.5, 0.5], [0.75, 0.75], [0.5, 1], [0.25, 0.75]],
  [[0.5, 1], [0.75, 0.75], [1, 1]],
  [[1, 0.5], [1, 1], [0.75, 0.75]],
  [[0.5, 0.5], [0.75, 0.25], [1, 0.5], [0.75, 0.75]],
  [[1, 0], [1, 0.5], [0.75, 0.25]],
  [[0.5, 0], [1, 0], [0.75, 0.25]]
]);

export const DASHA_ORDER = Object.freeze(['ketu', 'venus', 'sun', 'moon', 'mars', 'rahu', 'jupiter', 'saturn', 'mercury']);
export const DASHA_YEARS = Object.freeze({ ketu: 7, venus: 20, sun: 6, moon: 10, mars: 7, rahu: 18, jupiter: 16, saturn: 19, mercury: 17 });

const DAY = 86400000;
const parseDay = (s) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) : NaN);
const yearOf = (ms) => new Date(ms).getUTCFullYear();
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const chordBody = (g) => CHORD_BODY[g] ?? g;

function rashiIndex(v) {
  if (!v) return -1;
  if (typeof v === 'string') {
    const i = RASHI.indexOf(v);
    return i >= 0 ? i : WESTERN_RASHI.indexOf(v);
  }
  const i = RASHI.indexOf(v.sign);
  return i >= 0 ? i : WESTERN_RASHI.indexOf(v.westernName ?? v.sign);
}

function lonOfVedicValue(v) {
  if (!v) return null;
  if (Number.isFinite(v.longitude)) return v.longitude;
  const idx = rashiIndex(v);
  if (idx >= 0 && Number.isFinite(v.degree)) return idx * 30 + v.degree;
  return null;
}

/**
 * Parashara Navamsha (D9) calculation from a single sidereal longitude in degrees.
 * Returns { rashiIdx, d9Idx, sign, westernName, pada, d9Degree, vargottama }.
 */
export function computeNavamshaLon(siderealLon) {
  if (!Number.isFinite(siderealLon)) return null;
  const norm = ((siderealLon % 360) + 360) % 360;
  const rashiIdx = Math.floor(norm / 30);
  const degInSign = norm - rashiIdx * 30;
  const padaIdx = Math.min(8, Math.floor((degInSign * 9) / 30)); // 0..8
  const d9Idx = (NAVAMSHA_START[rashiIdx % 4] + padaIdx) % 12;
  const d9Degree = (norm * 9) % 30;
  return {
    rashiIdx,
    d9Idx,
    sign: RASHI[d9Idx],
    westernName: WESTERN_RASHI[d9Idx],
    pada: padaIdx + 1,
    d9Degree: Math.round(d9Degree * 100) / 100,
    vargottama: rashiIdx === d9Idx
  };
}

/**
 * Compute Parashara Navamsha (D9) from EITHER:
 *  - a numeric sidereal longitude (`computeNavamsha(245.7925)` -> single D9 placement), OR
 *  - a `natal.calc/1` envelope (`computeNavamsha(env)` -> full D9 Lagna + Grahas + Vargottama + independent D9 uncertainty).
 */
export function computeNavamsha(input) {
  if (typeof input === 'number') return computeNavamshaLon(input);
  if (!input || typeof input !== 'object') return null;

  const sd = systemData(input, 'vedic');
  if (!sd) return null;
  const byId = new Map(sd.facts.map((f) => [f.id, f]));
  const ascFact = byId.get('natal.vedic.ascendant') || null;
  const certainty = input.uncertainty?.birthTime?.certainty ?? 'exact';

  let lagna = null;
  let lagnaOmitted = false;
  let lagnaReason = null;

  if (!ascFact) {
    lagnaOmitted = true;
    lagnaReason = omissionReason(input, 'Rising sign')
      || 'needs an exact birth time (Navamsha Lagna changes roughly every 13 minutes)';
  } else if (ascFact.d9Uncertainty?.sensitivity === 'omitted') {
    lagnaOmitted = true;
    lagnaReason = ascFact.d9Uncertainty.reason || 'D9 Lagna spans too many signs inside the birth-time window';
  } else {
    const pre = ascFact.value?.navamsha;
    const calc = pre ? null : computeNavamshaLon(lonOfVedicValue(ascFact.value));
    const sign = pre?.sign ?? calc?.sign ?? null;
    if (sign) {
      const d9Idx = RASHI.indexOf(sign);
      const rashiIdx = rashiIndex(ascFact.value);
      const d9Unc = ascFact.d9Uncertainty;
      const sensitivity = d9Unc?.sensitivity ?? (isTS(ascFact) ? 'timeSensitive' : 'invariant');
      const alternatives = Array.isArray(d9Unc?.alternatives) ? d9Unc.alternatives : [];
      lagna = {
        sign,
        westernName: pre?.westernName ?? calc?.westernName ?? WESTERN_RASHI[d9Idx],
        rashiIdx,
        d9Idx,
        pada: pre?.pada ?? calc?.pada ?? null,
        house: 1,
        vargottama: Boolean(pre?.vargottama ?? calc?.vargottama ?? (rashiIdx >= 0 && rashiIdx === d9Idx)),
        sensitivity,
        alternatives,
        fact: ascFact
      };
    } else {
      lagnaOmitted = true;
      lagnaReason = 'needs an exact birth time (Navamsha Lagna changes roughly every 13 minutes)';
    }
  }

  const d9LagnaIdx = lagna ? lagna.d9Idx : -1;
  const grahas = {};
  const list = [];
  const vargottama = [];

  for (const g of GRAHAS) {
    const f = byId.get(`natal.vedic.${g}`);
    if (!f) continue;
    const d9Unc = f.d9Uncertainty || null;
    const pre = f.value?.navamsha || d9Unc?.navamsha || null;
    const calc = pre ? null : computeNavamshaLon(lonOfVedicValue(f.value));
    const sign = pre?.sign ?? calc?.sign ?? null;
    const d9Idx = sign ? RASHI.indexOf(sign) : -1;
    const d1Idx = rashiIndex(f.value ?? f.stable);
    const house = d9Idx >= 0 && d9LagnaIdx >= 0
      ? (pre?.house ?? (((d9Idx - d9LagnaIdx + 12) % 12) + 1))
      : null;
    const isVargottama = Boolean(pre?.vargottama ?? calc?.vargottama ?? (d1Idx >= 0 && d1Idx === d9Idx));
    const alternatives = Array.isArray(d9Unc?.alternatives) ? d9Unc.alternatives : [];
    const signTs = Boolean(d9Unc?.signChanged ?? (d9Unc?.sensitivity === 'timeSensitive' && alternatives.length > 0) ?? (!sign && alternatives.length > 0));
    const houseTs = Boolean(d9Unc?.houseChanged ?? (lagna?.sensitivity === 'timeSensitive' && house != null));
    const sensitivity = d9Unc?.sensitivity ?? (signTs || houseTs ? 'timeSensitive' : 'invariant');

    const entry = {
      graha: g,
      fact: f,
      sign,
      westernName: d9Idx >= 0 ? (pre?.westernName ?? WESTERN_RASHI[d9Idx]) : null,
      d9Idx,
      rashiIdx: d1Idx,
      d1Sign: d1Idx >= 0 ? RASHI[d1Idx] : null,
      pada: pre?.pada ?? calc?.pada ?? null,
      house,
      vargottama: isVargottama,
      sensitivity,
      signTs,
      houseTs,
      alternatives
    };
    grahas[g] = entry;
    list.push(entry);
    if (isVargottama && sign) vargottama.push(g);
  }

  return {
    lagna,
    lagnaOmitted,
    lagnaReason,
    lagnaTimeSensitive: lagna?.sensitivity === 'timeSensitive',
    lagnaAlternatives: lagna?.alternatives ?? [],
    certainty,
    grahas,
    list,
    vargottama
  };
}

/** Where each graha sits in D1: [{ graha, fact, signs: [index…], ts, deg }]. */
function placementsD1(byId) {
  const out = [];
  for (const g of GRAHAS) {
    const f = byId.get(`natal.vedic.${g}`);
    if (!f) continue;
    const ts = isTS(f);
    if (f.value) { out.push({ graha: g, fact: f, signs: [rashiIndex(f.value)], ts, deg: f.value.degree, vargottama: false }); continue; }
    const stable = f.stable?.sign ? [RASHI.indexOf(f.stable.sign)] : null;
    const alts = [...new Set((f.alternatives ?? []).map((a) => RASHI.indexOf(a.sign)).filter((i) => i >= 0))];
    const signs = stable && stable[0] >= 0 ? stable : alts.length <= 3 ? alts : [];
    out.push({ graha: g, fact: f, signs, ts: true, several: !stable && alts.length > 1, vargottama: false });
  }
  return out;
}

/** Where each graha sits in D9: [{ graha, fact, signs: [index…], ts, vargottama, several }]. */
function placementsD9(d9) {
  const out = [];
  for (const item of d9.list) {
    if (item.d9Idx >= 0) {
      out.push({
        graha: item.graha,
        fact: item.fact,
        signs: [item.d9Idx],
        ts: item.signTs,
        deg: null,
        vargottama: item.vargottama,
        several: false
      });
    } else {
      const alts = [...new Set((item.alternatives ?? []).map((s) => RASHI.indexOf(s)).filter((i) => i >= 0))];
      const signs = alts.length <= 3 ? alts : [];
      out.push({
        graha: item.graha,
        fact: item.fact,
        signs,
        ts: true,
        deg: null,
        vargottama: false,
        several: alts.length > 1
      });
    }
  }
  return out;
}

function eraFrom(envelope, options) {
  if (options.era) return options.era;
  if (options.timing?.data?.era) return options.timing.data.era;
  if (envelope.data?.era) return envelope.data.era;
  const facts = systemData(envelope, 'vedic')?.facts ?? [];
  const maha = facts.find((f) => /^dasha\.[a-z]+$/.test(f.id));
  return maha ? { mahadasha: maha, antardasha: null } : null;
}

function transitSign(chapter) {
  if (!chapter || chapter.kind !== 'transit' || !String(chapter.cause ?? '').startsWith('sky.')) return null;
  const lens = (chapter.lenses ?? []).find((l) => l.system === 'vedic');
  const m = lens && /\(([A-Z][a-z]+),/.exec(lens.label ?? '');
  const i = m ? RASHI.indexOf(m[1]) : -1;
  return i >= 0 ? { body: chapter.cause.slice(4), sign: i } : null;
}

/** Truncate `text` with an ellipsis so it measures at most `maxW` px. */
function fitText(text, maxW, size) {
  if (textWidth(text, size) <= maxW) return text;
  let t = text;
  while (t.length > 1 && textWidth(t + '…', size) > maxW) t = t.slice(0, -1);
  return t.trimEnd() + '…';
}

export function renderVedicPlate(envelope, options = {}) {
  checkEnvelope(envelope);
  const sd = systemData(envelope, 'vedic');
  if (!sd) throw new RangeError('renderVedicPlate: the envelope carries no Vedic facts (use a profile or a chart for system "vedic")');
  const lit = options.highlight ? getHighlightedCalcIds(envelope, options.highlight) : [];
  if (options.activeChapter?.id) lit.push(...getHighlightedCalcIds(envelope, options.activeChapter));
  const ctx = makeContext('vedic', envelope, options, lit);
  const C = ctx.C || COLOR;
  const W = PLATE_WIDTH;
  const byId = new Map(sd.facts.map((f) => [f.id, f]));
  const rawDiv = String(options.varga ?? options.division ?? 'd1').toLowerCase();
  const isD9 = rawDiv === 'd9';
  const d9 = isD9 ? computeNavamsha(envelope) : null;

  const lagna = byId.get('natal.vedic.ascendant');
  const lagnaIdx = isD9
    ? (d9.lagna ? d9.lagna.d9Idx : -1)
    : (lagna?.value ? rashiIndex(lagna.value) : -1);
  const lagnaTs = isD9 ? Boolean(d9.lagna?.sensitivity === 'timeSensitive') : isTS(lagna);
  const north = options.style === 'north' && lagnaIdx >= 0;
  // Why the Lagna is missing, in the contract's words (time unknown, window too wide, no place).
  const lagnaReason = isD9
    ? (lagnaIdx >= 0 ? null : d9.lagnaReason)
    : (lagna ? null : omissionReason(envelope, 'Rising sign'));
  const lagnaMissing = !lagnaReason || /birth[ -]time/.test(lagnaReason)
    ? (isD9 ? 'needs exact time' : 'needs birth time')
    : lagnaReason;
  const frameInfo = envelope.frames?.vedic;
  const places = isD9 ? placementsD9(d9) : placementsD1(byId);
  const transit = !isD9 ? transitSign(options.activeChapter) : null;

  const headSub = isD9
    ? `${north ? 'North' : 'South'} Indian · Navamsha (D9) · Whole Sign houses`
    : `${north ? 'North' : 'South'} Indian · Whole Sign houses`;
  const head = header(ctx, { title: 'Vedic chart', sub: headSub, frameInfo, width: W });
  let body = head.svg;
  let y = head.height + 4;
  const size = W - 32, x0 = 16, y0 = y;
  const cell = size / 4;

  // Contents of each sign.
  const bySign = Array.from({ length: 12 }, () => []);
  for (const p of places) for (const s of p.signs) if (s >= 0 && s < 12) bySign[s].push(p);

  const grahaLines = (list, x, yy, maxLines, anchor = 'start', step = 15, signIdx = -1) => {
    let s = '';
    const rashiName = signIdx >= 0 ? RASHI[signIdx] : '';
    list.slice(0, maxLines).forEach((p, k) => {
      const ids = [p.fact.id];
      const baseLabel = isD9
        ? ABBR[p.graha]
        : `${ABBR[p.graha]}${p.deg != null ? ' ' + formatDegree(p.deg).replace(/′$/, '′') : ''}`;
      const ly = yy + k * step;
      const w = textWidth(baseLabel + (p.vargottama ? 'V' : ''), TYPE.label) + 6;
      const bx = anchor === 'middle' ? x - w / 2 : x - 3;
      if (p.ts) {
        s += tag('rect', ctx.mark({
          x: bx, y: ly - 11, width: w, height: 14, rx: 3,
          fill: p.several ? hatch(ctx, true) : 'none',
          stroke: C.uncertain, 'stroke-dasharray': DASH.fine, 'stroke-width': 0.75,
          'pointer-events': 'none'
        }, { ids, planet: chordBody(p.graha), ts: true }));
      }
      const aria = `${BODY_LABEL[p.graha] ?? cap(p.graha)}${rashiName ? ` in ${rashiName}` : ''}${p.vargottama ? ' (Vargottama)' : ''}`;
      const innerText = p.vargottama
        ? `${escSvg(baseLabel)}<tspan font-size="9" dy="-3.5" fill="${escSvg(C.ink2)}">V</tspan>`
        : escSvg(baseLabel);
      s += tag('text', ctx.mark({
        x, y: ly, 'text-anchor': anchor, 'font-size': TYPE.label, 'font-weight': 600,
        fill: p.graha === 'rahu' || p.graha === 'ketu' ? C.ink2 : C.ink,
        'font-variant-numeric': 'tabular-nums',
        class: 'vedic-graha-label',
        'data-graha': p.graha,
        'data-body-id': p.graha,
        'data-fact-ref': p.fact.id,
        ...(options.bare
          ? { 'pointer-events': 'none' }
          : { 'data-detail': `graha:${p.graha}`, tabindex: '0', role: 'button', 'aria-label': aria })
      }, { ids, planet: chordBody(p.graha), ts: p.ts, kind: 'text' }), innerText);
      if (options.bare) {
        s += tag('rect', {
          x: bx - 2, y: ly - 12, width: Math.max(w + 4, 24), height: 15, rx: 3,
          fill: 'transparent', class: 'hit-target vedic-graha-hit',
          'data-graha': p.graha,
          'data-body-id': p.graha,
          'data-fact-ref': p.fact.id,
          'data-detail': `graha:${p.graha}`,
          tabindex: '0',
          role: 'button',
          'aria-label': aria
        });
      }
    });
    if (list.length > maxLines) {
      s += tag('text', { x, y: yy + maxLines * step, 'text-anchor': anchor, 'font-size': TYPE.small, fill: C.ink3, 'pointer-events': 'none' }, `+${list.length - maxLines}`);
    }
    return s;
  };

  body += `<g data-role="chart" data-style="${north ? 'north' : 'south'}" data-division="${isD9 ? 'd9' : 'd1'}">`;
  if (!north) {
    body += tag('rect', { x: x0, y: y0, width: size, height: size, fill: C.paper, stroke: C.ink3, 'stroke-width': 1 });
    for (let s = 0; s < 12; s++) {
      const [r, c] = SOUTH_CELL[s];
      const cx = x0 + c * cell, cy = y0 + r * cell;
      const ids = bySign[s].map((p) => p.fact.id);
      const isLagna = s === lagnaIdx;
      const houseNo = lagnaIdx >= 0 ? ((s - lagnaIdx + 12) % 12) + 1 : null;
      const signSlug = RASHI[s].toLowerCase();
      const cellFactRef = [`vedic.rashi.${signSlug}`, ...ids].join(' ');
      const cellAria = `${RASHI[s]} (${WESTERN_RASHI[s]})${houseNo ? ` · House ${houseNo}` : ''}`;
      body += tag('rect', ctx.mark({
        x: cx, y: cy, width: cell, height: cell,
        fill: C.plate, stroke: C.ink3, 'stroke-width': 0.75,
        class: 'vedic-rashi-cell',
        'data-sign': signSlug,
        'data-house': houseNo,
        'data-fact-ref': cellFactRef,
        'data-detail': `rashi:${signSlug}`,
        tabindex: '0',
        role: 'button',
        'aria-label': cellAria
      }, { ids, planet: bySign[s].map((p) => chordBody(p.graha)) }));
      body += tag('text', {
        x: cx + (isLagna ? 18 : 6), y: cy + 14, 'font-size': TYPE.small, fill: C.ink3,
        'data-cell-rashi': signSlug, 'pointer-events': 'none'
      }, escSvg(RASHI[s]));
      if (houseNo) {
        body += tag('text', {
          x: cx + 6, y: cy + cell - 6, 'font-size': TYPE.small, fill: C.ink3,
          'data-cell-house': houseNo, 'pointer-events': 'none'
        }, String(houseNo));
      }
      if (isLagna && lagna) {
        const lagnaLabel = isD9
          ? 'D9 Lagna'
          : `Lagna${lagna.value?.degree != null ? ' ' + Math.floor(lagna.value.degree) + '°' : ''}`;
        body += tag('line', ctx.mark({
          x1: cx, y1: cy + 14, x2: cx + 14, y2: cy,
          stroke: C.ink, 'stroke-width': 1.5,
          'stroke-dasharray': lagnaTs ? DASH.uncertain : null,
          'data-lagna-mark': 'true',
          'data-fact-ref': 'natal.vedic.ascendant',
          'data-body-id': 'ascendant',
          'data-detail': 'lagna:self'
        }, { ids: [lagna.id], ts: lagnaTs }));
        body += tag('text', ctx.mark({
          x: cx + cell - 6, y: cy + cell - 6, 'text-anchor': 'end',
          'font-size': TYPE.small, 'font-weight': 700, fill: C.ink,
          class: 'vedic-lagna-label',
          'data-fact-ref': 'natal.vedic.ascendant',
          'data-body-id': 'ascendant',
          'data-detail': 'lagna:self',
          tabindex: '0',
          role: 'button',
          'aria-label': `${lagnaLabel} in ${RASHI[s]}`
        }, { ids: [lagna.id], ts: lagnaTs, kind: 'text' }), escSvg(lagnaLabel));
      }
      if (transit && transit.sign === s) {
        body += tag('rect', ctx.mark({
          x: cx + 3, y: cy + 3, width: cell - 6, height: cell - 6, rx: 4,
          fill: 'none', stroke: C.transit, 'stroke-width': 1.5, 'stroke-dasharray': DASH.transit,
          'pointer-events': 'none'
        }, { ids: [`sky.${transit.body}`, options.activeChapter.id], transit: transit.body }));
        body += tag('text', {
          x: cx + cell - 8, y: cy + 30, 'text-anchor': 'end',
          'font-family': FONT.glyph, 'font-size': 14, fill: C.transit, 'pointer-events': 'none'
        }, glyph(transit.body));
      }
      // Up to 4 lines; with more, 3 lines and a "+N" line, so the overflow stays clear of the house number.
      body += grahaLines(bySign[s], cx + 8, cy + 29, bySign[s].length > 4 ? 3 : 4, 'start', 14, s);
    }
    // Centre panel.
    const ccx = x0 + size / 2, ccy = y0 + size / 2;
    if (isD9) {
      body += tag('text', { x: ccx, y: ccy - 14, 'text-anchor': 'middle', 'font-family': FONT.read, 'font-size': 17, 'font-weight': 600, fill: C.ink }, 'Navamsha (D9)');
      body += tag('text', { x: ccx, y: ccy + 4, 'text-anchor': 'middle', 'font-size': TYPE.small, fill: C.ink2 }, escSvg(`9th harmonic · ${frameInfo?.label ? frameInfo.label.split(' (')[0] : 'sidereal'}`));
      if (d9.vargottama.length) {
        body += tag('text', { x: ccx, y: ccy + 20, 'text-anchor': 'middle', 'font-size': TYPE.small, fill: C.ink3 }, escSvg(`${d9.vargottama.length} Vargottama`));
      }
      if (lagnaIdx < 0) {
        body += tag('text', { x: ccx, y: ccy + 38, 'text-anchor': 'middle', 'font-size': TYPE.small, 'font-style': 'italic', fill: C.ink3, 'data-omitted': 'true' }, escSvg(lagnaMissing === 'needs exact time' ? 'no D9 Lagna: needs exact time' : 'no D9 Lagna'));
      }
    } else {
      body += tag('text', { x: ccx, y: ccy - 14, 'text-anchor': 'middle', 'font-family': FONT.read, 'font-size': 17, 'font-weight': 600, fill: C.ink }, 'Rāśi');
      body += tag('text', { x: ccx, y: ccy + 4, 'text-anchor': 'middle', 'font-size': TYPE.small, fill: C.ink2 }, escSvg(frameInfo?.label ? `${frameInfo.label.split(' (')[0]} ayanāṁśa` : 'sidereal'));
      if (frameInfo?.offsetDeg != null) body += tag('text', { x: ccx, y: ccy + 20, 'text-anchor': 'middle', 'font-size': TYPE.small, fill: C.ink3 }, escSvg(`${frameInfo.offsetDeg.toFixed(2)}° from tropical`));
      if (lagnaIdx < 0) body += tag('text', { x: ccx, y: ccy + 38, 'text-anchor': 'middle', 'font-size': TYPE.small, 'font-style': 'italic', fill: C.ink3, 'data-omitted': 'true' }, escSvg(lagnaMissing === 'needs birth time' ? 'no Lagna: needs birth time' : 'no Lagna'));
    }
  } else {
    // North Indian diamond: house 1 at the top centre; signs move with the Lagna.
    const X = (u) => x0 + u * size, Y = (v) => y0 + v * size;
    body += tag('rect', { x: x0, y: y0, width: size, height: size, fill: C.plate, stroke: C.ink3, 'stroke-width': 1 });
    body += tag('path', {
      d: `M${num(X(0))} ${num(Y(0))}L${num(X(1))} ${num(Y(1))}M${num(X(1))} ${num(Y(0))}L${num(X(0))} ${num(Y(1))}M${num(X(0.5))} ${num(Y(0))}L${num(X(1))} ${num(Y(0.5))}L${num(X(0.5))} ${num(Y(1))}L${num(X(0))} ${num(Y(0.5))}Z`,
      fill: 'none', stroke: C.ink3, 'stroke-width': 0.75, 'pointer-events': 'none'
    });
    // Label anchor (u, v) per house, and the sign-number spot.
    const HOUSE_AT = [[0.5, 0.25], [0.25, 0.1], [0.1, 0.25], [0.25, 0.5], [0.1, 0.75], [0.25, 0.9], [0.5, 0.75], [0.75, 0.9], [0.9, 0.75], [0.75, 0.5], [0.9, 0.25], [0.75, 0.1]];
    for (let h = 0; h < 12; h++) {
      const s = (lagnaIdx + h) % 12;
      const signSlug = RASHI[s].toLowerCase();
      const [u, v] = HOUSE_AT[h];
      const big = h % 3 === 0;
      const ids = bySign[s].map((p) => p.fact.id);
      const cellFactRef = [`vedic.rashi.${signSlug}`, ...ids].join(' ');
      const polyPts = NORTH_HOUSE_POLY[h];
      const dPath = polyPts.map(([pu, pv], idx) => `${idx === 0 ? 'M' : 'L'}${num(X(pu))} ${num(Y(pv))}`).join(' ') + ' Z';
      body += `<g data-house="${h + 1}" data-sign="${signSlug}"${ids.length ? ` data-calc-id="${escSvg(ids.join(' '))}"` : ''}>`;
      body += tag('path', {
        d: dPath,
        fill: 'transparent',
        stroke: 'none',
        class: 'vedic-north-cell',
        'data-sign': signSlug,
        'data-house': h + 1,
        'data-fact-ref': cellFactRef,
        'data-detail': `rashi:${signSlug}`,
        tabindex: '0',
        role: 'button',
        'aria-label': `House ${h + 1} · ${RASHI[s]} (${WESTERN_RASHI[s]})`
      });
      body += tag('text', { x: X(u), y: Y(v) - (big ? 26 : 14), 'text-anchor': 'middle', 'font-size': TYPE.small, fill: C.ink3, 'pointer-events': 'none' }, String(s + 1));
      body += grahaLines(bySign[s], X(u), Y(v) - (big ? 8 : 0), big ? 4 : 2, 'middle', 15, s);
      if (h === 0 && lagna) {
        body += tag('text', ctx.mark({
          x: X(u), y: Y(v) - 40, 'text-anchor': 'middle',
          'font-size': TYPE.small, 'font-weight': 700, fill: C.ink,
          class: 'vedic-lagna-label',
          'data-fact-ref': 'natal.vedic.ascendant',
          'data-body-id': 'ascendant',
          'data-detail': 'lagna:self',
          tabindex: '0',
          role: 'button',
          'aria-label': `${isD9 ? 'D9 Lagna' : 'Lagna'} in ${RASHI[s]}`
        }, { ids: [lagna.id], ts: lagnaTs, kind: 'text' }), isD9 ? 'D9 Lagna' : 'Lagna');
      }
      if (transit && transit.sign === s) {
        body += tag('circle', ctx.mark({
          cx: X(u), cy: Y(v), r: big ? 34 : 18,
          fill: 'none', stroke: C.transit, 'stroke-width': 1.5, 'stroke-dasharray': DASH.transit,
          'pointer-events': 'none'
        }, { ids: [`sky.${transit.body}`, options.activeChapter.id], transit: transit.body }));
      }
      body += '</g>';
    }
  }
  body += '</g>';
  y = y0 + size + 18;

  if (!options.bare) {
    // Nakshatra table (D1) or Navamsha summary table (D9).
    body += '<g data-role="nakshatras">';
    const cols = [16, 72, 194, W - 16];
    const colHeads = isD9
      ? ['GRAHA', 'D9 RĀŚI', 'D1 PADA', 'NOTE']
      : ['GRAHA', 'RĀŚI', 'NAKSHATRA · PADA', 'LORD'];
    colHeads.forEach((h, i) => {
      body += tag('text', { x: cols[i], y: y + 10, 'text-anchor': i === 3 ? 'end' : null, 'font-size': TYPE.small, 'font-weight': 700, fill: C.ink3, 'letter-spacing': 0.5 }, h);
    });
    y += 18;
    const rows = [...places.map((p) => p.fact), lagna].filter(Boolean);
    for (const f of rows) {
      const g = f.id.split('.').pop();
      const isL = g === 'ascendant';
      const litRow = ctx.isLit([f.id]);
      if (isD9) {
        const item = isL ? d9.lagna : d9.grahas[g];
        const ts = item ? item.sensitivity === 'timeSensitive' : isTS(f);
        const rashiTxt = item?.sign ? `${item.sign} (${item.westernName})` : (item?.alternatives?.length ? item.alternatives.join(' or ') : '—');
        const padaTxt = item?.pada != null ? `Pada ${item.pada}` : '—';
        const noteTxt = item?.vargottama ? 'Vargottama' : (item?.house != null ? `H${item.house}` : '—');
        body += `<g data-calc-id="${escSvg(f.id)}"${isL ? '' : ` data-planet="${escSvg(chordBody(g))}"`}${ts ? ' data-time-sensitive="true"' : ''}${litRow ? ' class="is-lit"' : ''}>`;
        if (litRow) body += tag('rect', { x: 12, y: y - 1, width: W - 24, height: 19, rx: 3, fill: C.ochreSoft, stroke: C.ochre, 'stroke-width': 1.25 });
        else if (ts) body += tag('rect', { x: 12, y: y - 1, width: W - 24, height: 19, rx: 3, fill: hatch(ctx, true), stroke: C.uncertain, 'stroke-dasharray': DASH.fine, 'stroke-width': 0.75 });
        body += tag('text', { x: cols[0], y: y + 13.5, 'font-size': TYPE.label, 'font-weight': 600, fill: C.ink }, escSvg(isL ? 'Lagna' : ABBR[g]));
        body += tag('text', { x: cols[1], y: y + 13.5, 'font-size': TYPE.label, fill: C.ink }, escSvg(fitText(rashiTxt, cols[2] - cols[1] - 8, TYPE.label)));
        body += tag('text', { x: cols[2], y: y + 13.5, 'font-size': TYPE.label, fill: C.ink2 }, escSvg(padaTxt));
        body += tag('text', { x: cols[3], y: y + 13.5, 'text-anchor': 'end', 'font-size': TYPE.label, fill: item?.vargottama ? C.ink : C.ink2 }, escSvg(noteTxt));
        body += '</g>';
      } else {
        const ts = isTS(f);
        const v = f.value;
        const rashi = v ? `${v.sign}${v.degree != null ? ' ' + formatDegree(v.degree) : ''}` : f.stable?.sign ?? (f.alternatives?.length ? [...new Set(f.alternatives.map((a) => a.sign))].join(' or ') : 'needs birth time');
        const nak = v?.nakshatra ? `${v.nakshatra}${v.pada ? ' · ' + v.pada : ''}` : f.alternatives?.some((a) => a.nakshatra) ? f.alternatives.map((a) => a.nakshatra).join(' or ') : isL ? '' : '—';
        const lord = v?.nakshatraLord ?? '';
        body += `<g data-calc-id="${escSvg(f.id)}"${isL ? '' : ` data-planet="${escSvg(chordBody(g))}"`}${ts ? ' data-time-sensitive="true"' : ''}${litRow ? ' class="is-lit"' : ''}>`;
        if (litRow) body += tag('rect', { x: 12, y: y - 1, width: W - 24, height: 19, rx: 3, fill: C.ochreSoft, stroke: C.ochre, 'stroke-width': 1.25 });
        else if (ts) body += tag('rect', { x: 12, y: y - 1, width: W - 24, height: 19, rx: 3, fill: hatch(ctx, true), stroke: C.uncertain, 'stroke-dasharray': DASH.fine, 'stroke-width': 0.75 });
        body += tag('text', { x: cols[0], y: y + 13.5, 'font-size': TYPE.label, 'font-weight': 600, fill: C.ink }, escSvg(isL ? 'Lagna' : ABBR[g]));
        body += tag('text', { x: cols[1], y: y + 13.5, 'font-size': TYPE.label, fill: C.ink }, escSvg(rashi));
        body += tag('text', { x: cols[2], y: y + 13.5, 'font-size': TYPE.label, fill: C.ink }, escSvg(fitText(nak, cols[3] - textWidth(lord, TYPE.label) - 10 - cols[2], TYPE.label)));
        body += tag('text', { x: cols[3], y: y + 13.5, 'text-anchor': 'end', 'font-size': TYPE.label, fill: C.ink2 }, escSvg(lord));
        body += '</g>';
      }
      y += 21;
    }
    if (!lagna) {
      body += needsBirthTime(12, y - 1, W - 24, 19, `Lagna: ${lagnaMissing}`, {}, C);
      y += 21;
    }
    body += '</g>';
    y += 10;

    // Vimshottari strip.
    const era = eraFrom(envelope, options);
    body += '<g data-role="dasha">';
    body += tag('text', { x: 16, y: y + 10, 'font-size': TYPE.small, 'font-weight': 700, fill: C.ink3, 'letter-spacing': 0.5 }, 'VIMSHOTTARI PERIODS');
    y += 24;
    const strip = era?.mahadasha ? dashaStrip(ctx, era, envelope.asOf, y, W) : null;
    if (strip) { body += strip.svg; y += strip.height; }
    else {
      const omitted = [...(envelope.uncertainty?.omitted ?? []), ...(options.timing?.uncertainty?.omitted ?? [])].includes('dasha')
        || (envelope.uncertainty?.birthTime?.certainty === 'unknown' && !!options.timing);
      body += needsBirthTime(16, y, W - 32, 34, omitted ? 'Period lord: needs birth time' : 'Periods: pass the timing era to draw them', {}, C);
      y += 42;
    }
    body += '</g>';
  }

  const notes = [];
  if (options.style === 'north' && !north) {
    notes.push(`The North Indian chart is built on the Lagna, which is left out here (${lagnaReason ?? 'not in this envelope'}), so the South Indian square is shown.`);
  }
  if (isD9) {
    if (lagnaIdx < 0) {
      notes.push(`No D9 Lagna: ${lagnaReason ?? 'needs an exact birth time (Navamsha Lagna changes roughly every 13 minutes)'}.`);
    } else if (lagnaTs && d9.lagna?.alternatives?.length) {
      const prefix = envelope.uncertainty?.birthTime?.certainty === 'exact' ? '±15 min: ' : '';
      notes.push(`${prefix}D9 Lagna in ${d9.lagna.alternatives.join(' or ')} shifts all D9 houses by 1.`);
    }
  } else {
    notes.push(...notesFor(envelope, ['lagna', 'period lord', 'birth time is unknown']).slice(0, 2));
    const alsoV = alternativesNote(sd.facts, (v) => (typeof v === 'string' ? cap(v) : formatValue(v)));
    if (alsoV) notes.push(alsoV);
  }
  const foot = footer(y + 2, notes, { width: W, C });
  body += foot.svg;
  const height = y + 2 + foot.height + 12;
  const moon = byId.get('natal.vedic.moon');
  return frame(ctx, {
    width: W, height, body,
    title: isD9 ? 'Vedic Navamsha (D9) chart' : 'Vedic chart (sidereal)',
    desc: [
      isD9 ? 'Navamsha (D9) divisional chart.' : (moon?.value?.nakshatra ? `Moon in ${moon.value.nakshatra}.` : 'Moon nakshatra depends on the birth time.'),
      lagnaIdx >= 0 ? `${isD9 ? 'D9 Lagna' : 'Lagna'} ${RASHI[lagnaIdx]}.` : 'No Lagna: the birth time cannot give it.',
      frameInfo?.label ? `Ayanamsa ${frameInfo.label}.` : ''
    ].join(' ').trim()
  });
}

/** Two bars: the major periods around now, and the sub-periods of the current one, with today. */
function dashaStrip(ctx, era, asOf, y0, W) {
  const C = ctx.C || COLOR;
  const activeStyle = ctx.theme === 'dark'
    ? { fill: '#1b2030', stroke: '#5c72ad', ink: '#a8b7e0' }
    : { fill: '#e9ecf4', stroke: '#4f6396', ink: '#33406b' };
  const maha = era.mahadasha, antar = era.antardasha;
  const lord = maha.lord ?? maha.value;
  if (!DASHA_YEARS[lord]) return null;
  const x0 = 16, w = W - 32;
  let svg = '';
  let y = y0;
  const start = parseDay(maha.start), end = parseDay(maha.end);
  const today = parseDay(asOf);
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    const antarLord = antar?.lord ?? antar?.value ?? null;
    const subUncertain = antar && isTS(antar) ? ' (sub-period uncertain)' : '';
    const label = `${cap(lord)} period${antarLord && DASHA_YEARS[antarLord] ? `, ${cap(antarLord)} sub-period` : ''}${subUncertain} · dates need a closer birth time`;
    const lines = wrap(label, w - 20, TYPE.label);
    const h = 12 + lines.length * 17;
    svg += tag('rect', ctx.mark({
      x: x0, y, width: w, height: h, rx: 4, fill: C.sunken, stroke: C.uncertain, 'stroke-dasharray': DASH.uncertain,
      'data-detail': `dasha:${lord}`, 'data-fact-ref': `dasha.${lord}`
    }, { ids: [maha.id, antar?.id].filter(Boolean), planet: chordBody(lord), ts: true }));
    lines.forEach((line, k) => {
      svg += tag('text', { x: x0 + 10, y: y + 19 + k * 17, 'font-size': TYPE.label, 'font-weight': 600, fill: C.ink }, escSvg(line));
    });
    return { svg, height: h + 10 };
  }
  const i = DASHA_ORDER.indexOf(lord);
  const yearMs = 365.25 * DAY;
  const rawStart = end - DASHA_YEARS[lord] * yearMs;
  const birthPeriod = start - rawStart > 2 * DAY;
  const seq = [];
  let t = start;
  const prev = DASHA_ORDER[(i + 8) % 9];
  if (!birthPeriod) seq.push({ lord: prev, start: t - DASHA_YEARS[prev] * yearMs, end: t });
  seq.push({ lord, start, end, current: true });
  t = end;
  for (let k = 1; k <= 2; k++) { const l = DASHA_ORDER[(i + k) % 9]; seq.push({ lord: l, start: t, end: t + DASHA_YEARS[l] * yearMs }); t += DASHA_YEARS[l] * yearMs; }
  const t0 = seq[0].start, t1 = seq[seq.length - 1].end;
  const X = (ms) => x0 + ((ms - t0) / (t1 - t0)) * w;
  for (const p of seq) {
    const id = `dasha.${p.lord}`;
    const xa = X(p.start), xb = X(p.end);
    svg += tag('rect', ctx.mark({
      x: xa + 0.5, y, width: Math.max(1, xb - xa - 1), height: 24, rx: 3,
      fill: p.current ? activeStyle.fill : C.sunken,
      stroke: p.current ? activeStyle.stroke : C.rule,
      'stroke-width': p.current ? 1.25 : 0.75,
      'data-period': 'maha',
      'data-fact-ref': id,
      'data-detail': `dasha:${p.lord}`,
      tabindex: '0',
      role: 'button',
      'aria-label': `${cap(p.lord)} Mahadasha`
    }, { ids: [id], planet: chordBody(p.lord) }));
    const label = cap(p.lord);
    if (xb - xa > textWidth(label, TYPE.label) + 8) {
      svg += tag('text', ctx.mark({
        x: (xa + xb) / 2, y: y + 16, 'text-anchor': 'middle',
        'font-size': TYPE.label, 'font-weight': p.current ? 700 : 500,
        fill: p.current ? activeStyle.ink : C.ink2, 'pointer-events': 'none'
      }, { ids: [id], kind: 'text' }), escSvg(label));
    }
    svg += tag('text', { x: xa + 2, y: y + 37, 'font-size': TYPE.small, fill: C.ink3, 'font-variant-numeric': 'tabular-nums' }, String(yearOf(p.start)));
  }
  svg += tag('text', { x: x0 + w, y: y + 37, 'text-anchor': 'end', 'font-size': TYPE.small, fill: C.ink3 }, String(yearOf(t1)));
  if (Number.isFinite(today) && today >= t0 && today <= t1) svg += todayMark(X(today), y, 24, C);
  y += 58;

  const subs = [];
  let s = rawStart;
  for (let k = 0; k < 9; k++) {
    const l = DASHA_ORDER[(i + k) % 9];
    const len = DASHA_YEARS[lord] * yearMs * DASHA_YEARS[l] / 120;
    if (s + len > start) subs.push({ lord: l, start: Math.max(s, start), end: s + len });
    s += len;
  }
  const antarLord = antar?.lord ?? antar?.value ?? null;
  const Xs = (ms) => x0 + ((ms - start) / (end - start)) * w;
  svg += tag('text', { x: x0, y: y + 1, 'font-size': TYPE.small, fill: C.ink2 }, escSvg(`${cap(lord)} period, ${dayText(maha.start)} – ${dayText(maha.end)}${birthPeriod ? ' (from birth)' : ''}: sub-periods`));
  y += 14;
  for (const p of subs) {
    const cur = p.lord === antarLord;
    const id = `dasha.${lord}.${p.lord}`;
    const xa = Xs(p.start), xb = Xs(p.end);
    svg += tag('rect', ctx.mark({
      x: xa + 0.5, y, width: Math.max(1, xb - xa - 1), height: 20, rx: 2,
      fill: cur ? activeStyle.fill : C.paper,
      stroke: cur ? activeStyle.stroke : C.rule,
      'stroke-width': cur ? 1.25 : 0.75,
      'data-period': 'antar',
      'data-fact-ref': id,
      'data-detail': `antardasha:${lord}.${p.lord}`,
      tabindex: '0',
      role: 'button',
      'aria-label': `${cap(lord)}–${cap(p.lord)} Antardasha`
    }, { ids: [id], planet: chordBody(p.lord) }));
    const ab = ABBR[p.lord];
    if (xb - xa > 16) svg += tag('text', { x: (xa + xb) / 2, y: y + 14, 'text-anchor': 'middle', 'font-size': TYPE.small, 'font-weight': cur ? 700 : 400, fill: cur ? activeStyle.ink : C.ink2, 'pointer-events': 'none' }, ab);
  }
  if (Number.isFinite(today) && today >= start && today <= end) svg += todayMark(Xs(today), y, 20, C);
  y += 42;
  if (antar?.start) {
    svg += tag('text', ctx.mark({ x: x0, y, 'font-size': TYPE.label, fill: C.ink }, { ids: [antar.id], kind: 'text' }), escSvg(`Now: ${cap(lord)}–${cap(antarLord)}, ${dayText(antar.start)} – ${dayText(antar.end)}`));
    y += 8;
  }
  return { svg, height: y - y0 + 6 };
}

/** Today: a pointer above the bar and a tick below it, so the bar's own label stays clear. */
function todayMark(x, y, h, C = COLOR) {
  return `<g data-role="today">` +
    tag('path', { d: `M${num(x - 4.5)} ${num(y - 7)}L${num(x + 4.5)} ${num(y - 7)}L${num(x)} ${num(y - 1)}Z`, fill: C.ink }) +
    tag('line', { x1: x, y1: y + h + 1, x2: x, y2: y + h + 6, stroke: C.ink, 'stroke-width': 1.5 }) + `</g>`;
}
