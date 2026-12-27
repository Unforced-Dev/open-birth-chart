// Tropical zodiac wheel plate. DOM-free.
//
//   renderTropicalWheelPlate(envelope, { highlight?, activeChapter?, transits?: [{ body, longitude }],
//                                        theme?: 'light' | 'dark', bare?, frameless?,
//                                        idPrefix?, name?, showName? }) → '<svg…>'
//
// Twelve sign sectors, planet glyphs placed so they never overlap (each with a tick at its true
// longitude), aspect chords inside the inner circle, house cusps when the houses are known, and a
// table with exact degrees. When the birth time cannot give the Ascendant or the houses, they are
// not drawn: the wheel turns from 0° Aries and says why inside the frame.

import { ASPECT_ANGLE, formatValue } from '@natal/contract';
import { getHighlightedCalcIds } from './chord.js';
import {
  COLOR, FONT, TYPE, DASH, PLATE_WIDTH, escSvg, num, tag, glyph, BODY_LABEL, bodyOf,
  checkEnvelope, systemData, makeContext, frame, header, footer, hatch, isTS, notesFor,
  gateLongitude, omissionReason, wrap, alternativesNote, spreadAngles, themeElements
} from './common.js';

export const SIGNS = Object.freeze(['Aries', 'Taurus', 'Gemini', 'Cancer', 'Leo', 'Virgo', 'Libra', 'Scorpio', 'Sagittarius', 'Capricorn', 'Aquarius', 'Pisces']);
const SIGN_GLYPH = ['♈', '♉', '♊', '♋', '♌', '♍', '♎', '♏', '♐', '♑', '♒', '♓'];
const ELEMENTS = ['fire', 'earth', 'air', 'water'];
const BODIES = ['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto', 'north-node'];
// The engine's major aspects and orbs (natalengine astrology.js), for envelopes without geometry.
const ORB = { conjunction: 8, opposition: 8, square: 8, trine: 8, sextile: 6 };
const ASPECT_STYLE_LIGHT = {
  square: { stroke: '#a35d4c', dash: null }, opposition: { stroke: '#a35d4c', dash: null },
  trine: { stroke: '#56739b', dash: null }, sextile: { stroke: '#56739b', dash: '3 3' }
};
const ASPECT_STYLE_DARK = {
  square: { stroke: '#e08a74', dash: null }, opposition: { stroke: '#e08a74', dash: null },
  trine: { stroke: '#7fa6db', dash: null }, sextile: { stroke: '#7fa6db', dash: '3 3' }
};

const norm = (d) => ((d % 360) + 360) % 360;
const angDiff = (a, b) => { const d = norm(a - b); return d > 180 ? d - 360 : d; };

/** True when 4+ bodies cluster inside a 36° arc (stellium). */
function hasStellium(lons) {
  if (lons.length < 4) return false;
  const sorted = lons.map(norm).sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i++) {
    let count = 1;
    for (let j = 1; j < sorted.length; j++) {
      if (norm(sorted[(i + j) % sorted.length] - sorted[i]) <= 36) count++;
      else break;
    }
    if (count >= 4) return true;
  }
  return false;
}

/** Merge overlapping angle-ray keep-out intervals on the circle so tight AC/MC wedges never trap labels. */
function mergeRayZones(rays) {
  if (!rays.length) return [];
  const zones = rays.map((r) => ({ mid: norm(r.lon), half: r.pad }));
  let changed = true;
  while (changed) {
    changed = false;
    outer: for (let i = 0; i < zones.length; i++) {
      for (let j = i + 1; j < zones.length; j++) {
        const d = angDiff(zones[j].mid, zones[i].mid);
        if (Math.abs(d) < zones[i].half + zones[j].half) {
          const lo = Math.min(-zones[i].half, d - zones[j].half);
          const hi = Math.max(zones[i].half, d + zones[j].half);
          zones[i] = { mid: norm(zones[i].mid + (lo + hi) / 2), half: (hi - lo) / 2 };
          zones.splice(j, 1);
          changed = true;
          break outer;
        }
      }
    }
  }
  return zones;
}

/**
 * Spread planet display angles so neighbours stay at least `minSep` apart AND stay clear of
 * angle rays (MC/AC/DC/IC), preventing stellium degree labels from colliding with the MC line.
 */
function spreadAvoidingRays(lons, minSep, rays) {
  const n = lons.length;
  if (!n) return [];
  if (!rays.length) return spreadAngles(lons, minSep);
  if (n * minSep > 360) minSep = 360 / n;
  const zones = mergeRayZones(rays);
  const order = lons.map((a, i) => [norm(a), i]).sort((p, q) => p[0] - q[0]);
  let cut = 0, widest = -1;
  for (let k = 0; k < n; k++) {
    const gap = norm(order[(k + 1) % n][0] - order[k][0]) || (n === 1 ? 360 : 0);
    if (gap > widest) { widest = gap; cut = (k + 1) % n; }
  }
  const seq = [...order.slice(cut), ...order.slice(0, cut)];
  const base = seq[0][0];
  const orig = seq.map(([a]) => norm(a - base));
  const pos = orig.slice();
  const relZones = zones.map((z) => ({ mid: norm(z.mid - base), half: z.half }));

  for (let iter = 0; iter < 300; iter++) {
    let moved = false;
    if (iter < 220) {
      for (let k = 0; k < n; k++) pos[k] += (orig[k] - pos[k]) * 0.015;
    }
    for (let k = 0; k < n; k++) {
      for (const z of relZones) {
        const d = angDiff(pos[k], z.mid);
        if (Math.abs(d) < z.half) {
          const pref = angDiff(orig[k], z.mid);
          const dir = Math.abs(d) > 0.25 ? Math.sign(d) : (pref >= 0 ? 1 : -1);
          pos[k] += dir * (z.half - Math.abs(d) + 0.05);
          moved = true;
        }
      }
    }
    for (let k = 1; k < n; k++) {
      const over = minSep - (pos[k] - pos[k - 1]);
      if (over > 1e-5) { pos[k - 1] -= over / 2; pos[k] += over / 2; moved = true; }
    }
    if (n > 1) {
      const wrapGap = (pos[0] + 360) - pos[n - 1];
      if (wrapGap < minSep - 1e-5) {
        const over = minSep - wrapGap;
        pos[0] += over / 2;
        pos[n - 1] -= over / 2;
        moved = true;
      }
    }
    if (!moved && iter >= 220) break;
  }
  const out = new Array(n);
  seq.forEach(([, i], k) => { out[i] = norm(pos[k] + base); });
  return out;
}

/** True when a time-sensitive tropical planet fact varies only in its house (sign stays fixed). */
function isHouseOnlyTS(f) {
  if (!isTS(f) || !f.value || f.value.house == null) return false;
  const alts = f.alternatives || [];
  if (!alts.length) return Boolean(f.stable?.sign) && !f.stable?.house;
  const signVals = new Set([f.value.sign, ...alts.map((a) => a?.sign)].filter(Boolean));
  const houseVals = new Set([f.value.house, ...alts.map((a) => a?.house)].filter((h) => h != null));
  return signVals.size <= 1 && houseVals.size > 1 && alts.every((a) => a && a.sign === f.value.sign);
}
/** Longitude from a value: `longitude`, or sign + degree (summary detail drops longitude). */
function lonOfValue(v) {
  if (!v) return null;
  if (Number.isFinite(v.longitude)) return v.longitude;
  const i = SIGNS.indexOf(v.sign);
  return i >= 0 && Number.isFinite(v.degree) ? i * 30 + v.degree : null;
}
export function formatDegree(deg) {
  // Degrees inside a sign: never print 30°00′ (a rounded 29°59.7′, or a degree the contract rounded to 30).
  const total = Math.min(Math.round(deg * 60), 30 * 60 - 1);
  const d = Math.floor(total / 60), m = total % 60;
  return `${d}°${String(m).padStart(2, '0')}′`;
}

function computedAspects(points) {
  const out = [];
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const a = points[i], b = points[j];
      let diff = Math.abs(a.lon - b.lon); if (diff > 180) diff = 360 - diff;
      for (const [aspect, angle] of Object.entries(ASPECT_ANGLE)) {
        const orb = Math.abs(diff - angle);
        if (orb <= ORB[aspect]) out.push({ a: a.key, b: b.key, aspect, orbDeg: Math.round(orb * 100) / 100 });
      }
    }
  }
  return out;
}

/** Where a transiting body is for a chapter: natal point ± aspect, the side picked by the HD lens. */
function chapterTransit(chapter, lonOf) {
  if (!chapter || chapter.kind !== 'transit' || typeof chapter.cause !== 'string' || !chapter.cause.startsWith('sky.')) return null;
  const body = chapter.cause.slice(4);
  const m = /^transit\.([a-z-]+)\.(conjunction|opposition|square|trine|sextile)\.([a-z-]+)$/.exec(chapter.editorialId ?? '');
  if (!m) return null;
  const natalLon = lonOf(m[3]);
  if (natalLon == null) return null;
  const angle = ASPECT_ANGLE[m[2]];
  const candidates = angle === 0 || angle === 180 ? [norm(natalLon + angle)] : [norm(natalLon + angle), norm(natalLon - angle)];
  const hd = (chapter.lenses ?? []).find((l) => l.system === 'hd');
  const g = hd && /is in gate (\d{1,2})(?:\.(\d))?/.exec(hd.label ?? '');
  // Without the HD lens a square, trine or sextile could be on either side: draw nothing rather than guess.
  if (candidates.length > 1 && !g) return null;
  let lon = candidates[0];
  if (g && candidates.length > 1) {
    const near = gateLongitude(+g[1], g[2] ? +g[2] : null);
    const dist = (x) => { const d = Math.abs(norm(x - near)); return Math.min(d, 360 - d); };
    lon = dist(candidates[0]) <= dist(candidates[1]) ? candidates[0] : candidates[1];
  }
  return { body, lon, natal: m[3], aspect: m[2], approx: true };
}

/**
 * Summarise time-sensitive alternatives on the wheel. When a birth-time cusp flip shifts multiple
 * planets uniformly by ±1 house without changing their signs, collapse that wall into one concise
 * line while keeping any remaining non-uniform or sign-changing alternatives intact.
 */
function wheelAlternativesNotes(facts, asc, houses, certainty) {
  const byId = new Map(facts.map((f) => [f.id, f]));
  const houseShiftOf = (f) => {
    if (!f || !isTS(f) || !f.value || !Number.isInteger(f.value.house) || !Array.isArray(f.alternatives) || !f.alternatives.length) return null;
    const deltas = new Set();
    for (const a of f.alternatives) {
      if (!a || a.sign !== f.value.sign || !Number.isInteger(a.house)) return null;
      if (Object.keys(a).some((k) => k !== 'house' && a[k] !== f.value[k])) return null;
      const d = ((a.house - f.value.house + 12 + 5) % 12) - 5;
      if (d !== -1 && d !== 1) return null;
      deltas.add(d);
    }
    return [...deltas].sort((a, b) => a - b).join(',');
  };

  const shifted = [];
  let shiftKey = null;
  let uniform = true;
  for (const b of BODIES) {
    const f = byId.get(`natal.tropical.${b}`);
    const k = houseShiftOf(f);
    if (!k) continue;
    if (shiftKey === null) shiftKey = k;
    else if (shiftKey !== k) { uniform = false; break; }
    shifted.push(f);
  }

  const out = [];
  const skip = new Set();
  if (uniform && shifted.length >= 2 && shiftKey) {
    const withHouse = BODIES.map((b) => byId.get(`natal.tropical.${b}`)).filter((f) => f?.value && Number.isInteger(f.value.house)).length;
    const allMoved = shifted.length === withHouse;
    const dir = shiftKey === '-1' ? 'back 1' : shiftKey === '1' ? 'forward 1' : 'by ±1';
    const ascAlts = isTS(asc) && asc?.value?.sign && Array.isArray(asc.alternatives)
      ? [...new Set(asc.alternatives.map((a) => a?.sign).filter((s) => s && s !== asc.value.sign))]
      : [];
    const prefix = certainty === 'exact' ? '±15 min: ' : '';
    if (ascAlts.length) {
      out.push(allMoved
        ? `${prefix}Ascendant in ${ascAlts.join(' or ')} shifts all houses ${dir}.`
        : `${prefix}Ascendant in ${ascAlts.join(' or ')} shifts ${shifted.length} placements ${dir} house.`);
      skip.add(asc.id);
      if (houses && isTS(houses)) skip.add(houses.id);
    } else {
      out.push(allMoved
        ? `${prefix}All houses shift ${dir}.`
        : `${prefix}${shifted.length} placements shift ${dir} house.`);
    }
    for (const f of shifted) skip.add(f.id);
  }

  const rest = alternativesNote(facts.filter((f) => !skip.has(f.id)), formatValue);
  if (rest) out.push(rest);
  return out;
}

export function renderTropicalWheelPlate(envelope, options = {}) {
  checkEnvelope(envelope);
  const sd = systemData(envelope, 'tropical');
  if (!sd) throw new RangeError('renderTropicalWheelPlate: the envelope carries no tropical facts (use a profile or a chart for system "tropical")');
  const facts = sd.facts;
  const lit = options.highlight ? getHighlightedCalcIds(envelope, options.highlight) : [];
  if (options.activeChapter?.id) lit.push(...getHighlightedCalcIds(envelope, options.activeChapter));
  const ctx = makeContext('tropical', envelope, options, lit);
  const C = ctx.C || COLOR;
  const EL = themeElements(ctx.theme);
  const ASPECT_STYLE = ctx.theme === 'dark' ? ASPECT_STYLE_DARK : ASPECT_STYLE_LIGHT;
  const W = PLATE_WIDTH;
  const byId = new Map(facts.map((f) => [f.id, f]));
  const asc = byId.get('natal.tropical.ascendant');
  const mc = byId.get('natal.tropical.midheaven');
  const houses = byId.get('natal.tropical.houses');
  const ascLon = lonOfValue(asc?.value);

  const head = header(ctx, { title: 'Tropical wheel', sub: houses?.value?.system ? `${houses.value.system === 'placidus' ? 'Placidus' : 'Whole Sign'} houses` : 'Signs and aspects', frameInfo: envelope.frames?.tropical, width: W });
  let body = head.svg;
  const cx = W / 2, cy = head.height + 196;
  const R = { transit: 186, outer: 172, sign: 146, planet: 127, degree: 106, inner: 92 };
  const rot = ascLon ?? 0;     // longitude drawn at 9 o'clock
  const ang = (lon) => (180 + (lon - rot)) * Math.PI / 180;
  const at = (lon, r) => [cx + r * Math.cos(ang(lon)), cy - r * Math.sin(ang(lon))];
  const arcPath = (l1, l2, r1, r2) => {
    const [x1, y1] = at(l1, r2), [x2, y2] = at(l2, r2), [x3, y3] = at(l2, r1), [x4, y4] = at(l1, r1);
    const large = norm(l2 - l1) > 180 ? 1 : 0;
    return `M${num(x1)} ${num(y1)} A${r2} ${r2} 0 ${large} 0 ${num(x2)} ${num(y2)} L${num(x3)} ${num(y3)} A${r1} ${r1} 0 ${large} 1 ${num(x4)} ${num(y4)} Z`;
  };

  // Sign band.
  body += '<g data-role="signs">';
  for (let i = 0; i < 12; i++) {
    const signSlug = SIGNS[i].toLowerCase();
    const el = EL[ELEMENTS[i % 4]];
    body += tag('path', {
      d: arcPath(i * 30, i * 30 + 30, R.sign, R.outer),
      fill: el.tint, stroke: C.rule, 'stroke-width': 0.75,
      class: 'wheel-sign-wedge',
      'data-sign': signSlug,
      'data-fact-ref': `astro.sign.${signSlug}`,
      'data-detail': `sign:${signSlug}`,
      tabindex: '0',
      role: 'button',
      'aria-label': `${SIGNS[i]} sign sector`
    });
    const [gx, gy] = at(i * 30 + 15, (R.sign + R.outer) / 2);
    body += tag('text', {
      x: gx, y: gy + 5, 'text-anchor': 'middle', 'font-family': FONT.glyph,
      'font-size': 14, fill: el.ink, 'pointer-events': 'none'
    }, SIGN_GLYPH[i] + '︎');
  }
  // Five-degree ticks on the inner edge of the sign band.
  let ticks = '';
  for (let d = 0; d < 360; d += 5) {
    const [x1, y1] = at(d, R.sign), [x2, y2] = at(d, R.sign - (d % 10 === 0 ? 5 : 3));
    ticks += `M${num(x1)} ${num(y1)}L${num(x2)} ${num(y2)}`;
  }
  body += tag('path', { d: ticks, stroke: C.ink3, 'stroke-width': 0.6, 'stroke-opacity': 0.6, fill: 'none', 'pointer-events': 'none' });
  body += tag('circle', { cx, cy, r: R.inner, fill: C.paper, stroke: C.rule, 'stroke-width': 1 });
  body += '</g>';

  // Houses (only when known): draw cusp lines here, and house numerals after aspects with a clean halo.
  const housesKnown = houses?.value?.cusps?.length === 12 && ascLon != null;
  let houseNumbersSvg = '';
  if (housesKnown) {
    const tsH = isTS(houses);
    body += '<g data-role="houses">';
    houses.value.cusps.forEach((c, i) => {
      const hNum = i + 1;
      const [x1, y1] = at(c, R.inner), [x2, y2] = at(c, R.sign);
      const angular = i % 3 === 0;
      body += tag('line', ctx.mark({
        x1, y1, x2, y2, stroke: C.ink3,
        'stroke-width': angular ? 1 : 0.6,
        'stroke-opacity': angular ? 0.8 : 0.45,
        'stroke-dasharray': tsH ? DASH.fine : null,
        class: 'wheel-house-cusp',
        'data-house': hNum,
        'data-fact-ref': `natal.tropical.house.${hNum}`,
        'data-detail': `house:${hNum}`
      }, { ids: [houses.id], ts: tsH }));
      const next = houses.value.cusps[(i + 1) % 12];
      const mid = c + norm(next - c) / 2;
      const [hx, hy] = at(mid, R.inner - 9);
      const hSign = houses.value.signs?.[i] || '';
      const hAria = `House ${hNum}${hSign ? ` (${hSign})` : ''}`;
      const numHaloAttrs = {
        'paint-order': 'stroke',
        stroke: C.paper,
        'stroke-width': 4.5,
        'stroke-linejoin': 'round'
      };
      if (options.bare) {
        houseNumbersSvg += tag('circle', {
          cx: hx, cy: hy, r: 12, fill: 'transparent',
          class: 'hit-target wheel-house-hit',
          'data-house': hNum,
          'data-fact-ref': `natal.tropical.house.${hNum}`,
          'data-detail': `house:${hNum}`,
          tabindex: '0',
          role: 'button',
          'aria-label': hAria
        });
        houseNumbersSvg += tag('text', {
          x: hx, y: hy + 3.5, 'text-anchor': 'middle', 'font-size': TYPE.small,
          fill: C.ink2, ...numHaloAttrs, class: 'wheel-house-num', 'data-house-num': hNum, 'pointer-events': 'none'
        }, String(hNum));
      } else {
        houseNumbersSvg += tag('text', {
          x: hx, y: hy + 3.5, 'text-anchor': 'middle', 'font-size': TYPE.small,
          fill: C.ink2, ...numHaloAttrs, class: 'wheel-house-num', 'data-house': hNum,
          'data-fact-ref': `natal.tropical.house.${hNum}`,
          'data-detail': `house:${hNum}`,
          tabindex: '0', role: 'button', 'aria-label': hAria
        }, String(hNum));
      }
    });
    body += '</g>';
  }

  // Angles.
  body += '<g data-role="angles">';
  for (const [f, label, angleId] of [[asc, 'AC', 'ascendant'], [mc, 'MC', 'midheaven']]) {
    const lon = lonOfValue(f?.value);
    if (lon == null) continue;
    const ts = isTS(f);
    const [x1, y1] = at(lon, R.inner), [x2, y2] = at(lon, R.outer);
    const [x3, y3] = at(lon + 180, R.inner), [x4, y4] = at(lon + 180, R.outer);
    const angleAria = `${BODY_LABEL[angleId]} (${label})${f.value?.sign ? ` in ${f.value.sign}` : ''}`;
    body += tag('line', ctx.mark({
      x1, y1, x2, y2, stroke: C.ink, 'stroke-width': 1.5,
      'stroke-dasharray': ts ? DASH.uncertain : null,
      class: 'wheel-angle-ray',
      'data-angle': angleId,
      'data-body-id': angleId,
      'data-fact-ref': f.id,
      'data-detail': `angle:${angleId}`
    }, { ids: [f.id], ts }));
    body += tag('line', { x1: x3, y1: y3, x2: x4, y2: y4, stroke: C.ink, 'stroke-width': 0.9, 'stroke-opacity': 0.5, 'stroke-dasharray': ts ? DASH.uncertain : null, 'pointer-events': 'none' });
    const [lx, ly] = at(lon, R.outer + 9);
    if (options.bare) {
      body += tag('circle', {
        cx: lx, cy: ly, r: 13, fill: 'transparent',
        class: 'hit-target wheel-angle-hit',
        'data-angle': angleId,
        'data-body-id': angleId,
        'data-fact-ref': f.id,
        'data-detail': `angle:${angleId}`,
        tabindex: '0',
        role: 'button',
        'aria-label': angleAria
      });
      body += tag('text', ctx.mark({
        x: lx, y: ly + 3.5, 'text-anchor': 'middle', 'font-size': TYPE.small,
        'font-weight': 700, fill: C.ink, 'pointer-events': 'none',
        'data-angle': angleId, 'data-body-id': angleId
      }, { ids: [f.id], ts, kind: 'text' }), label);
    } else {
      body += tag('text', ctx.mark({
        x: lx, y: ly + 3.5, 'text-anchor': 'middle', 'font-size': TYPE.small,
        'font-weight': 700, fill: C.ink, class: 'wheel-angle-label',
        'data-angle': angleId, 'data-body-id': angleId, 'data-fact-ref': f.id,
        'data-detail': `angle:${angleId}`, tabindex: '0', role: 'button', 'aria-label': angleAria
      }, { ids: [f.id], ts, kind: 'text' }), label);
    }
  }
  body += '</g>';

  // Planets: true longitude ticks, spread glyphs.
  const items = [];
  for (const b of BODIES) {
    const f = byId.get(`natal.tropical.${b}`);
    if (!f) continue;
    if (lonOfValue(f.value) != null) items.push({ body: b, f, lon: lonOfValue(f.value), deg: f.value.degree, exact: true });
    else if (f.value?.sign && SIGNS.includes(f.value.sign)) items.push({ body: b, f, lon: SIGNS.indexOf(f.value.sign) * 30 + 15, sign: f.value.sign, exact: false, signOnly: true });
    else {
      const signs = (f.alternatives ?? []).map((a) => a.sign).filter(Boolean);
      if (signs.length && signs.length <= 3) {
        for (const sname of signs) items.push({ body: b, f, lon: SIGNS.indexOf(sname) * 30 + 15, sign: sname, exact: false });
      }
    }
  }
  const mcLon = lonOfValue(mc?.value);
  const angleRays = [];
  if (ascLon != null) angleRays.push({ lon: ascLon, pad: 8 }, { lon: norm(ascLon + 180), pad: 7.5 });
  if (mcLon != null) angleRays.push({ lon: mcLon, pad: 8 }, { lon: norm(mcLon + 180), pad: 7.5 });
  const rawLons = items.map((it) => it.lon);
  const minSep = hasStellium(rawLons) ? 11 : 10.5;
  const disp = spreadAvoidingRays(rawLons, minSep, angleRays);
  const lonOf = (key) => {
    if (key === 'ascendant') return ascLon;
    if (key === 'midheaven') return lonOfValue(mc?.value);
    return lonOfValue(byId.get(`natal.tropical.${key}`)?.value);
  };

  // Aspects first (under the glyphs).
  const points = items.filter((it) => it.exact).map((it) => ({ key: it.body, lon: it.lon }));
  if (ascLon != null) points.push({ key: 'ascendant', lon: ascLon });
  if (lonOfValue(mc?.value) != null) points.push({ key: 'midheaven', lon: lonOfValue(mc.value) });
  const aspects = (sd.geometry?.aspects ?? computedAspects(points)).filter((a) => a.aspect !== 'conjunction' && lonOf(a.a) != null && lonOf(a.b) != null)
    .filter((a) => a.orbDeg <= (['ascendant', 'midheaven'].includes(a.a) || ['ascendant', 'midheaven'].includes(a.b) ? 3 : 6));
  body += '<g data-role="aspects">';
  for (const a of aspects) {
    const st = ASPECT_STYLE[a.aspect];
    if (!st) continue;
    const [x1, y1] = at(lonOf(a.a), R.inner - 2), [x2, y2] = at(lonOf(a.b), R.inner - 2);
    const ids = [`natal.tropical.${a.a}`, `natal.tropical.${a.b}`];
    const ts = ids.some((i) => isTS(byId.get(i)));
    const op = a.orbDeg <= 2 ? 0.8 : a.orbDeg <= 4 ? 0.55 : 0.35;
    const aspectKey = `${a.a}-${a.aspect}-${a.b}`;
    const aspectRef = `aspect.${a.a}-${a.b}.${a.aspect}`;
    const aspectAria = `${BODY_LABEL[a.a] ?? a.a} ${a.aspect} ${BODY_LABEL[a.b] ?? a.b} (${Number(a.orbDeg).toFixed(2)}° orb)`;
    body += tag('line', ctx.mark({
      x1, y1, x2, y2, stroke: st.stroke, 'stroke-width': 0.9, 'stroke-opacity': op,
      'stroke-dasharray': st.dash,
      class: 'wheel-aspect-chord',
      'data-aspect': a.aspect,
      'data-aspect-key': aspectKey,
      'data-aspect-pair': `${a.a} ${a.b}`,
      'data-body-id': `${a.a} ${a.b}`,
      'data-fact-ref': aspectRef,
      'data-detail': `aspect:${aspectKey}`,
      ...(options.bare ? { 'pointer-events': 'none' } : { tabindex: '0', role: 'button', 'aria-label': aspectAria })
    }, { ids, planet: [a.a, a.b].filter((k) => BODIES.includes(k)), ts }));
    if (options.bare) {
      body += tag('line', {
        x1, y1, x2, y2, fill: 'none', stroke: 'transparent', 'stroke-width': 12,
        class: 'hit-target wheel-aspect-hit',
        'data-aspect': a.aspect,
        'data-aspect-key': aspectKey,
        'data-aspect-pair': `${a.a} ${a.b}`,
        'data-body-id': `${a.a} ${a.b}`,
        'data-fact-ref': aspectRef,
        'data-detail': `aspect:${aspectKey}`,
        tabindex: '0',
        role: 'button',
        'aria-label': aspectAria
      });
    }
  }
  body += '</g>';

  // House numerals drawn above aspect chords with a clean background halo so lines never cut through digits.
  if (houseNumbersSvg) {
    body += `<g data-role="house-numbers">${houseNumbersSvg}</g>`;
  }

  // Transit marker for the active chapter (or explicit transits).
  const transits = [...(options.transits ?? []).filter((t) => Number.isFinite(t.longitude) && typeof t.body === 'string').map((t) => ({ body: t.body.replace(/[^a-z-]/gi, '').toLowerCase(), lon: norm(t.longitude) }))];
  const ct = chapterTransit(options.activeChapter, lonOf);
  if (ct) transits.push(ct);
  if (transits.length) {
    body += '<g data-role="transits">';
    for (const t of transits) {
      const ids = [`sky.${t.body}`, ct === t ? options.activeChapter.id : null].filter(Boolean);
      const [mx, my] = at(t.lon, R.transit);
      const [tx, ty] = at(t.lon, R.outer);
      body += tag('line', ctx.mark({ x1: tx, y1: ty, x2: mx, y2: my, stroke: C.transit, 'stroke-width': 1.25 }, { ids, transit: t.body }));
      body += tag('circle', ctx.mark({ cx: mx, cy: my, r: 10, fill: C.transitSoft, stroke: C.transit, 'stroke-width': 1.25, 'stroke-dasharray': t.approx ? DASH.fine : null }, { ids, transit: t.body }));
      body += tag('text', { x: mx, y: my + 4, 'text-anchor': 'middle', 'font-family': FONT.glyph, 'font-size': 13, fill: C.transit }, glyph(t.body));
      if (t.natal) {
        const nl = lonOf(t.natal);
        const [x1, y1] = at(t.lon, R.inner - 2), [x2, y2] = at(nl, R.inner - 2);
        body += tag('line', ctx.mark({ x1, y1, x2, y2, stroke: C.transit, 'stroke-width': 1.5, 'stroke-dasharray': DASH.transit, 'data-aspect': t.aspect }, { ids: [...ids, `natal.tropical.${t.natal}`], transit: t.body }));
        const [ix, iy] = at(t.lon, R.inner - 2);
        body += tag('circle', { cx: ix, cy: iy, r: 2.5, fill: C.transit });
      }
    }
    body += '</g>';
  }

  body += '<g data-role="planets">';
  items.forEach((it, i) => {
    const d = disp[i];
    const ts = isTS(it.f);
    const ids = [it.f.id];
    const [t1x, t1y] = at(it.lon, R.sign), [t2x, t2y] = at(it.lon, R.sign - 7);
    const [i1x, i1y] = at(it.lon, R.inner), [i2x, i2y] = at(it.lon, R.inner + 5);
    const [gx, gy] = at(d, R.planet);
    const [dx, dy] = at(d, R.degree);
    const signName = it.f.value?.sign || it.sign || '';
    const houseNum = it.f.value?.house ?? null;
    const planetAria = `${BODY_LABEL[it.body] ?? it.body}${signName ? ` in ${signName}` : ''}${it.exact && it.deg != null ? ` ${formatDegree(it.deg)}` : ''}${houseNum != null ? `, House ${houseNum}` : ''}`;
    const g = ctx.mark({
      'data-body': it.body,
      'data-body-id': it.body,
      'data-fact-ref': it.f.id,
      'data-sign': signName ? signName.toLowerCase() : null,
      'data-house': houseNum != null ? String(houseNum) : null,
      'data-detail': `planet:${it.body}`,
      tabindex: '0',
      role: 'button',
      'aria-label': planetAria,
      class: 'wheel-planet'
    }, { ids, planet: it.body, ts, kind: 'group' });
    body += `<g${Object.entries(g).filter(([, v]) => v !== null && v !== undefined && v !== false).map(([k, v]) => ` ${k}="${escSvg(v)}"`).join('')}>`;
    if (it.exact) {
      body += tag('line', { x1: t1x, y1: t1y, x2: t2x, y2: t2y, stroke: C.ink, 'stroke-width': 1.2 });
      body += tag('line', { x1: i1x, y1: i1y, x2: i2x, y2: i2y, stroke: C.ink, 'stroke-width': 1 });
    } else if (it.signOnly) {
      const s0 = SIGNS.indexOf(it.sign) * 30;
      const [a1x, a1y] = at(s0 + 1.5, R.sign - 4), [a2x, a2y] = at(s0 + 28.5, R.sign - 4);
      body += tag('path', { d: `M${num(a1x)} ${num(a1y)} A${R.sign - 4} ${R.sign - 4} 0 0 0 ${num(a2x)} ${num(a2y)}`, fill: 'none', stroke: C.ink3, 'stroke-width': 1, 'stroke-opacity': 0.5, 'data-sign-only': 'true' });
    } else {
      const s0 = SIGNS.indexOf(it.sign) * 30;
      body += tag('path', ctx.mark({ d: arcPath(s0, s0 + 30, R.degree - 8, R.sign - 1), fill: hatch(ctx, true), stroke: C.uncertain, 'stroke-width': 0.75, 'stroke-dasharray': DASH.fine }, { ids, planet: it.body, ts: true }));
    }
    const litNow = ctx.isLit(ids);
    if (litNow) body += tag('circle', { cx: gx, cy: gy, r: 11, fill: C.ochreSoft, stroke: C.ochre, 'stroke-width': 2.5 });
    else if (ts) body += tag('circle', { cx: gx, cy: gy, r: 10.5, fill: C.plate, stroke: C.uncertain, 'stroke-width': 1, 'stroke-dasharray': DASH.fine });
    if (options.bare) {
      // Generous hit target (up to r=15) clamped to half the nearest neighbor gap so tight stellium planets never steal clicks.
      let minDist = Infinity;
      for (let j = 0; j < items.length; j++) {
        if (j === i) continue;
        const [ox, oy] = at(disp[j], R.planet);
        const dist = Math.hypot(gx - ox, gy - oy);
        if (dist < minDist) minDist = dist;
      }
      const hitR = Math.max(10, Math.min(15, Math.floor((minDist / 2 - 1) * 10) / 10));
      body += tag('circle', { cx: gx, cy: gy, r: hitR, fill: 'transparent', class: 'hit-target wheel-planet-hit' });
    }
    body += tag('text', ctx.mark({ x: gx, y: gy + 5.5, 'text-anchor': 'middle', 'font-family': FONT.glyph, 'font-size': TYPE.glyph, fill: C.ink, class: 'wheel-planet-glyph' }, { ids, kind: 'text' }), glyph(it.body));
    if (it.exact) body += tag('text', { x: dx, y: dy + 3.5, 'text-anchor': 'middle', 'font-size': TYPE.small, fill: C.ink2, 'font-variant-numeric': 'tabular-nums', class: 'wheel-planet-deg' }, `${Math.min(29, Math.floor(it.deg))}°`);
    body += '</g>';
  });
  body += '</g>';

  // A quiet note in the middle when the time cannot give the angles or houses.
  if (ascLon == null || !housesKnown) {
    const reason = ascLon == null ? omissionReason(envelope, 'Rising sign') : omissionReason(envelope, 'Houses');
    const lead = ascLon == null ? 'No Ascendant or houses' : 'No houses';
    const lines = reason ? [lead + ':', ...wrap(reason + '.', 168, TYPE.small)] : [lead, 'in this envelope.'];
    if (ascLon == null) lines.push('Turned from 0° Aries.');
    body += `<g data-role="omitted-note" data-omitted="true">`;
    lines.forEach((l, i) => {
      body += tag('text', { x: cx, y: cy - (lines.length - 1) * 7 + i * 14 + 4, 'text-anchor': 'middle', 'font-size': TYPE.small, fill: C.ink3, 'font-style': 'italic' }, escSvg(l));
    });
    body += '</g>';
  }

  let y = cy + R.transit + 14;
  if (!options.bare) {
    // Table of exact positions.
    body += '<g data-role="table">';
    const tableRows = [...BODIES.map((b) => byId.get(`natal.tropical.${b}`)), asc, mc].filter(Boolean);
    for (const f of tableRows) {
      const b = bodyOf(f.id);
      const ts = isTS(f);
      const v = f.value;
      const lit2 = ctx.isLit([f.id]);
      const sign = v?.sign ?? (f.alternatives?.length ? f.alternatives.map((a) => a.sign).join(' or ') : 'needs birth time');
      const deg = v?.degree != null ? formatDegree(v.degree) : '';
      const house = v?.house != null ? `house ${v.house}` : '';
      const houseOnlyTs = isHouseOnlyTS(f);
      body += `<g data-calc-id="${escSvg(f.id)}" data-planet="${escSvg(b)}"${ts ? ' data-time-sensitive="true"' : ''}${lit2 ? ' class="is-lit"' : ''}>`;
      if (lit2) body += tag('rect', { x: 12, y: y - 1, width: W - 24, height: 19, rx: 3, fill: C.ochreSoft, stroke: C.ochre, 'stroke-width': 1.25 });
      else if (houseOnlyTs) body += tag('rect', { x: 316, y: y - 1, width: W - 328, height: 19, rx: 3, fill: hatch(ctx, true), stroke: C.uncertain, 'stroke-dasharray': DASH.fine, 'stroke-width': 0.75, 'data-ts-scope': 'house' });
      else if (ts) body += tag('rect', { x: 12, y: y - 1, width: W - 24, height: 19, rx: 3, fill: hatch(ctx, true), stroke: C.uncertain, 'stroke-dasharray': DASH.fine, 'stroke-width': 0.75, 'data-ts-scope': 'row' });
      // The angles have no glyph: a small two-letter label that ends before the name column, like a glyph does.
      body += glyph(b)
        ? tag('text', { x: 16, y: y + 13.5, 'font-family': FONT.glyph, 'font-size': 14, fill: C.ink2 }, glyph(b))
        : tag('text', { x: 16, y: y + 13.5, 'font-size': 11, 'font-weight': 600, fill: C.ink2 }, b === 'ascendant' ? 'AC' : 'MC');
      body += tag('text', { x: 42, y: y + 13.5, 'font-size': TYPE.label, fill: C.ink }, escSvg(BODY_LABEL[b] ?? f.label));
      body += tag('text', { x: 150, y: y + 13.5, 'font-size': TYPE.label, 'font-weight': 600, fill: v ? C.ink : C.ink2 }, escSvg(sign));
      body += tag('text', { x: 300, y: y + 13.5, 'text-anchor': 'end', 'font-size': TYPE.label, fill: C.ink, 'font-variant-numeric': 'tabular-nums' }, escSvg(deg));
      body += tag('text', { x: W - 16, y: y + 13.5, 'text-anchor': 'end', 'font-size': TYPE.small, fill: houseOnlyTs ? C.ink2 : C.ink3 }, escSvg(house));
      body += '</g>';
      y += 21;
    }
    body += '</g>';
  }

  const notes = [];
  if (ct) notes.push(`${BODY_LABEL[ct.body] ?? ct.body} today is drawn at the outer ring, ${ct.aspect} the birth ${BODY_LABEL[ct.natal] ?? ct.natal}; its marker sits where the aspect is exact.`);
  if (items.some((it) => it.signOnly)) {
    notes.push(envelope.uncertainty?.birthTime?.certainty === 'unknown'
      ? 'Without a birth time each body is placed in its sign, not at a degree, and no aspects are drawn.'
      : 'This envelope carries signs, not degrees (summary detail), so each body is placed in its sign and no aspects are drawn.');
  }
  notes.push(...notesFor(envelope, ['rising sign', 'houses are left out', 'birth time is unknown']).slice(0, 2));
  notes.push(...wheelAlternativesNotes(facts, asc, houses, envelope.uncertainty?.birthTime?.certainty));
  const foot = footer(y + 4, notes, { width: W, C });
  body += foot.svg;
  const height = y + 4 + foot.height + 12;
  const sun = byId.get('natal.tropical.sun');
  return frame(ctx, {
    width: W, height, body,
    title: 'Tropical zodiac wheel',
    desc: [sun?.value ? `Sun in ${sun.value.sign}.` : '', asc?.value ? `Ascendant ${asc.value.sign}.` : 'No Ascendant: the birth time cannot give it.', `${aspects.length} aspects drawn.`].join(' ').trim()
  });
}
