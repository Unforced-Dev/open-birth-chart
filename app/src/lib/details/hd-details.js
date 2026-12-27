/**
 * Direct-on-Chart Human Design Detail Panel Renderer.
 * Ported & adapted from open-human-design/src/lib/details.js.
 *
 * Strict Natal invariants:
 * - Zero `innerHTML`, zero inline `[style]` attributes (pure CSP-safe DOM nodes).
 * - Zero Gene Keys IP leaks: ONLY `hd` and `iching` lenses (`LENSES`); NEVER
 *   imports `GENE_KEY_DESCRIPTIONS` or renders `HEXAGRAM_DESCRIPTIONS[g].name`
 *   (Wilhelm/Baynes titles). I Ching titles come from IP-clean `@natal/editorial`
 *   (`hexagram.<n>`) via async hydration.
 * - Explicit Natal birth-time uncertainty callouts whenever an inspected item
 *   is time-sensitive or has alternatives across the birth-time window.
 * - Registers `'hd'` on `detail-renderers.js` automatically on import.
 */

import {
  GATES,
  CHANNELS,
  CENTERS,
  TYPES,
  PROFILES,
  AUTHORITIES,
  CIRCUIT_GROUPS,
  GATE_DESCRIPTIONS,
  LINE_DESCRIPTIONS,
  CHANNEL_DESCRIPTIONS,
  HEXAGRAM_DESCRIPTIONS
} from 'natalengine';
import { el } from '../dom.js';
import { isCorpusLoaded, resolveEntry } from '../corpus.js';
import { registerDetailRenderer, getLens } from '../detail-renderers.js';
import {
  dpSection,
  dpText,
  dpKeynote,
  dpCallout,
  dpFacts,
  dpChips,
  dpRow,
  dpLink,
  dpCard,
  dpTags,
  dpBadge,
  threadSection
} from '../detail-panel.js';
import { envelopeToHdModel } from '../../components/hd-bodygraph.js';
import { TRANSIT_SOURCE_LABELS } from '../hd-transit-graph.js';
import {
  LINE_THEMES,
  TYPE_GUIDANCE,
  CIRCUIT_DESC,
  PLANET_ORDER,
  PLANET_NAMES,
  PLANET_TEXT,
  SIDE_TEXT,
  SUBSTRUCTURE_TEXT,
  AUTHORITY_TEXT,
  DEFINITION_TEXT,
  DEFINED_TEXT,
  VARIABLE_TEXT,
  ARROW_TEXT,
  CROSS_TEXT,
  ANGLE_TEXT,
  normalizePlanetKey,
  planetGlyph
} from '../hd-glossary.js';

export const HD_LENSES = Object.freeze([
  ['hd', 'Human Design'],
  ['iching', 'I Ching']
]);

/** Canonical channel key ("10-34") from gates in any order. */
export function channelKeyOf(gates) {
  return [...gates].map(Number).sort((a, b) => a - b).join('-');
}

/** Centers where one person conditions the other (shared with /bond). */
export function conditioningOf(comparison, nameA, nameB) {
  return (comparison?.centerDynamics || [])
    .filter((c) => /Conditions/.test(c.dynamic))
    .map((c) => ({
      ...c,
      from: c.dynamic.startsWith('A') ? nameA : nameB,
      to: c.dynamic.startsWith('A') ? nameB : nameA
    }));
}

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');
const centerName = (key) => (key === 'heart' ? 'Heart (Ego)' : key === 'solar' ? 'Solar Plexus' : (CENTERS[key]?.name || key));
const channelKey = (ch) => channelKeyOf(ch.gates);
const CHANNEL_BY_KEY = Object.fromEntries(CHANNELS.map((ch) => [channelKey(ch), ch]));
const channelsOfGate = (g) => CHANNELS.filter((ch) => ch.gates.includes(g));
const gatesOfCenter = (key) => Object.keys(GATES).map(Number).filter((g) => GATES[g].center === key).sort((a, b) => a - b);
const typeKeyByName = (name) => Object.keys(TYPES).find((k) => TYPES[k].name === name) || null;
const authorityEntryByName = (name) => Object.entries(AUTHORITIES).find(([, a]) => a.name === name) || null;

const TYPE_EDITORIAL_SLUG = Object.freeze({
  manifestor: 'manifestor',
  generator: 'generator',
  manifestingGenerator: 'manifesting-generator',
  projector: 'projector',
  reflector: 'reflector'
});

const AUTHORITY_CENTER = Object.freeze({
  'Emotional Authority': 'solar',
  'Sacral Authority': 'sacral',
  'Splenic Authority': 'spleen',
  'Ego/Heart Authority': 'heart',
  'Self-Projected Authority': 'g'
});

const sideName = (side) => (side === 'design' ? 'Design' : 'Personality');
const planetId = (side, planet) => `${side}.${planet}`;

/** With a recorded exact time, a "time-sensitive" value only sits near a boundary. */
const NEAR_EXACT = 'only if the recorded birth time were 15 minutes off';

function gateLabel(g) {
  return `Gate ${g}${GATES[g]?.name ? ` · ${GATES[g].name}` : ''}`;
}

function gateLink(g, { active = false, className = '' } = {}) {
  return dpLink('gate', String(g), gateLabel(g), { active, className });
}

function channelLink(ch, { active = false, className = '' } = {}) {
  return dpLink('channel', channelKey(ch), ch.name, {
    sub: ch.gates.join('–'),
    active,
    className
  });
}

function channelRowButton(ch, { active = false, badge = null, badgeVariant = '', note = null, className = '' } = {}) {
  const cls = ['dlink', 'dp-channel-row', active ? 'on' : '', className].filter(Boolean).join(' ');
  return el('button', {
    type: 'button',
    className: cls,
    dataset: { detail: `channel:${channelKey(ch)}` }
  },
    el('span', { className: 'dp-channel-main' },
      el('span', {}, ch.name),
      el('span', { className: 'dl-sub' }, ch.gates.join('–'))
    ),
    badge ? dpBadge(badge, badgeVariant) : (note ? el('span', { className: 'dp-channel-meta' }, note) : null)
  );
}

function centerLink(key, { active = false, className = '' } = {}) {
  const btn = dpLink('center', key, centerName(key), { active, className });
  btn.dataset.center = key;
  return btn;
}

function circuitLink(c) {
  if (!c) return null;
  return dpLink('circuit', c, `${cap(c)} circuit`, { className: `circuit-link ${c}` });
}

function actLabel(a) {
  const gl = a.line != null ? `${a.gate}.${a.line}` : `${a.gate}*`;
  return `${planetGlyph(a.planet)} ${sideName(a.side)} ${PLANET_NAMES[a.planet]} · ${gl}${a.timeSensitive && a.line != null ? '*' : ''}`;
}

function actLink(a) {
  return dpLink('planet', planetId(a.side, a.planet), actLabel(a), {
    className: `act-${a.side}`
  });
}

/** All activations of gate `g` in a normalized chart model. */
function activationsOf(chart, g) {
  const out = [];
  for (const side of ['design', 'personality']) {
    for (const planet of PLANET_ORDER) {
      const a = chart?.gates?.[side]?.[planet];
      if (a?.gate === g) out.push({ side, planet, ...a });
    }
  }
  return out;
}

/** Transit helpers (when ctx.transit is passed from /timing). */
const transitOnly = (transit) => transit?.model?.mode === 'transit-only';
const transitActsOf = (transit, g) => (transit?.activations
  ? PLANET_ORDER
      .filter((p) => transit.activations[p]?.gate === g)
      .map((p) => ({ planet: p, ...transit.activations[p] }))
  : []);
const inTransitView = (transit, ch) => Boolean(transit?.model?.channels?.some((c) => channelKey(c) === channelKey(ch)));

function transitChip(a) {
  return el('span', { className: 'dp-chip act-transit' },
    `${planetGlyph(a.planet)} Transit ${PLANET_NAMES[a.planet]} · ${a.gate}.${a.line}`
  );
}

function sourceBadge(source) {
  return el('span', { className: `transit-source-badge ${source}` }, TRANSIT_SOURCE_LABELS[source] || source);
}

function transitViewNote(transit) {
  return el('p', { className: 'dp-note' }, transitOnly(transit)
    ? 'Transit only: the planets at the selected time, without your birth chart.'
    : 'Birth chart + transits. Transit additions are temporary and do not change your birth chart.'
  );
}

function transitCenterStatus(transit, key) {
  const { model } = transit;
  if (!transitOnly(transit) && model.natalCenters.has(key)) return { cls: 'defined', label: 'Defined in birth chart' };
  if (model.definedCenters.has(key)) return { cls: 'transit-defined', label: transitOnly(transit) ? 'Defined by transits' : 'Defined with transits' };
  return { cls: 'undefined', label: 'Not defined in this view' };
}

function centerStatusOf(chart, key) {
  if (chart?.centers?.uncertainNames?.includes(key)) return 'uncertain';
  if (chart?.centers?.definedNames?.includes(key)) return 'defined';
  if (chart?.centers?.undefinedNames?.includes(key)) return 'undefined';
  return 'open';
}

function hexagramGlyph(g) {
  if (!Number.isInteger(g) || g < 1 || g > 64) return '';
  return String.fromCodePoint(0x4DC0 + g - 1);
}

function lensSwitch(activeLens) {
  return el('div', { className: 'lens-switch', role: 'group', 'aria-label': 'Reading tradition' },
    ...HD_LENSES.map(([k, label]) => el('button', {
      type: 'button',
      className: k === activeLens ? 'active' : null,
      'aria-pressed': String(k === activeLens),
      dataset: { lens: k }
    }, label))
  );
}

function buildLensBody(g, activeLines, activeLens) {
  const wrap = el('div', { className: 'dp-lens' });
  if (activeLens === 'iching') {
    const hx = HEXAGRAM_DESCRIPTIONS[g];
    const glyph = hexagramGlyph(g);
    // Strict IP hygiene: NEVER print HEXAGRAM_DESCRIPTIONS[g].name (Wilhelm/Baynes).
    // Use IP-clean @natal/editorial headline if corpus is already loaded, else plain "Hexagram N".
    const editorialEntry = isCorpusLoaded() ? resolveEntry(`hexagram.${g}`)?.entry : null;
    const headingText = editorialEntry?.headline || `Hexagram ${g}`;
    wrap.append(
      el('div', { className: 'dp-keynote' },
        glyph ? el('span', { className: 'dp-hexagram-glyph', 'aria-hidden': 'true' }, glyph) : null,
        headingText
      )
    );
    if (editorialEntry?.tension) {
      wrap.append(dpText(editorialEntry.tension));
    } else {
      wrap.append(dpText(`Classical I Ching Hexagram ${g}. Human Design maps its 64 gates directly onto the 64 hexagrams and their six lines.`));
    }
    if (hx?.lines) {
      for (const l of activeLines) {
        if (hx.lines[l]) {
          wrap.append(dpCard(`Line ${l}`, dpText(hx.lines[l])));
        }
      }
    }
    wrap.append(el('p', { className: 'dp-note' },
      'The I Ching hexagram this gate draws its structure from.'
    ));
    return wrap;
  }

  const desc = GATE_DESCRIPTIONS[g];
  if (desc?.keynote) wrap.append(dpKeynote(desc.keynote));
  if (desc?.description) wrap.append(dpText(desc.description));
  return wrap;
}

function lineChips(g, activeLines = []) {
  return el('div', { className: 'dp-line-list' },
    ...[1, 2, 3, 4, 5, 6].map((l) => {
      const ld = LINE_DESCRIPTIONS[g]?.[l];
      return dpLink('line', `${g}.${l}`, `${l}.`, {
        sub: ld?.keynote || null,
        className: 'line-chip',
        active: activeLines.includes(l)
      });
    })
  );
}

function normalizeChartCtx(ctx) {
  if (!ctx) return { chart: null, transit: null };
  const chart = ctx.chart
    ? envelopeToHdModel(ctx.chart, { useCompare: ctx.useCompare })
    : ctx.chartEnv
      ? envelopeToHdModel(ctx.chartEnv, { useCompare: ctx.useCompare })
      : null;
  // `thread` is passed only by a chart page (not Timing, Connections or Team), so only there do
  // panels show "The same position, elsewhere".
  return { chart, transit: ctx.transit || null, thread: ctx.transit ? null : (ctx.thread || null) };
}

/** A natal fact's own editorial id, only when the fact holds across the birth-time window. */
function heldEditorialId(chart, factId) {
  const f = chart?.factsById?.get?.(factId);
  return f?.editorialId && f.sensitivity !== 'timeSensitive' ? f.editorialId : null;
}

/**
 * The Thread for a gate: when one birth-moment planet holds it, that planet's Thread; when
 * several do, a link to each, since a gate is not one position. With no birth-moment holder,
 * the same for its Design planets.
 */
function gateThread(acts, thread) {
  if (!thread) return null;
  // Birth-moment planets first; a gate held only at the Design moment follows its Design planets.
  const birth = acts.filter((a) => a.side === 'personality');
  const holders = birth.length ? birth : acts.filter((a) => a.side === 'design');
  if (holders.length === 1) return threadSection(thread({ scope: 'hd', kind: 'planet', id: planetId(holders[0].side, holders[0].planet) }));
  if (holders.length > 1) {
    return dpSection('The same position, elsewhere',
      dpText(`Several ${birth.length ? 'birth-moment' : 'Design'} planets hold this gate. Open one to follow it through the other systems.`, 'dp-soft'),
      dpChips(...holders.map(actLink))
    );
  }
  return null;
}

// ==========================================================================
// Individual Kind Renderers
// ==========================================================================

function renderGate(rawId, { chart, transit, thread }) {
  const g = Number(rawId);
  const gate = GATES[g];
  if (!gate) return null;

  const activeLens = getLens();
  const only = transitOnly(transit);
  const acts = only || !chart ? [] : activationsOf(chart, g);
  const skyActs = transitActsOf(transit, g);
  const activeLines = [...new Set([...acts, ...skyActs].map((a) => a.line).filter((l) => l != null))].sort((a, b) => a - b);
  const definedKeys = new Set((chart?.channels || []).map(channelKey));
  const uncertainChannelKeys = new Set((chart?.uncertainChannels || []).map(channelKey));
  const active = new Set(chart?.gates?.all || []);
  const unc = chart?.uncertainGates instanceof Map ? chart.uncertainGates.get(g) : null;

  const sections = [];

  if (transit) {
    sections.push(dpTags(sourceBadge(transit.model.gateSource(g))));
    sections.push(transitViewNote(transit));
  }

  if (unc?.timeSensitive) {
    const candText = unc.candidates?.length
      ? [...new Set(unc.candidates.map((c) => (c?.line != null ? `${c.gate}.${c.line}` : `Gate ${c?.gate}`)).filter(Boolean))].join(', ')
      : null;
    sections.push(dpCallout(
      unc.maybe
        ? `Varies across your birth-time window: Gate ${g} is active in part of the window${candText ? ` (candidates: ${candText})` : ''}.`
        : chart?.certainty === 'exact'
          ? `Near a line boundary: the line in Gate ${g} would shift ${NEAR_EXACT}${candText ? ` (${candText})` : ''}.`
          : `Time-sensitive activation: the line in Gate ${g} shifts across your birth-time window${candText ? ` (${candText})` : ''}.`,
      { uncertain: true }
    ));
  }

  if (!transit) {
    sections.push(dpSection('In your chart', acts.length
      ? dpChips(...acts.map(actLink))
      : el('p', { className: 'dp-muted' },
          unc?.maybe
            ? 'Possible across your birth-time window, depending on exact birth time.'
            : 'Not active in this chart — you meet this energy through other people and transits.'
        )
    ));
  } else {
    if (!only) {
      sections.push(dpSection('Birth activations', acts.length
        ? dpChips(...acts.map(actLink))
        : el('p', { className: 'dp-muted' }, 'Not active in your birth chart.')
      ));
    }
    sections.push(dpSection('Transit activations', skyActs.length
      ? dpChips(...skyActs.map(transitChip))
      : el('p', { className: 'dp-muted' }, 'Not activated by the transits at the selected time.')
    ));
  }

  sections.push(lensSwitch(activeLens));
  sections.push(buildLensBody(g, activeLines, activeLens));

  if (activeLens === 'hd' && activeLines.length) {
    for (const l of activeLines) {
      const ld = LINE_DESCRIPTIONS[g]?.[l];
      if (ld) {
        sections.push(dpCard(`Line ${l} · ${ld.keynote}`, dpText(ld.description), {
          detail: `line:${g}.${l}`
        }));
      }
    }
  }

  sections.push(dpSection('Lines of this gate', lineChips(g, activeLines)));

  const channelRows = channelsOfGate(g).map((ch) => {
    const key = channelKey(ch);
    const other = ch.gates.find((x) => x !== g);
    const viewOn = transit ? inTransitView(transit, ch) : definedKeys.has(key);
    const isUncCh = !transit && uncertainChannelKeys.has(key);
    let badge = null;
    let badgeVariant = '';
    let note = null;
    if (transit && viewOn) {
      badge = TRANSIT_SOURCE_LABELS[transit.model.channelSource(ch)];
      badgeVariant = 'defined';
    } else if (only) {
      note = 'Not complete';
    } else if (definedKeys.has(key)) {
      badge = 'Defined';
      badgeVariant = 'defined';
    } else if (isUncCh) {
      badge = 'Varies by time';
      badgeVariant = 'uncertain';
    } else if (active.has(g) && !active.has(other)) {
      note = `Hanging → Gate ${other}`;
    } else if (active.has(other) && !active.has(g)) {
      note = `Other half: Gate ${other}`;
    } else {
      note = 'Not active';
    }
    return channelRowButton(ch, { active: viewOn, badge, badgeVariant, note });
  });
  if (channelRows.length) {
    sections.push(dpSection('Channels', el('div', { className: 'dp-channel-list' }, ...channelRows)));
  }

  const cStatus = transit
    ? transitCenterStatus(transit, gate.center).label
    : centerStatusOf(chart, gate.center) === 'uncertain'
      ? 'Varies by birth time in your chart'
      : `${cap(centerStatusOf(chart, gate.center))} in your chart`;
  sections.push(dpSection('Center', dpRow(centerLink(gate.center), cStatus)));

  if (GATE_DESCRIPTIONS[g]?.harmonic) {
    sections.push(dpSection('Harmonic gate', dpChips(gateLink(GATE_DESCRIPTIONS[g].harmonic))));
  }
  if (!transit) sections.push(gateThread(acts, thread));

  return {
    label: `Gate ${g}`,
    title: gate.name,
    pin: { kind: 'gate', id: g },
    editorialIds: [`hexagram.${g}`],
    sections
  };
}

function renderLine(rawId, { chart, transit }) {
  const [g, l] = String(rawId).split('.').map(Number);
  const ld = LINE_DESCRIPTIONS[g]?.[l];
  if (!GATES[g] || !ld) return null;

  const here = chart && !transitOnly(transit)
    ? activationsOf(chart, g).filter((a) => a.line === l)
    : [];
  const possibleHere = chart && !transitOnly(transit)
    ? activationsOf(chart, g).filter((a) => a.line == null && a.lines?.includes(l))
    : [];
  const sky = transitActsOf(transit, g).filter((a) => a.line === l);
  const theme = LINE_THEMES[l];

  const sections = [dpText(ld.description)];

  if (here.length) {
    sections.push(dpSection('In your chart', dpChips(...here.map(actLink))));
  } else if (possibleHere.length) {
    sections.push(dpCallout(
      `Possible line across your birth-time window for ${possibleHere.map((a) => `${sideName(a.side)} ${PLANET_NAMES[a.planet]}`).join(', ')}.`,
      { uncertain: true }
    ));
  }
  if (sky.length) {
    sections.push(dpSection('Transit activations', dpChips(...sky.map(transitChip))));
  }

  if (theme) {
    sections.push(dpSection(`Line ${l} in general`,
      dpRow(dpLink('linetheme', String(l), `${l} · ${theme.name}`)),
      dpText(theme.text, 'dp-text dp-soft')
    ));
  }

  sections.push(dpSection('Gate', dpChips(gateLink(g))));
  const chartActiveLines = chart ? activationsOf(chart, g).map((a) => a.line).filter((x) => x != null) : [];
  sections.push(dpSection('Other lines of this gate', lineChips(g, chartActiveLines)));

  return {
    label: `Gate ${g} · Line ${l}`,
    title: ld.keynote,
    pin: { kind: 'gate', id: g },
    sections
  };
}

function renderLineTheme(rawId) {
  const n = Number(rawId);
  const t = LINE_THEMES[n];
  if (!t) return null;
  return {
    label: `Line ${n}`,
    title: t.name,
    pin: null,
    sections: [
      dpText(t.text),
      el('p', { className: 'dp-note' },
        'Every gate has six lines. The line number gives a gate its particular flavor; the same six themes run through all 64 gates and through every profile.'
      )
    ]
  };
}

function renderChannel(rawId, { chart, transit }) {
  const parts = String(rawId).split(/[-–]/).map(Number).filter(Number.isFinite);
  const key = parts.length === 2 ? channelKeyOf(parts) : String(rawId);
  const ch = CHANNEL_BY_KEY[key];
  if (!ch) return null;

  const desc = CHANNEL_DESCRIPTIONS[key];
  const defined = Boolean(chart?.channels?.some((c) => channelKey(c) === key));
  const uncertainCh = (chart?.uncertainChannels || []).find((c) => channelKey(c) === key) || null;
  const active = new Set(chart?.gates?.all || []);
  const have = ch.gates.filter((g) => active.has(g));
  const only = transitOnly(transit);
  const viewOn = transit && inTransitView(transit, ch);
  const viewSource = viewOn && transit.model.channelSource(ch);

  const sections = [dpKeynote(ch.theme)];

  if (transit) {
    sections.push(dpTags(sourceBadge(viewOn ? viewSource : 'inactive')));
    sections.push(transitViewNote(transit));
  }

  if (!only) {
    if (uncertainCh) {
      sections.push(dpCallout(
        'Varies across your birth-time window: this channel is defined in part of the day depending on the exact birth time.',
        { uncertain: true }
      ));
    } else {
      const status = defined
        ? 'Defined in your chart — a consistent part of who you are.'
        : have.length === 1
          ? `You carry Gate ${have[0]}, one half of this channel. You feel the other half through people and transits with Gate ${ch.gates.find((g) => g !== have[0])}.`
          : 'Not active in your chart — you meet it in others.';
      sections.push(dpCallout(status, { active: defined }));
    }
  }

  if (transit) {
    if (!viewOn) {
      sections.push(dpCallout(
        `A full channel needs both gates. At least one is inactive ${only ? 'in the sky' : 'in your chart and the sky'} at the selected time.`
      ));
    } else if (viewSource !== 'natal') {
      sections.push(dpCallout(
        only
          ? 'Both gates are active in the sky at the selected time, so the channel is complete.'
          : `The transits complete this channel${have.length ? ' through your chart' : ''} at the selected time, so you live its energy for a while.`,
        { active: true }
      ));
    }
  }

  if (desc?.description) sections.push(dpText(desc.description));
  if (defined && !only && desc?.whenDefined) sections.push(dpText(desc.whenDefined, 'dp-text dp-soft'));

  const gateRows = ch.gates.map((g) => {
    const isOn = transit ? transit.model.activeGates.has(g) : active.has(g);
    const note = transit
      ? TRANSIT_SOURCE_LABELS[transit.model.gateSource(g)]
      : active.has(g)
        ? 'active'
        : (chart?.uncertainGates?.get?.(g)?.maybe ? 'varies by birth time' : 'open');
    return dpRow(gateLink(g, { active: isOn }), note);
  });
  sections.push(dpSection('Gates', ...gateRows));
  sections.push(dpSection('Connects', dpChips(...ch.centers.map((c) => centerLink(c)))));
  if (ch.circuit) sections.push(dpSection('Circuit', dpChips(circuitLink(ch.circuit))));

  // The channel note only when this chart defines the channel at every time in the window.
  const channelFact = !transit ? chart?.factsById?.get?.(`natal.hd.channel.${key}`) : null;
  const channelNote = channelFact?.value?.state === 'defined' ? heldEditorialId(chart, channelFact.id) : null;
  return {
    label: `Channel ${ch.gates.join('–')}`,
    title: `Channel of ${ch.name}`,
    pin: { kind: 'channel', id: key },
    editorialIds: channelNote ? [channelNote] : [],
    sections
  };
}

function renderCenter(key, { chart, transit }) {
  const c = CENTERS[key];
  if (!c) return null;

  const only = transitOnly(transit);
  const view = transit && transitCenterStatus(transit, key);
  const status = only ? (view.cls === 'undefined' ? 'undefined' : 'defined') : centerStatusOf(chart, key);
  const isUncertain = status === 'uncertain';
  const meaning = status === 'defined'
    ? (c.definedMeaning || c.pressure)
    : status === 'open'
      ? c.openMeaning
      : c.undefinedMeaning;

  const active = transit ? transit.model.activeGates : new Set(chart?.gates?.all || []);
  const channelsOn = new Set((transit ? transit.model.channels : chart?.channels || []).map(channelKey));
  const uncertainChannelKeys = new Set((chart?.uncertainChannels || []).map(channelKey));
  const touching = CHANNELS.filter((ch) => ch.centers?.includes(key));

  const sections = [];
  const statusBadgeCls = view ? view.cls : status;
  const statusBadgeLabel = view
    ? view.label
    : isUncertain
      ? 'Varies by birth time'
      : cap(status);

  sections.push(dpTags(
    el('span', { className: `center-status ${statusBadgeCls}` }, statusBadgeLabel),
    c.biological ? el('span', { className: 'dp-tag' }, c.biological) : null,
    c.motor ? el('span', { className: 'dp-tag' }, 'Motor') : null
  ));

  if (transit) sections.push(transitViewNote(transit));

  if (isUncertain && !transit) {
    const cf = chart?.centers?.factByKey?.[key];
    const alts = Array.isArray(cf?.alternatives) && cf.alternatives.length
      ? cf.alternatives.map((a) => (a === 'not defined' ? 'undefined' : a)).join(' or ')
      : 'defined or undefined';
    sections.push(dpCallout(
      `Varies across your birth-time window: the ${centerName(key)} center can be ${alts} depending on the exact time of birth.`,
      { uncertain: true }
    ));
  }

  const boundaryFact = chart?.centers?.factByKey?.[key];
  if (!isUncertain && !transit && boundaryFact?.sensitivity === 'timeSensitive') {
    // Exact time: shown as at the stated time, but 15 minutes either way would change it.
    sections.push(dpCallout(
      `Near a boundary: within 15 minutes of the stated birth time, the ${centerName(key)} center would be ${
        (Array.isArray(boundaryFact.alternatives) && boundaryFact.alternatives.length
          ? boundaryFact.alternatives.map((a) => (a === 'not defined' ? 'undefined' : a)).join(' or ')
          : status === 'defined' ? 'undefined' : 'defined')
      }.`,
      { uncertain: true }
    ));
  }

  if (view?.cls === 'transit-defined') {
    sections.push(dpCallout(
      only
        ? 'A complete transit channel defines this center at the selected time.'
        : `${cap(status)} in your chart, but the transits at the selected time define it. For now you feel its consistent energy: ${(c.definedMeaning || c.pressure || '').replace(/\.$/, '')}.`,
      { active: true }
    ));
  }

  if (meaning) sections.push(dpText(meaning));
  if (isUncertain && c.definedMeaning) {
    sections.push(dpText(`If defined: ${c.definedMeaning}`, 'dp-text dp-soft'));
  }

  if (!only && status !== 'defined' && c.notSelfQuestion) {
    sections.push(el('p', { className: 'center-notself' }, c.notSelfQuestion));
  }
  if (!only && DEFINED_TEXT[status]) {
    sections.push(dpText(DEFINED_TEXT[status], 'dp-text dp-soft'));
  }

  const gateChips = gatesOfCenter(key).map((g) => {
    const isAct = active.has(g);
    const isMaybe = Boolean(!isAct && chart?.uncertainGates?.get?.(g)?.maybe);
    const isTs = Boolean(chart?.uncertainGates?.get?.(g)?.timeSensitive);
    const cls = [
      'gate-chip',
      isAct ? (transit?.model?.gateSource(g) === 'transit' ? 'transit-active' : 'active') : '',
      isMaybe || isTs ? 'uncertain' : ''
    ].filter(Boolean).join(' ');
    return el('button', {
      type: 'button',
      className: cls,
      'aria-label': `Gate ${g} ${GATES[g]?.name || ''}${isAct ? ', active' : isMaybe ? ', varies by birth time' : ''}`,
      dataset: { gate: String(g), detail: `gate:${g}` }
    }, String(g));
  });
  sections.push(dpSection('Gates here', el('div', { className: 'gate-chip-row' }, ...gateChips)));

  if (touching.length) {
    const chRows = touching.map((ch) => {
      const k = channelKey(ch);
      const on = channelsOn.has(k);
      const uncCh = !transit && uncertainChannelKeys.has(k);
      const badge = on
        ? (transit ? TRANSIT_SOURCE_LABELS[transit.model.channelSource(ch)] : 'Defined')
        : uncCh
          ? 'Varies by time'
          : null;
      const badgeVariant = on ? 'defined' : uncCh ? 'uncertain' : '';
      return channelRowButton(ch, { active: on, badge, badgeVariant });
    });
    sections.push(dpSection('Channels through here', el('div', { className: 'dp-channel-list' }, ...chRows)));
  }

  const cName = centerName(key);
  // The center note (defined or undefined) is left out when the state varies by birth time,
  // so a candidate chart never states a definite center.
  const centerNote = !transit ? heldEditorialId(chart, `natal.hd.center.${key}`) : null;
  return {
    label: cName.endsWith('Center') ? cName : `${cName} Center`,
    title: c.theme || c.name,
    pin: { kind: 'center', id: key },
    editorialIds: centerNote ? [centerNote] : [],
    sections
  };
}

function renderPlanet(rawId, { chart, thread }) {
  const [side, rawPlanet] = String(rawId).split('.');
  const planet = normalizePlanetKey(rawPlanet);
  if (!PLANET_NAMES[planet] || (side !== 'design' && side !== 'personality')) return null;

  const a = chart?.gates?.[side]?.[planet];
  if (!a) return null;

  const hasGate = a.gate != null;
  const ld = hasGate && a.line != null ? LINE_DESCRIPTIONS[a.gate]?.[a.line] : null;
  const variableSlot = {
    'design.sun': 'determination',
    'design.northNode': 'environment',
    'personality.northNode': 'perspective',
    'personality.sun': 'motivation'
  }[`${side}.${planet}`];
  const inCross = planet === 'sun' || planet === 'earth';

  const sections = [];

  if (a.timeSensitive) {
    const alts = Array.isArray(a.alternatives) ? a.alternatives : [];
    const candStr = alts
      .map((c) => (c?.line != null ? `${c.gate}.${c.line}` : c?.gate != null ? `Gate ${c.gate}` : ''))
      .filter(Boolean)
      .join(', ');
    sections.push(dpCallout(
      hasGate
        ? chart?.certainty === 'exact'
          ? `Near a line boundary: ${sideName(side)} ${PLANET_NAMES[planet]} would shift line ${NEAR_EXACT}${candStr ? ` (${candStr})` : ''}.`
          : `Time-sensitive placement: ${sideName(side)} ${PLANET_NAMES[planet]} shifts line within your birth-time window${candStr ? ` (also possible: ${candStr})` : ''}.`
        : `Birth time needed: ${sideName(side)} ${PLANET_NAMES[planet]} moves across multiple gates on this day${candStr ? ` (${candStr})` : ''}.`,
      { uncertain: true }
    ));
  }

  if (PLANET_TEXT[planet]) sections.push(dpText(PLANET_TEXT[planet]));

  if (hasGate) {
    sections.push(dpSection('Gate',
      dpChips(gateLink(a.gate, { active: true })),
      GATE_DESCRIPTIONS[a.gate]?.keynote ? dpText(GATE_DESCRIPTIONS[a.gate].keynote, 'dp-text dp-soft') : null
    ));
  } else if (a.alternatives?.length) {
    const uniqueGates = [...new Set(a.alternatives.map((x) => x?.gate).filter(Number.isInteger))];
    if (uniqueGates.length) {
      sections.push(dpSection('Possible gates on this day', dpChips(...uniqueGates.map((g) => gateLink(g)))));
    }
  }

  if (ld) {
    sections.push(dpSection('Line',
      dpChips(dpLink('line', `${a.gate}.${a.line}`, `Line ${a.line} · ${ld.keynote}`)),
      dpText(ld.description, 'dp-text dp-soft')
    ));
  } else if (hasGate && a.lines?.length) {
    sections.push(dpSection('Possible lines', dpChips(...a.lines.map((l) => {
      const lDesc = LINE_DESCRIPTIONS[a.gate]?.[l];
      return dpLink('line', `${a.gate}.${l}`, `Line ${l}`, { sub: lDesc?.keynote || null });
    }))));
  }

  if (a.color) {
    sections.push(dpSection('Beneath the line', el('div', { className: 'dp-sub-grid' },
      el('div', {}, el('strong', {}, `Color ${a.color}`), dpText(SUBSTRUCTURE_TEXT.color, 'dp-text dp-soft')),
      el('div', {}, el('strong', {}, `Tone ${a.tone}`), dpText(SUBSTRUCTURE_TEXT.tone, 'dp-text dp-soft')),
      el('div', {}, el('strong', {}, `Base ${a.base}`), dpText(SUBSTRUCTURE_TEXT.base, 'dp-text dp-soft'))
    )));
  }

  sections.push(dpSection(`${sideName(side)} side`, dpText(SIDE_TEXT[side], 'dp-text dp-soft')));

  const extraLinks = [];
  if (inCross && chart?.incarnationCross) {
    extraLinks.push(dpLink('cross', 'self', 'Incarnation Cross'));
  }
  if (variableSlot && chart?.variable?.[variableSlot]) {
    extraLinks.push(dpLink('variable', variableSlot, `Variable · ${VARIABLE_TEXT[variableSlot].label}`));
  }
  if (extraLinks.length) {
    sections.push(dpSection('Also part of', dpChips(...extraLinks)));
  }

  sections.push(threadSection(thread?.({ scope: 'hd', kind: 'planet', id: planetId(side, planet) })));

  const titlePos = hasGate
    ? `Gate ${a.gate}${a.line != null ? `.${a.line}` : '*'}`
    : 'varies by birth time';

  return {
    label: `${sideName(side)} ${PLANET_NAMES[planet]}`,
    title: `${planetGlyph(planet)} ${PLANET_NAMES[planet]} in ${titlePos}`,
    pin: hasGate ? { kind: 'gate', id: a.gate } : null,
    sections
  };
}

function renderType(rawName, { chart }) {
  if (rawName === 'uncertain' && chart?.type?.alternatives?.length) {
    const alts = chart.type.alternatives;
    return {
      label: 'Type',
      title: 'Depends on birth time',
      pin: null,
      sections: [
        dpCallout(
          `Across your birth-time window, your Type could be ${alts.join(' or ')}. Select either candidate below to explore how it works.`,
          { uncertain: true }
        ),
        dpSection('Possible types in your window', dpChips(...alts.map((name) => dpLink('type', name, name))))
      ]
    };
  }

  const key = typeKeyByName(rawName);
  const t = key ? TYPES[key] : null;
  if (!t) return null;

  const yours = Boolean(chart?.type?.name === rawName);
  const tsAlts = chart?.type?.timeSensitive ? (chart.type.alternatives || []).filter((x) => x !== rawName) : [];
  const sections = [];

  if (tsAlts.length) {
    sections.push(dpCallout(
      `Within your birth-time window, this could also be ${tsAlts.join(' or ')}.`,
      { uncertain: true }
    ));
  }

  sections.push(dpKeynote(t.description));
  if (TYPE_GUIDANCE[key]) sections.push(dpText(TYPE_GUIDANCE[key]));

  sections.push(dpFacts([
    { label: 'Strategy', value: t.strategy },
    { label: 'Signature', value: t.signature },
    { label: 'Not-self', value: t.notSelf },
    t.percentage ? { label: 'Of people', value: t.percentage } : null
  ]));

  sections.push(el('p', { className: 'dp-note' },
    'The signature is the feeling that tells you you\'re on track; the not-self feeling is a gentle signal you\'ve drifted from your strategy.'
  ));

  if (tsAlts.length) {
    sections.push(dpSection('Other possible types', dpChips(...tsAlts.map((a) => dpLink('type', a, a)))));
  }

  if (yours && chart) {
    const inChart = [];
    if (chart.authority?.name) inChart.push(dpLink('authority', chart.authority.name, chart.authority.name));
    if (chart.profile?.numbers) inChart.push(dpLink('profile', chart.profile.numbers, `Profile ${chart.profile.numbers}`));
    if (chart.definition) inChart.push(dpLink('definition', chart.definition, chart.definition));
    for (const k of (chart.centers?.definedNames || []).filter((ck) => ck === 'sacral' || ck === 'throat')) {
      inChart.push(centerLink(k));
    }
    if (inChart.length) sections.push(dpSection('In your chart', dpChips(...inChart)));
  }

  const edSlug = TYPE_EDITORIAL_SLUG[key];
  return {
    label: 'Type',
    title: t.name,
    pin: null,
    // After the type note, the strategy note when this is the chart's settled type.
    editorialIds: [
      edSlug ? `natal.hd.type.${edSlug}` : null,
      yours && !chart?.type?.timeSensitive ? heldEditorialId(chart, 'natal.hd.strategy') : null
    ].filter(Boolean),
    sections
  };
}

function renderAuthority(rawName, { chart }) {
  if (rawName === 'uncertain' && chart?.authority?.alternatives?.length) {
    const alts = chart.authority.alternatives;
    return {
      label: 'Authority',
      title: 'Depends on birth time',
      pin: null,
      sections: [
        dpCallout(
          `Across your birth-time window, your Authority could be ${alts.join(' or ')}. Select a candidate to compare.`,
          { uncertain: true }
        ),
        dpSection('Possible authorities', dpChips(...alts.map((name) => dpLink('authority', name, name))))
      ]
    };
  }

  const found = authorityEntryByName(rawName);
  if (!found) return null;
  const [authKey, a] = found;
  const ck = AUTHORITY_CENTER[rawName] || null;
  const tsAlts = chart?.authority?.timeSensitive ? (chart.authority.alternatives || []).filter((x) => x !== rawName) : [];

  const sections = [];
  if (tsAlts.length) {
    sections.push(dpCallout(
      `Within your birth-time window, Authority could also be ${tsAlts.join(' or ')}.`,
      { uncertain: true }
    ));
  }
  sections.push(dpKeynote(a.description));
  if (AUTHORITY_TEXT[rawName]) sections.push(dpText(AUTHORITY_TEXT[rawName]));
  sections.push(el('p', { className: 'dp-note' },
    'Authority is how you make decisions that are correct for you. Strategy tells you when to engage; authority tells you whether.'
  ));
  if (ck) sections.push(dpSection('Comes from', dpChips(centerLink(ck))));
  if (tsAlts.length) {
    sections.push(dpSection('Other possible authorities', dpChips(...tsAlts.map((x) => dpLink('authority', x, x)))));
  }

  return {
    label: 'Authority',
    title: a.name,
    pin: ck && chart ? { kind: 'center', id: ck } : null,
    editorialIds: [`natal.hd.authority.${authKey}`],
    sections
  };
}

function renderProfile(rawNumbers, { chart }) {
  if (rawNumbers === 'uncertain' && chart?.profile?.alternatives?.length) {
    const alts = chart.profile.alternatives;
    return {
      label: 'Profile',
      title: 'Depends on birth time',
      pin: null,
      sections: [
        dpCallout(
          `Across your birth-time window, your Profile could be ${alts.join(', ')}. Select any candidate to inspect its two lines.`,
          { uncertain: true }
        ),
        dpSection('Possible profiles', dpChips(...alts.map((n) => dpLink('profile', n, `Profile ${n}`))))
      ]
    };
  }

  const p = PROFILES[rawNumbers];
  if (!p) return null;
  const [l1, l2] = String(rawNumbers).split('/').map(Number);
  const yours = Boolean(chart?.profile?.numbers === rawNumbers);
  const tsAlts = chart?.profile?.timeSensitive ? (chart.profile.alternatives || []).filter((x) => x !== rawNumbers) : [];

  const sections = [];
  if (tsAlts.length) {
    sections.push(dpCallout(
      `Within your birth-time window, Profile could also be ${tsAlts.join(', ')}.`,
      { uncertain: true }
    ));
  }
  sections.push(dpKeynote(p.theme));
  sections.push(el('p', { className: 'dp-note' },
    'Your profile comes from the lines of your two Suns: the first number is the conscious Personality line, the second the unconscious Design line.'
  ));

  const pSun = yours && chart.gates?.personality?.sun?.gate != null
    ? { side: 'personality', planet: 'sun', ...chart.gates.personality.sun }
    : null;
  const dSun = yours && chart.gates?.design?.sun?.gate != null
    ? { side: 'design', planet: 'sun', ...chart.gates.design.sun }
    : null;

  const lineCard = (l, role, act) => {
    const lt = LINE_THEMES[l];
    if (!lt) return null;
    const body = [dpText(lt.text)];
    if (act) body.push(dpChips(actLink(act)));
    return dpCard(`${l} · ${lt.name}`, body, { detail: `linetheme:${l}`, meta: role });
  };

  sections.push(lineCard(l1, 'Conscious · Personality Sun', pSun));
  sections.push(lineCard(l2, 'Unconscious · Design Sun', dSun));

  if (tsAlts.length) {
    sections.push(dpSection('Other possible profiles', dpChips(...tsAlts.map((x) => dpLink('profile', x, `Profile ${x}`)))));
  }

  return {
    label: 'Profile',
    title: `${rawNumbers} ${p.name}`,
    pin: null,
    editorialIds: [`natal.hd.profile.${l1}-${l2}`],
    sections
  };
}

function renderDefinition(rawName, { chart }) {
  if (rawName === 'uncertain' && chart?.definitionFact?.alternatives?.length) {
    const alts = chart.definitionFact.alternatives;
    return {
      label: 'Definition',
      title: 'Depends on birth time',
      pin: null,
      sections: [
        dpCallout(`Across your birth-time window, Definition could be ${alts.join(' or ')}.`, { uncertain: true }),
        dpSection('Possible definitions', dpChips(...alts.map((d) => dpLink('definition', d, d))))
      ]
    };
  }

  const text = DEFINITION_TEXT[rawName];
  if (!text) return null;
  const yours = Boolean(chart?.definition === rawName);
  const tsAlts = chart?.definitionFact?.sensitivity === 'timeSensitive'
    ? (chart.definitionFact.alternatives || []).filter((x) => x !== rawName)
    : [];

  const sections = [];
  if (tsAlts.length) {
    sections.push(dpCallout(`Within your birth-time window, Definition could also be ${tsAlts.join(' or ')}.`, { uncertain: true }));
  }
  sections.push(dpText(text));
  sections.push(el('p', { className: 'dp-note' },
    'Definition describes how your defined centers connect to each other through channels.'
  ));
  if (yours && chart.centers?.definedNames?.length) {
    sections.push(dpSection('Your defined centers', dpChips(...chart.centers.definedNames.map((k) => centerLink(k)))));
  }
  if (yours && chart.channels?.length) {
    sections.push(dpSection('Your channels', ...chart.channels.map((ch) => dpRow(channelLink(ch, { active: true })))));
  }

  return {
    label: 'Definition',
    title: rawName,
    pin: null,
    editorialIds: yours ? [heldEditorialId(chart, 'natal.hd.definition')].filter(Boolean) : [],
    sections
  };
}

function renderCross(_id, { chart }) {
  const cross = chart?.incarnationCross;
  if (!cross) return null;

  const labels = [['personality', 'sun'], ['personality', 'earth'], ['design', 'sun'], ['design', 'earth']];
  const sunGate = cross.gates?.[0] || chart?.gates?.personality?.sun?.gate || null;

  const sections = [];
  if (cross.timeSensitive) {
    sections.push(dpCallout(
      'This Incarnation Cross sits near a birth-time boundary and may shift across your birth-time window.',
      { uncertain: true }
    ));
  }
  sections.push(dpText(CROSS_TEXT));
  if (cross.angleName && ANGLE_TEXT[cross.angleName]) {
    sections.push(dpText(ANGLE_TEXT[cross.angleName], 'dp-text dp-soft'));
  }

  if (cross.gates?.length) {
    const gateRows = cross.gates.map((g, i) => {
      const [side, planet] = labels[i] || ['personality', 'sun'];
      const a = chart?.gates?.[side]?.[planet];
      const actBtn = a
        ? dpLink('planet', planetId(side, planet),
            `${planetGlyph(planet)} ${sideName(side)} ${PLANET_NAMES[planet]}${a.gate != null ? ` · ${a.gate}${a.line != null ? `.${a.line}` : '*'}` : ''}`,
            { className: `act-${side}` }
          )
        : null;
      return dpRow(gateLink(g, { active: true }), actBtn || `${sideName(side)} ${PLANET_NAMES[planet]}`);
    });
    sections.push(dpSection('The four gates', ...gateRows));
  }

  if (chart?.profile?.numbers) {
    sections.push(dpSection('Angle', dpChips(
      dpLink('profile', chart.profile.numbers, `Profile ${chart.profile.numbers} sets the angle`)
    )));
  }

  return {
    label: 'Incarnation Cross',
    title: cross.fullName || cross.name,
    pin: sunGate ? { kind: 'gate', id: sunGate } : null,
    sections
  };
}

function renderCircuit(key, { chart }) {
  const c = CIRCUIT_GROUPS[key];
  if (!c) return null;

  const yours = chart ? (chart.channels || []).filter((ch) => ch.circuit === key) : [];
  const yourKeys = new Set(yours.map(channelKey));
  const all = CHANNELS.filter((ch) => ch.circuit === key);

  const sections = [dpKeynote(c.theme)];
  if (CIRCUIT_DESC[key]) sections.push(dpText(CIRCUIT_DESC[key]));

  if (chart) {
    sections.push(dpSection(
      yours.length ? 'Your channels here' : 'In your chart',
      yours.length
        ? yours.map((ch) => dpRow(channelLink(ch, { active: true })))
        : el('p', { className: 'dp-muted' }, 'None of your defined channels run through this circuit.')
    ));
  }

  sections.push(dpSection(
    `All ${all.length} channels`,
    dpChips(...all.map((ch) => channelLink(ch, { active: yourKeys.has(channelKey(ch)) })))
  ));

  return {
    label: 'Circuit',
    title: `${c.name} circuit`,
    pin: null,
    sections
  };
}

function renderVariable(slot, { chart }) {
  const v = chart?.variable?.[slot];
  const meta = VARIABLE_TEXT[slot];
  if (!v || !meta) return null;

  const source = {
    determination: 'design.sun',
    environment: 'design.northNode',
    perspective: 'personality.northNode',
    motivation: 'personality.sun'
  }[slot];
  const [srcSide, srcPlanet] = source.split('.');

  const sections = [dpKeynote(meta.sub)];
  if (v.timeSensitive) {
    sections.push(dpCallout(
      chart?.certainty === 'exact'
        ? `Near a boundary: ${meta.label} Color or Tone would shift ${NEAR_EXACT}.`
        : `Time-sensitive: ${meta.label} Color or Tone shifts within ±15 minutes of your birth time.`,
      { uncertain: true }
    ));
  }
  if (v.description) sections.push(dpText(v.description));
  if (v.cognition) {
    sections.push(dpCard(`Cognition · ${v.cognition.name}`, dpText(v.cognition.description)));
  }

  sections.push(dpFacts([
    { label: 'Arrow', value: v.arrow === 'left' ? '◀ Left' : 'Right ▶' },
    { label: 'Color', value: String(v.color), tabular: true },
    { label: 'Tone', value: String(v.tone), tabular: true }
  ]));

  if (ARROW_TEXT[v.arrow]) sections.push(dpText(ARROW_TEXT[v.arrow], 'dp-text dp-soft'));
  sections.push(dpText(meta.text, 'dp-text dp-soft'));

  sections.push(dpSection('Comes from', dpChips(
    dpLink('planet', source, `${planetGlyph(srcPlanet)} ${sideName(srcSide)} ${PLANET_NAMES[srcPlanet]}`, {
      className: `act-${srcSide}`
    })
  )));

  const arrowChips = Object.keys(VARIABLE_TEXT)
    .filter((k) => chart.variable?.[k])
    .map((k) => dpLink('variable', k, `${chart.variable[k].arrow === 'left' ? '◀' : '▶'} ${VARIABLE_TEXT[k].label}`, {
      active: k === slot
    }));
  if (arrowChips.length) {
    sections.push(dpSection('The four arrows', dpChips(...arrowChips)));
  }

  sections.push(el('p', { className: 'dp-note' },
    'Variable is subtle, advanced territory. Explore it slowly, as an experiment.'
  ));

  return {
    label: `Variable · ${meta.label}`,
    title: v.name,
    pin: { kind: 'variable', id: slot },
    sections
  };
}

// ==========================================================================
// Main Dispatcher & Registration
// ==========================================================================

export function renderHdDetail(kind, id, ctx) {
  const norm = normalizeChartCtx(ctx);
  switch (kind) {
    case 'gate': return renderGate(id, norm);
    case 'line': return renderLine(id, norm);
    case 'linetheme': return renderLineTheme(id);
    case 'channel': return renderChannel(id, norm);
    case 'center': return renderCenter(id, norm);
    case 'planet': return renderPlanet(id, norm);
    case 'type': return renderType(id, norm);
    case 'authority': return renderAuthority(id, norm);
    case 'profile': return renderProfile(id, norm);
    case 'definition': return renderDefinition(id, norm);
    case 'cross': return renderCross(id, norm);
    case 'circuit': return renderCircuit(id, norm);
    case 'variable': return renderVariable(id, norm);
    default: return null;
  }
}

registerDetailRenderer('hd', renderHdDetail);
export default renderHdDetail;
