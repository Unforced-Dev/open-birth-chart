/**
 * Zero-dependency focus manager for modal dialogs and drawers.
 *
 * Moves initial focus inside `dialogEl`, traps `Tab` / `Shift+Tab` among visible
 * focusable descendants, closes on `Escape`, and restores focus to `triggerEl`
 * on teardown when it is still connected and focusable.
 */

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(',');

function containsNode(container, target) {
  if (!container || !target) return false;
  if (typeof container.contains === 'function') return container.contains(target);
  let cur = target;
  while (cur) {
    if (cur === container) return true;
    cur = cur.parentNode || null;
  }
  return false;
}

function isNodeConnected(node) {
  if (!node) return false;
  return typeof node.isConnected === 'boolean' ? node.isConnected : true;
}

function isVisible(node) {
  if (!node || node.disabled || node.hidden) return false;
  if (node.getAttribute?.('aria-hidden') === 'true') return false;
  if (node.getAttribute?.('type')?.toLowerCase() === 'hidden') return false;
  if (typeof node.closest === 'function' && node.closest('[hidden], [aria-hidden="true"]')) {
    return false;
  }
  if (typeof globalThis.window?.getComputedStyle === 'function') {
    const cs = globalThis.window.getComputedStyle(node);
    if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
  }
  return true;
}

function isTabbable(node) {
  if (!isVisible(node)) return false;
  return node.getAttribute?.('tabindex') !== '-1';
}

function getFocusableElements(dialogEl) {
  if (!dialogEl || typeof dialogEl.querySelectorAll !== 'function') return [];
  return [...dialogEl.querySelectorAll(FOCUSABLE_SELECTOR)].filter(isTabbable);
}

function focusNode(node) {
  node?.focus?.({ preventScroll: true });
}

export function attachDialogFocus(dialogEl, { triggerEl = undefined, initialFocusEl = null, onClose = null } = {}) {
  const doc = globalThis.document || null;
  const rawTrigger = triggerEl !== undefined ? triggerEl : doc?.activeElement ?? null;
  const savedTrigger =
    rawTrigger && rawTrigger !== doc?.body && rawTrigger !== doc?.documentElement
      ? rawTrigger
      : null;

  function focusInitial() {
    if (initialFocusEl && containsNode(dialogEl, initialFocusEl) && isVisible(initialFocusEl)) {
      focusNode(initialFocusEl);
      return;
    }
    const items = getFocusableElements(dialogEl);
    if (items.length > 0) {
      focusNode(items[0]);
      return;
    }
    if (dialogEl && dialogEl.getAttribute?.('tabindex') == null) {
      dialogEl.setAttribute?.('tabindex', '-1');
    }
    focusNode(dialogEl);
  }

  function onKeydown(e) {
    if (e.key === 'Escape') {
      e.preventDefault?.();
      e.stopPropagation?.();
      if (onClose) onClose();
      else detach();
      return;
    }
    if (e.key !== 'Tab') return;

    const items = getFocusableElements(dialogEl);
    if (items.length === 0) {
      e.preventDefault?.();
      if (dialogEl && dialogEl.getAttribute?.('tabindex') == null) {
        dialogEl.setAttribute?.('tabindex', '-1');
      }
      focusNode(dialogEl);
      return;
    }

    const first = items[0];
    const last = items[items.length - 1];
    const active = doc?.activeElement ?? null;

    if (e.shiftKey) {
      if (active === first || !containsNode(dialogEl, active) || active === dialogEl) {
        e.preventDefault?.();
        focusNode(last);
      }
    } else if (active === last || !containsNode(dialogEl, active) || active === dialogEl) {
      e.preventDefault?.();
      focusNode(first);
    }
  }

  let detached = false;
  function detach() {
    if (detached) return;
    detached = true;
    doc?.removeEventListener?.('keydown', onKeydown, true);
    if (savedTrigger && isNodeConnected(savedTrigger) && typeof savedTrigger.focus === 'function') {
      focusNode(savedTrigger);
    }
  }

  doc?.addEventListener?.('keydown', onKeydown, true);
  focusInitial();

  return { detach };
}
