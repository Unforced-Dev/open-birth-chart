/**
 * Interactive Human Design Bodygraph Component.
 * Ported from open-human-design/src/bodygraph.js with Natal upgrades:
 *
 * - Zero inline `[style]` attributes (strict CSP & app-smoke.mjs clean):
 *   tooltips use `app/src/lib/tooltip.js` (CSSOM adoptedStyleSheets), reveal
 *   animation delays and cursors live in `app/src/styles/hd-interactive.css`.
 * - Canonical light + dark center colors with radial-gradient core brightening.
 * - Flanking Design (red) & Personality (ink) planet columns + Variable arrows.
 * - Candy-striped both-side half-channels & seamless Integration span paths.
 * - Honest birth-time uncertainty: hatched/dashed uncertain centers & gates.
 * - Built-in `composite` (/bond) and `transitModel` (/timing) modes.
 *
 * Geometry from hdkit (MIT) via natalengine/bodygraph-data.
 * Styles live in `app/src/styles/hd-interactive.css` (imported by `hd-view.js`
 * so this module stays directly importable in Node tests without a CSS loader).
 */

import { GATE_PATHS, CENTER_SHAPES, GATE_CIRCLE_POSITIONS } from 'natalengine/bodygraph-data';
import {
  GATES,
  CHANNELS,
  longitudeToColor,
  longitudeToTone,
  longitudeToBase
} from 'natalengine';
import { el, clear } from '../lib/dom.js';
import { showTooltip, moveTooltip, hideTooltip } from '../lib/tooltip.js';
import {
  INTEGRATION_SPAN,
  INTEGRATION_JOINED_PATHS,
  INTEGRATION_LOWER_BEND_PATHS,
  integrationSpanGates
} from '../lib/hd-integration.js';
import { pairModel } from '../lib/hd-pair.js';
import { TRANSIT_SOURCE_LABELS } from '../lib/hd-transit-graph.js';
import {
  PLANET_ORDER,
  PLANET_GLYPHS,
  PLANET_NAMES,
  PLANET_TO_SLUG,
  VARIABLE_TEXT,
  VARIABLE_COLOR_TABLE,
  COGNITION_TYPES,
  planetGlyph
} from '../lib/hd-glossary.js';

export { PLANET_ORDER, PLANET_GLYPHS, PLANET_NAMES };

let graphSequence = 0;

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}) {
  const node = typeof document.createElementNS === 'function'
    ? document.createElementNS(SVG_NS, tag)
    : document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') node.textContent = String(value);
    else if (key === 'class') node.setAttribute('class', String(value));
    else if (key === 'style') continue; // Strict CSP: never emit inline style
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  return node;
}

const CENTER_COLORS_LIGHT = Object.freeze({
  head: '#e9d56b', ajna: '#a3c46c', throat: '#c2a06b',
  g: '#e9d56b', heart: '#dd6356', spleen: '#c2a06b',
  solar: '#c2a06b', sacral: '#dd6356', root: '#c2a06b'
});

const CENTER_COLORS_DARK = Object.freeze({
  head: '#f0c040', ajna: '#5ebd6e', throat: '#c4884a',
  g: '#f0c040', heart: '#e74c3c', spleen: '#c4884a',
  solar: '#c4884a', sacral: '#e74c3c', root: '#c4884a'
});

const SHAPE_KEY_MAP = Object.freeze({
  Head: 'head', Ajna: 'ajna', Throat: 'throat',
  G: 'g', Ego: 'heart', Sacral: 'sacral',
  Spleen: 'spleen', SolarPlexus: 'solar', Root: 'root'
});

const CENTER_DISPLAY = Object.freeze({
  head: 'Head', ajna: 'Ajna', throat: 'Throat', g: 'G',
  heart: 'Heart (Ego)', spleen: 'Spleen', solar: 'Solar Plexus',
  sacral: 'Sacral', root: 'Root'
});

const CENTER_KEYS = Object.freeze(['head', 'ajna', 'throat', 'g', 'heart', 'spleen', 'solar', 'sacral', 'root']);
const CENTER_REVEAL_ORDER = Object.freeze(['Head', 'Ajna', 'Throat', 'G', 'Ego', 'Spleen', 'SolarPlexus', 'Sacral', 'Root']);

// Canonical channel lookup
const CHANNEL_BY_KEY = new Map();
const GATE_CHANNELS = {};
for (const ch of CHANNELS) {
  const key = [...ch.gates].sort((a, b) => a - b).join('-');
  CHANNEL_BY_KEY.set(key, ch);
  for (const g of ch.gates) {
    (GATE_CHANNELS[g] = GATE_CHANNELS[g] || []).push(ch);
  }
}

const ANGLE_NAME = Object.freeze({
  right: 'Right Angle',
  left: 'Left Angle',
  juxtaposition: 'Juxtaposition'
});

function resolveDark(themeOpt) {
  if (themeOpt === 'dark') return true;
  if (themeOpt === 'light') return false;
  if (typeof document !== 'undefined') {
    return document.documentElement?.getAttribute('data-theme') === 'dark';
  }
  return false;
}

function palette(dark) {
  return {
    personality: dark ? '#f5f0e8' : '#262220',
    design: dark ? '#f06050' : '#c0392b',
    inactive: dark ? '#4b453d' : '#b8b0a6',
    inactiveCircle: dark ? '#35302a' : '#eae4dc',
    inactiveCircleStroke: dark ? '#6e6559' : '#c8c0b6',
    activeCircleStroke: dark ? '#16130f' : '#ffffff',
    undefinedCenter: dark ? '#181613' : '#ffffff',
    centerStroke: dark ? '#8a8073' : '#b8afa4',
    uncertain: dark ? '#9e968a' : '#8a8378',
    uncertainBg: dark ? '#1d1b17' : '#f5f2ec',
    text: dark ? '#e8e4de' : '#1a1714',
    textInactive: dark ? '#efeae2' : '#4a443d',
    transit: 'var(--transit)',
    transitSoft: 'var(--transit-soft)',
    transitContrast: 'var(--transit-contrast)',
    whoA: dark ? '#3db5a5' : '#2a9d8f',
    whoB: dark ? '#e8927a' : '#c85a3f',
    whoBridged: dark ? '#cda64a' : '#d4a23a'
  };
}

function lighten(hex, amt) {
  if (!hex || typeof hex !== 'string' || !hex.startsWith('#') || hex.length !== 7) return hex;
  const n = parseInt(hex.slice(1), 16);
  const r = Math.min(255, ((n >> 16) & 255) + Math.round(255 * amt));
  const g = Math.min(255, ((n >> 8) & 255) + Math.round(255 * amt));
  const b = Math.min(255, (n & 255) + Math.round(255 * amt));
  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
}

function hydrateVariablePart(slot, raw, stablePart, altParts) {
  if (!raw) return null;
  const table = VARIABLE_COLOR_TABLE[slot] || {};
  const meta = table[raw.color] || {};
  const part = {
    arrow: raw.arrow,
    color: raw.color,
    tone: raw.tone,
    name: raw.name || meta.name || `Color ${raw.color}`,
    description: raw.description || meta.description || '',
    timeSensitive: !stablePart
  };
  if (slot === 'determination' && raw.tone && COGNITION_TYPES[raw.tone]) {
    part.cognition = raw.cognition || COGNITION_TYPES[raw.tone];
  }
  if (Array.isArray(altParts) && altParts.length) {
    part.alternatives = altParts;
  }
  return part;
}

/**
 * Convert a Natal `natal.calc/1` Human Design envelope (or pass through an
 * existing `natalengine` HD chart) into the normalized model consumed by both
 * `renderInteractiveBodygraph` and `renderHdDetail`.
 *
 * Pure and DOM-free.
 *
 * @param {object} chartOrEnv
 * @param {{ useCompare?: boolean }} [opts]
 */
export function envelopeToHdModel(chartOrEnv, { useCompare = false } = {}) {
  if (!chartOrEnv) return null;
  if (chartOrEnv.isNatalModel) return chartOrEnv;

  // Raw natalengine calculateHumanDesign() chart object (used by /bond, /timing and tests)
  if (chartOrEnv.contract !== 'natal.calc/1') {
    const allGates = new Set(chartOrEnv.gates?.all || []);
    if (!allGates.size) {
      for (const side of ['personality', 'design']) {
        for (const act of Object.values(chartOrEnv.gates?.[side] || {})) {
          if (act?.gate != null) allGates.add(act.gate);
        }
      }
    }
    return {
      ...chartOrEnv,
      isNatalModel: false,
      certainty: chartOrEnv.certainty || 'exact',
      omitted: chartOrEnv.omitted || [],
      factsById: new Map(),
      uncertainGates: new Map(),
      uncertainChannels: [],
      centers: {
        definedNames: chartOrEnv.centers?.definedNames || [],
        undefinedNames: chartOrEnv.centers?.undefinedNames || [],
        openNames: chartOrEnv.centers?.openNames || [],
        uncertainNames: chartOrEnv.centers?.uncertainNames || [],
        factByKey: {}
      },
      gates: {
        personality: chartOrEnv.gates?.personality || {},
        design: chartOrEnv.gates?.design || {},
        all: [...allGates].sort((a, b) => a - b)
      },
      channels: chartOrEnv.channels || []
    };
  }

  // Natal contract envelope (`natal.calc/1`)
  const d = chartOrEnv.data || {};
  const isChart = chartOrEnv.kind === 'chart' && d.system === 'hd';
  const compareActive = Boolean(useCompare && isChart && d.compare);
  const facts = compareActive
    ? (d.compare.facts || [])
    : isChart
      ? (d.facts || [])
      : (d.systems?.hd || []);
  const frameInfo = compareActive ? d.compare.frame : chartOrEnv.frames?.hd || null;
  const factsById = new Map(facts.map((f) => [f.id, f]));
  const certainty = chartOrEnv.uncertainty?.birthTime?.certainty || 'exact';
  const omitted = chartOrEnv.uncertainty?.omitted || [];

  const gates = { personality: {}, design: {}, all: [] };
  const allGateSet = new Set();
  const uncertainGates = new Map();

  const ensureUncertain = (g) => {
    if (!uncertainGates.has(g)) {
      uncertainGates.set(g, {
        sides: new Set(),
        planets: [],
        timeSensitive: false,
        maybe: false,
        candidates: []
      });
    }
    return uncertainGates.get(g);
  };

  for (const side of ['personality', 'design']) {
    for (const planet of PLANET_ORDER) {
      const slug = PLANET_TO_SLUG[planet] || planet;
      const fact = factsById.get(`natal.hd.${side}.${slug}`);
      if (!fact) continue;
      const ts = fact.sensitivity === 'timeSensitive';
      const v = fact.value;
      const alts = Array.isArray(fact.alternatives) ? fact.alternatives : [];

      if (v && typeof v === 'object' && v.gate != null) {
        const entry = {
          planet,
          gate: v.gate,
          line: v.line ?? null,
          center: v.center || GATES[v.gate]?.center || null,
          longitude: v.longitude ?? null,
          timeSensitive: ts,
          alternatives: alts,
          stable: fact.stable || null,
          fact
        };
        if (certainty === 'exact' && !ts && typeof v.longitude === 'number') {
          try {
            entry.color = longitudeToColor(v.longitude);
            entry.tone = longitudeToTone(v.longitude);
            entry.base = longitudeToBase(v.longitude);
          } catch {}
        }
        gates[side][planet] = entry;
        allGateSet.add(v.gate);
        if (ts) {
          const u = ensureUncertain(v.gate);
          u.sides.add(side);
          u.planets.push({ side, planet, fact });
          u.timeSensitive = true;
          u.candidates.push({ gate: v.gate, line: v.line }, ...alts);
        }
      } else if (fact.stable?.gate != null) {
        const g = fact.stable.gate;
        const lines = [...new Set(alts.map((a) => a?.line).filter(Boolean))].sort((a, b) => a - b);
        gates[side][planet] = {
          planet,
          gate: g,
          line: null,
          lines,
          center: GATES[g]?.center || null,
          timeSensitive: true,
          alternatives: alts,
          stable: fact.stable,
          fact
        };
        allGateSet.add(g);
        const u = ensureUncertain(g);
        u.sides.add(side);
        u.planets.push({ side, planet, fact });
        u.timeSensitive = true;
        u.candidates.push(...alts);
      } else {
        const altGates = alts.filter((a) => a && a.gate != null);
        gates[side][planet] = {
          planet,
          gate: null,
          line: null,
          timeSensitive: true,
          alternatives: altGates,
          tooMany: altGates.length > 3,
          fact
        };
        if (altGates.length > 0 && altGates.length <= 3) {
          for (const ag of altGates) {
            const u = ensureUncertain(ag.gate);
            u.sides.add(side);
            u.planets.push({ side, planet, fact });
            u.timeSensitive = true;
            u.maybe = !allGateSet.has(ag.gate);
            u.candidates.push(ag);
          }
        }
      }
    }
  }
  gates.all = [...allGateSet].sort((a, b) => a - b);

  // If a gate turned out to be confirmed by another planet, clear `maybe`.
  for (const [g, u] of uncertainGates.entries()) {
    if (allGateSet.has(g)) u.maybe = false;
  }

  // Centers
  const definedNames = [];
  const undefinedNames = [];
  const openNames = [];
  const uncertainNames = [];
  const factByKey = {};
  for (const key of CENTER_KEYS) {
    const cf = factsById.get(`natal.hd.center.${key}`);
    if (!cf) continue;
    factByKey[key] = cf;
    // An exact time reports the value at the stated time; a ±15 min flip only earns the pill's `*`
    // and the details panel's boundary note (both via factByKey), never strips the center's
    // Defined colour. Windows and unknown times stay hatched.
    if (cf.sensitivity === 'timeSensitive' && certainty !== 'exact') {
      uncertainNames.push(key);
    } else if (cf.value === 'defined') {
      definedNames.push(key);
    } else if (cf.value === 'open') {
      openNames.push(key);
    } else {
      undefinedNames.push(key);
    }
  }

  // Channels
  const channels = [];
  const uncertainChannels = [];
  for (const f of facts) {
    if (!f.id.startsWith('natal.hd.channel.')) continue;
    const suffix = f.id.slice('natal.hd.channel.'.length);
    const meta = CHANNEL_BY_KEY.get(suffix);
    const rawGates = f.value?.gates
      ? [...f.value.gates].sort((a, b) => a - b)
      : suffix.split('-').map(Number).sort((a, b) => a - b);
    const chObj = {
      ...(meta || {
        gates: rawGates,
        name: rawGates.join('–'),
        centers: f.value?.centers || [],
        theme: '',
        circuit: ''
      }),
      gates: rawGates,
      timeSensitive: f.sensitivity === 'timeSensitive',
      alternatives: f.alternatives || [],
      fact: f
    };
    if (f.value?.state === 'defined') {
      channels.push(chObj);
    } else if (f.sensitivity === 'timeSensitive') {
      uncertainChannels.push(chObj);
    }
  }

  // Summary facts
  const typeFact = factsById.get('natal.hd.type') || null;
  const authFact = factsById.get('natal.hd.authority') || null;
  const profFact = factsById.get('natal.hd.profile') || null;
  const defFact = factsById.get('natal.hd.definition') || null;
  const crossFact = factsById.get('natal.hd.cross') || null;
  const varFact = factsById.get('natal.hd.variable') || null;

  let incarnationCross = null;
  if (crossFact?.value?.gates) {
    const angle = crossFact.value.angle;
    const angleName = ANGLE_NAME[angle] || (angle ? `${angle[0].toUpperCase()}${angle.slice(1)} Angle` : '');
    const gList = crossFact.value.gates;
    const crossName = `${angleName ? `${angleName} Cross` : 'Incarnation Cross'} (${gList.join('/')})`;
    incarnationCross = {
      angle,
      angleName,
      gates: gList,
      name: crossName,
      fullName: crossName,
      timeSensitive: crossFact.sensitivity === 'timeSensitive',
      alternatives: crossFact.alternatives || [],
      fact: crossFact
    };
  } else if (crossFact) {
    incarnationCross = {
      angle: null,
      angleName: '',
      gates: crossFact.stable?.gates || [],
      name: 'Incarnation Cross',
      fullName: 'Incarnation Cross',
      timeSensitive: true,
      alternatives: crossFact.alternatives || [],
      fact: crossFact
    };
  }

  let variable = null;
  if (varFact && (varFact.value || varFact.stable)) {
    const base = varFact.value || varFact.stable || {};
    const stable = varFact.stable || {};
    const alts = Array.isArray(varFact.alternatives) ? varFact.alternatives : [];
    const slotAlts = (slot) => alts.map((a) => a?.[slot]).filter(Boolean);
    const det = hydrateVariablePart('determination', base.determination || stable.determination, varFact.sensitivity !== 'timeSensitive' ? true : stable.determination, slotAlts('determination'));
    const env = hydrateVariablePart('environment', base.environment || stable.environment, varFact.sensitivity !== 'timeSensitive' ? true : stable.environment, slotAlts('environment'));
    const pers = hydrateVariablePart('perspective', base.perspective || stable.perspective, varFact.sensitivity !== 'timeSensitive' ? true : stable.perspective, slotAlts('perspective'));
    const mot = hydrateVariablePart('motivation', base.motivation || stable.motivation, varFact.sensitivity !== 'timeSensitive' ? true : stable.motivation, slotAlts('motivation'));
    if (det || env || pers || mot) {
      variable = {
        notation: base.notation || stable.notation || null,
        determination: det,
        environment: env,
        perspective: pers,
        motivation: mot,
        timeSensitive: varFact.sensitivity === 'timeSensitive',
        alternatives: alts,
        fact: varFact
      };
    }
  }

  return {
    isNatalModel: true,
    envelope: chartOrEnv,
    useCompare: compareActive,
    frameInfo,
    certainty,
    omitted,
    facts,
    factsById,
    gates,
    uncertainGates,
    centers: {
      definedNames,
      undefinedNames,
      openNames,
      uncertainNames,
      factByKey
    },
    channels,
    uncertainChannels,
    type: {
      name: typeof typeFact?.value === 'string' ? typeFact.value : null,
      alternatives: typeFact?.alternatives || [],
      timeSensitive: typeFact?.sensitivity === 'timeSensitive',
      editorialId: typeFact?.editorialId || null,
      fact: typeFact
    },
    authority: {
      name: typeof authFact?.value === 'string' ? authFact.value : null,
      alternatives: authFact?.alternatives || [],
      timeSensitive: authFact?.sensitivity === 'timeSensitive',
      editorialId: authFact?.editorialId || null,
      fact: authFact
    },
    profile: {
      numbers: typeof profFact?.value === 'string' ? profFact.value : null,
      alternatives: profFact?.alternatives || [],
      timeSensitive: profFact?.sensitivity === 'timeSensitive',
      editorialId: profFact?.editorialId || null,
      fact: profFact
    },
    definition: typeof defFact?.value === 'string' ? defFact.value : null,
    definitionFact: defFact,
    incarnationCross,
    variable
  };
}

function formatPlanetActDisplay(entry) {
  if (!entry) return '—';
  if (entry.gate != null && entry.line != null) {
    return `${entry.gate}.${entry.line}${entry.timeSensitive ? '*' : ''}`;
  }
  if (entry.gate != null) {
    return `${entry.gate}*`;
  }
  if (entry.alternatives?.length) {
    const uniq = [...new Set(entry.alternatives.map((a) => (a?.line != null ? `${a.gate}.${a.line}` : String(a?.gate ?? ''))).filter(Boolean))];
    if (uniq.length) {
      return `${uniq.slice(0, 2).join('/')}${uniq.length > 2 ? '…' : ''}*`;
    }
  }
  return '—';
}

/**
 * Render the interactive Human Design bodygraph into `container`.
 *
 * @param {HTMLElement} container
 * @param {object} chartOrEnv - `natal.calc/1` chart envelope, `envelopeToHdModel()` result, or raw `calculateHumanDesign()` result
 * @param {object} [opts]
 * @param {boolean} [opts.compact] - mini graph: no columns, no tooltips, no animation
 * @param {boolean} [opts.planetColumns] - set false to hide columns while keeping interactivity
 * @param {boolean} [opts.animate] - top-down center reveal animation (default true unless compact)
 * @param {'light'|'dark'} [opts.theme] - explicit theme override
 * @param {boolean} [opts.useCompare] - when passing a chartEnv, render its sidereal comparison frame
 * @param {boolean} [opts.useDataDetail] - emit `data-detail` attributes for detail-panel delegation (default true)
 * @param {function} [opts.onGateClick] - (gateNum) => void
 * @param {function} [opts.onCenterClick] - (centerKey) => void
 * @param {function} [opts.onPlanetClick] - (side, planet) => void
 * @param {function} [opts.onVariableClick] - (slot) => void
 * @param {function} [opts.onHighlight] - ({ gates, centers } | null) => void
 * @param {Iterable<number>} [opts.transitGates] - gates to ring with transit overlay
 * @param {object} [opts.transitModel] - output of `buildTransitGraph()`
 * @param {object} [opts.composite] - `{ chartA, chartB, labelA, labelB, colorA?, colorB?, colorBridged?, uncertainGates?, uncertainCenters? }`
 * @returns {{ svg: SVGElement, highlightGate, highlightCenter, highlightChannel, highlightSelection, setPinned, destroy }}
 */
export function renderInteractiveBodygraph(container, chartOrEnv, opts = {}) {
  const chart = envelopeToHdModel(chartOrEnv, { useCompare: opts.useCompare }) || {
    gates: { personality: {}, design: {}, all: [] },
    uncertainGates: new Map(),
    centers: { definedNames: [], undefinedNames: [], openNames: [], uncertainNames: [] },
    channels: [],
    uncertainChannels: []
  };

  const graphId = ++graphSequence;
  const paint = (name) => `bg-${graphId}-${name}`;
  const dark = resolveDark(opts.theme);
  const interactive = !opts.compact;
  const composite = opts.composite || null;
  const transit = opts.transitModel || null;
  const showColumns = !opts.compact && opts.planetColumns !== false && !composite;
  const animate = opts.animate !== false && !opts.compact;
  const useDataDetail = opts.useDataDetail !== false;

  clear(container);
  container.classList.add('bg-root');
  container.classList.toggle('bg-compact', Boolean(opts.compact));

  const colors = palette(dark);
  const cColors = dark ? CENTER_COLORS_DARK : CENTER_COLORS_LIGHT;
  const transitColor = colors.transit;

  // Map activations by gate
  const personalityGates = new Map(); // gate -> [{ planet, line, timeSensitive }]
  const designGates = new Map();
  const addActivation = (map, planet, g) => {
    if (!g || g.gate == null) return;
    if (!map.has(g.gate)) map.set(g.gate, []);
    map.get(g.gate).push({ planet, line: g.line, timeSensitive: Boolean(g.timeSensitive) });
  };
  if (!composite) {
    for (const [planet, g] of Object.entries(chart.gates?.personality || {})) addActivation(personalityGates, planet, g);
    for (const [planet, g] of Object.entries(chart.gates?.design || {})) addActivation(designGates, planet, g);
  }

  const uncertainGates = chart.uncertainGates instanceof Map ? chart.uncertainGates : new Map();
  const uncertainCenters = new Set(
    composite?.uncertainCenters
      ? [...composite.uncertainCenters]
      : (chart.centers?.uncertainNames || [])
  );
  const compUncertainGates = new Set(composite?.uncertainGates ? [...composite.uncertainGates] : []);

  const pair = composite ? pairModel(composite.chartA, composite.chartB) : null;
  const { aGates = null, bGates = null, gateOwner = null, centerOwner = null, channelDynamic = null } = pair || {};

  const compColorA = composite?.colorA || colors.whoA;
  const compColorB = composite?.colorB || colors.whoB;
  const compColorBridged = composite?.colorBridged || colors.whoBridged;

  const activeGates = transit
    ? transit.activeGates
    : composite
      ? pair.activeGates
      : new Set([...personalityGates.keys(), ...designGates.keys()]);

  const maybeGates = new Set();
  if (!composite && !transit) {
    for (const [g, u] of uncertainGates.entries()) {
      if (u.maybe && !activeGates.has(g)) maybeGates.add(g);
    }
  }

  const renderedChannels = transit?.channels || (composite ? pair.compChannels : chart.channels || []);
  const definedChannelKeys = new Set(renderedChannels.map((ch) => [...ch.gates].sort((a, b) => a - b).join('-')));
  const uncertainChannelGateSet = new Set();
  for (const uch of chart.uncertainChannels || []) {
    for (const g of uch.gates || []) uncertainChannelGateSet.add(g);
  }

  const definedCenters = transit
    ? transit.definedCenters
    : composite
      ? pair.compCenters
      : new Set(chart.centers?.definedNames || []);
  const transitGates = transit?.transitGates || new Set(opts.transitGates || []);

  // ---------- Accessible summary ----------
  const hasSiderealBadge = Boolean(chart.useCompare && chart.frameInfo?.label && !composite && !transit);
  const chartSummary = transit
    ? `${transit.mode === 'transit-only' ? 'Transit only' : 'Birth chart plus transits'} bodygraph. Channels: ${renderedChannels.map((ch) => ch.gates.join('-')).join(', ') || 'none'}.`
    : composite
      ? `Combined Human Design bodygraph for ${composite.labelA || 'Person A'} and ${composite.labelB || 'Person B'}, colored by who carries each gate and channel.`
      : [
          'Human Design bodygraph.',
          chart.type?.name ? `Type: ${chart.type.name}.` : '',
          chart.profile?.numbers ? `Profile ${chart.profile.numbers}.` : '',
          chart.authority?.name ? `${chart.authority.name}.` : '',
          definedCenters.size
            ? `Defined centers: ${[...definedCenters].join(', ')}.`
            : uncertainCenters.size
              ? `Time-sensitive centers: ${[...uncertainCenters].join(', ')}.`
              : 'No defined centers (Reflector).',
          chart.channels?.length
            ? `Active channels: ${chart.channels.map((c) => `${c.gates.join('-')} ${c.name}`).join('; ')}.`
            : ''
        ].filter(Boolean).join(' ');

  // Tightly framed viewBox around geometry (Spleen x≈8..SolarPlexus x≈839, Head y≈16..Root y≈1296)
  // with clean halo clearance and extra bottom room only when the Sidereal badge is rendered.
  const vbX = 0;
  const vbY = 6;
  const svgW = 848;
  const svgH = hasSiderealBadge ? 1344 : 1300;
  const svg = svgEl('svg', {
    class: 'bodygraph-svg',
    viewBox: `${vbX} ${vbY} ${svgW} ${svgH}`,
    width: String(svgW),
    height: String(svgH),
    role: 'img',
    'aria-label': chartSummary,
    'data-plate': 'hd',
    'data-theme': dark ? 'dark' : 'light'
  });

  // ---------- <defs> ----------
  const defs = svgEl('defs');

  // Candy-stripe pattern for gates activated by both Personality & Design
  const pattern = svgEl('pattern', {
    id: paint('stripe-both'), width: '8', height: '8',
    patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)'
  });
  pattern.appendChild(svgEl('rect', { width: '8', height: '8', fill: colors.personality }));
  pattern.appendChild(svgEl('rect', { width: '4', height: '8', fill: colors.design }));
  defs.appendChild(pattern);

  // Diagonal hatch pattern for time-sensitive / uncertain centers & maybe gates
  const uncertainHatch = svgEl('pattern', {
    id: paint('uncertain-hatch'), width: '12', height: '12',
    patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)'
  });
  uncertainHatch.appendChild(svgEl('rect', { width: '12', height: '12', fill: colors.uncertainBg }));
  uncertainHatch.appendChild(svgEl('line', {
    x1: '0', y1: '0', x2: '0', y2: '12',
    stroke: colors.uncertain, 'stroke-width': '2.4', 'stroke-opacity': '0.55'
  }));
  defs.appendChild(uncertainHatch);

  const coreAmt = dark ? 0.08 : 0.17;
  if (!composite) {
    for (const [key, color] of Object.entries(cColors)) {
      const grad = svgEl('radialGradient', { id: paint(`cg-${key}`), cx: '0.5', cy: '0.36', r: '0.78' });
      grad.appendChild(svgEl('stop', { offset: '0', 'stop-color': lighten(color, coreAmt) }));
      grad.appendChild(svgEl('stop', { offset: '1', 'stop-color': color }));
      defs.appendChild(grad);
    }
  } else {
    const ab = svgEl('pattern', {
      id: paint('stripe-ab'), width: '8', height: '8',
      patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)'
    });
    ab.appendChild(svgEl('rect', { width: '8', height: '8', fill: compColorA }));
    ab.appendChild(svgEl('rect', { width: '4', height: '8', fill: compColorB }));
    defs.appendChild(ab);

    const radial = (id, color) => {
      const grad = svgEl('radialGradient', { id: paint(id), cx: '0.5', cy: '0.36', r: '0.78' });
      grad.appendChild(svgEl('stop', { offset: '0', 'stop-color': lighten(color, coreAmt) }));
      grad.appendChild(svgEl('stop', { offset: '1', 'stop-color': color }));
      defs.appendChild(grad);
    };
    radial('cc-a', compColorA);
    radial('cc-b', compColorB);
    radial('cc-bridged', compColorBridged);

    const both = svgEl('linearGradient', { id: paint('cc-both'), x1: '0', y1: '0', x2: '1', y2: '1' });
    both.appendChild(svgEl('stop', { offset: '0', 'stop-color': compColorA }));
    both.appendChild(svgEl('stop', { offset: '1', 'stop-color': compColorB }));
    defs.appendChild(both);
  }

  if (transit) {
    const hatch = svgEl('pattern', {
      id: paint('transit-center'), width: '10', height: '10',
      patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)'
    });
    hatch.appendChild(svgEl('rect', { width: '10', height: '10', fill: colors.transitSoft }));
    hatch.appendChild(svgEl('rect', { width: '2.5', height: '10', fill: transitColor, opacity: '0.38' }));
    defs.appendChild(hatch);
  }

  svg.appendChild(defs);

  // ---------- Fill helpers ----------
  const isGateTimeSensitive = (gateNum) => {
    if (composite) return compUncertainGates.has(gateNum);
    return Boolean(uncertainGates.get(gateNum)?.timeSensitive);
  };

  const gateFill = (gateNum) => {
    if (transit?.gateSource(gateNum) === 'transit') return transitColor;
    if (transit?.mode === 'transit-only') return colors.inactive;
    if (composite) {
      const o = gateOwner(gateNum);
      if (o === 'both') return `url(#${paint('stripe-ab')})`;
      if (o === 'a') return compColorA;
      if (o === 'b') return compColorB;
      return colors.inactive;
    }
    if (maybeGates.has(gateNum)) return `url(#${paint('uncertain-hatch')})`;
    const p = personalityGates.has(gateNum);
    const d = designGates.has(gateNum);
    if (p && d) return `url(#${paint('stripe-both')})`;
    if (p) return colors.personality;
    if (d) return colors.design;
    return colors.inactive;
  };

  const centerFill = (key, defined, isUncertain) => {
    if (isUncertain && !transit && !composite) return `url(#${paint('uncertain-hatch')})`;
    if (transit && defined && (transit.mode === 'transit-only' || !transit.natalCenters.has(key))) {
      return `url(#${paint('transit-center')})`;
    }
    if (transit?.mode === 'transit-only') return colors.undefinedCenter;
    if (composite) {
      const o = centerOwner(key);
      return o ? `url(#${paint(`cc-${o}`)})` : colors.undefinedCenter;
    }
    return defined ? `url(#${paint(`cg-${key}`)})` : colors.undefinedCenter;
  };

  // ---------- Channel paths (one per gate = half-channel) ----------
  const pathGroup = svgEl('g', { class: `bg-paths${animate ? ' bg-reveal-paths' : ''}` });
  const gatePathEls = {};
  const integrationChannels = renderedChannels
    .filter((ch) => ch.gates.every((g) => [10, 20, 34, 57].includes(g)));
  const joinedGates = new Set(integrationChannels.flatMap((ch) => ch.gates));
  const spanGates = integrationSpanGates(integrationChannels);
  const joinedPaths = joinedGates.has(34) && joinedGates.has(57) && !spanGates[0].length
    ? INTEGRATION_LOWER_BEND_PATHS
    : INTEGRATION_JOINED_PATHS;

  const spanEls = INTEGRATION_SPAN.map((d, i) => {
    const gates = spanGates[i];
    const first = gates.some((g) => (composite ? aGates.has(g) : personalityGates.has(g)));
    const second = gates.some((g) => (composite ? bGates.has(g) : designGates.has(g)));
    let fill = first && second
      ? `url(#${paint(composite ? 'stripe-ab' : 'stripe-both')})`
      : first
        ? (composite ? compColorA : colors.personality)
        : second
          ? (composite ? compColorB : colors.design)
          : colors.inactive;

    if (transit) {
      const hasTransit = gates.some((g) => transit.gateSource(g) === 'transit');
      const hasNatal = transit.mode !== 'transit-only' && gates.some((g) => transit.natalGates.has(g));
      if (hasTransit && hasNatal) {
        const mix = svgEl('pattern', {
          id: paint(`transit-span-${i}`), width: '10', height: '10',
          patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)'
        });
        mix.appendChild(svgEl('rect', { width: '10', height: '10', fill }));
        mix.appendChild(svgEl('rect', { width: '5', height: '10', fill: transitColor }));
        defs.appendChild(mix);
        fill = `url(#${paint(`transit-span-${i}`)})`;
      } else if (hasTransit) {
        fill = transitColor;
      }
    }

    const path = svgEl('path', {
      d,
      fill,
      class: 'bg-gate-path bg-integration-span',
      opacity: gates.length ? '1' : dark ? '0.84' : '0.42',
      'pointer-events': 'none'
    });
    pathGroup.appendChild(path);
    return path;
  });

  const inactiveOpacity = dark ? '0.84' : '0.42';
  for (const [gateStr, pathData] of Object.entries(GATE_PATHS)) {
    const gateNum = parseInt(gateStr, 10);
    const isActive = activeGates.has(gateNum);
    const isMaybe = maybeGates.has(gateNum);
    const tsGate = isGateTimeSensitive(gateNum) || uncertainChannelGateSet.has(gateNum);
    const pathAttrs = {
      d: joinedGates.has(gateNum) ? (joinedPaths[gateNum] || pathData) : pathData,
      fill: gateFill(gateNum),
      opacity: isActive || isMaybe ? '1' : inactiveOpacity,
      'data-gate': gateNum,
      class: 'bg-gate-path'
    };
    if (interactive && useDataDetail && !opts.onGateClick) {
      pathAttrs['data-detail'] = `gate:${gateNum}`;
    }
    if ((isActive || isMaybe) && tsGate) {
      pathAttrs['data-time-sensitive'] = 'true';
      pathAttrs.stroke = colors.uncertain;
      pathAttrs['stroke-width'] = '2.5';
      pathAttrs['stroke-dasharray'] = '8 5';
    }
    const path = svgEl('path', pathAttrs);
    gatePathEls[gateNum] = path;
    if (isActive || isMaybe) pathGroup.appendChild(path);
    else if (typeof pathGroup.prepend === 'function') pathGroup.prepend(path);
    else pathGroup.insertBefore?.(path, pathGroup.firstChild) || pathGroup.appendChild(path);
  }
  svg.appendChild(pathGroup);

  // ---------- Centers (top-to-bottom reveal order, CSS :nth-child delays) ----------
  const centerRingGroup = svgEl('g', { class: 'bg-center-rings', 'aria-hidden': 'true' });
  const centerGroup = svgEl('g', { class: 'bg-centers' });
  const centerPathEls = {};
  const centerRingEls = {};
  for (const shapeKey of CENTER_REVEAL_ORDER) {
    const shapeData = CENTER_SHAPES[shapeKey];
    const centerKey = SHAPE_KEY_MAP[shapeKey];
    if (!shapeData || !centerKey) continue;
    const defined = definedCenters.has(centerKey);
    const isUncertain = uncertainCenters.has(centerKey);
    const transitOnlyDefined = transit && defined && (transit.mode === 'transit-only' || !transit.natalCenters.has(centerKey));
    const ringPath = svgEl('path', {
      d: shapeData.path,
      fill: 'none',
      stroke: 'none',
      'data-center-ring': centerKey,
      'pointer-events': 'none',
      class: 'bg-center-ring'
    });
    centerRingEls[centerKey] = ringPath;
    centerRingGroup.appendChild(ringPath);
    const centerAttrs = {
      d: shapeData.path,
      fill: centerFill(centerKey, defined, isUncertain),
      stroke: isUncertain
        ? colors.uncertain
        : transitOnlyDefined
          ? transitColor
          : defined
            ? 'none'
            : colors.centerStroke,
      'stroke-width': isUncertain ? '3' : (!defined ? (dark ? '3' : '2.4') : '2'),
      'stroke-dasharray': isUncertain ? '10 6' : null,
      'data-center': centerKey,
      'data-defined': defined ? 'true' : 'false',
      'data-time-sensitive': isUncertain ? 'true' : null,
      class: animate ? 'bg-center bg-reveal' : 'bg-center'
    };
    if (interactive) {
      centerAttrs.tabindex = '0';
      centerAttrs.role = 'button';
      if (useDataDetail && !opts.onCenterClick) {
        centerAttrs['data-detail'] = `center:${centerKey}`;
      }
      const statusLabel = isUncertain
        ? 'varies by birth time'
        : defined
          ? 'defined'
          : 'undefined';
      centerAttrs['aria-label'] = `${CENTER_DISPLAY[centerKey] || centerKey} center, ${statusLabel}${transit ? ', ' + (transit.mode === 'overlay' && transit.natalCenters.has(centerKey) ? 'birth chart' : defined ? 'with transits' : 'selected view') : ''}`;
    }
    const path = svgEl('path', centerAttrs);
    centerPathEls[centerKey] = path;
    centerGroup.appendChild(path);
  }
  svg.appendChild(centerRingGroup);
  svg.appendChild(centerGroup);

  // ---------- Gate circles + numbers ----------
  const gateGroup = svgEl('g', { class: 'bg-gates' });
  const gateCircleEls = {};
  const inactiveCircleOpacity = dark ? '0.98' : '0.92';

  for (const [gateStr, c] of Object.entries(GATE_CIRCLE_POSITIONS)) {
    const gateNum = parseInt(gateStr, 10);
    const isActive = activeGates.has(gateNum);
    const isMaybe = maybeGates.has(gateNum);
    const tsGate = isGateTimeSensitive(gateNum);
    const fill = gateFill(gateNum);
    const r = (c.r || 12.3) + 1.3;

    const gAttrs = {
      class: 'bg-gate',
      'data-gate': gateNum,
      'data-time-sensitive': tsGate ? 'true' : null
    };
    if (interactive) {
      gAttrs.tabindex = '0';
      gAttrs.role = 'button';
      if (useDataDetail && !opts.onGateClick) {
        gAttrs['data-detail'] = `gate:${gateNum}`;
      }
      gAttrs['aria-label'] = `Gate ${gateNum}${GATES[gateNum]?.name ? ' — ' + GATES[gateNum].name : ''}${isActive ? ', active' : isMaybe ? ', possible across birth-time window' : ', inactive'}${tsGate ? ', time-sensitive' : ''}${transit ? ', ' + TRANSIT_SOURCE_LABELS[transit.gateSource(gateNum)] : ''}`;
    }
    const g = svgEl('g', gAttrs);

    if (interactive) {
      g.appendChild(svgEl('circle', {
        cx: c.cx, cy: c.cy, r: '24',
        fill: 'transparent', stroke: 'none', class: 'bg-gate-hit'
      }));
    }

    g.appendChild(svgEl('circle', {
      cx: c.cx, cy: c.cy, r,
      fill: isActive ? fill : isMaybe ? colors.undefinedCenter : colors.inactiveCircle,
      'fill-opacity': isActive || isMaybe ? '1' : inactiveCircleOpacity,
      stroke: isMaybe
        ? colors.uncertain
        : isActive
          ? colors.activeCircleStroke
          : colors.inactiveCircleStroke,
      'stroke-width': isMaybe ? '2.2' : isActive ? '1.5' : (dark ? '1.6' : '1.1'),
      'stroke-dasharray': isMaybe ? '4 3' : null,
      class: 'bg-gate-circle'
    }));

    // Time-sensitive dashed outline ring on uncertain active gates
    if (tsGate && (isActive || isMaybe)) {
      g.appendChild(svgEl('circle', {
        cx: c.cx, cy: c.cy, r: r + 3.2,
        fill: 'none', stroke: colors.uncertain, 'stroke-width': '2',
        'stroke-dasharray': '4 3', class: 'bg-uncertain-ring',
        'pointer-events': 'none'
      }));
    }

    // Transit ring
    if (transit ? transit.gateSource(gateNum) === 'both' : transitGates.has(gateNum)) {
      g.appendChild(svgEl('circle', {
        cx: c.cx, cy: c.cy, r: r + 4,
        fill: 'none', stroke: transit ? transitColor : colors.transit, 'stroke-width': '2.5',
        'stroke-dasharray': transit ? 'none' : '4 3', class: 'bg-transit-ring',
        'pointer-events': 'none'
      }));
    }

    const isStriped = !transit && (
      composite
        ? gateOwner(gateNum) === 'both'
        : (personalityGates.has(gateNum) && designGates.has(gateNum))
    );
    const litTextColor = transit?.gateSource(gateNum) === 'transit'
      ? colors.transitContrast
      : isMaybe
        ? colors.text
        : composite
          ? (dark ? '#16130f' : '#ffffff')
          : dark && personalityGates.has(gateNum) && !designGates.has(gateNum)
            ? '#16130f'
            : '#ffffff';

    g.appendChild(svgEl('text', {
      x: c.cx, y: c.cy + 4.9,
      'text-anchor': 'middle',
      'font-size': '14',
      'font-weight': isActive || isMaybe ? '700' : '600',
      'font-family': 'Inter, system-ui, sans-serif',
      class: isActive && isStriped && !(composite && dark) ? 'bg-gate-num bg-gate-num-halo' : 'bg-gate-num',
      fill: isActive || isMaybe ? litTextColor : colors.textInactive,
      'pointer-events': 'none',
      text: String(gateNum)
    }));

    gateCircleEls[gateNum] = g;
    gateGroup.appendChild(g);
  }
  svg.appendChild(gateGroup);

  // ---------- Variable Arrows flanking the Head center ----------
  const varArrowEls = {};
  if (interactive && !composite && !transit && chart.variable) {
    const varGroup = svgEl('g', { class: 'bg-variable-arrows', 'data-layer': 'variable' });
    const slots = [
      { slot: 'determination', side: 'design', x: 248, y: 58 },
      { slot: 'environment', side: 'design', x: 248, y: 118 },
      { slot: 'perspective', side: 'personality', x: 594, y: 58 },
      { slot: 'motivation', side: 'personality', x: 594, y: 118 }
    ];
    for (const s of slots) {
      const part = chart.variable[s.slot];
      if (!part || !part.arrow) continue;
      const accent = s.side === 'design' ? colors.design : colors.personality;
      const isLeft = part.arrow === 'left';
      const meta = VARIABLE_TEXT[s.slot];
      const vgAttrs = {
        class: 'bg-var-arrow',
        role: 'button',
        tabindex: '0',
        'data-variable': s.slot,
        'data-time-sensitive': part.timeSensitive ? 'true' : null,
        'aria-label': `Variable ${meta.label}: ${isLeft ? 'Left' : 'Right'} arrow, Color ${part.color} Tone ${part.tone} (${part.name})${part.timeSensitive ? ', time-sensitive' : ''}`
      };
      if (useDataDetail && !opts.onVariableClick) {
        vgAttrs['data-detail'] = `variable:${s.slot}`;
      }
      const vg = svgEl('g', vgAttrs);

      // Pill background
      vg.appendChild(svgEl('rect', {
        x: s.x - 48, y: s.y - 20, width: '96', height: '40', rx: '12',
        fill: colors.undefinedCenter,
        stroke: part.timeSensitive ? colors.uncertain : colors.centerStroke,
        'stroke-width': '2',
        'stroke-dasharray': part.timeSensitive ? '6 4' : null,
        class: 'bg-var-pill'
      }));

      // Crisp left/right vector arrow (shifted slightly toward the Head center so C# sits cleanly outside)
      const ax = s.side === 'design' ? s.x + 12 : s.x - 12;
      const arrowPath = isLeft
        ? `M${ax + 18},${s.y}H${ax - 14}M${ax - 6},${s.y - 8}L${ax - 15},${s.y}L${ax - 6},${s.y + 8}`
        : `M${ax - 18},${s.y}H${ax + 14}M${ax + 6},${s.y - 8}L${ax + 15},${s.y}L${ax + 6},${s.y + 8}`;
      vg.appendChild(svgEl('path', {
        d: arrowPath,
        fill: 'none',
        stroke: accent,
        'stroke-width': '3.5',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'pointer-events': 'none'
      }));

      // Compact Color label on outer side of pill
      vg.appendChild(svgEl('text', {
        x: s.side === 'design' ? s.x - 38 : s.x + 38,
        y: s.y + 4,
        'text-anchor': s.side === 'design' ? 'start' : 'end',
        'font-size': '12',
        'font-weight': '600',
        'font-family': 'Inter, system-ui, sans-serif',
        fill: colors.textInactive,
        'pointer-events': 'none',
        text: `C${part.color}`
      }));

      varArrowEls[s.slot] = vg;
      varGroup.appendChild(vg);
    }
    svg.appendChild(varGroup);
  }

  // ---------- Explicit Sidereal Comparison Badge inside SVG (never silently sidereal) ----------
  if (hasSiderealBadge) {
    const labelText = chart.frameInfo.offsetDeg != null
      ? `Sidereal · ${chart.frameInfo.label} (${chart.frameInfo.offsetDeg}°)`
      : `Sidereal · ${chart.frameInfo.label}`;
    const badgeG = svgEl('g', {
      class: 'bg-sidereal-badge',
      'data-role': 'svg-sidereal-badge',
      'pointer-events': 'none'
    });
    const pillW = Math.min(800, Math.max(320, labelText.length * 14 + 44));
    const pillX = (svgW - pillW) / 2;
    badgeG.appendChild(svgEl('rect', {
      x: pillX.toFixed(1),
      y: '1304',
      width: pillW.toFixed(1),
      height: '40',
      rx: '20',
      class: 'bg-sidereal-badge-bg'
    }));
    badgeG.appendChild(svgEl('text', {
      x: String(svgW / 2),
      y: '1331',
      'text-anchor': 'middle',
      class: 'bg-sidereal-badge-text',
      text: labelText
    }));
    svg.appendChild(badgeG);
  }

  // ---------- Highlight & Pin machinery ----------
  let highlighted = null;
  let pinned = null;
  const planetRowEls = [];
  const tokenOf = (sel) => (sel ? `${sel.kind}:${sel.id}` : null);

  function litFor(sel) {
    const gates = new Set();
    const centers = new Set();
    if (!sel) return { gates, centers };
    if (sel.kind === 'gate') {
      const gId = Number(sel.id);
      if (Number.isInteger(gId)) {
        gates.add(gId);
        for (const ch of GATE_CHANNELS[gId] || []) {
          const chKey = [...ch.gates].sort((a, b) => a - b).join('-');
          if (definedChannelKeys.has(chKey)) ch.gates.forEach((g) => gates.add(g));
        }
        for (const g of gates) {
          const ck = GATES[g]?.center;
          if (ck) centers.add(ck);
        }
      }
    } else if (sel.kind === 'channel') {
      const channel = CHANNEL_BY_KEY.get(String(sel.id));
      channel?.gates.forEach((g) => gates.add(g));
      channel?.centers.forEach((c) => centers.add(c));
    } else if (sel.kind === 'center') {
      centers.add(String(sel.id));
      for (const g of activeGates) {
        if (GATES[g]?.center === sel.id) gates.add(g);
      }
      for (const g of maybeGates) {
        if (GATES[g]?.center === sel.id) gates.add(g);
      }
    }
    return { gates, centers };
  }

  function renderHighlight(sel) {
    for (const node of [...Object.values(gatePathEls), ...spanEls]) node.classList.remove('bg-lit', 'bg-selected');
    for (const node of Object.values(gateCircleEls)) node.classList.remove('bg-lit', 'bg-selected');
    for (const node of Object.values(centerPathEls)) node.classList.remove('bg-lit', 'bg-selected');
    for (const node of Object.values(centerRingEls)) node.classList.remove('bg-lit', 'bg-selected');
    for (const node of Object.values(varArrowEls)) node.classList.remove('bg-lit', 'bg-selected');
    for (const row of planetRowEls) row.classList.remove('row-lit');

    if (!sel) {
      svg.classList.remove('bg-dimmed', 'has-focus');
      return { gates: [], centers: [] };
    }

    svg.classList.add('bg-dimmed', 'has-focus');

    if (sel.kind === 'variable') {
      varArrowEls[sel.id]?.classList.add('bg-lit', 'bg-selected');
      centerPathEls.head?.classList.add('bg-lit');
      return { gates: [], centers: ['head'] };
    }

    const { gates, centers } = litFor(sel);
    for (const g of gates) {
      gatePathEls[g]?.classList.add('bg-lit');
      gateCircleEls[g]?.classList.add('bg-lit');
    }
    spanEls.forEach((path, i) => {
      if (spanGates[i].some((g) => gates.has(g))) path.classList.add('bg-lit');
    });
    for (const ck of centers) centerPathEls[ck]?.classList.add('bg-lit');
    if (sel.kind === 'center') {
      centerPathEls[String(sel.id)]?.classList.add('bg-selected');
      centerRingEls[String(sel.id)]?.classList.add('bg-selected');
    } else if (sel.kind === 'gate') {
      const gId = Number(sel.id);
      gateCircleEls[gId]?.classList.add('bg-selected');
      gatePathEls[gId]?.classList.add('bg-selected');
    } else if (sel.kind === 'channel') {
      for (const g of gates) {
        gatePathEls[g]?.classList.add('bg-selected');
        gateCircleEls[g]?.classList.add('bg-selected');
      }
      for (const ck of centers) {
        centerPathEls[ck]?.classList.add('bg-selected');
        centerRingEls[ck]?.classList.add('bg-selected');
      }
    }
    for (const row of planetRowEls) {
      const gAttr = Number(row.getAttribute('data-gate'));
      if (gAttr && gates.has(gAttr)) row.classList.add('row-lit');
    }
    return { gates: [...gates], centers: [...centers] };
  }

  function applySelection(sel) {
    const tok = tokenOf(sel);
    if (highlighted === tok) return;
    highlighted = tok;
    const lit = renderHighlight(sel);
    opts.onHighlight?.(sel ? lit : null);
  }

  function highlightGate(gateNum) {
    applySelection(gateNum == null ? pinned : { kind: 'gate', id: Number(gateNum) });
  }

  function highlightCenter(centerKey) {
    applySelection(centerKey == null ? pinned : { kind: 'center', id: String(centerKey) });
  }

  function highlightChannel(channelKey) {
    applySelection(channelKey == null ? pinned : { kind: 'channel', id: String(channelKey) });
  }

  function setPinned(sel) {
    pinned = sel || null;
    highlighted = '__force__';
    applySelection(pinned);
  }

  // ---------- Tooltip content builders (Pure DOM, Zero innerHTML, Zero inline styles) ----------
  function buildGateTooltipNode(gateNum) {
    const gate = GATES[gateNum];
    const body = el('div', { className: 'bg-tt-body' },
      el('div', { className: 'bg-tt-title' }, `Gate ${gateNum}${gate?.name ? ` — ${gate.name}` : ''}`)
    );

    if (composite) {
      const o = gateOwner(gateNum);
      const who = o === 'both'
        ? `${composite.labelA || 'Person A'} + ${composite.labelB || 'Person B'}`
        : o === 'a'
          ? (composite.labelA || 'Person A')
          : o === 'b'
            ? (composite.labelB || 'Person B')
            : 'Neither of you';
      body.append(el('div', { className: 'bg-tt-acts' }, who));
      const dynLines = (GATE_CHANNELS[gateNum] || [])
        .map((ch) => {
          const d = channelDynamic(ch);
          return d ? `${d} · ${ch.name} (${ch.gates.join('–')})` : null;
        })
        .filter(Boolean);
      for (const line of dynLines) {
        body.append(el('div', { className: 'bg-tt-channel' }, line));
      }
      if (compUncertainGates.has(gateNum)) {
        body.append(el('div', { className: 'bg-tt-uncertain' }, 'Time-sensitive across birth-time window.'));
      }
      return body;
    }

    const actChips = [];
    if (transit) {
      const source = transit.gateSource(gateNum);
      if (source === 'both') {
        actChips.push(el('span', { className: 'bg-tt-source both' },
          el('span', { className: 'bg-tt-source-birth' }, 'Birth chart'),
          el('span', { className: 'bg-tt-source-plus' }, ' + '),
          el('span', { className: 'bg-tt-source-transit' }, 'transit')
        ));
      } else {
        actChips.push(el('span', { className: `bg-tt-source ${source}` }, TRANSIT_SOURCE_LABELS[source]));
      }
    }
    if (transit?.mode !== 'transit-only') {
      for (const { planet, line, timeSensitive } of (designGates.get(gateNum) || [])) {
        const lbl = line != null ? `${gateNum}.${line}${timeSensitive ? '*' : ''}` : `${gateNum}*`;
        actChips.push(el('span', { className: 'bg-tt-design' }, `${planetGlyph(planet)} ${lbl}`));
      }
      for (const { planet, line, timeSensitive } of (personalityGates.get(gateNum) || [])) {
        const lbl = line != null ? `${gateNum}.${line}${timeSensitive ? '*' : ''}` : `${gateNum}*`;
        actChips.push(el('span', { className: 'bg-tt-personality' }, `${planetGlyph(planet)} ${lbl}`));
      }
    }
    if (actChips.length) {
      body.append(el('div', { className: 'bg-tt-acts' }, ...actChips));
    }

    const channelNotes = (GATE_CHANNELS[gateNum] || [])
      .filter((ch) => definedChannelKeys.has([...ch.gates].sort((a, b) => a - b).join('-')))
      .map((ch) => `Channel of ${ch.name} (${ch.gates.join('–')})`);
    if (channelNotes.length) {
      body.append(el('div', { className: 'bg-tt-channel' }, channelNotes.join(' · ')));
    }

    const unc = uncertainGates.get(gateNum);
    if (unc?.timeSensitive) {
      body.append(el('div', { className: 'bg-tt-uncertain' },
        unc.maybe
          ? 'Possible across birth-time window (gate shifts with birth time).'
          : 'Line varies across birth-time window.'
      ));
    }
    return body;
  }

  function buildCenterTooltipNode(centerKey) {
    const dn = CENTER_DISPLAY[centerKey] || centerKey;
    const body = el('div', { className: 'bg-tt-body' },
      el('div', { className: 'bg-tt-title' }, `${dn} Center`)
    );

    if (composite) {
      const o = centerOwner(centerKey);
      const txt = o === 'both' ? 'Both of you define this'
        : o === 'a' ? `${composite.labelA || 'Person A'} defines this`
        : o === 'b' ? `${composite.labelB || 'Person B'} defines this`
        : o === 'bridged' ? 'Defined together — neither of you has it alone'
        : 'Open between you';
      body.append(el('div', { className: 'bg-tt-channel' }, txt));
      if (uncertainCenters.has(centerKey)) {
        body.append(el('div', { className: 'bg-tt-uncertain' }, 'Varies across birth-time window.'));
      }
      return body;
    }

    if (uncertainCenters.has(centerKey)) {
      body.append(el('div', { className: 'bg-tt-uncertain' },
        `Varies across birth-time window: ${dn} is defined in part of the day.`
      ));
      return body;
    }

    const defined = definedCenters.has(centerKey);
    if (transit) {
      const txt = transit.mode === 'overlay' && transit.natalCenters.has(centerKey)
        ? 'Defined in birth chart'
        : defined
          ? 'Defined by the selected transit combination'
          : 'Not defined in the selected view';
      body.append(el('div', { className: 'bg-tt-channel' }, txt));
      return body;
    }

    const count = [...activeGates].filter((g) => GATES[g]?.center === centerKey).length;
    const statusText = defined
      ? 'Defined — consistent energy you radiate'
      : 'Open — you take this energy in';
    body.append(el('div', { className: 'bg-tt-channel' },
      `${statusText}${count ? ` · ${count} active gate${count === 1 ? '' : 's'}` : ''}`
    ));
    return body;
  }

  function buildVariableTooltipNode(slot) {
    const meta = VARIABLE_TEXT[slot];
    const part = chart.variable?.[slot];
    if (!meta || !part) return null;
    const body = el('div', { className: 'bg-tt-body' },
      el('div', { className: 'bg-tt-title' }, `Variable · ${meta.label}`),
      el('div', { className: 'bg-tt-channel' },
        `${part.arrow === 'left' ? '◀ Left' : 'Right ▶'} · ${part.name} (Color ${part.color}, Tone ${part.tone})`
      )
    );
    if (part.timeSensitive) {
      body.append(el('div', { className: 'bg-tt-uncertain' }, chart?.certainty === 'exact' ? 'Near a boundary: would shift if the time were 15 min off.' : 'Varies across ±15 min birth-time window.'));
    }
    return body;
  }

  // ---------- Event wiring ----------
  const cleanups = [];
  if (interactive) {
    svg.addEventListener('pointerover', (evt) => {
      if (evt.pointerType === 'touch') return;
      const gateEl = evt.target?.closest?.('[data-gate]');
      if (gateEl && svg.contains(gateEl)) {
        const gateNum = parseInt(gateEl.getAttribute('data-gate'), 10);
        if (Number.isInteger(gateNum)) {
          highlightGate(gateNum);
          showTooltip(evt, buildGateTooltipNode(gateNum));
        }
        return;
      }
      const varEl = evt.target?.closest?.('[data-variable]');
      if (varEl && svg.contains(varEl)) {
        const slot = varEl.getAttribute('data-variable');
        applySelection({ kind: 'variable', id: slot });
        const node = buildVariableTooltipNode(slot);
        if (node) showTooltip(evt, node);
        return;
      }
      const centerEl = evt.target?.closest?.('[data-center]');
      if (centerEl && svg.contains(centerEl)) {
        const key = centerEl.getAttribute('data-center');
        highlightCenter(key);
        showTooltip(evt, buildCenterTooltipNode(key));
      }
    });

    svg.addEventListener('pointermove', (evt) => {
      if (evt.pointerType !== 'touch') moveTooltip(evt);
    });

    svg.addEventListener('pointerout', (evt) => {
      const rt = evt.relatedTarget;
      const stayingOnTarget = rt && svg.contains(rt)
        && (rt.closest?.('[data-gate]') || rt.closest?.('[data-center]') || rt.closest?.('[data-variable]'));
      if (!stayingOnTarget) {
        applySelection(pinned);
        hideTooltip();
      }
    });

    if (opts.onGateClick || opts.onCenterClick || opts.onVariableClick) {
      svg.addEventListener('click', (evt) => {
        const gateEl = evt.target?.closest?.('[data-gate]');
        if (gateEl && opts.onGateClick) {
          opts.onGateClick(parseInt(gateEl.getAttribute('data-gate'), 10));
          return;
        }
        const varEl = evt.target?.closest?.('[data-variable]');
        if (varEl && opts.onVariableClick) {
          opts.onVariableClick(varEl.getAttribute('data-variable'));
          return;
        }
        const centerEl = evt.target?.closest?.('[data-center]');
        if (centerEl && opts.onCenterClick) {
          opts.onCenterClick(centerEl.getAttribute('data-center'));
        }
      });

      svg.addEventListener('keydown', (evt) => {
        if (evt.key !== 'Enter' && evt.key !== ' ') return;
        const gateEl = evt.target?.closest?.('[data-gate]');
        if (gateEl && opts.onGateClick) {
          evt.preventDefault();
          opts.onGateClick(parseInt(gateEl.getAttribute('data-gate'), 10));
          return;
        }
        const varEl = evt.target?.closest?.('[data-variable]');
        if (varEl && opts.onVariableClick) {
          evt.preventDefault();
          opts.onVariableClick(varEl.getAttribute('data-variable'));
          return;
        }
        const centerEl = evt.target?.closest?.('[data-center]');
        if (centerEl && opts.onCenterClick) {
          evt.preventDefault();
          opts.onCenterClick(centerEl.getAttribute('data-center'));
        }
      });
    }
  }

  // ---------- Planet columns ----------
  let hasAsteriskActivation = false;

  function planetColumn(side, sideGates, dateLabel) {
    const col = el('div', { className: `bg-planets bg-planets-${side}` });
    const title = side === 'design' ? 'Design' : 'Personality';
    col.append(el('div', { className: 'bg-planets-head' }, title));
    if (dateLabel) col.append(el('div', { className: 'bg-planets-date' }, dateLabel));

    const list = el('div', { className: 'bg-planets-list' });
    for (const planet of PLANET_ORDER) {
      const g = sideGates?.[planet] || null;
      const display = formatPlanetActDisplay(g);
      if (display.includes('*')) hasAsteriskActivation = true;
      const hasAny = Boolean(g && (g.gate != null || g.alternatives?.length));
      const rowAttrs = {
        type: 'button',
        className: 'bg-planet-row',
        title: PLANET_NAMES[planet],
        'aria-label': g?.gate != null
          ? `${title} ${PLANET_NAMES[planet]}: gate ${g.gate}${g.line != null ? ` line ${g.line}` : ''}${g.timeSensitive ? ', time-sensitive' : ''}`
          : hasAny
            ? `${title} ${PLANET_NAMES[planet]}: varies across birth-time window (${display})`
            : `${title} ${PLANET_NAMES[planet]}: no activation`,
        dataset: {
          gate: g?.gate != null ? String(g.gate) : '',
          side,
          planet
        }
      };
      if (g?.timeSensitive) rowAttrs.dataset.timeSensitive = 'true';
      if (hasAny && useDataDetail && !opts.onPlanetClick && !opts.onGateClick) {
        rowAttrs.dataset.detail = `planet:${side}.${planet}`;
      }

      const row = el('button', rowAttrs,
        el('span', { className: 'bg-planet-glyph' }, planetGlyph(planet)),
        el('span', { className: 'bg-planet-act' }, display)
      );

      if (g?.gate != null) {
        row.addEventListener('pointerenter', (e) => {
          if (e.pointerType !== 'touch') highlightGate(g.gate);
        });
        row.addEventListener('pointerleave', (e) => {
          if (e.pointerType !== 'touch') highlightGate(null);
        });
      }
      if (hasAny && (opts.onPlanetClick || opts.onGateClick)) {
        row.addEventListener('click', () => {
          if (opts.onPlanetClick) opts.onPlanetClick(side, planet);
          else if (g?.gate != null && opts.onGateClick) opts.onGateClick(g.gate);
        });
      }

      planetRowEls.push(row);
      list.append(row);
    }
    col.append(list);
    return col;
  }

  if (showColumns) {
    const designDate = chart.positions?.design?.date || null;
    const persDate = chart.positions?.personality?.date || null;
    const wrap = el('div', { className: 'bg-grid' },
      planetColumn('design', chart.gates?.design, designDate),
      el('div', { className: 'bg-svg-wrap' }, svg),
      planetColumn('personality', chart.gates?.personality, persDate)
    );
    container.append(wrap);
    if (hasAsteriskActivation) {
      container.append(el('p', {
        className: 'bg-ts-footnote',
        dataset: { role: 'bg-ts-footnote' }
      }, chart?.certainty === 'exact' ? '* near a line boundary (would shift if the time were 15 min off)' : '* shifts inside birth-time window'));
    }
  } else {
    container.append(svg);
  }

  function destroy() {
    hideTooltip();
    for (const fn of cleanups.splice(0)) {
      try { fn(); } catch {}
    }
  }

  const api = {
    svg,
    highlightGate,
    highlightCenter,
    highlightChannel,
    highlightSelection: (selection) => applySelection(selection || pinned),
    setPinned,
    destroy
  };
  if (composite) Object.assign(api, { gateOwner, centerOwner, channelDynamic });
  return api;
}

export const renderBodygraph = renderInteractiveBodygraph;
export default renderInteractiveBodygraph;
