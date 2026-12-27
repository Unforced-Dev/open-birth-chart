/** A question with buttons. Escape, the backdrop and Cancel all close it; focus goes back to what opened it. */

import { el, clear, appendChildren } from '../lib/dom.js';
import { attachDialogFocus } from '../lib/dialog-focus.js';

/**
 * @param {object} o
 * @param {string} o.title
 * @param {Array} o.body  strings (one paragraph each) or nodes
 * @param {Array<{label: string, kind?: string, action: string, onPress?: (d: object) => any}>} o.actions
 *   A button with no `onPress` closes. With one, the buttons wait until it settles; it closes unless
 *   `onPress` answers `false`.
 * Returns { root, close, show({title, body, actions}) }: `show` asks the next question in the same dialog.
 */
export function askDialog(first) {
  const titleEl = el('h2', { className: 'sheet-title', id: 'ask-dialog-title' });
  const bodyEl = el('div', { className: 'stack-3', dataset: { role: 'ask-body' } });
  const actionsEl = el('div', { className: 'ask-actions' });
  const panel = el('div', { className: 'modal-panel ask-panel' },
    el('div', { className: 'sheet-head' }, titleEl),
    el('div', { className: 'sheet-body stack-4' }, bodyEl, actionsEl));
  const root = el('div', {
    className: 'modal-backdrop', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ask-dialog-title',
    dataset: { modal: 'ask' },
    onClick: (e) => { if (e.target === root) close(); }
  }, panel);

  let focus = null;
  function close() {
    root.remove();
    focus?.detach();
    focus = null;
  }
  function show({ title, body, actions }) {
    titleEl.textContent = title;
    clear(bodyEl);
    appendChildren(bodyEl, body.filter(Boolean).map((b) => (typeof b === 'string' ? el('p', {}, b) : b)));
    clear(actionsEl);
    const buttons = actions.map(({ label, kind = 'btn-subtle', action, onPress }) => el('button', {
      type: 'button', className: `btn ${kind}`, dataset: { action },
      onClick: async () => {
        if (!onPress) { close(); return; }
        for (const b of buttons) b.disabled = true;
        const done = await onPress(dialog);
        for (const b of buttons) b.disabled = false;
        if (done !== false) close();
      }
    }, label));
    appendChildren(actionsEl, buttons);
    if (focus) buttons[0]?.focus();
  }
  const dialog = { root, close, show };
  show(first);
  document.body.appendChild(root);
  focus = attachDialogFocus(root, { onClose: close });
  return dialog;
}
