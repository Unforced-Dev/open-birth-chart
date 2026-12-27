/**
 * Astrocartography (Places) Interactive Single-System View Adapter.
 *
 * Features:
 * - Native light/dark SVG map with generous hit overlays (`@natal/plates/places`)
 * - Offline Natural Earth 1:110m region summaries (`summarizeHorizonRegions`) — 0 "Horizon curve" cells!
 * - CSP-safe viewBox-only Pan & Zoom (`places-panzoom.js`) — 0 inline [style] attributes
 * - Bidirectional hover dimming/lighting + viewport-clamped tooltips (`tooltip.js`)
 * - Unified Slide-In Detail Panel (`registerScope('places', ...)`) with Back stack & SVG pin sync
 * - Unzoomed full-plate Save PNG, `refreshTheme()`, and clean `destroy()`
 */

import '../../styles/places-genekeys.css';
import '../../lib/details/places-details.js';

import {
  renderPlacesPlate,
  summarizeHorizonRegions,
  crossingId
} from '@natal/plates/places';
import { BODY_NAME, KM_PER_DEG, distanceToLineKm, nearestLinesForPlace } from '@natal/contract';
import { el, clear, mountSvg } from '../../lib/dom.js';
import { bodyWord } from '../../lib/human.js';
import { searchPlaces, addPinnedCity, PINNED_CITY_CAP } from '../../lib/places.js';
import {
  registerScope,
  unregisterScope,
  refreshDetail,
  closeDetail,
  isOpen as isDetailOpen,
  getDetailStack
} from '../../lib/detail-panel.js';
import { getPinnedCities, setPinnedCities, unsavedChartPinKey } from '../../lib/store.js';
import { renderStartHereCard, buildPlacesSteps } from '../../lib/start-here.js';
import { showTooltip, moveTooltip, hideTooltip } from '../../lib/tooltip.js';
import { attachPlacesPanZoom } from '../../components/places-panzoom.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const cssEsc = (s) => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
  ? CSS.escape(String(s))
  : String(s).replace(/["\\]/g, '\\$&'));

const PLACES_PLANETS = Object.freeze([
  { value: '', label: 'All bodies' },
  { value: 'sun', label: 'Sun' },
  { value: 'moon', label: 'Moon' },
  { value: 'mercury', label: 'Mercury' },
  { value: 'venus', label: 'Venus' },
  { value: 'mars', label: 'Mars' },
  { value: 'jupiter', label: 'Jupiter' },
  { value: 'saturn', label: 'Saturn' },
  { value: 'uranus', label: 'Uranus' },
  { value: 'neptune', label: 'Neptune' },
  { value: 'pluto', label: 'Pluto' }
]);

const PLACES_ANGLES = Object.freeze([
  { value: '', label: 'All angles' },
  { value: 'asc', label: 'AC (Rising)' },
  { value: 'mc', label: 'MC (Midheaven)' },
  { value: 'dsc', label: 'DC (Setting)' },
  { value: 'ic', label: 'IC (Imum Coeli)' }
]);

const ANGLE_LABEL = Object.freeze({
  asc: 'AC',
  mc: 'MC',
  dsc: 'DC',
  ic: 'IC'
});

const ANGLE_NAME = Object.freeze({
  asc: 'Rising horizon',
  mc: 'Culminating meridian',
  dsc: 'Setting horizon',
  ic: 'Lower meridian'
});

function placesPlateWidth() {
  return typeof window !== 'undefined' && window.innerWidth >= 700 ? 1000 : undefined;
}

function formatLongitude(lon) {
  if (typeof lon !== 'number' || !Number.isFinite(lon)) return '—';
  const norm = ((lon + 540) % 360) - 180;
  return `${Math.abs(norm).toFixed(1)}° ${norm >= 0 ? 'E' : 'W'}`;
}

function formatLatitude(lat) {
  if (typeof lat !== 'number' || !Number.isFinite(lat)) return '—';
  return `${Math.abs(lat).toFixed(1)}° ${lat >= 0 ? 'N' : 'S'}`;
}

function birthDistanceKm(fact, geoLine, birth) {
  if (birth && Number.isFinite(birth.lat) && Number.isFinite(birth.lon)) {
    const km = distanceToLineKm(fact, geoLine, birth.lat, birth.lon);
    if (Number.isFinite(km)) return Math.round(km);
  }
  return Number.isFinite(fact?.value?.distanceDeg)
    ? Math.round(fact.value.distanceDeg * KM_PER_DEG)
    : null;
}

function computeNearbyLinesLocal(placesEnv, lat, lon, maxKm = 300) {
  const { within, nearest } = nearestLinesForPlace(
    lat,
    lon,
    placesEnv.data?.geometry?.lines || [],
    {
      facts: placesEnv.data?.facts || [],
      maxKm,
      limit: 4,
      formatLabel: (planet, angle) => `${bodyWord(planet)} ${ANGLE_LABEL[angle] || angle.toUpperCase()}`
    }
  );
  return { within, nearest };
}

export function mountPlacesSystem(ctx) {
  let placesPlanet = '';
  let placesAngle = '';
  // Saved people keep pins by id; an unsaved or shared chart keys them by its birth data.
  const pr = ctx.personRecord || {};
  const personKey = pr.id || unsavedChartPinKey(pr);
  let pinnedCities = getPinnedCities(personKey);
  // A pin at the birth place would only repeat the birth pin's label.
  function isBirthCity(hit) {
    const birth = ctx.chartEnv?.subject?.birth;
    if (!birth || !Number.isFinite(birth.lat) || !Number.isFinite(birth.lon)) return false;
    const lat = Number(hit?.lat);
    const lon = Number(hit?.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
    if (Math.abs(lat - birth.lat) < 0.05 && Math.abs(lon - birth.lon) < 0.05) return true;
    const birthShort = String(birth.place || '').split(',')[0].trim().toLowerCase();
    const hitShort = String(hit.name || hit.label || '').split(',')[0].trim().toLowerCase();
    return Boolean(birthShort && hitShort && birthShort === hitShort && Math.abs(lat - birth.lat) < 0.5 && Math.abs(lon - birth.lon) < 0.5);
  }

  // Pins saved before the birth pin was deduplicated are hidden here, so the list matches the map.
  // They stay stored (savePins writes them back, best effort within the pin cap) until no visible pin is left.
  let hiddenBirthPins = pinnedCities.filter(isBirthCity);
  pinnedCities = pinnedCities.filter((c) => !isBirthCity(c));
  const savePins = () => setPinnedCities(personKey, [...pinnedCities, ...hiddenBirthPins]);
  // No saved id and no birth place: pins work on this page but can't be kept.
  const keepHint = personKey ? '' : ' Save the chart with a birth place to keep them.';
  let panZoom = null;
  let legendEl = null;
  let destroyed = false;
  let pinnedTarget = null; // { kind, id, factId?, a?, b?, lat? }
  let hoveredTarget = null;
  let cityTimer = null;

  function renderPlateSvg(opts = {}) {
    return renderPlacesPlate(ctx.chartEnv, {
      planet: placesPlanet || undefined,
      cities: pinnedCities.length
        ? pinnedCities.map((c) => ({ id: c.id, name: c.name, lat: c.lat, lon: c.lon }))
        : undefined,
      showName: false,
      ...opts
    });
  }

  function applyAngleDimming(svg) {
    if (!svg) return;
    svg.querySelectorAll('.places-line-group[data-line-id]').forEach((node) => {
      const cid = node.getAttribute('data-line-id') || '';
      node.classList.toggle('is-angle-dimmed', Boolean(placesAngle && !cid.endsWith(`.${placesAngle}`)));
    });
    svg.querySelectorAll('g[data-role="labels"] text[data-fact-ref]').forEach((node) => {
      const cid = node.getAttribute('data-fact-ref') || '';
      node.classList.toggle('is-angle-dimmed', Boolean(placesAngle && !cid.endsWith(`.${placesAngle}`)));
    });
  }

  function drawLatitudeHairline(svg, lat) {
    if (!svg) return;
    const host = svg.querySelector('g[data-role="lat-band"]');
    if (!host) return;
    while (host.firstChild) host.removeChild(host.firstChild);
    if (!Number.isFinite(lat)) return;
    const mapG = svg.querySelector('g[data-role="map"]');
    if (!mapG) return;
    const mx = parseFloat(mapG.getAttribute('data-map-x') || '16');
    const my = parseFloat(mapG.getAttribute('data-map-y') || '10');
    const mw = parseFloat(mapG.getAttribute('data-map-w') || '368');
    const mh = parseFloat(mapG.getAttribute('data-map-h') || '140');
    const latTop = parseFloat(mapG.getAttribute('data-lat-top') || '80');
    const latBottom = parseFloat(mapG.getAttribute('data-lat-bottom') || '-60');
    if (lat > latTop || lat < latBottom) return;
    if (typeof document?.createElementNS !== 'function') return;
    const y = my + ((latTop - lat) / (latTop - latBottom)) * mh;
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('x1', String(mx));
    line.setAttribute('x2', String(mx + mw));
    line.setAttribute('y1', y.toFixed(2));
    line.setAttribute('y2', y.toFixed(2));
    line.setAttribute('class', 'places-lat-hairline');
    line.setAttribute('vector-effect', 'non-scaling-stroke');
    host.appendChild(line);
  }

  function applyVisualState() {
    const svg = ctx.plateSvgHost.querySelector('svg[data-plate="places"]');
    const active = hoveredTarget || pinnedTarget;

    // Clear previous state on SVG and Facts
    if (svg) {
      svg.classList.toggle('places-has-focus', Boolean(active));
      svg.querySelectorAll('.is-focused, .is-pinned, .is-city-near, .is-city-near-hover').forEach((n) => {
        n.classList.remove('is-focused', 'is-pinned', 'is-city-near', 'is-city-near-hover');
      });
      drawLatitudeHairline(svg, null);
    }
    ctx.factsHost.querySelectorAll('.row-lit, .row-lit-related, .row-pinned').forEach((n) => {
      n.classList.remove('row-lit', 'row-lit-related', 'row-pinned');
    });

    function markTarget(target, cls) {
      if (!target) return;
      if (target.kind === 'line') {
        const factId = target.factId || `natal.places.${target.planet}.${target.angle}`;
        if (svg) {
          svg.querySelectorAll(`[data-line-id="${cssEsc(factId)}"], g[data-role="labels"] [data-fact-ref="${cssEsc(factId)}"]`)
            .forEach((n) => n.classList.add(cls));
        }
        ctx.factsHost.querySelectorAll(`[data-fact-ref="${cssEsc(factId)}"]`).forEach((n) => {
          n.classList.add(cls === 'is-pinned' ? 'row-pinned' : 'row-lit');
        });
      } else if (target.kind === 'crossing') {
        const cid = target.id;
        const factA = target.a ? `natal.places.${target.a}` : null;
        const factB = target.b ? `natal.places.${target.b}` : null;
        if (svg) {
          svg.querySelectorAll(`[data-crossing-id="${cssEsc(cid)}"]`).forEach((n) => n.classList.add(cls));
          if (factA) svg.querySelectorAll(`[data-line-id="${cssEsc(factA)}"]`).forEach((n) => n.classList.add(cls));
          if (factB) svg.querySelectorAll(`[data-line-id="${cssEsc(factB)}"]`).forEach((n) => n.classList.add(cls));
          if (Number.isFinite(target.lat)) drawLatitudeHairline(svg, target.lat);
        }
        ctx.factsHost.querySelectorAll(`[data-crossing-id="${cssEsc(cid)}"]`).forEach((n) => {
          n.classList.add(cls === 'is-pinned' ? 'row-pinned' : 'row-lit');
        });
        for (const fid of [factA, factB]) {
          if (!fid) continue;
          ctx.factsHost.querySelectorAll(`tr[data-fact-ref="${cssEsc(fid)}"]`).forEach((n) => {
            n.classList.add('row-lit-related');
          });
        }
      } else if (target.kind === 'city') {
        if (svg) {
          svg.querySelectorAll(`[data-pin-id="${cssEsc(target.id)}"]`).forEach((n) => n.classList.add(cls));
        }
        ctx.factsHost.querySelectorAll(`[data-city-id="${cssEsc(target.id)}"]`).forEach((n) => {
          n.classList.add(cls === 'is-pinned' ? 'row-pinned' : 'row-lit');
        });
        const coords = target.id === 'birth'
          ? ctx.chartEnv.subject?.birth
          : pinnedCities.find((c) => c.id === target.id);
        if (svg && coords && Number.isFinite(coords.lat) && Number.isFinite(coords.lon)) {
          const { within, nearest } = computeNearbyLinesLocal(ctx.chartEnv, coords.lat, coords.lon, 300);
          const nearLines = within.length ? within : nearest.slice(0, 3);
          const nearCls = cls === 'is-pinned' ? 'is-city-near' : 'is-city-near-hover';
          for (const item of nearLines) {
            svg.querySelectorAll(`[data-line-id="${cssEsc(item.id)}"], g[data-role="labels"] [data-fact-ref="${cssEsc(item.id)}"]`)
              .forEach((n) => n.classList.add(nearCls));
            ctx.factsHost.querySelectorAll(`tr[data-fact-ref="${cssEsc(item.id)}"]`).forEach((n) => {
              n.classList.add('row-lit-related');
            });
          }
        }
      }
    }

    if (pinnedTarget) markTarget(pinnedTarget, 'is-pinned');
    if (hoveredTarget) markTarget(hoveredTarget, 'is-focused');
  }

  function parseTriggerTarget(trigger) {
    if (!trigger) return null;
    const raw = trigger.getAttribute('data-detail') || '';
    const colon = raw.indexOf(':');
    if (colon <= 0) return null;
    const kind = raw.slice(0, colon);
    const id = raw.slice(colon + 1);
    if (kind === 'line') {
      const m = /^([a-z]+)[.-](mc|ic|asc|dsc)$/.exec(id);
      if (!m) return null;
      return { kind: 'line', id, planet: m[1], angle: m[2], factId: `natal.places.${m[1]}.${m[2]}` };
    }
    if (kind === 'crossing') {
      const crossings = ctx.chartEnv.data?.geometry?.crossings || [];
      const found = crossings.find((c) => crossingId(c) === id);
      return {
        kind: 'crossing',
        id,
        a: found?.a || null,
        b: found?.b || null,
        lat: found?.lat ?? (parseFloat(trigger.getAttribute('data-crossing-lat') || '') || null)
      };
    }
    if (kind === 'city') {
      return { kind: 'city', id };
    }
    return null;
  }

  function tooltipForTarget(target) {
    if (!target) return null;
    const facts = ctx.chartEnv.data?.facts || [];
    const geoMap = new Map((ctx.chartEnv.data?.geometry?.lines || []).map((l) => [l.id, l]));

    if (target.kind === 'line') {
      const f = facts.find((x) => x.id === target.factId);
      const v = f?.value || {};
      const title = `${bodyWord(target.planet)} ${ANGLE_LABEL[target.angle]} · ${ANGLE_NAME[target.angle]}`;
      const pos = v.type === 'meridian' && Number.isFinite(v.longitude)
        ? formatLongitude(v.longitude)
        : summarizeHorizonRegions(geoMap.get(target.factId)?.points);
      const bKm = birthDistanceKm(f, geoMap.get(target.factId), ctx.chartEnv.subject?.birth);
      const dist = bKm != null ? `${bKm.toLocaleString()} km from birth` : null;
      return { title, subtitle: [pos, dist].filter(Boolean).join(' · ') };
    }
    if (target.kind === 'crossing' && target.a && target.b) {
      const [ap, aa] = target.a.split('.');
      const [bp, ba] = target.b.split('.');
      return {
        title: `${bodyWord(ap)} ${ANGLE_LABEL[aa] || aa} × ${bodyWord(bp)} ${ANGLE_LABEL[ba] || ba}`,
        subtitle: `Paran latitude band · ${formatLatitude(target.lat)}`
      };
    }
    if (target.kind === 'city') {
      if (target.id === 'birth' && ctx.chartEnv.subject?.birth) {
        const b = ctx.chartEnv.subject.birth;
        return {
          title: b.place || 'Birth place',
          subtitle: `Natal birth place · ${formatLatitude(b.lat)}, ${formatLongitude(b.lon)}`
        };
      }
      const pinned = pinnedCities.find((c) => c.id === target.id);
      if (pinned) {
        return {
          title: pinned.label || pinned.name,
          subtitle: `Pinned city · ${formatLatitude(pinned.lat)}, ${formatLongitude(pinned.lon)}`
        };
      }
    }
    return null;
  }

  function onPointerOver(e) {
    if (e.pointerType === 'touch') return;
    const trigger = e.target?.closest?.('[data-detail]');
    if (!trigger) return;
    const target = parseTriggerTarget(trigger);
    if (!target) return;
    hoveredTarget = target;
    applyVisualState();
    const tip = tooltipForTarget(target);
    if (tip) showTooltip(e, tip);
  }

  function onPointerMove(e) {
    if (e.pointerType === 'touch' || !hoveredTarget) return;
    moveTooltip(e);
  }

  function onPointerOut(e) {
    const trigger = e.target?.closest?.('[data-detail]');
    if (!trigger) return;
    const next = e.relatedTarget?.closest?.('[data-detail]');
    if (next === trigger) return;
    hoveredTarget = null;
    hideTooltip();
    applyVisualState();
  }

  function syncHtmlLegend(svg) {
    const facts = ctx.chartEnv.data?.facts || [];
    if (!facts.length) {
      legendEl?.remove();
      return;
    }
    const hasCrossings = Boolean(svg?.querySelector('[data-role="crossings"] .places-crossing-dot'));
    const hasBand = facts.some((f) => Array.isArray(f.value?.bandDeg));
    if (!legendEl) {
      legendEl = el('div', {
        className: 'places-html-legend',
        role: 'group',
        'aria-label': 'Map line legend',
        dataset: { role: 'places-legend' }
      });
    }
    clear(legendEl);
    const item = (cls, attrs, label) =>
      el('span', { className: 'places-legend-item' },
        el('span', { className: `places-legend-icon ${cls}`, 'aria-hidden': 'true', dataset: attrs }),
        el('span', {}, label)
      );
    legendEl.append(
      item('places-legend-mc', { legendAngle: 'mc' }, 'MC'),
      item('places-legend-ic', { legendAngle: 'ic' }, 'IC'),
      item('places-legend-ac', { legendAngle: 'asc' }, 'AC'),
      item('places-legend-dc', { legendAngle: 'dsc' }, 'DC')
    );
    if (hasCrossings) {
      legendEl.append(item('places-legend-crossing', { legend: 'crossing' }, 'crossing'));
    }
    if (hasBand) {
      legendEl.append(item('places-legend-band', { legend: 'band' }, 'birth-time window'));
    }
    const mountLegend = () => {
      if (destroyed || !legendEl || !(ctx.chartEnv.data?.facts || []).length) return;
      if (ctx.plateSvgHost.parentElement && !legendEl.isConnected) {
        ctx.plateSvgHost.after(legendEl);
      }
    };
    if (ctx.plateSvgHost.parentElement && !legendEl.isConnected) {
      ctx.plateSvgHost.after(legendEl);
    } else if (!legendEl.isConnected && typeof queueMicrotask === 'function') {
      queueMicrotask(mountLegend);
    }
  }

  function paintSvg({ preserveZoom = false } = {}) {
    const omitted = (ctx.chartEnv.data?.facts || []).length === 0;
    mountSvg(ctx.plateSvgHost, renderPlateSvg({
      bare: true,
      frameless: true,
      externalLegend: true,
      width: placesPlateWidth(),
      theme: ctx.getTheme()
    }));
    const svg = ctx.plateSvgHost.querySelector('svg[data-plate="places"]');
    applyAngleDimming(svg);
    syncHtmlLegend(svg);

    if (omitted) {
      if (panZoom) {
        panZoom.destroy();
        panZoom = null;
      }
    } else if (!panZoom) {
      panZoom = attachPlacesPanZoom(ctx.plateSvgHost);
    } else {
      panZoom.syncSvg(svg, { preserveZoom });
    }
    applyVisualState();
  }

  function buildFactsDom() {
    const placesEnv = ctx.chartEnv;
    const facts = placesEnv.data?.facts || [];
    const omitted = facts.length === 0;

    if (omitted) {
      // No Start Here card without lines: one honest line, and a way to add the time.
      return el('div', { className: 'base-facts-panel', dataset: { role: 'base-facts', system: 'places' } },
        el('div', { className: 'starthere-line', dataset: { role: 'places-starthere-line' } },
          el('p', { className: 'small muted' }, 'Lines need a birth time known to within 20 minutes.'),
          ctx.addBirthTime
            ? el('button', { type: 'button', className: 'btn btn-subtle btn-sm', dataset: { action: 'add-birth-time' }, onClick: () => ctx.addBirthTime() }, 'Add a time')
            : null
        )
      );
    }

    const geoLines = new Map((placesEnv.data?.geometry?.lines || []).map((l) => [l.id, l]));

    // "Add cities to map": each pick pins a city; the input clears for the next search
    const cityInput = el('input', {
      type: 'text',
      id: 'acg-city-search',
      className: 'input',
      placeholder: 'Add a city (e.g. Tokyo, Paris, Denver)',
      autocomplete: 'off',
      'aria-describedby': 'acg-city-note',
      dataset: { control: 'places-city-search' }
    });
    const cityDropdown = el('div', { className: 'place-dropdown hidden', role: 'listbox' });
    const cityNote = el('p', { className: 'small muted places-city-note', id: 'acg-city-note', 'aria-live': 'polite' },
      [
        pinnedCities.length
          ? `${pinnedCities.length} of ${PINNED_CITY_CAP} cities pinned. Pick a city to add another.`
          : 'Pick a city to pin it on the map and see which lines run near it.',
        keepHint
      ].join(''));

    function cityChip(city) {
      const { within, nearest } = computeNearbyLinesLocal(placesEnv, city.lat, city.lon, 300);
      const summary = within.length
        ? `${within.length} line${within.length === 1 ? '' : 's'} within 300 km`
        : nearest[0]
          ? `Nearest: ${nearest[0].label}, ${nearest[0].distanceKm.toLocaleString()} km`
          : 'No lines nearby';
      return el('li', { className: 'places-city-chip', dataset: { cityId: city.id } },
        el('button', {
          type: 'button',
          className: 'places-city-open',
          dataset: { detail: `city:${city.id}` }
        },
          el('strong', {}, city.name),
          el('span', { className: 'chip-sub tabular' }, summary)
        ),
        el('button', {
          type: 'button',
          className: 'places-city-remove',
          'aria-label': `Remove ${city.name}`,
          title: `Remove ${city.name}`,
          dataset: { action: 'remove-city' },
          onClick: () => removeCity(city.id)
        }, '×')
      );
    }

    const cityList = pinnedCities.length
      ? el('div', { className: 'places-city-pinned', dataset: { role: 'city-nearby-lines' } },
          el('ul', { className: 'places-city-list', 'aria-label': 'Cities pinned on the map' },
            ...pinnedCities.map(cityChip)),
          pinnedCities.length >= 2
            ? el('button', {
                type: 'button',
                className: 'btn btn-ghost btn-sm places-city-clear',
                dataset: { action: 'clear-cities' },
                onClick: () => clearCities()
              }, 'Clear all cities')
            : null
        )
      : null;

    function pickCity(hit) {
      cityDropdown.classList.add('hidden');
      if (isBirthCity(hit)) {
        const label = String(hit.name || hit.label || placesEnv.subject?.birth?.place || 'This city').split(',')[0].trim();
        cityInput.value = '';
        cityNote.textContent = `${label} is already marked as your birth place.`;
        return;
      }
      const { list, added, existing, full } = addPinnedCity(pinnedCities, hit, PINNED_CITY_CAP);
      if (full) {
        cityNote.textContent = `You can pin up to ${PINNED_CITY_CAP} cities. Remove one to add another.`;
        return;
      }
      if (existing) {
        cityInput.value = '';
        cityNote.textContent = `${existing.name} is already on the map.`;
        return;
      }
      if (!added) return;
      pinnedCities = list;
      savePins();
      paint();
      refreshDetail('places');
      const next = ctx.factsHost.querySelector('#acg-city-search');
      next?.focus?.({ preventScroll: true });
      const note = ctx.factsHost.querySelector('#acg-city-note');
      if (note) note.textContent = `Added ${added.name}. ${pinnedCities.length} of ${PINNED_CITY_CAP} cities pinned.${keepHint}`;
    }

    cityInput.addEventListener('input', () => {
      const q = cityInput.value.trim();
      clearTimeout(cityTimer);
      if (q.length < 2) {
        cityDropdown.classList.add('hidden');
        return;
      }
      cityTimer = setTimeout(async () => {
        const asked = cityInput.value.trim();
        const hits = await searchPlaces(q);
        if (asked !== cityInput.value.trim()) return;
        clear(cityDropdown);
        if (!hits.length) {
          cityDropdown.classList.add('hidden');
          return;
        }
        for (const c of hits.slice(0, 6)) {
          cityDropdown.append(
            el('button', {
              type: 'button',
              className: 'place-option',
              role: 'option',
              onClick: () => pickCity(c)
            },
              el('strong', {}, c.label),
              el('span', { className: 'small muted tabular' }, `${Number(c.lat).toFixed(2)}°, ${Number(c.lon).toFixed(2)}°`)
            )
          );
        }
        cityDropdown.classList.remove('hidden');
      }, 120);
    });

    cityInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !cityDropdown.classList.contains('hidden')) {
        e.preventDefault();
        cityDropdown.querySelector('.place-option')?.click();
      } else if (e.key === 'Escape') {
        cityDropdown.classList.add('hidden');
      }
    });

    // Filtered per-planet AC / MC / DC / IC table with offline Natural Earth landmass summaries
    const filtered = facts.filter((f) => {
      if (!f.id.startsWith('natal.places.')) return false;
      const [, , p, a] = f.id.split('.');
      if (placesPlanet && p !== placesPlanet) return false;
      if (placesAngle && a !== placesAngle) return false;
      return true;
    });

    const rows = filtered.map((f) => {
      const [, , p, a] = f.id.split('.');
      const v = f.value || {};
      const isMeridian = v.type === 'meridian';
      const pos = isMeridian
        ? formatLongitude(v.longitude)
        : summarizeHorizonRegions(geoLines.get(f.id)?.points);
      const bKm = birthDistanceKm(f, geoLines.get(f.id), placesEnv.subject?.birth);
      const dist = bKm != null ? `${bKm.toLocaleString()} km` : '—';
      const tsCls = f.sensitivity === 'timeSensitive' ? ' is-ts' : '';
      return el('tr', {
        tabindex: '0',
        role: 'button',
        dataset: {
          detail: `line:${p}-${a}`,
          factRef: f.id,
          bodyId: p
        }
      },
        el('td', { className: 'fact-body-cell' }, bodyWord(p)),
        el('td', { className: 'tabular' }, ANGLE_LABEL[a] || a.toUpperCase()),
        el('td', { className: `${isMeridian ? 'tabular' : 'places-region-cell'}${tsCls}` }, pos),
        el('td', { className: 'tabular muted' }, dist)
      );
    });

    // Line Crossings (Parans) table
    const rawCrossings = placesEnv.data?.geometry?.crossings || [];
    const filteredCrossings = [];
    const seenPairs = new Set();
    for (const c of rawCrossings) {
      if (!Number.isFinite(c?.lat) || Math.abs(c.lat) > 85) continue;
      const [aBody, aAng] = String(c.a || '').split('.');
      const [bBody, bAng] = String(c.b || '').split('.');
      if (!aBody || !bBody || !ANGLE_LABEL[aAng] || !ANGLE_LABEL[bAng]) continue;
      if (placesPlanet && aBody !== placesPlanet && bBody !== placesPlanet) continue;
      if (placesAngle && aAng !== placesAngle && bAng !== placesAngle) continue;
      const cid = crossingId(c);
      if (seenPairs.has(cid)) continue;
      seenPairs.add(cid);
      filteredCrossings.push({
        cid,
        a: c.a,
        b: c.b,
        aLabel: `${bodyWord(aBody)} ${ANGLE_LABEL[aAng]}`,
        bLabel: `${bodyWord(bBody)} ${ANGLE_LABEL[bAng]}`,
        lat: c.lat
      });
    }
    const birthLat = placesEnv.subject?.birth?.lat;
    filteredCrossings.sort((x, y) => {
      const ref = Number.isFinite(birthLat) ? birthLat : 0;
      return Math.abs(x.lat - ref) - Math.abs(y.lat - ref);
    });

    let crossingsSection = null;
    if (filteredCrossings.length) {
      const CROSSING_CAP = 12;
      let showAllCrossings = false;
      const crossingTbody = el('tbody', {});
      const crossingMoreHost = el('div', {});

      function renderCrossingRows() {
        clear(crossingTbody);
        clear(crossingMoreHost);
        const list = showAllCrossings ? filteredCrossings : filteredCrossings.slice(0, CROSSING_CAP);
        for (const item of list) {
          crossingTbody.append(
            el('tr', {
              tabindex: '0',
              role: 'button',
              dataset: {
                detail: `crossing:${item.cid}`,
                crossingId: item.cid,
                crossingLat: Number(item.lat).toFixed(2),
                factRef: `crossing.${item.cid} natal.places.${item.a} natal.places.${item.b}`
              }
            },
              el('td', { className: 'fact-body-cell' }, item.aLabel),
              el('td', {}, item.bLabel),
              el('td', { className: 'tabular muted' }, formatLatitude(item.lat))
            )
          );
        }
        if (!showAllCrossings && filteredCrossings.length > CROSSING_CAP) {
          crossingMoreHost.append(
            el('button', {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              onClick: () => {
                showAllCrossings = true;
                renderCrossingRows();
                applyVisualState();
              }
            }, `Show all ${filteredCrossings.length} crossings`)
          );
        }
      }
      renderCrossingRows();

      crossingsSection = el('div', { className: 'fact-section' },
        el('div', { className: 'fact-section-head' }, `Line Crossings / Parans (${filteredCrossings.length})`),
        el('div', { className: 'table-scroll' },
          el('table', { className: 'facts-table', dataset: { role: 'places-crossings-table' } },
            el('thead', {},
              el('tr', {},
                el('th', {}, 'Line 1'),
                el('th', {}, 'Line 2'),
                el('th', {}, 'Latitude')
              )
            ),
            crossingTbody
          )
        ),
        crossingMoreHost
      );
    }

    return el('div', { className: 'places-lower stack-4', dataset: { role: 'base-facts', system: 'places' } },
      el('div', { className: 'places-city-box' },
        el('label', { className: 'field-label', for: 'acg-city-search' }, 'Add cities to map'),
        el('div', { className: 'place-wrap' }, cityInput, cityDropdown),
        cityNote,
        cityList
      ),
      el('div', { className: 'fact-section' },
        el('div', { className: 'fact-section-head' }, `Planetary Lines (${rows.length})`),
        el('div', { className: 'table-scroll' },
          el('table', { className: 'facts-table', dataset: { role: 'places-lines-table' } },
            el('thead', {},
              el('tr', {},
                el('th', {}, 'Planet'),
                el('th', {}, 'Angle'),
                el('th', {}, 'Meridian / Regions'),
                el('th', {}, 'From birth place')
              )
            ),
            el('tbody', {}, ...rows)
          )
        )
      ),
      crossingsSection
    );
  }

  function paint() {
    clear(ctx.plateControlsHost);
    clear(ctx.factsHost);

    const omitted = (ctx.chartEnv.data?.facts || []).length === 0;
    // Save PNG always renders an unzoomed full plate cleanly
    ctx.setRenderPlate((o) => renderPlateSvg(o));
    paintSvg({ preserveZoom: false });

    if (omitted) {
      ctx.plateControlsHost.append(el('span', { className: 'badge badge-uncertain' }, 'Needs birth time'));
    } else {
      const planetSelect = el('select', {
        className: 'select select-compact',
        'aria-label': 'Filter Astrocartography by planet',
        dataset: { control: 'places-planet' },
        onChange: (e) => {
          placesPlanet = e.target.value;
          paint();
        }
      }, ...PLACES_PLANETS.map((p) => el('option', { value: p.value, selected: placesPlanet === p.value }, p.label)));

      const angleSelect = el('select', {
        className: 'select select-compact',
        'aria-label': 'Filter Astrocartography by angle',
        dataset: { control: 'places-angle' },
        onChange: (e) => {
          placesAngle = e.target.value;
          paint();
        }
      }, ...PLACES_ANGLES.map((a) => el('option', { value: a.value, selected: placesAngle === a.value }, a.label)));

      ctx.plateControlsHost.append(el('div', { className: 'row-wrap' }, planetSelect, angleSelect));
    }

    const startSteps = buildPlacesSteps(ctx.chartEnv, {
      onFindCity: () => {
        const input = ctx.factsHost.querySelector('#acg-city-search');
        input?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
        input?.focus?.({ preventScroll: true });
      }
    });
    // Start Here leads the facts panel, as on Human Design; without lines there is no card.
    const facts = buildFactsDom();
    if (startSteps) {
      facts.prepend(renderStartHereCard({ system: 'places', heading: 'Astrocartography', steps: () => buildPlacesSteps(ctx.chartEnv, { onFindCity: startSteps[2].onClick }) }));
    }
    ctx.factsHost.append(facts);
    applyVisualState();
  }

  // Is this city anywhere in the panel's Back trail? (Back must never land on a removed city.)
  function cityInPanel(id) {
    return isDetailOpen() && getDetailStack().some((e) => e.scope === 'places' && e.kind === 'city' && e.id === id);
  }

  function removeCity(id) {
    const removed = pinnedCities.find((c) => c.id === id);
    if (!removed) return;
    pinnedCities = pinnedCities.filter((c) => c.id !== id);
    if (!pinnedCities.length) hiddenBirthPins = [];
    savePins();
    if (cityInPanel(id)) closeDetail();
    paint();
    refreshDetail('places');
    const note = ctx.factsHost.querySelector('#acg-city-note');
    if (note) note.textContent = `Removed ${removed.name} from the map.${keepHint}`;
    ctx.factsHost.querySelector('#acg-city-search')?.focus?.({ preventScroll: true });
  }

  function clearCities() {
    const wasPinned = pinnedCities.some((c) => cityInPanel(c.id));
    pinnedCities = [];
    hiddenBirthPins = [];
    savePins();
    if (wasPinned) closeDetail();
    paint();
    refreshDetail('places');
    const note = ctx.factsHost.querySelector('#acg-city-note');
    if (note) note.textContent = 'Cleared all cities from the map.';
    ctx.factsHost.querySelector('#acg-city-search')?.focus?.({ preventScroll: true });
  }

  // A click on bare map (not a line, crossing or pin) clears the selection.
  // When a detail panel is open, defer closing briefly so click 1 of a double-click does not
  // collapse the panel and reflow the SVG before click 2 / dblclick lands on the map.
  let bgCloseTimer = null;
  function cancelPendingBgClose() {
    if (bgCloseTimer) {
      clearTimeout(bgCloseTimer);
      bgCloseTimer = null;
    }
  }

  function onMapBackgroundClick(e) {
    if (!e.target?.closest?.('svg[data-plate="places"]')) return;
    if (e.detail > 1) {
      cancelPendingBgClose();
      return;
    }
    if (e.target.closest('[data-detail]')) {
      cancelPendingBgClose();
      return;
    }
    const panelOpenForPlaces = isDetailOpen() && getDetailStack().pop()?.scope === 'places';
    if (panelOpenForPlaces) {
      cancelPendingBgClose();
      bgCloseTimer = setTimeout(() => {
        bgCloseTimer = null;
        if (isDetailOpen() && getDetailStack().pop()?.scope === 'places') closeDetail();
        pinnedTarget = null;
        applyVisualState();
      }, 200);
      return;
    }
    pinnedTarget = null;
    applyVisualState();
  }

  function onMapDblClick() {
    cancelPendingBgClose();
  }

  registerScope('places', {
    context: () => ({ chartEnv: ctx.chartEnv, pinnedCities, removeCity, thread: ctx.thread }),
    onShow(_entry, result) {
      cancelPendingBgClose();
      pinnedTarget = result?.pin || null;
      applyVisualState();
    },
    onClose() {
      cancelPendingBgClose();
      pinnedTarget = null;
      applyVisualState();
    }
  });

  ctx.plateSvgHost.addEventListener('click', onMapBackgroundClick);
  ctx.plateSvgHost.addEventListener('dblclick', onMapDblClick);
  ctx.plateSvgHost.addEventListener('pointerover', onPointerOver);
  ctx.plateSvgHost.addEventListener('pointermove', onPointerMove);
  ctx.plateSvgHost.addEventListener('pointerout', onPointerOut);
  ctx.factsHost.addEventListener('pointerover', onPointerOver);
  ctx.factsHost.addEventListener('pointermove', onPointerMove);
  ctx.factsHost.addEventListener('pointerout', onPointerOut);

  paint();

  return {
    refreshTheme() {
      paintSvg({ preserveZoom: true });
      refreshDetail('places');
    },
    destroy() {
      destroyed = true;
      clearTimeout(cityTimer);
      cancelPendingBgClose();
      hideTooltip();
      if (panZoom) {
        panZoom.destroy();
        panZoom = null;
      }
      if (legendEl) {
        legendEl.remove();
        legendEl = null;
      }
      ctx.plateSvgHost.removeEventListener('click', onMapBackgroundClick);
      ctx.plateSvgHost.removeEventListener('dblclick', onMapDblClick);
      ctx.plateSvgHost.removeEventListener('pointerover', onPointerOver);
      ctx.plateSvgHost.removeEventListener('pointermove', onPointerMove);
      ctx.plateSvgHost.removeEventListener('pointerout', onPointerOut);
      ctx.factsHost.removeEventListener('pointerover', onPointerOver);
      ctx.factsHost.removeEventListener('pointermove', onPointerMove);
      ctx.factsHost.removeEventListener('pointerout', onPointerOut);
      unregisterScope('places');
    }
  };
}
