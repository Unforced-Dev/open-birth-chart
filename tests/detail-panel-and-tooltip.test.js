/**
 * Shared Craft Foundation & Gene Keys Naming Tests (`tests/detail-panel-and-tooltip.test.js`).
 *
 * Covers:
 * 1. `theme.js` (init, toggle, persistence, matchMedia system mode, listener notifications)
 * 2. `detail-panel.js` & `detail-renderers.js` (registry, Back stack, SVG pin callbacks,
 *    wide .dp-side vs narrow .dp-sheet, zero inline styles, CSP-safe builders)
 * 3. `tooltip.js` (singleton, adoptedStyleSheets translate3d, viewport clamping/flip,
 *    touch gating, zero inline [style] attributes)
 * 4. `@natal/plates` dark theme tokens (`themeColors('dark')`, `themeElements('dark')`),
 *    frameless bare frames, subpath exports (`./bodygraph`, `./wheel`, `./vedic`,
 *    `./places`, `./genekeys`), and `Gene Keys` plate title passing `assertNeutralText`
 * 5. `/gene-keys` canonical route + `/hexagrams` 301 redirect in Worker + client slug
 *    and `store.js` normalization (`'hexagrams'` -> `'gene-keys'`)
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildEnvelope, assertNeutralText } from '@natal/contract';
import { COLOR, ELEMENT, themeColors, themeElements } from '@natal/plates/tokens';
import { renderBodygraphPlate } from '@natal/plates/bodygraph';
import { renderTropicalWheelPlate } from '@natal/plates/wheel';
import { renderVedicPlate } from '@natal/plates/vedic';
import { renderPlacesPlate } from '@natal/plates/places';
import { renderGeneKeysPlate } from '@natal/plates/genekeys';
import { defaultHandler } from '../worker/handler.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

// ---------------------------------------------------------------------------
// Minimal deterministic DOM shim for testing SPA modules in Node
// ---------------------------------------------------------------------------

function createMiniDom({ wide = true, prefersDark = false, innerWidth = 1280, innerHeight = 800 } = {}) {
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
      this.scrollTop = 0;
      this.offsetParent = {};
      this.rect = { width: 180, height: 48, top: 0, left: 0 };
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
    createTextNode: (txt) => new FakeText(txt),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
      if (docListeners.has(evt.type)) {
        for (const fn of [...docListeners.get(evt.type)]) fn(evt);
      }
    },
    querySelector: (sel) => doc.documentElement.querySelector(sel),
    querySelectorAll: (sel) => doc.documentElement.querySelectorAll(sel)
  };
  doc.documentElement = new FakeElement('html');
  doc.body = new FakeElement('body');
  doc.documentElement.appendChild(doc.body);
  doc.activeElement = doc.body;

  const mqMap = new Map();
  const stateFlags = { wide, prefersDark };

  function matchMedia(query) {
    if (!mqMap.has(query)) {
      const listeners = new Set();
      mqMap.set(query, {
        media: query,
        get matches() {
          if (query.includes('min-width: 1024px')) return stateFlags.wide;
          if (query.includes('prefers-color-scheme: dark')) return stateFlags.prefersDark;
          return false;
        },
        addEventListener(type, fn) { if (type === 'change') listeners.add(fn); },
        removeEventListener(type, fn) { if (type === 'change') listeners.delete(fn); },
        fire() { for (const fn of [...listeners]) fn({ matches: this.matches }); }
      });
    }
    return mqMap.get(query);
  }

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
  globalThis.matchMedia = matchMedia;
  globalThis.CSSStyleSheet = FakeCSSStyleSheet;
  globalThis.innerWidth = innerWidth;
  globalThis.innerHeight = innerHeight;
  globalThis.requestAnimationFrame = (fn) => { fn(); return 1; };

  return {
    doc,
    localStorage,
    setWide(next) {
      stateFlags.wide = next;
      mqMap.get('(min-width: 1024px)')?.fire();
    },
    setPrefersDark(next) {
      stateFlags.prefersDark = next;
      mqMap.get('(prefers-color-scheme: dark)')?.fire();
    },
    restore() {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete globalThis[k];
        else globalThis[k] = v;
      }
    }
  };
}

// ---------------------------------------------------------------------------
// 1. Self-hosted fonts presence check
// ---------------------------------------------------------------------------

test('self-hosted Inter + Crimson Pro fonts + fonts.css + OFL.txt are present in app/public/fonts/', () => {
  const expected = [
    'fonts.css',
    'OFL.txt',
    'inter-latin.woff2',
    'inter-latin-ext.woff2',
    'crimson-pro-latin.woff2',
    'crimson-pro-latin-ext.woff2',
    'crimson-pro-italic-latin.woff2',
    'crimson-pro-italic-latin-ext.woff2'
  ];
  for (const file of expected) {
    assert.ok(existsSync(join(ROOT, 'app/public/fonts', file)), `Missing font asset ${file}`);
  }
  const indexHtml = readFileSync(join(ROOT, 'app/index.html'), 'utf8');
  assert.match(indexHtml, /<link rel="stylesheet" href="\/fonts\/fonts\.css">/);
});

// ---------------------------------------------------------------------------
// 2. Theme controller (`app/src/lib/theme.js`)
// ---------------------------------------------------------------------------

test('theme.js: initTheme, setThemePref, toggleTheme, persistence & matchMedia system sync', async () => {
  const dom = createMiniDom({ prefersDark: false });
  try {
    const theme = await import('../app/src/lib/theme.js');
    assert.equal(theme.initTheme(), 'light');
    assert.equal(theme.getThemePref(), 'system');
    assert.equal(dom.doc.documentElement.getAttribute('data-theme'), 'light');

    const events = [];
    const unsub = theme.onThemeChange((resolved, pref) => events.push({ resolved, pref }));

    assert.equal(theme.toggleTheme(), 'dark');
    assert.equal(theme.getThemePref(), 'dark');
    assert.equal(theme.getResolvedTheme(), 'dark');
    assert.equal(dom.localStorage.getItem(theme.THEME_STORAGE_KEY), 'dark');
    assert.equal(dom.doc.documentElement.getAttribute('data-theme'), 'dark');
    assert.deepEqual(events.at(-1), { resolved: 'dark', pref: 'dark' });

    // Re-init reads persisted dark mode cleanly
    assert.equal(theme.initTheme(), 'dark');

    // System mode follows matchMedia changes
    theme.setThemePref('system');
    assert.equal(theme.getResolvedTheme(), 'light');
    dom.setPrefersDark(true);
    assert.equal(theme.getResolvedTheme(), 'dark');
    assert.equal(dom.doc.documentElement.getAttribute('data-theme'), 'dark');

    unsub();
  } finally {
    dom.restore();
  }
});

test('theme.js: printing resolves light, notifies, and restores dark afterwards', async () => {
  const dom = createMiniDom({ prefersDark: false });
  const win = new EventTarget();
  const prevAdd = globalThis.addEventListener;
  globalThis.addEventListener = win.addEventListener.bind(win);
  try {
    const theme = await import('../app/src/lib/theme.js');
    theme.initTheme();
    theme.setThemePref('dark');
    const events = [];
    const unsub = theme.onThemeChange((resolved) => events.push(resolved));

    win.dispatchEvent(new Event('beforeprint'));
    assert.equal(theme.getResolvedTheme(), 'light');
    assert.equal(dom.doc.documentElement.getAttribute('data-theme'), 'light');
    win.dispatchEvent(new Event('afterprint'));
    assert.equal(theme.getResolvedTheme(), 'dark');
    assert.equal(dom.doc.documentElement.getAttribute('data-theme'), 'dark');
    assert.deepEqual(events, ['light', 'dark']);

    // A print that never sends afterprint must not pin the app light: the next choice wins.
    win.dispatchEvent(new Event('beforeprint'));
    theme.setThemePref('dark');
    assert.equal(theme.getResolvedTheme(), 'dark');
    assert.equal(events.at(-1), 'dark', 'listeners re-draw plates dark after a stuck print');
    unsub();
    theme.setThemePref('system');
  } finally {
    globalThis.addEventListener = prevAdd;
    dom.restore();
  }
});

// ---------------------------------------------------------------------------
// 3. Detail panel & decentralized renderer registry
// ---------------------------------------------------------------------------

test('detail-panel.js: registry, Back history stack, SVG pin callbacks, wide vs sheet, zero inline styles', async () => {
  const dom = createMiniDom({ wide: true });
  try {
    const reg = await import('../app/src/lib/detail-renderers.js');
    const dp = await import('../app/src/lib/detail-panel.js');

    dp.destroyDetailPanelForTests();
    dp.initDetailPanel();

    reg.registerDetailRenderer('demo', (kind, id) => {
      if (kind === 'center' && id === 'sacral') {
        return {
          label: 'Center',
          title: 'Sacral',
          pin: { kind: 'center', id: 'sacral' },
          sections: [
            dp.dpText('Motor center of sustained life force.'),
            dp.dpSection('Connected gates', dp.dpChips(dp.dpLink('gate', '34', 'Gate 34', { sub: 'Power' })))
          ]
        };
      }
      if (kind === 'gate' && id === '34') {
        return {
          label: 'Gate 34',
          title: 'Gate of Power',
          pin: { kind: 'gate', id: '34' },
          sections: [dp.dpCallout('Active in Personality Sun', { active: true })]
        };
      }
      return null;
    });

    const pins = [];
    let closedCount = 0;
    dp.registerScope('demo', {
      context: () => ({ ok: true }),
      onShow: (entry, result) => pins.push({ entry, pin: result.pin }),
      onClose: () => { closedCount++; }
    });

    // Click trigger outside panel -> opens in wide .dp-side mode (non-modal)
    const host = dom.doc.createElement('div');
    host.dataset.detailScope = 'demo';
    const trigger = dom.doc.createElement('button');
    trigger.dataset.detail = 'center:sacral';
    host.appendChild(trigger);
    dom.doc.body.appendChild(host);

    trigger.click();
    assert.equal(dp.isOpen(), true);
    assert.equal(dp.getDetailStack().length, 1);
    assert.deepEqual(pins.at(-1).pin, { kind: 'center', id: 'sacral' });

    const panel = dom.doc.querySelector('#detail-panel');
    assert.ok(panel.classList.contains('dp-side'));
    assert.equal(panel.getAttribute('aria-modal'), 'false');
    assert.equal(dom.doc.querySelector('.dp-back').hidden, true);
    assert.equal(dom.doc.querySelector('#dp-title').textContent, 'Sacral');

    // Click relationship chip inside panel -> pushes onto Back stack
    const gateChip = panel.querySelector('[data-detail="gate:34"]');
    assert.ok(gateChip, 'Gate 34 .dlink chip rendered');
    gateChip.click();
    assert.equal(dp.getDetailStack().length, 2);
    assert.equal(dom.doc.querySelector('.dp-back').hidden, false);
    assert.equal(dom.doc.querySelector('#dp-title').textContent, 'Gate of Power');
    assert.deepEqual(pins.at(-1).pin, { kind: 'gate', id: '34' });

    // Switch viewport to narrow (<1024px) -> .dp-sheet modal + body.dp-lock
    dom.setWide(false);
    assert.ok(panel.classList.contains('dp-sheet'));
    assert.equal(panel.getAttribute('aria-modal'), 'true');
    assert.ok(dom.doc.body.classList.contains('dp-lock'));

    // Click Back -> pops stack and restores Center pin
    dom.doc.querySelector('.dp-back').click();
    assert.equal(dp.getDetailStack().length, 1);
    assert.equal(dom.doc.querySelector('#dp-title').textContent, 'Sacral');
    assert.deepEqual(pins.at(-1).pin, { kind: 'center', id: 'sacral' });

    // Zero inline [style] attributes anywhere in the DOM
    assert.equal(dom.doc.querySelectorAll('[style]').length, 0);

    // Close restores focus and fires onClose
    dp.closeDetail();
    assert.equal(dp.isOpen(), false);
    assert.equal(closedCount, 1);

    // Clicking the trigger of the item on show toggles it off; clicking again reopens it
    trigger.click();
    assert.equal(dp.isOpen(), true);
    trigger.click();
    assert.equal(dp.isOpen(), false, 're-clicking the active trigger closes the panel');
    assert.equal(closedCount, 2);
    trigger.click();
    assert.equal(dp.isOpen(), true, 'a third click opens it again');
    // A chip inside the panel for the same kind:id still navigates (pushes), never toggles
    panel.querySelector('[data-detail="gate:34"]').click();
    assert.equal(dp.getDetailStack().length, 2);
    dp.closeDetail();
    assert.ok(!dom.doc.body.classList.contains('dp-lock'));

    reg.unregisterDetailRenderer('demo');
    dp.destroyDetailPanelForTests();
  } finally {
    dom.restore();
  }
});

test('detail-panel.js: a link names another system; changing system ends the old highlight once; Back crosses systems', async () => {
  const dom = createMiniDom({ wide: true });
  try {
    const reg = await import('../app/src/lib/detail-renderers.js');
    const dp = await import('../app/src/lib/detail-panel.js');

    dp.destroyDetailPanelForTests();
    dp.initDetailPanel();

    // The page's own system (with a plate highlight) and a sibling system (no plate).
    reg.registerDetailRenderer('own', (kind, id) => (kind === 'planet' && id === 'sun'
      ? { label: 'Own', title: 'Own Sun', pin: { kind, id }, sections: [dp.dpChips(dp.dpLink('graha', 'sun', 'Sibling Sun', { scope: 'sib' }))] }
      : null));
    reg.registerDetailRenderer('sib', (kind, id) => (kind === 'graha' && id === 'sun'
      ? { label: 'Sib', title: 'Sibling Sun', sections: [dp.dpChips(dp.dpLink('planet', 'sun', 'Own Sun', { scope: 'own' }))] }
      : null));

    let shown = 0;
    let closed = 0;
    let lit = false;
    dp.registerScope('own', {
      context: () => ({}),
      onShow: () => { shown++; lit = true; },
      onClose: () => { closed++; lit = false; }
    });
    dp.registerScope('sib', { context: () => ({}) });

    const host = dom.doc.createElement('div');
    host.dataset.detailScope = 'own';
    const trigger = dom.doc.createElement('button');
    trigger.dataset.detail = 'planet:sun';
    host.appendChild(trigger);
    dom.doc.body.appendChild(host);

    trigger.click();
    assert.equal(dom.doc.querySelector('#dp-title').textContent, 'Own Sun');
    assert.equal(lit, true);

    const panel = dom.doc.querySelector('#detail-panel');
    const toSib = panel.querySelector('[data-detail="graha:sun"]');
    assert.equal(toSib.dataset.detailScope, 'sib', 'dpLink writes its system to data-detail-scope');
    toSib.click();
    assert.deepEqual(dp.getDetailStack().map((e) => e.scope), ['own', 'sib'], 'the link opened the other system');
    assert.equal(dom.doc.querySelector('#dp-title').textContent, 'Sibling Sun');
    assert.equal(lit, false, 'the old system\'s highlight is cleared on a change of system');
    assert.equal(closed, 1, 'onClose once for the change');

    dom.doc.querySelector('.dp-back').click();
    assert.equal(dom.doc.querySelector('#dp-title').textContent, 'Own Sun');
    assert.equal(lit, true, 'Back to the page\'s system lights its plate again');
    assert.equal(closed, 1, 'Back into the same system calls no onClose');
    assert.equal(shown, 2);

    panel.querySelector('[data-detail="graha:sun"]').click();
    assert.equal(closed, 2, 'onClose once per change');
    dp.closeDetail();
    assert.equal(closed, 2, 'closing from the sibling does not end the page highlight twice');
    assert.equal(lit, false);

    reg.unregisterDetailRenderer('own');
    reg.unregisterDetailRenderer('sib');
    dp.destroyDetailPanelForTests();
  } finally {
    dom.restore();
  }
});

// ---------------------------------------------------------------------------
// 4. Zero-inline-style Hover Tooltip Engine (`app/src/lib/tooltip.js`)
// ---------------------------------------------------------------------------

test('tooltip.js: constructable CSSStyleSheet translate3d, viewport clamp/flip, touch-gated, 0 [style]', async () => {
  const dom = createMiniDom({ innerWidth: 800, innerHeight: 600 });
  try {
    const tip = await import('../app/src/lib/tooltip.js');
    tip.resetTooltipForTests();

    // Touch events are suppressed
    assert.equal(tip.showTooltip({ pointerType: 'touch', clientX: 100, clientY: 100 }, 'Gate 34'), false);
    assert.equal(tip.isTooltipVisible(), false);

    // Mouse event shows tooltip and positions via adoptedStyleSheets
    assert.equal(tip.showTooltip({ pointerType: 'mouse', clientX: 100, clientY: 120 }, {
      title: 'Gate 34 · Power',
      subtitle: 'Personality Sun · Line 4'
    }), true);
    assert.equal(tip.isTooltipVisible(), true);
    assert.equal(dom.doc.adoptedStyleSheets.length, 1);
    assert.match(dom.doc.adoptedStyleSheets[0].cssText, /translate3d\(114px, 134px, 0\)/);

    // Near right & bottom edges flips inside viewport
    tip.moveTooltip({ pointerType: 'mouse', clientX: 780, clientY: 590 });
    const pos = tip.getTooltipPosition();
    assert.ok(pos.x < 780 - 150, `Expected tooltip flipped left of right edge, got x=${pos.x}`);
    assert.ok(pos.y < 590 - 30, `Expected tooltip flipped above bottom edge, got y=${pos.y}`);
    assert.match(dom.doc.adoptedStyleSheets[0].cssText, new RegExp(`translate3d\\(${pos.x}px, ${pos.y}px, 0\\)`));

    // Zero inline style attributes on tooltip or anywhere in document
    const el = tip.getTooltipElement();
    assert.equal(el.hasAttribute('style'), false);
    assert.equal(dom.doc.querySelectorAll('[style]').length, 0);

    tip.hideTooltip();
    assert.equal(tip.isTooltipVisible(), false);
    assert.equal(el.hidden, true);
    tip.resetTooltipForTests();
  } finally {
    dom.restore();
  }
});

// ---------------------------------------------------------------------------
// 5. Plates dark tokens, frameless bare mode, subpath exports & Gene Keys title
// ---------------------------------------------------------------------------

test('packages/plates: themeColors("dark"), subpath exports, frameless bare frame, and Gene Keys plate title', () => {
  assert.equal(themeColors('light'), COLOR);
  assert.equal(themeElements('light'), ELEMENT);

  const dark = themeColors('dark');
  assert.equal(dark.paper, '#141210');
  assert.equal(dark.plate, '#1e1c18');
  assert.equal(dark.ink, '#e8e4de');
  assert.notEqual(dark.plate, COLOR.plate);

  const darkEl = themeElements('dark');
  assert.notEqual(darkEl.fire.tint, ELEMENT.fire.tint);

  // All 5 subpath exports are callable functions
  for (const fn of [renderBodygraphPlate, renderTropicalWheelPlate, renderVedicPlate, renderPlacesPlate, renderGeneKeysPlate]) {
    assert.equal(typeof fn, 'function');
  }

  const person = {
    name: 'Ingrid Solheim',
    date: '1985-12-21',
    time: { certainty: 'exact', time: '10:15' },
    iana: 'Europe/Oslo',
    lat: 69.6492,
    lon: 18.9553,
    place: 'Tromsø, Norway'
  };
  const gkEnv = buildEnvelope({ kind: 'chart', system: 'gk', person, now: new Date('2026-12-16T09:00:00Z'), detail: 'full' });

  // Default plate title is "Gene Keys" and passes assertNeutralText
  const fullSvg = renderGeneKeysPlate(gkEnv);
  assert.ok(fullSvg.includes('>Gene Keys<'), 'Full Gene Keys plate displays "Gene Keys" heading');
  assert.ok(!fullSvg.includes('11-Sphere Hexagrams'), 'Legacy "11-Sphere Hexagrams" plate title removed');
  assert.doesNotThrow(() => assertNeutralText(fullSvg, { mask: ['Ingrid Solheim', 'Tromsø, Norway'] }));

  // Dark + bare + frameless omits outer card border rect and stamps data-theme="dark"
  const darkBareSvg = renderGeneKeysPlate(gkEnv, { bare: true, frameless: true, theme: 'dark' });
  assert.match(darkBareSvg, /data-theme="dark"/);
  assert.doesNotMatch(darkBareSvg, /<rect x="0\.5" y="0\.5"/);
});

// ---------------------------------------------------------------------------
// 6. Gene Keys canonical route (`/gene-keys`) + `/hexagrams` redirect + normalization
// ---------------------------------------------------------------------------

test('Worker routes: /gene-keys serves Gene Keys title/OG & /hexagrams redirects 301 to /gene-keys', async () => {
  const env = {
    STAGING: 'true',
    PERSONAL_OPEN_BETA: 'true',
    ASSETS: {
      async fetch() {
        return new Response('<!doctype html><html><head><title>Open Birth Chart</title></head><body>SPA</body></html>', {
          headers: { 'content-type': 'text/html; charset=utf-8' }
        });
      }
    }
  };

  const qs = 'd=1985-12-21&t=10:15&tz=1&n=Ingrid&place=Tromso&lat=69.6492&lon=18.9553&iana=Europe/Oslo';

  // /gene-keys serves 200 with Gene Keys title & OG tags
  const gkRes = await defaultHandler.fetch(new Request(`https://natal.unforced.dev/gene-keys?${qs}`), env);
  assert.equal(gkRes.status, 200);
  const html = await gkRes.text();
  assert.match(html, /<title>Ingrid — Gene Keys<\/title>/);
  assert.match(html, /<meta property="og:title" content="Ingrid — Gene Keys">/);
  assert.doesNotThrow(() => assertNeutralText(html, { mask: ['Ingrid', 'Tromso'] }));

  // /hexagrams redirects 301 to /gene-keys preserving query string
  const redirRes = await defaultHandler.fetch(new Request(`https://natal.unforced.dev/hexagrams?${qs}`), env);
  assert.equal(redirRes.status, 301);
  assert.equal(redirRes.headers.get('location'), `https://natal.unforced.dev/gene-keys?${qs}`);

  // /hexagrams?labels=true still rejected with 400
  const badRes = await defaultHandler.fetch(new Request(`https://natal.unforced.dev/hexagrams?${qs}&labels=true`), env);
  assert.equal(badRes.status, 400);
  assert.equal((await badRes.json()).error, 'labels_not_supported');
});

test('systems.js & store.js normalize legacy "hexagrams" slug to "gene-keys"', async () => {
  const dom = createMiniDom();
  try {
    const systems = await import('../app/src/lib/systems.js');
    assert.equal(systems.normalizeSystemSlug('hexagrams'), 'gene-keys');
    assert.equal(systems.systemBySlug('gene-keys')?.label, 'Gene Keys');
    assert.equal(systems.systemBySlug('hexagrams')?.slug, 'gene-keys');
    assert.equal(systems.systemByPath('/hexagrams')?.path, '/gene-keys');

    // store.js normalizes legacy stored 'hexagrams' -> 'gene-keys'
    dom.localStorage.setItem('obc_last_system_v1', 'hexagrams');
    const store = await import('../app/src/lib/store.js');
    assert.equal(store.getLastSystem(), 'gene-keys');
    assert.equal(dom.localStorage.getItem('obc_last_system_v1'), 'gene-keys');

    store.setLastSystem('hexagrams');
    assert.equal(store.getLastSystem(), 'gene-keys');
  } finally {
    dom.restore();
  }
});
