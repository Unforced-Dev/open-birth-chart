/**
 * Saved People Directory (`/people`; CSV/JSON import and saved charts).
 *
 * - Unlimited local people on device; up to 100 synced when signed in (every plan).
 * - Exact / approximate / unknown birth-time badges.
 * - Quick "View Chart", "Connect with <Me>" / "Connect", "Edit", "AI access", "This is me", and "Remove" with Undo.
 * - Clean CSV/JSON import modal with preview + Open-Meteo place resolution.
 */

import { limits } from '@natal/contract';
import { el, appendChildren, clear, downloadTextFile, formatBirthTimeBadge, formatIsoDateShort, formatUtcOffset, showToast } from '../lib/dom.js';
import { titleCase } from '../lib/human.js';
import { searchPlaces } from '../lib/places.js';
import { parsePeopleImport, parsePeopleHandoff, annotateImportDuplicates, duplicateKey, serializePeopleBackup } from '../lib/people-import.js';
import {
  classifyPlaceHits,
  candidateLabel,
  checkDstAmbiguity,
  findDstWarnings,
  findPlaceIssues,
  statusAfterSave,
  offsetTimeFor,
  placeFieldsFromHit
} from '../lib/place-check.js';
import '../styles/people-check.css';

import {
  getState,
  getLivePeople,
  getActivePerson,
  setActivePersonId,
  setBondPair,
  savePerson,
  deletePerson,
  subscribe,
  syncPeopleWithServer,
  SAMPLE_CHARTS
} from '../lib/store.js';
import { signInHref } from '../components/sign-in-form.js';
import { hashParam, navigate } from '../lib/router.js';
import { openBirthDrawer } from './entry.js';

const RELATIONSHIP_LABELS = Object.freeze({
  self: 'Me',
  partner: 'Partner',
  friend: 'Friend',
  family: 'Family',
  cofounder: 'Co-founder'
});

function formatRelationship(rel) {
  if (!rel) return '';
  return RELATIONSHIP_LABELS[rel] || titleCase(rel);
}

const isSample = (p) => String(p.id).startsWith('sample-');

/** Whether these people are on the account: said in words, with one thing to press when they aren't. */
function savedLine() {
  const { auth, syncFailed } = getState();
  const cap = limits.SYNCED_PEOPLE_MAX;
  const n = getLivePeople().length;
  if (!auth.loaded) return [`${n} saved`];
  if (auth.unreachable || auth.offline) return ['Can’t reach your account right now. Everyone here is safe in this browser.'];
  if (!auth.authenticated) return [n ? 'Saved only in this browser. ' : '', el('a', { href: signInHref('/people'), className: 'inline-tap' }, 'Sign in'), ' to keep people in your account.'];
  if (syncFailed) {
    return ['Not saved to your account yet. ', el('button', {
      type: 'button', className: 'btn-link', dataset: { action: 'retry-people-sync' },
      onClick: (e) => {
        e.currentTarget.disabled = true;
        syncPeopleWithServer().then((ok) => showToast(ok ? 'Saved to your account.' : 'Couldn’t save just now. Try again.')).catch(() => {});
      }
    }, 'Try again')];
  }
  return [n > cap ? `Your account holds ${cap} people, so ${n - cap} of yours stay only in this browser.` : n ? 'Saved to your account.' : ''];
}

/** Status badge for a place: text and border weight carry the state, not hue alone. */
function placeStatusBadge(status, person) {
  if (status === 'resolved') {
    const zone = person?.iana
      ? `${person.iana} · ${formatUtcOffset(person.utcOffset)}`
      : (typeof person?.utcOffset === 'number' ? formatUtcOffset(person.utcOffset) : '');
    return el('span', { className: 'badge place-status place-status-resolved', dataset: { placeStatus: 'resolved' } },
      zone ? `Resolved · ${zone}` : 'Resolved');
  }
  if (status === 'ambiguous') {
    return el('span', { className: 'badge place-status place-status-ambiguous', dataset: { placeStatus: 'ambiguous' } }, 'Choose match');
  }
  if (status === 'needs-zone') {
    // The place and coordinates were saved, but the match carried no time zone.
    return el('span', { className: 'badge place-status place-status-unresolved', dataset: { placeStatus: 'needs-zone' } }, 'Needs time zone (Edit)');
  }
  return el('span', { className: 'badge place-status place-status-unresolved', dataset: { placeStatus: 'unresolved' } },
    'Unresolved (needs city/coords)');
}

/** A picker of place candidates; calls onPick(hit) when the person chooses one. */
function placeChoiceSelect({ field, candidates, chosen = null, label, onPick }) {
  const select = el('select', {
    className: 'select place-choice',
    'aria-label': label,
    dataset: { field },
    onChange: (e) => {
      const hit = candidates[Number(e.target.value)];
      if (e.target.value !== '' && hit) onPick(hit);
    }
  },
    el('option', { value: '' }, 'Choose a match…'),
    ...candidates.map((c, i) => el('option', { value: String(i), selected: chosen === c }, candidateLabel(c)))
  );
  return select;
}

/** `handoff`: the people a `/people#import=…` link carries; shown for review in place of the paste and file fields. */
function openImportPeopleModal(onImported, handoff = null) {
  let parsedRows = [];
  let resolving = false;

  const backdrop = el('div', {
    className: 'modal-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': handoff ? 'Bring your people' : 'Import people from CSV or JSON',
    dataset: { modal: 'import-people' }
  });
  const panel = el('div', { className: 'modal-panel modal-panel-wide' });
  const closeBtn = el('button', { type: 'button', className: 'btn btn-ghost btn-sm', onClick: close }, 'Close');

  const textarea = el('textarea', {
    id: 'people-import-text',
    className: 'textarea mono',
    rows: 6,
    placeholder: 'Ada, 1990-06-15, 14:30, Boulder, Colorado\nSam, 1992-03-22, unknown, London\n\nOr paste a JSON array: [{"name":"Ada","date":"1990-06-15","time":"14:30","place":"Boulder"}]',
    dataset: { field: 'import-text' }
  });

  const fileInput = el('input', {
    type: 'file',
    accept: '.csv,.json,.txt,text/csv,application/json',
    className: 'input',
    'aria-label': 'Upload CSV or JSON file',
    dataset: { field: 'import-file' }
  });

  const previewHost = el('div', { className: 'stack-2', dataset: { role: 'import-preview' } });
  const resolveBtn = el('button', {
    type: 'button',
    className: 'btn btn-subtle btn-sm',
    disabled: true,
    dataset: { action: 'import-resolve-places' },
    onClick: () => resolveAllPlaces()
  }, 'Resolve places');

  const importBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary btn-sm',
    disabled: true,
    dataset: { action: 'import-confirm' },
    onClick: async () => {
      markDuplicates();
      const valid = parsedRows.filter((r) => r.ok && r.include !== false);
      if (!valid.length) { renderPreview(); return; }
      if (valid.some((r) => r.placeStatus === 'pending') && !resolving) {
        await resolveAllPlaces();
        // Some places match more than one town: let the person choose before anything is saved.
        if (parsedRows.some((r) => r.ok && r.include !== false && r.placeStatus === 'ambiguous')) {
          importNote.textContent = 'Some places match more than one town. Choose a match, or import now and those rows are left out.';
          return;
        }
      }
      // Rows whose place didn't resolve, or still wait for a choice, are skipped: saving them
      // would compute at UTC or at a guessed town. Unchecked duplicate rows are skipped too.
      let count = 0;
      let skipped = 0;
      let unchosen = 0;
      let skippedDups = 0;
      unsubscribe(); // the people saved below are not duplicates of themselves
      // A self/me row becomes Me only when there is no Me yet, and only the first such row.
      let meTaken = getLivePeople().some((p) => p.isSelf);
      for (const r of parsedRows) {
        if (!r.ok) continue;
        if (r.include === false) {
          if (r.duplicate) skippedDups++;
          continue;
        }
        if (r.placeStatus === 'ambiguous') { unchosen++; continue; }
        if (r.placeStatus === 'unresolved' || r.placeStatus === 'pending') { skipped++; continue; }
        try {
          // Only a row explicitly marked self/me becomes Me when no Me exists yet.
          const makeMe = !meTaken && (r.person.isSelf === true || r.person.relationship === 'self');
          savePerson({ ...r.person, isSelf: makeMe }, { makeActive: false });
          if (makeMe) meTaken = true;
          count++;
          r.ok = false; // a second click never saves the same row twice
          r.error = 'Imported.';
        } catch {
          skipped++;
        }
      }
      showToast(`Imported ${count} ${count === 1 ? 'person' : 'people'}.`
        + `${unchosen ? ` Left out ${unchosen} waiting for a place choice.` : ''}`
        + `${skippedDups ? ` Skipped ${skippedDups} duplicate${skippedDups === 1 ? '' : 's'}.` : ''}`
        + `${skipped ? ` Skipped ${skipped}: place not found or invalid.` : ''}`);
      close();
      onImported?.();
    }
  }, 'Import people');
  const importNote = el('p', { className: 'small muted', role: 'status', dataset: { role: 'import-note' } });

  function renderPreview() {
    clear(previewHost);
    const valid = parsedRows.filter((r) => r.ok);
    const invalid = parsedRows.filter((r) => !r.ok);
    const duplicates = valid.filter((r) => r.duplicate);
    const included = valid.filter((r) => r.include !== false);
    const pendingPlaces = included.filter((r) => r.placeStatus === 'pending').length;
    const toChoose = included.filter((r) => r.placeStatus === 'ambiguous').length;
    const notFound = included.filter((r) => r.placeStatus === 'unresolved').length;
    const needReview = valid.filter((r) => (
      r.placeStatus === 'ambiguous'
      || r.placeStatus === 'unresolved'
      || Boolean(r.timeWarning)
      || checkDstAmbiguity(r.person).dstAmbiguous
    )).length;
    if (!toChoose) importNote.textContent = '';
    const importable = included.length - toChoose - notFound;
    resolveBtn.disabled = resolving || valid.filter((r) => r.placeStatus === 'pending').length === 0;
    importBtn.disabled = resolving || importable === 0;
    importBtn.textContent = importable ? `Import ${importable} ${importable === 1 ? 'person' : 'people'}` : 'Import people';

    if (!parsedRows.length) {
      previewHost.append(el('p', { className: 'small muted' }, 'Paste CSV/JSON rows or upload a file to preview before saving.'));
      return;
    }

    previewHost.append(
      el('div', { className: 'small muted tabular', dataset: { role: 'import-summary' } },
        `${importable} ready`
        + `${needReview ? ` · ${needReview} need review` : ''}`
        + `${duplicates.length ? ` · ${duplicates.length} duplicate${duplicates.length === 1 ? '' : 's'}` : ''}`
        + `${pendingPlaces ? ` · ${pendingPlaces} place${pendingPlaces === 1 ? '' : 's'} to resolve` : ''}`
        + `${invalid.length ? ` · ${invalid.length} with errors` : ''}`
      ),
      el('div', { className: 'table-scroll' },
        el('table', { className: 'facts-table import-preview-table' },
          el('thead', {},
            el('tr', {},
              el('th', {}, 'Name'),
              el('th', {}, 'Date'),
              el('th', {}, 'Time'),
              el('th', {}, 'Place / Status')
            )
          ),
          el('tbody', {},
            ...parsedRows.slice(0, 50).map((row) => {
              if (!row.ok) {
                return el('tr', { className: 'import-row-error' },
                  el('td', { colspan: '4', className: 'small' }, `Row ${row.rowNumber}: ${row.error}`)
                );
              }
              const p = row.person;
              const isIncluded = row.include !== false;
              const dstInfo = row.placeStatus === 'resolved' ? checkDstAmbiguity(p) : { dstAmbiguous: false, dstMessage: null };
              const placeCell = el('div', { className: 'import-place-cell' });
              if (row.placeStatus === 'pending') {
                placeCell.append(el('span', { className: 'muted' }, `${p.place} (resolves on import)`));
              } else if (row.placeStatus === 'none') {
                placeCell.append(el('span', { className: 'muted' }, 'No place'));
              } else {
                placeCell.append(
                  el('span', { className: 'import-place-text' }, p.place || (p.lat != null ? 'Coordinates' : row.typedPlace || '')),
                  placeStatusBadge(row.placeStatus, p)
                );
                if (dstInfo.dstAmbiguous) {
                  placeCell.append(
                    el('span', {
                      className: 'badge place-status place-status-dst',
                      title: dstInfo.dstMessage,
                      dataset: { warning: 'dst' }
                    }, 'DST boundary'),
                    el('span', { className: 'small import-dst-note' }, dstInfo.dstMessage)
                  );
                }
                if (row.candidates?.length && (row.placeStatus === 'ambiguous' || row.chosen)) {
                  placeCell.append(placeChoiceSelect({
                    field: 'import-place-choice',
                    candidates: row.candidates,
                    chosen: row.chosen,
                    label: `Choose the place for ${p.name}`,
                    onPick: (hit) => {
                      Object.assign(p, placeFieldsFromHit(hit, p));
                      row.chosen = hit;
                      row.placeStatus = 'resolved';
                      renderPreview();
                    }
                  }));
                }
              }

              const nameCell = el('div', { className: 'import-name-cell' },
                el('label', { className: 'import-include-cell' },
                  el('input', {
                    type: 'checkbox',
                    checked: isIncluded,
                    'aria-label': `Include ${p.name} (${p.date}) in import`,
                    dataset: { action: 'import-toggle-row' },
                    onChange: (e) => {
                      row.include = e.target.checked;
                      row.chosenByHand = true;
                      renderPreview();
                    }
                  }),
                  el('span', {}, p.name)
                ),
                row.duplicate
                  ? el('span', {
                      className: 'badge place-status place-status-duplicate',
                      dataset: { warning: 'duplicate', duplicateKind: row.duplicate }
                    }, row.duplicate === 'existing' ? 'Duplicate · already saved' : 'Duplicate · in batch')
                  : null
              );

              const timeCell = el('div', { className: 'import-time-cell' },
                el('span', {}, formatBirthTimeBadge(p.time)),
                row.timeWarning
                  ? el('span', {
                      className: 'small import-time-warning',
                      dataset: { warning: 'time' }
                    }, row.timeWarning)
                  : null
              );

              return el('tr', {
                className: isIncluded ? '' : 'import-row-excluded',
                dataset: {
                  rowNumber: String(row.rowNumber),
                  ...(row.duplicate ? { duplicate: row.duplicate } : {}),
                  ...(dstInfo.dstAmbiguous ? { dstAmbiguous: 'true' } : {})
                }
              },
                el('td', {}, nameCell),
                el('td', { className: 'tabular' }, p.date),
                el('td', { className: 'tabular small' }, timeCell),
                el('td', { className: 'small' }, placeCell)
              );
            })
          )
        )
      ),
      ...(parsedRows.length > 50 ? [el('p', { className: 'small muted' }, `And ${parsedRows.length - 50} more, not shown.`)] : [])
    );
  }

  async function resolveAllPlaces() {
    if (resolving) return;
    resolving = true;
    resolveBtn.textContent = 'Resolving…';
    renderPreview();
    for (const row of parsedRows) {
      if (!row.ok || row.placeStatus !== 'pending' || !row.person.place) continue;
      const p = row.person;
      try {
        const hits = await searchPlaces(p.place, { date: p.date, time: offsetTimeFor(p) });
        const { status, best, candidates } = classifyPlaceHits(p.place, hits);
        row.typedPlace = p.place;
        row.candidates = candidates;
        row.chosen = null;
        if (status === 'resolved') {
          Object.assign(p, placeFieldsFromHit(best, p));
          // Only one sensible town: no picker needed.
          if (candidates.length < 2) row.candidates = null;
          else row.chosen = best;
        }
        row.placeStatus = status;
      } catch {
        row.placeStatus = 'unresolved';
      }
    }
    resolving = false;
    resolveBtn.textContent = 'Resolve places';
    renderPreview();
  }

  /** Against who is saved right now: an account can finish loading while the preview is open. Ticks made by hand stay. */
  function markDuplicates() {
    const fresh = annotateImportDuplicates(
      parsedRows.map((r) => ({ ...r, include: r.chosenByHand ? r.include : undefined })), getLivePeople()
    );
    fresh.forEach((r, i) => Object.assign(parsedRows[i], r));
  }
  let lastPeople = '';
  const unsubscribe = subscribe(() => {
    const now = getLivePeople().map(duplicateKey).join();
    if (now === lastPeople) return;
    lastPeople = now;
    markDuplicates();
    renderPreview();
  });

  function updateFromText() {
    parsedRows = parsePeopleImport(textarea.value).rows;
    markDuplicates();
    renderPreview();
  }

  textarea.addEventListener('input', updateFromText);
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    const text = await file.text();
    textarea.value = text;
    updateFromText();
  });

  if (handoff) parsedRows = parsePeopleHandoff(handoff);
  markDuplicates();
  renderPreview();

  panel.append(
    el('div', { className: 'sheet-head' },
      el('div', {},
        el('div', { className: 'kicker' }, handoff ? 'From Open Human Design' : 'Migrate or Bulk Add'),
        el('h2', { className: 'sheet-title' }, handoff ? 'Bring your people' : 'Import people (CSV or JSON)')
      ),
      closeBtn
    ),
    el('div', { className: 'sheet-body stack-3' },
      ...(handoff ? [el('p', { className: 'small muted' }, 'These people came with your link. Nothing is saved until you import them.')] : [el('p', { className: 'small muted' },
        'Paste rows like Name, YYYY-MM-DD, HH:MM, City (or upload a .csv / .json file). Cities resolve automatically via Open-Meteo / offline index.'
      ),
      el('div', { className: 'field' },
        el('label', { className: 'field-label', for: 'people-import-text' }, 'Paste CSV or JSON'),
        textarea
      ),
      el('div', { className: 'field' },
        el('span', { className: 'field-label' }, 'Or choose a file'),
        fileInput
      )]),
      previewHost,
      importNote,
      el('div', { className: 'row-between' },
        resolveBtn,
        el('div', { className: 'row-wrap' },
          el('button', { type: 'button', className: 'btn btn-ghost btn-sm', onClick: close }, 'Cancel'),
          importBtn
        )
      )
    )
  );

  backdrop.append(panel);
  function onKey(e) { if (e.key === 'Escape') close(); }
  function close() {
    unsubscribe();
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
  }
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(backdrop);
}

// Outcome of the last "Resolve places" run, by person id: { status, candidates }.
// Only people who still have a place issue are shown, so fixed entries drop out on their own.
const savedPlaceReview = new Map();
let resolvingSaved = false;

/** Re-search each flagged person's place; save clear matches, keep the rest for review. */
async function resolveSavedPlaces(issues, rerender) {
  if (resolvingSaved) return;
  resolvingSaved = true;
  rerender();
  let fixed = 0;
  for (const issue of issues) {
    // The latest saved record, in case it changed while earlier places were searched.
    const person = getLivePeople().find((x) => x.id === issue.id);
    if (!person) continue;
    const typed = String(person.place || '').trim();
    if (!typed) {
      savedPlaceReview.set(person.id, { status: 'unresolved', candidates: [] });
      continue;
    }
    try {
      const hits = await searchPlaces(typed, { date: person.date, time: offsetTimeFor(person) });
      const { status, best, candidates } = classifyPlaceHits(typed, hits);
      if (status === 'resolved') {
        // Spreading the saved record keeps id, isSelf, relationship and AI access.
        const saved = savePerson({ ...person, ...placeFieldsFromHit(best, person) }, { makeActive: false });
        // Count it fixed only if the saved record no longer has an issue (a hit can lack a zone).
        const left = statusAfterSave(saved);
        if (left) {
          savedPlaceReview.set(person.id, { status: left, candidates: [] });
        } else {
          savedPlaceReview.delete(person.id);
          fixed++;
        }
      } else {
        savedPlaceReview.set(person.id, { status, candidates });
      }
    } catch {
      savedPlaceReview.set(person.id, { status: 'unresolved', candidates: [] });
    }
  }
  resolvingSaved = false;
  const left = issues.length - fixed;
  showToast(fixed
    ? `Fixed ${fixed} ${fixed === 1 ? 'place' : 'places'}.${left ? ` ${left} still need${left === 1 ? 's' : ''} you.` : ''}`
    : 'No place could be fixed on its own. Choose a match or edit the birth.');
  rerender();
}

function buildPlaceCheckBanner(people, rerender) {
  const issues = findPlaceIssues(people);
  if (!issues.length) {
    savedPlaceReview.clear();
    return null;
  }
  const n = issues.length;
  const reviewed = issues.filter((i) => savedPlaceReview.has(i.id));
  const list = reviewed.length
    ? el('ul', { className: 'place-check-list', dataset: { role: 'place-check-list' } },
        ...reviewed.map(({ id, person, reasons }) => {
          const { status, candidates } = savedPlaceReview.get(id);
          return el('li', { className: 'place-check-item', dataset: { personId: id } },
            el('div', { className: 'place-check-who' },
              el('strong', {}, person.name || 'Unnamed'),
              el('span', { className: 'small muted' }, [person.place || 'No place', ...reasons.map((r) => r.text)].join(' · '))
            ),
            el('div', { className: 'place-check-fix' },
              placeStatusBadge(status, person),
              status === 'ambiguous' && candidates.length
                ? placeChoiceSelect({
                    field: 'saved-place-choice',
                    candidates,
                    label: `Choose the place for ${person.name}`,
                    onPick: (hit) => {
                      try {
                        const latest = getLivePeople().find((x) => x.id === id) || person;
                        const saved = savePerson({ ...latest, ...placeFieldsFromHit(hit, latest) }, { makeActive: false });
                        const left = statusAfterSave(saved);
                        if (left) {
                          savedPlaceReview.set(id, { status: left, candidates: [] });
                          showToast(left === 'needs-zone'
                            ? `Saved ${person.name}'s place; its time zone still needs Edit.`
                            : `Saved ${person.name}'s place; it still needs coordinates (Edit).`);
                        } else {
                          savedPlaceReview.delete(id);
                          showToast(`Saved ${person.name}'s place.`);
                        }
                      } catch {
                        showToast(`Couldn't save ${person.name}'s place. Try Edit.`);
                      }
                      rerender();
                    }
                  })
                : null,
              el('button', {
                type: 'button',
                className: 'btn btn-subtle btn-sm',
                dataset: { action: 'edit-saved-place' },
                onClick: () => openBirthDrawer({
                  initial: person,
                  title: `Edit ${person.name}`,
                  showRelationship: true,
                  onSaved: rerender
                })
              }, 'Edit')
            )
          );
        })
      )
    : null;

  return el('section', { className: 'place-check-banner', role: 'status', dataset: { role: 'place-check-banner' } },
    el('div', { className: 'place-check-head' },
      el('p', { className: 'place-check-text' },
        n === 1
          ? '1 saved chart has an unverified place or timezone'
          : `${n} saved charts have unverified places or timezones`),
      el('button', {
        type: 'button',
        className: 'btn btn-subtle btn-sm',
        disabled: resolvingSaved,
        dataset: { action: 'resolve-saved-places' },
        onClick: () => resolveSavedPlaces(issues, rerender)
      }, resolvingSaved ? 'Resolving…' : 'Resolve places')
    ),
    list
  );
}

function buildDstWarningBanner(people, rerender) {
  const warnings = findDstWarnings(people);
  if (!warnings.length) return null;
  const n = warnings.length;
  return el('section', { className: 'place-check-banner dst-warning-banner', role: 'status', dataset: { role: 'dst-warning-banner' } },
    el('div', { className: 'place-check-head' },
      el('p', { className: 'place-check-text' },
        n === 1
          ? '1 saved chart falls on a DST boundary — double-check the UTC offset'
          : `${n} saved charts fall on a DST boundary — double-check the UTC offsets`)
    ),
    el('ul', { className: 'place-check-list', dataset: { role: 'dst-warning-list' } },
      ...warnings.map(({ id, person, dstMessage }) => (
        el('li', { className: 'place-check-item', dataset: { personId: id } },
          el('div', { className: 'place-check-who' },
            el('strong', {}, person.name || 'Unnamed'),
            el('span', { className: 'small muted' }, [person.date, person.time?.time, person.iana, dstMessage].filter(Boolean).join(' · '))
          ),
          el('div', { className: 'place-check-fix' },
            el('span', { className: 'badge place-status place-status-dst', dataset: { warning: 'dst' } }, 'DST boundary'),
            el('button', {
              type: 'button',
              className: 'btn btn-subtle btn-sm',
              dataset: { action: 'edit-dst-person' },
              onClick: () => openBirthDrawer({
                initial: person,
                title: `Edit ${person.name}`,
                showRelationship: true,
                onSaved: rerender
              })
            }, 'Edit')
          )
        )
      ))
    )
  );
}

export function renderPeopleView(container) {
  clear(container);
  const state = getState();
  const people = getLivePeople();
  const active = getActivePerson();
  const savedHost = el('p', { className: 'page-subtitle', role: 'status', dataset: { role: 'people-saved' } });
  const drawSaved = () => { clear(savedHost); appendChildren(savedHost, savedLine()); };
  drawSaved();

  const header = el('header', { className: 'page-header' },
    el('div', {},
      el('div', { className: 'kicker' }, 'People'),
      el('h1', { className: 'page-title' }, 'Saved People'),
      savedHost
    ),
    el('div', { className: 'row-wrap' },
      el('a', {
        href: '/connections',
        className: 'btn btn-subtle btn-sm',
        dataset: { action: 'open-bonds' }
      }, 'Connect two charts'),
      el('button', {
        type: 'button',
        className: 'btn btn-subtle btn-sm',
        dataset: { action: 'import-people' },
        onClick: () => openImportPeopleModal(() => renderPeopleView(container))
      }, 'Import CSV/JSON'),
      el('button', {
        type: 'button',
        className: 'btn btn-subtle btn-sm',
        disabled: !people.length,
        dataset: { action: 'export-people-json' },
        onClick: () => {
          const stamp = new Date().toISOString().slice(0, 10);
          const payload = serializePeopleBackup(people);
          downloadTextFile(`open-birth-chart-people-${stamp}.json`, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
          showToast(`Exported ${people.length} ${people.length === 1 ? 'person' : 'people'} as JSON.`);
        }
      }, 'Export JSON'),
      el('button', {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        dataset: { action: 'add-person' },
        onClick: () => openBirthDrawer({
          title: 'Add a person',
          showRelationship: true,
          onSaved: () => renderPeopleView(container)
        })
      }, '+ Add person')
    )
  );

  const grid = el('section', { className: 'people-grid', dataset: { role: 'people-grid' } });

  if (!people.length) {
    grid.append(
      el('div', { className: 'card stack-3' },
        el('p', { className: 'muted' }, 'No people saved yet. Add a birth chart, import a CSV/JSON list, or load the sample charts to try Connections immediately.'),
        el('div', { className: 'row-wrap' },
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            onClick: () => openBirthDrawer({ title: 'Add a person', showRelationship: true, onSaved: () => renderPeopleView(container) })
          }, 'Add a person'),
          el('button', {
            type: 'button',
            className: 'btn btn-subtle btn-sm',
            onClick: () => openImportPeopleModal(() => renderPeopleView(container))
          }, 'Import CSV/JSON'),
          el('button', {
            type: 'button',
            className: 'btn btn-subtle btn-sm',
            onClick: () => {
              SAMPLE_CHARTS.forEach((s, i) => savePerson(s.person, { makeActive: i === 0 }));
              showToast('Loaded 3 sample people.');
              renderPeopleView(container);
            }
          }, 'Load 3 sample people')
        )
      )
    );
  } else {
    const selfPerson = people.find((x) => x.isSelf) || active || people[0];
    const hasMe = people.some((x) => x.isSelf);
    for (const p of people) {
      const isCurrent = active?.id === p.id;
      const certainty = p.time?.certainty || 'unknown';
      const timeBadgeClass = certainty === 'exact' ? 'badge' : 'badge badge-uncertain';
      const connectTarget = selfPerson && selfPerson.id !== p.id ? selfPerson : people.find((x) => x.id !== p.id);
      const connectLabel = selfPerson && selfPerson.id !== p.id && selfPerson.name
        ? `Connect with ${selfPerson.name}`
        : 'Connect';

      const aiToggle = el('input', {
        type: 'checkbox',
        checked: Boolean(p.aiAccess),
        'aria-label': p.isSelf ? 'Let my AI see my chart' : `Let my AI see ${p.name}`,
        onChange: (e) => {
          savePerson({ ...p, aiAccess: e.target.checked }, { makeActive: false });
          showToast(e.target.checked ? p.isSelf ? 'Your AI can now see your chart.' : `Your AI can now see ${p.name}.`
            : p.isSelf ? 'Your chart is hidden from AI.' : `${p.name} is hidden from your AI.`);
        }
      });

      const dstInfo = checkDstAmbiguity(p);

      grid.append(
        el('article', { className: 'person-card', dataset: { personId: p.id, certainty } },
          el('div', { className: 'row-between' },
            el('strong', { className: 'serif' }, p.name || 'Unnamed'),
            el('div', { className: 'row-wrap' },
              isCurrent ? el('span', { className: 'badge badge-transit' }, 'Active') : null,
              p.isSelf ? el('span', { className: 'badge badge-me', dataset: { role: 'me-badge' } }, 'Me') : null,
              p.relationship && p.relationship !== 'self' ? el('span', { className: 'badge' }, formatRelationship(p.relationship)) : null
            )
          ),
          el('div', { className: 'small muted tabular' },
            [formatIsoDateShort(p.date), p.place].filter(Boolean).join(' · ')
          ),
          el('div', { className: 'row-wrap' },
            el('span', { className: timeBadgeClass }, formatBirthTimeBadge(p.time)),
            dstInfo.dstAmbiguous
              ? el('span', {
                  className: 'badge place-status place-status-dst',
                  title: dstInfo.dstMessage,
                  dataset: { warning: 'dst' }
                }, 'DST boundary')
              : null
          ),
          el('label', { className: 'switch-row' },
            el('span', { className: 'small muted' }, p.isSelf ? 'Let my AI see my chart' : 'Let my AI see this person'),
            aiToggle
          ),
          el('div', { className: 'person-card-actions' },
            el('button', {
              type: 'button',
              className: 'btn btn-primary btn-sm',
              onClick: () => {
                setActivePersonId(p.id);
                navigate('/chart');
              }
            }, 'View Chart'),
            el('button', {
              type: 'button',
              className: 'btn btn-subtle btn-sm',
              dataset: { action: 'connect-person' },
              onClick: () => {
                setBondPair({ aId: connectTarget ? connectTarget.id : p.id, bId: connectTarget ? p.id : null });
                navigate('/connections');
              }
            }, connectLabel),
            el('button', {
              type: 'button',
              className: 'btn btn-subtle btn-sm',
              onClick: () => openBirthDrawer({
                initial: p,
                title: `Edit ${p.name}`,
                showRelationship: true,
                onSaved: () => renderPeopleView(container)
              })
            }, 'Edit'),
            // Offered until someone is Me, and after that on cards that don't say who the person is.
            !p.isSelf && !isSample(p) && (!hasMe || !p.relationship)
              ? el('button', {
                  type: 'button',
                  className: 'btn btn-subtle btn-sm',
                  dataset: { action: 'this-is-me' },
                  onClick: () => {
                    savePerson({ ...p, isSelf: true, relationship: 'self' }, { makeActive: false });
                    showToast(`${p.name} is marked as you.`);
                    renderPeopleView(container);
                  }
                }, 'This is me')
              : null,
            el('button', {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              dataset: { action: 'remove-person' },
              onClick: () => {
                const undo = deletePerson(p.id);
                renderPeopleView(container);
                if (undo) showToast(`Removed ${p.name}.`, 8000, { label: 'Undo', onPress: () => {
                  if (!undo()) return;
                  rerenderIfMounted();
                  // Removing switched their calendar address off for good.
                  if (getState().auth.authenticated) showToast(`${p.name} is back. If they had a private calendar address, make a new one on Now.`, 6000);
                }  });
              }
            }, 'Remove')
          )
        )
      );
    }
  }

  // Re-render only while this view is still on screen (a place search can outlast a navigation).
  const rerenderIfMounted = () => {
    if (container.isConnected && container.querySelector('[data-view="people"]')) renderPeopleView(container);
  };
  const placeBanner = buildPlaceCheckBanner(people, rerenderIfMounted);
  const dstBanner = buildDstWarningBanner(people, rerenderIfMounted);

  container.append(
    el('div', { className: 'stack-5', dataset: { view: 'people' } }, header, placeBanner, dstBanner, grid)
  );
  const unsub = subscribe(() => {
    if (!savedHost.isConnected) { unsub(); return; }
    drawSaved();
  });

  // `/people?import=1` (the Home hub's "Import CSV/JSON" link) opens the import modal once, and so does
  // `/people#import=…` with the people a link from openhumandesign.com carries. The URL goes back to
  // /people first, so a reload or re-render doesn't reopen it and no birth details stay in the address.
  const handoff = hashParam(window.location.hash, 'import');
  if (handoff || new URLSearchParams(window.location.search).get('import') === '1') {
    history.replaceState(history.state, '', '/people');
    openImportPeopleModal(() => renderPeopleView(container), handoff);
  }
}
