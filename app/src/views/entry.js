/**
 * Birth Entry View (`/` or single-system route when no active chart, plus reusable
 * "Enter / edit birth" drawer).
 *
 * Calm, honest defaults:
 * - Never prefills a fake birth date or birth time
 * - No system question: from `/` a birth opens All Systems, five plates with one plain line each
 * - Quiet "Try a sample ▸" disclosure (1-click sample loading once opened)
 * - Three birth-time certainties: Exact | Approximate window | Unknown
 * - Place autocomplete showing resolved coordinates & historical UTC offset
 */

import { el, appendChildren, clear, formatUtcOffset, formatIsoDateShort, showToast } from '../lib/dom.js';
import { searchPlaces, resolveOffsetLocal } from '../lib/places.js';
import {
  SAMPLE_CHARTS,
  savePerson,
  setPinnedNow,
  getLastSystem,
  getLivePeople,
  getActivePerson,
  setActivePersonId
} from '../lib/store.js';
import { systemBySlug, defaultSystemForHost } from '../lib/systems.js';
import { navigate } from '../lib/router.js';
import { buildEnvelope, parseDate } from '@natal/contract';

// A synthetic birth used only to warm the chart engine; it is never shown, saved or sent.
const WARMUP_PERSON = Object.freeze({
  name: 'warm-up',
  date: '1970-01-01',
  time: { certainty: 'exact', time: '12:00' },
  iana: 'UTC',
  lat: 0,
  lon: 0
});
let engineWarm = false;

/**
 * While the visitor reads the entry page, compute one throwaway chart once, so the engine's code is
 * compiled before their own submit and the chart paints fast (cold compile is ~3× slower).
 */
function warmEngineWhenIdle() {
  if (engineWarm) return;
  engineWarm = true;
  const run = () => {
    try {
      // A profile runs all five systems and the short timing scan, as All Systems does.
      buildEnvelope({ kind: 'profile', person: WARMUP_PERSON, now: new Date(), detail: 'standard' });
    } catch {}
  };
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run);
  else setTimeout(run, 300);
}

export const ENTRY_HEADING = 'One birthday. Your chart in five systems.';

const WINDOW_PRESETS = Object.freeze([
  { label: 'Morning (06–12)', start: '06:00', end: '12:00' },
  { label: 'Afternoon (12–18)', start: '12:00', end: '18:00' },
  { label: 'Evening (18–24)', start: '18:00', end: '23:59' },
  { label: 'Night (00–06)', start: '00:00', end: '06:00' }
]);

// One rule for "the place clearly means this town", shared with the import and People checks.
export { clearPlaceMatch } from '../lib/place-check.js';
import { clearPlaceMatch } from '../lib/place-check.js';

/**
 * Reusable birth form builder (used by EntryView and modal "Enter / edit birth").
 */
export function buildBirthForm({
  initial = null,
  submitLabel = 'View chart',
  showRelationship = false,
  onSubmit
} = {}) {
  let certainty = initial?.time?.certainty || 'exact';
  let selectedPlace = initial?.place || initial?.lat != null
    ? {
        label: initial.place || '',
        lat: initial.lat ?? null,
        lon: initial.lon ?? null,
        iana: initial.iana ?? null,
        utcOffset: initial.utcOffset ?? null,
        ambiguous: false
      }
    : null;
  let manualOpen = false;
  // The person typed coordinates/offset by hand; keep them when the place text changes. A saved
  // offset with no zone and no coordinates came from the offset field, so it counts too. With
  // coordinates it may be an old imported place, so it is cleared: a stale zone carried onto a
  // new birthplace is worse than retyping an offset.
  let manualDirty = Boolean(initial && !initial.iana && initial.utcOffset != null && initial.lat == null);
  let noPlaceMatch = false; // the last finished search for the typed place found nothing
  let activeAbort = null;

  const form = el('form', { className: 'entry-form', dataset: { role: 'birth-form' } });
  const errorBox = el('div', { className: 'form-error hidden', role: 'alert' });

  const nameInput = el('input', {
    type: 'text',
    id: 'bf-name',
    className: 'input',
    placeholder: 'e.g. Maya',
    autocomplete: 'off',
    value: initial?.name || ''
  });

  // Never prefill a fake birth date
  const dateInput = el('input', {
    type: 'date',
    id: 'bf-date',
    className: 'input tabular',
    required: true,
    value: initial?.date || ''
  });

  const exactBtn = el('button', {
    type: 'button',
    className: 'seg-btn',
    dataset: { certainty: 'exact' },
    onClick: () => setCertainty('exact')
  }, 'I know the time');
  const approxBtn = el('button', {
    type: 'button',
    className: 'seg-btn',
    dataset: { certainty: 'approximate' },
    onClick: () => setCertainty('approximate')
  }, 'Roughly');
  const unknownBtn = el('button', {
    type: 'button',
    className: 'seg-btn',
    dataset: { certainty: 'unknown' },
    onClick: () => setCertainty('unknown')
  }, "I don't know");

  const certaintyGroup = el('div', {
    className: 'segmented',
    role: 'group',
    'aria-label': 'Birth time certainty'
  }, exactBtn, approxBtn, unknownBtn);

  // Never prefill a fake exact birth time
  const exactTimeInput = el('input', {
    type: 'time',
    id: 'bf-time',
    className: 'input tabular',
    required: certainty === 'exact',
    value: initial?.time?.certainty === 'exact' ? initial.time.time : ''
  });
  const exactWrap = el('div', { className: 'field' },
    el('label', { className: 'field-label', for: 'bf-time' }, 'Birth time (local)'),
    exactTimeInput
  );

  const winStartInput = el('input', {
    type: 'time',
    id: 'bf-win-start',
    className: 'input tabular',
    value: initial?.time?.certainty === 'approximate' ? initial.time.window.start : ''
  });
  const winEndInput = el('input', {
    type: 'time',
    id: 'bf-win-end',
    className: 'input tabular',
    value: initial?.time?.certainty === 'approximate' ? initial.time.window.end : ''
  });

  const presetsRow = el('div', { className: 'window-presets' },
    ...WINDOW_PRESETS.map((p) => el('button', {
      type: 'button',
      className: 'btn btn-subtle btn-sm',
      onClick: () => {
        winStartInput.value = p.start;
        winEndInput.value = p.end;
        refreshPlaceOffset(); // setting .value fires no change event; the offset follows the window start
      }
    }, p.label))
  );

  const approxWrap = el('div', { className: 'stack-2' },
    presetsRow,
    el('div', { className: 'form-grid-2' },
      el('div', { className: 'field' },
        el('label', { className: 'field-label', for: 'bf-win-start' }, 'Window start'),
        winStartInput
      ),
      el('div', { className: 'field' },
        el('label', { className: 'field-label', for: 'bf-win-end' }, 'Window end'),
        winEndInput
      )
    ),
    el('p', { className: 'field-hint' }, 'Facts that change across this window are marked dashed; everything stable stays solid.')
  );

  const unknownWrap = el('div', { className: 'card-uncertain small' },
    'Noon is never used as a guess. Rising sign, houses, Places lines, and time-sensitive placements will be honestly omitted or shown as candidates.'
  );

  function setCertainty(next) {
    certainty = next;
    exactBtn.classList.toggle('is-active', next === 'exact');
    approxBtn.classList.toggle('is-active', next === 'approximate');
    unknownBtn.classList.toggle('is-active', next === 'unknown');
    exactWrap.classList.toggle('hidden', next !== 'exact');
    approxWrap.classList.toggle('hidden', next !== 'approximate');
    unknownWrap.classList.toggle('hidden', next !== 'unknown');
    exactTimeInput.required = next === 'exact';
    refreshPlaceOffset();
  }

  // Birth place search + transparent coordinates/timezone readout
  const placeInput = el('input', {
    type: 'text',
    id: 'bf-place',
    className: 'input',
    placeholder: 'City, country',
    autocomplete: 'off',
    value: initial?.place || ''
  });
  const dropdown = el('div', { className: 'place-dropdown hidden', role: 'listbox' });
  const placeMeta = el('div', { className: 'place-meta', dataset: { role: 'place-meta' } });

  const latInput = el('input', {
    type: 'number',
    step: '0.0001',
    id: 'bf-lat',
    className: 'input tabular',
    placeholder: 'e.g. 40.7128',
    value: initial?.lat != null ? String(initial.lat) : ''
  });
  const lonInput = el('input', {
    type: 'number',
    step: '0.0001',
    id: 'bf-lon',
    className: 'input tabular',
    placeholder: 'e.g. -74.0060',
    value: initial?.lon != null ? String(initial.lon) : ''
  });
  const tzInput = el('input', {
    type: 'number',
    step: '0.25',
    id: 'bf-tz',
    className: 'input tabular',
    placeholder: 'e.g. -5 or 5.5',
    value: initial?.utcOffset != null ? String(initial.utcOffset) : ''
  });
  const ianaInput = el('input', {
    type: 'text',
    id: 'bf-iana',
    className: 'input mono',
    placeholder: 'e.g. America/New_York',
    value: initial?.iana || ''
  });
  for (const input of [latInput, lonInput, tzInput, ianaInput]) {
    input.addEventListener('input', () => { manualDirty = true; });
  }

  function openManual() {
    manualOpen = true;
    manualWrap.classList.remove('hidden');
  }

  const manualWrap = el('div', { className: 'card-sunken stack-3 hidden' },
    el('div', { className: 'form-grid-2' },
      el('div', { className: 'field' },
        el('label', { className: 'field-label', for: 'bf-lat' }, 'Latitude'),
        latInput
      ),
      el('div', { className: 'field' },
        el('label', { className: 'field-label', for: 'bf-lon' }, 'Longitude'),
        lonInput
      )
    ),
    el('div', { className: 'form-grid-2' },
      el('div', { className: 'field' },
        el('label', { className: 'field-label', for: 'bf-tz' }, 'UTC offset (hours)'),
        tzInput
      ),
      el('div', { className: 'field' },
        el('label', { className: 'field-label', for: 'bf-iana' }, 'IANA timezone'),
        ianaInput
      )
    )
  );

  const manualToggleLabel = () => (manualOpen ? 'Hide coordinates and UTC offset' : 'Enter coordinates or UTC offset');

  function renderPlaceMeta() {
    clear(placeMeta);
    if (selectedPlace && (selectedPlace.iana || selectedPlace.lat != null)) {
      const coords = selectedPlace.lat != null && selectedPlace.lon != null
        ? `${Number(selectedPlace.lat).toFixed(2)}°, ${Number(selectedPlace.lon).toFixed(2)}°`
        : null;
      const offsetTxt = selectedPlace.utcOffset != null ? formatUtcOffset(selectedPlace.utcOffset) : null;
      const zoneTxt = selectedPlace.iana ? `(${selectedPlace.iana})` : '';
      placeMeta.append(
        el('span', { className: 'tz-chip tabular', dataset: { role: 'tz-chip' } },
          [offsetTxt, zoneTxt, coords].filter(Boolean).join(' · ')
        )
      );
      if (selectedPlace.ambiguous) {
        placeMeta.append(el('span', { className: 'badge badge-uncertain' }, 'DST overlap/gap'));
      }
    } else if (noPlaceMatch) {
      placeMeta.append(el('span', { className: 'place-status', role: 'status', dataset: { role: 'place-no-match' } },
        'No matching place found — try just the city name, or click "Enter coordinates or UTC offset" below.'));
    } else {
      placeMeta.append(el('span', {}, certainty === 'unknown'
        ? 'Optional when birth time is unknown; needed for Rising, houses, and Astrocartography.'
        : 'Needed to resolve your birth timezone (and for Rising, houses, and Astrocartography).'));
    }
    placeMeta.append(
      el('button', {
        type: 'button',
        className: 'btn-link',
        'aria-expanded': String(manualOpen),
        dataset: { action: 'toggle-coordinates' },
        onClick: (e) => {
          manualOpen = !manualOpen;
          manualWrap.classList.toggle('hidden', !manualOpen);
          // Updated in place, not redrawn, so the button keeps focus.
          e.currentTarget.textContent = manualToggleLabel();
          e.currentTarget.setAttribute('aria-expanded', String(manualOpen));
        }
      }, manualToggleLabel())
    );
  }

  function refreshPlaceOffset() {
    if (!selectedPlace?.iana) {
      renderPlaceMeta();
      return;
    }
    const hhmm = certainty === 'exact' ? exactTimeInput.value : (certainty === 'approximate' ? winStartInput.value : '12:00');
    const resolved = resolveOffsetLocal(dateInput.value, hhmm, selectedPlace.iana);
    if (resolved.utcOffset != null) {
      selectedPlace = { ...selectedPlace, utcOffset: resolved.utcOffset };
      tzInput.value = String(resolved.utcOffset);
    }
    renderPlaceMeta();
  }

  dateInput.addEventListener('change', refreshPlaceOffset);
  exactTimeInput.addEventListener('change', refreshPlaceOffset);
  winStartInput.addEventListener('change', refreshPlaceOffset);

  let searchTimer = null;
  let searchPending = false; // typed text not yet answered by a search
  let enterPending = false;  // Enter pressed while that search was still running
  let activeIndex = -1;

  function placeOptions() {
    return [...dropdown.querySelectorAll('.place-option')];
  }

  function closeDropdown() {
    dropdown.classList.add('hidden');
    activeIndex = -1;
    placeInput.removeAttribute('aria-activedescendant');
    placeInput.setAttribute('aria-expanded', 'false');
  }

  function setActiveOption(index) {
    const options = placeOptions();
    if (!options.length) return;
    activeIndex = (index + options.length) % options.length;
    options.forEach((o, i) => {
      o.classList.toggle('is-active', i === activeIndex);
      o.setAttribute('aria-selected', i === activeIndex ? 'true' : 'false');
    });
    placeInput.setAttribute('aria-activedescendant', options[activeIndex].id);
    options[activeIndex].scrollIntoView({ block: 'nearest' });
  }

  function choosePlace(c) {
    selectedPlace = c;
    noPlaceMatch = false;
    manualDirty = false;
    // A pick ends any search still in flight, so its late answer cannot reopen the list.
    clearTimeout(searchTimer);
    if (activeAbort) activeAbort.abort();
    activeAbort = null;
    searchPending = false;
    enterPending = false;
    placeInput.value = c.label;
    latInput.value = c.lat != null ? String(c.lat) : '';
    lonInput.value = c.lon != null ? String(c.lon) : '';
    ianaInput.value = c.iana || '';
    tzInput.value = c.utcOffset != null ? String(c.utcOffset) : '';
    closeDropdown();
    renderPlaceMeta();
  }

  function showCandidates(candidates) {
    clear(dropdown);
    activeIndex = -1;
    candidates.forEach((c, i) => {
      const sub = [
        c.utcOffset != null ? formatUtcOffset(c.utcOffset) : null,
        c.iana || null,
        c.lat != null ? `${Number(c.lat).toFixed(2)}°, ${Number(c.lon).toFixed(2)}°` : null
      ].filter(Boolean).join(' · ');
      dropdown.append(
        el('button', {
          type: 'button',
          id: `bf-place-opt-${i}`,
          className: 'place-option',
          role: 'option',
          'aria-selected': 'false',
          tabindex: '-1',
          onClick: () => choosePlace(c)
        },
          el('strong', {}, c.label),
          el('span', { className: 'small muted tabular' }, sub)
        )
      );
    });
    dropdown.classList.remove('hidden');
    placeInput.setAttribute('aria-expanded', 'true');
  }

  placeInput.setAttribute('role', 'combobox');
  placeInput.setAttribute('aria-autocomplete', 'list');
  placeInput.setAttribute('aria-expanded', 'false');
  placeInput.setAttribute('aria-controls', 'bf-place-list');
  dropdown.id = 'bf-place-list';

  // Keyboard: arrows move through the suggestions, Enter takes the highlighted (or first) one
  // instead of submitting unresolved text, Escape closes the list.
  placeInput.addEventListener('keydown', (e) => {
    const open = !dropdown.classList.contains('hidden') && placeOptions().length > 0;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!open) return;
      e.preventDefault();
      setActiveOption(activeIndex + (e.key === 'ArrowDown' ? 1 : -1) + (activeIndex < 0 && e.key === 'ArrowUp' ? 1 : 0));
    } else if (e.key === 'Enter') {
      if (searchPending) {
        // The list on screen answers older text; wait for this text's results.
        e.preventDefault();
        enterPending = true;
      } else if (open) {
        e.preventDefault();
        placeOptions()[activeIndex >= 0 ? activeIndex : 0].click();
      }
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      closeDropdown();
    }
  });

  placeInput.addEventListener('input', () => {
    const q = placeInput.value.trim();
    enterPending = false;
    noPlaceMatch = false;
    // New place text: the old place's zone and coordinates no longer apply (editing Ingrid in
    // Tromsø must never carry Norway's offset onto a new birthplace). Hand-typed values stay.
    selectedPlace = null;
    if (!manualDirty) {
      latInput.value = '';
      lonInput.value = '';
      ianaInput.value = '';
      tzInput.value = '';
    }
    renderPlaceMeta();
    if (!q) {
      searchPending = false;
      clearTimeout(searchTimer);
      if (activeAbort) activeAbort.abort();
      activeAbort = null;
      closeDropdown();
      return;
    }
    searchPending = true;
    closeDropdown(); // the old suggestions no longer match what is typed
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      if (activeAbort) activeAbort.abort();
      if (q.length >= 2) {
        clear(dropdown);
        dropdown.append(el('div', { className: 'place-status', role: 'status', dataset: { role: 'place-searching' } }, 'Searching places…'));
        dropdown.classList.remove('hidden');
      }
      const abort = new AbortController();
      activeAbort = abort;
      const hhmm = certainty === 'exact' ? exactTimeInput.value : '12:00';
      const candidates = await searchPlaces(q, {
        date: dateInput.value,
        time: hhmm,
        signal: abort.signal
      });
      if (abort !== activeAbort) return; // a newer keystroke owns the list
      searchPending = false;
      clear(dropdown);
      activeIndex = -1;
      if (!candidates.length) {
        closeDropdown();
        if (q.length >= 2) {
          noPlaceMatch = true;
          renderPlaceMeta();
        }
        // Enter was held for this search and nothing matched: submit as the person asked.
        if (enterPending) {
          enterPending = false;
          form.requestSubmit();
        }
        return;
      }
      showCandidates(candidates);
      if (enterPending) {
        enterPending = false;
        choosePlace(candidates[0]);
      }
    }, 140);
  });

  const relSelect = el('select', { id: 'bf-rel', className: 'select' },
    el('option', { value: '' }, 'Not specified'),
    el('option', { value: 'self', selected: initial?.isSelf === true && (!initial.relationship || initial.relationship === 'self') }, 'Me'),
    el('option', { value: 'romantic', selected: initial?.relationship === 'romantic' }, 'Romantic'),
    el('option', { value: 'friend', selected: initial?.relationship === 'friend' }, 'Friend'),
    el('option', { value: 'family', selected: initial?.relationship === 'family' }, 'Family'),
    el('option', { value: 'cofounder', selected: initial?.relationship === 'cofounder' }, 'Co-founder')
  );

  const submitBtn = el('button', {
    type: 'submit',
    className: 'btn btn-primary',
    dataset: { action: 'submit-birth' }
  }, submitLabel);

  let submitting = false;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submitting) return; // a second click waits for the first submit's place lookup
    submitting = true;
    submitBtn.disabled = true;
    try {
      await submitBirth();
    } finally {
      submitting = false;
      submitBtn.disabled = false;
    }
  });

  async function submitBirth() {
    errorBox.classList.add('hidden');
    const date = dateInput.value.trim();
    try {
      parseDate(date); // refuses a wrong shape and a day that never was, such as 1990-02-31
    } catch {
      errorBox.textContent = 'Enter a valid birth date (YYYY-MM-DD).';
      errorBox.classList.remove('hidden');
      return;
    }

    let time;
    if (certainty === 'exact') {
      const t = exactTimeInput.value.trim();
      if (!/^\d{2}:\d{2}$/.test(t)) {
        errorBox.textContent = 'Enter a birth time (HH:MM) or choose "Roughly" or "I don\'t know".';
        errorBox.classList.remove('hidden');
        return;
      }
      time = { certainty: 'exact', time: t };
    } else if (certainty === 'approximate') {
      const start = winStartInput.value.trim();
      const end = winEndInput.value.trim();
      if (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end) || start === end) {
        errorBox.textContent = 'Enter a start and end time for the approximate window.';
        errorBox.classList.remove('hidden');
        return;
      }
      time = { certainty: 'approximate', window: { start, end } };
    } else {
      time = { certainty: 'unknown' };
    }

    const zoneKnown = () =>
      Boolean(ianaInput.value.trim() || selectedPlace?.iana) ||
      (tzInput.value.trim() !== '' && Number.isFinite(Number(tzInput.value))) ||
      Number.isFinite(selectedPlace?.utcOffset);
    if (certainty !== 'unknown' && !zoneKnown()) {
      // Never let a timed birth fall through to UTC+0: resolve the typed place once, or ask.
      const typed = placeInput.value.trim();
      if (typed.length >= 2) {
        const asked = certainty;
        const hhmm = certainty === 'exact' ? time.time : time.window.start;
        const found = await searchPlaces(typed, { date, time: hhmm });
        // The place text changed during the lookup: the person is still typing, so let them pick.
        if (placeInput.value.trim() !== typed) return;
        // Date or time changed meanwhile: never save details the person didn't confirm.
        const timeNow = certainty === 'exact' ? exactTimeInput.value : certainty === 'approximate' ? winStartInput.value : null;
        const endNow = certainty === 'approximate' ? winEndInput.value : null;
        if (certainty !== asked || dateInput.value.trim() !== date || timeNow !== hhmm ||
            (asked === 'approximate' && endNow !== time.window.end)) {
          errorBox.textContent = 'Birth details changed while the place was looked up. Press the button again to continue.';
          errorBox.classList.remove('hidden');
          return;
        }
        // A place with no zone can't convert the time either; treat it as no match.
        const zoned = found.filter((c) => c.iana || Number.isFinite(c.utcOffset));
        const match = clearPlaceMatch(typed, zoned);
        if (match) {
          choosePlace(match);
        } else if (!zoned.length) {
          noPlaceMatch = true;
          renderPlaceMeta();
        } else {
          showCandidates(zoned); // several candidates: the person picks one
        }
      }
      if (!zoneKnown()) {
        errorBox.textContent = "Select your birth place from the suggestions, or use 'Enter coordinates or UTC offset', so your local birth time converts accurately.";
        errorBox.classList.remove('hidden');
        if (noPlaceMatch || typed.length < 2) {
          openManual();
          renderPlaceMeta();
        }
        return;
      }
    }

    const latVal = latInput.value.trim() !== '' ? Number(latInput.value) : selectedPlace?.lat ?? null;
    const lonVal = lonInput.value.trim() !== '' ? Number(lonInput.value) : selectedPlace?.lon ?? null;
    const ianaVal = ianaInput.value.trim() || selectedPlace?.iana || null;
    let tzVal = tzInput.value.trim() !== '' ? Number(tzInput.value) : selectedPlace?.utcOffset ?? null;
    if (tzVal === null && ianaVal) {
      const resolved = resolveOffsetLocal(date, certainty === 'exact' ? time.time : '12:00', ianaVal);
      tzVal = resolved.utcOffset;
    }

    const payload = {
      id: initial?.id,
      name: nameInput.value.trim() || 'My Chart',
      date,
      time,
      place: placeInput.value.trim() || selectedPlace?.label || null,
      lat: Number.isFinite(latVal) ? latVal : null,
      lon: Number.isFinite(lonVal) ? lonVal : null,
      iana: ianaVal,
      utcOffset: Number.isFinite(tzVal) ? tzVal : null,
      relationship: showRelationship ? (relSelect.value || null) : (initial?.relationship || null),
      // "Me" in the dropdown sets isSelf; an existing Me keeps it unless the dropdown was changed.
      isSelf: showRelationship
        ? relSelect.value === 'self' || (initial?.isSelf === true && relSelect.value === (initial?.relationship || ''))
        : initial?.isSelf
    };

    try {
      onSubmit(payload);
    } catch (err) {
      errorBox.textContent = err?.message || 'Please check the birth details and try again.';
      errorBox.classList.remove('hidden');
    }
  }

  appendChildren(form, [
    errorBox,
    el('div', { className: 'form-grid-2' },
      el('div', { className: 'field' },
        el('label', { className: 'field-label', for: 'bf-date' }, 'Birth date'),
        dateInput
      ),
      el('div', { className: 'field' },
        el('label', { className: 'field-label', for: 'bf-name' }, 'Name (optional)'),
        nameInput
      )
    ),
    el('div', { className: 'field' },
      el('span', { className: 'field-label' }, 'Birth time'),
      certaintyGroup,
      exactWrap,
      approxWrap,
      unknownWrap
    ),
    el('div', { className: 'field' },
      el('label', { className: 'field-label', for: 'bf-place' }, 'Birth place'),
      el('div', { className: 'place-wrap' }, placeInput, dropdown),
      placeMeta,
      manualWrap
    ),
    showRelationship
      ? el('div', { className: 'field' },
          el('label', { className: 'field-label', for: 'bf-rel' }, 'Relationship'),
          relSelect
        )
      : null,
    el('div', { className: 'entry-submit-row' }, submitBtn)
  ]);

  setCertainty(certainty);
  renderPlaceMeta();
  return form;
}

/**
 * Render the standalone calm Birth Entry View (`/` or direct system route with no saved birth).
 */
export function renderEntryView(container, { targetSystem = null, home = false } = {}) {
  clear(container);
  const activePerson = home ? getActivePerson() : null;

  const sysMeta = targetSystem ? systemBySlug(targetSystem) : null;
  const destinationPath = (sysMeta || systemBySlug(defaultSystemForHost())).path;
  const headingText = sysMeta ? sysMeta.entryTitle : (activePerson ? 'Home' : ENTRY_HEADING);

  const formCard = el('section', { className: 'card entry-card' },
    buildBirthForm({
      submitLabel: 'View chart',
      onSubmit: (payload) => {
        setPinnedNow(null);
        // The first real chart is Me; a chart added from Home later never takes Me from someone else.
        const hasRealPeople = getLivePeople().some((p) => !String(p.id).startsWith('sample-'));
        savePerson(hasRealPeople ? payload : { ...payload, isSelf: true }, { makeActive: true });
        navigate(destinationPath);
      }
    })
  );

  // One quiet disclosure replacing the 3 loud sample cards (1-click load once opened)
  const samples = el('details', {
    className: 'sample-disclosure',
    dataset: { role: 'sample-disclosure' }
  },
    el('summary', { className: 'sample-disclosure-summary' }, 'Try a sample'),
    el('div', { className: 'sample-disclosure-list' },
      ...SAMPLE_CHARTS.map((sample) => el('button', {
        type: 'button',
        className: 'sample-row-btn',
        dataset: { sampleId: sample.id },
        onClick: () => {
          setPinnedNow(sample.demoNow || null);
          savePerson(sample.person, { makeActive: true });
          showToast(`Loaded sample: ${sample.person.name}`);
          navigate(destinationPath);
        }
      },
        el('span', { className: 'sample-row-title' }, sample.person.name),
        el('span', { className: 'sample-row-sub tabular' }, sample.subtitle)
      ))
    )
  );

  // Home: one click back to the chart you were on.
  const continueCard = activePerson
    ? el('a', {
        href: `/${getLastSystem()}`,
        className: 'card home-continue',
        dataset: { role: 'home-continue', personId: activePerson.id || '' }
      },
        el('span', { className: 'kicker' }, 'Continue'),
        el('span', { className: 'home-continue-name' }, activePerson.name || 'Your chart'),
        el('span', { className: 'small muted tabular' },
          [activePerson.date ? formatIsoDateShort(activePerson.date) : null, activePerson.place].filter(Boolean).join(' · ')),
        el('span', { className: 'home-continue-go', 'aria-hidden': 'true' }, '→')
      )
    : null;

  // Compact quick-pick chips for saved charts (Home and /?new=1)
  const livePeople = getLivePeople().filter((p) => !activePerson || p.id !== activePerson.id);
  const savedQuickPick = livePeople.length
    ? el('div', { className: 'saved-people-bar', dataset: { role: 'saved-people-quickpick' } },
        el('div', { className: 'saved-people-label' }, activePerson ? 'Switch to' : 'Saved charts'),
        el('div', { className: 'saved-people-chips' },
          ...livePeople.slice(0, 8).map((p) => el('button', {
            type: 'button',
            className: 'person-chip',
            dataset: { quickPersonId: p.id },
            onClick: () => {
              setActivePersonId(p.id);
              navigate(destinationPath);
            }
          }, p.name || 'Unnamed'))
        )
      )
    : null;

  const moreLinks = home
    ? el('p', { className: 'home-links small', dataset: { role: 'home-links' } },
        el('a', { href: '/people?import=1', dataset: { link: 'import' } }, 'Import CSV/JSON'),
        el('span', { className: 'optin-sep', 'aria-hidden': 'true' }, '·'),
        el('a', { href: '/connect-ai', dataset: { link: 'connect-ai' } }, 'Connect AI'),
        el('span', { className: 'optin-sep', 'aria-hidden': 'true' }, '·'),
        el('a', { href: '/people' }, 'All people')
      )
    : null;

  const page = el('div', {
    className: `entry-layout${home ? ' is-home' : ''}`,
    dataset: { view: 'entry', home: home ? '1' : null, targetSystem: targetSystem || '' }
  },
    el('header', { className: 'entry-intro' },
      el('h1', { className: 'entry-title' }, headingText),
      el('p', { className: 'entry-subline' }, 'Computed locally in your browser. No account required.')
    ),
    continueCard,
    savedQuickPick,
    activePerson ? el('h2', { className: 'home-new-title' }, 'Enter a new chart') : null,
    formCard,
    moreLinks,
    samples
  );

  container.append(page);
  warmEngineWhenIdle();
}

/**
 * Open a modal drawer to enter another birth or edit the active person.
 */
export function openBirthDrawer({ initial = null, title = 'Enter another birth', showRelationship = true, onSaved } = {}) {
  const backdrop = el('div', {
    className: 'modal-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': title,
    dataset: { modal: 'birth-entry' }
  });
  const panel = el('div', { className: 'modal-panel' });
  const closeBtn = el('button', { type: 'button', className: 'btn btn-ghost btn-sm', onClick: close }, 'Close');

  const form = buildBirthForm({
    initial,
    submitLabel: initial ? 'Save changes' : 'View chart',
    showRelationship,
    onSubmit: (payload) => {
      const saved = savePerson(payload, { makeActive: true });
      close();
      if (onSaved) onSaved(saved);
      else navigate(`/${getLastSystem()}`);
    }
  });

  panel.append(
    el('div', { className: 'sheet-head' },
      el('h2', { className: 'sheet-title' }, title),
      closeBtn
    ),
    el('div', { className: 'sheet-body' }, form)
  );
  backdrop.append(panel);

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
  return { close };
}
