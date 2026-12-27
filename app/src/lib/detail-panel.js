/**
 * Unified Slide-In Detail Panel.
 *
 * Generalized from Open Human Design's detail-panel.js:
 * - Wide desktop (>= 1024px): non-modal floating side drawer (.dp-side) so the chart stays interactive
 * - Tablet / phone (< 1024px): modal slide-up bottom sheet (.dp-sheet) with backdrop, scroll lock & focus trap
 * - Back history stack with clickable relationship chips ([data-detail="kind:id"])
 * - SVG pin callbacks (scope.onShow / scope.onClose)
 * - Pure DOM construction (ZERO innerHTML, ZERO inline style attributes)
 * - Lazy async @natal/editorial slot hydration (renderSeq-guarded; zero cold-load corpus fetch)
 */

import { el, appendChildren, clear } from './dom.js';
import { isCorpusLoaded, loadCorpus, resolveEntry, traditionName } from './corpus.js';
import { renderDetail, setLens } from './detail-renderers.js';
import { hideTooltip } from './tooltip.js';

const scopes = new Map(); // name -> { renderer?, context(), onShow?(entry, result, bodyEl), onClose?() }
let wideMq = null;
let panel = null;
let backdrop = null;
let bodyEl = null;
let backBtn = null;
let closeBtn = null;
let stack = []; // [{ scope, kind, id }]
let returnFocus = null;
let returnFocusMeta = null; // { scope, detail, inSvg } fallback when a view/ResizeObserver rebuilds the trigger DOM
let shownScope = null;
let renderSeq = 0;
let initialized = false;

let onDocClickRef = null;
let onDocKeydownRef = null;
let onWideChangeRef = null;

function isWide() {
  if (!wideMq && typeof globalThis.matchMedia === 'function') {
    wideMq = globalThis.matchMedia('(min-width: 1024px)');
  }
  return Boolean(wideMq?.matches);
}

let footerHook = null; // (entry, result) => Node | null, drawn last in every panel (the pinned notes)

/** Set what every panel ends with. The app passes its pinned-notes section; tests leave it unset. */
export function setDetailFooter(fn) {
  footerHook = typeof fn === 'function' ? fn : null;
}

export function registerScope(name, hooks) {
  if (!name || !hooks) return;
  scopes.set(String(name), hooks);
}

export function unregisterScope(name) {
  const key = String(name);
  if (isOpen() && current()?.scope === key) close();
  scopes.delete(key);
}

export function isOpen() {
  return Boolean(panel && !panel.hidden);
}

export function getDetailStack() {
  return stack.map((item) => ({ ...item }));
}

function current() {
  return stack[stack.length - 1] || null;
}

function parseDetailAttr(attr) {
  if (!attr || typeof attr !== 'string') return null;
  const i = attr.indexOf(':');
  if (i <= 0) return null;
  return { kind: attr.slice(0, i), id: attr.slice(i + 1) };
}

function setMode() {
  if (!panel || !backdrop) return;
  const wide = isWide();
  const open = isOpen();
  panel.classList.toggle('dp-side', wide);
  panel.classList.toggle('dp-sheet', !wide);
  panel.setAttribute('aria-modal', wide ? 'false' : 'true');
  backdrop.hidden = wide || !open;
  globalThis.document?.body?.classList?.toggle('dp-lock', !wide && open);
  globalThis.document?.body?.classList?.toggle('dp-side-open', wide && open);
}

function populateEditorialSlot(slot, editorialIds) {
  clear(slot);
  const cards = [];
  const seen = new Set();
  for (const id of editorialIds) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const { entry } = resolveEntry(id);
    if (!entry?.headline) continue;
    cards.push(
      el('article', { className: 'dp-editorial-card' },
        el('div', { className: 'dp-card-head' },
          el('strong', { className: 'serif' }, entry.headline),
          el('span', { className: 'dp-tag' }, traditionName(entry.tradition))
        ),
        // An item's question lives in its note box only, never repeated here.
        entry.tension ? el('p', { className: 'dp-text' }, entry.tension) : null
      )
    );
  }
  if (!cards.length) {
    slot.hidden = true;
    return;
  }
  slot.hidden = false;
  slot.append(
    el('div', { className: 'dp-section-label' }, 'What the tradition says'),
    ...cards
  );
}

function attachEditorialSlot(editorialIds, seq) {
  if (!Array.isArray(editorialIds) || !editorialIds.length) return null;
  const slot = el('section', {
    className: 'dp-section dp-editorial-slot',
    dataset: { role: 'dp-editorial-slot' }
  });

  if (isCorpusLoaded()) {
    populateEditorialSlot(slot, editorialIds);
    return slot;
  }

  slot.append(el('p', { className: 'dp-soft' }, 'Loading notes…'));
  loadCorpus()
    .then(() => {
      if (seq !== renderSeq || !slot.isConnected) return;
      populateEditorialSlot(slot, editorialIds);
    })
    .catch(() => {
      if (seq !== renderSeq || !slot.isConnected) return;
      clear(slot);
      slot.hidden = true;
    });
  return slot;
}

function render({ keepScroll = false } = {}) {
  const entry = current();
  if (!entry) return close();
  const scope = scopes.get(entry.scope);
  const ctx = scope?.context?.();
  const rendererKey = scope?.renderer || entry.scope;
  const result = ctx ? renderDetail(rendererKey, entry.kind, entry.id, ctx) : null;
  if (!result) {
    stack.pop();
    return stack.length ? render() : close();
  }

  const seq = ++renderSeq;
  const prevScroll = bodyEl.scrollTop;
  panel.dataset.kind = entry.kind;
  panel.dataset.scope = entry.scope;

  clear(bodyEl);
  if (result.label) {
    bodyEl.append(el('div', { className: 'detail-label' }, result.label));
  }
  bodyEl.append(el('h2', { className: 'detail-name', id: 'dp-title', tabindex: '-1' }, result.title || ''));

  if (result.sections) {
    appendChildren(bodyEl, Array.isArray(result.sections) ? result.sections : [result.sections]);
  } else if (result.body) {
    appendChildren(bodyEl, Array.isArray(result.body) ? result.body : [result.body]);
  }

  const editorialSlot = attachEditorialSlot(result.editorialIds, seq);
  if (editorialSlot) bodyEl.append(editorialSlot);

  if (footerHook) {
    let foot = null;
    try { foot = footerHook({ ...entry }, result); } catch { foot = null; }
    if (foot) bodyEl.append(foot);
  }

  bodyEl.scrollTop = keepScroll ? prevScroll : 0;
  backBtn.hidden = stack.length < 2;
  // Moving to another system's panel (the Thread, or Back across systems) ends the old system's
  // chart highlight first; a page shows only its own plate.
  if (shownScope && shownScope !== entry.scope) endShown();
  shownScope = entry.scope;
  scope.onShow?.(entry, result, bodyEl);
}

function endShown() {
  const scopeName = shownScope;
  shownScope = null;
  if (scopeName) scopes.get(scopeName)?.onClose?.();
}

function close() {
  if (!panel || panel.hidden) return;
  renderSeq++;
  panel.classList.remove('open');
  panel.hidden = true;
  stack = [];
  setMode();
  endShown();
  if (returnFocus?.isConnected) {
    returnFocus.focus?.({ preventScroll: true });
  } else if (returnFocusMeta?.detail && typeof globalThis.document !== 'undefined') {
    const scopeRoot =
      globalThis.document.querySelector(`[data-detail-scope="${returnFocusMeta.scope}"]`) ||
      globalThis.document;
    const match = (sel) => [...scopeRoot.querySelectorAll(sel)].find(
      (n) => n.getAttribute('data-detail') === returnFocusMeta.detail
    );
    const fallback = (returnFocusMeta.inSvg ? match('svg [data-detail]') : null) || match('[data-detail]');
    fallback?.focus?.({ preventScroll: true });
  }
  returnFocus = null;
  returnFocusMeta = null;
}

export function backDetail() {
  if (stack.length < 2) return close();
  stack.pop();
  render();
  panel?.querySelector('#dp-title')?.focus?.({ preventScroll: true });
}

/**
 * Open `kind:id` from a registered scope.
 * From outside the panel: starts a fresh Back trail.
 * From a `.dlink` chip inside the panel: pushes onto the Back trail (`push: true`).
 */
export function openDetail(scope, kind, id, { push = false, trigger = null } = {}) {
  if (!panel || !scopes.has(String(scope))) return;
  hideTooltip({ suppressMs: 1200 });
  const scopeKey = String(scope);
  const wasOpen = isOpen();
  if (!push) {
    if (wasOpen) endShown();
    stack = [];
  }
  stack.push({ scope: scopeKey, kind: String(kind), id: String(id) });

  if (!wasOpen || (!push && trigger)) {
    const active = globalThis.document?.activeElement;
    returnFocus = trigger || (active && active !== globalThis.document?.body ? active : null);
    returnFocusMeta = returnFocus
      ? {
          scope: scopeKey,
          detail: returnFocus.getAttribute?.('data-detail') || `${kind}:${id}`,
          inSvg: Boolean(returnFocus.closest?.('svg'))
        }
      : null;
  }

  panel.hidden = false;
  setMode();
  render();
  if (!isOpen()) return;
  if (typeof globalThis.requestAnimationFrame === 'function') {
    globalThis.requestAnimationFrame(() => panel?.classList.add('open'));
  } else {
    panel.classList.add('open');
  }
  panel.querySelector('#dp-title')?.focus?.({ preventScroll: true });
}

export function closeDetail() {
  close();
}

/**
 * Re-render the open item in place after its view updates (e.g. theme toggle, frame switch).
 */
export function refreshDetail(scope) {
  if (isOpen() && current()?.scope === String(scope)) {
    render({ keepScroll: true });
  }
}

function activate(trigger, evt) {
  const target = parseDetailAttr(trigger?.dataset?.detail || trigger?.getAttribute?.('data-detail') || '');
  if (!target) return false;
  const inPanel = Boolean(panel && panel.contains(trigger));
  // Inside the panel a link may name another system (the Thread); otherwise it stays in this one.
  const scope = inPanel
    ? trigger.dataset?.detailScope || current()?.scope
    : trigger.closest?.('[data-detail-scope]')?.dataset?.detailScope;
  if (!scope || !scopes.has(scope)) return false;
  evt?.preventDefault?.();
  // Clicking the trigger of the item already on show toggles it off.
  const top = current();
  if (!inPanel && isOpen() && top?.scope === scope && top.kind === target.kind && top.id === target.id) {
    close();
    return true;
  }
  openDetail(scope, target.kind, target.id, { push: inPanel, trigger: inPanel ? null : trigger });
  return true;
}

function trapFocus(e) {
  if (e.key !== 'Tab' || isWide() || !isOpen() || !panel) return;
  // A note box or reading opened from the panel keeps its own focus.
  if (globalThis.document?.querySelector?.('.modal-backdrop, .drawer-backdrop')) return;
  const focusables = [...panel.querySelectorAll('button:not([hidden]):not([disabled]), [href], [tabindex]:not([tabindex="-1"])')]
    .filter((node) => node.offsetParent !== null);
  if (!focusables.length) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = globalThis.document?.activeElement;
  if (!panel.contains(active)) {
    e.preventDefault();
    first.focus();
    return;
  }
  if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}

export function initDetailPanel() {
  if (initialized || typeof globalThis.document === 'undefined') return;
  initialized = true;

  backdrop = el('div', { className: 'dp-backdrop', hidden: true });
  const handle = el('span', { className: 'dp-handle', 'aria-hidden': 'true' });
  backBtn = el('button', {
    type: 'button',
    className: 'dp-back',
    hidden: true,
    onClick: backDetail
  }, '← Back');
  closeBtn = el('button', {
    type: 'button',
    className: 'dp-close',
    'aria-label': 'Close details',
    onClick: close
  }, '×');
  const head = el('div', { className: 'dp-head' }, handle, backBtn, closeBtn);
  bodyEl = el('div', { className: 'dp-body' });

  panel = el('aside', {
    id: 'detail-panel',
    className: 'detail-panel',
    hidden: true,
    role: 'dialog',
    'aria-labelledby': 'dp-title'
  }, head, bodyEl);

  backdrop.addEventListener('click', close);
  panel.addEventListener('pointerenter', () => hideTooltip());
  panel.addEventListener('click', (e) => {
    const lensBtn = e.target?.closest?.('[data-lens]');
    if (lensBtn) {
      setLens(lensBtn.dataset.lens);
      render({ keepScroll: true });
    }
  });

  document.body.append(backdrop, panel);

  onDocClickRef = (e) => {
    const trigger = e.target?.closest?.('[data-detail]');
    if (trigger) activate(trigger, e);
  };
  onDocKeydownRef = (e) => {
    if (e.key === 'Escape' && isOpen()) {
      const inField = e.target?.closest?.('input, select, textarea') && !panel.contains(e.target);
      const modalOpen = Boolean(document.querySelector('.modal-backdrop, .drawer-backdrop'));
      if (!modalOpen && !inField) {
        e.preventDefault();
        close();
      }
      return;
    }
    trapFocus(e);
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const trigger = e.target?.closest?.('[data-detail]');
    if (trigger && trigger.tagName !== 'BUTTON' && trigger.tagName !== 'A') {
      activate(trigger, e);
    }
  };
  document.addEventListener('click', onDocClickRef);
  document.addEventListener('keydown', onDocKeydownRef);

  if (typeof globalThis.matchMedia === 'function') {
    wideMq = globalThis.matchMedia('(min-width: 1024px)');
    onWideChangeRef = () => { if (isOpen()) setMode(); };
    wideMq.addEventListener?.('change', onWideChangeRef);
  }
}

export function destroyDetailPanelForTests() {
  close();
  if (onDocClickRef) globalThis.document?.removeEventListener('click', onDocClickRef);
  if (onDocKeydownRef) globalThis.document?.removeEventListener('keydown', onDocKeydownRef);
  if (onWideChangeRef) wideMq?.removeEventListener?.('change', onWideChangeRef);
  panel?.remove();
  backdrop?.remove();
  panel = null;
  backdrop = null;
  bodyEl = null;
  backBtn = null;
  closeBtn = null;
  wideMq = null;
  scopes.clear();
  stack = [];
  returnFocus = null;
  returnFocusMeta = null;
  shownScope = null;
  renderSeq = 0;
  initialized = false;
  onDocClickRef = null;
  onDocKeydownRef = null;
  onWideChangeRef = null;
}

// ===========================================================================
// Reusable CSP-Safe DOM Builders (zero innerHTML, zero inline style)
// ===========================================================================

export function dtAttrs(kind, id, extra = {}) {
  return {
    tabindex: '0',
    role: 'button',
    ...extra,
    dataset: {
      ...(extra.dataset || {}),
      detail: `${kind}:${id}`
    }
  };
}

export function dpSection(label, ...children) {
  return el('section', { className: 'dp-section' },
    label ? el('div', { className: 'dp-section-label' }, label) : null,
    ...children
  );
}

export function dpText(text, cls = 'dp-text') {
  return el('p', { className: cls }, text);
}

export function dpKeynote(text) {
  return el('p', { className: 'dp-keynote' }, text);
}

export function dpCallout(content, { active = false, uncertain = false } = {}) {
  const cls = ['dp-callout', active ? 'on' : '', uncertain ? 'uncertain' : ''].filter(Boolean).join(' ');
  return el('div', { className: cls }, content);
}

export function dpLink(kind, id, label, { sub = null, className = '', active = false, pressed = null, scope = null } = {}) {
  const cls = ['dlink', active ? 'on' : '', className].filter(Boolean).join(' ');
  return el('button', {
    type: 'button',
    className: cls,
    'aria-pressed': pressed != null ? String(Boolean(pressed)) : null,
    dataset: scope ? { detail: `${kind}:${id}`, detailScope: scope } : { detail: `${kind}:${id}` }
  },
    el('span', {}, label),
    sub ? el('span', { className: 'dl-sub' }, sub) : null
  );
}

export function dpChips(...children) {
  return el('div', { className: 'dp-chips' }, ...children);
}

export function dpRow(primary, note = null) {
  return el('div', { className: 'dp-row' },
    primary,
    note ? el('span', { className: 'dp-row-note' }, note) : null
  );
}

export function dpFacts(items = []) {
  return el('div', { className: 'dp-facts' },
    ...items.filter(Boolean).map((item) => {
      let valNode;
      if (item.detail) {
        const parsed = parseDetailAttr(item.detail);
        valNode = parsed
          ? dpLink(parsed.kind, parsed.id, item.value, { sub: item.sub || null })
          : el('strong', { className: item.tabular ? 'tabular' : null }, item.value);
      } else if (item.value instanceof Node) {
        valNode = item.value;
      } else {
        valNode = el('strong', { className: item.tabular ? 'tabular' : null }, item.value ?? '—');
      }
      return el('div', {},
        el('span', {}, item.label),
        valNode
      );
    })
  );
}

export function dpCard(title, bodyNodes = [], { detail = null, className = '', meta = null } = {}) {
  const parsed = detail ? parseDetailAttr(detail) : null;
  const headTitle = parsed
    ? el('button', {
        type: 'button',
        className: 'dlink dp-card-title',
        dataset: { detail }
      }, title)
    : el('strong', {}, title);
  return el('div', { className: ['dp-card', className].filter(Boolean).join(' ') },
    el('div', { className: 'dp-card-head' },
      headTitle,
      meta ? el('span', { className: 'dp-tag' }, meta) : null
    ),
    ...(Array.isArray(bodyNodes) ? bodyNodes : [bodyNodes])
  );
}

export function dpTags(...items) {
  return el('div', { className: 'dp-tags' }, ...items);
}

export function dpBadge(text, variant = '') {
  return el('span', { className: ['dp-badge', variant].filter(Boolean).join(' ') }, text);
}

function threadRow(r) {
  // No-break spaces keep each "·" with the words before it (a wrapped line never starts with a
  // dot) and a number with its word ("House 11", "Gate 35.4").
  const label = (r.frame ? `${r.text} · ${r.frame}` : r.text)
    .replace(/ · /g, '\u00a0· ')
    .replace(/\b(House|Gate|Key|Line) (?=\d)/g, '$1\u00a0');
  if (r.here) {
    return el('div', { className: 'dp-thread-row', dataset: { thread: 'here', system: r.system } },
      el('span', {}, r.name),
      el('span', {}, label, el('em', {}, 'you are here'))
    );
  }
  if (!r.detail) {
    return el('div', { className: 'dp-thread-row', dataset: { thread: 'plain', system: r.system } },
      el('span', {}, r.name),
      el('span', {}, label)
    );
  }
  return el('button', {
    type: 'button',
    className: 'dlink dp-thread-row',
    dataset: { thread: 'link', system: r.system, detail: `${r.detail.kind}:${r.detail.id}`, detailScope: r.detail.scope }
  },
    el('span', {}, r.name),
    el('span', {}, label, el('span', { 'aria-hidden': 'true' }, '→'))
  );
}

/**
 * "The same position, elsewhere": the Thread rows from `buildThread` (lib/thread.js) and their
 * note, then the Design moment under its own heading. Rows that open a panel are buttons naming their system;
 * left-out and absent rows are plain text. Returns null when there is no Thread.
 */
export function threadSection(thread) {
  if (!thread?.same?.length) return null;
  return el('section', { className: 'dp-section', dataset: { role: 'dp-thread' } },
    el('div', { className: 'dp-section-label' }, 'The same position, elsewhere'),
    ...thread.same.map(threadRow),
    // The note speaks of the rows above it, so it sits under them, before the Design moment.
    thread.note ? el('p', { className: 'dp-soft dp-thread-note' }, thread.note) : null,
    thread.design?.length ? el('div', { className: 'dp-section-label dp-thread-design' }, 'About three months earlier (Design)') : null,
    ...(thread.design || []).map(threadRow)
  );
}
