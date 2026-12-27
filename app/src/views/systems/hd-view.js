/**
 * Interactive Human Design Single-System View.
 *
 * Replaces the static SVG plate on `/human-design` with:
 * - Interactive Bodygraph (`app/src/components/hd-bodygraph.js`) with flanking
 *   Design & Personality planet columns, Variable arrows, hover dimming,
 *   zero-inline-style tooltips, and honest birth-time uncertainty hatching.
 * - Unified Slide-In Detail Panel scope (`registerScope('hd', ...)`) with SVG
 *   pinning and Back-stack graph navigation (`app/src/lib/details/hd-details.js`).
 * - Interactive Base Facts panel with clickable KV triggers, Center/Channel/
 *   Hanging-Gate pills, Activations table, and bidirectional `.row-lit` hover sync.
 * - Live Sidereal comparison selector (updates Bodygraph, Base Facts & open Detail Panel).
 * - Full-plate Save PNG (`renderBodygraphPlate` from `@natal/plates/bodygraph`).
 */

import '../../styles/hd-interactive.css';
import '../../lib/details/hd-details.js';

import { CHANNELS } from 'natalengine';
import { formatFact } from '@natal/contract';
import { renderBodygraphPlate } from '@natal/plates/bodygraph';
import { el, clear } from '../../lib/dom.js';
import { bodyWord, channelNameFor, titleCase } from '../../lib/human.js';
import { getHdCompare, setFrameOverride, updatePrefs } from '../../lib/store.js';
import { registerScope, unregisterScope, refreshDetail } from '../../lib/detail-panel.js';
import { hideTooltip } from '../../lib/tooltip.js';
import { renderInteractiveBodygraph, envelopeToHdModel } from '../../components/hd-bodygraph.js';
import { PLANET_TO_SLUG, normalizePlanetKey } from '../../lib/hd-glossary.js';
import { buildStartHereSteps } from '../../lib/hd-starthere.js';
import { renderStartHereCard } from '../../lib/start-here.js';

const SIDEREAL_OPTIONS = Object.freeze([
  { value: '', label: 'Tropical' },
  { value: 'lahiri', label: 'Lahiri sidereal' },
  { value: 'fagan-bradley', label: 'Fagan-Bradley sidereal' },
  { value: 'true-sidereal-midpoint', label: 'True Sidereal Midpoint' }
]);

const HD_STRATEGY = Object.freeze({
  Generator: 'To respond',
  'Manifesting Generator': 'To respond',
  Projector: 'Wait for the invitation',
  Manifestor: 'Inform',
  Reflector: 'Wait a lunar cycle'
});

const HD_SIG_NOTSELF = Object.freeze({
  Generator: 'Satisfaction / Frustration',
  'Manifesting Generator': 'Satisfaction / Frustration',
  Projector: 'Success / Bitterness',
  Manifestor: 'Peace / Anger',
  Reflector: 'Surprise / Disappointment'
});

const HD_CENTER_NAMES = Object.freeze([
  ['head', 'Head'],
  ['ajna', 'Ajna'],
  ['throat', 'Throat'],
  ['g', 'G'],
  ['heart', 'Heart'],
  ['sacral', 'Sacral'],
  ['spleen', 'Spleen'],
  ['solar', 'Solar Plexus'],
  ['root', 'Root']
]);

const HD_TABLE_PLANETS = Object.freeze([
  'sun', 'earth', 'moon', 'north-node', 'south-node',
  'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto'
]);

// Map gate -> harmonic partner gate(s) from CHANNELS
const GATE_HARMONICS = new Map();
for (const ch of CHANNELS) {
  const [a, b] = ch.gates;
  if (!GATE_HARMONICS.has(a)) GATE_HARMONICS.set(a, []);
  if (!GATE_HARMONICS.has(b)) GATE_HARMONICS.set(b, []);
  GATE_HARMONICS.get(a).push(b);
  GATE_HARMONICS.get(b).push(a);
}

const CHANNEL_CIRCUIT_BY_KEY = new Map(
  CHANNELS.map((ch) => [[...ch.gates].sort((a, b) => a - b).join('-'), ch.circuit])
);

function sensitivityClass(fact) {
  return fact?.sensitivity === 'timeSensitive' ? ' is-ts' : '';
}

function formatGateLine(fact) {
  if (!fact) return '—';
  const v = fact.value;
  if (v && typeof v === 'object' && v.gate != null) {
    const base = v.line != null ? `${v.gate}.${v.line}` : `${v.gate}`;
    return fact.sensitivity === 'timeSensitive' ? `${base}*` : base;
  }
  if (fact.stable?.gate != null) return `${fact.stable.gate}*`;
  if (fact.alternatives?.length) {
    const uniq = [...new Set(fact.alternatives.map((a) => (a?.line != null ? `${a.gate}.${a.line}` : String(a?.gate ?? ''))).filter(Boolean))];
    return uniq.slice(0, 2).join('/');
  }
  return '—';
}

function gateNumberOf(fact) {
  if (!fact) return null;
  if (fact.value && typeof fact.value === 'object' && Number.isInteger(fact.value.gate)) return fact.value.gate;
  if (Number.isInteger(fact.stable?.gate)) return fact.stable.gate;
  return null;
}

function interactiveKvRow(label, value, { ts = false, tabular = false, detail = null } = {}) {
  const cls = [tabular ? 'tabular' : '', ts ? 'fact-ts' : ''].filter(Boolean).join(' ');
  const attrs = { className: `fact-kv-row${detail ? ' hd-kv-trigger' : ''}` };
  if (detail) {
    attrs.role = 'button';
    attrs.tabindex = '0';
    attrs.dataset = { detail };
  }
  return el('div', attrs,
    el('dt', { className: 'fact-kv-key' }, label),
    el('dd', { className: `fact-kv-val${cls ? ` ${cls}` : ''}` }, value || '—')
  );
}

/**
 * Build the interactive Human Design Base Facts panel (right column).
 */
function buildInteractiveHdFacts(model, { onHoverCenter, onHoverChannel, onHoverGate, onHoverLeave }) {
  const facts = model.facts || [];
  const byId = model.factsById || new Map(facts.map((f) => [f.id, f]));

  const typeFact = byId.get('natal.hd.type');
  const authFact = byId.get('natal.hd.authority');
  const profFact = byId.get('natal.hd.profile');
  const defFact = byId.get('natal.hd.definition');
  const crossFact = byId.get('natal.hd.cross');
  const varFact = byId.get('natal.hd.variable');

  const typeVal = typeFact?.value;
  const typeDetail = typeof typeVal === 'string'
    ? `type:${typeVal}`
    : (typeFact?.alternatives?.length ? 'type:uncertain' : null);

  const authVal = authFact?.value;
  const authDetail = typeof authVal === 'string'
    ? `authority:${authVal}`
    : (authFact?.alternatives?.length ? 'authority:uncertain' : null);

  const profVal = profFact?.value;
  const profDetail = typeof profVal === 'string'
    ? `profile:${profVal}`
    : (profFact?.alternatives?.length ? 'profile:uncertain' : null);

  const defVal = defFact?.value;
  const defDetail = typeof defVal === 'string'
    ? `definition:${defVal}`
    : (defFact?.alternatives?.length ? 'definition:uncertain' : null);

  const strategyText = typeof typeVal === 'string' && HD_STRATEGY[typeVal]
    ? HD_STRATEGY[typeVal]
    : (typeFact?.alternatives?.length
      ? [...new Set(typeFact.alternatives.map((a) => HD_STRATEGY[a]).filter(Boolean))].join(' / ') || '—'
      : '—');

  const sigNotSelfText = typeof typeVal === 'string' && HD_SIG_NOTSELF[typeVal]
    ? HD_SIG_NOTSELF[typeVal]
    : (typeFact?.alternatives?.length
      ? [...new Set(typeFact.alternatives.map((a) => HD_SIG_NOTSELF[a]).filter(Boolean))].join(' · ') || '—'
      : '—');

  let variableText = null;
  if (varFact?.value?.notation) {
    variableText = varFact.value.notation;
  } else if (varFact?.alternatives?.length) {
    const uniq = [...new Set(varFact.alternatives.map((a) => a?.notation).filter(Boolean))];
    if (uniq.length) variableText = uniq.join(' / ');
  }

  let crossText = '—';
  if (crossFact?.value?.gates) {
    const angle = crossFact.value.angle ? `${titleCase(crossFact.value.angle)} Angle` : '';
    crossText = [angle, crossFact.value.gates.join('/')].filter(Boolean).join(' · ');
  } else if (crossFact) {
    crossText = formatFact(crossFact);
  }

  const summaryDl = el('dl', { className: 'fact-kv-list', dataset: { role: 'hd-summary' } },
    interactiveKvRow('Type', typeFact ? formatFact(typeFact) : '—', { ts: typeFact?.sensitivity === 'timeSensitive', detail: typeDetail }),
    interactiveKvRow('Strategy', strategyText, { ts: typeFact?.sensitivity === 'timeSensitive', detail: typeDetail }),
    interactiveKvRow('Signature / Not-Self', sigNotSelfText, { ts: typeFact?.sensitivity === 'timeSensitive', detail: typeDetail }),
    interactiveKvRow('Authority', authFact ? formatFact(authFact) : '—', { ts: authFact?.sensitivity === 'timeSensitive', detail: authDetail }),
    interactiveKvRow('Profile', profFact ? formatFact(profFact) : '—', { tabular: true, ts: profFact?.sensitivity === 'timeSensitive', detail: profDetail }),
    interactiveKvRow('Definition', defFact ? formatFact(defFact) : '—', { ts: defFact?.sensitivity === 'timeSensitive', detail: defDetail }),
    interactiveKvRow('Incarnation Cross', crossText, { tabular: true, ts: crossFact?.sensitivity === 'timeSensitive', detail: crossFact ? 'cross:self' : null }),
    variableText
      ? interactiveKvRow('Variable', variableText, { tabular: true, ts: varFact?.sensitivity === 'timeSensitive', detail: model.variable ? 'variable:determination' : null })
      : null
  );

  // Interactive Center pills
  function centerPill(slug, label, { defined = false, ts = false } = {}) {
    const cls = ['fact-pill-btn', defined ? 'is-defined' : '', ts ? 'is-ts' : ''].filter(Boolean).join(' ');
    const btn = el('button', {
      type: 'button',
      className: cls,
      dataset: { detail: `center:${slug}`, hdCenter: slug, center: slug }
    }, ts ? `${label}*` : label);
    btn.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') onHoverCenter(slug); });
    btn.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') onHoverLeave(); });
    return btn;
  }

  const definedCenterPills = [];
  const openCenterPills = [];
  const variesCenterPills = [];
  for (const [slug, label] of HD_CENTER_NAMES) {
    const cf = byId.get(`natal.hd.center.${slug}`);
    if (!cf) continue;
    const ts = cf.sensitivity === 'timeSensitive';
    if (ts && model.certainty !== 'exact') {
      variesCenterPills.push(centerPill(slug, label, { ts: true }));
    } else if (cf.value === 'defined') {
      definedCenterPills.push(centerPill(slug, label, { defined: true, ts }));
    } else {
      openCenterPills.push(centerPill(slug, label, { ts }));
    }
  }

  // Interactive Channel pills (with circuit color dot)
  const channelFacts = facts.filter((f) => f.id.startsWith('natal.hd.channel.') && (f.value?.state === 'defined' || f.sensitivity === 'timeSensitive'));
  const definedChannels = channelFacts.filter((f) => f.value?.state === 'defined');
  const uncertainChannels = channelFacts.filter((f) => f.value?.state !== 'defined' && f.sensitivity === 'timeSensitive');

  function channelPill(chFact, { uncertain = false } = {}) {
    const suffix = chFact.id.slice('natal.hd.channel.'.length);
    const rawGates = chFact.value?.gates
      ? [...chFact.value.gates].sort((a, b) => a - b)
      : suffix.split('-').map(Number).sort((a, b) => a - b);
    const key = rawGates.join('-');
    const gatesLabel = rawGates.join('–');
    const chName = channelNameFor(rawGates);
    const circuit = CHANNEL_CIRCUIT_BY_KEY.get(key) || '';
    const chipText = `${chName ? `${gatesLabel} ${chName}` : gatesLabel}${uncertain || chFact.sensitivity === 'timeSensitive' ? '*' : ''}`;
    const btn = el('button', {
      type: 'button',
      className: `fact-pill-btn tabular${uncertain || chFact.sensitivity === 'timeSensitive' ? ' is-ts' : ' is-defined'}`,
      dataset: { detail: `channel:${key}`, hdChannel: key }
    },
      circuit ? el('span', { className: `circuit-dot ${circuit}`, 'aria-hidden': 'true' }) : null,
      el('span', {}, chipText)
    );
    btn.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') onHoverChannel(key); });
    btn.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') onHoverLeave(); });
    return btn;
  }

  const allChannelPills = [
    ...definedChannels.map((ch) => channelPill(ch)),
    ...uncertainChannels.map((ch) => channelPill(ch, { uncertain: true }))
  ];

  // Hanging Gates (active gates without a completed channel partner)
  const activeSet = new Set(model.gates?.all || []);
  const definedGateSet = new Set();
  for (const ch of model.channels || []) {
    for (const g of ch.gates || []) definedGateSet.add(g);
  }
  const hangingGates = [...activeSet]
    .filter((g) => !definedGateSet.has(g))
    .sort((a, b) => a - b);

  const hangingDisclosure = hangingGates.length
    ? el('details', { className: 'hd-hanging-details', dataset: { role: 'hd-hanging-gates' } },
        el('summary', { className: 'hd-hanging-summary' }, `Hanging gates (${hangingGates.length})`),
        el('div', { className: 'fact-chip-row' },
          ...hangingGates.map((g) => {
            const partners = (GATE_HARMONICS.get(g) || []).filter((p) => !activeSet.has(p));
            const seekText = partners.length ? ` → ${partners.join('/')}` : '';
            const ts = Boolean(model.uncertainGates?.get?.(g)?.timeSensitive);
            const btn = el('button', {
              type: 'button',
              className: `fact-pill-btn tabular${ts ? ' is-ts' : ''}`,
              dataset: { detail: `gate:${g}`, hdGate: String(g) }
            },
              el('span', {}, `Gate ${g}${ts ? '*' : ''}`),
              seekText ? el('span', { className: 'hd-hanging-seek' }, seekText) : null
            );
            btn.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') onHoverGate(g); });
            btn.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') onHoverLeave(); });
            return btn;
          })
        )
      )
    : null;

  function pillRow(label, pills, { ts = false } = {}) {
    return el('div', { className: 'fact-kv-row' },
      el('span', { className: 'fact-kv-key' }, label),
      el('div', { className: `fact-chip-row${ts ? ' fact-ts' : ''}` },
        pills.length ? pills : el('span', { className: 'muted small' }, 'None')
      )
    );
  }

  const centersBlock = el('div', { className: 'fact-section' },
    el('div', { className: 'fact-section-head' }, 'Centers & Channels'),
    pillRow(`Defined (${definedCenterPills.length})`, definedCenterPills),
    pillRow(`Undefined (${openCenterPills.length})`, openCenterPills),
    variesCenterPills.length ? pillRow(`Varies by time (${variesCenterPills.length})`, variesCenterPills, { ts: true }) : null,
    el('div', { className: 'fact-kv-row' },
      el('span', { className: 'fact-kv-key' }, `Channels (${definedChannels.length})`),
      el('div', { className: 'fact-chip-row' },
        allChannelPills.length ? allChannelPills : el('span', { className: 'muted small' }, 'None defined')
      )
    ),
    hangingDisclosure
  );

  // Activations Table (bidirectional hover + click into planet detail)
  const gateRows = HD_TABLE_PLANETS.map((slug) => {
    const planetKey = normalizePlanetKey(slug);
    const dFact = byId.get(`natal.hd.design.${slug}`);
    const pFact = byId.get(`natal.hd.personality.${slug}`);
    const dGate = gateNumberOf(dFact);
    const pGate = gateNumberOf(pFact);
    const rowGates = [...new Set([dGate, pGate].filter((g) => g != null))];

    function makeCell(side, fact, gate, baseCls) {
      const hasAny = Boolean(fact && (gate != null || fact.alternatives?.length));
      const attrs = {
        className: `tabular ${baseCls}${sensitivityClass(fact)}${hasAny ? ' hd-gate-cell' : ''}`
      };
      if (hasAny) {
        attrs.role = 'button';
        attrs.tabindex = '0';
        attrs.dataset = { detail: `planet:${side}.${planetKey}` };
        if (gate != null) attrs.dataset.hdGate = String(gate);
      }
      const td = el('td', attrs, formatGateLine(fact));
      if (gate != null) {
        td.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') onHoverGate(gate); });
        td.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') onHoverLeave(); });
      }
      return td;
    }

    return el('tr', {
      dataset: {
        hdPlanet: slug,
        hdRowGates: rowGates.join(' ')
      }
    },
      el('td', { className: 'fact-body-cell' }, bodyWord(slug)),
      makeCell('design', dFact, dGate, 'fact-design-cell'),
      makeCell('personality', pFact, pGate, 'fact-pers-cell')
    );
  });

  const gatesTable = el('div', { className: 'fact-section' },
    el('div', { className: 'fact-section-head' }, 'Activations (Gate.Line)'),
    el('div', { className: 'table-scroll' },
      el('table', { className: 'facts-table', dataset: { role: 'hd-gates-table' } },
        el('thead', {},
          el('tr', {},
            el('th', {}, 'Body'),
            el('th', { className: 'fact-design-head' }, 'Design'),
            el('th', { className: 'fact-pers-head' }, 'Personality')
          )
        ),
        el('tbody', {}, ...gateRows)
      )
    )
  );

  const hasTs = facts.some((f) => f.sensitivity === 'timeSensitive');
  const startHereCard = renderStartHereCard({ system: 'hd', heading: 'Human Design', steps: () => buildStartHereSteps(model) });
  return el('div', { className: 'base-facts-panel', dataset: { role: 'base-facts', system: 'hd' } },
    startHereCard,
    summaryDl,
    centersBlock,
    gatesTable,
    hasTs ? el('p', { className: 'fact-footnote' }, '* Varies within the birth-time window.') : null,
    el('p', { className: 'fact-footnote' },
      el('a', { href: '/human-design/guide', className: 'btn-text', dataset: { native: 'true', role: 'hd-guide-link' } }, 'Browse the Human Design reference guide →')
    )
  );
}

export function mountHdSystem(ctx) {
  let hdCompare = getHdCompare();
  let bgApi = null;
  let currentModel = null;
  let currentUseCompare = false;
  let activePin = null;

  function renderPlateSvg(opts = {}) {
    const useCompare = Boolean(hdCompare && ctx.chartEnv.data?.compare);
    return renderBodygraphPlate(ctx.chartEnv, {
      frame: useCompare ? 'compare' : undefined,
      showName: false,
      ...opts
    });
  }

  function syncFactHighlights(lit) {
    if (!ctx.factsHost) return;
    for (const node of ctx.factsHost.querySelectorAll('.row-lit')) {
      node.classList.remove('row-lit');
    }
    if (!lit) return;
    const gateSet = new Set(lit.gates || []);
    const centerSet = new Set(lit.centers || []);

    for (const cKey of centerSet) {
      for (const pill of ctx.factsHost.querySelectorAll(`[data-hd-center="${cKey}"]`)) {
        pill.classList.add('row-lit');
      }
    }

    if (gateSet.size) {
      for (const pill of ctx.factsHost.querySelectorAll('[data-hd-gate]')) {
        if (gateSet.has(Number(pill.dataset.hdGate))) pill.classList.add('row-lit');
      }
      for (const pill of ctx.factsHost.querySelectorAll('[data-hd-channel]')) {
        const parts = String(pill.dataset.hdChannel || '').split('-').map(Number);
        if (parts.length === 2 && gateSet.has(parts[0]) && gateSet.has(parts[1])) {
          pill.classList.add('row-lit');
        }
      }
      for (const row of ctx.factsHost.querySelectorAll('[data-hd-row-gates]')) {
        const gates = String(row.dataset.hdRowGates || '').split(/\s+/).map(Number).filter(Boolean);
        if (gates.some((g) => gateSet.has(g))) row.classList.add('row-lit');
      }
    }
  }

  function mountBodygraph({ animate = true } = {}) {
    bgApi?.destroy?.();
    bgApi = renderInteractiveBodygraph(ctx.plateSvgHost, currentModel, {
      theme: ctx.getTheme(),
      animate,
      onHighlight: syncFactHighlights
    });
    if (activePin) {
      bgApi.setPinned(activePin);
    }
  }

  registerScope('hd', {
    context: () => ({
      chart: currentModel,
      chartEnv: ctx.chartEnv,
      useCompare: currentUseCompare,
      thread: ctx.thread
    }),
    onShow: (_entry, result) => {
      activePin = result?.pin || null;
      bgApi?.setPinned?.(activePin);
    },
    onClose: () => {
      activePin = null;
      bgApi?.setPinned?.(null);
      syncFactHighlights(null);
    }
  });

  function paint({ animate = true } = {}) {
    clear(ctx.plateControlsHost);
    clear(ctx.factsHost);

    currentUseCompare = Boolean(hdCompare && ctx.chartEnv.data?.compare);
    currentModel = envelopeToHdModel(ctx.chartEnv, { useCompare: currentUseCompare });

    ctx.setRenderPlate((o) => renderPlateSvg(o));
    mountBodygraph({ animate });

    const compareSelect = el('select', {
      className: 'select select-compact',
      'aria-label': 'Human Design sidereal comparison frame',
      dataset: { control: 'hd-compare' },
      onChange: (e) => {
        hdCompare = e.target.value || null;
        setFrameOverride(null);
        updatePrefs({ hdCompare });
        ctx.recomputeEnv({ compare: hdCompare });
        paint({ animate: false });
        refreshDetail('hd');
      }
    },
      ...SIDEREAL_OPTIONS.map((o) => el('option', { value: o.value, selected: (hdCompare || '') === o.value }, o.label))
    );

    const badge = currentUseCompare
      ? el('span', { className: 'badge badge-sidereal', dataset: { role: 'sidereal-compare-badge' } },
          `Sidereal comparison: ${ctx.chartEnv.data.compare.frame.label} (${ctx.chartEnv.data.compare.frame.offsetDeg}°)`
        )
      : null;

    ctx.plateControlsHost.append(...[badge, compareSelect].filter(Boolean));
    ctx.factsHost.append(buildInteractiveHdFacts(currentModel, {
      onHoverCenter: (slug) => bgApi?.highlightCenter?.(slug),
      onHoverChannel: (key) => bgApi?.highlightChannel?.(key),
      onHoverGate: (g) => bgApi?.highlightGate?.(g),
      onHoverLeave: () => bgApi?.highlightSelection?.(null)
    }));
  }

  paint({ animate: true });

  return {
    refreshTheme() {
      mountBodygraph({ animate: false });
    },
    destroy() {
      bgApi?.destroy?.();
      bgApi = null;
      hideTooltip();
      unregisterScope('hd');
    }
  };
}
