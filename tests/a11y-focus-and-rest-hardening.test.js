/**
 * Accessibility focus and REST hardening regression tests:
 * 1. /astrology plateControlsHost appends zero literal "null" text nodes on
 *    mid-latitude charts (where fallbackText is null) and renders the polar fallback note
 *    cleanly on Tromsø (69.65°N) with Placidus requested.
 * 2. attachDialogFocus moves initial focus in, wraps
 *    Tab / Shift+Tab inside visible focusable descendants, closes on Escape, skips hidden /
 *    disabled / tabindex="-1" elements, handles empty dialogs, and restores focus to triggerEl
 *    (when connected); wired end-to-end into openAskDrawer, openExportOptions, and openNoteModal
 *    with zero inline [style] attributes.
 * 3. GET /api/notes/:id & GET /api/v1/notes/:id return
 *    200 { note } (no-store) for owner and 404 { error: 'Note not found' } (no-store) for
 *    missing/deleted/foreign/invalid IDs while keeping GET /api/notes collection intact;
 *    DELETE /api/oauth/grants/:id returns 404 { error: 'Grant not found' } without calling
 *    revokeGrant for missing/foreign grants, and 200 { revoked: true, grantId } for owner's
 *    grant (including grants on page 2 via cursor).
 * 4. Standalone digest HTML pages in worker/digest.js contain zero inline style= attributes,
 *    use a <style> block in <head>, keep Cache-Control: no-store, and preserve escHtml safety.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { buildEnvelope } from '@natal/contract';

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

const { mountAstrologySystem } = await import('../app/src/views/systems/astrology-view.js');
const { updatePrefs } = await import('../app/src/lib/store.js');
const { attachDialogFocus } = await import('../app/src/lib/dialog-focus.js');
const { openAskDrawer } = await import('../app/src/views/readings.js');
const { openExportOptions } = await import('../app/src/views/export-options.js');
const { openNoteModal } = await import('../app/src/views/note-modal.js');
const { handleNotes, handleOAuthGrants } = await import('../worker/api.js');
const { handleDigestConfirm, handleDigestUnsubscribe, makeDigestToken } = await import('../worker/digest.js');
const { withSecurityHeaders } = await import('../worker/security.js');

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FIXED_NOW = '2026-12-20T19:00:00.000Z';
const ORIGIN = 'https://natal.unforced.dev';

const BOULDER_PERSON = {
  name: 'Ada',
  date: '1990-06-15',
  time: { certainty: 'exact', time: '14:30' },
  place: 'Boulder, Colorado',
  lat: 40.015,
  lon: -105.2705,
  utcOffset: -6,
  iana: 'America/Denver'
};

const TROMSO_PERSON = {
  name: 'Ingrid Polar',
  date: '1992-06-21',
  time: { certainty: 'exact', time: '12:00' },
  place: 'Tromsø, Norway',
  lat: 69.6492,
  lon: 18.9553,
  utcOffset: 2,
  iana: 'Europe/Oslo'
};

function makeDom() {
  let doc = null;

  class FakeNode {
    constructor(nodeType) {
      this.nodeType = nodeType;
      this.childNodes = [];
      this.parentNode = null;
    }
    get firstChild() { return this.childNodes[0] || null; }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.body || cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    contains(other) {
      let cur = other;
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
    // Faithful to native Element.prototype.append(): null/undefined/false become text nodes!
    append(...nodes) {
      for (const n of nodes) {
        if (n instanceof FakeNode) this.appendChild(n);
        else this.appendChild(new FakeText(String(n)));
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

  class FakeElement extends FakeNode {
    constructor(tag) {
      super(1);
      this.tagName = tag.toUpperCase();
      this.nodeName = this.tagName;
      this.className = '';
      this.classList = new FakeClassList(this);
      this.attrs = {};
      this.dataset = {};
      this.listeners = {};
      this.value = '';
      this.disabled = false;
      this.hidden = false;
      this.focusCount = 0;
    }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
      if (k === 'id') this.id = String(v);
      if (k === 'type') this.type = String(v);
      if (k === 'href') this.href = String(v);
      if (k === 'hidden') this.hidden = true;
      if (k === 'disabled') this.disabled = true;
    }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    focus() {
      this.focusCount++;
      doc.activeElement = this;
    }
    closest(sel) {
      let cur = this;
      while (cur && cur instanceof FakeElement) {
        if (matchesSimpleSelector(cur, sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    addEventListener(type, fn, capture = false) {
      (this.listeners[type] ||= []).push({ fn, capture: Boolean(capture) });
    }
    removeEventListener(type, fn, capture = false) {
      if (!this.listeners[type]) return;
      this.listeners[type] = this.listeners[type].filter(
        (entry) => !(entry.fn === fn && entry.capture === Boolean(capture))
      );
    }
    get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
    set textContent(v) { this.childNodes = [new FakeText(String(v))]; }
    querySelectorAll(sel) {
      const out = [];
      const parts = sel.split(',').map((s) => s.trim()).filter(Boolean);
      this.findAll((el) => el !== this && parts.some((p) => matchesSimpleSelector(el, p)), out);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const c of this.childNodes) {
        if (c instanceof FakeElement) c.findAll(pred, out);
      }
      return out;
    }
    find(pred) { return this.findAll(pred)[0] || null; }
  }

  function matchesSimpleSelector(el, sel) {
    return sel.split(',').map((s) => s.trim()).filter(Boolean).some((part) => {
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
      if (part === 'input[type="text"]') return el.tagName === 'INPUT' && (el.getAttribute('type') || '').toLowerCase() === 'text';
      if (part === 'input' || part === 'textarea' || part === 'button' || part === 'select') {
        return el.tagName === part.toUpperCase();
      }
      return false;
    });
  }

  const documentElement = new FakeElement('html');
  const body = new FakeElement('body');
  documentElement.appendChild(body);

  const docListeners = {};
  doc = {
    documentElement,
    body,
    activeElement: body,
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => new FakeText(String(text)),
    importNode: (node) => node,
    addEventListener(type, fn, capture = false) {
      (docListeners[type] ||= []).push({ fn, capture: Boolean(capture) });
    },
    removeEventListener(type, fn, capture = false) {
      if (!docListeners[type]) return;
      docListeners[type] = docListeners[type].filter(
        (entry) => !(entry.fn === fn && entry.capture === Boolean(capture))
      );
    },
    dispatchKeydown(key, extra = {}) {
      let defaultPrevented = false;
      let stopped = false;
      const evt = {
        key,
        shiftKey: Boolean(extra.shiftKey),
        target: doc.activeElement,
        preventDefault() { defaultPrevented = true; },
        stopPropagation() { stopped = true; },
        get defaultPrevented() { return defaultPrevented; }
      };
      const entries = [...(docListeners.keydown || [])];
      for (const entry of entries.filter((e) => e.capture)) {
        entry.fn(evt);
        if (stopped) return evt;
      }
      for (const entry of entries.filter((e) => !e.capture)) {
        entry.fn(evt);
        if (stopped) return evt;
      }
      return evt;
    },
    listenerCount(type) {
      return (docListeners[type] || []).length;
    },
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
    querySelector: (sel) => documentElement.querySelector(sel)
  };

  class FakeDOMParser {
    parseFromString() {
      return { documentElement: new FakeElement('svg') };
    }
  }

  const win = {
    location: { origin: ORIGIN },
    getComputedStyle: (el) => ({ display: el.styleDisplay || 'block', visibility: el.styleVisibility || 'visible' }),
    addEventListener() {},
    removeEventListener() {}
  };

  return { Node: FakeNode, Element: FakeElement, document: doc, window: win, DOMParser: FakeDOMParser, body };
}

function withDom(fn) {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevNode = globalThis.Node;
  const prevDOMParser = globalThis.DOMParser;
  const dom = makeDom();
  globalThis.document = dom.document;
  globalThis.window = dom.window;
  globalThis.Node = dom.Node;
  globalThis.DOMParser = dom.DOMParser;
  try {
    return fn(dom);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.Node = prevNode;
    globalThis.DOMParser = prevDOMParser;
  }
}

function makeLocalD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const migDir = join(ROOT, 'migrations');
  for (const name of readdirSync(migDir).filter((n) => n.endsWith('.sql')).sort()) {
    db.exec(readFileSync(join(migDir, name), 'utf8'));
  }
  const stmt = (sql, params = []) => ({
    bind: (...p) => stmt(sql, p),
    all: async () => ({ results: db.prepare(sql).all(...params), success: true }),
    first: async () => db.prepare(sql).get(...params) ?? null,
    run: async () => {
      const info = db.prepare(sql).run(...params);
      return { success: true, meta: { changes: Number(info.changes) } };
    }
  });
  return { raw: db, prepare: (sql) => stmt(sql) };
}

function seedUser(db, id, email) {
  db.raw.prepare(
    'INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)'
  ).run(id, id, email, FIXED_NOW, FIXED_NOW);
}

// ---------------------------------------------------------------------------
// 1. No literal "null" text
// ---------------------------------------------------------------------------

test('astrology plateControlsHost omits null text nodes on mid-latitude and renders Tromsø fallback cleanly', () => {
  withDom((dom) => {
    const mountFor = (person, houseSystem) => {
      updatePrefs({ houseSystem });
      const plateControlsHost = dom.document.createElement('div');
      const plateSvgHost = dom.document.createElement('div');
      const factsHost = dom.document.createElement('div');
      dom.body.appendChild(plateControlsHost);
      dom.body.appendChild(plateSvgHost);
      dom.body.appendChild(factsHost);
      const chartEnv = buildEnvelope({ kind: 'chart', system: 'tropical', person, houseSystem, now: FIXED_NOW, origin: ORIGIN });
      const mounted = mountAstrologySystem({
        chartEnv,
        contractPerson: person,
        plateControlsHost,
        plateSvgHost,
        factsHost,
        setRenderPlate: () => {},
        getTheme: () => 'light',
        recomputeEnv: () => {}
      });
      return { plateControlsHost, mounted };
    };

    // Normal mid-latitude chart: Whole Sign & Placidus must have zero literal "null"
    for (const hs of ['whole-sign', 'placidus']) {
      const { plateControlsHost, mounted } = mountFor(BOULDER_PERSON, hs);
      try {
        assert.doesNotMatch(plateControlsHost.textContent, /\bnull\b/);
        const textNodes = plateControlsHost.childNodes.filter((n) => n.nodeType === 3);
        assert.equal(textNodes.length, 0, `expected zero stray text nodes for Boulder (${hs})`);
        assert.equal(
          plateControlsHost.find((e) => e.dataset?.role === 'house-system-fallback-note'),
          null
        );
      } finally {
        mounted.destroy();
      }
    }

    // Polar chart (Tromsø, 69.65°N) requesting Placidus: fallback note renders cleanly with zero "null"
    const { plateControlsHost: polarHost, mounted: polarMounted } = mountFor(TROMSO_PERSON, 'placidus');
    try {
      assert.doesNotMatch(polarHost.textContent, /\bnull\b/);
      const note = polarHost.find((e) => e.dataset?.role === 'house-system-fallback-note');
      assert.ok(note, 'expected polar fallback note element in plateControlsHost');
      assert.match(note.textContent, /Whole Sign/i);
      assert.match(note.textContent, /Placidus/i);
    } finally {
      polarMounted.destroy();
      updatePrefs({ houseSystem: 'whole-sign' });
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Dialog focus: Ask, Export and Note
// ---------------------------------------------------------------------------

test('attachDialogFocus: initial focus, Tab/Shift+Tab wrap, hidden/disabled skip, empty fallback, Escape, and connected trigger restore', () => {
  withDom((dom) => {
    const trigger = dom.document.createElement('button');
    dom.body.appendChild(trigger);
    trigger.focus();

    const dialog = dom.document.createElement('div');
    const first = dom.document.createElement('button');
    const hiddenBtn = dom.document.createElement('button');
    hiddenBtn.hidden = true;
    const disabledBtn = dom.document.createElement('button');
    disabledBtn.disabled = true;
    const skippedTab = dom.document.createElement('button');
    skippedTab.setAttribute('tabindex', '-1');
    const middle = dom.document.createElement('input');
    middle.setAttribute('type', 'text');
    const invisible = dom.document.createElement('button');
    invisible.styleDisplay = 'none';
    const last = dom.document.createElement('a');
    last.setAttribute('href', '/connect-ai');
    dialog.append(first, hiddenBtn, disabledBtn, skippedTab, middle, invisible, last);
    dom.body.appendChild(dialog);

    let closedCount = 0;
    const handle = attachDialogFocus(dialog, {
      onClose: () => { closedCount++; handle.detach(); dialog.remove(); }
    });

    assert.equal(dom.document.activeElement, first, 'moves initial focus to first visible focusable');

    // Shift+Tab from first wraps to last
    const shiftEvt = dom.document.dispatchKeydown('Tab', { shiftKey: true });
    assert.equal(shiftEvt.defaultPrevented, true);
    assert.equal(dom.document.activeElement, last);

    // Tab from last wraps to first
    const tabEvt = dom.document.dispatchKeydown('Tab');
    assert.equal(tabEvt.defaultPrevented, true);
    assert.equal(dom.document.activeElement, first);

    // Tab from middle is NOT intercepted (browser handles moving inside)
    middle.focus();
    const midEvt = dom.document.dispatchKeydown('Tab');
    assert.equal(midEvt.defaultPrevented, false);

    // Escape calls onClose, detaches listener, and restores trigger
    const escEvt = dom.document.dispatchKeydown('Escape');
    assert.equal(escEvt.defaultPrevented, true);
    assert.equal(closedCount, 1);
    assert.equal(dom.document.listenerCount('keydown'), 0);
    assert.equal(dom.document.activeElement, trigger);

    // Detached trigger must not be focused
    const goneTrigger = dom.document.createElement('button');
    dom.body.appendChild(goneTrigger);
    goneTrigger.focus();
    dom.body.appendChild(dialog);
    const h2 = attachDialogFocus(dialog, { initialFocusEl: middle });
    assert.equal(dom.document.activeElement, middle, 'honors initialFocusEl');
    goneTrigger.remove();
    const beforeGoneFocusCount = goneTrigger.focusCount;
    h2.detach();
    assert.equal(goneTrigger.focusCount, beforeGoneFocusCount, 'skips disconnected trigger');
    dialog.remove();

    // Empty dialog gets tabindex="-1" and receives focus
    const empty = dom.document.createElement('div');
    dom.body.appendChild(empty);
    const h3 = attachDialogFocus(empty);
    assert.equal(empty.getAttribute('tabindex'), '-1');
    assert.equal(dom.document.activeElement, empty);
    const emptyTab = dom.document.dispatchKeydown('Tab');
    assert.equal(emptyTab.defaultPrevented, true);
    assert.equal(dom.document.activeElement, empty);
    h3.detach();
  });
});

test('openAskDrawer, openExportOptions, and openNoteModal trap focus, close on Escape, restore trigger, and have 0 inline styles', () => {
  withDom((dom) => {
    const env = buildEnvelope({ kind: 'chart', system: 'tropical', person: BOULDER_PERSON, now: FIXED_NOW, origin: ORIGIN });

    const cases = [
      {
        name: 'openAskDrawer',
        open: () => openAskDrawer({ envelope: env, targetLabel: 'Tropical chart', person: BOULDER_PERSON }),
        expectedModal: (b) => b.find((e) => e.dataset?.drawer === 'ask'),
        expectedInitial: (m) => m.find((e) => e.tagName === 'INPUT')
      },
      {
        name: 'openExportOptions',
        open: () => openExportOptions({ personRecord: { name: 'Ada' }, contractPerson: BOULDER_PERSON, currentSystem: 'tropical', currentLabel: 'Tropical' }),
        expectedModal: (b) => b.find((e) => e.dataset?.modal === 'export-options'),
        expectedInitial: (m) => m.find((e) => e.tagName === 'BUTTON' && /export-close-btn/.test(e.className))
      },
      {
        name: 'openNoteModal',
        open: () => openNoteModal({ anchorKind: 'calc', anchorId: 'natal.tropical.sun', anchorLabel: 'Sun' }),
        expectedModal: (b) => b.find((e) => e.dataset?.modal === 'note-composer'),
        expectedInitial: (m) => m.find((e) => e.attrs?.id === 'nm-body')
      }
    ];

    for (const c of cases) {
      const trigger = dom.document.createElement('button');
      dom.body.appendChild(trigger);
      trigger.focus();

      c.open();
      const modal = c.expectedModal(dom.body);
      assert.ok(modal, `${c.name} mounted dialog`);
      assert.equal(modal.attrs?.role, 'dialog', `${c.name} role=dialog`);
      assert.equal(modal.attrs?.['aria-modal'], 'true', `${c.name} aria-modal=true`);
      assert.equal(modal.findAll((e) => e.attrs?.style != null).length, 0, `${c.name} has zero inline [style]`);

      const initial = c.expectedInitial(modal);
      assert.equal(dom.document.activeElement, initial, `${c.name} moved initial focus inside dialog`);

      const focusables = modal.querySelectorAll(
        'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'
      );
      assert.ok(focusables.length >= 2, `${c.name} has >= 2 focusable controls`);

      // Shift+Tab from first wraps to last
      focusables[0].focus();
      dom.document.dispatchKeydown('Tab', { shiftKey: true });
      assert.equal(dom.document.activeElement, focusables[focusables.length - 1], `${c.name} Shift+Tab wraps`);

      // Tab from last wraps to first
      dom.document.dispatchKeydown('Tab');
      assert.equal(dom.document.activeElement, focusables[0], `${c.name} Tab wraps`);

      // Escape closes modal, removes keydown listener, and restores trigger focus
      dom.document.dispatchKeydown('Escape');
      assert.equal(c.expectedModal(dom.body), null, `${c.name} closed on Escape`);
      assert.equal(dom.document.listenerCount('keydown'), 0, `${c.name} cleaned up keydown listener`);
      assert.equal(dom.document.activeElement, trigger, `${c.name} restored focus to trigger`);

      trigger.remove();
    }
  });
});

// ---------------------------------------------------------------------------
// 3. Single note reads and grant deletion
// ---------------------------------------------------------------------------

test('GET /api/notes/:id returns 200 single note for owner, 404 for missing/deleted/foreign/invalid, collection intact', async () => {
  const db = makeLocalD1();
  try {
    seedUser(db, 'alice', 'alice@example.com');
    seedUser(db, 'bob', 'bob@example.com');
    const env = { DB: db, PERSONAL_OPEN_BETA: 'true', NOW: FIXED_NOW };

    db.raw.prepare(
      `INSERT INTO obc_notes (user_id, id, body, author, ai_access, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, 'person', 0, ?, ?, NULL)`
    ).run('alice', 'note-alice-1', 'Alice private note', FIXED_NOW, FIXED_NOW);
    db.raw.prepare(
      `INSERT INTO obc_notes (user_id, id, body, author, ai_access, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, 'person', 0, ?, ?, ?)`
    ).run('alice', 'note-deleted', '', FIXED_NOW, FIXED_NOW, FIXED_NOW);
    db.raw.prepare(
      `INSERT INTO obc_notes (user_id, id, body, author, ai_access, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, 'person', 0, ?, ?, NULL)`
    ).run('bob', 'note-bob-1', 'Bob secret note', FIXED_NOW, FIXED_NOW);

    const alice = { user: { id: 'alice' } };

    // Owner GET single note -> 200 { note } with no-store
    const ownRes = await handleNotes(env, alice, new Request(`${ORIGIN}/api/notes/note-alice-1`), 'note-alice-1');
    assert.equal(ownRes.status, 200);
    assert.equal(ownRes.headers.get('cache-control'), 'no-store');
    const ownData = await ownRes.json();
    assert.equal(ownData.note.id, 'note-alice-1');
    assert.equal(ownData.note.body, 'Alice private note');
    assert.equal(ownData.notes, undefined);

    // /api/v1/notes/:id behaves identically
    const v1Res = await handleNotes(env, alice, new Request(`${ORIGIN}/api/v1/notes/note-alice-1`), 'note-alice-1');
    assert.equal(v1Res.status, 200);
    assert.equal((await v1Res.json()).note.id, 'note-alice-1');

    // Foreign, missing, deleted, invalid ID -> 404 { error: 'Note not found' } with no-store
    for (const badId of ['note-bob-1', 'note-missing', 'note-deleted', 'bad id!']) {
      const res = await handleNotes(env, alice, new Request(`${ORIGIN}/api/notes/${encodeURIComponent(badId)}`), badId);
      assert.equal(res.status, 404, `expected 404 for ${badId}`);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await res.json(), { error: 'Note not found' });
    }

    // Collection GET /api/notes unchanged
    const listRes = await handleNotes(env, alice, new Request(`${ORIGIN}/api/notes`), null);
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.deepEqual(listData.notes.map((n) => n.id), ['note-alice-1']);
    assert.equal(listData.hasMore, false);
    assert.equal(listData.nextCursor, null);
  } finally {
    db.raw.close();
  }
});

test('DELETE /api/oauth/grants/:id returns 404 for missing/foreign grant and 200 for owned grant (across pages)', async () => {
  const byUser = {
    alice: [{ id: 'g-alice-p1', clientId: 'c1' }, { id: 'g-alice-p2', clientId: 'c2' }],
    bob: [{ id: 'g-bob-1', clientId: 'c3' }]
  };
  const revoked = [];
  const oauthProvider = {
    async listUserGrants(userId, opts) {
      const items = byUser[userId] || [];
      if (userId === 'alice') {
        if (!opts?.cursor) return { items: items.slice(0, 1), cursor: items.length > 1 ? 'page-2' : undefined };
        return { items: items.slice(1), cursor: undefined };
      }
      return { items, cursor: undefined };
    },
    async revokeGrant(grantId, userId) {
      revoked.push({ grantId, userId });
      byUser[userId] = (byUser[userId] || []).filter((g) => g.id !== grantId);
    }
  };
  const env = { OAUTH_PROVIDER: oauthProvider };
  const alice = { user: { id: 'alice' } };

  // Missing and foreign grant -> 404, revokeGrant never called
  for (const id of ['g-nonexistent', 'g-bob-1']) {
    const res = await handleOAuthGrants(
      env,
      alice,
      new Request(`${ORIGIN}/api/oauth/grants/${id}`, { method: 'DELETE' }),
      id
    );
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), { error: 'Grant not found' });
  }
  assert.equal(revoked.length, 0);
  assert.equal(byUser.bob.length, 1, 'Bob grant untouched');

  // Owned grant on page 2 -> 200 and revoked
  const okRes = await handleOAuthGrants(
    env,
    alice,
    new Request(`${ORIGIN}/api/oauth/grants/g-alice-p2`, { method: 'DELETE' }),
    'g-alice-p2'
  );
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), { revoked: true, grantId: 'g-alice-p2' });
  assert.deepEqual(revoked, [{ grantId: 'g-alice-p2', userId: 'alice' }]);

  // Deleting already-revoked grant now returns 404
  const againRes = await handleOAuthGrants(
    env,
    alice,
    new Request(`${ORIGIN}/api/oauth/grants/g-alice-p2`, { method: 'DELETE' }),
    'g-alice-p2'
  );
  assert.equal(againRes.status, 404);
});

// ---------------------------------------------------------------------------
// 4. Standalone Digest HTML pages contain zero inline style= attributes
// ---------------------------------------------------------------------------

test('worker/digest.js standalone confirm/unsubscribe HTML pages have zero inline style= attributes and preserve CSP + escHtml', async () => {
  const db = makeLocalD1();
  try {
    seedUser(db, 'u-digest', 'digest@example.com');
    const env = { DB: db, DIGEST_TOKEN_SECRET: 'test-secret-key-0123456789', NOW: FIXED_NOW };
    db.raw.prepare(
      `INSERT INTO obc_digest (user_id, cadence, token_hash, updated_at) VALUES ('u-digest', 'peaks', 'hash-1', ?)`
    ).run(FIXED_NOW);

    const confirmTok = await makeDigestToken(env, 'confirm', 'u-digest', 'hash-1');
    const unsubTok = await makeDigestToken(env, 'unsub', 'u-digest', 'hash-1');

    const responses = [
      [400, await handleDigestConfirm(new Request(`${ORIGIN}/digest/confirm?token=bad`), env)],
      [200, await handleDigestConfirm(new Request(`${ORIGIN}/digest/confirm?token=${encodeURIComponent(confirmTok)}&x=%22%3E%3Cscript%3E`), env)],
      [200, await handleDigestConfirm(new Request(`${ORIGIN}/digest/confirm?token=${encodeURIComponent(confirmTok)}`, { method: 'POST' }), env)],
      [400, await handleDigestUnsubscribe(new Request(`${ORIGIN}/digest/unsubscribe?token=bad`), env)],
      [200, await handleDigestUnsubscribe(new Request(`${ORIGIN}/digest/unsubscribe?token=${encodeURIComponent(unsubTok)}`), env)],
      [200, await handleDigestUnsubscribe(new Request(`${ORIGIN}/digest/unsubscribe?token=${encodeURIComponent(unsubTok)}`, { method: 'POST' }), env)]
    ];

    for (const [expectedStatus, rawRes] of responses) {
      assert.equal(rawRes.status, expectedStatus);
      const res = withSecurityHeaders(rawRes, env, new Request(`${ORIGIN}/digest/confirm`));
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.match(res.headers.get('content-security-policy') || '', /style-src 'self' 'unsafe-inline'/);
      const html = await res.text();
      assert.match(html, /<head>.*<style>.*<\/style>.*<\/head>/s);
      assert.doesNotMatch(html, /\bstyle\s*=/i, 'standalone digest HTML must contain 0 inline style= attributes');
      assert.doesNotMatch(html, /<script>/i, 'standalone digest HTML must escape query params via escHtml');
    }
  } finally {
    db.raw.close();
  }
});
