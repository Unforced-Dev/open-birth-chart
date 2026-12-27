/**
 * Vedic (Jyotish) Interactive Single-System View Adapter — D1 (Rāśi) & D9 (Navamsha).
 *
 * Features:
 * - Segmented `D1 (Rāśi) | D9 (Navamsha)` toggle alongside `South Indian | North Indian` selector
 * - Native dark-theme SVG rendering via `@natal/plates/vedic`
 * - Hover lighting of Grahas, Rāśi cells, and Dasha lords (CSS classes only; 0 inline styles)
 * - Viewport-clamped hover tooltips via `tooltip.js`
 * - Bidirectional chart <-> Base Facts & Dasha row highlighting (`.row-lit`)
 * - Slide-in Detail Panel (`registerScope('vedic', ...)`) with pinned-lit active state
 */

import { renderVedicPlate, computeNavamsha, RASHI, WESTERN_RASHI } from '@natal/plates/vedic';
import { formatDegree } from '@natal/plates/wheel';
import { computePerson, formatFact } from '@natal/contract';
import { RASHIS } from 'natalengine';
import '../../styles/astro-vedic.css';
import { GRAHA_INFO, buildDashaSchedule } from '../../lib/details/vedic-details.js';
import { vakriFromCalc, vakriMark } from '../../lib/vedic-motion.js';
import { renderStartHereCard, buildVedicSteps } from '../../lib/start-here.js';
import { registerScope, unregisterScope, refreshDetail } from '../../lib/detail-panel.js';
import { showTooltip, moveTooltip, hideTooltip } from '../../lib/tooltip.js';
import { el, clear, mountSvg } from '../../lib/dom.js';
import { bodyWord, periodDates, periodTitle, titleCase } from '../../lib/human.js';
import { getState, updatePrefs } from '../../lib/store.js';

const VEDIC_GRAHA_ORDER = Object.freeze([
  'sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'rahu', 'ketu'
]);

function normSlug(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function formatMonthYear(ms) {
  const d = new Date(ms);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function parseDetailToken(str) {
  if (!str || typeof str !== 'string') return null;
  const i = str.indexOf(':');
  if (i <= 0) return null;
  return { kind: str.slice(0, i), id: str.slice(i + 1) };
}

export function mountVedicSystem(ctx) {
  let vedicStyle = getState().prefs.vedicStyle || 'south';
  let vedicDivision = getState().prefs.vedicDivision === 'd9' ? 'd9' : 'd1';
  let timingEraCache = undefined;
  let dashaHostRef = null;
  let retrogradeMap = new Map();
  let pinnedTarget = null; // { kind, id, rashi?, grahas? }
  let hoverTarget = null;
  let probeSeq = 0;
  let startHere = null; // its third step (the current period) fills in when the era arrives

  function factById() {
    return new Map((ctx.chartEnv.data?.facts || []).map((f) => [f.id, f]));
  }

  function currentD9() {
    return computeNavamsha(ctx.chartEnv);
  }

  function renderPlateSvg(opts = {}) {
    const timingHero = ctx.getTimingHero?.();
    return renderVedicPlate(ctx.chartEnv, {
      style: vedicStyle,
      division: vedicDivision,
      varga: vedicDivision.toUpperCase(),
      ...(timingHero ? { timing: timingHero } : {}),
      showName: false,
      ...opts
    });
  }

  function activeRashiOfGraha(slug) {
    if (vedicDivision === 'd9') {
      return currentD9()?.grahas?.[slug]?.sign?.toLowerCase() || null;
    }
    const f = factById().get(`natal.vedic.${slug}`);
    return f?.value?.sign?.toLowerCase() || null;
  }

  function activeLagnaRashi() {
    if (vedicDivision === 'd9') {
      return currentD9()?.lagna?.sign?.toLowerCase() || null;
    }
    return factById().get('natal.vedic.ascendant')?.value?.sign?.toLowerCase() || null;
  }

  function clearLighting() {
    const svg = ctx.plateSvgHost.querySelector('svg[data-plate="vedic"]');
    if (svg) {
      svg.classList.remove('has-focus');
      svg.querySelectorAll('.is-focused, .is-pinned').forEach((n) => {
        n.classList.remove('is-focused', 'is-pinned');
      });
    }
    ctx.factsHost.querySelectorAll('.row-lit, .row-lit-related').forEach((n) => {
      n.classList.remove('row-lit', 'row-lit-related');
    });
  }

  function applyHighlight(target, mode = 'focus') {
    clearLighting();
    if (!target) return;
    const svg = ctx.plateSvgHost.querySelector('svg[data-plate="vedic"]');
    const cls = mode === 'pin' ? 'is-pinned' : 'is-focused';

    if (target.kind === 'graha') {
      const slug = target.id;
      const rashiSlug = target.rashi || activeRashiOfGraha(slug);
      if (svg) {
        svg.classList.add('has-focus');
        svg.querySelectorAll(`.vedic-graha-label[data-graha="${slug}"]`).forEach((n) => n.classList.add(cls));
        if (rashiSlug) {
          svg.querySelectorAll(`.vedic-rashi-cell[data-sign="${rashiSlug}"], .vedic-north-cell[data-sign="${rashiSlug}"]`)
            .forEach((n) => n.classList.add(cls));
        }
      }
      ctx.factsHost.querySelectorAll(`[data-role="vedic-graha-table"] tbody tr[data-graha="${slug}"]`)
        .forEach((n) => n.classList.add('row-lit'));
      ctx.factsHost.querySelectorAll(`.fact-chip-btn[data-detail="graha:${slug}"]`)
        .forEach((n) => n.classList.add('row-lit'));
      ctx.factsHost.querySelectorAll(`[data-role="vedic-dasha-timeline"] tbody tr[data-graha="${slug}"]`)
        .forEach((n) => n.classList.add('row-lit-related'));
      return;
    }

    if (target.kind === 'rashi') {
      const rashiSlug = target.id.toLowerCase();
      if (svg) {
        svg.classList.add('has-focus');
        svg.querySelectorAll(`.vedic-rashi-cell[data-sign="${rashiSlug}"], .vedic-north-cell[data-sign="${rashiSlug}"]`)
          .forEach((n) => n.classList.add(cls));
        const occupantGrahas = [];
        for (const g of VEDIC_GRAHA_ORDER) {
          if (activeRashiOfGraha(g) === rashiSlug) {
            occupantGrahas.push(g);
            svg.querySelectorAll(`.vedic-graha-label[data-graha="${g}"]`).forEach((n) => n.classList.add(cls));
          }
        }
        for (const g of occupantGrahas) {
          ctx.factsHost.querySelectorAll(`[data-role="vedic-graha-table"] tbody tr[data-graha="${g}"]`)
            .forEach((n) => n.classList.add('row-lit'));
        }
      }
      if (activeLagnaRashi() === rashiSlug) {
        ctx.factsHost.querySelectorAll('[data-detail="lagna:self"]').forEach((n) => n.classList.add('row-lit-related'));
      }
      return;
    }

    if (target.kind === 'lagna') {
      const rashiSlug = activeLagnaRashi();
      if (svg) {
        svg.classList.add('has-focus');
        svg.querySelectorAll('.vedic-lagna-label').forEach((n) => n.classList.add(cls));
        if (rashiSlug) {
          svg.querySelectorAll(`.vedic-rashi-cell[data-sign="${rashiSlug}"], .vedic-north-cell[data-sign="${rashiSlug}"]`)
            .forEach((n) => n.classList.add(cls));
        }
      }
      ctx.factsHost.querySelectorAll('[data-detail="lagna:self"]').forEach((n) => n.classList.add('row-lit'));
      return;
    }

    if (target.kind === 'nakshatra') {
      const nakSlug = normSlug(target.id);
      const byId = factById();
      const matched = [];
      for (const g of VEDIC_GRAHA_ORDER) {
        const f = byId.get(`natal.vedic.${g}`);
        if (f?.value?.nakshatra && normSlug(f.value.nakshatra) === nakSlug) matched.push(g);
      }
      if (svg && matched.length) {
        svg.classList.add('has-focus');
        for (const g of matched) {
          svg.querySelectorAll(`.vedic-graha-label[data-graha="${g}"]`).forEach((n) => n.classList.add(cls));
          const r = activeRashiOfGraha(g);
          if (r) {
            svg.querySelectorAll(`.vedic-rashi-cell[data-sign="${r}"], .vedic-north-cell[data-sign="${r}"]`)
              .forEach((n) => n.classList.add(cls));
          }
        }
      }
      for (const g of matched) {
        ctx.factsHost.querySelectorAll(`[data-role="vedic-graha-table"] tbody tr[data-graha="${g}"]`)
          .forEach((n) => n.classList.add('row-lit'));
      }
      ctx.factsHost.querySelectorAll(`[data-detail="nakshatra:${nakSlug}"]`).forEach((n) => n.classList.add('row-lit'));
      return;
    }

    if (target.kind === 'dasha' || target.kind === 'antardasha') {
      const lord = target.kind === 'antardasha' ? target.id.split('.')[1] : target.id;
      const slug = normSlug(lord);
      const rashiSlug = activeRashiOfGraha(slug);
      if (svg && slug) {
        svg.classList.add('has-focus');
        svg.querySelectorAll(`.vedic-graha-label[data-graha="${slug}"]`).forEach((n) => n.classList.add(cls));
        if (rashiSlug) {
          svg.querySelectorAll(`.vedic-rashi-cell[data-sign="${rashiSlug}"], .vedic-north-cell[data-sign="${rashiSlug}"]`)
            .forEach((n) => n.classList.add(cls));
        }
      }
      ctx.factsHost.querySelectorAll(`[data-detail="${target.kind}:${target.id}"]`).forEach((n) => n.classList.add('row-lit'));
      if (slug) {
        ctx.factsHost.querySelectorAll(`[data-role="vedic-graha-table"] tbody tr[data-graha="${slug}"]`)
          .forEach((n) => n.classList.add('row-lit-related'));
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
    const d9 = currentD9();

    if (target.kind === 'graha') {
      const slug = target.id;
      const info = GRAHA_INFO[slug];
      if (!info) return null;
      const f = byId.get(`natal.vedic.${slug}`);
      const v = f?.value;
      const g9 = d9?.grahas?.[slug];
      const deg = v?.degree != null ? ` ${formatDegree(v.degree)}` : '';
      const subParts = [
        v?.nakshatra ? `${v.nakshatra}${v.pada ? ` P${v.pada}` : ''}${v.nakshatraLord ? ` (${v.nakshatraLord})` : ''}` : null,
        g9?.sign ? `D9 ${g9.sign}${g9.vargottama ? ' (Vargottama)' : ''}` : null
      ].filter(Boolean);
      return {
        title: `${info.abbr} ${info.name}${v?.sign ? ` · ${v.sign}${deg}` : ''}`,
        subtitle: subParts.join(' · ') || 'Click for details'
      };
    }

    if (target.kind === 'rashi') {
      const idx = RASHI.findIndex((r) => r.toLowerCase() === target.id.toLowerCase());
      if (idx < 0) return null;
      const eng = RASHIS[idx] || {};
      const lagnaSlug = activeLagnaRashi();
      const lagnaIdx = lagnaSlug ? RASHI.findIndex((r) => r.toLowerCase() === lagnaSlug) : -1;
      const houseNo = lagnaIdx >= 0 ? ((idx - lagnaIdx + 12) % 12) + 1 : null;
      const occ = VEDIC_GRAHA_ORDER.filter((g) => activeRashiOfGraha(g) === target.id.toLowerCase());
      const subParts = [
        houseNo != null ? `House ${houseNo}` : null,
        eng.ruler ? `Ruled by ${eng.ruler}` : null,
        occ.length ? `${occ.length} ${occ.length === 1 ? 'graha' : 'grahas'}` : null
      ].filter(Boolean);
      return {
        title: `${RASHI[idx]} (${WESTERN_RASHI[idx]})`,
        subtitle: subParts.join(' · ') || 'Click for details'
      };
    }

    if (target.kind === 'lagna') {
      if (vedicDivision === 'd9') {
        const l9 = d9?.lagna;
        return {
          title: l9 ? `D9 Lagna · ${l9.sign} (${l9.westernName})` : 'D9 Lagna · Needs exact time',
          subtitle: l9?.sensitivity === 'timeSensitive'
            ? `${ctx.chartEnv?.uncertainty?.birthTime?.certainty === 'exact' ? 'Near a boundary' : 'Time-sensitive'} (±15 min: ${l9.alternatives.join(' / ')})`
            : 'Navamsha Ascendant · Click for details'
        };
      }
      const asc = byId.get('natal.vedic.ascendant');
      return {
        title: asc?.value?.sign ? `Lagna · ${asc.value.sign}${asc.value.degree != null ? ` ${formatDegree(asc.value.degree)}` : ''}` : 'Lagna · Needs birth time',
        subtitle: 'Whole-Sign House 1 · Click for details'
      };
    }

    return null;
  }

  function renderDashaBlock(host, era) {
    clear(host);
    host.append(el('div', { className: 'fact-section-head' }, 'Vimshottari Dasha'));
    if (era === undefined) {
      host.append(el('p', { className: 'small muted' }, 'Computing current period…'));
      return;
    }
    if (!era) {
      host.append(el('p', { className: 'small muted' }, 'Needs a closer birth time to determine the Moon’s Vimshottari period.'));
      return;
    }
    const mahaLord = normSlug(era.mahadasha?.lord || era.mahadasha?.value || '');
    const antarLord = normSlug(era.antardasha?.lord || era.antardasha?.value || '');
    host.append(
      el('dl', { className: 'fact-kv-list' },
        el('div', {
          className: `fact-kv-row${mahaLord ? ' is-interactive' : ''}`,
          ...(mahaLord ? { tabindex: '0', role: 'button' } : {}),
          dataset: mahaLord ? { detail: `dasha:${mahaLord}`, graha: mahaLord } : {}
        },
          el('dt', { className: 'fact-kv-key' }, 'Mahadasha'),
          el('dd', { className: 'fact-kv-val tabular' }, `${periodTitle(era.mahadasha, '')} · ${periodDates(era.mahadasha)}`)
        ),
        era.antardasha
          ? el('div', {
              className: `fact-kv-row${mahaLord && antarLord ? ' is-interactive' : ''}`,
              ...(mahaLord && antarLord ? { tabindex: '0', role: 'button' } : {}),
              dataset: mahaLord && antarLord ? { detail: `antardasha:${mahaLord}.${antarLord}`, graha: antarLord } : {}
            },
              el('dt', { className: 'fact-kv-key' }, 'Antardasha'),
              el('dd', { className: 'fact-kv-val tabular' }, `${periodTitle(era.antardasha, '')} · ${periodDates(era.antardasha)}`)
            )
          : null
      )
    );
    const seq = buildDashaSchedule(era).slice(0, 4);
    if (seq.length && seq[0].startMs != null) {
      host.append(
        el('div', { className: 'table-scroll' },
          el('table', { className: 'facts-table', dataset: { role: 'vedic-dasha-timeline' } },
            el('thead', {},
              el('tr', {},
                el('th', {}, 'Mahadasha'),
                el('th', {}, 'Span'),
                el('th', {}, 'Cycle')
              )
            ),
            el('tbody', {},
              ...seq.map((p) => el('tr', {
                className: `is-interactive${p.current ? ' dasha-row-active' : ''}`,
                tabindex: '0',
                role: 'button',
                dataset: { detail: `dasha:${p.lord}`, graha: p.lord }
              },
                el('td', { className: 'fact-body-cell' }, `${titleCase(p.lord)}${p.current ? ' · Now' : ''}`),
                el('td', { className: 'tabular' }, `${formatMonthYear(p.startMs)} – ${formatMonthYear(p.endMs)}`),
                el('td', { className: 'tabular muted' }, `${p.years}y`)
              ))
            )
          )
        )
      );
    }
  }

  function buildFactsPanel() {
    const byId = factById();
    const ascFact = byId.get('natal.vedic.ascendant');
    const moonFact = byId.get('natal.vedic.moon');
    const frame = ctx.chartEnv.frames?.vedic;
    const isD9 = vedicDivision === 'd9';
    const d9 = currentD9();

    const ayanamsaText = frame
      ? `${frame.label}${frame.offsetDeg != null ? ` (${frame.offsetDeg}°)` : ''}`
      : 'Lahiri (Chitrapaksha)';

    const kvRowInteractive = (label, value, { tabular = false, ts = false, detail = null } = {}) =>
      el('div', {
        className: `fact-kv-row${detail ? ' is-interactive' : ''}`,
        ...(detail ? { tabindex: '0', role: 'button' } : {}),
        dataset: detail ? { detail } : {}
      },
        el('dt', { className: 'fact-kv-key' }, label),
        el('dd', { className: `fact-kv-val${tabular ? ' tabular' : ''}${ts ? ' fact-ts' : ''}` }, value)
      );

    let summaryDl;
    let grahaSection;
    let d9Footnote = null;
    const vedicRxSlots = new Map();

    if (isD9) {
      const l9 = d9?.lagna;
      const d9LagnaText = l9
        ? `${l9.sign} (${l9.westernName})${l9.sensitivity === 'timeSensitive' ? '*' : ''}`
        : 'Needs exact birth time';

      const vargChips = d9?.vargottama?.length
        ? el('div', { className: 'fact-chip-row' },
            ...d9.vargottama.map((g) => {
              const g9 = d9.grahas[g];
              return el('button', {
                type: 'button',
                className: 'fact-chip-btn',
                dataset: { detail: `graha:${g}`, graha: g }
              }, `${bodyWord(g)} (${g9.sign})`);
            })
          )
        : 'None';

      summaryDl = el('dl', { className: 'fact-kv-list', dataset: { role: 'vedic-summary' } },
        kvRowInteractive('D9 Lagna', d9LagnaText, { tabular: true, ts: Boolean(l9?.sensitivity === 'timeSensitive'), detail: 'lagna:self' }),
        el('div', { className: 'fact-kv-row' },
          el('dt', { className: 'fact-kv-key' }, 'Vargottama'),
          el('dd', { className: 'fact-kv-val' }, vargChips)
        ),
        kvRowInteractive('Ayanamsa', ayanamsaText, { tabular: true })
      );

      const hasD9Houses = Boolean(d9?.lagna);
      const d9Rows = VEDIC_GRAHA_ORDER.map((slug) => {
        const g9 = d9?.grahas?.[slug];
        const rashiTxt = g9?.sign
          ? `${g9.sign} (${g9.westernName})`
          : (g9?.alternatives?.length ? g9.alternatives.slice(0, 3).join(' / ') : '—');
        const navDivTxt = g9?.pada != null ? `N${g9.pada}` : '—';
        const navDivTitle = g9?.pada != null ? `Navamsha ${g9.pada} of 9 (3°20′ division of the D1 sign)` : undefined;
        const houseTxt = g9?.house != null ? String(g9.house) : '—';
        return el('tr', {
          className: 'is-interactive',
          tabindex: '0',
          role: 'button',
          dataset: {
            detail: `graha:${slug}`,
            graha: slug,
            sign: g9?.sign ? g9.sign.toLowerCase() : ''
          }
        },
          el('td', { className: 'fact-body-cell' }, bodyWord(slug)),
          el('td', { className: g9?.signTs ? 'is-ts' : '' }, rashiTxt),
          el('td', { className: 'tabular', ...(navDivTitle ? { title: navDivTitle } : {}) }, navDivTxt),
          hasD9Houses ? el('td', { className: `tabular${g9?.houseTs ? ' is-ts' : ''}` }, houseTxt) : null,
          el('td', {}, g9?.vargottama ? el('span', { className: 'vargottama-pill' }, 'Vargottama') : el('span', { className: 'muted' }, '—'))
        );
      });

      grahaSection = el('div', { className: 'fact-section' },
        el('div', { className: 'fact-section-head' }, 'Grahas (Navamsha D9)'),
        el('div', { className: 'table-scroll' },
          el('table', { className: 'facts-table', dataset: { role: 'vedic-graha-table' } },
            el('thead', {},
              el('tr', {},
                el('th', {}, 'Graha'),
                el('th', {}, 'D9 Rāśi'),
                el('th', { title: 'Navamsha division (1–9, each 3°20′) within the 30° D1 sign' }, 'D1 Navamsha'),
                hasD9Houses ? el('th', {}, 'D9 House') : null,
                el('th', {}, 'Note')
              )
            ),
            el('tbody', {}, ...d9Rows)
          )
        )
      );

      if (d9?.lagnaOmitted) {
        d9Footnote = el('p', { className: 'fact-footnote' }, `No D9 Lagna: ${d9.lagnaReason}.`);
      } else if (d9?.lagnaTimeSensitive && d9.lagnaAlternatives.length) {
        const prefix = ctx.chartEnv.uncertainty?.birthTime?.certainty === 'exact' ? '±15 min: ' : '';
        d9Footnote = el('p', { className: 'fact-footnote' }, `${prefix}D9 Lagna in ${d9.lagnaAlternatives.join(' or ')} shifts all D9 houses by 1.`);
      }
    } else {
      const lagnaText = ascFact?.value?.sign
        ? `${ascFact.value.sign}${ascFact.value.westernName ? ` (${ascFact.value.westernName})` : ''}${ascFact.value.degree != null ? ` ${formatDegree(ascFact.value.degree)}` : ''}`
        : (ascFact ? formatFact(ascFact) : 'Needs birth time');

      const moonText = moonFact?.value?.sign
        ? `${moonFact.value.sign}${moonFact.value.westernName ? ` (${moonFact.value.westernName})` : ''}`
        : (moonFact ? formatFact(moonFact) : '—');

      const moonNakText = moonFact?.value?.nakshatra
        ? `${moonFact.value.nakshatra}${moonFact.value.pada != null ? ` · Pada ${moonFact.value.pada}` : ''}${moonFact.value.nakshatraLord ? ` (${moonFact.value.nakshatraLord})` : ''}`
        : '—';

      summaryDl = el('dl', { className: 'fact-kv-list', dataset: { role: 'vedic-summary' } },
        kvRowInteractive('Lagna', lagnaText, { tabular: true, ts: ascFact?.sensitivity === 'timeSensitive', detail: 'lagna:self' }),
        kvRowInteractive('Moon Rashi', moonText, { ts: moonFact?.sensitivity === 'timeSensitive', detail: moonFact?.value?.sign ? `rashi:${moonFact.value.sign.toLowerCase()}` : null }),
        kvRowInteractive('Moon Nakshatra', moonNakText, { tabular: true, ts: moonFact?.sensitivity === 'timeSensitive', detail: moonFact?.value?.nakshatra ? `nakshatra:${normSlug(moonFact.value.nakshatra)}` : null }),
        kvRowInteractive('Ayanamsa', ayanamsaText, { tabular: true })
      );

      const hasHouses = VEDIC_GRAHA_ORDER.some((slug) => byId.get(`natal.vedic.${slug}`)?.value?.house != null);
      const grahaRows = VEDIC_GRAHA_ORDER.map((slug) => {
        const f = byId.get(`natal.vedic.${slug}`);
        const v = f?.value;
        const rashi = v?.sign
          ? `${v.sign}${v.westernName ? ` (${v.westernName})` : ''}`
          : (f ? formatFact(f) : '—');
        const deg = v?.degree != null ? formatDegree(v.degree) : '—';
        const nak = v?.nakshatra ? `${v.nakshatra}${v.pada != null ? ` P${v.pada}` : ''}` : '—';
        const lord = v?.nakshatraLord || '—';
        const house = v?.house != null ? String(v.house) : '—';
        const isNode = slug === 'rahu' || slug === 'ketu';
        const initialRx = isNode ? '℞' : vakriMark(retrogradeMap.get(slug), ctx.contractPerson?.time?.certainty);
        const rxTag = el('span', { className: 'fact-rx', title: isNode ? 'Rahu and Ketu are always counted retrograde in Jyotish' : 'Retrograde (Vakri)' }, initialRx);
        if (!isNode && slug !== 'sun' && slug !== 'moon') {
          vedicRxSlots.set(slug, rxTag);
        }
        const nakCell = v?.nakshatra
          ? el('td', {
              className: 'tabular nak-link-cell',
              dataset: { detail: `nakshatra:${normSlug(v.nakshatra)}` }
            }, nak)
          : el('td', { className: 'tabular' }, nak);
        return el('tr', {
          className: 'is-interactive',
          tabindex: '0',
          role: 'button',
          dataset: {
            detail: `graha:${slug}`,
            graha: slug,
            sign: v?.sign ? v.sign.toLowerCase() : ''
          }
        },
          el('td', { className: 'fact-body-cell' }, bodyWord(slug), rxTag),
          el('td', { className: f?.sensitivity === 'timeSensitive' ? 'is-ts' : '' }, rashi),
          el('td', { className: 'tabular' }, deg),
          nakCell,
          el('td', { className: 'muted' }, lord),
          hasHouses ? el('td', { className: 'tabular' }, house) : null
        );
      });

      grahaSection = el('div', { className: 'fact-section' },
        el('div', { className: 'fact-section-head' }, 'Grahas (Sidereal)'),
        el('div', { className: 'table-scroll' },
          el('table', { className: 'facts-table', dataset: { role: 'vedic-graha-table' } },
            el('thead', {},
              el('tr', {},
                el('th', {}, 'Graha'),
                el('th', {}, 'Rashi'),
                el('th', {}, 'Deg'),
                el('th', {}, 'Nakshatra'),
                el('th', {}, 'Lord'),
                hasHouses ? el('th', {}, 'House') : null
              )
            ),
            el('tbody', {}, ...grahaRows)
          )
        )
      );
    }

    dashaHostRef = el('div', { className: 'fact-section', dataset: { role: 'vedic-dasha-facts' } });
    renderDashaBlock(dashaHostRef, timingEraCache);

    const panel = isD9
      ? el('div', { className: 'base-facts-panel', dataset: { role: 'base-facts', system: 'vedic', division: 'd9' } },
          summaryDl,
          grahaSection,
          d9Footnote,
          dashaHostRef
        )
      : el('div', { className: 'base-facts-panel', dataset: { role: 'base-facts', system: 'vedic', division: 'd1' } },
          summaryDl,
          dashaHostRef,
          grahaSection
        );

    // Lazily detect Vakri (retrograde ℞) on Mercury–Saturn after first paint, from the person as
    // entered: an inexact time is sampled across its window, never replaced by a noon guess.
    const mySeq = ++probeSeq;
    if (ctx.contractPerson && vedicRxSlots.size) {
      requestAnimationFrame(() => setTimeout(() => {
        if (mySeq !== probeSeq || !panel.isConnected) return;
        try {
          const vakri = vakriFromCalc(ctx.sharedCalc ? ctx.sharedCalc() : computePerson(ctx.contractPerson));
          for (const [slug, slot] of vedicRxSlots) {
            if (!vakri.has(slug)) continue;
            retrogradeMap.set(slug, vakri.get(slug));
            slot.textContent = vakriMark(vakri.get(slug), ctx.contractPerson.time?.certainty);
          }
          refreshDetail('vedic');
        } catch {}
      }, 0));
    }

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

    const divToggle = el('div', {
      className: 'seg-toggle',
      role: 'group',
      'aria-label': 'Vedic divisional chart',
      dataset: { control: 'vedic-division' }
    },
      el('button', {
        type: 'button',
        className: `seg-btn${vedicDivision === 'd1' ? ' is-active' : ''}`,
        'aria-pressed': String(vedicDivision === 'd1'),
        dataset: { division: 'd1' },
        onClick: () => {
          if (vedicDivision === 'd1') return;
          vedicDivision = 'd1';
          updatePrefs({ vedicDivision });
          paint();
          refreshDetail('vedic');
        }
      }, 'D1 (Rāśi)'),
      el('button', {
        type: 'button',
        className: `seg-btn${vedicDivision === 'd9' ? ' is-active' : ''}`,
        'aria-pressed': String(vedicDivision === 'd9'),
        dataset: { division: 'd9' },
        onClick: () => {
          if (vedicDivision === 'd9') return;
          vedicDivision = 'd9';
          updatePrefs({ vedicDivision });
          paint();
          refreshDetail('vedic');
        }
      }, 'D9 (Navamsha)')
    );

    const styleSelect = el('select', {
      className: 'select select-compact',
      'aria-label': 'Vedic chart layout style',
      dataset: { control: 'vedic-style' },
      onChange: (e) => {
        vedicStyle = e.target.value;
        updatePrefs({ vedicStyle });
        paint();
      }
    },
      el('option', { value: 'south', selected: vedicStyle === 'south' }, 'South Indian'),
      el('option', { value: 'north', selected: vedicStyle === 'north' }, 'North Indian')
    );

    const offsetTxt = ctx.chartEnv.frames?.vedic?.offsetDeg != null ? ` · ${ctx.chartEnv.frames.vedic.offsetDeg}°` : '';
    ctx.plateControlsHost.append(
      el('span', { className: 'badge badge-sidereal' }, `Lahiri${offsetTxt}`),
      divToggle,
      styleSelect
    );
    startHere = renderStartHereCard({ system: 'vedic', heading: 'Vedic astrology', steps: () => buildVedicSteps(ctx.chartEnv, timingEraCache) });
    // Start Here leads the facts panel, as on Human Design.
    const facts = buildFactsPanel();
    facts.prepend(startHere);
    ctx.factsHost.append(facts);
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

  // Delegated Base Facts hover sync
  function onFactsPointerOver(e) {
    if (e.pointerType === 'touch') return;
    const trigger = e.target?.closest?.('[data-detail]');
    const parsed = parseDetailToken(trigger?.dataset?.detail || trigger?.getAttribute?.('data-detail'));
    if (!parsed) return;
    hoverTarget = parsed;
    syncLighting();
  }
  function onFactsPointerOut(e) {
    const next = e.relatedTarget?.closest?.('[data-detail]');
    if (next && ctx.factsHost.contains(next)) return;
    hoverTarget = null;
    syncLighting();
  }

  ctx.plateSvgHost.addEventListener('pointerover', onSvgPointerOver);
  ctx.plateSvgHost.addEventListener('pointermove', onSvgPointerMove);
  ctx.plateSvgHost.addEventListener('pointerout', onSvgPointerOut);
  ctx.factsHost.addEventListener('pointerover', onFactsPointerOver);
  ctx.factsHost.addEventListener('pointerout', onFactsPointerOut);

  registerScope('vedic', {
    context: () => ({
      env: ctx.chartEnv,
      d9: currentD9(),
      division: vedicDivision,
      era: timingEraCache || null,
      retrogradeMap,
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

  ctx.onTimingEraReady?.((era) => {
    timingEraCache = era;
    if (dashaHostRef?.isConnected) {
      renderDashaBlock(dashaHostRef, era);
    }
    if (startHere?.isConnected) startHere.redraw();
    refreshDetail('vedic');
  });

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
      probeSeq++;
      ctx.plateSvgHost.removeEventListener('pointerover', onSvgPointerOver);
      ctx.plateSvgHost.removeEventListener('pointermove', onSvgPointerMove);
      ctx.plateSvgHost.removeEventListener('pointerout', onSvgPointerOut);
      ctx.factsHost.removeEventListener('pointerover', onFactsPointerOver);
      ctx.factsHost.removeEventListener('pointerout', onFactsPointerOut);
      hideTooltip();
      unregisterScope('vedic');
    }
  };
}
