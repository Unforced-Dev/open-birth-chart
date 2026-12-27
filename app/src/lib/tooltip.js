/**
 * Zero-Inline-Style Hover Tooltip Engine.
 *
 * Uses a single <div class="plate-tooltip" role="tooltip" hidden> positioned
 * exclusively via a constructable CSSStyleSheet pushed onto
 * `document.adoptedStyleSheets` (`transform: translate3d(x, y, 0)`):
 * - ZERO `[style]` attributes in the DOM (strict CSP + app-smoke.mjs clean)
 * - GPU-composited 60fps positioning escaping sticky/overflow ancestors
 * - Viewport-clamped and flipped near right/bottom edges
 * - Touch-gated (`evt.pointerType !== 'touch'`)
 */

import { el, clear } from './dom.js';

const OFFSET_X = 14;
const OFFSET_Y = 14;
const EDGE_PAD = 10;

let tooltipEl = null;
let posSheet = null;
let sheetAttached = false;
let lastPos = { x: 0, y: 0 };
let suppressedUntil = 0;

function ensureTooltip() {
  if (typeof globalThis.document === 'undefined') return null;
  if (!tooltipEl || !tooltipEl.isConnected) {
    tooltipEl = el('div', { className: 'plate-tooltip', role: 'tooltip', hidden: true });
    document.body.appendChild(tooltipEl);
  }
  if (!posSheet && typeof globalThis.CSSStyleSheet === 'function') {
    posSheet = new globalThis.CSSStyleSheet();
  }
  if (posSheet && !sheetAttached && Array.isArray(document.adoptedStyleSheets)) {
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, posSheet];
    sheetAttached = true;
  }
  return tooltipEl;
}

function viewportSize() {
  return {
    vw: globalThis.innerWidth || globalThis.document?.documentElement?.clientWidth || 1024,
    vh: globalThis.innerHeight || globalThis.document?.documentElement?.clientHeight || 768
  };
}

function computeClampedPosition(clientX, clientY, tipEl) {
  const { vw, vh } = viewportSize();
  const rect = tipEl?.getBoundingClientRect?.() || { width: 180, height: 48 };
  const w = rect.width || 180;
  const h = rect.height || 48;

  let x = clientX + OFFSET_X;
  let y = clientY + OFFSET_Y;

  if (x + w + EDGE_PAD > vw) {
    x = clientX - w - OFFSET_X;
  }
  if (y + h + EDGE_PAD > vh) {
    y = clientY - h - OFFSET_Y;
  }

  x = Math.max(EDGE_PAD, Math.min(vw - w - EDGE_PAD, Math.round(x)));
  y = Math.max(EDGE_PAD, Math.min(vh - h - EDGE_PAD, Math.round(y)));
  return { x, y };
}

function applyPosition(x, y) {
  lastPos = { x, y };
  if (posSheet) {
    posSheet.replaceSync(`.plate-tooltip { transform: translate3d(${x}px, ${y}px, 0); }`);
  }
}

function renderTooltipContent(tipEl, content) {
  clear(tipEl);
  if (content == null) return;
  if (typeof Node !== 'undefined' && content instanceof Node) {
    tipEl.appendChild(content);
    return;
  }
  if (typeof content === 'string') {
    tipEl.append(el('div', { className: 'plate-tooltip-title' }, content));
    return;
  }
  if (typeof content === 'object') {
    if (content.title) {
      tipEl.append(el('div', { className: 'plate-tooltip-title' }, content.title));
    }
    if (content.subtitle) {
      tipEl.append(el('div', { className: 'plate-tooltip-sub' }, content.subtitle));
    }
    if (Array.isArray(content.lines)) {
      for (const line of content.lines) {
        if (line) tipEl.append(el('div', { className: 'plate-tooltip-sub' }, line));
      }
    }
  }
}

/**
 * Show the singleton hover tooltip at pointer coordinates.
 * Returns `false` if suppressed (e.g. touch pointer or missing document).
 */
export function showTooltip(evtOrPos, content) {
  if (evtOrPos?.pointerType === 'touch') {
    hideTooltip();
    return false;
  }
  if (suppressedUntil && Date.now() < suppressedUntil) {
    return false;
  }
  const tipEl = ensureTooltip();
  if (!tipEl) return false;
  renderTooltipContent(tipEl, content);
  tipEl.hidden = false;

  const clientX = Number.isFinite(evtOrPos?.clientX) ? evtOrPos.clientX : 0;
  const clientY = Number.isFinite(evtOrPos?.clientY) ? evtOrPos.clientY : 0;
  const { x, y } = computeClampedPosition(clientX, clientY, tipEl);
  applyPosition(x, y);
  return true;
}

/**
 * Move the visible tooltip without rewriting its DOM contents.
 */
export function moveTooltip(evtOrPos) {
  if (evtOrPos?.pointerType === 'touch') {
    hideTooltip();
    return false;
  }
  if (!tooltipEl || tooltipEl.hidden) return false;
  const clientX = Number.isFinite(evtOrPos?.clientX) ? evtOrPos.clientX : 0;
  const clientY = Number.isFinite(evtOrPos?.clientY) ? evtOrPos.clientY : 0;
  const { x, y } = computeClampedPosition(clientX, clientY, tooltipEl);
  applyPosition(x, y);
  return true;
}

export function hideTooltip({ suppressMs = 0 } = {}) {
  if (suppressMs > 0) {
    suppressedUntil = Math.max(suppressedUntil, Date.now() + suppressMs);
  }
  if (tooltipEl) tooltipEl.hidden = true;
}

export function isTooltipVisible() {
  return Boolean(tooltipEl && !tooltipEl.hidden);
}

export function getTooltipElement() {
  return tooltipEl;
}

export function getTooltipPosition() {
  return { ...lastPos };
}

export function resetTooltipForTests() {
  if (tooltipEl) {
    tooltipEl.remove();
    tooltipEl = null;
  }
  if (posSheet && sheetAttached && typeof globalThis.document !== 'undefined' && Array.isArray(document.adoptedStyleSheets)) {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== posSheet);
  }
  posSheet = null;
  sheetAttached = false;
  lastPos = { x: 0, y: 0 };
  suppressedUntil = 0;
}
