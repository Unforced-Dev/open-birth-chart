// Places plate (astrocartography): where each planet was rising (AC), setting (DC), culminating (MC)
// or at the lower meridian (IC) at the birth moment, drawn on an embedded Natural Earth 1:110m map.
// No tiles, no network. DOM-free.
//
//   renderPlacesPlate(envelope, { planet?, highlight?, cities?: [{ name, lat, lon }], idPrefix?,
//                                 name?, showName?, bare?, width?, theme? }) → '<svg…>'
//   summarizeHorizonRegions(points, { maxRegions? }) → 'Northern Europe · South America'
//   summarizeMeridianRegions(lon, { maxRegions? }) → 'Northern Europe · Eastern Europe · North Africa'
//   crossingId(crossing) → 'jupiter.asc+sun.mc@59.4'
//
// Lines come from the contract: meridians from the facts, curves from `geometry.lines` (a chart
// envelope for system "places" at detail "full"). Without a birth time the contract gives no lines
// and the plate says why; it never draws a guessed line.

import { getHighlightedCalcIds } from './chord.js';
import {
  COLOR, FONT, TYPE, DASH, PLATE_WIDTH, escSvg, num, tag, glyph, BODY_LABEL, bodyOf,
  checkEnvelope, systemData, makeContext, frame, header, footer, isTS, notesFor, isOmitted, wrap, textWidth
} from './common.js';
import { LAND_PATH } from './world-110m.js';

const BODIES = ['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto'];
// Muted, distinguishable inks per body. Never ochre (that means "lit").
const BODY_INK = Object.freeze({
  sun: '#a0522d', moon: '#5f6f86', mercury: '#6b7f3f', venus: '#a2557a', mars: '#b0413e',
  jupiter: '#3f6aa1', saturn: '#5b5048', uranus: '#2f8a8a', neptune: '#4b4fa0', pluto: '#7a4a6e'
});
const DARK_BODY_INK = Object.freeze({
  sun: '#f09a64', moon: '#afc5e0', mercury: '#b4d474', venus: '#ee9ac0', mars: '#f28783',
  jupiter: '#84b9f5', saturn: '#c8b9ac', uranus: '#6ad9d9', neptune: '#9ca0f5', pluto: '#d49ec7'
});
const MAP_THEME = Object.freeze({
  light: Object.freeze({
    ocean: '#f3f1ec',
    graticule: '#e4e0d8',
    equator: '#d8d3ca',
    landFill: '#dcd6cc',
    landStroke: '#c9c2b6'
  }),
  dark: Object.freeze({
    ocean: '#12161c',
    graticule: '#20252c',
    equator: '#2c333d',
    landFill: '#252a30',
    landStroke: '#353c45'
  })
});
const ANGLE_STYLE = Object.freeze({
  mc: { label: 'MC', dash: null, width: 1.5, kind: 'meridian' },
  ic: { label: 'IC', dash: '2 3.5', width: 1.45, kind: 'meridian' },
  asc: { label: 'AC', dash: null, width: 1.35, kind: 'horizon' },
  dsc: { label: 'DC', dash: '6 4.5', width: 1.35, kind: 'horizon' }
});
const LAT_TOP = 80, LAT_BOTTOM = -60;

// ---------------------------------------------------------------------------
// Offline Natural Earth 1:110m Landmass & Region Summaries
// ---------------------------------------------------------------------------

const LAND_REGIONS = Object.freeze([
  ['Alaska', 54, 72, -168, -130],
  ['Northern Canada', 60, 82, -130, -60],
  ['Greenland', 59, 82, -73, -11],
  ['Western North America', 24, 60, -130, -102],
  ['Central North America', 24, 60, -102, -82],
  ['Eastern North America', 24, 60, -82, -52],
  ['Central America & Caribbean', 7, 24, -118, -59],
  ['South America', -56, 13, -82, -34],
  ['Northern Europe', 54, 72, -25, 32],
  ['Western Europe', 35, 54, -11, 15],
  ['Eastern Europe', 35, 62, 15, 45],
  ['North Africa', 15, 37, -18, 37],
  ['West Africa', 4, 15, -18, 16],
  ['Central & East Africa', -12, 15, 16, 52],
  ['Southern Africa', -36, -12, 11, 51],
  ['Middle East', 12, 42, 34, 62],
  ['Siberia', 56, 78, 45, 180],
  ['Central Asia', 35, 56, 45, 88],
  ['South Asia', 5, 35, 62, 97],
  ['East Asia', 20, 56, 88, 146],
  ['Southeast Asia', -11, 20, 92, 141],
  ['Australia', -44, -10, 112, 155],
  ['New Zealand & Pacific', -48, -10, 155, 180]
]);

const OCEAN_REGIONS = Object.freeze([
  ['North Atlantic', 0, 72, -82, 0],
  ['South Atlantic', -60, 0, -70, 20],
  ['Indian Ocean', -60, 30, 20, 147],
  ['North Pacific', 0, 72, 100, 180],
  ['North Pacific', 0, 72, -180, -78],
  ['South Pacific', -60, 0, 140, 180],
  ['South Pacific', -60, 0, -180, -68]
]);

let _landPolys = null;
const _regionCache = new WeakMap();

function getLandPolygons() {
  if (_landPolys) return _landPolys;
  const polys = [];
  for (const raw of LAND_PATH.split('Z')) {
    if (!raw || raw[0] !== 'M') continue;
    const coords = [];
    let minLon = 180, maxLon = -180, minLat = 90, maxLat = -90;
    for (const tok of raw.slice(1).split('L')) {
      const sp = tok.indexOf(' ');
      if (sp < 0) continue;
      const lon = parseFloat(tok.slice(0, sp)) - 180;
      const lat = 90 - parseFloat(tok.slice(sp + 1));
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      coords.push([lon, lat]);
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    if (coords.length >= 3) {
      polys.push({ coords, minLon, minLat, maxLon, maxLat });
    }
  }
  _landPolys = polys;
  return polys;
}

function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (((yi > lat) !== (yj > lat)) &&
        (lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

function isOnLand(lat, lon) {
  if (lat < -56 || lat > 72) return false;
  for (const p of getLandPolygons()) {
    if (lon < p.minLon || lon > p.maxLon || lat < p.minLat || lat > p.maxLat) continue;
    if (pointInRing(lon, lat, p.coords)) return true;
  }
  return false;
}

function matchRegion(lat, lon, table) {
  for (let i = 0; i < table.length; i++) {
    const [name, minLat, maxLat, minLon, maxLon] = table[i];
    if (lat >= minLat && lat <= maxLat && lon >= minLon && lon <= maxLon) return name;
  }
  return null;
}

/**
 * Split a Places polyline of [lat, lon] into runs of line, with the same rule as
 * `minDistanceToCurveKm`: a step of up to 10° of longitude is line, however steep, while a
 * wider jump or an invalid point is a gap. Longitude is unwrapped along each run, so a run that
 * crosses the date line carries on past ±180° (151° … 179°, 181° …) instead of jumping across.
 */
function runs(points, minLength = 2) {
  const out = [];
  let cur = [];
  let last = null;
  for (const p of Array.isArray(points) ? points : []) {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
      out.push(cur); cur = []; last = null;
      continue;
    }
    if (last) {
      let dLon = p[1] - last[1];
      if (dLon > 180) dLon -= 360;
      if (dLon < -180) dLon += 360;
      if (Math.abs(dLon) > 10) { out.push(cur); cur = []; }
      else { cur.push([p[0], cur[cur.length - 1][1] + dLon]); last = p; continue; }
    }
    cur.push([p[0], p[1]]);
    last = p;
  }
  out.push(cur);
  return out.filter((r) => r.length >= minLength);
}

/** Fill each run of a curve so no two samples are more than `maxStepDeg` apart. */
function densifyCurve(points, maxStepDeg = 1.5) {
  const out = [];
  for (const run of runs(points, 1)) {
    out.push(run[0]);
    for (let i = 1; i < run.length; i++) {
      const [lat0, lon0] = run[i - 1], [lat1, lon1] = run[i];
      const midLatRad = ((lat0 + lat1) / 2) * (Math.PI / 180);
      const steps = Math.max(1, Math.ceil(Math.hypot(lat1 - lat0, (lon1 - lon0) * Math.cos(midLatRad)) / maxStepDeg));
      for (let k = 1; k <= steps; k++) out.push([lat0 + (lat1 - lat0) * k / steps, lon0 + (lon1 - lon0) * k / steps]);
    }
  }
  return out;
}

/**
 * Summarize the major landmasses (and primary ocean fallback) crossed by an astrocartography
 * horizon curve (`points: Array<[lat, lon]>`) using offline Natural Earth 1:110m geometry.
 * Never returns the generic placeholder "Horizon curve".
 */
export function summarizeHorizonRegions(points, { maxRegions = 3 } = {}) {
  if (!Array.isArray(points) || points.length === 0) return 'Open ocean';
  if (maxRegions === 3 && _regionCache.has(points)) return _regionCache.get(points);

  const sampled = densifyCurve(points, 1.5);
  const landStats = new Map();
  const oceanStats = new Map();

  for (let i = 0; i < sampled.length; i++) {
    const lat = sampled[i][0];
    let lon = sampled[i][1];
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    lon = ((((lon + 180) % 360) + 360) % 360) - 180;
    if (isOnLand(lat, lon)) {
      const name = matchRegion(lat, lon, LAND_REGIONS);
      if (name) {
        const cur = landStats.get(name) || { name, count: 0, latSum: 0 };
        cur.count += 1;
        cur.latSum += lat;
        landStats.set(name, cur);
      }
    } else {
      const ocean = matchRegion(lat, lon, OCEAN_REGIONS);
      if (ocean) {
        const cur = oceanStats.get(ocean) || { name: ocean, count: 0, latSum: 0 };
        cur.count += 1;
        cur.latSum += lat;
        oceanStats.set(ocean, cur);
      }
    }
  }

  const allLand = [...landStats.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const allOcean = [...oceanStats.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const chosen = allLand.filter((r) => r.count >= 3).slice(0, maxRegions);

  if (chosen.length === 0) {
    if (allLand.length > 0) chosen.push(allLand[0]);
    for (const o of allOcean) {
      if (chosen.length >= Math.min(2, maxRegions)) break;
      chosen.push(o);
    }
  } else if (chosen.length === 1 && maxRegions >= 2 && allOcean.length > 0 && allOcean[0].count >= 25) {
    chosen.push(allOcean[0]);
  }

  if (chosen.length === 0) {
    const result = 'Polar & open ocean';
    if (maxRegions === 3) _regionCache.set(points, result);
    return result;
  }

  chosen.sort((a, b) => (b.latSum / b.count) - (a.latSum / a.count));
  const result = chosen.map((r) => r.name).join(' · ');
  if (maxRegions === 3) _regionCache.set(points, result);
  return result;
}

/** Summarize the major landmasses crossed by a meridian at `lon` degrees. */
export function summarizeMeridianRegions(lon, { maxRegions = 3 } = {}) {
  if (!Number.isFinite(lon)) return 'Open ocean';
  const normLon = ((lon + 540) % 360) - 180;
  const pts = [];
  for (let lat = 70; lat >= -56; lat -= 1.5) pts.push([lat, normLon]);
  return summarizeHorizonRegions(pts, { maxRegions });
}

/** Summarize landmasses along a latitude band `lat` (for paran / crossing inspection). */
export function summarizeLatitudeRegions(lat, { maxRegions = 4 } = {}) {
  if (!Number.isFinite(lat)) return 'Open ocean';
  const pts = [];
  for (let lon = -180; lon <= 180; lon += 2) pts.push([lat, lon]);
  return summarizeHorizonRegions(pts, { maxRegions });
}

/** Stable, selector-safe crossing identifier shared across plate SVG, facts table & detail panel. */
export function crossingId(c) {
  if (!c) return '';
  const [a, b] = [String(c.a || ''), String(c.b || '')].sort();
  const latStr = Number.isFinite(c.lat) ? Number(c.lat).toFixed(1) : '0.0';
  return `${a}+${b}@${latStr}`;
}

/** `[min, max]` longitude of a list of [lat, lon]. */
function lonRange(pts) {
  let min = Infinity, max = -Infinity;
  for (const [, lon] of pts) { if (lon < min) min = lon; if (lon > max) max = lon; }
  return [min, max];
}

/**
 * Shifts (multiples of 360°) that bring each part of an unwrapped run onto the map: a run that
 * carries on past ±180° shows again from the far edge, and the map's clip trims the rest.
 * Each step is drawn straight on the map, as everywhere else on the plate. natalengine 1.8.2 puts a
 * point on ±180° itself where a line crosses, so its lines meet the edge exactly. Input with a
 * step straight over the date line (`runs` keeps steps up to 10°) is drawn through the straight
 * step, so on a steep step the drawn crossing can sit a few degrees of latitude off the true one.
 */
function worldCopies([minLon, maxLon]) {
  const out = [];
  // Copy k (shifted by -360k) is drawn when it overlaps the open map span (-180°, 180°).
  for (let k = Math.floor((minLon - 180) / 360) + 1; k <= Math.ceil((maxLon + 180) / 360) - 1; k++) out.push(k === 0 ? 0 : -360 * k);
  // A run that only lies on the edge (an MC line at exactly ±180°) still draws once.
  if (!out.length) out.push(0);
  return out.sort((a, b) => (a === 0 ? -1 : b === 0 ? 1 : b - a));
}

function selectedBody(envelope, options) {
  const want = options.planet ?? (typeof options.highlight === 'string' ? options.highlight : null);
  if (!want) return null;
  const b = String(want).replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
  if (BODIES.includes(b)) return b;
  if (b.startsWith('natal.places.')) return bodyOf(b);
  return null;
}

export function renderPlacesPlate(envelope, options = {}) {
  checkEnvelope(envelope);
  const sd = systemData(envelope, 'places');
  if (!sd) throw new RangeError('renderPlacesPlate: the envelope carries no Places facts (use a profile or a chart for system "places")');
  const lit = options.highlight ? getHighlightedCalcIds(envelope, options.highlight) : [];
  if (options.activeChapter?.id) lit.push(...getHighlightedCalcIds(envelope, options.activeChapter));
  const ctx = makeContext('places', envelope, options, lit);
  const C = ctx.C || COLOR;
  const mapC = MAP_THEME[ctx.theme] || MAP_THEME.light;
  const inks = ctx.theme === 'dark' ? DARK_BODY_INK : BODY_INK;
  const interactive = Boolean(options.bare);
  const externalLegend = Boolean(options.externalLegend);

  // A wider plate gives the map more room while text keeps its size.
  const W = Math.max(PLATE_WIDTH, Number(options.width) || PLATE_WIDTH);
  const facts = sd.facts.filter((f) => f.id.startsWith('natal.places.'));
  const focus = selectedBody(envelope, options);
  const head = header(ctx, { title: 'Places', sub: focus ? `${BODY_LABEL[focus]} lines` : 'planetary lines at the birth moment', frameInfo: null, width: W });
  let body = head.svg;
  let y = head.height + 4;

  // Map.
  const k = (W - 32) / 360;
  const mapW = 360 * k;
  const mapH = (LAT_TOP - LAT_BOTTOM) * k;
  const mx = 16, my = y;
  const X = (lon) => mx + (lon + 180) * k;
  const Y = (lat) => my + (LAT_TOP - lat) * k;
  const clip = `${ctx.idp}-map`;
  body += `<defs><clipPath id="${clip}"><rect x="${num(mx)}" y="${num(my)}" width="${num(mapW)}" height="${num(mapH)}" rx="4"/></clipPath></defs>`;
  body += `<g data-role="map" clip-path="url(#${clip})" data-map-x="${num(mx)}" data-map-y="${num(my)}" data-map-w="${num(mapW)}" data-map-h="${num(mapH)}" data-lat-top="${LAT_TOP}" data-lat-bottom="${LAT_BOTTOM}">`;
  body += tag('rect', { x: mx, y: my, width: mapW, height: mapH, fill: mapC.ocean });
  // Graticule every 30°.
  let grat = '';
  for (let lon = -150; lon <= 150; lon += 30) grat += `M${num(X(lon))} ${num(my)}V${num(my + mapH)}`;
  for (let lat = -60; lat <= 60; lat += 30) grat += `M${num(mx)} ${num(Y(lat))}H${num(mx + mapW)}`;
  body += tag('path', { d: grat, stroke: mapC.graticule, 'stroke-width': 0.6, 'vector-effect': interactive ? 'non-scaling-stroke' : null, fill: 'none' });
  body += tag('path', { d: `M${num(mx)} ${num(Y(0))}H${num(mx + mapW)}`, stroke: mapC.equator, 'stroke-width': 0.8, 'vector-effect': interactive ? 'non-scaling-stroke' : null, fill: 'none' });
  body += `<g transform="translate(${num(mx)} ${num(my - (90 - LAT_TOP) * k)}) scale(${k.toFixed(5)})">` +
    tag('path', { d: LAND_PATH, fill: mapC.landFill, stroke: mapC.landStroke, 'stroke-width': 0.25, 'stroke-linejoin': 'round', 'data-layer': 'land' }) + `</g>`;

  const empty = facts.length === 0;
  const lines = [];
  let crossingsDrawn = 0;
  let focusCrossingsDrawn = 0;
  if (!empty) {
    const geo = new Map((sd.geometry?.lines ?? []).map((l) => [l.id, l]));
    for (const f of facts) {
      const [, , b, a] = f.id.split('.');
      if (!BODIES.includes(b) || !ANGLE_STYLE[a]) continue;
      const g = geo.get(f.id);
      let pts = g?.points ?? null;
      if (!pts && f.value?.type === 'meridian' && Number.isFinite(f.value.longitude)) pts = [[LAT_BOTTOM - 5, f.value.longitude], [LAT_TOP + 5, f.value.longitude]];
      lines.push({ f, body: b, angle: a, pts, band: Array.isArray(f.value?.bandDeg) ? f.value.bandDeg : null });
    }
    // Draw quiet lines first, the focused body last.
    lines.sort((p, q) => (p.body === focus) - (q.body === focus));
    body += '<g data-role="lines">';
    for (const ln of lines) {
      if (!ln.pts) continue;
      const st = ANGLE_STYLE[ln.angle];
      const ink = inks[ln.body];
      const dim = focus && ln.body !== focus;
      const ts = isTS(ln.f);
      const segs = runs(ln.pts);
      const d = segs.flatMap((sgm) => worldCopies(lonRange(sgm)).map((shift) =>
        'M' + sgm.map(([la, lo]) => `${num(X(lo + shift))} ${num(Y(la))}`).join('L'))).join('');
      const detailKey = `line:${ln.body}-${ln.angle}`;
      const groupAttrs = {
        class: 'places-line-group',
        'data-line-id': ln.f.id,
        'data-fact-ref': ln.f.id,
        'data-body-id': ln.body,
        'data-angle-group': ln.angle,
        'data-detail': detailKey,
        ...(interactive ? {
          tabindex: '0',
          role: 'button',
          'aria-label': `${BODY_LABEL[ln.body]} ${st.label} line`
        } : {})
      };
      let inner = '';
      if (ln.band) {
        // The birth-time window as a band: the line shifted by each end of bandDeg.
        for (const sgm of segs) {
          const a = sgm.map(([la, lo]) => [la, lo + ln.band[0]]), b = sgm.map(([la, lo]) => [la, lo + ln.band[1]]).reverse();
          const ring = [...a, ...b];
          const bd = worldCopies(lonRange(ring)).map((shift) =>
            'M' + ring.map(([la, lo]) => `${num(X(lo + shift))} ${num(Y(la))}`).join('L') + 'Z').join('');
          inner += tag('path', { d: bd, fill: ink, 'fill-opacity': dim ? 0.04 : 0.1, stroke: 'none', 'data-band': 'true' });
        }
      }
      const baseOpacity = ctx.theme === 'dark' ? 0.86 : 0.76;
      const dimOpacity = ctx.theme === 'dark' ? 0.2 : 0.16;
      inner += tag('path', ctx.mark({
        d, fill: 'none', stroke: ink,
        'stroke-width': focus && !dim ? st.width + 0.6 : st.width,
        'stroke-opacity': dim ? dimOpacity : focus ? 1 : baseOpacity,
        'stroke-dasharray': st.dash ?? (ts && !ln.band ? DASH.uncertain : null),
        'stroke-linecap': 'round',
        'vector-effect': interactive ? 'non-scaling-stroke' : null,
        'data-angle': ln.angle,
        class: 'places-line-stroke'
      }, { ids: [ln.f.id], planet: ln.body, ts }));
      if (interactive) {
        inner += tag('path', {
          d, fill: 'none', stroke: 'transparent', 'stroke-width': 12,
          'stroke-linecap': 'round', 'vector-effect': 'non-scaling-stroke',
          class: 'hit-target'
        });
      }
      body += tag('g', groupAttrs, inner);
    }
    body += '</g>';

    // Transient latitude band container for crossing hover (interactive map only).
    if (interactive) {
      body += '<g data-role="lat-band" class="places-lat-band"></g>';
    }

    // Crossings: always drawn for focused body; on interactive bare plates also draw top deduplicated crossings.
    const rawCrossings = sd.geometry?.crossings ?? [];
    if (rawCrossings.length && (focus || interactive)) {
      const birthLat = envelope.subject?.birth?.lat;
      const seen = new Set();
      let list = [];
      for (const c of rawCrossings) {
        const [ab, aa] = String(c.a || '').split('.');
        const [bb, ba] = String(c.b || '').split('.');
        if (!ab || !bb || !ANGLE_STYLE[aa] || !ANGLE_STYLE[ba]) continue;
        if (focus && ab !== focus && bb !== focus) continue;
        if (!Number.isFinite(c.lat) || !Number.isFinite(c.lon) || c.lat > LAT_TOP - 8 || c.lat < LAT_BOTTOM + 4) continue;
        const cid = crossingId(c);
        if (seen.has(cid)) continue;
        seen.add(cid);
        list.push({ c, ab, aa, bb, ba, cid });
      }
      if (!focus && interactive) {
        list.sort((p, q) => {
          const ref = Number.isFinite(birthLat) ? birthLat : 0;
          return Math.abs(p.c.lat - ref) - Math.abs(q.c.lat - ref);
        });
        list = list.slice(0, 32);
      }
      if (list.length) {
        body += '<g data-role="crossings">';
        for (const item of list) {
          const { c, ab, aa, bb, ba, cid } = item;
          const ids = [`natal.places.${c.a}`, `natal.places.${c.b}`];
          const cx = X(c.lon), cy = Y(c.lat);
          const aText = `${BODY_LABEL[ab] || ab} ${ANGLE_STYLE[aa].label}`;
          const bText = `${BODY_LABEL[bb] || bb} ${ANGLE_STYLE[ba].label}`;
          const dotInner = tag('circle', ctx.mark({
            cx, cy, r: focus ? 2.6 : 2.8, fill: C.plate, stroke: C.ink, 'stroke-width': 1,
            'vector-effect': interactive ? 'non-scaling-stroke' : null,
            'data-crossing': `${c.a} ${c.b}`,
            class: 'places-crossing-circle'
          }, { ids, planet: [ab, bb] })) + (interactive
            ? tag('circle', { cx, cy, r: 10, fill: 'transparent', stroke: 'none', class: 'hit-target' })
            : '');
          body += tag('g', {
            class: 'places-crossing-dot',
            'data-crossing-id': cid,
            'data-crossing-lat': Number(c.lat).toFixed(2),
            'data-fact-ref': `crossing.${cid} natal.places.${c.a} natal.places.${c.b}`,
            'data-body-id': `${ab} ${bb}`,
            'data-detail': `crossing:${cid}`,
            ...(interactive ? {
              tabindex: '0',
              role: 'button',
              'aria-label': `Crossing of ${aText} and ${bText} at ${Math.abs(c.lat).toFixed(1)} degrees ${c.lat >= 0 ? 'north' : 'south'}`
            } : {})
          }, dotInner);
          crossingsDrawn++;
          if (focus) focusCrossingsDrawn++;
        }
        body += '</g>';
      }
    }
  }

  // With no lines, a "needs birth time" box sits across the middle of the map (drawn below).
  const emptyBox = empty ? (() => {
    const omitted = isOmitted(envelope, 'natal.places');
    const certainty = envelope.uncertainty?.birthTime?.certainty;
    const why = !omitted ? 'This envelope carries no Places lines.'
      : certainty === 'unknown'
        ? 'Places lines need a birth time. Each line moves about 1° of longitude for every 4 minutes of birth time, so with the time unknown a line could fall anywhere on the map. None are drawn.'
        : 'Places lines need a birth time within 20 minutes. Across this window each line sweeps too far to place, so none are drawn.';
    const lns = wrap(why, W - 64, TYPE.label);
    const boxH = 30 + lns.length * 16 + 10;
    const bx = 32, by = my + mapH / 2 - boxH / 2;
    return { lns, boxH, bx, by, x0: bx, x1: W - 32, y0: by, y1: by + boxH };
  })() : null;

  // Pins: the birth place (when the envelope carries it) and any cities passed in.
  // Deduplicate any pinned city that sits at the birth place (< 0.05° or matching city label within 0.5°).
  const pins = [];
  const birth = envelope.subject?.birth;
  const birthPin = (birth && Number.isFinite(birth.lat) && Number.isFinite(birth.lon))
    ? { id: 'birth', name: birth.place || 'Birth place', lat: birth.lat, lon: birth.lon, birth: true }
    : null;
  if (birthPin) pins.push(birthPin);
  const birthShort = birthPin ? birthPin.name.split(',')[0].trim().toLowerCase() : '';
  let cityIdx = 0;
  for (const c of options.cities ?? []) {
    if (c && Number.isFinite(c.lat) && Number.isFinite(c.lon)) {
      const cShort = String(c.name ?? '').split(',')[0].trim().toLowerCase();
      const sameAsBirth = birthPin && (
        (Math.abs(c.lat - birthPin.lat) < 0.05 && Math.abs(c.lon - birthPin.lon) < 0.05) ||
        (birthShort && cShort && cShort === birthShort && Math.abs(c.lat - birthPin.lat) < 0.5 && Math.abs(c.lon - birthPin.lon) < 0.5)
      );
      if (sameAsBirth) continue;
      const pid = c.id || (cityIdx === 0 ? 'checked' : `city-${cityIdx}`);
      pins.push({ id: pid, name: String(c.name ?? ''), lat: c.lat, lon: c.lon, birth: false });
      cityIdx++;
    }
  }
  body += '</g>';
  body += '<g data-role="pins">';
  // Every pin dot is an obstacle for labels, so no label sits on another city's dot.
  const placedBoxes = pins
    .filter((p) => p.lat <= LAT_TOP && p.lat >= LAT_BOTTOM)
    .map((p) => ({ x0: X(p.lon) - 4, x1: X(p.lon) + 4, y0: Y(p.lat) - 4, y1: Y(p.lat) + 4 }));
  // Labels steer clear of the empty-state box too.
  if (emptyBox) placedBoxes.push(emptyBox);
  for (const p of pins) {
    if (p.lat > LAT_TOP || p.lat < LAT_BOTTOM) continue;
    const px = X(p.lon), py = Y(p.lat);
    // A pin under the opaque "needs birth time" box can't be seen or clicked, so it takes no focus either.
    const underBox = emptyBox && px > emptyBox.x0 && px < emptyBox.x1 && py > emptyBox.y0 && py < emptyBox.y1;
    let pinInner = tag('circle', {
      cx: px, cy: py, r: p.birth ? 3.5 : 3,
      fill: p.birth ? C.ink : C.plate,
      stroke: p.birth ? C.plate : C.ink,
      'stroke-width': 1.25,
      'vector-effect': interactive ? 'non-scaling-stroke' : null,
      'data-pin': p.birth ? 'birth' : 'city'
    });
    if (interactive) {
      pinInner += tag('circle', { cx: px, cy: py, r: 12, fill: 'transparent', stroke: 'none', class: 'hit-target' });
    }
    const label = p.name.split(',')[0].slice(0, 28);
    if (label) {
      const tw = textWidth(label, TYPE.small);
      const th = TYPE.small + 2;
      // Try right-above, left-above, right-below, left-below, then further out; keep the
      // first spot that clears every label and pin dot already placed.
      const fitsRight = px < mx + mapW - tw - 10;
      const order = fitsRight ? [1, -1] : [-1, 1];
      const nearTop = (py - my) < (th + 14);
      const dyOrder = nearTop ? [14, 24, -5, -17] : [-5, 14, -17, 25];
      const candidates = [];
      for (const dy of dyOrder) for (const side of order) candidates.push({ side, dy });
      const boxFor = ({ side, dy }) => {
        const right = side > 0;
        const lx = right
          ? Math.max(mx + 6, Math.min(px + 6, mx + mapW - tw - 6))
          : Math.min(mx + mapW - 6, Math.max(px - 6, mx + tw + 6));
        const ly = Math.min(my + mapH - 6, Math.max(my + th + 4, py + dy));
        const x0 = right ? lx : lx - tw;
        return { right, lx, ly, x0, x1: x0 + tw, y0: ly - th + 3, y1: ly + 3 };
      };
      const hits = (bx) => placedBoxes.some((o) => bx.x0 < o.x1 && bx.x1 > o.x0 && bx.y0 < o.y1 && bx.y1 > o.y0);
      let pick = boxFor(candidates[0]);
      for (const c of candidates) {
        const bx = boxFor(c);
        if (!hits(bx)) { pick = bx; break; }
      }
      const { right, lx, ly } = pick;
      // A name with no spot clear of the "needs birth time" box would show through it: leave it out.
      const covered = emptyBox && pick.x0 < emptyBox.x1 && pick.x1 > emptyBox.x0 && pick.y0 < emptyBox.y1 && pick.y1 > emptyBox.y0;
      if (!covered) placedBoxes.push(pick);
      if (!covered) pinInner += tag('text', {
        x: lx, y: ly,
        'text-anchor': right ? 'start' : 'end',
        'font-size': TYPE.small, 'font-weight': 600,
        fill: C.ink, stroke: C.plate, 'stroke-width': 3,
        'paint-order': 'stroke', 'stroke-linejoin': 'round',
        'data-pin-label': p.birth ? 'birth' : 'city'
      }, escSvg(label));
    }
    body += tag('g', {
      class: 'places-pin-group',
      'data-pin-id': p.id,
      'data-detail': `city:${p.id}`,
      ...(interactive && underBox ? { 'aria-hidden': 'true' } : interactive ? {
        tabindex: '0',
        role: 'button',
        'aria-label': `${p.birth ? 'Birth place' : 'City'}: ${label || p.id}`
      } : {})
    }, pinInner);
  }
  body += '</g>';
  body += tag('rect', { x: mx, y: my, width: mapW, height: mapH, rx: 4, fill: 'none', stroke: C.rule });

  // Glyph labels at the top of each MC line (spread so they never overlap).
  if (!empty) {
    const tops = lines.filter((l) => l.angle === 'mc' && l.pts && (!focus || l.body === focus))
      .map((l) => ({ l, x: X(((l.f.value?.longitude ?? l.pts[0][1]) + 540) % 360 - 180) }))
      .sort((a, b) => a.x - b.x);
    const minSep = 13;
    for (let it = 0; it < 50; it++) {
      let moved = false;
      for (let i = 1; i < tops.length; i++) {
        const over = minSep - (tops[i].x - tops[i - 1].x);
        if (over > 0) { tops[i - 1].x -= over / 2; tops[i].x += over / 2; moved = true; }
      }
      for (const t of tops) t.x = Math.min(mx + mapW - 6, Math.max(mx + 6, t.x));
      if (!moved) break;
    }
    body += '<g data-role="labels">';
    for (const t of tops) {
      body += tag('text', ctx.mark({
        x: t.x, y: my + mapH + 15,
        'text-anchor': 'middle', 'font-family': FONT.glyph, 'font-size': 14,
        fill: inks[t.l.body],
        'data-fact-ref': t.l.f.id,
        'data-body-id': t.l.body,
        'data-detail': `line:${t.l.body}-mc`,
        ...(interactive ? {
          tabindex: '0',
          role: 'button',
          'aria-label': `${BODY_LABEL[t.l.body]} MC meridian`
        } : {})
      }, { ids: [t.l.f.id], planet: t.l.body, kind: 'text' }), glyph(t.l.body));
    }
    body += '</g>';
  }
  y = my + mapH + (empty ? 10 : externalLegend ? 24 : 36);

  const notes = [];
  if (empty) {
    // Honest empty state: say why, draw nothing.
    const { lns, boxH, bx, by } = emptyBox;
    body += `<g data-role="empty-state" data-omitted="true">` +
      tag('rect', { x: bx, y: by, width: W - 64, height: boxH, rx: 8, fill: C.plate, stroke: C.undefined, 'stroke-dasharray': DASH.uncertain }) +
      tag('text', { x: bx + 14, y: by + 22, 'font-size': TYPE.body, 'font-weight': 700, fill: C.ink }, 'needs birth time') +
      lns.map((l, i) => tag('text', { x: bx + 14, y: by + 42 + i * 16, 'font-size': TYPE.label, fill: C.ink2 }, escSvg(l))).join('') + `</g>`;
  } else {
    // Legend of line kinds (omitted only when the interactive host renders fixed HTML below the map).
    if (!externalLegend) {
      body += '<g data-role="legend">';
      let lx = 16;
      const ensureRoom = (itemW) => {
        if (lx > 16 && lx + itemW > W - 16) { lx = 16; y += 16; }
      };
      for (const a of ['mc', 'ic', 'asc', 'dsc']) {
        const st = ANGLE_STYLE[a];
        const iconW = st.kind === 'meridian' ? 12 : 22;
        const itemW = iconW + textWidth(st.label, TYPE.small);
        ensureRoom(itemW);
        if (st.kind === 'meridian') {
          body += tag('line', { x1: lx + 4, y1: y - 6, x2: lx + 4, y2: y + 6, stroke: C.ink2, 'stroke-width': st.width, 'stroke-dasharray': st.dash, 'data-legend-angle': a });
        } else {
          body += tag('path', { d: `M${num(lx)} ${num(y + 4)} Q${num(lx + 9)} ${num(y - 6)} ${num(lx + 18)} ${num(y + 4)}`, fill: 'none', stroke: C.ink2, 'stroke-width': st.width, 'stroke-dasharray': st.dash, 'stroke-linecap': 'round', 'data-legend-angle': a });
        }
        body += tag('text', { x: lx + iconW, y: y + 4, 'font-size': TYPE.small, fill: C.ink2 }, st.label);
        lx += itemW + 14;
      }
      if (focusCrossingsDrawn > 0 || (interactive && crossingsDrawn > 0)) {
        const itemW = 11 + textWidth('crossing', TYPE.small);
        ensureRoom(itemW);
        body += tag('circle', { cx: lx + 4, cy: y, r: 2.6, fill: C.plate, stroke: C.ink, 'stroke-width': 1, 'data-legend': 'crossing' });
        body += tag('text', { x: lx + 11, y: y + 4, 'font-size': TYPE.small, fill: C.ink2 }, 'crossing');
        lx += itemW + 14;
      }
      if (lines.some((l) => l.band)) {
        const itemW = 21 + textWidth('birth-time window', TYPE.small);
        ensureRoom(itemW);
        body += tag('rect', { x: lx, y: y - 5, width: 16, height: 10, fill: C.ink2, 'fill-opacity': 0.15 });
        body += tag('text', { x: lx + 21, y: y + 4, 'font-size': TYPE.small, fill: C.ink2 }, 'birth-time window');
      }
      body += '</g>';
      y += 18;
    }

    // Nearest lines to the birth place, when distances are present.
    const near = facts.filter((f) => Number.isFinite(f.value?.distanceDeg) && (!focus || bodyOf(f.id) === focus))
      .sort((a, b) => a.value.distanceDeg - b.value.distanceDeg).slice(0, focus ? 4 : 5);
    if (near.length && !options.bare) {
      body += tag('text', { x: 16, y: y + 10, 'font-size': TYPE.small, 'font-weight': 700, fill: C.ink3, 'letter-spacing': 0.5 }, 'NEAREST TO THE BIRTH PLACE');
      y += 18;
      for (const f of near) {
        const b = bodyOf(f.id), a = f.id.split('.').pop();
        const litRow = ctx.isLit([f.id]);
        body += `<g data-calc-id="${escSvg(f.id)}" data-planet="${escSvg(b)}"${isTS(f) ? ' data-time-sensitive="true"' : ''}${litRow ? ' class="is-lit"' : ''}>`;
        if (litRow) body += tag('rect', { x: 12, y: y - 1, width: W - 24, height: 19, rx: 3, fill: C.ochreSoft, stroke: C.ochre, 'stroke-width': 1.25 });
        body += tag('text', { x: 16, y: y + 13.5, 'font-family': FONT.glyph, 'font-size': 14, fill: inks[b] }, glyph(b));
        body += tag('text', { x: 34, y: y + 13.5, 'font-size': TYPE.label, fill: C.ink }, escSvg(`${BODY_LABEL[b]} ${ANGLE_STYLE[a].label}`));
        body += tag('text', { x: W - 16, y: y + 13.5, 'text-anchor': 'end', 'font-size': TYPE.label, fill: C.ink2, 'font-variant-numeric': 'tabular-nums' }, escSvg(`${f.value.distanceDeg.toFixed(1)}° away`));
        body += '</g>';
        y += 21;
      }
    }
    if (!sd.geometry?.lines?.length) notes.push('Rising and setting curves come with the full Places chart; this view draws the MC and IC meridians only.');
  }
  notes.push(...notesFor(envelope, ['places']).slice(0, 2));
  const foot = footer(y + 2, notes, { width: W, C });
  body += foot.svg;
  const height = y + 2 + foot.height + 12;
  return frame(ctx, {
    width: W, height, body,
    title: 'Places: planetary lines',
    desc: empty ? 'No lines: Places needs a birth time.' : `${lines.length} lines${focus ? `, ${BODY_LABEL[focus]} in focus` : ''}. Map: Natural Earth (public domain).`
  });
}
