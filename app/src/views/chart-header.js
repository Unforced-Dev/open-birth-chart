/**
 * Chart header: who this chart is for, and what you can do with it.
 *
 *   left   the person's name is the person switcher ("Maya Lin ▾": saved people, + New chart,
 *          Edit birth details), a one-click Edit beside it, and the birth line under both
 *   right  Ask AI · Notes (n) · Compare · Export & AI ▾
 *
 * The Notes drawer lists this person's notes and takes a quick note pinned to the page you are on.
 */

import { el, clear, showToast, formatBirthTimeBadge, formatIsoDateShort, formatUtcOffset } from '../lib/dom.js';
import {
  getLivePeople,
  getLiveNotes,
  saveNote,
  setActivePersonId,
  setBondPair,
  setBondEphemeral,
  getTodayIso
} from '../lib/store.js';
import { navigate } from '../lib/router.js';
import { openBirthDrawer } from './entry.js';
import './../styles/chart-header.css';

/** This person's live notes, newest first. */
export function notesForPerson(personId) {
  if (!personId) return [];
  return getLiveNotes().filter((n) => n.personId === personId);
}

function notesLabel(count) {
  return count ? `Notes (${count})` : 'Notes';
}

/**
 * The header bar. `onAsk` opens the Ask drawer for what is on screen; `notesAnchor` pins quick notes
 * ({ label, date }); `exportHandlers` back the Export & AI menu.
 */
export function buildChartHeader({
  personRecord,
  envelope = null,
  isEphemeral,
  onSaveEphemeral,
  onEdited,
  onSwitched,
  onAsk,
  notesAnchor = {},
  exportHandlers
}) {
  // A timed birth shows the UTC offset it was converted with, so a wrong zone is visible at a glance.
  const timed = ['exact', 'approximate'].includes(personRecord.time?.certainty);
  const tz = envelope?.uncertainty?.timezone;
  const resolvedOffset = Number.isFinite(tz?.utcOffset) ? tz.utcOffset : envelope?.subject?.birth?.utcOffset;
  const assumedUtc = timed && tz?.source === 'assumed-utc';
  const personMetaParts = [
    formatIsoDateShort(personRecord.date),
    personRecord.time?.certainty === 'exact' ? formatBirthTimeBadge(personRecord.time) : null,
    timed && !assumedUtc && Number.isFinite(resolvedOffset) ? formatUtcOffset(resolvedOffset) : null,
    personRecord.place || null
  ].filter(Boolean);

  const openEdit = () => openBirthDrawer({ initial: personRecord, title: 'Edit birth details', onSaved: onEdited });

  // ---- Person switcher (the name itself) ----
  const switchPopover = el('div', { className: 'menu-popover menu-popover-start hidden', role: 'menu', dataset: { role: 'switch-person-menu' } });

  function populateSwitchMenu() {
    clear(switchPopover);
    const people = getLivePeople();
    for (const p of people) {
      const isCurrent = p.id === personRecord.id;
      switchPopover.append(
        el('button', {
          type: 'button',
          role: 'menuitem',
          className: `menu-popover-item${isCurrent ? ' is-current' : ''}`,
          'aria-current': isCurrent ? 'true' : null,
          dataset: { switchPersonId: p.id },
          onClick: () => {
            closeMenus();
            setActivePersonId(p.id);
            onSwitched();
          }
        },
          el('span', {}, p.name || 'Unnamed'),
          el('span', { className: 'small muted tabular' }, formatIsoDateShort(p.date))
        )
      );
    }
    if (people.length) switchPopover.append(el('div', { className: 'menu-divider' }));
    switchPopover.append(
      el('button', {
        type: 'button',
        role: 'menuitem',
        className: 'menu-popover-item',
        dataset: { action: 'new-birth' },
        onClick: () => {
          closeMenus();
          openBirthDrawer({ initial: null, title: 'New chart', onSaved: onSwitched });
        }
      }, '+ New chart'),
      el('button', {
        type: 'button',
        role: 'menuitem',
        className: 'menu-popover-item',
        dataset: { action: 'switch-edit-birth' },
        onClick: () => { closeMenus(); openEdit(); }
      }, 'Edit birth details'),
      el('a', { href: '/people', role: 'menuitem', className: 'menu-popover-item', onClick: () => closeMenus() }, 'Manage people →')
    );
  }

  const switchBtn = el('button', {
    type: 'button',
    className: 'chart-person-switch',
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
    'aria-label': `${personRecord.name || 'Birth chart'}: switch person`,
    dataset: { action: 'switch-person' },
    onClick: (e) => toggleMenu(e, switchPopover, switchBtn, populateSwitchMenu)
  },
    el('span', { className: 'chart-person-name-text' }, personRecord.name || 'Birth Chart'),
    el('span', { className: 'chart-person-chevron', 'aria-hidden': 'true' }, '▾')
  );

  // ---- Export & AI menu ----
  const item = (key, label, fn) => el('button', {
    type: 'button',
    role: 'menuitem',
    className: 'menu-popover-item',
    dataset: { export: key },
    onClick: () => { closeMenus(); fn(); }
  }, label);
  const exportItems = [
    item('share', 'Copy share link', exportHandlers.onCopyShareLink),
    item('md', 'Download .md', exportHandlers.onDownloadMd),
    item('json', 'Download .json', exportHandlers.onDownloadJson),
    exportHandlers.onOpenOptions
      ? item('options', 'Full export & AI options…', () => exportHandlers.onOpenOptions(exportBtn))
      : null,
    el('div', { className: 'menu-divider' }),
    item('prompt-card', 'Copy for AI', exportHandlers.onCopyForAi),
    exportHandlers.onSavePng ? item('png', 'Save PNG', exportHandlers.onSavePng) : null,
    el('a', { href: '/folio', role: 'menuitem', className: 'menu-popover-item', dataset: { export: 'print-folio' }, onClick: () => closeMenus() }, 'Print Folio')
  ].filter(Boolean);
  const exportPopover = el('div', { className: 'menu-popover hidden', role: 'menu', dataset: { role: 'export-menu' } }, ...exportItems);
  const exportBtn = el('button', {
    type: 'button',
    className: 'btn btn-subtle btn-sm',
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
    dataset: { action: 'export-menu' },
    onClick: (e) => toggleMenu(e, exportPopover, exportBtn)
  }, 'Export & AI ▾');

  function toggleMenu(e, popover, btn, populate = null) {
    e.stopPropagation();
    const willOpen = popover.classList.contains('hidden');
    closeMenus();
    if (willOpen) {
      populate?.();
      popover.classList.remove('hidden');
      btn.setAttribute('aria-expanded', 'true');
    }
  }
  function closeMenus() {
    for (const [p, b] of [[switchPopover, switchBtn], [exportPopover, exportBtn]]) {
      p.classList.add('hidden');
      b.setAttribute('aria-expanded', 'false');
    }
  }
  const detach = () => {
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onDocKey);
  };
  const onDocClick = (e) => {
    if (!bar.isConnected) return detach();
    if (!e.target?.closest?.('.menu-wrap')) closeMenus();
  };
  const onDocKey = (e) => {
    if (!bar.isConnected) return detach();
    if (e.key === 'Escape') closeMenus();
  };
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onDocKey);

  // ---- Chart actions ----
  const notesCount = el('span', { className: 'chart-notes-label' }, notesLabel(notesForPerson(personRecord.id).length));
  const notesBtn = el('button', {
    type: 'button',
    className: 'btn btn-ghost btn-sm',
    dataset: { action: 'open-notes' },
    onClick: () => openNotesDrawer({
      personRecord,
      anchorLabel: notesAnchor.label || 'Chart',
      anchorDate: notesAnchor.date || getTodayIso(),
      onChange: (count) => { notesCount.textContent = notesLabel(count); }
    })
  }, notesCount);

  const askBtn = el('button', {
    type: 'button',
    className: 'btn btn-subtle btn-sm chart-ask-btn',
    dataset: { action: 'chart-ask' },
    onClick: () => onAsk?.()
  }, 'Ask AI');

  const compareBtn = el('button', {
    type: 'button',
    className: 'btn btn-ghost btn-sm',
    title: 'Compare this chart with someone else on Connections',
    dataset: { action: 'quick-connect' },
    onClick: () => {
      if (personRecord.id) {
        const others = getLivePeople().filter((x) => x.id !== personRecord.id);
        const other = others.find((x) => x.isSelf) || others[0];
        setBondPair({ aId: personRecord.id, bId: other?.id || null });
      } else {
        setBondEphemeral({ a: personRecord, b: null, context: 'friend' });
      }
      navigate('/connections');
    }
  }, 'Compare');

  const bar = el('header', { className: 'chart-identity-bar chart-header', dataset: { role: 'identity-bar' } },
    el('div', { className: 'chart-identity-info' },
      el('div', { className: 'chart-person-row' },
        el('h1', { className: 'chart-person-name' },
          el('span', { className: 'menu-wrap' }, switchBtn, switchPopover)
        ),
        el('button', { type: 'button', className: 'btn-text chart-edit-btn', title: 'Edit birth details', dataset: { action: 'edit-birth' }, onClick: openEdit }, 'Edit')
      ),
      el('div', { className: 'chart-person-line' },
        el('span', { className: 'chart-person-meta tabular' }, personMetaParts.join(' · ')),
        personRecord.time?.certainty !== 'exact'
          ? el('span', { className: 'badge badge-uncertain' }, formatBirthTimeBadge(personRecord.time))
          : null,
        assumedUtc
          ? el('button', {
              type: 'button',
              className: 'badge badge-tz-warn',
              dataset: { role: 'assumed-utc', action: 'set-birth-place' },
              title: 'No birth place or UTC offset was given, so the birth time was read as UTC.',
              onClick: () => openBirthDrawer({ initial: personRecord, title: 'Set birth place', onSaved: onEdited })
            }, 'UTC+0 assumed · Set birth place')
          : null
      )
    ),
    el('div', { className: 'chart-identity-actions' },
      isEphemeral
        ? el('button', { type: 'button', className: 'btn btn-primary btn-sm', onClick: onSaveEphemeral }, 'Save to device')
        : null,
      askBtn,
      notesBtn,
      compareBtn,
      el('div', { className: 'menu-wrap' }, exportBtn, exportPopover)
    )
  );
  return bar;
}

/**
 * In-chart Notes slide-over: this person's notes, a quick note pinned to the current page,
 * and the way to the full Notebook.
 */
export function openNotesDrawer({ personRecord, anchorLabel, anchorDate, onChange = null }) {
  const backdrop = el('div', {
    className: 'drawer-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': `Notes for ${personRecord.name || 'this chart'}`,
    dataset: { drawer: 'notes' }
  });
  const panel = el('div', { className: 'drawer-panel' });
  const listHost = el('div', { className: 'stack-2', dataset: { role: 'notes-list' } });

  function renderList() {
    clear(listHost);
    const notes = notesForPerson(personRecord.id);
    if (!notes.length) {
      listHost.append(el('p', { className: 'small muted' }, 'No notes for this chart yet.'));
    }
    for (const n of notes) {
      listHost.append(
        el('article', { className: 'note-mini', dataset: { noteId: n.id } },
          el('div', { className: 'note-mini-meta small muted' },
            [n.anchorLabel, formatIsoDateShort((n.anchorDate || n.updatedAt || '').slice(0, 10))].filter(Boolean).join(' · ')
          ),
          el('p', { className: 'note-mini-body' }, n.body)
        )
      );
    }
    onChange?.(notes.length);
  }

  let form = null;
  if (personRecord.id) {
    const input = el('textarea', {
      id: 'notes-quick-body',
      className: 'textarea notes-quick-input',
      maxlength: '8000',
      rows: '3',
      placeholder: `A note on ${anchorLabel}…`
    });
    const err = el('p', { className: 'form-error hidden', role: 'alert' });
    form = el('form', {
      className: 'stack-2',
      dataset: { role: 'notes-quick-add' },
      onSubmit: (e) => {
        e.preventDefault();
        const body = input.value.trim();
        if (!body) {
          err.textContent = 'Write something before saving.';
          err.classList.remove('hidden');
          return;
        }
        err.classList.add('hidden');
        saveNote({ personId: personRecord.id, anchorKind: 'calc', anchorLabel, anchorDate, body });
        input.value = '';
        showToast('Note saved.');
        renderList();
      }
    },
      el('label', { className: 'field-label', for: 'notes-quick-body' }, `Pinned to ${anchorLabel}`),
      input,
      err,
      el('div', { className: 'row-between' },
        el('a', { href: '/notebook', className: 'btn-link small', onClick: () => close() }, 'Open full Notebook →'),
        el('button', { type: 'submit', className: 'btn btn-primary btn-sm', dataset: { action: 'save-quick-note' } }, 'Save note')
      )
    );
  }

  panel.append(
    el('div', { className: 'sheet-head' },
      el('div', {},
        el('div', { className: 'kicker' }, 'Notebook'),
        el('h2', { className: 'sheet-title' }, `Notes · ${personRecord.name || 'this chart'}`)
      ),
      el('button', { type: 'button', className: 'btn btn-ghost btn-sm', onClick: () => close() }, 'Close')
    ),
    el('div', { className: 'sheet-body stack-4' },
      form || el('p', { className: 'small muted' }, 'Save this chart to the device to keep notes on it.'),
      listHost
    )
  );
  backdrop.append(panel);
  renderList();

  function onKey(e) {
    if (e.key === 'Escape') close();
  }
  function close() {
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  }
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(backdrop);
  panel.querySelector('textarea')?.focus();
  return { close };
}
