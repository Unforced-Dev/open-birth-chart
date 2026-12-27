/**
 * Compact inline birth-entry form with Open-Meteo / offline place autocomplete,
 * birth-time certainty toggle (Exact | Roughly | Unknown), optional name, and
 * "Save to People" checkbox. Used inline on Connections (Person B) and Team/Penta.
 *
 * Strict CSP: zero inline `[style]` attributes.
 */

import { el, clear, formatUtcOffset } from '../lib/dom.js';
import { searchPlaces, resolveOffsetLocal } from '../lib/places.js';
import { clearPlaceMatch } from '../views/entry.js';

let seq = 0;

export function buildQuickPersonForm({
  heading = 'Enter Person B',
  subtitle = 'Compare right away without leaving this page.',
  submitLabel = 'Compare charts',
  defaultName = '',
  fallbackName = 'Person B',
  defaultSave = true,
  showCancel = false,
  onCancel = null,
  onSubmit
} = {}) {
  const uid = `qpf-${++seq}`;
  let certainty = 'exact';
  let selectedPlace = null;
  let activeAbort = null;
  let searchTimer = null;

  const errorBox = el('div', { className: 'form-error hidden', role: 'alert' });

  const nameInput = el('input', {
    type: 'text',
    id: `${uid}-name`,
    className: 'input',
    placeholder: 'Optional name (e.g. Alex)',
    autocomplete: 'off',
    value: defaultName,
    dataset: { field: 'quick-name' }
  });

  const dateInput = el('input', {
    type: 'date',
    id: `${uid}-date`,
    className: 'input tabular',
    required: true,
    dataset: { field: 'quick-date' }
  });

  const exactTimeInput = el('input', {
    type: 'time',
    id: `${uid}-time`,
    className: 'input tabular',
    required: true,
    dataset: { field: 'quick-time' }
  });

  const winStartInput = el('input', {
    type: 'time',
    id: `${uid}-win-start`,
    className: 'input tabular',
    value: '06:00',
    dataset: { field: 'quick-win-start' }
  });

  const winEndInput = el('input', {
    type: 'time',
    id: `${uid}-win-end`,
    className: 'input tabular',
    value: '12:00',
    dataset: { field: 'quick-win-end' }
  });

  const placeInput = el('input', {
    type: 'text',
    id: `${uid}-place`,
    className: 'input',
    placeholder: 'City, region (e.g. Lisbon, Austin, Tokyo)',
    autocomplete: 'off',
    dataset: { field: 'quick-place' }
  });

  const placeList = el('div', {
    className: 'place-dropdown hidden',
    role: 'listbox',
    dataset: { role: 'quick-place-dropdown' }
  });

  const placeMeta = el('div', { className: 'field-hint tabular', dataset: { role: 'quick-place-meta' } },
    'Optional for Human Design; needed for Rising sign and houses.');

  const saveCheckbox = el('input', {
    type: 'checkbox',
    id: `${uid}-save`,
    checked: defaultSave,
    dataset: { field: 'quick-save' }
  });

  const certBtns = [
    { id: 'exact', label: 'Exact time' },
    { id: 'approximate', label: 'Roughly' },
    { id: 'unknown', label: 'Unknown' }
  ].map((opt) =>
    el('button', {
      type: 'button',
      className: `seg-btn${opt.id === certainty ? ' is-active' : ''}`,
      'aria-pressed': String(opt.id === certainty),
      dataset: { quickCertainty: opt.id },
      onClick: () => setCertainty(opt.id)
    }, opt.label)
  );

  const exactWrap = el('div', { className: 'field' },
    el('label', { className: 'field-label', for: `${uid}-time` }, 'Birth time (local)'),
    exactTimeInput
  );

  const approxWrap = el('div', { className: 'form-grid-2 hidden' },
    el('div', { className: 'field' },
      el('label', { className: 'field-label', for: `${uid}-win-start` }, 'Window start'),
      winStartInput
    ),
    el('div', { className: 'field' },
      el('label', { className: 'field-label', for: `${uid}-win-end` }, 'Window end'),
      winEndInput
    )
  );

  const unknownNote = el('p', { className: 'small muted hidden' },
    'No birth time needed — time-dependent facts are honestly omitted.');

  function setCertainty(next) {
    certainty = next;
    for (const b of certBtns) {
      const on = b.dataset.quickCertainty === next;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    }
    exactWrap.classList.toggle('hidden', next !== 'exact');
    exactTimeInput.required = next === 'exact';
    approxWrap.classList.toggle('hidden', next !== 'approximate');
    unknownNote.classList.toggle('hidden', next !== 'unknown');
    refreshOffset();
  }

  function currentTimeForTz() {
    if (certainty === 'exact' && exactTimeInput.value) return exactTimeInput.value;
    if (certainty === 'approximate' && winStartInput.value) return winStartInput.value;
    return '12:00';
  }

  function updatePlaceMeta() {
    if (!selectedPlace) {
      placeMeta.textContent = 'Optional for Human Design; needed for Rising sign and houses.';
      return;
    }
    const parts = [
      selectedPlace.iana || null,
      Number.isFinite(selectedPlace.utcOffset) ? formatUtcOffset(selectedPlace.utcOffset) : null,
      Number.isFinite(selectedPlace.lat) && Number.isFinite(selectedPlace.lon)
        ? `${selectedPlace.lat.toFixed(2)}°, ${selectedPlace.lon.toFixed(2)}°`
        : null
    ].filter(Boolean);
    placeMeta.textContent = parts.length ? `Resolved: ${parts.join(' · ')}` : selectedPlace.label;
  }

  function refreshOffset() {
    if (!selectedPlace?.iana || !dateInput.value) return;
    const res = resolveOffsetLocal(dateInput.value, currentTimeForTz(), selectedPlace.iana);
    if (res.utcOffset != null) {
      selectedPlace = { ...selectedPlace, utcOffset: res.utcOffset };
      updatePlaceMeta();
    }
  }

  function selectCandidate(c) {
    const resolved = c.iana && dateInput.value
      ? resolveOffsetLocal(dateInput.value, currentTimeForTz(), c.iana)
      : { utcOffset: c.utcOffset ?? null };
    selectedPlace = {
      label: c.label || c.name || '',
      lat: c.lat,
      lon: c.lon,
      iana: c.iana || null,
      utcOffset: resolved.utcOffset ?? c.utcOffset ?? null
    };
    placeInput.value = selectedPlace.label;
    placeList.classList.add('hidden');
    clear(placeList);
    updatePlaceMeta();
  }

  placeInput.addEventListener('input', () => {
    const q = placeInput.value.trim();
    selectedPlace = null;
    updatePlaceMeta();
    clearTimeout(searchTimer);
    if (q.length < 2) {
      placeList.classList.add('hidden');
      clear(placeList);
      return;
    }
    searchTimer = setTimeout(async () => {
      activeAbort?.abort?.();
      activeAbort = new AbortController();
      const hits = await searchPlaces(q, {
        date: dateInput.value || undefined,
        time: currentTimeForTz(),
        signal: activeAbort.signal
      });
      if (!placeInput.isConnected) return;
      clear(placeList);
      if (!hits.length) {
        placeList.classList.add('hidden');
        return;
      }
      for (const hit of hits.slice(0, 6)) {
        placeList.append(
          el('button', {
            type: 'button',
            role: 'option',
            className: 'place-option',
            onClick: () => selectCandidate(hit)
          },
            el('span', {}, hit.label || hit.name),
            hit.iana ? el('span', { className: 'small muted' }, hit.iana) : null
          )
        );
      }
      placeList.classList.remove('hidden');
    }, 180);
  });

  dateInput.addEventListener('change', refreshOffset);
  exactTimeInput.addEventListener('change', refreshOffset);
  winStartInput.addEventListener('change', refreshOffset);

  const form = el('form', {
    className: 'quick-person-form stack-3',
    dataset: { role: 'quick-person-form' },
    onSubmit: async (e) => {
      e.preventDefault();
      errorBox.classList.add('hidden');
      const date = dateInput.value.trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        errorBox.textContent = 'Enter a valid birth date (YYYY-MM-DD).';
        errorBox.classList.remove('hidden');
        return;
      }

      let time;
      if (certainty === 'exact') {
        const t = exactTimeInput.value.trim();
        if (!/^\d{2}:\d{2}$/.test(t)) {
          errorBox.textContent = 'Enter a local birth time, or choose Roughly / Unknown.';
          errorBox.classList.remove('hidden');
          return;
        }
        time = { certainty: 'exact', time: t };
      } else if (certainty === 'approximate') {
        const s = winStartInput.value.trim();
        const en = winEndInput.value.trim();
        if (!/^\d{2}:\d{2}$/.test(s) || !/^\d{2}:\d{2}$/.test(en)) {
          errorBox.textContent = 'Enter both start and end times for the birth window.';
          errorBox.classList.remove('hidden');
          return;
        }
        time = { certainty: 'approximate', window: { start: s, end: en } };
      } else {
        time = { certainty: 'unknown' };
      }

      const typedPlace = placeInput.value.trim();
      if (typedPlace && !selectedPlace) {
        const hits = await searchPlaces(typedPlace, { date, time: currentTimeForTz() });
        const exact = clearPlaceMatch(typedPlace, hits) || hits[0] || null;
        if (exact) selectCandidate(exact);
      }
      const zoneless = selectedPlace && !selectedPlace.iana && !Number.isFinite(selectedPlace.utcOffset);
      if ((typedPlace && !selectedPlace) || zoneless) {
        // Saving an unresolved place would compute the chart at UTC with no time zone.
        errorBox.textContent = zoneless
          ? 'No time zone for this place. Pick another match, or clear the field to use UTC.'
          : `Couldn't find "${typedPlace}". Pick a place from the list, or clear the field to use UTC.`;
        errorBox.classList.remove('hidden');
        return;
      }

      const person = {
        name: nameInput.value.trim() || fallbackName,
        date,
        time,
        place: selectedPlace?.label || typedPlace || null,
        lat: selectedPlace?.lat ?? null,
        lon: selectedPlace?.lon ?? null,
        iana: selectedPlace?.iana ?? null,
        utcOffset: selectedPlace?.utcOffset ?? null
      };

      onSubmit?.({ person, saveToPeople: saveCheckbox.checked });
    }
  },
    heading
      ? el('div', {},
          el('h2', { className: 'serif quick-form-title' }, heading),
          subtitle ? el('p', { className: 'small muted' }, subtitle) : null
        )
      : null,
    errorBox,
    el('div', { className: 'form-grid-2' },
      el('div', { className: 'field' },
        el('label', { className: 'field-label', for: `${uid}-name` }, 'Name (optional)'),
        nameInput
      ),
      el('div', { className: 'field' },
        el('label', { className: 'field-label', for: `${uid}-date` }, 'Birth date'),
        dateInput
      )
    ),
    el('div', { className: 'field' },
      el('span', { className: 'field-label' }, 'Birth time'),
      el('div', { className: 'segmented', role: 'group', 'aria-label': 'Birth time certainty' }, ...certBtns)
    ),
    exactWrap,
    approxWrap,
    unknownNote,
    el('div', { className: 'field' },
      el('label', { className: 'field-label', for: `${uid}-place` }, 'Birth place'),
      el('div', { className: 'place-wrap' }, placeInput, placeList),
      placeMeta
    ),
    el('label', { className: 'switch-row quick-save-row', for: `${uid}-save` },
      el('span', { className: 'small' }, 'Save to Saved People'),
      saveCheckbox
    ),
    el('div', { className: 'row-wrap' },
      el('button', { type: 'submit', className: 'btn btn-primary btn-sm', dataset: { action: 'quick-person-submit' } }, submitLabel),
      showCancel
        ? el('button', {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            onClick: () => onCancel?.()
          }, 'Cancel')
        : null
    )
  );

  return form;
}
