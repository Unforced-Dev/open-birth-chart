/**
 * Now (`/timing`): the returning home. On top, always about today: the sky in one line, what is
 * active for you (or a Quiet Sky), what changed since your last visit, one question when a note
 * carries one, and the calendar feed and peak-chapter email (`now-home.js`).
 *
 * Below it, one ±366-day Time Travel scrubber shared by five lenses
 * (All | Astrology | Human Design | Gene Keys | Vedic).
 *
 * - All: Western slow-planet ruler and chapters, a compact Human Design & Gene Keys sky bar,
 *   and Vedic periods in a collapsed disclosure.
 * - Astrology: Western ruler, Right Now lead card, filterable chapters (`.ics` in the header).
 * - Human Design: the transit bodygraph open by default, transit channels, centers the sky
 *   defines, today's planetary gates and the next 30 days of gate shifts.
 * - Gene Keys: the Sun/Earth transit pulse, resonances with the 11 spheres, the Sun schedule.
 * - Vedic: Mahadasha and Antardasha as the hero, Dasha spans on the ruler, certainty notes.
 *
 * The lens comes from `?system=`, else the chart system last viewed, else All; switching keeps
 * the scrubbed date and rewrites `?system=` with replaceState. Zero inline `[style]`.
 */

import '../styles/hd-interactive.css';
import '../styles/timing-bond.css';
import '../styles/places-genekeys.css';
import '../lib/details/timing-details.js';
import '../lib/details/genekeys-details.js';

import { hashParam } from '../lib/router.js';
import {
  buildEnvelope,
  encodeShareUrl,
  timingOn,
  selectRightNow,
  parseId,
  computeAnnualProfection,
  extractPinnedRisingSign,
  limits
} from '@natal/contract';
import {
  el,
  appendChildren,
  clear,
  addDaysIso,
  diffDaysIso,
  formatIsoDateShort,
  showToast
} from '../lib/dom.js';
import {
  isCorpusLoaded,
  loadCorpus,
  getContractCorpus,
  resolveEntry,
  traditionName
} from '../lib/corpus.js';
import {
  getState,
  getActivePerson,
  getLivePeople,
  toContractPerson,
  getNow,
  getTodayIso,
  getLastActiveSystem
} from '../lib/store.js';
import { getResolvedTheme, onThemeChange } from '../lib/theme.js';
import {
  registerScope,
  unregisterScope,
  openDetail,
  refreshDetail
} from '../lib/detail-panel.js';
import { hideTooltip } from '../lib/tooltip.js';
import { renderInteractiveBodygraph, envelopeToHdModel } from '../components/hd-bodygraph.js';
import { buildTransitGraph } from '../lib/hd-transit-graph.js';
import { createTimingRuler } from '../components/timing-ruler.js';
import { PLANET_ORDER } from '../lib/hd-glossary.js';
import {
  skyOn,
  gkPulse,
  sunSchedule,
  upcomingGateShifts,
  hdSkyReport,
  gkSpheresOf,
  gkResonances
} from '../lib/sky-transits.js';
import {
  TIMING_SCOPE_LINES,
  TIMING_EMPTY_SCOPE_LINE,
  resolveTimingLens,
  isWesternChapter,
  dashaSpans,
  dashaOn,
  rulerOptionsForLens
} from '../lib/timing-lenses.js';
import {
  renderLensSwitcher,
  buildSkySummary,
  buildProfectionCard,
  isRisingCuspUncertain,
  buildHdLens,
  buildGkLens,
  buildVedicLens
} from './timing-lens-views.js';
import { openNoteModal } from './note-modal.js';
import { buildNowHome } from './now-home.js';
import {
  skyLine,
  activeItems,
  vedicItem,
  visitKey,
  readVisit,
  writeVisit,
  compareVisit,
  pickQuestion
} from '../lib/now.js';
import { openPromptCardSheet } from './prompt-cards.js';
import { openReadingSheet } from './readings.js';
import { humanChapterDates } from './folio.js';
import {
  chapterLeadSentence,
  joinHeadline,
  periodDates,
  periodTitle,
  titleCase,
  uncertaintySummary
} from '../lib/human.js';

const QUICK_JUMPS = Object.freeze([
  { label: '−3m', days: -90 },
  { label: '−1m', days: -30 },
  { label: 'Today', days: 0 },
  { label: '+1m', days: 30 },
  { label: '+3m', days: 90 },
  { label: '+6m', days: 180 }
]);

const PHASE_FILTERS = Object.freeze([
  { key: 'active-upcoming', label: 'Active & Upcoming' },
  { key: 'active', label: 'Active' },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'past', label: 'Past' },
  { key: 'all', label: 'All' }
]);

const INITIAL_CHAPTER_CAP = 12;

let activeTimingCleanup = null;

function teardownTimingView() {
  if (activeTimingCleanup) {
    try { activeTimingCleanup(); } catch {}
    activeTimingCleanup = null;
  }
}

function getChapterEditorial(chapter, envelope) {
  const fromEnv = (chapter.resolved || []).map((id) => envelope.editorial?.[id]).filter((e) => e?.headline);
  if (fromEnv.length) return fromEnv;
  return resolveEntry(chapter.editorialId).entries || [];
}

function getChapterHeadline(chapter, envelope) {
  const entries = getChapterEditorial(chapter, envelope);
  return entries[0]?.headline || chapter.lenses?.[0]?.label || chapter.editorialId;
}

function buildIcsUrl(contractPerson, houseSystem) {
  try {
    const share = new URL(encodeShareUrl({
      route: 'timing',
      person: contractPerson,
      origin: window.location.origin
    }));
    share.pathname = '/api/timing.ics';
    // Same "today" as the page (sample charts pin a demo date), not the server's clock,
    // while that date is inside the ±366 days the feed accepts.
    const today = getTodayIso();
    if (Math.abs(Date.parse(`${today}T00:00:00Z`) - Date.now()) < 366 * 86_400_000) {
      share.searchParams.set('asOf', today);
    }
    if (houseSystem && houseSystem !== 'whole-sign') {
      share.searchParams.set('houseSystem', houseSystem);
    }
    return `${share.pathname}${share.search}`;
  } catch {
    return '/api/timing.ics';
  }
}

/**
 * The calendar subscription: the same feed as a full address, with no name (`neutral`) and no
 * `asOf`, so a calendar app that fetches it later always gets the year from its own today.
 */
function buildFeedUrl(contractPerson, houseSystem) {
  try {
    const share = new URL(encodeShareUrl({
      route: 'timing',
      person: contractPerson,
      neutral: true,
      origin: window.location.origin
    }));
    share.pathname = '/api/timing.ics';
    if (houseSystem && houseSystem !== 'whole-sign') share.searchParams.set('houseSystem', houseSystem);
    return share.toString();
  } catch {
    return `${window.location.origin}/api/timing.ics`;
  }
}

/** The Vimshottari period of an era, in words: 'Moon Antardasha (inside Mercury Mahadasha)'. */
function eraTitle(era) {
  return era.antardasha
    ? `${periodTitle(era.antardasha, 'Antardasha')} (inside ${periodTitle(era.mahadasha, 'Mahadasha')})`
    : periodTitle(era.mahadasha, 'Mahadasha');
}

/** What Timing reads from, on the empty view (the populated view shows the lens's own line). */
export const TIMING_SCOPE_LINE = TIMING_EMPTY_SCOPE_LINE;

/** A small system badge: which tradition a Timing section is drawn from. */
function systemBadge(kind, text) {
  return el('span', { className: `badge sys-badge sys-badge-${kind}`, dataset: { systemBadge: kind } }, text);
}

/** A dasha period-change chapter as words: 'Mars Antardasha begins'. */
function periodChangeTitle(ch) {
  try {
    const p = parseId(ch.editorialId);
    if (p.sublord) return `${periodTitle({ lord: p.sublord }, 'Antardasha')} begins (inside ${periodTitle({ lord: p.lord }, 'Mahadasha')})`;
    return `${periodTitle({ lord: p.lord }, 'Mahadasha')} begins`;
  } catch {
    return ch.lenses?.[0]?.label || 'Vimshottari period change';
  }
}

/**
 * The saved record id for a chapter reading, so two saved people who share a birth never collide.
 * A chart from a link that was never saved has none (the reading sheet then matches by birth).
 */
function savedRecordId(personRecord) {
  const id = personRecord?.id;
  return id && getLivePeople().some((p) => p.id === id) ? id : null;
}

export function renderTimingView(container, { initialDate = null, initialLens = null } = {}) {
  teardownTimingView();
  clear(container);
  const personRecord = getActivePerson();
  if (!personRecord) {
    container.append(
      el('div', { className: 'card stack-3', dataset: { view: 'timing' } },
        el('h1', { className: 'page-title' }, 'Now'),
        el('p', { className: 'timing-scope', dataset: { role: 'timing-scope' } }, TIMING_EMPTY_SCOPE_LINE),
        el('p', { className: 'muted' }, 'Enter a birth chart first to explore active chapters, the transit sky and ±366-day Time Travel.'),
        el('a', { href: '/', className: 'btn btn-primary' }, 'Enter a birth')
      )
    );
    return;
  }

  renderTimingViewReady(container, personRecord, { initialDate, initialLens });
}

function renderTimingViewReady(container, personRecord, { initialDate = null, initialLens = null } = {}) {
  teardownTimingView();
  clear(container);

  const state = getState();
  const now = getNow();
  const todayIso = getTodayIso();
  const minDate = addDaysIso(todayIso, -limits.TIME_TRAVEL_DAYS);
  const maxDate = addDaysIso(todayIso, limits.TIME_TRAVEL_DAYS);
  const corpus = getContractCorpus();
  const contractPerson = toContractPerson(personRecord);
  const certainty = personRecord.time?.certainty || 'exact';

  // Full ±366-day scan (detail: 'full' so all chapters across the window are available for scrubbing)
  const fullTimingEnv = buildEnvelope({
    kind: 'timing',
    person: contractPerson,
    now,
    asOf: todayIso,
    detail: 'full',
    scan: 'full',
    houseSystem: state.prefs.houseSystem,
    corpus,
    origin: window.location.origin
  });
  const spans = dashaSpans(fullTimingEnv.data);

  // A digest deep link (#chapter=…) lands on the lens that lists that chapter.
  const hashChapter = chapterIdFromHash(window.location.hash);
  let lens = resolveTimingLens({
    param: initialLens,
    lastActive: hashChapter ? null : getLastActiveSystem()
  });
  if (hashChapter) {
    if (/^ch:dasha\./.test(hashChapter)) {
      if (!initialLens) lens = 'vedic';
    } else if (lens !== 'all' && lens !== 'astrology') {
      lens = 'all';
    }
  }

  const hasIsoInitialDate = typeof initialDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(initialDate);
  const clampedFromDate = hasIsoInitialDate && (initialDate < minDate || initialDate > maxDate) ? initialDate : null;
  let selectedDate = hasIsoInitialDate && !clampedFromDate ? initialDate : todayIso;
  let filterPhase = 'active-upcoming';
  let showAllChapters = false;
  let currentViewData = timingOn(fullTimingEnv.data, selectedDate);
  let currentAsOfEnvelope = { ...fullTimingEnv, asOf: selectedDate, data: currentViewData };
  let currentLeadId = null;

  // Human Design, Gene Keys, and Tropical charts are built on first use.
  let cachedHdModel = null;
  let cachedGkEnv = null;
  let cachedTropicalEnv = null;

  function ensureTropicalEnv() {
    if (!cachedTropicalEnv) {
      try {
        cachedTropicalEnv = buildEnvelope({
          kind: 'chart',
          system: 'tropical',
          person: contractPerson,
          now,
          asOf: todayIso,
          detail: 'full',
          houseSystem: 'whole-sign',
          origin: window.location.origin
        });
      } catch {
        cachedTropicalEnv = null;
      }
    }
    return cachedTropicalEnv;
  }

  function profectionOnDate(dateIso) {
    if (!fullTimingEnv.data?.profection && dateIso === todayIso) return null;
    const tropEnv = ensureTropicalEnv();
    const facts = tropEnv?.data?.facts || [];
    const risingSign = extractPinnedRisingSign(facts);
    if (!risingSign) return null;
    return computeAnnualProfection({
      birthDate: contractPerson.date,
      asOf: dateIso,
      risingSign,
      tropicalFacts: facts,
      aspects: tropEnv?.data?.geometry?.aspects || []
    });
  }

  function profectionOmittedReason(dateIso) {
    if (contractPerson.date && dateIso && String(dateIso) < String(contractPerson.date)) return 'before-birth';
    const hasExactTimeAndPlace = contractPerson.time?.certainty === 'exact'
      && Boolean(contractPerson.time.time)
      && Number.isFinite(contractPerson.lat)
      && Number.isFinite(contractPerson.lon);
    if (!hasExactTimeAndPlace) return null;
    return isRisingCuspUncertain(ensureTropicalEnv()?.data?.facts || []) ? 'cusp-uncertain' : null;
  }
  let transitMode = 'overlay';
  let currentTransitActivations = null;
  let currentTransitGraph = null;
  let transitBodygraphApi = null;
  let transitGraphHost = null;
  let timingRuler = null;
  let rulerLens = null;

  const icsUrl = buildIcsUrl(contractPerson, state.prefs.houseSystem);
  const todaySky = skyOn(todayIso);

  const scopeLine = el('p', { className: 'timing-scope', dataset: { role: 'timing-scope' } });
  const header = el('header', { className: 'page-header' },
    el('div', {},
      el('div', { className: 'kicker' }, personRecord.name || 'Birth Chart'),
      el('h1', { className: 'page-title' }, 'Now'),
      el('p', { className: 'now-sky-line tabular', dataset: { role: 'now-sky-line' } },
        el('span', { className: 'kicker' }, 'Today’s sky'), ` ${skyLine(todaySky)}`)
    ),
    el('div', { className: 'row-wrap timing-header-actions' },
      el('a', { href: '/chart', className: 'btn btn-subtle btn-sm' }, 'Back to chart')
    )
  );

  const switcher = renderLensSwitcher({ lens, onChange: (id) => setLens(id) });

  // Uncertainty banner if non-exact (Western and overview lenses; Vedic has its own notes)
  const uncertaintyEl = certainty !== 'exact'
    ? el('section', { className: 'card-uncertain stack-2', dataset: { role: 'timing-uncertainty' } },
        el('div', { className: 'kicker' }, 'Birth-time uncertainty on timing'),
        el('p', { className: 'uncertainty-summary' },
          ...uncertaintySummary(fullTimingEnv.uncertainty).flatMap((line, i) => (i ? [el('br', {}), line] : [line]))
        ),
        (fullTimingEnv.uncertainty.notes || []).length
          ? el('details', { className: 'uncertainty-more' },
              el('summary', {}, 'What’s omitted & why'),
              el('ul', { className: 'uncertainty-notes' },
                ...fullTimingEnv.uncertainty.notes.map((n) => el('li', {}, n))
              )
            )
          : null
      )
    : null;

  const dateClampNoticeEl = clampedFromDate
    ? el('section', { className: 'card-uncertain stack-1', dataset: { role: 'date-clamp-notice' } },
        el('p', { className: 'small' },
          `Time Travel covers ±1 year around today (${formatIsoDateShort(minDate)} – ${formatIsoDateShort(maxDate)}). Showing ${formatIsoDateShort(selectedDate)} instead of ${clampedFromDate}.`
        )
      )
    : null;

  // Shared Time Travel scrubber (+ the lens's ruler)
  const dateReadout = el('strong', { className: 'serif tabular', dataset: { role: 'scrub-date-readout' } });
  const deltaBadge = el('span', { className: 'badge tabular', dataset: { role: 'scrub-delta' } });
  const scrubBadgeHost = el('span', { className: 'row-wrap' });

  function setSelectedDateAll(nextIso, { fromRuler = false } = {}) {
    if (!nextIso || nextIso < minDate || nextIso > maxDate) return;
    if (dateClampNoticeEl) {
      dateClampNoticeEl.hidden = true;
      dateClampNoticeEl.remove?.();
    }
    selectedDate = nextIso;
    rangeSlider.value = String(diffDaysIso(todayIso, selectedDate));
    datePicker.value = selectedDate;
    renderAtSelectedDate({ syncRuler: !fromRuler });
    refreshDetail('timing');
  }

  const rangeSlider = el('input', {
    type: 'range',
    min: String(-limits.TIME_TRAVEL_DAYS),
    max: String(limits.TIME_TRAVEL_DAYS),
    step: '1',
    value: String(diffDaysIso(todayIso, selectedDate)),
    className: 'scrubber-range',
    'aria-label': 'Time Travel day offset (±366 days)',
    dataset: { control: 'time-travel-slider' },
    onInput: (e) => {
      setSelectedDateAll(addDaysIso(todayIso, Number(e.target.value)));
    }
  });

  const datePicker = el('input', {
    type: 'date',
    min: minDate,
    max: maxDate,
    value: selectedDate,
    className: 'input tabular',
    'aria-label': 'Jump to specific date',
    dataset: { control: 'time-travel-date' },
    onChange: (e) => {
      const v = e.target.value;
      if (v >= minDate && v <= maxDate) {
        setSelectedDateAll(v);
      }
    }
  });

  const quickJumpRow = el('div', { className: 'quick-jumps' },
    ...QUICK_JUMPS.map((j) => el('button', {
      type: 'button',
      className: 'btn btn-subtle btn-sm',
      dataset: { jumpDays: String(j.days) },
      onClick: () => setSelectedDateAll(addDaysIso(todayIso, j.days))
    }, j.label))
  );

  const rulerHost = el('div', { className: 'tl-host', dataset: { role: 'timing-ruler-host' } });

  const scrubberCard = el('section', { className: 'card scrubber-card', dataset: { role: 'time-travel' } },
    el('div', { className: 'scrubber-top' },
      el('div', { className: 'row-wrap' },
        el('span', { className: 'kicker' }, 'Time Travel (±366 days)'),
        dateReadout,
        deltaBadge,
        scrubBadgeHost
      ),
      el('div', {}, datePicker)
    ),
    rulerHost,
    rangeSlider,
    quickJumpRow
  );

  // Vimshottari era cards (today's periods; clickable to open the Detail Panel)
  function buildEraStrip() {
    const strip = el('div', { className: 'era-strip', dataset: { role: 'era-strip' } });
    const era = fullTimingEnv.data.era;
    if (!era) {
      strip.append(
        el('div', { className: 'card-uncertain stack-2' },
          el('div', { className: 'kicker' }, 'Vimshottari Period (Era)'),
          el('p', { className: 'small' }, 'Left out because the birth time is not narrow enough to pin the Moon’s Vimshottari lord.')
        )
      );
      return strip;
    }
    const mahaRes = resolveEntry(era.mahadasha.id).entry;
    const antaraRes = era.antardasha
      ? (resolveEntry(era.antardasha.id).subEntry || resolveEntry(`antardasha.${era.antardasha.lord}`).entry)
      : null;
    appendChildren(strip, [
      el('div', {
        className: 'card stack-2 tl-clickable-card',
        role: 'button',
        tabindex: '0',
        dataset: { detail: 'era:mahadasha', eraCard: 'mahadasha' }
      },
        el('div', { className: 'kicker' }, 'Vimshottari Mahadasha'),
        el('strong', { className: 'serif' }, joinHeadline(periodTitle(era.mahadasha, 'Mahadasha'), mahaRes?.headline)),
        el('span', { className: 'small muted tabular', dataset: { role: 'period-dates' } }, periodDates(era.mahadasha))
      ),
      era.antardasha
        ? el('div', {
            className: 'card stack-2 tl-clickable-card',
            role: 'button',
            tabindex: '0',
            dataset: { detail: 'era:antardasha', eraCard: 'antardasha' }
          },
            el('div', { className: 'kicker' }, 'Antardasha Sub-period'),
            el('strong', { className: 'serif' }, joinHeadline(periodTitle(era.antardasha, 'Antardasha'), antaraRes?.headline)),
            el('span', { className: 'small muted tabular', dataset: { role: 'period-dates' } }, periodDates(era.antardasha))
          )
        : null
    ]);
    return strip;
  }

  // All lens: Vedic periods tucked into a calm disclosure below the chapters
  const eraStripHost = el('div', { className: 'stack-3' }, buildEraStrip());
  let vedicNotesLoaded = isCorpusLoaded();
  const vedicDisclosure = el('details', { className: 'interpretation-disclosure', dataset: { role: 'vedic-disclosure' } },
    el('summary', { className: 'interpretation-summary hd-sky-summary' },
      el('span', {}, 'Vedic · Vimshottari Dasha'),
      fullTimingEnv.data.era
        ? el('span', { 'aria-hidden': 'true', className: 'small muted' }, ' · ')
        : null,
      fullTimingEnv.data.era
        ? el('span', { className: 'small muted' }, periodTitle(fullTimingEnv.data.era.mahadasha, 'Mahadasha'))
        : null
    ),
    el('div', { className: 'interp-body stack-3' },
      eraStripHost,
      el('button', {
        type: 'button',
        className: 'btn btn-ghost btn-sm',
        dataset: { openLens: 'vedic' },
        onClick: () => setLens('vedic')
      }, 'Open Vedic lens →')
    )
  );
  vedicDisclosure.addEventListener('toggle', async () => {
    if (!vedicDisclosure.open || vedicNotesLoaded) return;
    try { await loadCorpus(); } catch {}
    if (!eraStripHost.isConnected) return;
    vedicNotesLoaded = isCorpusLoaded();
    if (vedicNotesLoaded) {
      clear(eraStripHost);
      eraStripHost.append(buildEraStrip());
    }
  });

  async function readyAsOfEnvelope() {
    if (!isCorpusLoaded()) {
      try { await loadCorpus(); } catch {}
    }
    const loadedCorpus = getContractCorpus();
    if (!loadedCorpus || (fullTimingEnv.editorial && Object.keys(fullTimingEnv.editorial).length > 0)) {
      return currentAsOfEnvelope;
    }
    try {
      const rebuilt = buildEnvelope({
        kind: 'timing',
        person: contractPerson,
        now,
        asOf: todayIso,
        detail: 'full',
        scan: 'full',
        houseSystem: state.prefs.houseSystem,
        corpus: loadedCorpus,
        origin: window.location.origin
      });
      return { ...rebuilt, asOf: selectedDate, data: timingOn(rebuilt.data, selectedDate) };
    } catch {
      return currentAsOfEnvelope;
    }
  }

  function buildNotesContent(ch, entry, factualLabel) {
    const nodes = [];
    if (entry.headline && entry.headline !== factualLabel) {
      nodes.push(el('strong', { className: 'serif' }, entry.headline));
    }
    if (entry.tension) {
      nodes.push(el('p', { className: 'hero-tension' }, entry.tension));
    }
    if (entry.question) {
      nodes.push(el('p', { className: 'interp-question' }, entry.question));
    }
    nodes.push(el('span', { className: 'small muted' }, `Tradition: ${traditionName(entry.tradition)}`));
    return nodes;
  }

  function ensureHdModel() {
    if (!cachedHdModel) {
      const hdEnv = buildEnvelope({
        kind: 'chart',
        system: 'hd',
        person: contractPerson,
        now,
        asOf: todayIso,
        detail: 'standard',
        houseSystem: state.prefs.houseSystem,
        origin: window.location.origin
      });
      cachedHdModel = envelopeToHdModel(hdEnv);
    }
    return cachedHdModel;
  }

  function ensureGkEnv() {
    if (!cachedGkEnv) {
      cachedGkEnv = buildEnvelope({
        kind: 'chart',
        system: 'gk',
        person: contractPerson,
        now,
        asOf: todayIso,
        detail: 'standard',
        origin: window.location.origin
      });
    }
    return cachedGkEnv;
  }

  function renderTransitBodygraph() {
    if (!transitGraphHost) return;
    transitBodygraphApi?.destroy?.();
    transitBodygraphApi = renderInteractiveBodygraph(transitGraphHost, ensureHdModel(), {
      transitModel: currentTransitGraph,
      planetColumns: false,
      animate: false,
      theme: getResolvedTheme()
    });
  }

  // Lead card + chapter list (All and Astrology lenses), Western chapters only
  const snapshotHost = el('div', { className: 'stack-4', dataset: { role: 'timing-snapshot' } });
  const chaptersHeading = el('h2', { className: 'serif' }, 'Chapters');

  function syncFilterButtons() {
    filterBar.querySelectorAll('button').forEach((b) => {
      const isCurrent = b.dataset.filterPhase === filterPhase;
      b.classList.toggle('btn-primary', isCurrent);
      b.classList.toggle('btn-subtle', !isCurrent);
      b.setAttribute('aria-pressed', String(isCurrent));
    });
  }

  const filterBar = el('div', { className: 'row-wrap' },
    ...PHASE_FILTERS.map((pf) => el('button', {
      type: 'button',
      className: `btn ${filterPhase === pf.key ? 'btn-primary' : 'btn-subtle'} btn-sm`,
      'aria-pressed': String(filterPhase === pf.key),
      dataset: { filterPhase: pf.key },
      onClick: () => {
        filterPhase = pf.key;
        showAllChapters = false;
        syncFilterButtons();
        renderChapterList();
      }
    }, pf.label))
  );
  const timelineHost = el('section', { className: 'chapter-list', dataset: { role: 'chapter-timeline' } });
  const chaptersHead = el('div', { className: 'row-between' },
    el('div', { className: 'row-wrap' }, chaptersHeading, systemBadge('western', 'Western transits · Tropical')),
    filterBar
  );

  /** A Quiet Sky's next chapter by name (`next.chapterId` is a chapter id, not an editorial id). */
  function nextChapterName(next) {
    const ch = (fullTimingEnv.data.chapters || []).find((c) => c.id === next.chapterId);
    return ch ? getChapterHeadline(ch, fullTimingEnv) : 'a new chapter';
  }

  function westernRightNow(viewData) {
    const western = (viewData.chapters || []).filter(isWesternChapter);
    const pick = selectRightNow(western, selectedDate);
    return pick.quietSky ? { ...pick, scannedTo: fullTimingEnv.data.range?.to || maxDate } : pick;
  }

  function renderLeadCard(viewData) {
    clear(snapshotHost);
    const delta = diffDaysIso(todayIso, selectedDate);
    const rn = westernRightNow(viewData);
    const leadCh = rn.chapterId ? viewData.chapters.find((c) => c.id === rn.chapterId) : null;
    currentLeadId = leadCh?.id || null;
    const asOfEnvelope = currentAsOfEnvelope;

    if (leadCh) {
      const entries = getChapterEditorial(leadCh, fullTimingEnv);
      const primary = entries[0] || null;
      const factualLabel = leadCh.lenses?.[0]?.label || leadCh.editorialId;
      const headline = primary?.headline || factualLabel;
      const leadFact = chapterLeadSentence(leadCh, selectedDate);
      const westernCauses = new Set(viewData.chapters.filter((c) => isWesternChapter(c) && (viewData.activeCauses || []).includes(c.cause)).map((c) => c.cause));
      let leadNotesDisclosure = null;
      if (primary) {
        leadNotesDisclosure = el('details', { className: 'interpretation-disclosure', dataset: { role: 'timing-notes-disclosure' } },
          el('summary', { className: 'interpretation-summary' }, 'Notes & questions'),
          el('div', { className: 'interp-body stack-2' },
            el('p', { className: 'hero-tension' }, primary.tension),
            primary.question ? el('p', { className: 'interp-question' }, primary.question) : null,
            el('span', { className: 'small muted' }, `Tradition: ${traditionName(primary.tradition)}`)
          )
        );
      } else if (!isCorpusLoaded()) {
        const interpBody = el('div', { className: 'interp-body stack-2' });
        let loaded = false;
        leadNotesDisclosure = el('details', { className: 'interpretation-disclosure', dataset: { role: 'timing-notes-disclosure' } },
          el('summary', { className: 'interpretation-summary' }, 'Notes & questions'),
          interpBody
        );
        leadNotesDisclosure.addEventListener('toggle', async () => {
          if (!leadNotesDisclosure.open || loaded) return;
          if (!isCorpusLoaded()) {
            clear(interpBody);
            interpBody.append(el('p', { className: 'small muted' }, 'Loading notes…'));
            try { await loadCorpus(); } catch {}
          }
          if (!interpBody.isConnected) return;
          loaded = isCorpusLoaded();
          clear(interpBody);
          const resolvedPrimary = getChapterEditorial(leadCh, fullTimingEnv)[0] || null;
          if (resolvedPrimary) {
            appendChildren(interpBody, buildNotesContent(leadCh, resolvedPrimary, factualLabel));
          } else {
            interpBody.append(el('p', { className: 'small muted' }, 'No notes available for this chapter.'));
          }
        });
      }
      snapshotHost.append(
        el('section', { className: 'hero-card', dataset: { role: 'timing-lead-card' } },
          el('div', { className: 'hero-top' },
            el('span', { className: 'kicker kicker-transit' }, delta === 0 ? 'Right Now' : `Active on ${formatIsoDateShort(selectedDate)}`),
            el('div', { className: 'row-wrap' },
              systemBadge('western', 'Western transits · Tropical'),
              el('span', { className: 'badge tabular' }, titleCase(leadCh.phase)),
              westernCauses.size >= 2
                ? el('span', { className: 'badge badge-transit tabular' }, `${westernCauses.size} separate cycles overlap`)
                : null
            )
          ),
          el('h2', { className: 'hero-headline' }, headline),
          el('p', { className: 'hero-dates tabular' }, humanChapterDates(leadCh)),
          leadFact ? el('p', { className: 'small muted' }, leadFact) : null,
          leadNotesDisclosure,
          el('div', { className: 'hero-actions' },
            el('button', {
              type: 'button',
              className: 'btn btn-subtle btn-sm',
              dataset: { detail: `chapter:${leadCh.id}` }
            }, 'Inspect chapter'),
            el('button', {
              type: 'button',
              className: 'btn btn-subtle btn-sm',
              dataset: { action: 'chapter-reading' },
              onClick: () => openReadingSheet({
                workflow: 'chapter_deep_dive',
                person: contractPerson,
                personId: savedRecordId(personRecord),
                anchorId: leadCh.id,
                anchorTitle: headline,
                envelope: asOfEnvelope
              })
            }, 'Chapter reading'),
            el('button', {
              type: 'button',
              className: 'btn btn-subtle btn-sm',
              onClick: () => openNoteModal({
                personId: personRecord.id,
                anchorKind: 'chapter',
                anchorId: leadCh.id,
                anchorLabel: headline,
                anchorDate: selectedDate,
                promptQuestion: primary?.question || null
              })
            }, 'Write a note'),
            el('button', {
              type: 'button',
              className: 'btn btn-subtle btn-sm',
              onClick: async () => {
                const envForCard = await readyAsOfEnvelope();
                openPromptCardSheet({ task: 'chapter', envelope: envForCard, chapterId: leadCh.id });
              }
            }, 'Copy for AI')
          )
        )
      );
    } else {
      snapshotHost.append(
        el('section', { className: 'hero-card', dataset: { role: 'timing-quiet-card' } },
          el('div', { className: 'hero-top' },
            el('span', { className: 'kicker' }, 'Quiet Sky'),
            el('span', { className: 'badge tabular' }, formatIsoDateShort(selectedDate))
          ),
          el('h2', { className: 'hero-headline' }, 'No slow planet is close to this chart on this date.'),
          el('div', { className: 'quiet-next tabular' },
            rn.next
              ? `Next qualifying chapter: ${nextChapterName(rn.next)}, starting ${formatIsoDateShort(rn.next.start)}.`
              : `No next qualifying chapter starts before ${formatIsoDateShort(rn.scannedTo || maxDate)}.`
          )
        )
      );
    }
  }

  function renderChapterList() {
    const viewData = currentViewData;
    const asOfEnvelope = currentAsOfEnvelope;
    clear(timelineHost);
    const allChapters = (viewData.chapters || []).filter(isWesternChapter);
    const isActivePhase = (p) => p === 'peak' || p === 'approaching' || p === 'integrating';
    const chapters = allChapters.filter((c) => {
      if (filterPhase === 'all') return true;
      if (filterPhase === 'active-upcoming') return isActivePhase(c.phase) || c.phase === 'upcoming';
      if (filterPhase === 'active') return isActivePhase(c.phase);
      if (filterPhase === 'upcoming') return c.phase === 'upcoming';
      if (filterPhase === 'past') return c.phase === 'past';
      return true;
    });

    chaptersHeading.textContent = `Chapters (${chapters.length} of ${allChapters.length})`;

    if (!chapters.length) {
      timelineHost.append(
        el('div', { className: 'card-sunken row-between' },
          el('span', { className: 'small muted' }, 'No chapters match this filter in the ±366-day window.'),
          filterPhase !== 'all'
            ? el('button', {
                type: 'button',
                className: 'btn btn-subtle btn-sm',
                onClick: () => {
                  filterPhase = 'all';
                  showAllChapters = false;
                  syncFilterButtons();
                  renderChapterList();
                }
              }, 'Show all chapters')
            : null
        )
      );
      return;
    }

    const visibleChapters = showAllChapters ? chapters : chapters.slice(0, INITIAL_CHAPTER_CAP);

    for (const ch of visibleChapters) {
      const entries = getChapterEditorial(ch, fullTimingEnv);
      const primary = entries[0] || null;
      const factualLabel = ch.lenses?.[0]?.label || ch.editorialId;
      const headline = primary?.headline || factualLabel;
      const isLead = ch.id === currentLeadId;
      const notesSlot = (!primary && !isCorpusLoaded())
        ? el('div', { className: 'stack-2', dataset: { role: 'chapter-notes-slot' } })
        : null;
      let chapterNotesLoaded = Boolean(primary) || isCorpusLoaded();

      const chapterDetails = el('details', {
        className: 'chapter-details',
        onClick: (e) => {
          const detailEl = e.target?.closest?.('[data-detail]');
          if (!detailEl || !chapterDetails.contains(detailEl)) e.stopPropagation();
        }
      },
        el('summary', {}, 'Quick notes'),
        el('div', { className: 'chapter-details-body stack-2' },
          primary
            ? [
                el('p', { className: 'serif' }, primary.tension),
                primary.question ? el('p', { className: 'interp-question' }, primary.question) : null,
                el('div', { className: 'small muted' }, `Tradition: ${traditionName(primary.tradition)}`)
              ]
            : notesSlot,
          el('div', { className: 'small' }, el('strong', {}, 'Fact: '), factualLabel),
          el('div', { className: 'row-wrap' },
            el('button', {
              type: 'button',
              className: 'btn btn-subtle btn-sm',
              dataset: { detail: `chapter:${ch.id}` }
            }, 'Open detail panel'),
            el('button', {
              type: 'button',
              className: 'btn btn-subtle btn-sm',
              onClick: () => openNoteModal({
                personId: personRecord.id,
                anchorKind: 'chapter',
                anchorId: ch.id,
                anchorLabel: headline,
                anchorDate: selectedDate,
                promptQuestion: primary?.question || getChapterEditorial(ch, fullTimingEnv)[0]?.question || null
              })
            }, 'Write a note'),
            el('button', {
              type: 'button',
              className: 'btn btn-subtle btn-sm',
              onClick: async () => {
                const envForCard = await readyAsOfEnvelope();
                openPromptCardSheet({ task: 'chapter', envelope: envForCard, chapterId: ch.id });
              }
            }, 'Copy for AI')
          )
        )
      );
      if (notesSlot) {
        chapterDetails.addEventListener('toggle', async () => {
          if (!chapterDetails.open || chapterNotesLoaded) return;
          if (!isCorpusLoaded()) {
            clear(notesSlot);
            notesSlot.append(el('p', { className: 'small muted' }, 'Loading notes…'));
            try { await loadCorpus(); } catch {}
          }
          if (!notesSlot.isConnected) return;
          chapterNotesLoaded = isCorpusLoaded();
          clear(notesSlot);
          const resolvedPrimary = getChapterEditorial(ch, fullTimingEnv)[0] || null;
          if (resolvedPrimary) {
            appendChildren(notesSlot, buildNotesContent(ch, resolvedPrimary, factualLabel));
          }
        });
      }

      timelineHost.append(
        el('article', {
          className: `chapter-card chapter-row tl-chapter-trigger${isLead ? ' chapter-card-lead' : ''}`,
          role: 'button',
          tabindex: '0',
          dataset: { chapterId: ch.id, phase: ch.phase, detail: `chapter:${ch.id}` }
        },
          el('div', { className: 'chapter-card-head' },
            el('h3', { className: 'chapter-card-title' }, headline),
            el('div', { className: 'row-wrap' },
              isLead ? el('span', { className: 'badge badge-transit' }, 'Lead') : null,
              el('span', { className: 'badge' }, titleCase(ch.phase)),
              el('span', { className: 'tl-chevron', 'aria-hidden': 'true' }, '›')
            )
          ),
          el('div', { className: 'small muted tabular' }, humanChapterDates(ch)),
          chapterDetails
        )
      );
    }

    const remaining = chapters.length - visibleChapters.length;
    if (remaining > 0 || (filterPhase === 'active-upcoming' && allChapters.length > chapters.length)) {
      timelineHost.append(
        el('div', { className: 'row-wrap' },
          remaining > 0
            ? el('button', {
                type: 'button',
                className: 'btn btn-subtle btn-sm',
                dataset: { action: 'show-more-chapters' },
                onClick: () => {
                  showAllChapters = true;
                  renderChapterList();
                }
              }, `Show ${remaining} more ${filterPhase === 'all' ? '' : 'matching '}chapters`)
            : null,
          filterPhase !== 'all'
            ? el('button', {
                type: 'button',
                className: 'btn btn-ghost btn-sm',
                dataset: { action: 'show-all-chapters' },
                onClick: () => {
                  filterPhase = 'all';
                  showAllChapters = true;
                  syncFilterButtons();
                  renderChapterList();
                }
              }, `Show all ${allChapters.length} chapters (incl. past)`)
            : null
        )
      );
    }
  }

  // The lens panel: rebuilt on every date or lens change (each lens reads the selected date)
  const lensHost = el('div', {
    className: 'stack-4',
    role: 'tabpanel',
    id: 'timing-lens-panel',
    dataset: { role: 'timing-lens-panel' }
  });

  function syncRuler() {
    const cfg = rulerOptionsForLens(lens, fullTimingEnv.data, spans);
    rulerHost.hidden = !cfg.show;
    if (!cfg.show) {
      timingRuler?.destroy();
      timingRuler = null;
      clear(rulerHost);
      rulerLens = null;
      return;
    }
    if (timingRuler && rulerLens === lens) return;
    timingRuler?.destroy();
    clear(rulerHost);
    rulerLens = lens;
    timingRuler = createTimingRuler(rulerHost, {
      minDate,
      maxDate,
      todayIso,
      selectedDate,
      era: cfg.era,
      dashaSpans: cfg.dashaSpans,
      chapters: cfg.chapters,
      trackKey: cfg.trackKey,
      initialPreset: cfg.initialPreset,
      emptyLabel: cfg.emptyLabel,
      leadChapterId: lens === 'vedic' ? null : currentLeadId,
      getHeadline: (ch) => (isWesternChapter(ch) ? getChapterHeadline(ch, fullTimingEnv) : periodChangeTitle(ch)),
      onSelectDate: (iso) => setSelectedDateAll(iso, { fromRuler: true })
    });
  }

  function scrubBadge() {
    clear(scrubBadgeHost);
    const badge = {
      all: ['western', 'Western transits · Tropical'],
      astrology: ['western', 'Western transits · Tropical'],
      hd: ['hd', 'Human Design · Transit sky'],
      'gene-keys': ['gk', 'Gene Keys · Sun & Earth'],
      vedic: ['vedic', 'Vedic · Vimshottari Dasha']
    }[lens];
    scrubBadgeHost.append(systemBadge(badge[0], badge[1]));
  }

  // Scrubbing rebuilds the lens on every slider step; keep the heavier scans per date.
  const shiftCache = new Map();
  const scheduleCache = new Map();
  function cached(map, key, make) {
    if (!map.has(key)) {
      if (map.size > 40) map.clear();
      map.set(key, make());
    }
    return map.get(key);
  }

  /** What to put back after the lens panel is rebuilt: the focused control and open disclosures. */
  function lensUiState() {
    const active = globalThis.document?.activeElement;
    const focusKey = active && lensHost.contains(active)
      ? ['transitMode', 'jumpDate', 'openLens', 'filterPhase'].map((k) => (active.dataset?.[k] ? [k, active.dataset[k]] : null)).find(Boolean) || ['none', '']
      : null;
    const open = [...lensHost.querySelectorAll('details.tg-more[open]')]
      .map((d) => d.closest('[data-role]')?.dataset.role)
      .filter(Boolean);
    return { focusKey, open };
  }

  function restoreLensUi({ focusKey, open }) {
    for (const role of open) {
      lensHost.querySelector(`[data-role="${role}"] details.tg-more`)?.setAttribute('open', '');
    }
    if (!focusKey) return;
    const attr = `data-${focusKey[0].replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
    const target = [...lensHost.querySelectorAll(`[${attr}]`)].find((n) => n.getAttribute(attr) === focusKey[1]);
    if (target) target.focus({ preventScroll: true });
    // An "… lens →" button opened another lens: focus lands on that lens's tab, not the date field.
    else if (focusKey[0] === 'openLens') globalThis.document?.querySelector(`[data-timing-lens-tab="${lens}"]`)?.focus({ preventScroll: true });
    else datePicker.focus({ preventScroll: true });
  }

  function renderLensContent() {
    const uiState = lensUiState();
    try {
      buildLensContent();
    } finally {
      restoreLensUi(uiState);
    }
  }

  function buildLensContent() {
    transitBodygraphApi?.destroy?.();
    transitBodygraphApi = null;
    transitGraphHost = null;
    clear(lensHost);
    lensHost.setAttribute('aria-labelledby', `timing-lens-tab-${lens}`);
    lensHost.dataset.timingLens = lens;
    const isToday = selectedDate === todayIso;

    // Human Design transit state for the selected date (also feeds gate/center details)
    const sky = skyOn(selectedDate);
    currentTransitActivations = sky;

    if (lens === 'all' || lens === 'astrology') {
      renderLeadCard(currentViewData);
      renderChapterList();
      if (lens === 'all') {
        const report = hdSkyReport(ensureHdModel(), sky);
        currentTransitGraph = buildTransitGraph(ensureHdModel(), sky, 'overlay');
        lensHost.append(
          buildSkySummary({ pulse: gkPulse(selectedDate), report, isToday, dateIso: selectedDate, onOpenLens: setLens }),
          snapshotHost,
          chaptersHead,
          timelineHost,
          vedicDisclosure
        );
      } else {
        const prof = profectionOnDate(selectedDate);
        const profCard = buildProfectionCard(prof, {
          asOf: selectedDate,
          birthDate: contractPerson.date,
          omittedReason: prof ? null : profectionOmittedReason(selectedDate)
        });
        lensHost.append(profCard, snapshotHost, chaptersHead, timelineHost);
      }
      return;
    }

    if (lens === 'hd') {
      const hdModel = ensureHdModel();
      currentTransitGraph = buildTransitGraph(hdModel, sky, transitMode);
      const report = hdSkyReport(hdModel, sky);
      const view = buildHdLens({
        dateIso: selectedDate,
        isToday,
        sky,
        report,
        shifts: cached(shiftCache, selectedDate, () => upcomingGateShifts(selectedDate)),
        mode: transitMode,
        bodies: PLANET_ORDER,
        onMode: (m) => {
          if (m === transitMode) return;
          transitMode = m;
          renderLensContent();
        },
        maxDate,
        onJump: (iso) => setSelectedDateAll(iso)
      });
      lensHost.append(view.root);
      transitGraphHost = view.graphHost;
      if (lensHost.isConnected) renderTransitBodygraph();
      return;
    }

    if (lens === 'gene-keys') {
      const spheres = gkSpheresOf(ensureGkEnv());
      lensHost.append(buildGkLens({
        dateIso: selectedDate,
        isToday,
        pulse: gkPulse(selectedDate),
        schedule: cached(scheduleCache, selectedDate, () => sunSchedule(selectedDate, 6)),
        resonances: gkResonances(spheres, sky),
        spheres,
        maxDate,
        onJump: (iso) => setSelectedDateAll(iso)
      }));
      return;
    }

    // Vedic
    const changes = (fullTimingEnv.data.chapters || [])
      .filter((c) => !isWesternChapter(c) && c.peaks?.[0])
      .map((c) => ({ id: c.id, date: c.peaks[0], title: periodChangeTitle(c) }));
    lensHost.append(buildVedicLens({
      dateIso: selectedDate,
      isToday,
      now: dashaOn(spans, selectedDate),
      // Today's era names today only (or a date inside its dated span); never another date's period
      era: selectedDate === todayIso ? fullTimingEnv.data.era : currentViewData.era,
      hasEra: Boolean(fullTimingEnv.data.era),
      certainty,
      uncertaintyNotes: (fullTimingEnv.uncertainty?.notes || []).filter((n) => /dasha|vimshottari/i.test(n)),
      changes
    }));
  }

  function renderAtSelectedDate({ syncRuler: doSyncRuler = true } = {}) {
    const viewData = timingOn(fullTimingEnv.data, selectedDate);
    currentViewData = viewData;
    currentAsOfEnvelope = { ...fullTimingEnv, asOf: selectedDate, data: viewData };
    const delta = diffDaysIso(todayIso, selectedDate);
    dateReadout.textContent = formatIsoDateShort(selectedDate);
    deltaBadge.textContent = delta === 0 ? 'Today' : (delta > 0 ? `+${delta} days` : `${delta} days`);

    renderLensContent();
    if (doSyncRuler && timingRuler) {
      timingRuler.setSelectedDate(selectedDate, { leadId: lens === 'vedic' ? null : currentLeadId });
    }
  }

  function writeLensToUrl() {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('system', lens);
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    } catch {}
  }

  function setLens(next) {
    if (!next || next === lens) {
      switcher.setLens(lens);
      return;
    }
    lens = next;
    switcher.setLens(lens);
    scopeLine.textContent = TIMING_SCOPE_LINES[lens];
    if (uncertaintyEl) uncertaintyEl.hidden = !(lens === 'all' || lens === 'astrology');
    scrubBadge();
    writeLensToUrl();
    renderLensContent();
    syncRuler();
    if (timingRuler) timingRuler.setSelectedDate(selectedDate, { leadId: lens === 'vedic' ? null : currentLeadId });
  }

  function expandAllForHash() {
    filterPhase = 'all';
    showAllChapters = true;
    syncFilterButtons();
    renderChapterList();
  }

  function clearRowLights() {
    for (const n of viewRoot.querySelectorAll('.row-lit')) n.classList.remove('row-lit');
  }

  registerScope('timing', {
    context: () => ({
      fullTimingEnv,
      viewData: currentViewData,
      selectedDate,
      todayIso,
      minDate,
      maxDate,
      personRecord,
      contractPerson,
      asOfEnvelope: currentAsOfEnvelope,
      dashaSpans: spans,
      hdModel: cachedHdModel,
      transitGraph: currentTransitGraph,
      transitActivations: currentTransitActivations,
      actions: {
        onWriteNote: (ch, headline, question) => openNoteModal({
          personId: personRecord.id,
          anchorKind: 'chapter',
          anchorId: ch.id,
          anchorLabel: headline,
          anchorDate: selectedDate,
          promptQuestion: question
        }),
        onChapterReading: (ch, headline) => openReadingSheet({
          workflow: 'chapter_deep_dive',
          person: contractPerson,
          personId: savedRecordId(personRecord),
          anchorId: ch.id,
          anchorTitle: headline,
          envelope: currentAsOfEnvelope
        }),
        onCopyForAi: async (ch) => {
          const envForCard = await readyAsOfEnvelope();
          openPromptCardSheet({
            task: 'chapter',
            envelope: envForCard,
            chapterId: ch.id
          });
        },
        onJumpToDate: (iso) => setSelectedDateAll(iso)
      }
    }),
    onShow: (_entry, result) => {
      clearRowLights();
      const pin = result?.pin || null;
      timingRuler?.setPinned(pin);
      if (pin && (pin.kind === 'gate' || pin.kind === 'center')) {
        transitBodygraphApi?.setPinned(pin);
      } else {
        transitBodygraphApi?.setPinned(null);
      }
      if (pin?.kind === 'chapter') {
        const row = [...timelineHost.querySelectorAll('[data-chapter-id]')].find((n) => n.dataset.chapterId === pin.id);
        row?.classList.add('row-lit');
      } else if (pin?.kind === 'era') {
        lensHost.querySelector(`[data-era-card="${pin.id}"]`)?.classList.add('row-lit');
      }
    },
    onClose: () => {
      clearRowLights();
      timingRuler?.setPinned(null);
      transitBodygraphApi?.setPinned(null);
    }
  });

  // Gene Keys keys, spheres and rings open the Gene Keys detail panel (its own renderer)
  registerScope('timing-gk', {
    renderer: 'gk',
    context: () => ({ chartEnv: ensureGkEnv() })
  });

  // Now: always today, whatever date or lens the Time Travel below is on
  const todayData = selectedDate === todayIso ? currentViewData : timingOn(fullTimingEnv.data, todayIso);
  const todayChapters = todayData.chapters || [];
  // Human Design and Gene Keys contacts are extras: a chart either can't build leaves Now standing
  let nowHdReport = null;
  let nowGkHits = [];
  try { nowHdReport = hdSkyReport(ensureHdModel(), todaySky); } catch (err) { console.warn('Now: Human Design contacts left out', err); }
  try { nowGkHits = gkResonances(gkSpheresOf(ensureGkEnv()), todaySky); } catch (err) { console.warn('Now: Gene Keys contacts left out', err); }
  const nowItems = activeItems({
    chapters: todayChapters,
    date: todayIso,
    headlineOf: (ch) => getChapterHeadline(ch, fullTimingEnv),
    hdReport: nowHdReport,
    gkHits: nowGkHits
  });
  const vedicNow = vedicItem(fullTimingEnv.data.era, eraTitle);
  const visitStoreKey = visitKey(contractPerson, state.prefs.houseSystem);
  // A Western chapter that left the list has ended only once it is past; before that it eased.
  const isOver = (id) => {
    const ch = todayChapters.find((c) => c.id === id);
    return !ch || ch.phase === 'past';
  };
  const { visit, record } = compareVisit(readVisit(visitStoreKey), vedicNow ? [...nowItems, vedicNow] : nowItems, todayIso, isOver);
  writeVisit(visitStoreKey, record);
  const todayRightNow = selectRightNow(todayChapters.filter(isWesternChapter), todayIso);
  const quietNext = todayRightNow.next
    ? `Next chapter: ${nextChapterName(todayRightNow.next)}, from ${formatIsoDateShort(todayRightNow.next.start)}.`
    : `No chapter starts before ${formatIsoDateShort(fullTimingEnv.data.range?.to || maxDate)}.`;
  const nowHome = buildNowHome({
    items: nowItems,
    visit,
    question: pickQuestion(nowItems, (id) => {
      const ch = todayChapters.find((c) => c.id === id);
      return ch ? getChapterEditorial(ch, fullTimingEnv)[0]?.question : null;
    }),
    quiet: quietNext,
    subscribeUrl: buildFeedUrl(contractPerson, state.prefs.houseSystem),
    downloadUrl: icsUrl,
    // The detail panel reads the Time Travel's date: bring it back to today, then open the panel
    // here (true = handled), so the shared handler doesn't toggle a panel already on this chapter
    onOpenChapter: (id, trigger) => {
      if (selectedDate === todayIso) return false;
      setSelectedDateAll(todayIso);
      openDetail('timing', 'chapter', id, { trigger });
      return true;
    }
  });

  const viewRoot = el('div', {
    className: 'stack-4 timing-view',
    dataset: { view: 'timing', detailScope: 'timing' }
  },
    header,
    nowHome.root,
    switcher.root,
    scopeLine,
    uncertaintyEl,
    dateClampNoticeEl,
    scrubberCard,
    lensHost
  );

  scopeLine.textContent = TIMING_SCOPE_LINES[lens];
  if (uncertaintyEl) uncertaintyEl.hidden = !(lens === 'all' || lens === 'astrology');
  scrubBadge();
  if (initialLens || getLastActiveSystem()) writeLensToUrl();

  container.append(viewRoot);

  renderAtSelectedDate({ syncRuler: false });
  // Mount the ruler after attaching to the DOM so the container width is measurable
  syncRuler();
  if (transitGraphHost && !transitBodygraphApi) renderTransitBodygraph();

  const unsubTheme = onThemeChange(() => {
    if (!viewRoot.isConnected) return;
    timingRuler?.rerender();
    if (transitGraphHost) renderTransitBodygraph();
  });

  activeTimingCleanup = () => {
    hideTooltip();
    nowHome.destroy();
    unsubTheme();
    timingRuler?.destroy();
    timingRuler = null;
    transitBodygraphApi?.destroy();
    transitBodygraphApi = null;
    unregisterScope('timing');
    unregisterScope('timing-gk');
  };

  requestAnimationFrame(() => focusChapterFromHash(timelineHost, expandAllForHash, fullTimingEnv.data?.chapters || []));
}


/** `#chapter=<id>` (the digest email's deep link): scroll that chapter card into view, mark and open it. */
export function chapterIdFromHash(hash) {
  return hashParam(hash, 'chapter');
}

const OUTSIDE_WINDOW = 'That chapter is outside the ±366-day window shown here.';

function focusChapterFromHash(timelineHost, expandAll, chapters) {
  const id = chapterIdFromHash(window.location.hash);
  if (!id) return;
  // A Vimshottari period change has no card in the Western list (any lens); its detail panel still opens.
  if (/^ch:dasha\./.test(id)) {
    if (chapters.some((c) => c.id === id)) openDetail('timing', 'chapter', id);
    else showToast(OUTSIDE_WINDOW, 5000);
    return;
  }
  if (!timelineHost.isConnected) return;
  const find = () => [...timelineHost.querySelectorAll('[data-chapter-id]')].find((n) => n.dataset.chapterId === id);
  let card = find();
  if (!card) {
    // A phase filter or pagination cap may hide it; show all chapters and look again.
    expandAll();
    card = find();
  }
  if (!card) {
    showToast(OUTSIDE_WINDOW, 5000);
    return;
  }
  card.classList.add('is-focused');
  card.querySelector('details')?.setAttribute('open', '');
  card.setAttribute('tabindex', '-1');
  card.scrollIntoView({ behavior: 'auto', block: 'center' }); // a landing jump, not an animation
  card.focus({ preventScroll: true });
  openDetail('timing', 'chapter', id, { trigger: card });
}
