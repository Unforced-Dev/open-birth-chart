/**
 * Notebook (`/notebook`; notes, past readings and saved Ask answers).
 *
 * - Notes, saved Ask answers (`Asked:` notes) and past readings in one place
 * - Filter by person or anchor kind (`chapter`, `bond`, `calc`, `date`)
 * - Every anchor clicks straight back to the relevant chart, chapter, or bond
 * - Per-note `aiAccess` toggle (off by default)
 * - OAuth client badge (`aiClient`) on agent-written notes
 * - Create, edit, delete, and 1-click Export All as Markdown (`.md`, always free)
 */

import { signInHref } from '../components/sign-in-form.js';
import { el, clear, downloadTextFile, formatIsoDateShort, showToast } from '../lib/dom.js';
import { subjectRef } from '@natal/contract';
import { titleCase } from '../lib/human.js';
import {
  accountFetch,
  getState,
  getLivePeople,
  getLiveNotes,
  getActivePerson,
  saveNote,
  deleteNote,
  setActivePersonId,
  setBondPair,
  toContractPerson,
  exportNotesMarkdown,
  getTodayIso,
  subscribe
} from '../lib/store.js';
import { navigate } from '../lib/router.js';
import { openNoteModal } from './note-modal.js';
import { normalizeReading } from './readings.js';
import { renderMarkdown } from '../lib/markdown.js';
import { accountOutageNotice } from '../components/account-outage.js';

const ASK_NOTE_RE = /^Asked: /;
const KIND_WORD = Object.freeze({ calc: 'Chart', chapter: 'Chapter', bond: 'Bond', date: 'Date', team: 'Team' });

/** Past readings, newest first: GET /api/v1/readings (fallback /api/readings). Throws when unreachable. */
async function fetchPastReadings() {
  for (const url of ['/api/v1/readings?limit=20', '/api/readings?limit=20']) {
    const res = await accountFetch(url, { headers: { accept: 'application/json' } });
    if (res.status === 404 || res.status === 501) continue;
    if (!res.ok) throw new Error(`readings ${res.status}`);
    const data = await res.json();
    return Array.isArray(data?.readings) ? data.readings : [];
  }
  throw new Error('readings unavailable');
}

export function renderNotebookView(container) {
  clear(container);
  const state = getState();
  const people = getLivePeople();
  const peopleById = new Map(people.map((p) => [p.id, p]));
  const activePerson = getActivePerson();

  let filterPersonId = 'all';
  let filterKind = 'all';

  const header = el('header', { className: 'page-header' },
    el('div', {},
      el('h1', { className: 'page-title' }, 'Notebook'),
      el('p', { className: 'page-subtitle' },
        state.auth.entitlements.notebookSync
          ? 'Saved locally and synced across devices. Export to Markdown is always free.'
          : 'Saved on this device. Markdown export is always free.'
      )
    ),
    el('div', { className: 'row-wrap' },
      el('button', {
        type: 'button',
        className: 'btn btn-subtle btn-sm',
        dataset: { action: 'export-notes-md' },
        onClick: () => {
          const md = exportNotesMarkdown();
          downloadTextFile(`open-birth-chart-notebook-${getTodayIso()}.md`, md);
          showToast('Exported notebook as Markdown.');
        }
      }, 'Export All (.md)')
    )
  );

  // Left rail: Quick Create form + Filters
  const bodyInput = el('textarea', {
    id: 'nb-body',
    className: 'textarea',
    maxlength: '8000',
    placeholder: 'Write a reflection in plain Markdown…'
  });

  const personSelect = el('select', { id: 'nb-person', className: 'select' },
    el('option', { value: '' }, 'General (no person)'),
    ...people.map((p) => el('option', { value: p.id, selected: p.id === activePerson?.id }, p.name))
  );

  let aiDefault = Boolean(state.prefs.newNotesVisibleToAi);
  const aiCheck = el('input', {
    type: 'checkbox',
    id: 'nb-ai-access',
    checked: aiDefault
  });

  const errBox = el('div', { className: 'form-error hidden', role: 'alert' });

  const createCard = el('section', { className: 'card stack-3' },
    el('h2', { className: 'serif' }, 'New note'),
    errBox,
    el('form', {
      className: 'stack-3',
      dataset: { role: 'notebook-create-form' },
      onSubmit: (e) => {
        e.preventDefault();
        errBox.classList.add('hidden');
        const text = bodyInput.value.trim();
        if (!text) {
          errBox.textContent = 'Write a note before saving.';
          errBox.classList.remove('hidden');
          return;
        }
        saveNote({
          personId: personSelect.value || null,
          anchorKind: 'date',
          anchorDate: getTodayIso(),
          body: text,
          aiAccess: aiCheck.checked
        });
        bodyInput.value = '';
        showToast('Note saved.');
        renderList();
      }
    },
      el('div', { className: 'field' },
        el('label', { className: 'field-label', for: 'nb-person' }, 'Chart'),
        personSelect
      ),
      el('div', { className: 'field' },
        el('label', { className: 'field-label', for: 'nb-body' }, 'Note (Markdown)'),
        bodyInput
      ),
      el('label', { className: 'switch-row', for: 'nb-ai-access' },
        el('span', { className: 'small' }, 'Let my AI read this'),
        aiCheck
      ),
      el('button', { type: 'submit', className: 'btn btn-primary btn-sm', dataset: { action: 'create-note' } }, 'Save note')
    )
  );

  // Filters
  const filterPersonSel = el('select', {
    className: 'select',
    'aria-label': 'Filter notes by person',
    onChange: (e) => {
      filterPersonId = e.target.value;
      renderList();
    }
  },
    el('option', { value: 'all' }, 'All people'),
    ...people.map((p) => el('option', { value: p.id }, p.name))
  );

  const filterKindSel = el('select', {
    className: 'select',
    'aria-label': 'Filter notes by anchor type',
    onChange: (e) => {
      filterKind = e.target.value;
      renderList();
    }
  },
    el('option', { value: 'all' }, 'All anchors'),
    el('option', { value: 'chapter' }, 'Chapters'),
    el('option', { value: 'bond' }, 'Bonds'),
    el('option', { value: 'calc' }, 'Placements'),
    el('option', { value: 'date' }, 'Dates / General'),
    el('option', { value: 'ask' }, 'Saved Ask answers'),
    el('option', { value: 'ai' }, 'Notes my AI can read')
  );

  const listHost = el('section', { className: 'note-list', dataset: { role: 'note-list' } });

  function jumpToAnchor(note) {
    if (note.anchorKind === 'bond' && note.personId && note.otherPersonId) {
      setBondPair({ aId: note.personId, bId: note.otherPersonId });
      navigate('/bond');
      return;
    }
    if (note.personId && peopleById.has(note.personId)) {
      setActivePersonId(note.personId);
    }
    if (note.anchorKind === 'chapter') {
      navigate(note.anchorDate ? `/timing?asOf=${encodeURIComponent(note.anchorDate)}` : '/timing');
      return;
    }
    navigate('/chart');
  }

  function renderList() {
    clear(listHost);
    const notes = getLiveNotes().filter((n) => {
      if (filterPersonId !== 'all' && n.personId !== filterPersonId && n.otherPersonId !== filterPersonId) return false;
      if (filterKind === 'ai') return Boolean(n.aiAccess);
      if (filterKind === 'ask') return ASK_NOTE_RE.test(n.body);
      if (filterKind !== 'all' && n.anchorKind !== filterKind) return false;
      return true;
    });

    if (!notes.length) {
      listHost.append(
        el('div', { className: 'card-sunken muted' }, 'No notes match this filter yet. Write one on the left or pin one from any chapter or Bond.')
      );
      return;
    }

    for (const note of notes) {
      const pName = note.personId ? peopleById.get(note.personId)?.name : null;
      const oName = note.otherPersonId ? peopleById.get(note.otherPersonId)?.name : null;
      const subjectLabel = pName && oName ? `${pName} & ${oName}` : (pName || 'General');
      const anchorText = note.anchorLabel || note.anchorId || (note.anchorDate ? formatIsoDateShort(note.anchorDate) : 'Note');
      const updatedShort = formatIsoDateShort(note.updatedAt);
      const showUpdatedDate = updatedShort && anchorText !== updatedShort;

      const aiToggle = el('input', {
        type: 'checkbox',
        checked: Boolean(note.aiAccess),
        'aria-label': 'Let my AI read this note',
        onChange: (e) => {
          saveNote({ ...note, aiAccess: e.target.checked });
          showToast(e.target.checked ? 'Your AI can read this note now.' : 'This note is hidden from your AI.');
        }
      });

      listHost.append(
        el('article', { className: 'note-card', dataset: { noteId: note.id } },
          el('div', { className: 'note-meta-row' },
            el('div', { className: 'row-wrap' },
              el('button', {
                type: 'button',
                className: 'btn btn-subtle btn-sm',
                dataset: { action: 'jump-anchor' },
                onClick: () => jumpToAnchor(note)
              }, `${subjectLabel} · ${anchorText}`),
              ASK_NOTE_RE.test(note.body)
                ? el('span', { className: 'badge' }, 'Ask answer')
                : note.anchorKind ? el('span', { className: 'badge' }, KIND_WORD[note.anchorKind] || titleCase(note.anchorKind)) : null,
              note.author === 'ai'
                ? el('span', { className: 'badge badge-ai' }, `Written by ${note.aiClient || 'Connected AI'}`)
                : null
            ),
            showUpdatedDate ? el('span', { className: 'tabular' }, updatedShort) : null
          ),
          renderMarkdown(note.body, { className: 'note-body md-body' }),
          state.notesNotSynced.has(note.id)
            ? el('p', { className: 'small', dataset: { role: 'note-not-synced' } },
              el('strong', {}, 'Not synced.'), ` This version is only on this device. ${state.notesNotSynced.get(note.id) || ''}`)
            : null,
          el('div', { className: 'row-between' },
            el('label', { className: 'row-wrap small muted' },
              aiToggle,
              el('span', {}, 'Let my AI read this')
            ),
            el('div', { className: 'row-wrap' },
              el('button', {
                type: 'button',
                className: 'btn btn-ghost btn-sm',
                onClick: () => openNoteModal({ initialNote: note, onSaved: renderList })
              }, 'Edit'),
              el('button', {
                type: 'button',
                className: 'btn btn-ghost btn-sm',
                onClick: () => {
                  deleteNote(note.id);
                  showToast('Note deleted.');
                  renderList();
                }
              }, 'Delete')
            )
          )
        )
      );
    }
  }

  const rightCol = el('div', { className: 'stack-4' },
    el('div', { className: 'card-sunken form-grid-2' },
      el('div', { className: 'field' },
        el('label', { className: 'field-label' }, 'Filter by person'),
        filterPersonSel
      ),
      el('div', { className: 'field' },
        el('label', { className: 'field-label' }, 'Filter by anchor'),
        filterKindSel
      )
    ),
    listHost
  );

  // Past readings: kept on the account, so they need it; an outage is not "signed out".
  const readingsHost = el('div', { className: 'stack-2' });
  const readingsCard = el('section', { className: 'card stack-3', dataset: { role: 'past-readings' } },
    el('h2', { className: 'serif' }, 'Past readings'),
    readingsHost
  );

  // A reading names its people by saved id or, for older readings, by birth ref.
  // One whose person is no longer in People (removed, or never saved) is not shown: removing someone
  // takes them out of the Notebook too.
  const personByRef = new Map();
  for (const p of people) {
    personByRef.set(p.id, p);
    try { personByRef.set(subjectRef(toContractPerson(p)), p); } catch { /* incomplete birth: id only */ }
  }
  const readingPeople = (r) => {
    const refs = [r.personId, r.otherPersonId].filter(Boolean);
    const found = refs.map((ref) => personByRef.get(ref));
    return found.every(Boolean) ? found : null;
  };

  function readingWho(r) {
    const names = (readingPeople(r) || []).map((p) => p.name).filter(Boolean);
    return names.length ? names.join(' & ') : null;
  }

  function readingItem(r) {
    const reading = normalizeReading({ reading: r });
    const title = reading.title || (r.workflow === 'bond_synthesis' ? 'Bond reading' : 'Chapter reading');
    const meta = [readingWho(r), formatIsoDateShort(String(r.createdAt || '').slice(0, 10))].filter(Boolean).join(' · ');
    return el('details', { className: 'past-reading', dataset: { readingId: r.id } },
      el('summary', {},
        el('span', { className: 'past-reading-title serif' }, title),
        meta ? el('span', { className: 'small muted tabular' }, meta) : null
      ),
      el('div', { className: 'past-reading-body stack-2' },
        ...reading.sections.map((sec) => el('div', { className: 'stack-1' },
          sec.heading ? el('h3', { className: 'small' }, sec.heading) : null,
          ...sec.paragraphs.filter((p) => p.text).map((p) => renderMarkdown(p.text, { className: 'md-body', paragraphClass: 'serif small' }))
        )),
        reading.questions[0] ? el('p', { className: 'hero-question' }, reading.questions[0]) : null
      )
    );
  }

  async function renderReadings() {
    clear(readingsHost);
    const { auth } = getState();
    if (auth.unreachable) {
      readingsHost.append(accountOutageNotice({
        what: 'Your past readings',
        onBack: () => readingsHost.isConnected && renderReadings()
      }));
      return;
    }
    if (!auth.authenticated) {
      readingsHost.append(
        el('p', { className: 'small muted' }, 'Readings you make are kept with your account. Sign in to see them here.'),
        el('div', {}, el('a', { href: signInHref(), className: 'btn btn-subtle btn-sm' }, 'Sign in'))
      );
      return;
    }
    readingsHost.append(el('p', { className: 'small muted' }, 'Loading your readings…'));
    let readings;
    try {
      readings = await fetchPastReadings();
    } catch {
      if (!readingsHost.isConnected) return;
      clear(readingsHost);
      readingsHost.append(
        el('p', { className: 'small muted' }, 'Couldn’t load your readings just now. Your notes are safe on this device.'),
        el('div', {}, el('button', { type: 'button', className: 'btn btn-subtle btn-sm', dataset: { action: 'retry-readings' }, onClick: renderReadings }, 'Try again'))
      );
      return;
    }
    if (!readingsHost.isConnected) return;
    clear(readingsHost);
    const shown = readings.filter((r) => readingPeople(r));
    if (!shown.length) {
      readingsHost.append(el('p', { className: 'small muted' }, readings.length
        ? 'No readings about the people saved here.'
        : 'No readings yet. Open a timing chapter or a bond and choose Reading.'));
      return;
    }
    readingsHost.append(...shown.map(readingItem));
  }

  container.append(
    el('div', { className: 'stack-5', dataset: { view: 'notebook' } },
      header,
      el('div', { className: 'notebook-layout' },
        el('div', { className: 'stack-4' }, createCard, readingsCard),
        rightCol
      )
    )
  );

  renderList();
  renderReadings();

  // The server's answer comes after the note is on screen: redraw the list when what it says changes.
  const notSynced = () => [...state.notesNotSynced.keys()].join();
  let shown = notSynced();
  const stop = subscribe(() => {
    if (!listHost.isConnected) return stop();
    // The sign-in turned out to have ended: a tick that came from that account's choice goes with it.
    if (aiDefault && !getState().prefs.newNotesVisibleToAi) aiDefault = aiCheck.checked = false;
    if (notSynced() !== shown) {
      shown = notSynced();
      renderList();
    }
  });
}
