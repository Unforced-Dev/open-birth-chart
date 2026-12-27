/**
 * Western Astrology (Tropical) Interactive Single-System View Adapter.
 *
 * Features:
 * - Interactive Tropical Wheel with dark-mode support & generous SVG hit targets
 * - Hover illumination of a planet's full aspect web (CSS classes only; 0 inline styles)
 * - Viewport-clamped tooltips via `tooltip.js` (mouse/pen only)
 * - Bidirectional chart <-> Base Facts row lighting (`.row-lit`, `.row-lit-related`)
 * - Slide-in Detail Panel (`registerScope('tropical', ...)`) with pinned-lit active state
 * - House-system switcher refreshing wheel, Base Facts, and any open Detail Panel
 */

import { renderTropicalWheelPlate, formatDegree } from '@natal/plates/wheel';
import { chironLongitude, formatFact } from '@natal/contract';
import { getHouseForLongitude } from 'natalengine';
import '../../styles/astro-vedic.css';
import {
  PLANET_INFO, SIGN_INFO, HOUSE_INFO, ASPECT_INFO,
  computeAstroMotionAndPhases, nominalBirthUtMs
} from '../../lib/details/astrology-details.js';
import { registerScope, unregisterScope, refreshDetail } from '../../lib/detail-panel.js';
import { renderStartHereCard, buildAstrologySteps } from '../../lib/start-here.js';
import { showTooltip, moveTooltip, hideTooltip } from '../../lib/tooltip.js';
import { el, clear, mountSvg } from '../../lib/dom.js';
import { bodyWord, formatHouseSystem } from '../../lib/human.js';
import { getState, updatePrefs } from '../../lib/store.js';
import { buildProfectionCard, isRisingCuspUncertain } from '../timing-lens-views.js';

const ZODIAC_SIGNS = Object.freeze([
  'Aries', 'Taurus', 'Gemini', 'Cancer', 'Leo', 'Virgo',
  'Libra', 'Scorpio', 'Sagittarius', 'Capricorn', 'Aquarius', 'Pisces'
]);

const TROPICAL_PLANET_ORDER = Object.freeze([
  'sun', 'moon', 'mercury', 'venus', 'mars',
  'jupiter', 'saturn', 'uranus', 'neptune', 'pluto', 'north-node'
]);

const SIGN_ELEMENT = Object.freeze({
  Aries: 'Fire', Leo: 'Fire', Sagittarius: 'Fire',
  Taurus: 'Earth', Virgo: 'Earth', Capricorn: 'Earth',
  Gemini: 'Air', Libra: 'Air', Aquarius: 'Air',
  Cancer: 'Water', Scorpio: 'Water', Pisces: 'Water'
});

const SIGN_MODALITY = Object.freeze({
  Aries: 'Cardinal', Cancer: 'Cardinal', Libra: 'Cardinal', Capricorn: 'Cardinal',
  Taurus: 'Fixed', Leo: 'Fixed', Scorpio: 'Fixed', Aquarius: 'Fixed',
  Gemini: 'Mutable', Virgo: 'Mutable', Sagittarius: 'Mutable', Pisces: 'Mutable'
});

function planetFieldSensitivity(fact) {
  if (!fact || fact.sensitivity !== 'timeSensitive') return { signTs: false, houseTs: false };
  const v = fact.value;
  const alts = fact.alternatives || [];
  if (!v) return { signTs: true, houseTs: true };
  if (!alts.length) {
    return {
      signTs: !fact.stable?.sign,
      houseTs: v.house != null && !fact.stable?.house
    };
  }
  const signVals = new Set([v.sign, ...alts.map((a) => a?.sign)].filter(Boolean));
  const houseVals = new Set([v.house, ...alts.map((a) => a?.house)].filter((h) => h != null));
  return { signTs: signVals.size > 1, houseTs: houseVals.size > 1 };
}

function houseForLon(lon, housesFact) {
  if (!Number.isFinite(lon) || !housesFact?.value?.cusps?.length) return null;
  const cusps = housesFact.value.cusps;
  if (housesFact.value.system === 'whole-sign') {
    const firstSignIdx = ZODIAC_SIGNS.indexOf(housesFact.value.signs?.[0]);
    if (firstSignIdx < 0) return null;
    const lonSignIdx = Math.floor((((lon % 360) + 360) % 360) / 30);
    return ((lonSignIdx - firstSignIdx + 12) % 12) + 1;
  }
  return getHouseForLongitude(lon, cusps.map((c, i) => ({ house: i + 1, longitude: c })));
}

function houseSystemFallbackText(requested, actual) {
  if (!requested || !actual || requested === actual) return null;
  if (requested === 'placidus' && actual === 'whole-sign') {
    return "Placidus isn't defined above the polar circle — showing Whole Sign houses instead.";
  }
  return `${formatHouseSystem(requested)} isn't available at this latitude — showing ${formatHouseSystem(actual)} houses instead.`;
}

function parseDetailToken(str) {
  if (!str || typeof str !== 'string') return null;
  const i = str.indexOf(':');
  if (i <= 0) return null;
  return { kind: str.slice(0, i), id: str.slice(i + 1) };
}

function parseAspectKey(raw) {
  const m = /^([a-z-]+)-(conjunction|opposition|square|trine|sextile)-([a-z-]+)$/.exec(String(raw || ''));
  return m ? { a: m[1], type: m[2], b: m[3] } : null;
}

export function mountAstrologySystem(ctx) {
  let houseSystem = getState().prefs.houseSystem || 'whole-sign';
  let retrogradeMap = new Map();
  let aspectPhaseMap = new Map();
  let southNodeData = null;
  let chironData = null;
  let pinnedTarget = null; // { kind, id }
  let hoverTarget = null;  // { kind, id }

  function renderPlateSvg(opts = {}) {
    return renderTropicalWheelPlate(ctx.chartEnv, { showName: false, ...opts });
  }

  function factById() {
    return new Map((ctx.chartEnv.data?.facts || []).map((f) => [f.id, f]));
  }

  function aspectList() {
    return ctx.chartEnv.data?.geometry?.aspects || [];
  }

  function clearLighting() {
    const svg = ctx.plateSvgHost.querySelector('svg[data-plate="tropical"]');
    if (svg) {
      svg.classList.remove('has-focus');
      svg.querySelectorAll('.is-focused, .is-partner, .is-pinned').forEach((n) => {
        n.classList.remove('is-focused', 'is-partner', 'is-pinned');
      });
    }
    ctx.factsHost.querySelectorAll('.row-lit, .row-lit-related').forEach((n) => {
      n.classList.remove('row-lit', 'row-lit-related');
    });
  }

  function applyHighlight(target, mode = 'focus') {
    clearLighting();
    if (!target) return;
    const svg = ctx.plateSvgHost.querySelector('svg[data-plate="tropical"]');
    const cls = mode === 'pin' ? 'is-pinned' : 'is-focused';

    if (target.kind === 'planet' || target.kind === 'angle') {
      const slug = target.id;
      if (svg) {
        svg.classList.add('has-focus');
        const partners = new Set();
        svg.querySelectorAll(`[data-body="${slug}"]`).forEach((n) => n.classList.add(cls));
        svg.querySelectorAll(`.wheel-angle-ray[data-angle="${slug}"]`).forEach((n) => n.classList.add(cls));
        svg.querySelectorAll('.wheel-aspect-chord').forEach((line) => {
          const pair = (line.getAttribute('data-aspect-pair') || '').split(' ');
          if (pair.includes(slug)) {
            line.classList.add(cls);
            for (const other of pair) if (other && other !== slug) partners.add(other);
          }
        });
        for (const p of partners) {
          svg.querySelectorAll(`[data-body="${p}"]`).forEach((n) => n.classList.add('is-partner'));
        }
      }
      ctx.factsHost.querySelectorAll(`[data-detail="${target.kind}:${slug}"]`).forEach((n) => n.classList.add('row-lit'));
      ctx.factsHost.querySelectorAll('[data-role="astro-aspects-table"] tbody tr').forEach((tr) => {
        const pair = (tr.dataset.bodyId || '').split(' ');
        if (pair.includes(slug)) tr.classList.add('row-lit-related');
      });
      return;
    }

    if (target.kind === 'aspect') {
      const parsed = parseAspectKey(target.id);
      if (!parsed) return;
      const key1 = `${parsed.a}-${parsed.type}-${parsed.b}`;
      const key2 = `${parsed.b}-${parsed.type}-${parsed.a}`;
      if (svg) {
        svg.classList.add('has-focus');
        svg.querySelectorAll(`.wheel-aspect-chord[data-aspect-key="${key1}"], .wheel-aspect-chord[data-aspect-key="${key2}"]`)
          .forEach((n) => n.classList.add(cls));
        for (const body of [parsed.a, parsed.b]) {
          svg.querySelectorAll(`[data-body="${body}"], .wheel-angle-ray[data-angle="${body}"]`)
            .forEach((n) => n.classList.add(cls));
        }
      }
      ctx.factsHost.querySelectorAll(`[data-aspect-key="${key1}"], [data-aspect-key="${key2}"]`)
        .forEach((n) => n.classList.add('row-lit'));
      for (const body of [parsed.a, parsed.b]) {
        ctx.factsHost.querySelectorAll(`[data-role="astro-planets-table"] tbody tr[data-body-id="${body}"]`)
          .forEach((n) => n.classList.add('row-lit-related'));
      }
      return;
    }

    if (target.kind === 'sign') {
      const signSlug = target.id.toLowerCase();
      if (svg) {
        svg.classList.add('has-focus');
        svg.querySelectorAll(`.wheel-sign-wedge[data-sign="${signSlug}"]`).forEach((n) => n.classList.add(cls));
        svg.querySelectorAll(`.wheel-planet[data-sign="${signSlug}"]`).forEach((n) => n.classList.add(cls));
      }
      ctx.factsHost.querySelectorAll(`[data-role="astro-planets-table"] tbody tr[data-sign="${signSlug}"]`)
        .forEach((n) => n.classList.add('row-lit'));
      return;
    }

    if (target.kind === 'house') {
      const h = String(target.id);
      if (svg) {
        svg.classList.add('has-focus');
        svg.querySelectorAll(`.wheel-house-cusp[data-house="${h}"], .wheel-house-num[data-house-num="${h}"]`)
          .forEach((n) => n.classList.add(cls));
        svg.querySelectorAll(`.wheel-planet[data-house="${h}"]`).forEach((n) => n.classList.add(cls));
      }
      ctx.factsHost.querySelectorAll(`.house-cell[data-house="${h}"]`).forEach((n) => n.classList.add('row-lit'));
      ctx.factsHost.querySelectorAll(`[data-role="astro-planets-table"] tbody tr[data-house="${h}"]`)
        .forEach((n) => n.classList.add('row-lit-related'));
      return;
    }

    if (target.kind === 'filter-element' || target.kind === 'filter-modality') {
      const isEl = target.kind === 'filter-element';
      const wanted = target.id;
      const byId = factById();
      const matched = [];
      for (const slug of TROPICAL_PLANET_ORDER.slice(0, 10)) {
        const sign = byId.get(`natal.tropical.${slug}`)?.value?.sign;
        const val = isEl ? SIGN_ELEMENT[sign] : SIGN_MODALITY[sign];
        if (val === wanted) matched.push(slug);
      }
      if (svg && matched.length) {
        svg.classList.add('has-focus');
        for (const slug of matched) {
          svg.querySelectorAll(`.wheel-planet[data-body="${slug}"]`).forEach((n) => n.classList.add(cls));
        }
      }
      for (const slug of matched) {
        ctx.factsHost.querySelectorAll(`[data-role="astro-planets-table"] tbody tr[data-body-id="${slug}"]`)
          .forEach((n) => n.classList.add('row-lit'));
      }
    }
  }

  function syncLighting() {
    if (pinnedTarget && (!hoverTarget || (hoverTarget.kind === pinnedTarget.kind && hoverTarget.id === pinnedTarget.id))) {
      applyHighlight(pinnedTarget, 'pin');
    } else if (hoverTarget) {
      applyHighlight(hoverTarget, 'focus');
    } else if (pinnedTarget) {
      applyHighlight(pinnedTarget, 'pin');
    } else {
      clearLighting();
    }
  }

  function tooltipForTarget(target) {
    const byId = factById();
    if (target.kind === 'planet') {
      const slug = target.id;
      const info = PLANET_INFO[slug];
      if (!info) return null;
      const f = byId.get(`natal.tropical.${slug}`);
      const v = f?.value;
      const sign = v?.sign || (slug === 'south-node' ? southNodeData?.sign : slug === 'chiron' ? chironData?.sign : null);
      const deg = v?.degree ?? (slug === 'south-node' ? southNodeData?.degree : slug === 'chiron' ? chironData?.degree : null);
      const house = v?.house ?? (slug === 'south-node' ? southNodeData?.house : slug === 'chiron' ? chironData?.house : null);
      const signMeta = sign ? SIGN_INFO[sign.toLowerCase()] : null;
      const count = aspectList().filter((a) => a.a === slug || a.b === slug).length;
      const rx = retrogradeMap.get(slug) === true ? ' ℞' : '';
      const subParts = [
        house != null ? `House ${house}` : null,
        signMeta ? `${signMeta.element} · ${signMeta.modality}` : null,
        count ? `${count} ${count === 1 ? 'aspect' : 'aspects'}` : null
      ].filter(Boolean);
      return {
        title: `${info.glyph} ${info.name}${sign ? ` · ${sign}` : ''}${deg != null ? ` ${formatDegree(deg)}` : ''}${rx}`,
        subtitle: subParts.join(' · ') || 'Click for details'
      };
    }

    if (target.kind === 'angle') {
      const slug = target.id;
      const f = byId.get(`natal.tropical.${slug}`);
      const label = slug === 'ascendant' ? 'Ascendant (AC)' : 'Midheaven (MC)';
      const v = f?.value;
      return {
        title: `${label}${v?.sign ? ` · ${v.sign}` : ''}${v?.degree != null ? ` ${formatDegree(v.degree)}` : ''}`,
        subtitle: f?.sensitivity === 'timeSensitive' ? 'Birth-time sensitive · Click for details' : 'Click for details'
      };
    }

    if (target.kind === 'aspect') {
      const parsed = parseAspectKey(target.id);
      if (!parsed) return null;
      const meta = ASPECT_INFO[parsed.type];
      const match = aspectList().find((a) =>
        a.aspect === parsed.type && ((a.a === parsed.a && a.b === parsed.b) || (a.a === parsed.b && a.b === parsed.a))
      );
      const gA = PLANET_INFO[parsed.a]?.glyph ? `${PLANET_INFO[parsed.a].glyph} ` : '';
      const gB = PLANET_INFO[parsed.b]?.glyph ? `${PLANET_INFO[parsed.b].glyph} ` : '';
      const k1 = `${parsed.a}|${parsed.b}|${parsed.type}`;
      const k2 = `${parsed.b}|${parsed.a}|${parsed.type}`;
      const applying = aspectPhaseMap.has(k1) ? aspectPhaseMap.get(k1) : aspectPhaseMap.get(k2);
      const phaseTxt = typeof applying === 'boolean' ? (applying ? ' · Applying' : ' · Separating') : '';
      return {
        title: `${gA}${bodyWord(parsed.a)} ${meta?.glyph || ''} ${gB}${bodyWord(parsed.b)}`,
        subtitle: `${meta?.name || parsed.type}${match?.orbDeg != null ? ` (${Number(match.orbDeg).toFixed(2)}°${phaseTxt})` : ''}`
      };
    }

    if (target.kind === 'sign') {
      const info = SIGN_INFO[target.id.toLowerCase()];
      if (!info) return null;
      let count = 0;
      for (const slug of TROPICAL_PLANET_ORDER) {
        if (byId.get(`natal.tropical.${slug}`)?.value?.sign?.toLowerCase() === target.id.toLowerCase()) count++;
      }
      return {
        title: `${info.glyph} ${info.name}`,
        subtitle: `${info.element} · ${info.modality} · Ruled by ${PLANET_INFO[info.traditionalRuler].name}${count ? ` · ${count} ${count === 1 ? 'planet' : 'planets'}` : ''}`
      };
    }

    if (target.kind === 'house') {
      const n = Number(target.id);
      const info = HOUSE_INFO[n];
      if (!info) return null;
      const housesFact = byId.get('natal.tropical.houses');
      const sign = housesFact?.value?.signs?.[n - 1] || null;
      return {
        title: `${info.ordinal} House · ${info.domain}`,
        subtitle: sign ? `Cusp in ${sign} · ${info.type}` : info.type
      };
    }

    return null;
  }

  function buildFactsPanel(lead = null) {
    const byId = factById();
    const sunFact = byId.get('natal.tropical.sun');
    const moonFact = byId.get('natal.tropical.moon');
    const ascFact = byId.get('natal.tropical.ascendant');
    const mcFact = byId.get('natal.tropical.midheaven');
    const housesFact = byId.get('natal.tropical.houses');
    const hasHouses = Boolean(housesFact?.value?.signs?.length);

    const signDegText = (f) => {
      if (!f) return 'Needs birth time';
      if (f.value?.sign) {
        return `${f.value.sign}${f.value.degree != null ? ` ${formatDegree(f.value.degree)}` : ''}`;
      }
      return formatFact(f);
    };

    const kvRowInteractive = (label, value, { tabular = false, ts = false, detail = null, bodyId = null } = {}) => {
      const attrs = {
        className: `fact-kv-row${detail ? ' is-interactive' : ''}`,
        ...(detail ? { tabindex: '0', role: 'button' } : {}),
        dataset: {
          ...(detail ? { detail } : {}),
          ...(bodyId ? { bodyId } : {})
        }
      };
      return el('div', attrs,
        el('dt', { className: 'fact-kv-key' }, label),
        el('dd', { className: `fact-kv-val${tabular ? ' tabular' : ''}${ts ? ' fact-ts' : ''}` }, value)
      );
    };

    const sunSens = planetFieldSensitivity(sunFact);
    const moonSens = planetFieldSensitivity(moonFact);
    const summaryDl = el('dl', { className: 'fact-kv-list', dataset: { role: 'astro-summary' } },
      kvRowInteractive('Sun', signDegText(sunFact), { tabular: true, ts: sunSens.signTs, detail: 'planet:sun', bodyId: 'sun' }),
      kvRowInteractive('Moon', signDegText(moonFact), { tabular: true, ts: moonSens.signTs, detail: 'planet:moon', bodyId: 'moon' }),
      kvRowInteractive('Rising', ascFact ? signDegText(ascFact) : 'Needs birth time', { tabular: true, ts: ascFact?.sensitivity === 'timeSensitive', detail: 'angle:ascendant', bodyId: 'ascendant' }),
      mcFact ? kvRowInteractive('Midheaven', signDegText(mcFact), { tabular: true, ts: mcFact?.sensitivity === 'timeSensitive', detail: 'angle:midheaven', bodyId: 'midheaven' }) : null
    );

    const allAspects = aspectList();
    const computed = ctx.contractPerson
      ? computeAstroMotionAndPhases(ctx.contractPerson, allAspects, ctx.chartEnv)
      : { retrogradeMap: new Map(), aspectPhaseMap: new Map(), birthUtMs: null };
    retrogradeMap = computed.retrogradeMap;
    aspectPhaseMap = computed.aspectPhaseMap;

    const motionTextFor = (slug) => {
      if (slug === 'sun' || slug === 'moon') return '—';
      if (!retrogradeMap.has(slug)) return '—';
      return retrogradeMap.get(slug) ? 'Retrograde' : 'Direct';
    };

    const planetRows = TROPICAL_PLANET_ORDER.map((slug) => {
      const f = byId.get(`natal.tropical.${slug}`);
      const { signTs, houseTs } = planetFieldSensitivity(f);
      const sign = f?.value?.sign || (f?.alternatives?.length ? [...new Set(f.alternatives.map((a) => a?.sign).filter(Boolean))].join(' / ') : '—');
      const deg = f?.value?.degree != null ? formatDegree(f.value.degree) : '—';
      const house = f?.value?.house != null ? String(f.value.house) : '—';
      const motionText = motionTextFor(slug);
      const isRx = motionText === 'Retrograde';
      const rxCell = el('td', {
        className: `tabular${isRx ? '' : ' muted'}`,
        dataset: { rxCell: slug }
      }, motionText);
      return el('tr', {
        className: 'is-interactive',
        tabindex: '0',
        role: 'button',
        dataset: {
          detail: `planet:${slug}`,
          bodyId: slug,
          sign: f?.value?.sign ? f.value.sign.toLowerCase() : '',
          house: f?.value?.house != null ? String(f.value.house) : ''
        }
      },
        el('td', { className: 'fact-body-cell' }, bodyWord(slug)),
        el('td', { className: signTs ? 'is-ts' : '' }, sign),
        el('td', { className: 'tabular' }, deg),
        hasHouses ? el('td', { className: `tabular${houseTs ? ' is-ts' : ''}` }, house) : null,
        rxCell
      );
    });

    // South Node
    southNodeData = null;
    const nnFact = byId.get('natal.tropical.north-node');
    if (nnFact?.value?.longitude != null) {
      const snLon = (nnFact.value.longitude + 180) % 360;
      const snSign = ZODIAC_SIGNS[Math.floor(snLon / 30)];
      const snDegNum = snLon % 30;
      const snDeg = formatDegree(snDegNum);
      const snHouse = hasHouses ? houseForLon(snLon, housesFact) : null;
      const { signTs, houseTs } = planetFieldSensitivity(nnFact);
      southNodeData = { sign: snSign, degree: snDegNum, longitude: snLon, house: snHouse, signTs, houseTs, alternatives: [] };
      const snMotion = motionTextFor('south-node');
      const snRxCell = el('td', { className: `tabular${snMotion === 'Retrograde' ? '' : ' muted'}`, dataset: { rxCell: 'south-node' } }, snMotion);
      planetRows.push(
        el('tr', {
          className: 'is-interactive',
          tabindex: '0',
          role: 'button',
          dataset: {
            detail: 'planet:south-node',
            bodyId: 'south-node',
            sign: snSign.toLowerCase(),
            house: snHouse != null ? String(snHouse) : ''
          }
        },
          el('td', { className: 'fact-body-cell' }, 'South Node'),
          el('td', { className: signTs ? 'is-ts' : '' }, snSign),
          el('td', { className: 'tabular' }, snDeg),
          hasHouses ? el('td', { className: `tabular${houseTs ? ' is-ts' : ''}` }, snHouse != null ? String(snHouse) : '—') : null,
          snRxCell
        )
      );
    }

    // Chiron (1950–2050, ~0.5° precision shown to whole degree)
    chironData = null;
    const birthUt = computed.birthUtMs ?? nominalBirthUtMs(ctx.contractPerson);
    const birthYear = Number(String(ctx.contractPerson?.date || '').slice(0, 4));
    if (birthUt != null && birthYear >= 1950 && birthYear <= 2050) {
      try {
        const exact = ctx.contractPerson.time?.certainty === 'exact';
        const cLon = chironLongitude(birthUt);
        const cEarly = chironLongitude(birthUt - 43_200_000);
        const cLate = chironLongitude(birthUt + 43_200_000);
        if ([cLon, cEarly, cLate].every(Number.isFinite)) {
          const signOf = (lon) => ZODIAC_SIGNS[Math.floor((((lon % 360) + 360) % 360) / 30)];
          const signSteady = signOf(cEarly) === signOf(cLate);
          const cSign = exact || signSteady ? signOf(cLon) : '—';
          const cDegNum = ((cLon % 30) + 30) % 30;
          const cDeg = exact ? `${Math.floor(cDegNum)}°` : '—';
          const cHouse = exact && hasHouses ? houseForLon(cLon, housesFact) : null;
          let cDelta = cLate - cEarly;
          if (cDelta > 180) cDelta -= 360;
          if (cDelta < -180) cDelta += 360;
          const cRx = cDelta < 0;
          const cHouseTs = hasHouses && ascFact?.sensitivity === 'timeSensitive';
          retrogradeMap.set('chiron', cRx);
          chironData = {
            sign: cSign !== '—' ? cSign : null,
            degree: exact ? cDegNum : null,
            longitude: exact ? cLon : null,
            house: cHouse,
            retrograde: cRx,
            signTs: !signSteady,
            houseTs: cHouseTs,
            alternatives: []
          };
          planetRows.push(
            el('tr', {
              className: 'is-interactive',
              tabindex: '0',
              role: 'button',
              dataset: {
                detail: 'planet:chiron',
                bodyId: 'chiron',
                sign: cSign !== '—' ? cSign.toLowerCase() : '',
                house: cHouse != null ? String(cHouse) : ''
              }
            },
              el('td', { className: 'fact-body-cell' }, 'Chiron'),
              el('td', { className: signSteady ? '' : 'is-ts' }, cSign),
              el('td', { className: 'tabular', title: 'Chiron is computed to ~0.5° precision (1950–2050)' }, cDeg),
              hasHouses ? el('td', { className: `tabular${cHouseTs ? ' is-ts' : ''}` }, cHouse != null ? String(cHouse) : '—') : null,
              el('td', { className: `tabular${cRx ? '' : ' muted'}`, dataset: { rxCell: 'chiron' } }, cRx ? 'Retrograde' : 'Direct')
            )
          );
        }
      } catch {}
    }

    const planetSection = el('div', { className: 'fact-section' },
      el('div', { className: 'fact-section-head' }, 'Planets'),
      el('div', { className: 'table-scroll' },
        el('table', { className: 'facts-table', dataset: { role: 'astro-planets-table' } },
          el('thead', {},
            el('tr', {},
              el('th', {}, 'Body'),
              el('th', {}, 'Sign'),
              el('th', {}, 'Deg'),
              hasHouses ? el('th', {}, 'House') : null,
              el('th', {}, 'Motion')
            )
          ),
          el('tbody', {}, ...planetRows)
        )
      )
    );

    // Elements & Modalities interactive highlight chips
    const elements = { Fire: 0, Earth: 0, Air: 0, Water: 0 };
    const modalities = { Cardinal: 0, Fixed: 0, Mutable: 0 };
    for (const slug of TROPICAL_PLANET_ORDER.slice(0, 10)) {
      const sign = byId.get(`natal.tropical.${slug}`)?.value?.sign;
      if (sign && SIGN_ELEMENT[sign]) elements[SIGN_ELEMENT[sign]]++;
      if (sign && SIGN_MODALITY[sign]) modalities[SIGN_MODALITY[sign]]++;
    }
    const balanceSection = el('div', { className: 'fact-section' },
      el('div', { className: 'fact-section-head' }, 'Elements & Modalities'),
      el('div', { className: 'fact-chip-row', dataset: { role: 'astro-elements' } },
        ...Object.entries(elements).map(([k, v]) => el('button', {
          type: 'button',
          className: 'fact-chip-btn tabular',
          dataset: { filterKind: 'filter-element', filterVal: k }
        }, `${k} ${v}`))
      ),
      el('div', { className: 'fact-chip-row', dataset: { role: 'astro-modalities' } },
        ...Object.entries(modalities).map(([k, v]) => el('button', {
          type: 'button',
          className: 'fact-chip-btn tabular',
          dataset: { filterKind: 'filter-modality', filterVal: k }
        }, `${k} ${v}`))
      )
    );

    // Major Aspects table
    const aspects = allAspects.slice(0, 18);
    const aspectsSection = el('div', { className: 'fact-section' },
      el('div', { className: 'fact-section-head' }, `Major Aspects (${aspects.length})`),
      aspects.length
        ? el('div', { className: 'table-scroll' },
            el('table', { className: 'facts-table', dataset: { role: 'astro-aspects-table' } },
              el('thead', {},
                el('tr', {},
                  el('th', {}, 'Aspect'),
                  el('th', {}, 'Orb'),
                  el('th', {}, 'Phase')
                )
              ),
              el('tbody', {},
                ...aspects.map((a) => {
                  const key = `${a.a}-${a.aspect}-${a.b}`;
                  const mapK = `${a.a}|${a.b}|${a.aspect}`;
                  const applying = aspectPhaseMap.has(mapK) ? aspectPhaseMap.get(mapK) : (typeof a.applying === 'boolean' ? a.applying : null);
                  const phaseCell = el('td', { className: 'tabular muted' },
                    typeof applying === 'boolean' ? (applying ? 'App' : 'Sep') : '—'
                  );
                  return el('tr', {
                    className: 'is-interactive',
                    tabindex: '0',
                    role: 'button',
                    dataset: {
                      detail: `aspect:${key}`,
                      aspectKey: key,
                      bodyId: `${a.a} ${a.b}`
                    }
                  },
                    el('td', {}, `${bodyWord(a.a)} ${ASPECT_INFO[a.aspect]?.glyph || a.aspect} ${bodyWord(a.b)}`),
                    el('td', { className: 'tabular' }, `${Number(a.orbDeg).toFixed(2)}°`),
                    phaseCell
                  );
                })
              )
            )
          )
        : el('p', { className: 'small muted' }, 'No major aspects within orb.')
    );

    // House cusps grid
    let housesSection = null;
    if (hasHouses) {
      const signs = housesFact.value.signs;
      const cusps = housesFact.value.cusps || [];
      const rows = signs.map((sign, idx) => {
        const hNum = idx + 1;
        const cuspLon = cusps[idx];
        const degInSign = typeof cuspLon === 'number' ? formatDegree(((cuspLon % 30) + 30) % 30) : '0°00′';
        return el('div', {
          className: 'house-cell is-interactive tabular',
          tabindex: '0',
          role: 'button',
          dataset: { detail: `house:${hNum}`, house: String(hNum) }
        },
          el('span', { className: 'house-num' }, String(hNum)),
          el('span', {}, `${sign} ${degInSign}`)
        );
      });
      const fallbackText = houseSystemFallbackText(houseSystem, housesFact.value.system);
      housesSection = el('div', { className: 'fact-section' },
        el('div', { className: 'fact-section-head' }, `House Cusps (${formatHouseSystem(housesFact.value.system || houseSystem)})`),
        fallbackText
          ? el('p', { className: 'small muted house-fallback-note', dataset: { role: 'house-system-fallback-note' } }, fallbackText)
          : null,
        el('div', { className: 'houses-grid', dataset: { role: 'astro-houses-grid' } }, ...rows)
      );
    }

    const profection = ctx.chartEnv.data?.profection || null;
    const hasExactTimeAndPlace = ctx.contractPerson?.time?.certainty === 'exact'
      && Boolean(ctx.contractPerson.time.time)
      && Number.isFinite(ctx.contractPerson?.lat)
      && Number.isFinite(ctx.contractPerson?.lon);
    const profectionOmittedReason = !profection
      && hasExactTimeAndPlace
      && isRisingCuspUncertain(ctx.chartEnv.data?.facts || [])
      ? 'cusp-uncertain'
      : null;
    const profectionCard = buildProfectionCard(profection, {
      interactivePlanet: true,
      asOf: ctx.chartEnv.asOf,
      birthDate: ctx.contractPerson?.date,
      omittedReason: profectionOmittedReason
    });

    const panel = el('div', { className: 'base-facts-panel', dataset: { role: 'base-facts', system: 'tropical' } },
      lead,
      summaryDl,
      profectionCard,
      planetSection,
      balanceSection,
      aspectsSection,
      housesSection
    );

    return panel;
  }

  function paint() {
    clear(ctx.plateControlsHost);
    clear(ctx.factsHost);

    ctx.setRenderPlate((o) => renderPlateSvg(o));
    mountSvg(ctx.plateSvgHost, renderPlateSvg({
      bare: true,
      frameless: true,
      theme: ctx.getTheme()
    }));

    const houseSelect = el('select', {
      className: 'select select-compact',
      'aria-label': 'Tropical house system',
      dataset: { control: 'house-system' },
      onChange: (e) => {
        houseSystem = e.target.value;
        updatePrefs({ houseSystem });
        ctx.recomputeEnv({ houseSystem });
        paint();
        refreshDetail('tropical');
      }
    },
      el('option', { value: 'whole-sign', selected: houseSystem === 'whole-sign' }, 'Whole Sign'),
      el('option', { value: 'placidus', selected: houseSystem === 'placidus' }, 'Placidus')
    );

    const housesFact = factById().get('natal.tropical.houses');
    const fallbackText = housesFact?.value?.signs?.length
      ? houseSystemFallbackText(houseSystem, housesFact.value.system)
      : null;

    ctx.plateControlsHost.append(
      el('span', { className: 'badge' }, 'Tropical zodiac'),
      houseSelect
    );
    if (fallbackText) {
      ctx.plateControlsHost.append(
        el('p', {
          className: 'small muted house-fallback-note',
          role: 'status',
          dataset: { role: 'house-system-fallback-note' }
        }, fallbackText)
      );
    }
    // Start Here leads the facts panel, as on Human Design.
    ctx.factsHost.append(buildFactsPanel(
      renderStartHereCard({ system: 'tropical', heading: 'Astrology', steps: () => buildAstrologySteps(ctx.chartEnv) })
    ));
    syncLighting();
  }

  // Delegated SVG hover & tooltips (mouse/pen only)
  function onSvgPointerOver(e) {
    if (e.pointerType === 'touch') return;
    const hit = e.target?.closest?.('[data-detail]');
    const parsed = parseDetailToken(hit?.getAttribute?.('data-detail'));
    if (!parsed) return;
    hoverTarget = parsed;
    syncLighting();
    const tip = tooltipForTarget(parsed);
    if (tip) showTooltip(e, tip);
  }
  function onSvgPointerMove(e) {
    if (e.pointerType === 'touch') return;
    moveTooltip(e);
  }
  function onSvgPointerOut(e) {
    const nextHit = e.relatedTarget?.closest?.('[data-detail]');
    if (nextHit && ctx.plateSvgHost.contains(nextHit)) return;
    hoverTarget = null;
    hideTooltip();
    syncLighting();
  }

  // Delegated Base Facts hover sync (table rows, KV rows, house cells, element/modality chips)
  function onFactsPointerOver(e) {
    if (e.pointerType === 'touch') return;
    const filterBtn = e.target?.closest?.('[data-filter-kind]');
    if (filterBtn) {
      hoverTarget = { kind: filterBtn.dataset.filterKind, id: filterBtn.dataset.filterVal };
      syncLighting();
      return;
    }
    const row = e.target?.closest?.('[data-detail]');
    const parsed = parseDetailToken(row?.dataset?.detail || row?.getAttribute?.('data-detail'));
    if (!parsed) return;
    hoverTarget = parsed;
    syncLighting();
  }
  function onFactsPointerOut(e) {
    const next = e.relatedTarget?.closest?.('[data-detail], [data-filter-kind]');
    if (next && ctx.factsHost.contains(next)) return;
    hoverTarget = null;
    syncLighting();
  }
  function onFactsClick(e) {
    const filterBtn = e.target?.closest?.('[data-filter-kind]');
    if (!filterBtn) return;
    const target = { kind: filterBtn.dataset.filterKind, id: filterBtn.dataset.filterVal };
    const same = pinnedTarget?.kind === target.kind && pinnedTarget?.id === target.id;
    pinnedTarget = same ? null : target;
    ctx.factsHost.querySelectorAll('[data-filter-kind]').forEach((b) => {
      b.classList.toggle('row-lit', Boolean(pinnedTarget && b.dataset.filterKind === pinnedTarget.kind && b.dataset.filterVal === pinnedTarget.id));
    });
    syncLighting();
  }

  ctx.plateSvgHost.addEventListener('pointerover', onSvgPointerOver);
  ctx.plateSvgHost.addEventListener('pointermove', onSvgPointerMove);
  ctx.plateSvgHost.addEventListener('pointerout', onSvgPointerOut);
  ctx.factsHost.addEventListener('pointerover', onFactsPointerOver);
  ctx.factsHost.addEventListener('pointerout', onFactsPointerOut);
  ctx.factsHost.addEventListener('click', onFactsClick);

  registerScope('tropical', {
    context: () => ({
      env: ctx.chartEnv,
      houseSystem,
      retrogradeMap,
      aspectPhaseMap,
      southNode: southNodeData,
      chiron: chironData,
      thread: ctx.thread
    }),
    onShow(_entry, result) {
      pinnedTarget = result?.pin || null;
      syncLighting();
    },
    onClose() {
      pinnedTarget = null;
      syncLighting();
    }
  });

  paint();

  return {
    refreshTheme() {
      mountSvg(ctx.plateSvgHost, renderPlateSvg({
        bare: true,
        frameless: true,
        theme: ctx.getTheme()
      }));
      syncLighting();
    },
    destroy() {
      ctx.plateSvgHost.removeEventListener('pointerover', onSvgPointerOver);
      ctx.plateSvgHost.removeEventListener('pointermove', onSvgPointerMove);
      ctx.plateSvgHost.removeEventListener('pointerout', onSvgPointerOut);
      ctx.factsHost.removeEventListener('pointerover', onFactsPointerOver);
      ctx.factsHost.removeEventListener('pointerout', onFactsPointerOut);
      ctx.factsHost.removeEventListener('click', onFactsClick);
      hideTooltip();
      unregisterScope('tropical');
    }
  };
}
