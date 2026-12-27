/**
 * Timing Visual Timeline Ruler & Bond Composite Bodygraph Tests
 * (`tests/timing-ruler-and-bond.test.js`).
 *
 * Covers:
 * 1. `timing-ruler.js` pure math (`instantAt`, `ratioAt`, `zoomWindow`,
 *    `panWindow`, `clampWindow`, `panTimeline`, `clipInterval`, `calendarRuler`,
 *    `rangeForPreset`, `selectVisibleChapterTracks`) + DOM SVG rendering:
 *    zoom presets, pointer scrub, pan, pin, hover tooltips, honest unknown-time
 *    Era omission, ZERO raw ISO dates in SVG text, ZERO `[style]` attributes.
 * 2. `timing-details.js` (`renderTimingDetail`): chapter (with pass dates,
 *    notations, related chapters, actions, editorialIds), era (Mahadasha &
 *    Antardasha), weather pills, transit gate & center; ZERO banned words,
 *    ZERO raw ISO dates or `ch:` IDs, passes `assertNeutralText`.
 * 3. `bond-details.js` (`renderBondDetail`): composite gate, channel, center,
 *    conntype, person, definition, Tropical synastry, Gene Keys (all 64 keys &
 *    all 21 amino-acid codon groups), Jyotish Moons, and Relational Timing
 *    overlaps across all 4 contexts (`romantic`, `friend`, `family`, `cofounder`):
 *    ZERO compatibility scores / percentages, ZERO Rudd IP leaks via
 *    `assertNeutralText`, honest birth-time uncertainty callouts.
 * 4. `renderInteractiveBodygraph` composite & transitModel modes in both light
 *    and dark themes: ZERO `[style]` attributes.
 * 5. Build artifact invariant: `editorial-corpus` is NOT modulepreloaded in
 *    `app/dist/index.html`.
 */

import { bondChapterLabel } from '../app/src/lib/human.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildEnvelope,
  buildBondEnvelope,
  timingOn,
  assertNeutralText,
  findBannedWords,
  entitlementsFor,
  BOND_CONTEXTS,
  findNeutralTextViolations,
  hasCredit,
  spectrumOf,
  ringNameOf
} from '@natal/contract';
import fx from '@natal/contract/fixtures/births.json' with { type: 'json' };
import { calculateTransitGates, CODON_RINGS } from 'natalengine';

import {
  DAY,
  HOUR,
  ZOOM_PRESETS,
  isoToUtcMs,
  utcMsToIso,
  instantAt,
  ratioAt,
  zoomWindow,
  panWindow,
  clampWindow,
  panTimeline,
  clipInterval,
  rangeForPreset,
  calendarRuler,
  selectVisibleChapterTracks,
  createTimingRuler
} from '../app/src/components/timing-ruler.js';
import { renderTimingDetail } from '../app/src/lib/details/timing-details.js';
import { renderBondDetail } from '../app/src/lib/details/bond-details.js';
import { renderInteractiveBodygraph, envelopeToHdModel } from '../app/src/components/hd-bodygraph.js';
import { pairModel } from '../app/src/lib/hd-pair.js';
import { buildTransitGraph } from '../app/src/lib/hd-transit-graph.js';
import { getDetailRenderer } from '../app/src/lib/detail-renderers.js';
import {
  initDetailPanel,
  registerScope,
  openDetail,
  backDetail,
  closeDetail,
  getDetailStack,
  destroyDetailPanelForTests
} from '../app/src/lib/detail-panel.js';
import { isTooltipVisible, resetTooltipForTests } from '../app/src/lib/tooltip.js';
import {
  renderLensSwitcher,
  buildSkySummary,
  buildHdLens,
  buildGkLens,
  buildVedicLens
} from '../app/src/views/timing-lens-views.js';
import { rulerOptionsForLens, dashaSpans, dashaOn } from '../app/src/lib/timing-lenses.js';
import { skyOn, gkPulse, sunSchedule, upcomingGateShifts, hdSkyReport, gkSpheresOf, gkResonances } from '../app/src/lib/sky-transits.js';
import { PLANET_ORDER } from '../app/src/lib/hd-glossary.js';
import rawCorpus from '@natal/editorial/corpus.json' with { type: 'json' };
import { selectCorpus } from '@natal/editorial/resolve';
const TEST_CORPUS = selectCorpus(rawCorpus, { allowReviewed: true });

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const ISO_DATE_RE = /\b\d{4}-\d{2}-\d{2}\b/;
const BOND_SCORE_FORBIDDEN_RE = /\b(Soulmate|Twin Flame|Compatibility Score|Ashtakoota|\d{1,3}%\s*match|\d+\s*\/\s*36\b)/i;

// ---------------------------------------------------------------------------
// Minimal deterministic DOM shim (supports SVG createElementNS & pointer events)
// ---------------------------------------------------------------------------

function createMiniDom({ wide = true, theme = 'light', innerWidth = 1280, innerHeight = 800 } = {}) {
  const storage = new Map();
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(String(k), String(v)); },
    removeItem: (k) => { storage.delete(String(k)); },
    clear: () => { storage.clear(); }
  };

  class FakeNode {
    constructor(nodeName) {
      this.nodeName = nodeName;
      this.tagName = nodeName;
      this.parentNode = null;
      this.childNodes = [];
    }
    get firstChild() { return this.childNodes[0] || null; }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement || cur === doc.body) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    prepend(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.unshift(child);
      return child;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === 'string') this.appendChild(doc.createTextNode(n));
        else if (n) this.appendChild(n);
      }
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
  }

  class FakeText extends FakeNode {
    constructor(text) {
      super('#text');
      this.textContent = String(text);
    }
  }

  class FakeClassList {
    constructor(el) {
      this.el = el;
      this.set = new Set();
    }
    syncFromString(str) {
      this.set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }
    add(...names) { for (const n of names) if (n) this.set.add(n); }
    remove(...names) { for (const n of names) this.set.delete(n); }
    contains(name) { return this.set.has(name); }
    toggle(name, force) {
      if (force === undefined) {
        if (this.set.has(name)) { this.set.delete(name); return false; }
        this.set.add(name);
        return true;
      }
      if (force) this.set.add(name);
      else this.set.delete(name);
      return Boolean(force);
    }
    toString() { return [...this.set].join(' '); }
  }

  class FakeElement extends FakeNode {
    constructor(tag) {
      super(String(tag).toUpperCase());
      this.attributes = new Map();
      this.classList = new FakeClassList(this);
      this.listeners = new Map();
      this.hidden = false;
      this.disabled = false;
      this.scrollTop = 0;
      this.clientWidth = 780;
      this.offsetParent = {};
      this.rect = { width: 780, height: 220, top: 0, left: 0 };
      const elRef = this;
      this.dataset = new Proxy({}, {
        get(_, prop) {
          const attr = 'data-' + String(prop).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
          return elRef.attributes.get(attr);
        },
        set(_, prop, val) {
          const attr = 'data-' + String(prop).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
          elRef.attributes.set(attr, String(val));
          return true;
        }
      });
    }
    get id() { return this.attributes.get('id') || ''; }
    set id(v) { this.attributes.set('id', String(v)); }
    get className() { return this.classList.toString(); }
    set className(v) { this.classList.syncFromString(v); }
    get textContent() {
      return this.childNodes.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this.childNodes = [];
      if (v !== '' && v != null) this.appendChild(new FakeText(v));
    }
    setAttribute(k, v) {
      if (k === 'class') this.className = v;
      else if (k === 'hidden') this.hidden = true;
      else this.attributes.set(k, String(v));
    }
    getAttribute(k) {
      if (k === 'class') return this.className;
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    hasAttribute(k) {
      if (k === 'hidden') return this.hidden;
      return this.attributes.has(k);
    }
    removeAttribute(k) {
      if (k === 'hidden') this.hidden = false;
      else this.attributes.delete(k);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatchEvent(evt) {
      evt.target = evt.target || this;
      let cur = this;
      while (cur) {
        const set = cur.listeners?.get(evt.type);
        if (set) {
          for (const fn of [...set]) fn(evt);
        }
        cur = cur.parentNode;
      }
      if (docListeners.has(evt.type)) {
        for (const fn of [...docListeners.get(evt.type)]) fn(evt);
      }
    }
    click() {
      this.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} });
    }
    focus() {
      doc.activeElement = this;
    }
    getBoundingClientRect() {
      return this.rect;
    }
    matches(sel) {
      if (sel.startsWith('#')) return this.id === sel.slice(1);
      if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
      if (sel.startsWith('[') && sel.endsWith(']')) {
        const inner = sel.slice(1, -1);
        const eq = inner.indexOf('=');
        if (eq < 0) return this.hasAttribute(inner);
        const attr = inner.slice(0, eq);
        const val = inner.slice(eq + 1).replace(/^["']|["']$/g, '');
        return this.getAttribute(attr) === val;
      }
      return this.tagName.toLowerCase() === sel.toLowerCase();
    }
    closest(sel) {
      const parts = sel.split(',').map((s) => s.trim());
      let cur = this;
      while (cur && cur instanceof FakeElement) {
        if (parts.some((p) => cur.matches(p))) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const parts = sel.split(',').map((s) => s.trim());
      const walk = (n) => {
        for (const c of n.childNodes) {
          if (c instanceof FakeElement) {
            if (parts.some((p) => c.matches(p))) out.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
  }

  class FakeCSSStyleSheet {
    constructor() { this.cssText = ''; }
    replaceSync(text) { this.cssText = String(text); }
  }

  const docListeners = new Map();
  const doc = {
    documentElement: null,
    body: null,
    activeElement: null,
    adoptedStyleSheets: [],
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
    createTextNode: (txt) => new FakeText(txt),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    querySelector: (sel) => doc.documentElement.querySelector(sel),
    querySelectorAll: (sel) => doc.documentElement.querySelectorAll(sel)
  };
  doc.documentElement = new FakeElement('html');
  doc.documentElement.setAttribute('data-theme', theme);
  doc.body = new FakeElement('body');
  doc.documentElement.appendChild(doc.body);
  doc.activeElement = doc.body;

  const prev = {
    document: globalThis.document,
    Node: globalThis.Node,
    localStorage: globalThis.localStorage,
    matchMedia: globalThis.matchMedia,
    CSSStyleSheet: globalThis.CSSStyleSheet,
    innerWidth: globalThis.innerWidth,
    innerHeight: globalThis.innerHeight,
    requestAnimationFrame: globalThis.requestAnimationFrame
  };

  globalThis.document = doc;
  globalThis.Node = FakeNode;
  globalThis.localStorage = localStorage;
  globalThis.matchMedia = (q) => ({
    media: q,
    matches: q.includes('min-width: 1024px') ? wide : false,
    addEventListener() {},
    removeEventListener() {}
  });
  globalThis.CSSStyleSheet = FakeCSSStyleSheet;
  globalThis.innerWidth = innerWidth;
  globalThis.innerHeight = innerHeight;
  globalThis.requestAnimationFrame = (fn) => { fn(); return 1; };

  return {
    doc,
    restore() {
      resetTooltipForTests();
      destroyDetailPanelForTests();
      Object.assign(globalThis, prev);
    }
  };
}

function collectText(nodes) {
  const arr = Array.isArray(nodes) ? nodes : [nodes];
  return arr.filter(Boolean).map((n) => (typeof n === 'string' ? n : n.textContent || '')).join('\n');
}

function assertZeroInlineStyles(root, label) {
  const styled = root.querySelectorAll('[style]');
  assert.equal(styled.length, 0, `${label}: found ${styled.length} inline [style] attributes`);
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const NOW_ISO = '2026-12-18T12:00:00Z';
const TODAY_ISO = '2026-12-18';
const EXACT_A = fx.births[0].person; // Ada Lindqvist (exact)
const EXACT_B = fx.births[2].person; // Mateo Okafor (exact)
const UNKNOWN_PERSON = fx.births.find((b) => b.person.time?.certainty === 'unknown')?.person
  || { name: 'Sam Unknown', date: '1988-06-14', time: { certainty: 'unknown' }, utcOffset: 5.5, iana: 'Asia/Kolkata', lat: 19.076, lon: 72.8777, place: 'Mumbai, India' };

// ---------------------------------------------------------------------------
// 1. timing-ruler.js: Pure Viewport & Calendar Ruler Math
// ---------------------------------------------------------------------------

test('timing-ruler pure math: instantAt, ratioAt, zoomWindow, panWindow, clampWindow, panTimeline, clipInterval, calendarRuler', () => {
  const bounds = { start: isoToUtcMs('2025-12-17'), end: isoToUtcMs('2027-12-19') + DAY };
  const center = isoToUtcMs(TODAY_ISO, { noon: true });

  // Preset ranges stay clamped inside bounds
  for (const p of ZOOM_PRESETS) {
    const r = rangeForPreset(center, p.days, bounds);
    assert.ok(r.start >= bounds.start && r.end <= bounds.end, `preset ${p.key} inside bounds`);
    assert.ok(r.end > r.start);
  }

  // Round-trip instantAt <-> ratioAt
  const r6m = rangeForPreset(center, 183, bounds);
  const mid = instantAt(r6m, 0.5);
  assert.ok(Math.abs(ratioAt(r6m, mid) - 0.5) < 1e-9);
  assert.equal(utcMsToIso(isoToUtcMs('2026-07-04', { noon: true })), '2026-07-04');

  // Zoom in narrows span while anchoring cursor ratio
  const zoomedIn = zoomWindow(r6m, 2, 0.25);
  assert.ok(zoomedIn.end - zoomedIn.start < r6m.end - r6m.start);
  assert.ok(Math.abs(instantAt(zoomedIn, 0.25) - instantAt(r6m, 0.25)) <= 1000);

  // Pan preserves exact span & clampWindow keeps it inside bounds
  const panned = panWindow(r6m, 30 * DAY);
  assert.equal(panned.end - panned.start, r6m.end - r6m.start);
  const clamped = clampWindow(panWindow(r6m, 1000 * DAY), bounds);
  assert.equal(clamped.end, bounds.end);

  // panTimeline moves window and selected instant safely inside bounds
  const pt = panTimeline(r6m, center, 15 * DAY, bounds);
  assert.ok(pt.selected >= pt.range.start && pt.selected <= pt.range.end);

  // clipInterval clips and sets clippedStart/clippedEnd flags
  const clipped = clipInterval({ start: r6m.start - 10 * DAY, end: r6m.end + 10 * DAY }, r6m);
  assert.equal(clipped.start, r6m.start);
  assert.equal(clipped.end, r6m.end);
  assert.equal(clipped.clippedStart, true);
  assert.equal(clipped.clippedEnd, true);
  assert.equal(clipInterval({ start: r6m.end + DAY, end: r6m.end + 5 * DAY }, r6m), null);

  // calendarRuler produces clean month, day, and hour cells with ZERO raw ISO labels
  const monthRuler = calendarRuler(r6m, 'UTC', 'en-US', 780);
  assert.ok(monthRuler.cells.length >= 6);
  assert.equal(monthRuler.cells[0].granularity, 'month');
  for (const c of monthRuler.cells) {
    assert.ok(!ISO_DATE_RE.test(c.label), `month label must not be raw ISO: ${c.label}`);
  }

  const dayRuler = calendarRuler({ start: center - 15 * DAY, end: center + 15 * DAY }, 'UTC', 'en-US', 780);
  assert.ok(dayRuler.cells.length >= 28);
  assert.equal(dayRuler.cells[0].granularity, 'day');

  const hourRuler = calendarRuler({ start: center, end: center + 24 * HOUR }, 'UTC', 'en-US', 780);
  assert.equal(hourRuler.cells.length, 24);
  assert.equal(hourRuler.cells[0].granularity, 'hour');
});

// ---------------------------------------------------------------------------
// 2. timing-ruler.js: Interactive SVG DOM, Zoom, Scrub, Tooltip, Unknown Era
// ---------------------------------------------------------------------------

test('createTimingRuler renders <svg class="tl-svg"> with 0 [style], zoom/scrub/pin, and omits Era when unknown', () => {
  const env = createMiniDom();
  try {
    const tEnvExact = buildEnvelope({ kind: 'timing', person: EXACT_A, now: NOW_ISO, asOf: TODAY_ISO, detail: 'full', scan: 'full' });
    const host = env.doc.createElement('div');
    env.doc.body.appendChild(host);

    const pickedDates = [];
    const ruler = createTimingRuler(host, {
      minDate: '2025-12-17',
      maxDate: '2027-12-19',
      todayIso: TODAY_ISO,
      selectedDate: TODAY_ISO,
      era: tEnvExact.data.era,
      chapters: tEnvExact.data.chapters,
      leadChapterId: tEnvExact.data.rightNow?.chapterId || null,
      onSelectDate: (iso) => pickedDates.push(iso)
    });

    assert.ok(ruler.svg, 'renders SVG element');
    assert.equal(ruler.svg.classList.contains('tl-svg'), true);
    assertZeroInlineStyles(env.doc.documentElement, 'timing-ruler initial');
    assert.ok(!ISO_DATE_RE.test(ruler.svg.textContent), `SVG must not leak raw ISO dates: ${ruler.svg.textContent}`);

    // Era track is rendered for exact birth time
    assert.ok(ruler.svg.querySelectorAll('[data-era-kind="mahadasha"]').length === 1);
    // Chapter bars are rendered
    const bars = ruler.svg.querySelectorAll('[data-tl-chapter]');
    assert.ok(bars.length > 0, 'renders chapter bars');

    // Zoom preset 1M narrows window, 2Y expands to full scan
    const beforeSpan = ruler.getState().range.end - ruler.getState().range.start;
    ruler.setZoomPreset('1m');
    const span1m = ruler.getState().range.end - ruler.getState().range.start;
    assert.ok(span1m < beforeSpan, '1M zoom narrows visible range');
    ruler.setZoomPreset('2y');
    const span2y = ruler.getState().range.end - ruler.getState().range.start;
    assert.ok(span2y > beforeSpan, '2Y zoom expands visible range');

    // Pointer scrub on ruler header updates selectedDate and fires callback
    const svgHost = host.querySelector('[data-role="tl-svg-host"]');
    svgHost.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 100, clientY: 12, pointerId: 1, pointerType: 'mouse' });
    svgHost.dispatchEvent({ type: 'pointerup', clientX: 100, clientY: 12, pointerId: 1, pointerType: 'mouse' });
    assert.ok(pickedDates.length >= 1, 'pointer scrub fires onSelectDate');
    assert.notEqual(ruler.getState().selectedDate, TODAY_ISO);

    // Hovering a chapter bar shows floating tooltip with ZERO inline styles
    const firstBar = ruler.svg.querySelector('[data-tl-chapter]');
    firstBar.dispatchEvent({ type: 'pointerover', pointerType: 'mouse', clientX: 250, clientY: 90 });
    assert.equal(isTooltipVisible(), true, 'hovering chapter bar shows tooltip');
    assertZeroInlineStyles(env.doc.documentElement, 'timing-ruler after hover tooltip');

    // Pinning marks bar with .is-pinned
    const pinId = firstBar.getAttribute('data-tl-chapter');
    ruler.setPinned({ kind: 'chapter', id: pinId });
    assert.equal(ruler.svg.querySelectorAll('.is-pinned').length, 1);

    ruler.destroy();

    // Unknown birth time omits Era track honestly
    const tEnvUnknown = buildEnvelope({ kind: 'timing', person: UNKNOWN_PERSON, now: NOW_ISO, asOf: TODAY_ISO, detail: 'full', scan: 'full' });
    assert.equal(tEnvUnknown.data.era, null);
    const hostU = env.doc.createElement('div');
    env.doc.body.appendChild(hostU);
    const rulerU = createTimingRuler(hostU, {
      minDate: '2025-12-17',
      maxDate: '2027-12-19',
      todayIso: TODAY_ISO,
      selectedDate: TODAY_ISO,
      era: tEnvUnknown.data.era,
      chapters: tEnvUnknown.data.chapters
    });
    assert.equal(rulerU.svg.querySelectorAll('[data-era-kind]').length, 0, 'Era track omitted when birth time unknown');
    assertZeroInlineStyles(env.doc.documentElement, 'timing-ruler unknown time');
    rulerU.destroy();
  } finally {
    env.restore();
  }
});

// ---------------------------------------------------------------------------
// 3. timing-details.js: Detail Panel Renderer across Chapter, Era, Weather, Transit Graph
// ---------------------------------------------------------------------------

test('renderTimingDetail covers chapter, era, weather, transit gate & center cleanly (0 banned words, 0 leaks)', () => {
  const env = createMiniDom();
  try {
    const corpus = TEST_CORPUS;

    assert.equal(getDetailRenderer('timing'), renderTimingDetail, 'timing renderer registered');

    const fullTimingEnv = buildEnvelope({
      kind: 'timing', person: EXACT_A, now: NOW_ISO, asOf: TODAY_ISO, detail: 'full', scan: 'full', corpus
    });
    const viewData = timingOn(fullTimingEnv.data, TODAY_ISO);
    const hdEnv = buildEnvelope({ kind: 'chart', system: 'hd', person: EXACT_A, now: NOW_ISO, asOf: TODAY_ISO, detail: 'standard' });
    const hdModel = envelopeToHdModel(hdEnv);
    const transitActs = calculateTransitGates(TODAY_ISO, 12, 0).gates;
    const transitGraph = buildTransitGraph(hdModel, transitActs, 'overlay');

    let jumpedDate = null;
    const ctx = {
      fullTimingEnv,
      viewData,
      selectedDate: TODAY_ISO,
      todayIso: TODAY_ISO,
      hdModel,
      transitGraph,
      transitActivations: transitActs,
      actions: {
        onWriteNote: () => {},
        onChapterReading: () => {},
        onCopyForAi: () => {},
        onJumpToDate: (iso) => { jumpedDate = iso; }
      }
    };

    // Chapter detail
    const ch = viewData.chapters[0];
    const chRes = renderTimingDetail('chapter', ch.id, ctx);
    assert.ok(chRes, 'renders chapter detail');
    assert.equal(chRes.pin.kind, 'chapter');
    assert.equal(chRes.pin.id, ch.id);
    assert.ok(chRes.editorialIds.length >= 1, 'provides editorialIds for async slot');
    const chText = `${chRes.label}\n${chRes.title}\n${collectText(chRes.sections)}`;
    assert.ok(!ISO_DATE_RE.test(chText), `no raw ISO dates in chapter detail: ${chText}`);
    assert.ok(!/\bch:[a-z]/i.test(chText), `no raw ch: calc IDs in chapter detail`);
    assert.deepEqual(findBannedWords(chText), [], `zero banned words in chapter detail`);
    assertNeutralText(chText);

    // Peak jump button invokes onJumpToDate
    const jumpWrap = env.doc.createElement('div');
    jumpWrap.append(...chRes.sections);
    const peakBtn = jumpWrap.querySelector('[data-jump-peak-date]');
    if (peakBtn) {
      peakBtn.click();
      assert.ok(jumpedDate, 'clicking pass date button invokes onJumpToDate');
    }

    // Era details (Mahadasha & Antardasha)
    for (const kind of ['mahadasha', 'antardasha']) {
      const eraRes = renderTimingDetail('era', kind, ctx);
      assert.ok(eraRes, `renders era:${kind}`);
      const text = `${eraRes.label}\n${eraRes.title}\n${collectText(eraRes.sections)}`;
      assert.ok(!ISO_DATE_RE.test(text));
      assertNeutralText(text);
    }

    // Weather pill detail
    const wFact = fullTimingEnv.data.weather[0];
    const wRes = renderTimingDetail('weather', wFact.id, ctx);
    assert.ok(wRes, 'renders weather pill detail');
    assertNeutralText(`${wRes.label}\n${wRes.title}\n${collectText(wRes.sections)}`);

    // Transit bodygraph gate & center
    const transitGateNum = Object.values(transitActs)[0].gate;
    const gRes = renderTimingDetail('gate', String(transitGateNum), ctx);
    assert.ok(gRes && gRes.pin.kind === 'gate');
    assertNeutralText(`${gRes.label}\n${gRes.title}\n${collectText(gRes.sections)}`);

    const cRes = renderTimingDetail('center', 'sacral', ctx);
    assert.ok(cRes && cRes.pin.kind === 'center');
    assertNeutralText(`${cRes.label}\n${cRes.title}\n${collectText(cRes.sections)}`);
  } finally {
    env.restore();
  }
});

// ---------------------------------------------------------------------------
// 4. bond-details.js: Channels, Synastry, Gene Keys (64 keys + 21 rings), Vedic Moons, Overlaps
// ---------------------------------------------------------------------------

test('renderBondDetail covers all kinds across 4 contexts with 0 compatibility scores and 0 Gene Keys IP leaks', () => {
  const env = createMiniDom();
  try {
    const corpus = TEST_CORPUS;
    const personalEnt = entitlementsFor({ plan: 'personal' });

    assert.equal(getDetailRenderer('bond'), renderBondDetail, 'bond renderer registered');

    const hdEnvA = buildEnvelope({ kind: 'chart', system: 'hd', person: EXACT_A, now: NOW_ISO, asOf: TODAY_ISO, detail: 'standard' });
    const hdEnvB = buildEnvelope({ kind: 'chart', system: 'hd', person: EXACT_B, now: NOW_ISO, asOf: TODAY_ISO, detail: 'standard' });
    const hdModelA = envelopeToHdModel(hdEnvA);
    const hdModelB = envelopeToHdModel(hdEnvB);
    const pair = pairModel(hdModelA, hdModelB);

    // Check context-matched reflection questions across all 4 contexts
    const contextQuestions = new Set();
    let sampleBondEnv = null;
    for (const bondCtx of BOND_CONTEXTS) {
      const bondEnv = buildBondEnvelope({
        a: EXACT_A, b: EXACT_B, context: bondCtx, now: NOW_ISO, asOf: TODAY_ISO,
        detail: 'standard', entitlements: personalEnt, includeTiming: true, corpus
      });
      if (!sampleBondEnv) sampleBondEnv = bondEnv;
      const ctx = {
        bondEnv, context: bondCtx, nameA: EXACT_A.name, nameB: EXACT_B.name,
        hdModelA, hdModelB, pair, uncertainGates: new Set(), uncertainCenters: new Set()
      };
      const defRes = renderBondDetail('definition', 'self', ctx);
      const wrap = env.doc.createElement('div');
      wrap.append(...defRes.sections);
      const q = wrap.querySelector('[data-role="dp-context-question"]')?.textContent || '';
      if (q) contextQuestions.add(q);

      const fullText = `${defRes.label}\n${defRes.title}\n${wrap.textContent}`;
      assert.ok(!BOND_SCORE_FORBIDDEN_RE.test(fullText), `no compatibility score in definition:${bondCtx}`);
      assertNeutralText(fullText);
    }
    assert.ok(contextQuestions.size >= 3, `expected context-specific questions across contexts, got ${contextQuestions.size}`);

    const ctx = {
      bondEnv: sampleBondEnv, context: 'romantic', nameA: EXACT_A.name, nameB: EXACT_B.name,
      hdModelA, hdModelB, pair, uncertainGates: new Set(), uncertainCenters: new Set()
    };

    // Gate, Center, Channel, ConnType, Person
    for (const [kind, id] of [
      ['gate', String(hdModelA.gates.all[0])],
      ['center', 'sacral'],
      ['channel', sampleBondEnv.data.structure.channels[0].gates.join('-')],
      ['conntype', 'electromagnetic'],
      ['conntype', 'companionship'],
      ['conntype', 'compromise'],
      ['conntype', 'dominance'],
      ['person', 'a'],
      ['person', 'b']
    ]) {
      const res = renderBondDetail(kind, id, ctx);
      assert.ok(res, `renders bond ${kind}:${id}`);
      const txt = `${res.label}\n${res.title}\n${collectText(res.sections)}`;
      assert.ok(!BOND_SCORE_FORBIDDEN_RE.test(txt), `no compatibility score in ${kind}:${id}`);
      assertNeutralText(txt);
    }

    // Tropical Synastry
    const firstSyn = sampleBondEnv.data.structure.synastry[0];
    assert.ok(firstSyn, 'fixture pair has at least 1 synastry aspect');
    const synRes = renderBondDetail('synastry', `${firstSyn.a}|${firstSyn.aspect}|${firstSyn.b}`, ctx);
    assert.ok(synRes);
    const synTxt = `${synRes.label}\n${synRes.title}\n${collectText(synRes.sections)}`;
    assert.ok(synTxt.includes(`${firstSyn.orbDeg}°`));
    assert.ok(!BOND_SCORE_FORBIDDEN_RE.test(synTxt));
    assertNeutralText(synTxt);

    // Gene Keys: every key 1..64 shows its Shadow · Gift · Siddhi labels, Programming Partner and Codon
    // Ring with the genekeys.com credit; every one of the 21 Codon Rings is named. No wall violation.
    for (let k = 1; k <= 64; k++) {
      const gkRes = renderBondDetail('hexagram', String(k), ctx);
      assert.ok(gkRes, `renders Gene Keys key ${k}`);
      assert.ok(gkRes.label.startsWith('Gene Keys'), `uses Gene Keys naming, got ${gkRes.label}`);
      const gkTxt = `${gkRes.label}\n${gkRes.title}\n${collectText(gkRes.sections)}`;
      const t = spectrumOf(k);
      for (const w of [t.shadow, t.gift, t.siddhi]) assert.ok(gkTxt.includes(w), `key ${k} shows label ${w}`);
      assert.match(gkTxt, /Programming Partner/, `key ${k} names its Programming Partner`);
      assert.ok(!/Wheel.opposite|Codon Group|Amino-acid group/i.test(gkTxt), `key ${k}: no stale wording`);
      const ring = Object.values(CODON_RINGS).find((r) => r.gates.includes(k));
      assert.ok(gkTxt.includes(ringNameOf(ring.id)), `key ${k} names its Codon Ring`);
      assert.ok(hasCredit(gkTxt), `key ${k} carries the credit`);
      assert.deepEqual(findNeutralTextViolations(gkTxt, { mask: [EXACT_A.name, EXACT_B.name] }), [], `key ${k} passes the wall`);
    }
    for (const ringId of Object.keys(CODON_RINGS)) {
      const ringRes = renderBondDetail('codon', ringId, ctx);
      assert.ok(ringRes, `renders Codon Ring ${ringId}`);
      assert.equal(ringRes.label, 'Gene Keys · Codon Ring');
      assert.equal(ringRes.title, `${ringNameOf(ringId)} · ${CODON_RINGS[ringId].aminoAcid}`);
      const ringTxt = `${ringRes.label}\n${ringRes.title}\n${collectText(ringRes.sections)}`;
      assert.ok(hasCredit(ringTxt), `ring ${ringId} carries the credit`);
      assert.deepEqual(findNeutralTextViolations(ringTxt, { mask: [EXACT_A.name, EXACT_B.name] }), [], `ring ${ringId} passes the wall`);
    }

    // Jyotish Moons: ZERO compatibility scores, ZERO Ashtakoota points
    const vedicRes = renderBondDetail('vedic-moons', 'self', ctx);
    assert.ok(vedicRes);
    const vedicTxt = `${vedicRes.label}\n${vedicRes.title}\n${collectText(vedicRes.sections)}`;
    assert.ok(vedicTxt.includes(sampleBondEnv.data.structure.vedic.a.sign));
    assert.ok(vedicTxt.includes('signs apart'));
    assert.ok(!BOND_SCORE_FORBIDDEN_RE.test(vedicTxt), `no Ashtakoota/compatibility score in vedic-moons`);
    assertNeutralText(vedicTxt);

    // Bond chapter labels spell aspects out: □ and ☌ render as boxes in many UI fonts
    const snapIds = [sampleBondEnv.data.snapshot?.a, sampleBondEnv.data.snapshot?.b].filter(Boolean);
    assert.ok(snapIds.length > 0, 'sample bond has a snapshot chapter to label');
    for (const cid of snapIds) {
      const label = bondChapterLabel(cid, { editorial: {} });
      assert.ok(label && !/[☌☍□△⚹]/.test(label), `aspect words, not glyphs: ${label}`);
    }

    // Relational Timing Overlap
    const overlaps = sampleBondEnv.data.timeline?.overlaps || [];
    if (overlaps.length > 0) {
      const ovRes = renderBondDetail('overlap', '0', ctx);
      assert.ok(ovRes);
      const ovTxt = `${ovRes.label}\n${ovRes.title}\n${collectText(ovRes.sections)}`;
      assert.ok(!/\bch:[a-z]/i.test(ovTxt), 'no raw ch: calc IDs in overlap detail');
      assert.ok(!ISO_DATE_RE.test(ovTxt), 'no raw ISO dates in overlap detail');
      assert.ok(!/[☌☍□△⚹]/.test(ovTxt), 'overlap detail spells aspects as words (glyphs fall back to boxes)');
      assert.ok(!BOND_SCORE_FORBIDDEN_RE.test(ovTxt));
      assertNeutralText(ovTxt);
    }

    // Unknown-time pair: honest omission of Vedic Moons + uncertain callouts
    const bondUnknown = buildBondEnvelope({
      a: EXACT_A, b: UNKNOWN_PERSON, context: 'friend', now: NOW_ISO, asOf: TODAY_ISO, corpus
    });
    const hdModelU = envelopeToHdModel(buildEnvelope({ kind: 'chart', system: 'hd', person: UNKNOWN_PERSON, now: NOW_ISO, asOf: TODAY_ISO }));
    const ctxU = {
      bondEnv: bondUnknown, context: 'friend', nameA: EXACT_A.name, nameB: UNKNOWN_PERSON.name,
      hdModelA, hdModelB: hdModelU, pair: pairModel(hdModelA, hdModelU),
      uncertainGates: new Set([hdModelA.gates.all[0]]), uncertainCenters: new Set(['sacral'])
    };
    const vedicU = renderBondDetail('vedic-moons', 'self', ctxU);
    assert.ok(/Omitted/i.test(collectText(vedicU.sections)), 'omits Jyotish Moons honestly when unknown birth time');

    // Back-stack navigation via detail-panel.js
    initDetailPanel();
    const pins = [];
    registerScope('bond', {
      context: () => ctx,
      onShow: (_e, r) => pins.push(r.pin || null),
      onClose: () => pins.push('closed')
    });
    openDetail('bond', 'center', 'sacral');
    openDetail('bond', 'gate', String(hdModelA.gates.all[0]), { push: true });
    assert.equal(getDetailStack().length, 2);
    backDetail();
    assert.equal(getDetailStack().length, 1);
    assert.equal(getDetailStack()[0].kind, 'center');
    closeDetail();
    assert.equal(pins.at(-1), 'closed');
  } finally {
    env.restore();
  }
});

// ---------------------------------------------------------------------------
// 5. Composite & Transit Bodygraphs in Light & Dark Mode — ZERO [style]
// ---------------------------------------------------------------------------

test('Composite and Transit bodygraphs render in light & dark mode with ZERO [style] attributes', () => {
  for (const theme of ['light', 'dark']) {
    const env = createMiniDom({ theme });
    try {
      const hdA = envelopeToHdModel(buildEnvelope({ kind: 'chart', system: 'hd', person: EXACT_A, now: NOW_ISO, asOf: TODAY_ISO }));
      const hdB = envelopeToHdModel(buildEnvelope({ kind: 'chart', system: 'hd', person: UNKNOWN_PERSON, now: NOW_ISO, asOf: TODAY_ISO }));

      const compHost = env.doc.createElement('div');
      env.doc.body.appendChild(compHost);
      const compApi = renderInteractiveBodygraph(compHost, hdA, {
        composite: {
          chartA: hdA, chartB: hdB, labelA: EXACT_A.name, labelB: UNKNOWN_PERSON.name,
          uncertainGates: new Set([hdA.gates.all[0]]),
          uncertainCenters: new Set(['sacral'])
        },
        animate: false,
        theme
      });
      assert.equal(compApi.svg.getAttribute('data-theme'), theme);
      assert.ok(compApi.svg.querySelectorAll('[data-time-sensitive="true"]').length >= 1, 'time-sensitive dashed markers present');
      assertZeroInlineStyles(env.doc.documentElement, `composite bodygraph (${theme})`);
      compApi.destroy();

      const transitHost = env.doc.createElement('div');
      env.doc.body.appendChild(transitHost);
      const transitActs = calculateTransitGates(TODAY_ISO, 12, 0).gates;
      const tGraph = buildTransitGraph(hdA, transitActs, 'overlay');
      const tApi = renderInteractiveBodygraph(transitHost, hdA, {
        transitModel: tGraph,
        planetColumns: false,
        animate: false,
        theme
      });
      assert.equal(tApi.svg.getAttribute('data-theme'), theme);
      assertZeroInlineStyles(env.doc.documentElement, `transit bodygraph (${theme})`);
      tApi.destroy();
    } finally {
      env.restore();
    }
  }
});

// ---------------------------------------------------------------------------
// 6. Build check: editorial-corpus NOT preloaded in app/dist/index.html
// ---------------------------------------------------------------------------

test('Timing lenses: switcher, HD bodygraph host, Gene Keys pulse/resonances/schedule, Vedic hero; Dasha only on the Vedic ruler', () => {
  const env = createMiniDom();
  try {
    const timingEnv = buildEnvelope({ kind: 'timing', person: EXACT_B, now: NOW_ISO, asOf: TODAY_ISO, detail: 'full', scan: 'full' });

    // Lens switcher: five tabs in system order, one selected, keyboard moves the lens
    const picked = [];
    const sw = renderLensSwitcher({ lens: 'hd', onChange: (id) => picked.push(id) });
    const tabs = sw.root.querySelectorAll('[role="tab"]');
    assert.deepEqual(tabs.map((t) => t.textContent), ['All', 'Astrology', 'Human Design', 'Gene Keys', 'Vedic']);
    assert.equal(sw.root.getAttribute('role'), 'tablist');
    assert.deepEqual(tabs.filter((t) => t.getAttribute('aria-selected') === 'true').map((t) => t.dataset.timingLensTab), ['hd']);
    assert.deepEqual(tabs.map((t) => t.getAttribute('tabindex')), ['-1', '-1', '0', '-1', '-1']);
    sw.root.dispatchEvent({ type: 'keydown', key: 'ArrowRight', target: tabs[2], preventDefault() {} });
    assert.deepEqual(picked, ['gene-keys']);

    // Rulers: All carries no Vedic rows, Vedic carries every Dasha span in the window
    const allHost = env.doc.createElement('div');
    env.doc.body.appendChild(allHost);
    const allCfg = rulerOptionsForLens('all', timingEnv.data);
    const allRuler = createTimingRuler(allHost, { minDate: '2025-12-17', maxDate: '2027-12-19', todayIso: TODAY_ISO, selectedDate: TODAY_ISO, ...allCfg });
    assert.equal(allRuler.svg.querySelectorAll('[data-era-span]').length, 0, 'All ruler: no Dasha rows');
    assert.ok(allRuler.svg.querySelectorAll('[data-tl-chapter]').length > 0);
    allRuler.destroy();
    const vHost = env.doc.createElement('div');
    env.doc.body.appendChild(vHost);
    const spans = dashaSpans(timingEnv.data);
    const vCfg = rulerOptionsForLens('vedic', timingEnv.data, spans);
    const vRuler = createTimingRuler(vHost, { minDate: '2025-12-17', maxDate: '2027-12-19', todayIso: TODAY_ISO, selectedDate: TODAY_ISO, initialPreset: '2y', ...vCfg });
    const eraBars = vRuler.svg.querySelectorAll('[data-era-span]').map((n) => n.getAttribute('data-era-span'));
    assert.ok(eraBars.includes('era:mahadasha') && eraBars.includes('era:antardasha'), `today's periods: ${eraBars}`);
    assert.ok(eraBars.some((k) => k.startsWith('dasha:antardasha:')), 'other Antardasha spans drawn');
    vRuler.setPinned({ kind: 'dasha', id: eraBars.find((k) => k.startsWith('dasha:')).slice(6) });
    assert.equal(vRuler.svg.querySelectorAll('.is-pinned').length, 1);
    vRuler.destroy();
    // ... and a non-current span opens its own detail
    const spanKey = eraBars.find((k) => k.startsWith('dasha:'));
    const det = renderTimingDetail('dasha', spanKey.slice(6), { dashaSpans: spans, selectedDate: TODAY_ISO, todayIso: TODAY_ISO });
    assert.match(det.title, /Antardasha/);
    assert.ok(!ISO_DATE_RE.test(collectText(det.sections)));

    // Human Design lens: bodygraph host present (open, not in a disclosure), channels, centers, gates, shifts
    const hdEnv = buildEnvelope({ kind: 'chart', system: 'hd', person: EXACT_B, now: NOW_ISO, asOf: TODAY_ISO, detail: 'standard' });
    const hdModel = envelopeToHdModel(hdEnv);
    const sky = skyOn(TODAY_ISO);
    const hd = buildHdLens({
      dateIso: TODAY_ISO, isToday: true, sky, report: hdSkyReport(hdModel, sky), shifts: upcomingGateShifts(TODAY_ISO),
      mode: 'overlay', bodies: PLANET_ORDER, onMode: () => {}, onJump: () => {}
    });
    env.doc.body.appendChild(hd.root);
    assert.equal(hd.graphHost.dataset.role, 'timing-transit-bodygraph');
    assert.equal(hd.graphHost.closest('details'), null, 'bodygraph is not tucked in a disclosure');
    renderInteractiveBodygraph(hd.graphHost, hdModel, { transitModel: buildTransitGraph(hdModel, sky, 'overlay'), planetColumns: false, animate: false });
    assert.ok(hd.graphHost.querySelector('svg'), 'bodygraph svg rendered');
    for (const role of ['hd-transit-channels', 'hd-conditioning-centers', 'hd-planetary-gates', 'hd-gate-shifts']) {
      assert.ok(hd.root.querySelector(`[data-role="${role}"]`), role);
    }
    assert.equal(hd.root.querySelectorAll('[data-sky-body]').length, 13, 'Sun, Earth, Moon, Nodes, Mercury to Pluto');
    assert.ok(hd.root.querySelectorAll('[data-transit-mode]').length === 2);

    // Gene Keys lens: pulse, resonances (with a click target into the Gene Keys panel), schedule, credit
    const gkEnv = buildEnvelope({ kind: 'chart', system: 'gk', person: EXACT_B, now: NOW_ISO, asOf: TODAY_ISO, detail: 'standard' });
    const spheres = gkSpheresOf(gkEnv);
    const pulse = gkPulse(TODAY_ISO);
    const gk = buildGkLens({
      dateIso: TODAY_ISO, isToday: true, pulse, schedule: sunSchedule(TODAY_ISO, 6),
      resonances: gkResonances(spheres, sky), spheres, onJump: () => {}
    });
    env.doc.body.appendChild(gk);
    assert.equal(gk.dataset.detailScope, 'timing-gk');
    const pulseEl = gk.querySelector('[data-role="gk-pulse"]');
    assert.ok(pulseEl.textContent.includes(`Key ${pulse.sun.keyLine}`) && pulseEl.textContent.includes(`Key ${pulse.earth.keyLine}`));
    assert.ok(pulseEl.textContent.includes(pulse.sun.spectrum.gift), 'Sun triad strip');
    assert.ok(gk.querySelector('[data-role="gk-resonances"]'));
    assert.equal(gk.querySelector('[data-role="gk-schedule"]').querySelectorAll('[data-pulse-start]').length, 6);
    assert.ok(gk.querySelectorAll('[data-detail]').every((n) => /^(hexagram|sphere|codon):/.test(n.dataset.detail)));
    const credit = gk.querySelector('[data-role="gk-credit"]').textContent;
    assert.ok(/Rudd/.test(credit) && /genekeys\.com/.test(credit));
    // Review r4: near the window's end, schedule rows past the last viewable day are disabled, not dead buttons
    const lateSched = sunSchedule(TODAY_ISO, 6);
    const lastDay = lateSched.filter((p) => !p.current)[1].jumpIso;
    const gkLate = buildGkLens({
      dateIso: TODAY_ISO, isToday: true, pulse, schedule: lateSched,
      resonances: gkResonances(spheres, sky), spheres, onJump: () => {}, maxDate: lastDay
    });
    const lateBtns = [...gkLate.querySelector('[data-role="gk-schedule"]').querySelectorAll('[data-jump-date]')];
    const off = (b) => b.getAttribute('aria-disabled') === 'true';
    assert.ok(lateBtns.some(off) && lateBtns.some((b) => !off(b)));
    assert.ok(lateBtns.every((b) => off(b) === (b.dataset.jumpDate > lastDay)));
    assert.match(lateBtns.find(off).getAttribute('aria-label'), /past the last day you can view/);

    // All lens sky bar: both lens buttons, the credit, and the active channels line
    const bar = buildSkySummary({ pulse, report: hdSkyReport(hdModel, sky), isToday: true, dateIso: TODAY_ISO, onOpenLens: (l) => picked.push(l) });
    bar.querySelector('[data-open-lens="hd"]').click();
    assert.equal(picked.at(-1), 'hd');
    assert.ok(/genekeys\.com/.test(bar.textContent));

    // Vedic lens hero: today's periods, clickable to the era detail
    const vedic = buildVedicLens({
      dateIso: TODAY_ISO, isToday: true, now: dashaOn(spans, TODAY_ISO), era: timingEnv.data.era,
      certainty: 'exact', uncertaintyNotes: [], changes: []
    });
    assert.ok(vedic.querySelector('[data-detail="era:mahadasha"]') && vedic.querySelector('[data-detail="era:antardasha"]'));
    const vedicU = buildVedicLens({ dateIso: TODAY_ISO, isToday: true, now: { maha: null, antar: null }, era: null, certainty: 'unknown', uncertaintyNotes: [], changes: [] });
    assert.ok(vedicU.querySelector('[data-role="vedic-certainty"]'), 'honest certainty note when time is unknown');

    assertZeroInlineStyles(env.doc.documentElement, 'timing lenses');
  } finally {
    env.restore();
  }
});

test('build check: editorial-corpus is NOT modulepreloaded in app/dist/index.html', () => {
  const indexPath = resolve(ROOT, 'app/dist/index.html');
  assert.ok(existsSync(indexPath), 'app/dist/index.html exists (run npm run build first)');
  const html = readFileSync(indexPath, 'utf8');
  assert.ok(!/modulepreload[^>]*editorial-corpus/i.test(html), 'editorial-corpus must remain async (not preloaded)');
});
