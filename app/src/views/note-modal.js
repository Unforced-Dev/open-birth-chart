/**
 * Reusable Note Composer Modal (pinned to a chapter, placement, or bond).
 *
 * The note box is the one place a chapter's or sphere's question shows (`promptQuestion`). A new note
 * on an item that already has notes lists them first, so a returning chapter brings its notes back.
 */

import { el, showToast, formatIsoDateShort } from '../lib/dom.js';
import { attachDialogFocus } from '../lib/dialog-focus.js';
import { getState, saveNote, getTodayIso, getPinnedNotes } from '../lib/store.js';

export function openNoteModal({
  personId = null,
  otherPersonId = null,
  anchorKind = null,
  anchorId = null,
  anchorLabel = null,
  anchorDate = null,
  initialNote = null,
  promptQuestion = null,
  onSaved = null
} = {}) {
  const triggerEl = document.activeElement ?? null;
  const { prefs } = getState();
  const isEdit = Boolean(initialNote);

  const backdrop = el('div', {
    className: 'modal-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': isEdit ? 'Edit note' : 'Write a note',
    dataset: { modal: 'note-composer' }
  });

  const panel = el('div', { className: 'modal-panel' });
  const closeBtn = el('button', { type: 'button', className: 'btn btn-ghost btn-sm', onClick: close }, 'Close');

  const bodyInput = el('textarea', {
    id: 'nm-body',
    className: 'textarea',
    maxlength: '8000',
    placeholder: promptQuestion || 'Write what you notice in plain Markdown…',
    value: initialNote?.body || ''
  });

  const aiCheckbox = el('input', {
    type: 'checkbox',
    id: 'nm-ai-access',
    checked: initialNote ? Boolean(initialNote.aiAccess) : Boolean(prefs.newNotesVisibleToAi)
  });

  const errBox = el('div', { className: 'form-error hidden', role: 'alert' });

  // Notes already pinned here (another pass of the same chapter included), newest first.
  const earlier = isEdit ? [] : getPinnedNotes({ anchorKind, anchorId, personId, otherPersonId }).slice(0, 3);
  const earlierList = earlier.length
    ? el('div', { className: 'card-sunken stack-2', dataset: { role: 'note-earlier' } },
        el('strong', { className: 'small' }, earlier.length > 1 ? 'Your notes here' : 'Your note here'),
        ...earlier.map((n) => el('div', { className: 'note-earlier-item small' },
          el('span', { className: 'muted tabular' }, `${formatIsoDateShort(n.anchorDate || n.updatedAt)} · `),
          n.body.length > 220 ? `${n.body.slice(0, 220)}…` : n.body
        ))
      )
    : null;

  const form = el('form', {
    className: 'stack-4',
    onSubmit: (e) => {
      e.preventDefault();
      errBox.classList.add('hidden');
      const text = bodyInput.value.trim();
      if (!text) {
        errBox.textContent = 'Write something before saving.';
        errBox.classList.remove('hidden');
        return;
      }
      const saved = saveNote({
        id: initialNote?.id,
        personId: initialNote?.personId ?? personId,
        otherPersonId: initialNote?.otherPersonId ?? otherPersonId,
        anchorKind: initialNote?.anchorKind ?? anchorKind,
        anchorId: initialNote?.anchorId ?? anchorId,
        anchorLabel: initialNote?.anchorLabel ?? anchorLabel,
        anchorDate: initialNote?.anchorDate ?? anchorDate ?? getTodayIso(),
        body: text,
        aiAccess: aiCheckbox.checked
      });
      showToast(isEdit ? 'Note updated.' : 'Note saved to your notebook.');
      close();
      if (onSaved) onSaved(saved);
    }
  },
    errBox,
    anchorLabel || anchorId
      ? el('div', { className: 'card-sunken small' },
          el('strong', {}, 'Pinned to: '),
          anchorLabel || anchorId
        )
      : null,
    earlierList,
    promptQuestion
      ? el('p', { className: 'hero-question', dataset: { role: 'note-question' } }, promptQuestion)
      : null,
    el('div', { className: 'field' },
      el('label', { className: 'field-label', for: 'nm-body' }, 'Reflection (Markdown)'),
      bodyInput
    ),
    el('label', { className: 'switch-row', for: 'nm-ai-access' },
      el('span', {},
        el('strong', { className: 'small' }, 'Let my AI read this'),
        el('div', { className: 'small muted' }, 'Off unless you turn it on. Only a connected AI you allowed to read notes sees it.')
      ),
      aiCheckbox
    ),
    el('div', { className: 'row-between' },
      el('button', { type: 'button', className: 'btn btn-ghost', onClick: close }, 'Cancel'),
      el('button', { type: 'submit', className: 'btn btn-primary', dataset: { action: 'save-note' } }, isEdit ? 'Save changes' : 'Save note')
    )
  );

  panel.append(
    el('div', { className: 'sheet-head' },
      el('div', {},
        el('div', { className: 'kicker' }, 'Notebook'),
        el('h2', { className: 'sheet-title' }, isEdit ? 'Edit note' : 'Write a note')
      ),
      closeBtn
    ),
    el('div', { className: 'sheet-body' }, form)
  );
  backdrop.append(panel);

  let closed = false;
  let focusTrap = null;
  function close() {
    if (closed) return;
    closed = true;
    backdrop.remove();
    focusTrap?.detach();
  }
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.body.appendChild(backdrop);
  focusTrap = attachDialogFocus(backdrop, { triggerEl, initialFocusEl: bodyInput, onClose: close });
  return { close };
}
