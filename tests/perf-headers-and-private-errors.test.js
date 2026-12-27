/**
 * Performance headers and private error handling regression tests:
 * 1. timing.js and bond.js render synchronously on cold mount with zero eager
 *    renderWhenCorpusReady / loadCorpus call (no "Loading…" placeholder, no corpus fetch).
 * 2. handleExport, handleChartSvg, handleOgChart, and handleTimingIcs attach
 *    `Cache-Control: private, no-store` on every error exit (400/401/404/405/429/500) when
 *    `?private=1` is set.
 * 3. app/public/_headers (and built app/dist/_headers) sets `/*` hardening headers
 *    matching worker/security.js plus immutable caching on `/assets/*` and `/fonts/*`.
 * 4. Explicit Cache-Control on `/robots.txt` (`public, max-age=86400`),
 *    `/.well-known/oauth-protected-resource*` (`public, max-age=300`), and `429` (`no-store`,
 *    or `private, no-store` when `?private=1`).
 * 5. P4.1-export-modal: chart-header.js passes the persistent `Export & AI ▾` toggle button
 *    as `triggerEl` to `openExportOptions` so Escape restores focus to it rather than `<body>`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') {
      return { shortCircuit: true, url: 'data:text/javascript,export class WorkerEntrypoint {}' };
    }
    if (specifier.endsWith('.css')) {
      return { shortCircuit: true, url: 'data:text/javascript,export default "";' };
    }
    return nextResolve(specifier, context);
  }
});

const { isCorpusLoaded } = await import('../app/src/lib/corpus.js');
const { renderTimingView } = await import('../app/src/views/timing.js');
const { renderBondView } = await import('../app/src/views/bond.js');
const { buildChartHeader } = await import('../app/src/views/chart-header.js');
const { openExportOptions } = await import('../app/src/views/export-options.js');
const { savePerson, setBondPair } = await import('../app/src/lib/store.js');
const { handleExport, checkExportRateLimit } = await import('../worker/exports.js');
const { handleChartSvg, handleOgChart } = await import('../worker/og.js');
const { handleTimingIcs } = await import('../worker/ics.js');
const { defaultHandler } = await import('../worker/handler.js');
const { CSP } = await import('../worker/security.js');

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const PERSON_A = {
  name: 'Maya Lin',
  date: '1990-04-12',
  time: { certainty: 'exact', time: '14:30' },
  place: 'New York, New York, United States',
  iana: 'America/New_York',
  utcOffset: -4,
  lat: 40.7128,
  lon: -74.006,
  isSelf: true
};

const PERSON_B = {
  name: 'Ravi Shah',
  date: '1988-11-02',
  time: { certainty: 'exact', time: '06:15' },
  place: 'Mumbai, Maharashtra, India',
  iana: 'Asia/Kolkata',
  utcOffset: 5.5,
  lat: 19.076,
  lon: 72.8777,
  isSelf: false
};

function makeFakeDom() {
  const docListeners = new Map();

  class FakeNode {
    constructor(nodeType) {
      this.nodeType = nodeType;
      this.parentNode = null;
      this.childNodes = [];
    }
    get firstChild() { return this.childNodes[0] || null; }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === body || cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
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
        if (n instanceof FakeNode) this.appendChild(n);
        else if (n != null) this.appendChild(new FakeText(String(n)));
      }
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) this.childNodes.splice(idx, 1);
      child.parentNode = null;
      return child;
    }
    replaceChildren(...nodes) {
      this.childNodes = [];
      this.append(...nodes);
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
  }

  class FakeText extends FakeNode {
    constructor(text) {
      super(3);
      this.textContent = text;
    }
  }

  class FakeClassList {
    constructor(el) { this.el = el; }
    _set() { return new Set(String(this.el.className || '').split(/\s+/).filter(Boolean)); }
    add(...names) { const s = this._set(); for (const n of names) s.add(n); this.el.className = [...s].join(' '); }
    remove(...names) { const s = this._set(); for (const n of names) s.delete(n); this.el.className = [...s].join(' '); }
    toggle(name, force) {
      const s = this._set();
      const on = force === undefined ? !s.has(name) : Boolean(force);
      if (on) s.add(name); else s.delete(name);
      this.el.className = [...s].join(' ');
      return on;
    }
    contains(name) { return this._set().has(name); }
  }

  function dataKeyToAttr(k) {
    return `data-${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
  }

  function matchesSingle(el, raw) {
    const part = raw.trim();
    if (!part) return false;
    if (part === 'a[href]') return el.tagName === 'A' && el.getAttribute('href') != null;
    if (part === 'button:not([disabled])') return el.tagName === 'BUTTON' && !el.disabled;
    if (part === 'input:not([disabled]):not([type="hidden"])') {
      return el.tagName === 'INPUT' && !el.disabled && (el.getAttribute('type') || '').toLowerCase() !== 'hidden';
    }
    if (part === 'select:not([disabled])') return el.tagName === 'SELECT' && !el.disabled;
    if (part === 'textarea:not([disabled])') return el.tagName === 'TEXTAREA' && !el.disabled;
    if (part === '[tabindex]:not([tabindex="-1"])') {
      const ti = el.getAttribute('tabindex');
      return ti != null && ti !== '-1';
    }
    if (part === '[hidden]') return Boolean(el.hidden) || el.getAttribute('hidden') != null;
    if (part === '[aria-hidden="true"]') return el.getAttribute('aria-hidden') === 'true';
    if (part.startsWith('.')) {
      const cls = part.slice(1);
      return el.classList.contains(cls);
    }
    const attrMatch = /^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i.exec(part);
    if (attrMatch) {
      const val = el.getAttribute(attrMatch[1]);
      return attrMatch[2] === undefined ? val != null : val === attrMatch[2];
    }
    return el.tagName === part.toUpperCase();
  }

  class FakeElement extends FakeNode {
    constructor(tag) {
      super(1);
      this.tagName = String(tag).toUpperCase();
      this.nodeName = this.tagName;
      this.className = '';
      this.classList = new FakeClassList(this);
      this.attrs = {};
      this.dataset = {};
      this.listeners = {};
      this.disabled = false;
      this.hidden = false;
      this.open = false;
      this.value = '';
      this.clientWidth = 800;
      this.focusCount = 0;
    }
    setAttribute(k, v) {
      const str = String(v);
      this.attrs[k] = str;
      if (k === 'id') this.id = str;
      if (k === 'type') this.type = str;
      if (k === 'href') this.href = str;
      if (k === 'hidden') this.hidden = true;
      if (k === 'disabled') this.disabled = true;
      if (k === 'open') this.open = true;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = str;
      }
    }
    removeAttribute(k) {
      delete this.attrs[k];
      if (k === 'hidden') this.hidden = false;
      if (k === 'disabled') this.disabled = false;
      if (k === 'open') this.open = false;
    }
    getAttribute(k) {
      if (Object.prototype.hasOwnProperty.call(this.attrs, k)) return this.attrs[k];
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        if (Object.prototype.hasOwnProperty.call(this.dataset, camel)) return this.dataset[camel];
      }
      return null;
    }
    getBoundingClientRect() {
      return { x: 0, y: 0, width: this.clientWidth || 800, height: 120, top: 0, left: 0, right: 800, bottom: 120 };
    }
    addEventListener(type, fn, capture = false) {
      (this.listeners[type] ||= []).push({ fn, capture: Boolean(capture) });
    }
    removeEventListener(type, fn, capture = false) {
      if (!this.listeners[type]) return;
      this.listeners[type] = this.listeners[type].filter((e) => !(e.fn === fn && e.capture === Boolean(capture)));
    }
    dispatchEvent(evt) {
      const event = {
        target: this,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
        ...evt
      };
      for (const l of [...(this.listeners[event.type] || [])]) l.fn(event);
      return event;
    }
    click() {
      this.focus();
      return this.dispatchEvent({ type: 'click', target: this });
    }
    focus() {
      if (this.closest('.hidden')) return;
      this.focusCount++;
      doc.activeElement = this;
    }
    closest(sel) {
      let cur = this;
      while (cur && cur instanceof FakeElement) {
        if (sel.split(',').some((s) => matchesSingle(cur, s))) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
    set textContent(v) { this.childNodes = [new FakeText(String(v))]; }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const c of this.childNodes) {
        if (c instanceof FakeElement) c.findAll(pred, out);
      }
      return out;
    }
    find(pred) { return this.findAll(pred)[0] || null; }
    querySelectorAll(sel) {
      const parts = sel.split(',').map((s) => s.trim()).filter(Boolean);
      const out = [];
      this.findAll((el) => el !== this && parts.some((p) => {
        if (p.includes(' ')) {
          const [anc, desc] = p.split(/\s+/, 2);
          return matchesSingle(el, desc) && Boolean(el.parentNode?.closest?.(anc));
        }
        return matchesSingle(el, p);
      }), out);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  const body = new FakeElement('body');
  const documentElement = new FakeElement('html');
  documentElement.appendChild(body);

  const doc = {
    body,
    documentElement,
    activeElement: body,
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
    createTextNode: (text) => new FakeText(String(text)),
    createRange: () => ({ selectNodeContents() {} }),
    querySelector: (sel) => documentElement.querySelector(sel),
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${capture ? 'cap' : 'bub'}`;
      if (!docListeners.has(key)) docListeners.set(key, []);
      docListeners.get(key).push(fn);
    },
    removeEventListener(type, fn, capture = false) {
      const key = `${type}:${capture ? 'cap' : 'bub'}`;
      if (!docListeners.has(key)) return;
      docListeners.set(key, docListeners.get(key).filter((f) => f !== fn));
    },
    dispatchKeydown(key, opts = {}) {
      let stopped = false;
      const evt = {
        key,
        shiftKey: Boolean(opts.shiftKey),
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { stopped = true; },
        defaultPrevented: false,
        target: doc.activeElement
      };
      for (const fn of [...(docListeners.get('keydown:cap') || [])]) {
        fn(evt);
        if (stopped) return evt;
      }
      for (const fn of [...(docListeners.get('keydown:bub') || [])]) {
        fn(evt);
        if (stopped) return evt;
      }
      return evt;
    }
  };

  const win = {
    location: { origin: 'https://natal.unforced.dev', href: 'https://natal.unforced.dev/timing', pathname: '/timing', search: '', hash: '' },
    history: { state: null, replaceState() {}, pushState() {} },
    document: doc,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: (node) => ({
      display: node?.closest?.('.hidden') ? 'none' : 'block',
      visibility: 'visible'
    }),
    getSelection: () => ({ isCollapsed: true, removeAllRanges() {}, addRange() {} }),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    addEventListener() {},
    removeEventListener() {}
  };

  return { doc, win, body, FakeNode, FakeElement, dataKeyToAttr };
}

function withFakeDom(fn) {
  const { doc, win, body, FakeNode, FakeElement } = makeFakeDom();
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevMatchMedia = globalThis.matchMedia;
  const prevElement = globalThis.Element;
  const prevNode = globalThis.Node;
  globalThis.document = doc;
  globalThis.window = win;
  globalThis.requestAnimationFrame = () => 0;
  globalThis.matchMedia = win.matchMedia;
  globalThis.Element = FakeElement;
  globalThis.Node = FakeNode;
  try {
    return fn({ doc, win, body });
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.matchMedia = prevMatchMedia;
    globalThis.Element = prevElement;
    globalThis.Node = prevNode;
  }
}

test('timing.js and bond.js do NOT eagerly call renderWhenCorpusReady or loadCorpus', () => {
  const timingSrc = readFileSync(join(ROOT, 'app/src/views/timing.js'), 'utf8');
  const bondSrc = readFileSync(join(ROOT, 'app/src/views/bond.js'), 'utf8');
  assert.ok(!/\brenderWhenCorpusReady\b/.test(timingSrc), 'timing.js must not reference renderWhenCorpusReady');
  assert.ok(!/\brenderWhenCorpusReady\b/.test(bondSrc), 'bond.js must not reference renderWhenCorpusReady');

  // Also verify synchronous cold mount renders real UI without Loading… and without loading corpus.
  withFakeDom(({ doc, body }) => {
    const savedA = savePerson(PERSON_A, { makeActive: true });
    const savedB = savePerson(PERSON_B, { makeActive: false });
    setBondPair({ aId: savedA.id, bId: savedB.id, context: 'romantic' });

    const timingHost = doc.createElement('div');
    body.appendChild(timingHost);
    renderTimingView(timingHost);
    assert.equal(isCorpusLoaded(), false, 'timing cold mount must not eagerly load editorial corpus');
    assert.ok(timingHost.find((e) => e.dataset.view === 'timing'), 'timing view root must render synchronously');
    assert.ok(timingHost.find((e) => e.dataset.role === 'timing-lens-switcher'), 'timing lens switcher must render synchronously');
    assert.ok(timingHost.find((e) => e.dataset.role === 'time-travel'), 'timing scrubber must render synchronously');
    assert.ok(timingHost.find((e) => e.dataset.role === 'chapter-timeline'), 'timing chapters section must render synchronously');
    assert.ok(!/^Loading…$/.test(timingHost.textContent.trim()), 'timing must not render Loading… placeholder');

    const bondHost = doc.createElement('div');
    body.appendChild(bondHost);
    renderBondView(bondHost);
    assert.equal(isCorpusLoaded(), false, 'bond cold mount must not eagerly load editorial corpus');
    assert.ok(bondHost.find((e) => e.dataset.view === 'bond'), 'bond view root must render synchronously');
    assert.ok(bondHost.find((e) => e.dataset.role === 'bond-composite-hero'), 'bond composite hero must render synchronously');
    assert.ok(bondHost.find((e) => e.dataset.role === 'bond-hero-stats'), 'bond summary tiles must render synchronously');
    assert.ok(bondHost.find((e) => e.dataset.role === 'bond-hd'), 'bond HD card must render synchronously');
    assert.ok(bondHost.find((e) => e.dataset.role === 'relational-timing'), 'bond relational timing must render synchronously');
    assert.ok(!/^Loading…$/.test(bondHost.textContent.trim()), 'bond must not render Loading… placeholder');
  });
});

test('handleExport, handleChartSvg, handleOgChart, and handleTimingIcs enforce private, no-store on ALL ?private=1 error exits', async () => {
  const origin = 'https://natal.unforced.dev';
  const rateLimitedEnv = {
    DB: {
      prepare() {
        return {
          bind() { return this; },
          async first() { return { count: 99, lastRequest: Date.now() }; }
        };
      }
    }
  };
  const emptyDbEnv = {
    DB: {
      prepare() {
        return {
          bind() { return this; },
          async first() { return null; }
        };
      }
    }
  };

  // handleExport error exits
  const exportCases = [
    ['POST /chart.json?private=1', new Request(`${origin}/chart.json?private=1`, { method: 'POST' }), {}, 405],
    ['GET /chart.json?private=1&labels=1', new Request(`${origin}/chart.json?private=1&labels=1`), {}, 400],
    ['GET /chart.json?private=1&d=1990-06-15&houseSystem=bogus', new Request(`${origin}/chart.json?private=1&d=1990-06-15&houseSystem=bogus`), {}, 400],
    ['GET /chart.json?private=1&d=1990-06-15&system=bogus', new Request(`${origin}/chart.json?private=1&d=1990-06-15&system=bogus`), {}, 400],
    ['GET /chart.json?private=1&d=1990-99-99', new Request(`${origin}/chart.json?private=1&d=1990-99-99`), {}, 400],
    ['GET /chart.json?private=1&p=p_abc', new Request(`${origin}/chart.json?private=1&p=p_abc`), {}, 400],
    ['GET /bond.json?private=1', new Request(`${origin}/bond.json?private=1`), {}, 400],
    ['GET /chart.json?private=1&d=1990-06-15 (429)', new Request(`${origin}/chart.json?private=1&d=1990-06-15`, { headers: { 'cf-connecting-ip': '203.0.113.9' } }), rateLimitedEnv, 429]
  ];
  for (const [label, req, env, expectedStatus] of exportCases) {
    const res = await handleExport(req, env);
    assert.equal(res.status, expectedStatus, `${label}: expected ${expectedStatus}, got ${res.status}`);
    assert.equal(res.headers.get('cache-control'), 'private, no-store', `${label}: missing private, no-store`);
  }

  // handleChartSvg error exits
  const svgCases = [
    ['POST /chart.svg?private=1', new Request(`${origin}/chart.svg?private=1`, { method: 'POST' }), null, 405],
    ['GET /chart.svg?private=1&labels=1', new Request(`${origin}/chart.svg?private=1&labels=1`), null, 400],
    ['GET /chart.svg?private=1', new Request(`${origin}/chart.svg?private=1`), null, 400],
    ['GET /chart.svg?private=1&d=1990-06-15', new Request(`${origin}/chart.svg?private=1&d=1990-06-15`), null, 400]
  ];
  for (const [label, req, env, expectedStatus] of svgCases) {
    const res = await handleChartSvg(req, env);
    assert.equal(res.status, expectedStatus, `${label}: expected ${expectedStatus}, got ${res.status}`);
    assert.equal(res.headers.get('cache-control'), 'private, no-store', `${label}: missing private, no-store`);
  }

  // handleOgChart error exits
  const ogCases = [
    ['POST /og/chart.svg?private=1', new Request(`${origin}/og/chart.svg?private=1`, { method: 'POST' }), {}, 405],
    ['GET /og/chart.svg?private=1&labels=1', new Request(`${origin}/og/chart.svg?private=1&labels=1`), {}, 400],
    ['GET /og/chart.svg?private=1&d=1990-99-99', new Request(`${origin}/og/chart.svg?private=1&d=1990-99-99`), {}, 400],
    ['GET /og/chart.svg?private=1&a.d=1990-99-99&b.d=1992-01-01', new Request(`${origin}/og/chart.svg?private=1&a.d=1990-99-99&b.d=1992-01-01`), {}, 400]
  ];
  for (const [label, req, env, expectedStatus] of ogCases) {
    const res = await handleOgChart(req, env);
    assert.equal(res.status, expectedStatus, `${label}: expected ${expectedStatus}, got ${res.status}`);
    assert.equal(res.headers.get('cache-control'), 'private, no-store', `${label}: missing private, no-store`);
  }

  // handleTimingIcs error exits
  const icsCases = [
    ['POST /api/timing.ics?private=1', new Request(`${origin}/api/timing.ics?private=1`, { method: 'POST' }), {}, null, 405],
    ['GET /api/timing.ics?private=1&labels=1', new Request(`${origin}/api/timing.ics?private=1&labels=1`), {}, null, 400],
    ['GET /api/timing.ics?private=1&houseSystem=bogus', new Request(`${origin}/api/timing.ics?private=1&houseSystem=bogus`), {}, null, 400],
    ['GET /api/timing.ics?private=1&asOf=nope', new Request(`${origin}/api/timing.ics?private=1&asOf=nope`), {}, null, 400],
    ['GET /api/timing.ics?private=1&months=99', new Request(`${origin}/api/timing.ics?private=1&months=99`), {}, null, 400],
    ['GET /api/timing.ics?private=1', new Request(`${origin}/api/timing.ics?private=1`), {}, null, 400],
    ['GET /api/timing.ics?private=1&personId=per_1 (unauth)', new Request(`${origin}/api/timing.ics?private=1&personId=per_1`), {}, null, 401],
    ['GET /api/timing.ics?private=1&personId=missing (auth)', new Request(`${origin}/api/timing.ics?private=1&personId=missing`), emptyDbEnv, { user: { id: 'u1' } }, 404]
  ];
  for (const [label, req, env, session, expectedStatus] of icsCases) {
    const res = await handleTimingIcs(req, env, session);
    assert.equal(res.status, expectedStatus, `${label}: expected ${expectedStatus}, got ${res.status}`);
    assert.equal(res.headers.get('cache-control'), 'private, no-store', `${label}: missing private, no-store`);
  }
});

test('/robots.txt, /.well-known/oauth-protected-resource*, and 429 carry explicit Cache-Control', async () => {
  const origin = 'https://natal.unforced.dev';
  const robotsRes = await defaultHandler.fetch(new Request(`${origin}/robots.txt`), { STAGING: 'true' });
  assert.equal(robotsRes.status, 200);
  assert.equal(robotsRes.headers.get('cache-control'), 'public, max-age=86400');

  const rateLimitedEnv = {
    DB: {
      prepare() {
        return {
          bind() { return this; },
          async first() { return { count: 99, lastRequest: Date.now() }; }
        };
      }
    }
  };
  const rlPublic = await checkExportRateLimit(
    new Request(`${origin}/chart.json?d=1990-06-15`, { headers: { 'cf-connecting-ip': '203.0.113.10' } }),
    rateLimitedEnv
  );
  assert.equal(rlPublic.status, 429);
  assert.equal(rlPublic.headers.get('cache-control'), 'no-store');
  assert.ok(rlPublic.headers.get('retry-after'));

  const rlPrivate = await checkExportRateLimit(
    new Request(`${origin}/chart.json?private=1&d=1990-06-15`, { headers: { 'cf-connecting-ip': '203.0.113.11' } }),
    rateLimitedEnv
  );
  assert.equal(rlPrivate.status, 429);
  assert.equal(rlPrivate.headers.get('cache-control'), 'private, no-store');

  const indexSrc = readFileSync(join(ROOT, 'worker/index.js'), 'utf8');
  assert.match(indexSrc, /isProtectedResourceMetadataPath[\s\S]*?headers\.set\(['"]Cache-Control['"],\s*['"]public, max-age=300['"]\)/);
});

test('app/public/_headers and app/dist/_headers include /* hardening headers plus immutable /assets/* and /fonts/*', () => {
  const pubPath = join(ROOT, 'app/public/_headers');
  const distPath = join(ROOT, 'app/dist/_headers');
  const content = readFileSync(pubPath, 'utf8');

  assert.match(content, /^\/\*\r?\n/m);
  assert.match(content, /Strict-Transport-Security:\s*max-age=31536000/);
  assert.match(content, /X-Content-Type-Options:\s*nosniff/);
  assert.match(content, /X-Frame-Options:\s*DENY/);
  assert.match(content, /Referrer-Policy:\s*strict-origin-when-cross-origin/);
  assert.match(content, /Permissions-Policy:\s*camera=\(\), microphone=\(\), geolocation=\(\), payment=\(\), usb=\(\)/);
  assert.ok(content.includes(`Content-Security-Policy: ${CSP}`), '_headers CSP must match worker/security.js CSP');
  assert.match(content, /^\/assets\/\*\r?\n\s+Cache-Control:\s*public, max-age=31536000, immutable/m);
  assert.match(content, /^\/fonts\/\*\r?\n\s+Cache-Control:\s*public, max-age=31536000, immutable/m);

  assert.ok(existsSync(distPath), 'app/dist/_headers must exist after npm run build');
  assert.equal(readFileSync(distPath, 'utf8'), content, 'app/dist/_headers must match app/public/_headers');
});

test('Export & AI dropdown passes persistent toggle button as triggerEl so Escape restores focus to it', () => {
  withFakeDom(({ doc, body }) => {
    let modalHandle = null;
    let passedTrigger = null;

    const bar = buildChartHeader({
      personRecord: { ...PERSON_A, id: 'per_maya' },
      envelope: null,
      isEphemeral: false,
      onSaveEphemeral() {},
      onEdited() {},
      onSwitched() {},
      onAsk() {},
      exportHandlers: {
        onCopyShareLink() {},
        onDownloadMd() {},
        onDownloadJson() {},
        onCopyForAi() {},
        onOpenOptions: (triggerEl) => {
          passedTrigger = triggerEl;
          modalHandle = openExportOptions({
            personRecord: { ...PERSON_A, id: 'per_maya' },
            contractPerson: PERSON_A,
            currentSystem: 'hd',
            currentLabel: 'Human Design',
            triggerEl
          });
        }
      }
    });
    body.appendChild(bar);

    const exportToggle = bar.find((e) => e.dataset.action === 'export-menu');
    const optionsItem = bar.find((e) => e.dataset.export === 'options');
    assert.ok(exportToggle, 'Export & AI toggle button must exist');
    assert.ok(optionsItem, 'Full export & AI options menu item must exist');

    exportToggle.click();
    optionsItem.click();

    assert.equal(passedTrigger, exportToggle, 'onOpenOptions must receive the persistent Export & AI toggle button');
    const modal = body.find((e) => e.dataset.modal === 'export-options');
    assert.ok(modal, 'export-options modal must open');

    const evt = doc.dispatchKeydown('Escape');
    assert.equal(evt.defaultPrevented, true, 'Escape must be handled by export-options dialog');
    assert.equal(body.find((e) => e.dataset.modal === 'export-options'), null, 'export-options modal must close on Escape');
    assert.equal(doc.activeElement, exportToggle, 'focus must return to the persistent Export & AI toggle button, not <body> or hidden menu item');

    modalHandle?.close();
  });
});
