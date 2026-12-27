/**
 * Chart-First Single-System Views (`/human-design`, `/astrology`, `/vedic`,
 * `/astrocartography`, `/gene-keys`) and All Systems (`/compare`), where a new birth lands.
 *
 * Rules:
 * - Zero sales chrome, zero "Right Now" prose hero, zero "Today's HD sky" pill wall
 * - Single-system lazy compute: builds & renders ONLY the selected plate on single-system routes
 * - Modular per-system adapters live in `./systems/*-view.js` via `mount*System(ctx)`
 * - Above the fold: slim identity bar + single-row system switcher + 1 SVG plate + complete Base Facts
 * - Below the plate & facts: subtle factual timing line + collapsed "Interpretation ▸" + Ask / Notes
 * - `/compare`: five plates with one plain line each, then the planet tracer + Why evidence drawer;
 *   one shared calculation (`lib/chart-compute.js`)
 */

import { signInHref } from '../components/sign-in-form.js';
import {
  buildEnvelope,
  formatChapterDates,
  formatValue,
  BODY_NAME,
  seg
} from '@natal/contract';
import {
  renderBodygraphPlate,
  renderGeneKeysPlate,
  renderTropicalWheelPlate,
  renderVedicPlate,
  renderPlacesPlate,
  renderChordStripSVG,
  downloadPlatePng,
  targetBody,
  glyph,
  PLATE_SYSTEMS
} from '@natal/plates';
import {
  el,
  clear,
  mountSvg,
  showToast,
  formatBirthTimeBadge,
  formatIsoDateShort,
  formatUtcOffset,
  downloadTextFile,
  dismissToast
} from '../lib/dom.js';
import { chapterLeadSentence, formatHouseSystem, uncertaintySummary } from '../lib/human.js';
import { isCorpusLoaded, loadCorpus, getContractCorpus, resolveEntry, traditionName } from '../lib/corpus.js';
import {
  getState,
  getActivePerson,
  getLivePeople,
  setActivePersonId,
  setBondPair,
  setBondEphemeral,
  toContractPerson,
  updatePrefs,
  savePerson,
  getNow,
  getTodayIso,
  getHdCompare,
  setFrameOverride,
  getPinnedCities,
  unsavedChartPinKey
} from '../lib/store.js';
import { accountOutageNotice } from '../components/account-outage.js';
import { ALL_CHART_TABS, systemBySlug } from '../lib/systems.js';
import { ChordBus } from '../lib/chord-bus.js';
import { navigate } from '../lib/router.js';
import { getResolvedTheme, onThemeChange } from '../lib/theme.js';
import { closeDetail } from '../lib/detail-panel.js';
import { hideTooltip } from '../lib/tooltip.js';
import { openBirthDrawer } from './entry.js';
import { openPromptCardSheet } from './prompt-cards.js';
import { openShareSheet } from './share-sheet.js';
import { openAskDrawer, buildAskPanel } from './readings.js';
import { buildChartHeader } from './chart-header.js';
import { tracedText, tracingWhere } from '../lib/trace-text.js';
import { plateLine } from '../lib/plate-lines.js';
import { computeShared } from '../lib/chart-compute.js';
import { mountThreadScopes } from '../lib/thread-scopes.js';
import '../styles/all-systems.css';
import { renderPrimer } from '../lib/primer.js';
import { openExportOptions, richExport } from './export-options.js';
import {
  buildInterpretationNotes,
  formatSubtleTimingLine
} from './chart-facts.js';
import { mountHdSystem } from './systems/hd-view.js';
import { mountAstrologySystem } from './systems/astrology-view.js';
import { mountVedicSystem } from './systems/vedic-view.js';
import { mountPlacesSystem } from './systems/places-view.js';
import { mountGeneKeysSystem } from './systems/genekeys-view.js';

const SYSTEM_MOUNTS = Object.freeze({
  hd: mountHdSystem,
  tropical: mountAstrologySystem,
  vedic: mountVedicSystem,
  places: mountPlacesSystem,
  gk: mountGeneKeysSystem
});

let activeViewCleanup = null;

export function teardownActiveView() {
  if (typeof activeViewCleanup === 'function') {
    const fn = activeViewCleanup;
    activeViewCleanup = null;
    try { fn(); } catch {}
  }
}

const SIDEREAL_OPTIONS = Object.freeze([
  { value: '', label: 'Tropical' },
  { value: 'lahiri', label: 'Lahiri sidereal' },
  { value: 'fagan-bradley', label: 'Fagan-Bradley sidereal' },
  { value: 'true-sidereal-midpoint', label: 'True Sidereal Midpoint' }
]);

const PLACES_PLANETS = Object.freeze([
  { value: '', label: 'All bodies' },
  { value: 'sun', label: 'Sun' },
  { value: 'moon', label: 'Moon' },
  { value: 'mercury', label: 'Mercury' },
  { value: 'venus', label: 'Venus' },
  { value: 'mars', label: 'Mars' },
  { value: 'jupiter', label: 'Jupiter' },
  { value: 'saturn', label: 'Saturn' },
  { value: 'uranus', label: 'Uranus' },
  { value: 'neptune', label: 'Neptune' },
  { value: 'pluto', label: 'Pluto' }
]);

const PLACES_ANGLES = Object.freeze([
  { value: '', label: 'All angles' },
  { value: 'asc', label: 'AC (Rising)' },
  { value: 'mc', label: 'MC (Midheaven)' },
  { value: 'dsc', label: 'DC (Setting)' },
  { value: 'ic', label: 'IC (Imum Coeli)' }
]);

const PLATE_LABELS = Object.freeze({
  hd: 'Human Design',
  gk: 'Gene Keys',
  tropical: 'Astrology',
  vedic: 'Vedic (Jyotish)',
  places: 'Astrocartography'
});

function formatTraditionList(entries) {
  const names = [...new Set(entries.map((e) => traditionName(e.tradition)))];
  return names.join(' · ');
}

function getEditorialForChapter(chapter, envelope) {
  const fromEnv = (chapter.resolved || []).map((id) => envelope.editorial?.[id]).filter((e) => e?.headline);
  if (fromEnv.length) return fromEnv;
  const res = resolveEntry(chapter.editorialId);
  return res.entries || [];
}

/** A candidate value written only with the keys the alternatives carry (Scorpio 27.17° vs Sagittarius → Scorpio). */
function candidateText(value, like) {
  if (value && like && typeof value === 'object' && typeof like === 'object') {
    const keys = Object.keys(like);
    if (keys.length && keys.every((k) => k in value)) value = Object.fromEntries(keys.map((k) => [k, value[k]]));
  }
  if (value && typeof value === 'object' && 'gate' in value && 'line' in value && Object.keys(value).length === 2) return `${value.gate}.${value.line}`;
  return formatValue(value);
}

/**
 * Inline summary of what changes inside an approximate birth-time window.
 * Works on both single-system `chart` envelopes (`data.facts`) and `profile` envelopes (`data.systems`).
 */
function windowAlternatives(envelope, max = 6) {
  const seen = new Set();
  const items = [];
  const entries = envelope.data?.systems
    ? Object.entries(envelope.data.systems)
    : (Array.isArray(envelope.data?.facts) ? [[envelope.data.system || 'chart', envelope.data.facts]] : []);

  for (const [sys, list] of entries) {
    if (envelope.data?.systems && sys === 'gk') continue;
    for (const f of list || []) {
      if (!f?.alternatives?.length || f.value == null || seen.has(f.id)) continue;
      seen.add(f.id);
      const options = [candidateText(f.value, f.alternatives[0]), ...f.alternatives.map((a) => candidateText(a, a))];
      const unique = [...new Set(options)];
      const said = unique.length > 2 ? `${unique.slice(0, -1).join(', ')} or ${unique.at(-1)}` : unique.join(' or ');
      items.push(`${sys === 'vedic' && !/lagna/i.test(f.label) ? `Jyotish ${f.label}` : f.label}: ${said}`);
    }
  }
  if (!items.length) return null;
  const shown = items.slice(0, max);
  return el('div', { className: 'uncertainty-alternatives', dataset: { role: 'uncertainty-alternatives' } },
    el('strong', {}, 'What changes inside the window: '),
    shown.join(' · '),
    items.length > max ? ` · and ${items.length - max} more` : ''
  );
}

function buildUncertaintyBanner(personRecord, envelope, onSaved) {
  if (personRecord.time?.certainty === 'exact' && !envelope.uncertainty?.timezone?.ambiguous) {
    return null;
  }
  const u = envelope.uncertainty;
  return el('section', {
    className: 'card-uncertain uncertainty-banner',
    dataset: { role: 'uncertainty-banner' }
  },
    el('div', { className: 'uncertainty-head' },
      el('div', { className: 'kicker' }, 'Birth-time uncertainty'),
      el('button', {
        type: 'button',
        className: 'btn btn-subtle btn-sm',
        onClick: () => openBirthDrawer({
          initial: personRecord,
          title: 'Narrow birth time',
          onSaved
        })
      }, 'Narrow time')
    ),
    el('p', { className: 'uncertainty-summary', dataset: { role: 'uncertainty-summary' } },
      ...uncertaintySummary(u).flatMap((line, i) => (i ? [el('br', {}), line] : [line]))
    ),
    windowAlternatives(envelope),
    u.notes?.length
      ? el('details', { className: 'uncertainty-more', dataset: { role: 'uncertainty-more' } },
          el('summary', {}, 'What’s omitted & why'),
          el('ul', { className: 'uncertainty-notes' }, ...u.notes.map((n) => el('li', {}, n))),
          el('p', { className: 'small muted tabular' },
            `${u.counts.invariant} facts hold all day · ${u.counts.timeSensitive} change with the birth time · ${u.counts.omitted} left out`)
        )
      : null
  );
}

/**
 * Single-row quiet System Switcher: All Systems · Astrology · Human Design · Gene Keys · Astrocartography · Vedic
 */
function buildSystemSwitcher(activeSlug) {
  let activeEl = null;
  const nav = el('nav', {
    className: 'system-switcher',
    'aria-label': 'Chart system',
    dataset: { role: 'system-switcher' }
  },
    ...ALL_CHART_TABS.map((tab) => {
      const link = el('a', {
        href: tab.path,
        className: `system-tab${tab.slug === activeSlug ? ' is-active' : ''}`,
        'aria-current': tab.slug === activeSlug ? 'page' : null,
        dataset: { systemTab: tab.slug }
      }, tab.label);
      if (tab.slug === activeSlug) activeEl = link;
      return link;
    })
  );
  if (activeEl) {
    requestAnimationFrame(() => {
      activeEl.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'auto' });
    });
  }
  return nav;
}

/** Save a plate as PNG: pass SVG markup, or a host element whose mounted SVG is saved as drawn. */
async function savePlatePng(source, filename) {
  const svg = typeof source === 'string' ? source : source?.querySelector('svg');
  if (!svg) return;
  try {
    await downloadPlatePng(svg, filename);
    showToast('PNG saved.');
  } catch {
    showToast('This plate could not be saved as a PNG in this browser.');
  }
}

/**
 * Quiet opt-in strip BELOW the plate & facts (never above!).
 */
function buildOptInStrip({
  personRecord,
  asOf,
  readyEnvelope,
  systemLabel,
  cardTask = 'plate',
  renderInterpretationContent,
  extraAction = null
}) {
  const timingLinkText = el('span', { className: 'subtle-timing-text tabular', dataset: { role: 'subtle-timing-line' } }, '');
  const timingRow = el('div', { className: 'subtle-timing-row hidden' },
    timingLinkText,
    el('a', { href: '/timing', className: 'subtle-timing-link' }, 'Now →')
  );

  // Collapsed "Interpretation ▸" — closed by default, lazily populated ONLY on open
  const interpBody = el('div', { className: 'interp-body' });
  let interpLoaded = false;
  const interpDetails = el('details', {
    className: 'interpretation-disclosure',
    dataset: { role: 'interpretation-disclosure' }
  },
    el('summary', { className: 'interpretation-summary' }, 'Interpretation'),
    interpBody
  );
  interpDetails.addEventListener('toggle', async () => {
    if (interpDetails.open && !interpLoaded) {
      if (!isCorpusLoaded()) {
        clear(interpBody);
        interpBody.append(el('p', { className: 'small muted' }, 'Loading notes…'));
      }
      await readyEnvelope();
      if (!interpBody.isConnected) return;
      // Leave it unset after a failed load, so closing and reopening tries again.
      interpLoaded = isCorpusLoaded();
      clear(interpBody);
      interpBody.append(renderInterpretationContent());
    }
  });

  // Ask AI and Notes live in the chart header now; only a page-specific extra stays down here.
  const actionsRow = extraAction ? el('div', { className: 'optin-links' }, extraAction) : null;

  const strip = el('section', { className: 'chart-optin-strip', dataset: { role: 'optin-strip' } },
    timingRow,
    interpDetails,
    actionsRow
  );

  return {
    strip,
    setTimingText: (text) => {
      if (!text) return;
      timingLinkText.textContent = text;
      timingRow.classList.remove('hidden');
    }
  };
}

/**
 * A quiet sky with no next chapter inside the short hero scan: look the full ±366 days, after the
 * page has painted, so the timing line can date the next chapter (or say none is near).
 */
function dateQuietSky(optIn, timingHero, { isLive, system, person, now, asOf, houseSystem, origin }) {
  const rn = timingHero?.data?.rightNow;
  if (!rn || rn.chapterId || rn.next) return;
  setTimeout(() => {
    if (!isLive()) return;
    try {
      const fullTiming = buildEnvelope({
        kind: 'timing', person, now, asOf, detail: 'standard',
        scan: 'full', houseSystem, corpus: getContractCorpus() || undefined, origin
      });
      optIn.setTimingText(formatSubtleTimingLine(fullTiming, { system, asOf, fullScan: true }));
    } catch {}
  }, 0);
}

// ===========================================================================
// Single-System Chart View (`/human-design`, `/astrology`, `/vedic`,
//                           `/astrocartography`, `/gene-keys`)
// ===========================================================================

export function renderSystemChartView(container, { systemSlug = 'human-design' } = {}) {
  teardownActiveView();
  closeDetail();
  hideTooltip();
  clear(container);
  const personRecord = getActivePerson();
  if (!personRecord) {
    navigate('/', { replace: true });
    return;
  }

  const sysMeta = systemBySlug(systemSlug) || systemBySlug('human-design');
  const sys = sysMeta.system; // 'hd' | 'tropical' | 'vedic' | 'places' | 'gk'
  const state = getState();
  const prefs = state.prefs;
  const now = getNow();
  const asOf = getTodayIso();
  const contractPerson = toContractPerson(personRecord);
  const origin = window.location.origin;

  let hdCompare = getHdCompare();
  let houseSystem = prefs.houseSystem || 'whole-sign';
  let timingEraCache = undefined; // undefined = pending, null = omitted, object = era
  let timingHeroEnv = undefined;   // undefined = not built yet, null = failed
  const eraReadyCallbacks = [];

  /** The short hero timing scan, built once: after first paint, or earlier if Save PNG needs it. */
  function heroTiming() {
    if (timingHeroEnv === undefined) {
      try {
        timingHeroEnv = buildEnvelope({
          kind: 'timing', person: contractPerson, now, asOf, detail: 'standard',
          scan: 'hero', houseSystem, corpus: getContractCorpus() || undefined, origin
        });
      } catch {
        timingHeroEnv = null;
      }
      timingEraCache = timingHeroEnv?.data?.era || null;
    }
    return timingHeroEnv;
  }

  function computeSingleEnv(corpusOpt = getContractCorpus() || undefined) {
    return buildEnvelope({
      kind: 'chart',
      system: sys,
      person: contractPerson,
      now,
      asOf,
      detail: 'full',
      ...(sys === 'hd' ? { compare: hdCompare } : {}),
      ...(sys === 'tropical' ? { houseSystem } : {}),
      corpus: corpusOpt,
      origin
    });
  }

  // Single-system lazy compute: compute ONLY this system's envelope synchronously!
  let chartEnv = computeSingleEnv();
  let chartEnvHasCorpus = isCorpusLoaded();

  // The first paint skips the editorial corpus; anything that hands the envelope on
  // (exports, Ask, Interpretation) loads it once and rebuilds the envelope with it.
  async function readyChartEnv() {
    if (!chartEnvHasCorpus) {
      try { await loadCorpus(); } catch { return chartEnv; }
      chartEnv = computeSingleEnv();
      chartEnvHasCorpus = true;
    }
    return chartEnv;
  }

  const plateSvgHost = el('figure', {
    className: 'chart-plate-figure',
    dataset: { system: sys }
  });
  const plateControlsHost = el('div', { className: 'chart-plate-toolbar' });
  const factsHost = el('div', { className: 'chart-facts-col' });
  // The page shows a bare plate (the facts table beside it carries the title and the numbers);
  // Save PNG renders the same plate in full, so the file stands on its own.
  let renderPlate = () => '';

  // The Thread: the other four systems, computed from one shared calculation on first use.
  const threadHandle = mountThreadScopes({
    own: sys,
    person: contractPerson,
    asOf,
    now,
    origin,
    getHouseSystem: () => houseSystem,
    getCompare: () => (sys === 'hd' ? hdCompare : null),
    getEra: () => (timingEraCache === undefined ? heroTiming()?.data?.era : timingEraCache) || null,
    getPinnedCities: () => getPinnedCities(personRecord.id || unsavedChartPinKey(personRecord))
  });

  const mountSystem = SYSTEM_MOUNTS[sys] || mountHdSystem;
  const activeHandle = mountSystem({
    plateControlsHost,
    plateSvgHost,
    factsHost,
    personRecord,
    contractPerson,
    // Live: readyChartEnv() and recomputeEnv() replace the envelope; adapters read it on each paint.
    get chartEnv() { return chartEnv; },
    recomputeEnv(overrides = {}) {
      if ('compare' in overrides) hdCompare = overrides.compare;
      if ('houseSystem' in overrides) houseSystem = overrides.houseSystem;
      chartEnv = computeSingleEnv();
      return chartEnv;
    },
    getTheme: getResolvedTheme,
    thread: threadHandle.thread,
    sharedCalc: threadHandle.sharedCalc,
    addBirthTime: () => openBirthDrawer({ initial: personRecord, title: 'Add a birth time', onSaved: () => rerenderSelf() }),
    setRenderPlate(fn) {
      renderPlate = fn;
    },
    getTimingHero: () => timingHeroEnv,
    onTimingEraReady(cb) {
      if (timingEraCache !== undefined) cb(timingEraCache);
      else eraReadyCallbacks.push(cb);
    }
  });

  const rerenderSelf = () => renderSystemChartView(container, { systemSlug: sysMeta.slug });
  const baseName = `${seg(personRecord.name || 'chart')}-${sysMeta.slug}`;

  const identityBar = buildChartHeader({
    personRecord,
    envelope: chartEnv,
    onAsk: async () => openAskDrawer({
      envelope: await readyChartEnv(),
      targetLabel: `${personRecord.name || 'Birth Chart'} · ${sysMeta.label}`,
      cardTask: 'plate',
      person: personRecord,
      focus: { kind: 'chart', system: sys },
      houseSystem,
      compare: sys === 'hd' ? hdCompare : null
    }),
    notesAnchor: { label: `${sysMeta.label} chart`, date: asOf },
    isEphemeral: Boolean(state.ephemeralPerson),
    onSaveEphemeral: () => {
      savePerson(personRecord, { makeActive: true });
      showToast(`Saved ${personRecord.name || 'chart'} to this device.`);
      rerenderSelf();
    },
    onEdited: rerenderSelf,
    onSwitched: rerenderSelf,
    exportHandlers: {
      onSavePng: () => {
        if (sys === 'vedic') heroTiming(); // the full plate draws the period strip
        savePlatePng(renderPlate({ theme: 'light' }), `${baseName}.png`);
      },
      onDownloadJson: async () => {
        const text = await richExport({ contractPerson, system: sys, houseSystem, hdCompare: sys === 'hd' ? hdCompare : null, format: 'json' });
        downloadTextFile(`${baseName}.json`, text, 'application/json;charset=utf-8');
        showToast('JSON downloaded (full detail + tradition notes).');
      },
      onDownloadMd: async () => {
        const text = await richExport({ contractPerson, system: sys, houseSystem, hdCompare: sys === 'hd' ? hdCompare : null, format: 'md' });
        downloadTextFile(`${baseName}.md`, text, 'text/markdown;charset=utf-8');
        showToast('Markdown downloaded (full detail + tradition notes).');
      },
      onCopyForAi: async () => {
        await readyChartEnv();
        openPromptCardSheet({ task: 'plate', envelope: chartEnv });
      },
      onOpenOptions: (triggerEl) => openExportOptions({
        personRecord,
        contractPerson,
        currentSystem: sys,
        currentLabel: sysMeta.label,
        houseSystem,
        hdCompare: sys === 'hd' ? hdCompare : null,
        triggerEl
      }),
      onCopyShareLink: () => openShareSheet({ route: 'chart', person: contractPerson, ref: chartEnv.subject.ref, frame: (sys === 'hd' && hdCompare) || null })
    }
  });

  const systemSwitcher = buildSystemSwitcher(sysMeta.slug);
  const uncertaintyBanner = buildUncertaintyBanner(personRecord, chartEnv, rerenderSelf);

  const plateCol = el('div', { className: 'chart-plate-col', dataset: { plateCard: sys } },
    el('div', { className: 'chart-plate-frame' },
      plateControlsHost,
      plateSvgHost
    )
  );

  const mainStage = sys === 'places'
    ? el('section', { className: 'chart-stage chart-stage-wide', dataset: { role: 'chart-stage', detailScope: sys } }, plateCol, factsHost)
    : el('section', { className: 'chart-stage chart-stage-split', dataset: { role: 'chart-stage', detailScope: sys } }, plateCol, factsHost);

  const optIn = buildOptInStrip({
    personRecord,
    asOf,
    readyEnvelope: readyChartEnv,
    systemLabel: sysMeta.label,
    cardTask: 'plate',
    renderInterpretationContent: () => buildInterpretationNotes(sys, chartEnv, { era: timingEraCache || null })
  });

  const quietNote = state.auth.unreachable
    ? el('div', { className: 'quiet-device-note' }, accountOutageNotice({ onBack: () => container.isConnected && renderSystemChartView(container, { systemSlug }) }))
    : !state.auth.authenticated
      ? el('p', { className: 'quiet-device-note' },
          'Saved on this device. ',
          el('a', { href: signInHref() }, 'Sign in to keep it everywhere.')
        )
      : null;

  const wrapper = el('div', {
    className: 'chart-shell',
    dataset: { view: 'chart', system: sys, route: sysMeta.slug }
  },
    identityBar,
    systemSwitcher,
    uncertaintyBanner,
    mainStage,
    // Below the chart, so the plate and its facts keep the first screen.
    renderPrimer({ person: contractPerson, envelope: chartEnv }),
    optIn.strip,
    quietNote
  );

  container.append(wrapper);

  let cleanedUp = false;
  const unsubTheme = onThemeChange(() => {
    if (!wrapper.isConnected) {
      cleanup();
      return;
    }
    activeHandle?.refreshTheme?.();
  });
  function cleanup() {
    if (cleanedUp) return;
    cleanedUp = true;
    unsubTheme();
    activeHandle?.destroy?.();
    threadHandle.destroy();
  }
  activeViewCleanup = cleanup;

  // Lazy post-paint timing summary (and Vedic Dasha strip) so plate + base facts paint immediately
  requestAnimationFrame(() => setTimeout(() => {
    if (!wrapper.isConnected) return;
    const timingHero = heroTiming();
    for (const cb of eraReadyCallbacks.splice(0)) {
      try { cb(timingEraCache); } catch {}
    }
    // Warm the shared calculation the Thread reads, so the first panel opens without a wait.
    setTimeout(() => {
      if (wrapper.isConnected) {
        try { threadHandle.sharedCalc(); } catch {}
      }
    }, 0);
    if (!timingHero) return;
    try {
      optIn.setTimingText(formatSubtleTimingLine(timingHero, { system: sys, asOf }));
      if (sys !== 'vedic') dateQuietSky(optIn, timingHero, { isLive: () => wrapper.isConnected, system: sys, person: contractPerson, now, asOf, houseSystem, origin });
    } catch {}
  }, 0));
}

// ===========================================================================
// All Systems (`/compare`): five plates, then the planet tracer
// ===========================================================================

/** Scroll the first ochre-lit plate element into view ('peek': into the top of the screen above a half sheet). */
function scrollToFirstLit(mode = 'start') {
  const lit = document.querySelector('[data-plate-card] .is-lit');
  if (!lit) return;
  if (mode === 'peek') {
    const top = lit.getBoundingClientRect().top;
    window.scrollBy({ top: top - window.innerHeight * 0.18, behavior: 'smooth' });
  } else {
    lit.closest('[data-plate-card]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

/**
 * Open the "Why am I seeing this?" provenance drawer: lights the Planetary Chord across the
 * mounted plates and lists the plates that have nothing to light (gaps).
 */
function openWhyDrawer({ chapter, quietInsight, profileEnv, chordBus, onCloseClear = false, houseSystem = null, compare = null }) {
  let chordResult = { targets: null, gaps: [], litCounts: {} };
  if (chapter) {
    chordResult = chordBus.illuminate(chapter, profileEnv);
  } else if (quietInsight) {
    chordResult = chordBus.illuminate('sun', profileEnv);
  }

  const backdrop = el('div', {
    className: 'drawer-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': 'Why am I seeing this?',
    dataset: { drawer: 'why' }
  });
  const panel = el('div', { className: 'drawer-panel' });
  const closeBtn = el('button', { type: 'button', className: 'btn btn-ghost btn-sm', onClick: close }, 'Close');

  const body = el('div', { className: 'sheet-body' });
  const asOf = getTodayIso();
  dismissToast();

  if (chapter) {
    const lead = chapter.lenses?.[0];
    const entries = getEditorialForChapter(chapter, profileEnv);
    const primary = entries[0] || null;
    // The answer first, in one calm sentence; ids and the score sit in a quiet disclosure.
    const leadSentence = chapterLeadSentence(chapter, asOf);
    if (leadSentence) body.append(el('p', { className: 'why-lead', dataset: { role: 'why-lead' } }, leadSentence));

    const orbWhen = lead?.date === asOf ? 'today' : `on ${formatIsoDateShort(lead?.date)}`;
    const factLine = lead
      ? `${lead.label}${lead.orbDeg != null ? ` · ${lead.orbDeg}° from exact ${orbWhen}, ${lead.applying ? 'closing' : 'widening'}` : ''}`
      : chapter.editorialId;

    body.append(
      el('section', { className: 'why-section' },
        el('div', { className: 'kicker' }, '1. Astronomical Fact'),
        el('p', { className: 'tabular' }, factLine),
        el('details', { className: 'why-evidence', dataset: { role: 'why-evidence' } },
          el('summary', {}, 'Astronomical evidence & IDs'),
          el('dl', { className: 'kv-list' },
            el('dt', {}, 'Chapter'),
            el('dd', { className: 'mono why-id' }, chapter.id),
            el('dt', {}, 'Phase'),
            el('dd', {}, chapter.phase),
            el('dt', {}, 'Score'),
            el('dd', { className: 'tabular' }, `${chapter.score}`),
            ...(chapter.lenses || []).flatMap((l) => l.factId
              ? [el('dt', {}, PLATE_LABELS[l.system] || l.system), el('dd', { className: 'mono why-id' }, l.factId)]
              : [])
          )
        )
      )
    );

    const passItems = [el('li', { className: 'tabular' }, el('strong', {}, 'Window: '), humanChapterDates(chapter))];
    if (chapter.peaks?.length) {
      chapter.peaks.forEach((pk, idx) => {
        passItems.push(el('li', { className: 'tabular' },
          el('strong', {}, chapter.peaks.length > 1 ? `Pass ${idx + 1} exact: ` : 'Exact peak: '),
          formatIsoDateShort(pk)
        ));
      });
    }
    body.append(
      el('section', { className: 'why-section' },
        el('div', { className: 'kicker' }, '2. Passes & Dates'),
        el('ul', { className: 'pass-list' }, ...passItems)
      )
    );

    const p = profileEnv.provenance;
    const f = profileEnv.frames;
    body.append(
      el('section', { className: 'why-section' },
        el('div', { className: 'kicker' }, '3. How It Was Computed'),
        el('dl', { className: 'kv-list' },
          el('dt', {}, 'Frames'),
          el('dd', {}, `Western & HD: ${f.tropical.label} · Jyotish: ${f.vedic.label} (${f.vedic.offsetDeg}° offset)`),
          el('dt', {}, 'House system'),
          el('dd', {}, formatHouseSystem(p.houseSystem) || 'Omitted (no birth place or time)'),
          el('dt', {}, 'Engine'),
          el('dd', { className: 'mono' }, `${p.engine} · ${p.ephemeris}`),
          el('dt', {}, 'Birth time'),
          el('dd', {}, profileEnv.uncertainty.brief)
        )
      )
    );

    body.append(
      el('section', { className: 'why-section' },
        el('div', { className: 'kicker' }, '4. Tradition Attribution'),
        el('p', {}, primary
          ? `${formatTraditionList(entries)} reads this passage under "${primary.headline}" (${primary.license || 'CC-BY-4.0'}).`
          : 'Facts only — no editorial prose entry is attached to this passage yet.'
        )
      )
    );

    // Chord lighting summary & gaps, from what actually lit on the mounted plates.
    const litCounts = chordResult.litCounts || {};
    const litSummary = Object.entries(litCounts)
      .filter(([, n]) => n > 0)
      .map(([s, n]) => `${PLATE_LABELS[s] || s} (${n})`);
    const gaps = PLATE_SYSTEMS
      .filter((s) => chordBus.plateHosts.has(s) && litCounts[s] === 0)
      .map((s) => plateGapText(s, chapter, profileEnv));

    body.append(
      el('section', { className: 'why-section' },
        el('div', { className: 'kicker' }, '5. Same Sky, Other Notations'),
        el('div', { className: 'card-sunken stack-2', dataset: { role: 'chord-status' } },
          el('div', { className: 'small' },
            el('strong', {}, 'Planetary Chord lit ochre: '),
            litSummary.length ? litSummary.join(' · ') : 'No mounted plate matched this target.'
          ),
          gaps.length
            ? el('ul', { className: 'gap-list', dataset: { role: 'chord-gaps' } }, ...gaps.map((g) => el('li', {}, g)))
            : null,
          litSummary.length
            ? el('button', {
                type: 'button',
                className: 'btn btn-subtle btn-sm',
                dataset: { action: 'view-lit-plates' },
                onClick: () => {
                  close();
                  scrollToFirstLit('start');
                }
              }, 'See the lit plates')
            : null
        )
      )
    );
  } else {
    const p = profileEnv.provenance;
    body.append(
      el('section', { className: 'why-section' },
        el('div', { className: 'kicker' }, 'Provenance'),
        el('dl', { className: 'kv-list' },
          el('dt', {}, 'Engine'),
          el('dd', { className: 'mono' }, `${p.engine} · ${p.ephemeris}`),
          el('dt', {}, 'Birth time'),
          el('dd', {}, profileEnv.uncertainty.brief),
          el('dt', {}, 'Envelope ID'),
          el('dd', { className: 'mono' }, profileEnv.id)
        )
      )
    );
  }

  body.append(
    el('section', { className: 'why-section' },
      buildAskPanel({
        envelope: profileEnv,
        targetLabel: chapter?.lenses?.[0]?.label || 'Chart comparison',
        chapterId: chapter?.id || null,
        cardTask: 'chapter',
        houseSystem,
        compare
      })
    )
  );

  const handle = el('button', {
    type: 'button',
    className: 'sheet-handle',
    'aria-label': 'Close the evidence sheet',
    dataset: { action: 'why-sheet-handle' },
    onClick: close
  });
  panel.append(
    handle,
    el('div', { className: 'sheet-head' },
      el('div', {},
        el('div', { className: 'kicker' }, 'Inspectable Evidence'),
        el('h2', { className: 'sheet-title' }, 'Why am I seeing this?')
      ),
      closeBtn
    ),
    body
  );
  backdrop.append(panel);
  // On a phone the drawer is a half-height bottom sheet; bring the first lit plate into the strip
  // of page the sheet leaves visible, so the ochre shows.
  if (window.matchMedia('(max-width: 640px)').matches) requestAnimationFrame(() => scrollToFirstLit('peek'));

  function onKey(e) {
    if (e.key === 'Escape') close();
  }
  function close() {
    document.removeEventListener('keydown', onKey);
    if (onCloseClear) chordBus.clearAll();
    backdrop.remove();
  }
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(backdrop);
  return { close };
}

export function renderCompareView(container, { focusChapterId = null } = {}) {
  teardownActiveView();
  closeDetail();
  hideTooltip();
  clear(container);
  const personRecord = getActivePerson();
  if (!personRecord) {
    navigate('/', { replace: true });
    return;
  }

  const state = getState();
  const prefs = state.prefs;
  const now = getNow();
  const asOf = getTodayIso();
  const contractPerson = toContractPerson(personRecord);
  const origin = window.location.origin;

  let hdCompare = getHdCompare();
  let gkCodonRings = false;
  let houseSystem = prefs.houseSystem || 'whole-sign';
  let vedicStyle = prefs.vedicStyle || 'south';
  let placesPlanet = '';
  let selectedChordBody = null;

  // Everything below reads one calculation, redone only when the houses or the HD frame change.
  const shared = () => computeShared({ person: contractPerson, asOf, houseSystem, compare: hdCompare });

  function buildSystemEnv(system) {
    return buildEnvelope({
      kind: 'chart',
      system,
      person: contractPerson,
      now,
      asOf,
      detail: 'full',
      ...(system === 'hd' ? { compare: hdCompare } : {}),
      ...(system === 'tropical' ? { houseSystem } : {}),
      corpus: getContractCorpus() || undefined,
      origin,
      computed: shared().forSystem(system)
    });
  }

  function buildChordEnv(body) {
    return buildEnvelope({
      kind: 'chord',
      body: body === 'north-node' ? 'northNode' : body,
      person: contractPerson,
      now,
      asOf,
      detail: 'standard',
      houseSystem,
      corpus: getContractCorpus() || undefined,
      origin,
      computed: shared().natal
    });
  }

  function buildCompareProfile(corpusOpt = getContractCorpus() || undefined) {
    return buildEnvelope({
      kind: 'profile',
      person: contractPerson,
      now,
      asOf,
      detail: 'standard',
      houseSystem,
      compare: hdCompare,
      corpus: corpusOpt,
      origin,
      computed: shared().timed
    });
  }

  let profileEnv = buildCompareProfile();
  let profileEnvHasCorpus = isCorpusLoaded();

  const findActiveChapter = (env) => (focusChapterId
    ? env.data.chapters.find((c) => c.id === focusChapterId)
    : null)
    || (env.data.rightNow.chapterId
      ? env.data.chapters.find((c) => c.id === env.data.rightNow.chapterId)
      : null);
  let activeChapter = findActiveChapter(profileEnv);

  const chordBus = new ChordBus();
  chordBus.setEnvelope(profileEnv);

  // Same as readyChartEnv: load the corpus on demand and rebuild the profile with it.
  async function readyProfileEnv() {
    if (!profileEnvHasCorpus) {
      try { await loadCorpus(); } catch { return profileEnv; }
      profileEnv = buildCompareProfile();
      profileEnvHasCorpus = true;
      activeChapter = findActiveChapter(profileEnv) || activeChapter;
      chordBus.setEnvelope(profileEnv);
    }
    return profileEnv;
  }

  // A house-system or HD-frame change rebuilds the profile too, so Ask, prompt cards, exports and the
  // Why drawer all read the chart on screen.
  function rebuildProfile() {
    profileEnv = buildCompareProfile();
    profileEnvHasCorpus = isCorpusLoaded();
    activeChapter = findActiveChapter(profileEnv) || activeChapter;
    chordBus.setEnvelope(profileEnv);
  }

  const rerenderSelf = () => renderCompareView(container, { focusChapterId });
  const baseName = `${seg(personRecord.name || 'chart')}-compare`;

  const identityBar = buildChartHeader({
    personRecord,
    envelope: profileEnv,
    onAsk: async () => openAskDrawer({
      envelope: await readyProfileEnv(),
      targetLabel: `${personRecord.name || 'Birth Chart'} · All Systems`,
      cardTask: 'chapter',
      person: personRecord,
      focus: { kind: 'profile' },
      houseSystem,
      compare: hdCompare
    }),
    notesAnchor: { label: 'All Systems', date: asOf },
    isEphemeral: Boolean(state.ephemeralPerson),
    onSaveEphemeral: () => {
      savePerson(personRecord, { makeActive: true });
      showToast(`Saved ${personRecord.name || 'chart'} to this device.`);
      rerenderSelf();
    },
    onEdited: rerenderSelf,
    onSwitched: rerenderSelf,
    exportHandlers: {
      onSavePng: null,
      onDownloadJson: async () => {
        const text = await richExport({ contractPerson, system: null, houseSystem, hdCompare, format: 'json' });
        downloadTextFile(`${baseName}.json`, text, 'application/json;charset=utf-8');
        showToast('JSON downloaded (all 5 systems, full detail + tradition notes).');
      },
      onDownloadMd: async () => {
        const text = await richExport({ contractPerson, system: null, houseSystem, hdCompare, format: 'md' });
        downloadTextFile(`${baseName}.md`, text, 'text/markdown;charset=utf-8');
        showToast('Markdown downloaded (all 5 systems, full detail + tradition notes).');
      },
      onCopyForAi: async () => {
        await readyProfileEnv();
        openPromptCardSheet({
          task: 'chapter',
          envelope: profileEnv,
          chapterId: activeChapter?.id || null
        });
      },
      onOpenOptions: (triggerEl) => openExportOptions({
        personRecord,
        contractPerson,
        currentSystem: null,
        currentLabel: 'All Systems',
        houseSystem,
        hdCompare,
        triggerEl
      }),
      onCopyShareLink: () => openShareSheet({ route: 'chart', person: contractPerson, ref: profileEnv.subject.ref, frame: hdCompare || null })
    }
  });

  const systemSwitcher = buildSystemSwitcher('compare');
  const uncertaintyBanner = buildUncertaintyBanner(personRecord, profileEnv, rerenderSelf);

  // Planetary Chord strip + the Tracing readout (one position, five systems)
  const chordSvgHost = el('div', { className: 'chord-svg-host' });
  const chordNotationsHost = el('div', { className: 'chord-notations hidden', dataset: { role: 'chord-notations' } });
  const chordClearBtn = el('button', {
    type: 'button',
    className: 'btn btn-ghost btn-sm hidden',
    onClick: () => {
      selectedChordBody = null;
      chordBus.clearAll();
      renderChordStrip();
    }
  }, 'Clear highlight');

  const whyBtn = el('button', {
    type: 'button',
    className: 'btn btn-subtle btn-sm',
    dataset: { action: 'why-seeing-this' },
    onClick: async () => {
      await readyProfileEnv();
      openWhyDrawer({
        houseSystem,
        compare: hdCompare,
        chapter: activeChapter,
        quietInsight: leadInsightEntry(profileEnv).factId,
        profileEnv,
        chordBus
      });
    }
  }, 'Why / Evidence');

  // One short placement per system for the traced body: the readout strip and each plate's pill.
  const TRACE_ORDER = ['tropical', 'hd', 'gk', 'places', 'vedic'];
  const chordPills = new Map();
  function chordPill(system) {
    const pill = el('span', { className: 'chord-pill hidden', dataset: { role: 'chord-pill', system } });
    chordPills.set(system, pill);
    return pill;
  }
  function updateChordPills(chordEnv, label) {
    const bySystem = new Map((chordEnv?.data?.notations || []).map((n) => [n.system, n]));
    const bodyGlyph = chordEnv ? glyph(chordEnv.data?.body || selectedChordBody) : '';
    const prefix = bodyGlyph ? `${bodyGlyph} ${label}` : label;
    for (const [system, pill] of chordPills) {
      if (!chordEnv) {
        pill.textContent = '';
        pill.classList.add('hidden');
        continue;
      }
      const text = tracedText(bySystem.get(system));
      pill.textContent = text ? `${prefix}: ${text}` : `${prefix}: not mapped here`;
      pill.classList.toggle('is-unmapped', !text);
      pill.classList.remove('hidden');
    }
  }

  function renderChordStrip() {
    const chordEnv = selectedChordBody ? buildChordEnv(selectedChordBody) : profileEnv;

    const svgStr = renderChordStripSVG(profileEnv, {
      selected: selectedChordBody || undefined,
      columns: window.innerWidth >= 700 ? 11 : 6,
      showName: false,
      showHeader: false,
      theme: getResolvedTheme()
    });
    mountSvg(chordSvgHost, svgStr);
    chordBus.registerChordStrip(chordSvgHost);
    chordClearBtn.classList.toggle('hidden', !selectedChordBody);

    chordSvgHost.querySelectorAll('[data-chord-body]').forEach((chip) => {
      const toggleChip = () => {
        const bodyId = chip.getAttribute('data-chord-body');
        selectedChordBody = selectedChordBody === bodyId ? null : bodyId;
        if (selectedChordBody) chordBus.illuminate(selectedChordBody, profileEnv);
        else chordBus.clearAll();
        renderChordStrip();
      };
      chip.addEventListener('click', toggleChip);
      chip.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggleChip();
        }
      });
    });

    clear(chordNotationsHost);
    if (selectedChordBody && chordEnv.kind === 'chord') {
      const label = BODY_NAME[chordEnv.data.body] || selectedChordBody;
      const bySystem = new Map((chordEnv.data.notations || []).map((n) => [n.system, n]));
      const where = tracingWhere(chordEnv);
      updateChordPills(chordEnv, label);
      chordNotationsHost.classList.remove('hidden');
      chordNotationsHost.append(
        el('div', { className: 'row-between' },
          el('p', { className: 'chord-tracing-title', dataset: { role: 'chord-tracing' } },
            el('span', { className: 'kicker' }, 'Tracing'),
            el('strong', { className: 'tabular' }, `${label}${where ? ` · ${where}` : ''}`)
          ),
          el('button', {
            type: 'button',
            className: 'btn btn-subtle btn-sm',
            dataset: { action: 'chord-prompt-card' },
            onClick: async () => {
              // The strip may have been drawn before the corpus loaded: rebuild with it.
              let envForCard = chordEnv;
              const body = selectedChordBody; // the user may pick another body while this loads
              try {
                await loadCorpus();
                envForCard = buildChordEnv(body);
              } catch {}
              openPromptCardSheet({ task: 'chord', envelope: envForCard });
            }
          }, 'Copy for AI')
        ),
        el('div', { className: 'chord-notation-grid chord-trace-strip' },
          ...TRACE_ORDER.map((system) => {
            const n = bySystem.get(system);
            const text = tracedText(n);
            const rawNote = n?.note && text ? n.note : '';
            const shortNote = system === 'hd' && rawNote.length > 50
              ? 'Design = 88° solar arc earlier'
              : rawNote;
            return el('button', {
              type: 'button',
              className: `chord-notation-cell${text ? '' : ' is-unmapped'}`,
              dataset: { traceSystem: system },
              title: rawNote ? `${PLATE_LABELS[system] || system} — ${rawNote}` : `Jump to ${PLATE_LABELS[system] || system} plate`,
              onClick: () => {
                const card = plateGrid.querySelector(`[data-plate-card="${system}"]`);
                if (!card) return;
                card.scrollIntoView({ behavior: 'smooth', block: 'center' });
                card.classList.remove('chord-jump-flash');
                void card.offsetWidth;
                card.classList.add('chord-jump-flash');
                setTimeout(() => card.classList.remove('chord-jump-flash'), 1200);
              }
            },
              el('span', { className: 'chord-notation-sys' }, PLATE_LABELS[system] || system),
              el('span', { className: 'chord-notation-val tabular' }, text || `not mapped in ${PLATE_LABELS[system] || system}`),
              shortNote ? el('span', { className: 'chord-notation-note small muted', title: rawNote }, shortNote) : null
            );
          })
        ),
        ...(chordEnv.data.differs || []).map((msg) => el('div', { className: 'chord-differs' }, msg))
      );
    } else {
      updateChordPills(null);
      chordNotationsHost.classList.add('hidden');
    }
  }

  const chordPanel = el('section', { className: 'chord-panel', dataset: { role: 'chord-panel' } },
    el('div', { className: 'chord-panel-head' },
      el('div', { className: 'chord-panel-intro' },
        el('h2', { className: 'chord-panel-title' }, 'Trace one planet across all 5 systems'),
        el('p', { className: 'small muted' }, 'Select any planet below to highlight where that exact sky position appears in Astrology, Human Design, Gene Keys, Astrocartography, and Vedic.')
      ),
      el('div', { className: 'row-wrap' }, chordClearBtn, whyBtn)
    ),
    chordSvgHost,
    chordNotationsHost
  );

  // Five drawn vector SVG plates
  const plateGrid = el('div', { className: 'plate-grid', dataset: { role: 'plate-grid' } });
  const plateGapNotes = new Map();
  function gapNote(system) {
    const note = el('p', { className: 'plate-gap-note hidden', dataset: { role: 'plate-gap', system } });
    plateGapNotes.set(system, note);
    return note;
  }

  chordBus.subscribe((snap) => {
    const counts = snap.activeTarget ? litCountsOf(chordBus) : {};
    for (const [system, note] of plateGapNotes) {
      const show = Boolean(snap.activeTarget) && counts[system] === 0;
      note.textContent = show ? plateGapText(system, snap.activeTarget, profileEnv) : '';
      note.classList.toggle('hidden', !show);
    }
    // A lit plate gets an ochre frame and quiets its other marks, so the traced point stands out.
    plateGrid.classList.toggle('chord-tracing', Boolean(snap.activeTarget));
    for (const card of plateGrid.querySelectorAll('[data-plate-card]')) {
      card.classList.toggle('chord-lit', Boolean(snap.activeTarget) && (counts[card.dataset.plateCard] || 0) > 0);
    }
  });

  const timingHeroEnv = buildEnvelope({
    kind: 'timing',
    person: contractPerson,
    now,
    asOf,
    detail: 'standard',
    scan: 'hero',
    houseSystem,
    corpus: getContractCorpus() || undefined,
    origin,
    computed: shared().timed
  });

  let hdEnv = buildSystemEnv('hd');
  const gkEnv = buildSystemEnv('gk');
  let tropicalEnv = buildSystemEnv('tropical');
  const vedicEnv = buildSystemEnv('vedic');
  const placesEnv = buildSystemEnv('places');

  const openLink = (slug) => el('a', { href: `/${slug}`, className: 'btn-text plate-open', 'aria-label': `Open ${systemBySlug(slug).label}` }, 'Open →');

  // One plain line under each plate's title: what this system says, or what it still needs.
  const plateLineEl = (system) => el('p', { className: 'plate-line', dataset: { role: 'plate-line', system } },
    plateLine(system, profileEnv, placesEnv));
  // The Human Design plate can draw a sidereal comparison; its line then reads the same frame.
  const hdLine = plateLineEl('hd');
  function renderHdLine() {
    const compared = hdCompare ? profileEnv.data.compare?.facts.hd : null;
    hdLine.textContent = plateLine('hd', compared
      ? { ...profileEnv, data: { ...profileEnv.data, systems: { ...profileEnv.data.systems, hd: compared } } }
      : profileEnv);
  }

  // 1. HD plate
  // The card above each plate carries its title and frame badge, so the plate on screen draws no
  // heading of its own; Save PNG renders the full plate so the file stands alone.
  const fullPlate = {};
  const hdSvgHost = el('figure', { className: 'plate-figure', dataset: { system: 'hd' } });
  const hdBadgeSlot = el('span', {});
  const hdCompareSelect = el('select', {
    className: 'select',
    'aria-label': 'Human Design sidereal comparison frame',
    dataset: { control: 'hd-compare' },
    onChange: (e) => {
      hdCompare = e.target.value || null;
      setFrameOverride(null);
      updatePrefs({ hdCompare });
      hdEnv = buildSystemEnv('hd');
      rebuildProfile();
      renderHdPlate();
      renderChordStrip();
      chordBus.reapply();
    }
  }, ...SIDEREAL_OPTIONS.map((o) => el('option', { value: o.value, selected: (hdCompare || '') === o.value }, o.label)));

  function renderHdPlate() {
    fullPlate.hd = (o) => renderBodygraphPlate(hdEnv, { frame: hdCompare ? 'compare' : undefined, showName: false, ...o });
    mountSvg(hdSvgHost, fullPlate.hd({ showHeader: false, theme: getResolvedTheme() }));
    chordBus.registerPlate('hd', hdSvgHost);
    renderHdLine();
    clear(hdBadgeSlot);
    if (hdCompare && hdEnv.data.compare) {
      hdBadgeSlot.append(
        el('span', { className: 'badge badge-sidereal', dataset: { role: 'sidereal-compare-badge' } },
          `Sidereal comparison: ${hdEnv.data.compare.frame.label} (${hdEnv.data.compare.frame.offsetDeg}°)`
        )
      );
    } else {
      hdBadgeSlot.append(el('span', { className: 'badge' }, 'Tropical'));
    }
  }

  const hdCard = el('article', { className: 'plate-card', dataset: { plateCard: 'hd' } },
    el('div', { className: 'plate-head' },
      el('div', { className: 'plate-title-group' },
        el('a', { href: '/human-design', className: 'plate-title-link' }, el('h2', { className: 'plate-title' }, 'Human Design')),
        hdBadgeSlot,
        chordPill('hd')
      ),
      hdLine
    ),
    hdSvgHost,
    gapNote('hd'),
    el('div', { className: 'plate-foot' },
      el('div', { className: 'plate-controls' }, hdCompareSelect),
      el('button', { type: 'button', className: 'btn btn-ghost btn-sm', onClick: () => savePlatePng(fullPlate.hd({ highlight: selectedChordBody || undefined }), `${seg(personRecord.name || 'chart')}-human-design.png`) }, 'Save PNG'),
      openLink('human-design')
    )
  );

  // 2. Gene Keys plate
  const gkSvgHost = el('figure', { className: 'plate-figure', dataset: { system: 'gk' } });
  const gkRingBtn = el('button', {
    type: 'button',
    className: 'btn btn-subtle btn-sm',
    dataset: { control: 'gk-codon-rings' },
    onClick: () => {
      gkCodonRings = !gkCodonRings;
      gkRingBtn.textContent = gkCodonRings ? 'Hide Codon Rings' : 'Codon Rings';
      renderGkPlate();
      chordBus.reapply();
    }
  }, 'Codon Rings');
  function renderGkPlate() {
    fullPlate.gk = (o) => renderGeneKeysPlate(gkEnv, { codonRings: gkCodonRings, showName: false, ...o });
    mountSvg(gkSvgHost, fullPlate.gk({ showHeader: false, theme: getResolvedTheme() }));
    chordBus.registerPlate('gk', gkSvgHost);
  }
  const gkCard = el('article', { className: 'plate-card', dataset: { plateCard: 'gk' } },
    el('div', { className: 'plate-head' },
      el('div', { className: 'plate-title-group' },
        el('a', { href: '/gene-keys', className: 'plate-title-link' }, el('h2', { className: 'plate-title' }, 'Gene Keys')),
        el('span', { className: 'badge' }, 'Numbers & Lines'),
        chordPill('gk')
      ),
      plateLineEl('gk')
    ),
    gkSvgHost,
    gapNote('gk'),
    el('div', { className: 'plate-foot' },
      el('div', { className: 'plate-controls' }, gkRingBtn),
      el('button', { type: 'button', className: 'btn btn-ghost btn-sm', onClick: () => savePlatePng(fullPlate.gk({ highlight: selectedChordBody || undefined, theme: 'light' }), `${seg(personRecord.name || 'chart')}-gene-keys.png`) }, 'Save PNG'),
      openLink('gene-keys')
    )
  );

  // 3. Tropical Astrology plate
  const tropSvgHost = el('figure', { className: 'plate-figure', dataset: { system: 'tropical' } });
  const houseSelect = el('select', {
    className: 'select',
    'aria-label': 'Tropical house system',
    dataset: { control: 'house-system' },
    onChange: (e) => {
      houseSystem = e.target.value;
      updatePrefs({ houseSystem });
      tropicalEnv = buildSystemEnv('tropical');
      rebuildProfile();
      renderTropicalPlate();
      renderChordStrip();
      chordBus.reapply();
    }
  },
    el('option', { value: 'whole-sign', selected: houseSystem === 'whole-sign' }, 'Whole Sign'),
    el('option', { value: 'placidus', selected: houseSystem === 'placidus' }, 'Placidus')
  );
  function renderTropicalPlate() {
    fullPlate.tropical = (o) => renderTropicalWheelPlate(tropicalEnv, { showName: false, activeChapter: activeChapter || undefined, ...o });
    mountSvg(tropSvgHost, fullPlate.tropical({ showHeader: false, theme: getResolvedTheme() }));
    chordBus.registerPlate('tropical', tropSvgHost);
  }
  const tropCard = el('article', { className: 'plate-card', dataset: { plateCard: 'tropical' } },
    el('div', { className: 'plate-head' },
      el('div', { className: 'plate-title-group' },
        el('a', { href: '/astrology', className: 'plate-title-link' }, el('h2', { className: 'plate-title' }, 'Astrology')),
        el('span', { className: 'badge' }, 'Tropical'),
        chordPill('tropical')
      ),
      plateLineEl('tropical')
    ),
    tropSvgHost,
    gapNote('tropical'),
    el('div', { className: 'plate-foot' },
      el('div', { className: 'plate-controls' }, houseSelect),
      el('button', { type: 'button', className: 'btn btn-ghost btn-sm', onClick: () => savePlatePng(fullPlate.tropical({ highlight: selectedChordBody || undefined }), `${seg(personRecord.name || 'chart')}-astrology.png`) }, 'Save PNG'),
      openLink('astrology')
    )
  );

  // 4. Vedic plate
  const vedicSvgHost = el('figure', { className: 'plate-figure', dataset: { system: 'vedic' } });
  const vedicStyleSelect = el('select', {
    className: 'select',
    'aria-label': 'Vedic chart layout style',
    dataset: { control: 'vedic-style' },
    onChange: (e) => {
      vedicStyle = e.target.value;
      updatePrefs({ vedicStyle });
      renderVedicPlateLocal();
      chordBus.reapply();
    }
  },
    el('option', { value: 'south', selected: vedicStyle === 'south' }, 'South Indian'),
    el('option', { value: 'north', selected: vedicStyle === 'north' }, 'North Indian')
  );
  function renderVedicPlateLocal() {
    fullPlate.vedic = (o) => renderVedicPlate(vedicEnv, { style: vedicStyle, timing: timingHeroEnv, showName: false, ...o });
    mountSvg(vedicSvgHost, fullPlate.vedic({ showHeader: false, theme: getResolvedTheme() }));
    chordBus.registerPlate('vedic', vedicSvgHost);
  }
  const vedicCard = el('article', { className: 'plate-card', dataset: { plateCard: 'vedic' } },
    el('div', { className: 'plate-head' },
      el('div', { className: 'plate-title-group' },
        el('a', { href: '/vedic', className: 'plate-title-link' }, el('h2', { className: 'plate-title' }, 'Vedic (Jyotish)')),
        el('span', { className: 'badge badge-sidereal' }, `Lahiri · ${vedicEnv.frames.vedic.offsetDeg}°`),
        chordPill('vedic')
      ),
      plateLineEl('vedic')
    ),
    vedicSvgHost,
    gapNote('vedic'),
    el('div', { className: 'plate-foot' },
      el('div', { className: 'plate-controls' }, vedicStyleSelect),
      el('button', { type: 'button', className: 'btn btn-ghost btn-sm', onClick: () => savePlatePng(fullPlate.vedic({ highlight: selectedChordBody || undefined }), `${seg(personRecord.name || 'chart')}-vedic.png`) }, 'Save PNG'),
      openLink('vedic')
    )
  );

  // 5. Astrocartography plate
  const placesSvgHost = el('figure', { className: 'plate-figure', dataset: { system: 'places' } });
  const placesOmitted = placesEnv.data.facts.length === 0;
  const placesSelect = el('select', {
    className: 'select',
    'aria-label': 'Filter Astrocartography by planet',
    dataset: { control: 'places-planet' },
    onChange: (e) => {
      placesPlanet = e.target.value;
      renderPlacesPlateLocal();
      chordBus.reapply();
    }
  }, ...PLACES_PLANETS.map((p) => el('option', { value: p.value, selected: placesPlanet === p.value }, p.label)));
  function renderPlacesPlateLocal() {
    // Wide only where the card spans two columns (app.css .plate-card-wide); narrower, the labels would shrink.
    const targetW = window.innerWidth >= 1024 ? 900 : 400;
    fullPlate.places = (o) => renderPlacesPlate(placesEnv, { planet: placesPlanet || undefined, width: targetW, showName: false, ...o });
    mountSvg(placesSvgHost, fullPlate.places({ showHeader: false, theme: getResolvedTheme() }));
    chordBus.registerPlate('places', placesSvgHost);
  }
  const placesCard = el('article', { className: 'plate-card plate-card-wide', dataset: { plateCard: 'places' } },
    el('div', { className: 'plate-head' },
      el('div', { className: 'plate-title-group' },
        el('a', { href: '/astrocartography', className: 'plate-title-link' }, el('h2', { className: 'plate-title' }, 'Astrocartography')),
        el('span', { className: 'badge' }, placesOmitted ? 'Needs birth time' : 'Geographic'),
        chordPill('places')
      ),
      plateLineEl('places')
    ),
    placesSvgHost,
    gapNote('places'),
    el('div', { className: 'plate-foot' },
      placesOmitted ? null : el('div', { className: 'plate-controls' }, placesSelect),
      el('button', { type: 'button', className: 'btn btn-ghost btn-sm', onClick: () => savePlatePng(fullPlate.places({ highlight: selectedChordBody || undefined }), `${seg(personRecord.name || 'chart')}-astrocartography.png`) }, 'Save PNG'),
      openLink('astrocartography')
    )
  );

  // Canonical system order. On a wide screen: three across, then Places over two columns beside Vedic.
  plateGrid.append(tropCard, hdCard, gkCard, placesCard, vedicCard);
  renderHdPlate();
  renderGkPlate();
  renderTropicalPlate();
  renderVedicPlateLocal();
  renderPlacesPlateLocal();
  renderChordStrip();

  const optIn = buildOptInStrip({
    personRecord,
    asOf,
    readyEnvelope: readyProfileEnv,
    systemLabel: 'All Systems',
    cardTask: 'chapter',
    renderInterpretationContent: () => {
      const blocks = [];
      if (activeChapter) {
        const entry = getEditorialForChapter(activeChapter, profileEnv)[0];
        if (entry?.headline) {
          blocks.push(
            el('article', { className: 'interp-item' },
              el('div', { className: 'interp-head' },
                el('strong', { className: 'serif' }, `${entry.headline} (${humanChapterDates(activeChapter)})`),
                el('span', { className: 'small muted hex-tradition' }, traditionName(entry.tradition))
              ),
              el('p', { className: 'small' }, entry.tension),
              entry.question ? el('p', { className: 'interp-question' }, entry.question) : null
            )
          );
        }
      } else {
        const { entry } = leadInsightEntry(profileEnv);
        if (entry?.headline) {
          blocks.push(
            el('article', { className: 'interp-item' },
              el('div', { className: 'interp-head' },
                el('strong', { className: 'serif' }, entry.headline),
                el('span', { className: 'small muted hex-tradition' }, traditionName(entry.tradition))
              ),
              el('p', { className: 'small' }, entry.tension),
              entry.question ? el('p', { className: 'interp-question' }, entry.question) : null
            )
          );
        }
      }
      return blocks.length
        ? el('div', { className: 'interp-list' }, ...blocks)
        : el('p', { className: 'small muted' }, 'No optional editorial notes available for this date.');
    }
  });
  optIn.setTimingText(formatSubtleTimingLine(timingHeroEnv, { system: 'hd', asOf }));

  const quietNote = state.auth.unreachable
    ? el('div', { className: 'quiet-device-note' }, accountOutageNotice({ onBack: () => container.isConnected && renderCompareView(container, { focusChapterId }) }))
    : !state.auth.authenticated
      ? el('p', { className: 'quiet-device-note' },
          'Saved on this device. ',
          el('a', { href: signInHref() }, 'Sign in to keep it everywhere.')
        )
      : null;

  const compareShell = el('div', { className: 'chart-shell', dataset: { view: 'compare', route: 'compare' } },
    identityBar,
    systemSwitcher,
    renderPrimer({ person: contractPerson, welcome: true, envelope: profileEnv }),
    uncertaintyBanner,
    plateGrid,
    chordPanel,
    optIn.strip,
    quietNote
  );
  container.append(compareShell);
  requestAnimationFrame(() => dateQuietSky(optIn, timingHeroEnv, {
    isLive: () => compareShell.isConnected, system: 'hd', person: contractPerson, now, asOf, houseSystem, origin
  }));

  const unsubCompareTheme = onThemeChange(() => {
    if (!compareShell.isConnected) {
      unsubCompareTheme();
      return;
    }
    renderHdPlate();
    renderGkPlate();
    renderTropicalPlate();
    renderVedicPlateLocal();
    renderPlacesPlateLocal();
    renderChordStrip();
    chordBus.reapply();
  });
  activeViewCleanup = () => unsubCompareTheme();
}

// ===========================================================================
// Shared Pure Helpers (also imported by timing.js & folio-print.js)
// ===========================================================================

export function humanChapterDates(c) {
  if (c.datePrecision === 'month') return formatChapterDates(c);
  const start = `${c.startOpen ? 'On or before ' : ''}${formatIsoDateShort(c.start)}`;
  const peaks = c.peaks?.length ? ` · ${c.peaks.length === 1 ? 'peak' : 'peaks'} ${c.peaks.map(formatIsoDateShort).join(', ')}` : '';
  const spread = c.datePrecision === 'approx' && c.dateSpreadDays > 0 ? ` (give or take ${c.dateSpreadDays} days)` : '';
  return `${start} — ${formatIsoDateShort(c.end)}${peaks}${spread}`;
}

export function leadInsightEntry(profileEnv) {
  const d = profileEnv?.data || {};
  const ref = d.timing?.natalInsightRef || d.rightNow?.natalInsightRef || d.natalInsightRef || null;
  const factId = ref?.factId || d.timing?.natalInsight || d.rightNow?.natalInsight || null;
  let editorialId = ref?.editorialId || null;
  if (!editorialId && factId) {
    const pools = [d.facts, ...Object.values(d.systems || {})].filter(Array.isArray);
    editorialId = pools.flat().find((f) => f?.id === factId)?.editorialId || null;
  }
  const entry = (editorialId && profileEnv.editorial?.[editorialId]?.headline ? profileEnv.editorial[editorialId] : null)
    || (editorialId ? resolveEntry(editorialId).entry : null);
  return { factId, editorialId, entry: entry?.headline ? entry : null };
}

const OUTER_BODIES = new Set(['uranus', 'neptune', 'pluto']);

function chordBodyOf(target) {
  if (target && typeof target === 'object') {
    const cause = String(target.cause || '');
    return cause.startsWith('sky.') ? cause.slice(4) : null;
  }
  return typeof target === 'string' ? targetBody(target) : null;
}

export function plateGapText(system, target, profileEnv) {
  const body = chordBodyOf(target);
  if (system === 'vedic' && body && OUTER_BODIES.has(body)) {
    return 'Vedic (Jyotish): traditional Jyotish does not use outer planets (Uranus, Neptune, Pluto), so nothing lights here.';
  }
  if (system === 'places' && !(profileEnv?.data?.systems?.places || []).length) {
    return 'Astrocartography: lines need a close birth time, so nothing lights here.';
  }
  return `${PLATE_LABELS[system] || system}: no matching placement on this plate for this event.`;
}

function litCountsOf(chordBus) {
  const counts = {};
  for (const sys of PLATE_SYSTEMS) {
    const host = chordBus.plateHosts.get(sys);
    if (host) counts[sys] = host.querySelectorAll('.is-lit').length;
  }
  return counts;
}
