// @natal/plates: DOM-free SVG string renderers for the five plates and the Planetary Chord.
// Each takes a natal.calc/1 envelope and returns an <svg> string.
// They run unchanged in the browser, the Worker and Node, and never read the clock.

import { renderBodygraphPlate } from './bodygraph.js';
import { renderGeneKeysPlate } from './genekeys.js';
import { renderTropicalWheelPlate } from './wheel.js';
import { renderVedicPlate } from './vedic.js';
import { renderPlacesPlate } from './places.js';
import { renderChordStripSVG, PLATE_SYSTEMS, targetBody } from './chord.js';
import { systemData, checkEnvelope } from './common.js';

export { renderBodygraphPlate, CHANNELS } from './bodygraph.js';
export { renderGeneKeysPlate } from './genekeys.js';
export { renderTropicalWheelPlate, formatDegree, SIGNS } from './wheel.js';
export { renderVedicPlate, RASHI, DASHA_ORDER, DASHA_YEARS } from './vedic.js';
export { renderPlacesPlate } from './places.js';
export { renderChordStripSVG, getHighlightedCalcIds, chordTargets, describeGaps, bodyCalcIds, bodyName, targetBody, PLATE_SYSTEMS } from './chord.js';
export { svgToPngBlob, downloadPlatePng, svgSize, svgMarkup } from './png.js';
export { COLOR, ELEMENT, CENTER_FILL, FONT, TYPE, STROKE, DASH, PLATE_WIDTH, FRAME_BADGE, LIT_CSS, LIT_GLOW, escSvg } from './tokens.js';
export { systemData, GATE_WHEEL, gateLongitude, spreadAngles, glyph, GLYPH } from './common.js';
export { LAND_PATH, WORLD_BOX } from './world-110m.js';

const RENDER = {
  hd: renderBodygraphPlate, gk: renderGeneKeysPlate, tropical: renderTropicalWheelPlate,
  vedic: renderVedicPlate, places: renderPlacesPlate
};

/**
 * Render all five plates and the Chord strip.
 *
 * `source` is a profile envelope (detail 'standard' or 'full'), or an object of envelopes:
 *   { profile?, hd?, gk?, tropical?, vedic?, places?, timing? }
 * where each system key is a chart envelope for that system (detail 'full' adds aspects, Gene Keys
 * paths and the Places curves) and `timing` feeds the Vimshottari strip.
 *
 * options: shared options (highlight, activeChapter, name, showName) plus per-plate options under
 * its system key, e.g. { vedic: { style: 'north' }, hd: { frame: 'compare' }, chord: { columns: 11 } }.
 * Returns { hd, gk, tropical, vedic, places, chord }; a plate the source cannot draw is null.
 */
export function renderAllPlates(source, options = {}) {
  const isEnvelope = source && typeof source === 'object' && 'contract' in source;
  const sources = isEnvelope ? { profile: source } : { ...(source ?? {}) };
  const { hd, gk, tropical, vedic, places, chord, ...shared } = options;
  const per = { hd, gk, tropical, vedic, places };
  const out = {};
  for (const sys of PLATE_SYSTEMS) {
    const env = sources[sys] ?? sources.profile;
    if (!env || !systemData(checkEnvelope(env), sys)) { out[sys] = null; continue; }
    const o = { ...shared, ...(per[sys] ?? {}) };
    if (sys === 'vedic' && sources.timing && !o.era && !o.timing) o.timing = sources.timing;
    out[sys] = RENDER[sys](env, o);
  }
  const chordEnv = sources.chord ?? sources.profile ?? sources.hd ?? sources.tropical ?? Object.values(sources).find(Boolean);
  const sel = targetBody(shared.highlight) ?? undefined;
  out.chord = chordEnv ? renderChordStripSVG(chordEnv, { selected: sel, ...shared, ...(chord ?? {}) }) : null;
  return out;
}
