/**
 * Human Design Interactive Bodygraph & Detail Panel Tests
 * (`tests/hd-interactive.test.js`).
 *
 * Covers:
 * 1. `hd-integration.js`: integration spans & mitered paths
 * 2. `hd-pair.js`: `pairModel` (electromagnetic, companionship, compromise, dominance, bridged centers)
 * 3. `hd-transit-graph.js`: `buildTransitGraph` (overlay & transit-only modes)
 * 4. `renderHdDetail`: ALL kinds (`center`, `gate` in `hd` & `iching` lenses, `line`,
 *    `linetheme`, `channel`, `planet` camelCase & kebab-case, `type`, `authority`,
 *    `profile`, `definition`, `cross`, `circuit`, `variable`), editorialIds,
 *    strict zero Gene Keys / Wilhelm-Baynes IP leaks across all 64 gates
 * 5. Back-stack navigation & SVG pinning via `detail-panel.js`
 * 6. `renderInteractiveBodygraph`: light & dark themes, composite mode, transitModel mode,
 *    uncertain centers & gates (Sam Deshmukh's Sacral*), Sidereal comparison update,
 *    hover dimming + tooltip via `tooltip.js`, ZERO `[style]` attributes before & after hover/click
 * 7. `packages/plates/bodygraph.js`: dark theme support while light default stays intact
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildEnvelope, assertNeutralText } from '@natal/contract';
import fx from '@natal/contract/fixtures/births.json' with { type: 'json' };
import { calculateHumanDesign, CHANNELS } from 'natalengine';
import { renderBodygraphPlate } from '@natal/plates/bodygraph';

import {
  INTEGRATION_SPAN,
  INTEGRATION_JOINED_PATHS,
  INTEGRATION_LOWER_BEND_PATHS,
  integrationSpanGates
} from '../app/src/lib/hd-integration.js';
import { pairModel } from '../app/src/lib/hd-pair.js';
import { buildTransitGraph, TRANSIT_SOURCE_LABELS } from '../app/src/lib/hd-transit-graph.js';
import { HD_GLOSSARY, PLANET_ORDER, PLANET_GLYPHS, PLANET_NAMES } from '../app/src/lib/hd-glossary.js';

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
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete globalThis[k];
        else globalThis[k] = v;
      }
    }
  };
}

const BLOCK_TAGS = new Set(['DIV', 'SECTION', 'P', 'H1', 'H2', 'H3', 'ARTICLE', 'LI', 'TR', 'DL', 'DT', 'DD', 'BUTTON']);

function collectText(nodes) {
  const lines = [];
  const walk = (n) => {
    if (!n) return;
    if (Array.isArray(n)) {
      for (const item of n) walk(item);
      return;
    }
    if (typeof n === 'string') {
      lines.push(n);
      return;
    }
    if (n.nodeName === '#text') {
      lines.push(n.textContent);
      return;
    }
    if (BLOCK_TAGS.has(n.tagName)) {
      const parts = [];
      const gatherInline = (child) => {
        if (!child) return;
        if (child.nodeName === '#text') { parts.push(child.textContent); return; }
        if (BLOCK_TAGS.has(child.tagName)) {
          if (parts.length) { lines.push(parts.join(' ').replace(/\s+/g, ' ').trim()); parts.length = 0; }
          walk(child);
          return;
        }
        for (const gc of child.childNodes || []) gatherInline(gc);
      };
      for (const c of n.childNodes || []) gatherInline(c);
      if (parts.length) lines.push(parts.join(' ').replace(/\s+/g, ' ').trim());
      return;
    }
    for (const c of n.childNodes || []) walk(c);
  };
  walk(nodes);
  return lines.filter(Boolean).join('\n');
}

// Fixtures
const INGRID = fx.births.find((b) => b.id === 'exact-tromso');
const SAM = fx.births.find((b) => b.id === 'unknown-mumbai');
const ADA = fx.births.find((b) => b.id === 'exact-nyc');

const ingridEnv = buildEnvelope({
  kind: 'chart', system: 'hd', person: INGRID.person, now: INGRID.now, detail: 'full', compare: 'lahiri'
});
const samEnv = buildEnvelope({
  kind: 'chart', system: 'hd', person: SAM.person, now: SAM.now, detail: 'full'
});
const adaEnv = buildEnvelope({
  kind: 'chart', system: 'hd', person: ADA.person, now: ADA.now, detail: 'full'
});

// ---------------------------------------------------------------------------
// 1. Pure HD integration, pairModel, buildTransitGraph & glossary
// ---------------------------------------------------------------------------

test('hd-integration.js: integrationSpanGates lights shared spans only for cross-span channels', () => {
  assert.equal(INTEGRATION_SPAN.length, 2);
  assert.ok(INTEGRATION_JOINED_PATHS[10] && INTEGRATION_JOINED_PATHS[34]);
  assert.ok(INTEGRATION_LOWER_BEND_PATHS[34] && INTEGRATION_LOWER_BEND_PATHS[57]);

  // 10-20 and 34-57 meet at their own junctions -> empty shared span
  assert.deepEqual(integrationSpanGates([{ gates: [10, 20] }, { gates: [34, 57] }]), [[], []]);
  // 10-34 crosses upper (10) and lower (34) span
  assert.deepEqual(integrationSpanGates([{ gates: [10, 34] }]), [[10], [34]]);
  // 20-57 crosses upper (20) and lower (57)
  assert.deepEqual(integrationSpanGates([{ gates: [20, 57] }]), [[20], [57]]);
});

test('hd-pair.js: pairModel computes gateOwner, centerOwner, bridged centers, and all 4 channel dynamics', () => {
  const chartA = {
    gates: { all: [1, 8, 10, 20, 5, 6] },
    centers: { definedNames: ['g', 'throat'] }
  };
  const chartB = {
    gates: { all: [1, 8, 10, 15, 59] },
    centers: { definedNames: ['g', 'throat'] }
  };
  // Channels present across A + B:
  // 1-8 (both have 1 & 8 -> companionship)
  // 10-20 (A has 10 & 20, B has 10 -> compromise)
  // 5-15 (A has 5, B has 15 -> electromagnetic, bridges sacral + g)
  // 6-59 (A has 6, B has 59 -> electromagnetic, bridges solar + sacral)
  const model = pairModel(chartA, chartB);
  assert.equal(model.gateOwner(1), 'both');
  assert.equal(model.gateOwner(20), 'a');
  assert.equal(model.gateOwner(15), 'b');
  assert.equal(model.gateOwner(64), null);

  assert.equal(model.centerOwner('g'), 'both');
  assert.equal(model.centerOwner('sacral'), 'bridged');
  assert.equal(model.centerOwner('solar'), 'bridged');
  assert.equal(model.centerOwner('head'), null);

  const chBy = (a, b) => CHANNELS.find((c) => c.gates[0] === a && c.gates[1] === b);
  assert.equal(model.channelDynamic(chBy(1, 8)), 'companionship');
  assert.equal(model.channelDynamic(chBy(10, 20)), 'compromise');
  assert.equal(model.channelDynamic(chBy(5, 15)), 'electromagnetic');

  // Dominance check: A has full 12-22, B has neither
  const domModel = pairModel(
    { gates: { all: [12, 22] }, centers: { definedNames: ['throat', 'solar'] } },
    { gates: { all: [1] }, centers: { definedNames: [] } }
  );
  assert.equal(domModel.channelDynamic(chBy(12, 22)), 'dominance');
  assert.equal(domModel.centerOwner('solar'), 'a');
});

test('hd-transit-graph.js: buildTransitGraph supports overlay and transit-only modes', () => {
  const natal = calculateHumanDesign('1985-12-21', 10.25, 1);
  // Pick a hanging gate from natal and complete it with a transit
  const activations = { sun: { gate: 20, line: 1 }, earth: { gate: 34, line: 1 }, moon: { gate: 64, line: 3 }, mercury: { gate: 47, line: 2 } };

  const overlay = buildTransitGraph(natal, activations, 'overlay');
  assert.equal(overlay.mode, 'overlay');
  assert.equal(overlay.gateSource(34), 'both'); // Ingrid has gate 34
  assert.equal(overlay.gateSource(64), 'transit'); // Transit only
  assert.equal(overlay.gateSource(5), 'natal'); // Ingrid has gate 5
  assert.ok(overlay.definedCenters.has('head') && overlay.definedCenters.has('ajna'), '64-47 transit completes Head & Ajna');
  const ch64_47 = CHANNELS.find((c) => c.gates[0] === 47 && c.gates[1] === 64);
  const ch20_34 = CHANNELS.find((c) => c.gates[0] === 20 && c.gates[1] === 34);
  assert.equal(overlay.channelSource(ch64_47), 'transit');
  assert.equal(overlay.channelSource(ch20_34), 'completed');

  const transitOnly = buildTransitGraph(natal, activations, 'transit-only');
  assert.equal(transitOnly.gateSource(5), 'inactive');
  assert.equal(transitOnly.gateSource(34), 'transit');
  assert.equal(transitOnly.channelSource(ch64_47), 'transit');
  assert.equal(TRANSIT_SOURCE_LABELS.completed, 'Completed by transit');
});

test('hd-glossary.js: glossary exports are complete and pass assertNeutralText', () => {
  assert.equal(PLANET_ORDER.length, 13);
  assert.equal(Object.keys(PLANET_GLYPHS).length, 13);
  assert.equal(Object.keys(PLANET_NAMES).length, 13);
  assert.ok(HD_GLOSSARY.TYPE_GUIDANCE.generator);
  const walk = (node, p) => {
    if (typeof node === 'string') {
      assert.doesNotThrow(() => assertNeutralText(node), `HD_GLOSSARY.${p} must pass assertNeutralText`);
    } else if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) walk(v, `${p}.${k}`);
    }
  };
  walk(HD_GLOSSARY, 'root');
});

// ---------------------------------------------------------------------------
// 2. renderHdDetail across ALL kinds + IP-wall across all 64 gates
// ---------------------------------------------------------------------------

test('hd-details.js: renders every kind (center, gate, line, channel, planet, type, authority, profile, definition, cross, circuit, variable)', async () => {
  const dom = createMiniDom();
  try {
    const { renderHdDetail, HD_LENSES } = await import('../app/src/lib/details/hd-details.js');
    const { setLens } = await import('../app/src/lib/detail-renderers.js');
    const { envelopeToHdModel } = await import('../app/src/components/hd-bodygraph.js');

    // Only HD & I Ching lenses — NEVER Gene Keys
    assert.deepEqual(HD_LENSES.map(([k]) => k), ['hd', 'iching']);

    const model = envelopeToHdModel(ingridEnv);
    const ctx = { chart: model };

    // Center
    const sacral = renderHdDetail('center', 'sacral', ctx);
    assert.equal(sacral.label, 'Sacral Center');
    assert.deepEqual(sacral.pin, { kind: 'center', id: 'sacral' });
    assert.match(collectText(sacral.sections), /Defined/);

    // Gate (HD lens)
    setLens('hd');
    const g10 = renderHdDetail('gate', '10', ctx);
    assert.equal(g10.label, 'Gate 10');
    assert.deepEqual(g10.pin, { kind: 'gate', id: 10 });
    assert.deepEqual(g10.editorialIds, ['hexagram.10']);
    assert.match(collectText(g10.sections), /Personality Sun/);

    // Gate (both HD & I Ching lenses — zero Wilhelm/Baynes titles, zero Gene Keys words)
    for (const lensName of ['hd', 'iching']) {
      setLens(lensName);
      for (let g = 1; g <= 64; g++) {
        const res = renderHdDetail('gate', String(g), ctx);
        assert.ok(res, `Gate ${g} rendered in ${lensName} lens`);
        const text = `${res.label}\n${res.title}\n${collectText(res.sections)}`;
        assert.doesNotThrow(() => assertNeutralText(text), `Gate ${g} ${lensName} lens must pass assertNeutralText`);
        assert.doesNotMatch(text, /\b(Shadow|Gift|Siddhi|Gene Key \d)\b/, `Gate ${g} must never leak Gene Keys terms`);
      }
    }
    setLens('hd');

    // Line & LineTheme
    const line10_2 = renderHdDetail('line', '10.2', ctx);
    assert.equal(line10_2.label, 'Gate 10 · Line 2');
    assert.deepEqual(line10_2.pin, { kind: 'gate', id: 10 });
    const lt2 = renderHdDetail('linetheme', '2', ctx);
    assert.equal(lt2.title, 'Hermit');

    // Channel (accepts reversed gate order too)
    const ch10_34 = renderHdDetail('channel', '34-10', ctx);
    assert.equal(ch10_34.label, 'Channel 10–34');
    assert.deepEqual(ch10_34.pin, { kind: 'channel', id: '10-34' });
    assert.match(collectText(ch10_34.sections), /Defined in your chart/);

    // Planet (camelCase and kebab-case)
    const pNodeCamel = renderHdDetail('planet', 'personality.northNode', ctx);
    const pNodeKebab = renderHdDetail('planet', 'personality.north-node', ctx);
    assert.ok(pNodeCamel && pNodeKebab);
    assert.equal(pNodeCamel.title, pNodeKebab.title);
    assert.ok(pNodeCamel.pin?.kind === 'gate');

    // Type, Authority, Profile, Definition, Cross, Circuit, Variable
    const typeRes = renderHdDetail('type', 'Generator', ctx);
    // The chart's own type also carries its strategy note, after the type note.
    assert.deepEqual(typeRes.editorialIds, ['natal.hd.type.generator', 'hd.strategy.generator']);
    assert.deepEqual(renderHdDetail('type', 'Projector', ctx).editorialIds, ['natal.hd.type.projector'], 'not for a type this chart is not');
    assert.match(collectText(typeRes.sections), /Respond|respond/);

    const authRes = renderHdDetail('authority', 'Sacral Authority', ctx);
    assert.deepEqual(authRes.pin, { kind: 'center', id: 'sacral' });
    assert.deepEqual(authRes.editorialIds, ['natal.hd.authority.sacral']);

    const profRes = renderHdDetail('profile', '2/4', ctx);
    assert.deepEqual(profRes.editorialIds, ['natal.hd.profile.2-4']);
    assert.match(collectText(profRes.sections), /Hermit/);
    assert.match(collectText(profRes.sections), /Opportunist/);

    const defRes = renderHdDetail('definition', 'Split Definition', ctx);
    assert.match(collectText(defRes.sections), /two separate areas/);

    const crossRes = renderHdDetail('cross', 'self', ctx);
    assert.equal(crossRes.pin?.kind, 'gate');
    assert.match(collectText(crossRes.sections), /Gate 10/);

    const circRes = renderHdDetail('circuit', 'integration', ctx);
    assert.match(collectText(circRes.sections), /10–34/);

    const varRes = renderHdDetail('variable', 'determination', ctx);
    assert.equal(varRes.title, 'Thirst');
    assert.match(collectText(varRes.sections), /Inner Vision/);
  } finally {
    dom.restore();
  }
});

// ---------------------------------------------------------------------------
// 3. Uncertainty honesty (Sam Deshmukh) & Sidereal comparison frame
// ---------------------------------------------------------------------------

test('hd-details.js & envelopeToHdModel: unknown-time Sam Deshmukh renders honest uncertainty for Sacral*, Type, Moon', async () => {
  const dom = createMiniDom();
  try {
    const { envelopeToHdModel } = await import('../app/src/components/hd-bodygraph.js');
    const { renderHdDetail } = await import('../app/src/lib/details/hd-details.js');

    const samModel = envelopeToHdModel(samEnv);
    assert.ok(samModel.centers.uncertainNames.includes('sacral'), 'Sam Sacral is marked uncertain');
    assert.ok(!samModel.centers.definedNames.includes('sacral'));
    assert.ok(samModel.uncertainChannels.some((c) => c.gates.join('-') === '5-15'));

    const sacralRes = renderHdDetail('center', 'sacral', { chart: samModel });
    const sacralText = collectText(sacralRes.sections);
    assert.match(sacralText, /Varies by birth time/i);
    assert.match(sacralText, /birth-time window/i);

    const typeRes = renderHdDetail('type', 'uncertain', { chart: samModel });
    assert.match(collectText(typeRes.sections), /Projector/);
    assert.match(collectText(typeRes.sections), /Manifesting Generator/);

    const moonRes = renderHdDetail('planet', 'personality.moon', { chart: samModel });
    assert.equal(moonRes.pin, null);
    assert.match(collectText(moonRes.sections), /Birth time needed/);
    assert.match(collectText(moonRes.sections), /Gate 14/);

    // Sidereal comparison model differs cleanly from Tropical
    const tropModel = envelopeToHdModel(ingridEnv, { useCompare: false });
    const lahiriModel = envelopeToHdModel(ingridEnv, { useCompare: true });
    assert.equal(tropModel.useCompare, false);
    assert.equal(lahiriModel.useCompare, true);
    assert.notEqual(
      tropModel.gates.personality.sun.gate,
      lahiriModel.gates.personality.sun.gate,
      'Lahiri sidereal frame shifts Sun gate from Tropical'
    );
  } finally {
    dom.restore();
  }
});

// ---------------------------------------------------------------------------
// 4. Back-stack navigation & SVG pinning via detail-panel.js
// ---------------------------------------------------------------------------

test('detail-panel.js + hd-details.js: Back-stack walks Center -> Gate -> Channel -> Planet and restores pins', async () => {
  const dom = createMiniDom({ wide: true });
  try {
    const dp = await import('../app/src/lib/detail-panel.js');
    const { envelopeToHdModel } = await import('../app/src/components/hd-bodygraph.js');
    await import('../app/src/lib/details/hd-details.js');

    dp.destroyDetailPanelForTests();
    dp.initDetailPanel();

    const model = envelopeToHdModel(ingridEnv);
    const pins = [];
    dp.registerScope('hd', {
      context: () => ({ chart: model }),
      onShow: (_entry, result) => pins.push(result.pin || null),
      onClose: () => pins.push('CLOSED')
    });

    // Click Center -> opens panel and pins center
    dp.openDetail('hd', 'center', 'sacral');
    assert.equal(dp.isOpen(), true);
    assert.deepEqual(pins.at(-1), { kind: 'center', id: 'sacral' });

    // Click Gate 34 chip inside panel -> pushes onto stack & pins gate 34
    const panel = dom.doc.querySelector('#detail-panel');
    const g34Btn = panel.querySelector('[data-detail="gate:34"]');
    assert.ok(g34Btn, 'Gate 34 chip present in Sacral center detail');
    g34Btn.click();
    assert.equal(dp.getDetailStack().length, 2);
    assert.deepEqual(pins.at(-1), { kind: 'gate', id: 34 });

    // Click Channel 10-34 link inside Gate 34 -> pushes onto stack & pins channel
    const chBtn = panel.querySelector('[data-detail="channel:10-34"]');
    assert.ok(chBtn, 'Channel 10-34 chip present in Gate 34 detail');
    chBtn.click();
    assert.equal(dp.getDetailStack().length, 3);
    assert.deepEqual(pins.at(-1), { kind: 'channel', id: '10-34' });

    // Back twice restores Gate 34, then Sacral Center
    dp.backDetail();
    assert.equal(dp.getDetailStack().length, 2);
    assert.deepEqual(pins.at(-1), { kind: 'gate', id: 34 });

    dp.backDetail();
    assert.equal(dp.getDetailStack().length, 1);
    assert.deepEqual(pins.at(-1), { kind: 'center', id: 'sacral' });

    assert.equal(dom.doc.querySelectorAll('[style]').length, 0);

    dp.closeDetail();
    assert.equal(pins.at(-1), 'CLOSED');
    dp.destroyDetailPanelForTests();
  } finally {
    dom.restore();
  }
});

// ---------------------------------------------------------------------------
// 5. renderInteractiveBodygraph: light, dark, uncertainty, composite, transit & 0 [style]
// ---------------------------------------------------------------------------

test('hd-bodygraph.js: renders light, dark, uncertain, composite & transit modes with 0 inline [style] before and after hover', async () => {
  const dom = createMiniDom({ theme: 'light' });
  try {
    const { renderInteractiveBodygraph } = await import('../app/src/components/hd-bodygraph.js');
    const tip = await import('../app/src/lib/tooltip.js');
    tip.resetTooltipForTests();

    const host = dom.doc.createElement('div');
    dom.doc.body.appendChild(host);

    const highlights = [];
    const api = renderInteractiveBodygraph(host, ingridEnv, {
      theme: 'light',
      onHighlight: (lit) => highlights.push(lit)
    });

    assert.equal(api.svg.getAttribute('data-plate'), 'hd');
    assert.equal(api.svg.getAttribute('data-theme'), 'light');
    assert.equal(host.querySelectorAll('.bg-planet-row').length, 26, '13 Design + 13 Personality rows');
    assert.equal(host.querySelectorAll('.bg-var-arrow').length, 4, '4 Variable arrows flanking Head');
    const ingridFootnote = host.querySelector('[data-role="bg-ts-footnote"]');
    // Ingrid's time is exact, so the * marks a line near a boundary, not a birth-time window.
    assert.ok(ingridFootnote && /near a line boundary \(would shift if the time were 15 min off\)/i.test(ingridFootnote.textContent),
      'Inline * footnote renders when at least one activation has *');
    assert.equal(dom.doc.querySelectorAll('[style]').length, 0, '0 [style] on initial render');

    // Hover a gate -> dims SVG, lights gate + channel partner + centers, shows tooltip with 0 [style]
    const g34 = api.svg.querySelector('[data-gate="34"]');
    assert.ok(g34);
    g34.dispatchEvent({ type: 'pointerover', pointerType: 'mouse', clientX: 200, clientY: 220 });
    assert.ok(api.svg.classList.contains('bg-dimmed'));
    assert.ok(api.svg.classList.contains('has-focus'));
    assert.equal(tip.isTooltipVisible(), true);
    assert.ok(highlights.at(-1)?.gates?.includes(34));
    assert.ok(highlights.at(-1)?.gates?.includes(10), 'Channel 10-34 partner lights with Gate 34');
    assert.equal(dom.doc.querySelectorAll('[style]').length, 0, '0 [style] after hover + tooltip');

    // Pointer out restores un-dimmed state and hides tooltip
    api.svg.dispatchEvent({ type: 'pointerout', pointerType: 'mouse', relatedTarget: null });
    assert.equal(api.svg.classList.contains('bg-dimmed'), false);
    assert.equal(tip.isTooltipVisible(), false);

    // Pin a center -> stays lit
    api.setPinned({ kind: 'center', id: 'sacral' });
    assert.ok(api.svg.querySelector('[data-center="sacral"]').classList.contains('bg-lit'));
    api.destroy();

    // Dark theme + Sam uncertain center hatching
    const samApi = renderInteractiveBodygraph(host, samEnv, { theme: 'dark' });
    assert.equal(samApi.svg.getAttribute('data-theme'), 'dark');
    const samSacral = samApi.svg.querySelector('[data-center="sacral"]');
    assert.equal(samSacral.getAttribute('data-time-sensitive'), 'true');
    assert.match(samSacral.getAttribute('fill'), /uncertain-hatch/);
    assert.equal(dom.doc.querySelectorAll('[style]').length, 0, '0 [style] in dark uncertain mode');
    samApi.destroy();

    // Composite mode (used by /bond)
    const chartA = calculateHumanDesign('1985-12-21', 10.25, 1);
    const chartB = calculateHumanDesign('1991-06-12', 14.5, -4);
    // Raw exact chart without time-sensitive * activations omits the inline * footnote
    const cleanApi = renderInteractiveBodygraph(host, chartA, { theme: 'light' });
    assert.equal(host.querySelector('[data-role="bg-ts-footnote"]'), null,
      'Inline * footnote is omitted when no activation has *');
    cleanApi.destroy();
    const compApi = renderInteractiveBodygraph(host, chartA, {
      theme: 'light',
      composite: { chartA, chartB, labelA: 'Ingrid', labelB: 'Ada' }
    });
    assert.equal(typeof compApi.gateOwner, 'function');
    assert.equal(typeof compApi.centerOwner, 'function');
    assert.equal(typeof compApi.channelDynamic, 'function');
    assert.equal(dom.doc.querySelectorAll('[style]').length, 0, '0 [style] in composite mode');
    compApi.destroy();

    // Transit model mode (used by /timing)
    const tModel = buildTransitGraph(chartA, { sun: { gate: 64, line: 1 }, earth: { gate: 47, line: 1 } }, 'overlay');
    const transitApi = renderInteractiveBodygraph(host, chartA, {
      theme: 'dark',
      transitModel: tModel
    });
    assert.ok(transitApi.svg.querySelector('[data-center="head"]'));
    assert.equal(dom.doc.querySelectorAll('[style]').length, 0, '0 [style] in transit mode');
    transitApi.destroy();

    tip.resetTooltipForTests();
  } finally {
    dom.restore();
  }
});

// ---------------------------------------------------------------------------
// 6. packages/plates/bodygraph.js dark-theme palette support
// ---------------------------------------------------------------------------

test('packages/plates/bodygraph.js: supports dark theme while keeping light default for print/PNG', () => {
  const lightSvg = renderBodygraphPlate(adaEnv);
  const darkSvg = renderBodygraphPlate(adaEnv, { theme: 'dark' });

  assert.doesNotMatch(lightSvg, /data-theme="dark"/);
  assert.match(darkSvg, /data-theme="dark"/);
  assert.ok(darkSvg.includes('#1e1c18'), 'Dark plate uses dark surface token');
  assert.ok(darkSvg.includes('#f0c040') || darkSvg.includes('#c4884a') || darkSvg.includes('#e74c3c'), 'Dark plate uses vivid dark center fills');
  assert.ok(lightSvg.includes('#ffffff'), 'Light plate preserves white card surface for print/PNG');
});
