/**
 * Notes pinned to the exact item clicked.
 *
 * Opening a planet, gate, center, channel, sphere or city panel shows the notes pinned to it, with
 * a way to add one. Opening a timing chapter shows the notes from any pass of that cycle (the chapter
 * panel has its own "Write a note"). Only for a saved chart on this device: a shared link that was
 * never saved has no person to pin to, and the notes never leave the panel.
 *
 * The anchor is the item's calc id (`natal.gk.life-work`, `natal.hd.center.sacral`), the same id the
 * notebook and a connected AI already read.
 */

import { renderMarkdown } from '../lib/markdown.js';
import { el, clear, formatIsoDateShort } from '../lib/dom.js';
import { limits } from '@natal/contract';
import { getSavedActivePerson, getPinnedNotes } from '../lib/store.js';
import { isCorpusLoaded, loadCorpus, resolveEntry } from '../lib/corpus.js';
import { openNoteModal } from './note-modal.js';

const SYSTEM_SCOPES = new Set(['tropical', 'hd', 'gk', 'vedic', 'places']);
// Kinds whose id is already the body part of a calc id (`natal.tropical.sun`, `natal.hd.personality.sun`).
const BARE_KINDS = Object.freeze({ tropical: ['planet', 'angle'], hd: ['planet'], gk: ['sphere'], vedic: ['planet'] });

/** The note anchor for a panel item, or null when the item can't carry a pinned note. */

/** A note cut to about 280 characters at a word or line break, so a cut lands between words. */
function shortNote(body) {
  if (body.length <= 280) return body;
  const head = body.slice(0, 280);
  const at = Math.max(head.lastIndexOf(' '), head.lastIndexOf('\n'));
  return `${(at > 200 ? head.slice(0, at) : head).trimEnd()}…`;
}

export function panelNoteAnchor(scope, kind, id) {
  const sid = String(id ?? '').trim();
  if (!sid || !kind) return null;
  if (scope === 'timing' && kind === 'chapter') return { anchorKind: 'chapter', anchorId: sid };
  if (!SYSTEM_SCOPES.has(scope)) return null;
  const anchorId = BARE_KINDS[scope]?.includes(kind) ? `natal.${scope}.${sid}` : `natal.${scope}.${kind}.${sid}`;
  return anchorId.length <= limits.ANCHOR_ID_MAX_CHARS ? { anchorKind: 'calc', anchorId } : null;
}

/** The one question an item carries, shown in its note box only (the library loads on first use). */
async function itemQuestion(editorialIds) {
  if (!Array.isArray(editorialIds) || !editorialIds.length) return null;
  if (!isCorpusLoaded()) {
    try { await loadCorpus(); } catch { return null; }
  }
  for (const id of editorialIds) {
    const q = resolveEntry(id)?.entry?.question;
    if (typeof q === 'string' && q.trim()) return q.trim();
  }
  return null;
}

/**
 * The "Your notes" section at the foot of a detail panel, or null.
 * @param {{ scope: string, kind: string, id: string }} entry
 * @param {{ title?: string, label?: string, editorialIds?: string[] }} result
 */
export function pinnedNotesSection(entry, result) {
  const anchor = panelNoteAnchor(entry?.scope, entry?.kind, entry?.id);
  if (!anchor) return null;
  const person = getSavedActivePerson();
  if (!person) return null;
  const isChapter = anchor.anchorKind === 'chapter';
  const title = String(result?.title || '').trim();
  const anchorLabel = title || anchor.anchorId;

  const host = el('section', { className: 'dp-section dp-pinned-notes', dataset: { role: 'dp-pinned-notes' } });

  function draw() {
    clear(host);
    const notes = getPinnedNotes({ ...anchor, personId: person.id });
    // A chapter with nothing pinned stays quiet: its own "Write a note" is right above.
    if (isChapter && !notes.length) {
      host.hidden = true;
      return;
    }
    host.hidden = false;
    host.append(el('div', { className: 'dp-section-label' }, isChapter ? 'Your notes on this cycle' : 'Your notes'));
    for (const n of notes.slice(0, 3)) {
      host.append(
        el('article', { className: 'dp-note', dataset: { noteId: n.id } },
          el('div', { className: 'dp-note-meta' },
            el('span', { className: 'tabular' }, formatIsoDateShort(n.anchorDate || n.updatedAt)),
            // The server also needs the person to be visible to the AI; say so when they aren't.
            el('span', {}, n.aiAccess && person.aiAccess ? 'Your AI can read this' : n.aiAccess ? 'Private until your AI can see this person' : 'Private')
          ),
          renderMarkdown(shortNote(n.body), { className: 'dp-note-body md-body' }),
          el('button', {
            type: 'button',
            className: 'btn-link small',
            dataset: { action: 'dp-edit-pinned-note' },
            onClick: () => openNoteModal({ initialNote: n, onSaved: draw })
          }, 'Edit')
        )
      );
    }
    host.append(
      el('div', { className: 'row-wrap' },
        isChapter ? null : el('button', {
          type: 'button',
          className: 'btn btn-subtle btn-sm',
          dataset: { action: 'dp-pin-note' },
          onClick: async (e) => {
            const btn = e.currentTarget || e.target;
            if (btn.disabled) return;
            btn.disabled = true; // one note box, even on a double tap while the library loads
            const promptQuestion = await itemQuestion(result?.editorialIds);
            btn.disabled = false;
            if (!host.isConnected) return;
            openNoteModal({ personId: person.id, ...anchor, anchorLabel, promptQuestion, onSaved: draw });
          }
        }, notes.length ? 'Add a note' : 'Pin a note here'),
        notes.length
          ? el('a', { href: '/notebook', className: 'btn-link small', dataset: { link: 'dp-open-notebook' } },
              notes.length > 3 ? `All ${notes.length} in Notebook →` : 'Open in Notebook →')
          : null
      )
    );
  }

  draw();
  return host;
}
