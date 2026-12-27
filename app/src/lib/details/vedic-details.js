/**
 * Vedic / Jyotish Detail Panel Renderer.
 *
 * Registers `registerDetailRenderer('vedic', renderVedicDetail)` on import.
 * Handles:
 *   - `graha:<slug>`           (sun, moon, mars, mercury, jupiter, venus, saturn, rahu, ketu)
 *   - `rashi:<slug>`           (mesha..meena, also accepts western sign names)
 *   - `nakshatra:<slug>`       (all 27 lunar mansions)
 *   - `dasha:<lord>`           (Vimshottari Mahadasha)
 *   - `antardasha:<maha>.<antar>` (Vimshottari Antardasha)
 *   - `lagna:self`             (D1 + D9 Ascendant with independent D9 sensitivity)
 *
 * Pure CSP-safe DOM builders (zero innerHTML, zero inline [style]).
 * Cold-load safe: zero eager corpus imports; passes editorialIds for async hydration.
 */

import { RASHIS, NAKSHATRAS, DASHA_ORDER as ENGINE_DASHA_ORDER, DASHA_YEARS as ENGINE_DASHA_YEARS } from 'natalengine';
import { computeNavamsha, RASHI, WESTERN_RASHI, DASHA_ORDER, DASHA_YEARS } from '@natal/plates/vedic';
import { formatDegree } from '@natal/plates/wheel';
import { registerDetailRenderer } from '../detail-renderers.js';
import {
  dpSection, dpText, dpKeynote, dpCallout, dpFacts, dpChips, dpRow, dpLink, dpTags, dpBadge, threadSection
} from '../detail-panel.js';
import { changesText } from '../vedic-motion.js';
import { formatIsoDateShort } from '../dom.js';
import { bodyWord, periodDates, titleCase } from '../human.js';

export const GRAHA_INFO = Object.freeze({
  sun: {
    name: 'Sun', sanskrit: 'Sūrya', abbr: 'Su',
    role: 'Atmakaraka of soul clarity, steadiness, authority, and visible purpose.'
  },
  moon: {
    name: 'Moon', sanskrit: 'Chandra', abbr: 'Mo',
    role: 'Manas (mind and emotional rhythm) — anchors Janma Nakshatra and the Vimshottari Dasha cycle.'
  },
  mars: {
    name: 'Mars', sanskrit: 'Maṅgala', abbr: 'Ma',
    role: 'Courage, physical drive, technical precision, and protective boundaries.'
  },
  mercury: {
    name: 'Mercury', sanskrit: 'Budha', abbr: 'Me',
    role: 'Speech, analytical discernment, commerce, craft, and nimble adaptation.'
  },
  jupiter: {
    name: 'Jupiter', sanskrit: 'Guru / Bṛhaspati', abbr: 'Ju',
    role: 'Wisdom, dharma, teaching, generosity, and long-term ethical orientation.'
  },
  venus: {
    name: 'Venus', sanskrit: 'Śukra', abbr: 'Ve',
    role: 'Relational harmony, aesthetic discernment, devotion, and material refinement.'
  },
  saturn: {
    name: 'Saturn', sanskrit: 'Śani', abbr: 'Sa',
    role: 'Discipline, endurance, realism, service, and mastery earned through patience.'
  },
  rahu: {
    name: 'Rahu', sanskrit: 'Rāhu (North Node)', abbr: 'Ra',
    role: 'Unconventional hunger, amplification, and the unfamiliar edge that pulls outward.'
  },
  ketu: {
    name: 'Ketu', sanskrit: 'Ketu (South Node)', abbr: 'Ke',
    role: 'Inward distillation, instinctive detachment, and quiet precision.'
  }
});

const QUALITY_GUNA = Object.freeze({
  Movable: 'Rajas (initiating)',
  Fixed: 'Tamas (stabilizing)',
  Dual: 'Sattva (adapting)'
});

const RASHI_NOTE = Object.freeze({
  mesha: 'Movable Fire ruled by Mars — direct, pioneering, and quick to act.',
  vrishabha: 'Fixed Earth ruled by Venus — grounded, steady, and attentive to material craft.',
  mithuna: 'Dual Air ruled by Mercury — curious, communicative, and versatile.',
  karka: 'Movable Water ruled by the Moon — receptive, protective, and attuned to belonging.',
  simha: 'Fixed Fire ruled by the Sun — dignified, steadfast, and naturally visible.',
  kanya: 'Dual Earth ruled by Mercury — analytical, methodical, and oriented toward useful refinement.',
  tula: 'Movable Air ruled by Venus — balanced, relational, and skilled in exchange.',
  vrishchika: 'Fixed Water ruled by Mars — concentrated, investigative, and resilient under pressure.',
  dhanu: 'Dual Fire ruled by Jupiter — principled, far-sighted, and drawn to coherent philosophy.',
  makara: 'Movable Earth ruled by Saturn — structured, industrious, and patient over long horizons.',
  kumbha: 'Fixed Air ruled by Saturn — systemic, independent, and oriented toward collective patterns.',
  meena: 'Dual Water ruled by Jupiter — contemplative, porous, and quietly synthesizing.'
});

const DAY_MS = 86_400_000;
const YEAR_MS = 365.25 * DAY_MS;

function normSlug(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function rashiInfoBySlug(raw) {
  const s = normSlug(raw);
  const idx = RASHI.findIndex((name, i) => normSlug(name) === s || normSlug(WESTERN_RASHI[i]) === s);
  if (idx < 0) return null;
  const eng = RASHIS[idx] || {};
  return {
    idx,
    slug: RASHI[idx].toLowerCase(),
    name: RASHI[idx],
    westernName: WESTERN_RASHI[idx],
    ruler: normSlug(eng.ruler || ''),
    element: eng.element || '',
    quality: eng.quality || '',
    guna: QUALITY_GUNA[eng.quality] || ''
  };
}

function nakshatraBySlug(raw) {
  const s = normSlug(raw);
  return NAKSHATRAS.find((n) => normSlug(n.name) === s || String(n.number) === s) || null;
}

function factIndex(env) {
  const list = env?.data?.facts || env?.data?.systems?.vedic || [];
  return new Map(list.map((f) => [f.id, f]));
}

function formatMonthYear(ms) {
  const d = new Date(ms);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function formatSiderealPoint(deg) {
  const norm = ((deg % 360) + 360) % 360;
  const rIdx = Math.floor(norm / 30);
  const dInSign = norm - rIdx * 30;
  return `${formatDegree(dInSign)} ${RASHI[rIdx]}`;
}

export function buildDashaSchedule(era) {
  const maha = era?.mahadasha;
  const lordSlug = normSlug(maha?.lord || maha?.value || '');
  if (!lordSlug || !DASHA_YEARS[lordSlug]) return [];
  const idx = DASHA_ORDER.indexOf(lordSlug);
  if (idx < 0) return [];
  const startMs = maha.start ? Date.parse(`${maha.start}T00:00:00Z`) : NaN;
  const endMs = maha.end ? Date.parse(`${maha.end}T00:00:00Z`) : NaN;
  const hasDates = Number.isFinite(startMs) && Number.isFinite(endMs);
  const rows = [{
    lord: lordSlug,
    years: DASHA_YEARS[lordSlug],
    current: true,
    startIso: maha.start || null,
    endIso: maha.end || null,
    startMs: hasDates ? startMs : null,
    endMs: hasDates ? endMs : null
  }];
  let t = hasDates ? endMs : NaN;
  for (let k = 1; k < 9; k++) {
    const next = DASHA_ORDER[(idx + k) % 9];
    const yrs = DASHA_YEARS[next];
    const sMs = hasDates ? t : null;
    const eMs = hasDates ? t + yrs * YEAR_MS : null;
    rows.push({
      lord: next,
      years: yrs,
      current: false,
      startIso: sMs != null ? new Date(sMs).toISOString().slice(0, 10) : null,
      endIso: eMs != null ? new Date(eMs).toISOString().slice(0, 10) : null,
      startMs: sMs,
      endMs: eMs
    });
    if (hasDates) t = eMs;
  }
  return rows;
}

function renderGraha(slug, byId, d9, ctx) {
  const info = GRAHA_INFO[slug];
  if (!info) return null;
  const f = byId.get(`natal.vedic.${slug}`);
  const v = f?.value || null;
  const d9Item = d9?.grahas?.[slug] || null;
  const d1Rashi = v?.sign ? rashiInfoBySlug(v.sign) : (f?.stable?.sign ? rashiInfoBySlug(f.stable.sign) : null);
  const d9Rashi = d9Item?.sign ? rashiInfoBySlug(d9Item.sign) : null;
  const degStr = v?.degree != null ? formatDegree(v.degree) : '';
  const isNode = slug === 'rahu' || slug === 'ketu';
  const rx = isNode ? true : (ctx?.retrogradeMap?.get(slug) ?? false);
  const activeDiv = (ctx?.division || 'd1').toLowerCase();

  const badges = [dpBadge('Sidereal · Lahiri')];
  if (d9Item?.vargottama) badges.push(dpBadge('Vargottama', 'defined'));
  if (rx === 'changes') badges.push(dpBadge(`℞ Vakri ${changesText(ctx?.env?.uncertainty?.birthTime?.certainty)}`, 'uncertain'));
  else if (rx) badges.push(dpBadge(isNode ? '℞ Always Retrograde' : '℞ Vakri (Retrograde)'));

  const sections = [
    dpTags(...badges),
    dpKeynote(info.role)
  ];

  // Independent D1 and D9 uncertainty callouts
  const uncParts = [];
  if (f?.sensitivity === 'timeSensitive') {
    const altSigns = [...new Set((f.alternatives || []).map((a) => a?.sign).filter((s) => s && s !== v?.sign))];
    const altNaks = [...new Set((f.alternatives || []).map((a) => a?.nakshatra).filter((n) => n && n !== v?.nakshatra))];
    if (altSigns.length) uncParts.push(`D1 Rāśi shifts to ${altSigns.join(' or ')} inside the birth-time window.`);
    if (altNaks.length) uncParts.push(`Nakshatra shifts to ${altNaks.join(' or ')} across the birth-time window.`);
  }
  if (d9Item?.signTs && d9Item.alternatives?.length) {
    uncParts.push(`Navamsha (D9) sign varies across the birth-time window (${[d9Item.sign, ...d9Item.alternatives].filter(Boolean).join(' / ')}).`);
  } else if (d9Item?.houseTs && d9?.lagnaAlternatives?.length) {
    uncParts.push(`D9 house shifts by 1 because D9 Lagna alternates between ${d9.lagna.sign} and ${d9.lagnaAlternatives.join(' or ')}.`);
  }
  if (uncParts.length) sections.push(dpCallout(uncParts.join(' '), { uncertain: true }));

  if (d9Item?.vargottama && d9Rashi) {
    sections.push(dpCallout(
      `Vargottama: ${info.name} occupies ${d9Rashi.name} (${d9Rashi.westernName}) in BOTH D1 (Rāśi) and D9 (Navamsha), lending extra steadiness and clarity to this placement.`,
      { active: true }
    ));
  }

  // Core Facts grid
  const factItems = [];
  if (d1Rashi) {
    factItems.push({
      label: 'D1 Rāśi',
      value: `${d1Rashi.name} (${d1Rashi.westernName})`,
      sub: degStr || null,
      detail: `rashi:${d1Rashi.slug}`
    });
  } else {
    factItems.push({ label: 'D1 Rāśi', value: 'Varies across day' });
  }

  factItems.push({
    label: 'D1 House',
    value: v?.house != null ? `House ${v.house}` : 'Needs birth time',
    tabular: true
  });

  if (d9Rashi) {
    const d9SubParts = [
      d9Item?.pada != null ? `Navamsha ${d9Item.pada}/9` : null,
      d9Item?.house != null ? `H${d9Item.house}` : null,
      d9Item?.vargottama ? 'Vargottama' : null
    ].filter(Boolean);
    factItems.push({
      label: 'D9 Navamsha',
      value: `${d9Rashi.name} (${d9Rashi.westernName})`,
      sub: d9SubParts.join(' · ') || null,
      detail: `rashi:${d9Rashi.slug}`
    });
  } else if (d9Item?.alternatives?.length) {
    factItems.push({ label: 'D9 Navamsha', value: d9Item.alternatives.slice(0, 3).join(' / ') });
  }

  if (v?.nakshatra) {
    const nakSlug = normSlug(v.nakshatra);
    factItems.push({
      label: 'Nakshatra',
      value: v.nakshatra,
      sub: v.pada != null ? `Pada ${v.pada}` : null,
      detail: `nakshatra:${nakSlug}`
    });
  }

  if (d1Rashi?.ruler && GRAHA_INFO[d1Rashi.ruler]) {
    const rFact = byId.get(`natal.vedic.${d1Rashi.ruler}`);
    factItems.push({
      label: 'Rāśi Ruler',
      value: GRAHA_INFO[d1Rashi.ruler].name,
      sub: rFact?.value?.sign ? `in ${rFact.value.sign}${rFact.value.house ? ` · H${rFact.value.house}` : ''}` : null,
      detail: `graha:${d1Rashi.ruler}`
    });
  }

  if (v?.nakshatraLord) {
    const nlSlug = normSlug(v.nakshatraLord);
    if (GRAHA_INFO[nlSlug]) {
      const nlFact = byId.get(`natal.vedic.${nlSlug}`);
      factItems.push({
        label: 'Nakshatra Lord',
        value: GRAHA_INFO[nlSlug].name,
        sub: nlFact?.value?.sign ? `in ${nlFact.value.sign}` : null,
        detail: `graha:${nlSlug}`
      });
    }
  }
  sections.push(dpFacts(factItems));

  // Link to this graha's Vimshottari Mahadasha
  const schedule = buildDashaSchedule(ctx.era);
  const myDasha = schedule.find((row) => row.lord === slug);
  const dashaSub = myDasha?.current
    ? `Active now · ${myDasha.years}y`
    : (myDasha?.startMs != null ? `${formatMonthYear(myDasha.startMs)} · ${myDasha.years}y` : `${DASHA_YEARS[slug]}y cycle`);
  sections.push(
    dpSection('Vimshottari Mahadasha',
      dpChips(dpLink('dasha', slug, `${info.name} Mahadasha`, { sub: dashaSub, active: Boolean(myDasha?.current) }))
    )
  );

  sections.push(threadSection(ctx?.thread?.({ scope: 'vedic', kind: 'graha', id: slug })));

  const editorialIds = [];
  if (slug === 'moon' && v?.nakshatra && f?.sensitivity !== 'timeSensitive') {
    editorialIds.push(`natal.vedic.moon.${normSlug(v.nakshatra)}`);
  }
  // The graha primer belongs to the planet, whatever its sign.
  if (slug !== 'moon' && f?.editorialId) editorialIds.push(f.editorialId);

  const pinRashi = activeDiv === 'd9' ? d9Rashi?.slug : d1Rashi?.slug;
  return {
    label: `Jyotish · Graha (${info.sanskrit})`,
    title: `${info.abbr} ${info.name}${d1Rashi ? ` in ${d1Rashi.name}` : ''}${degStr ? ` ${degStr}` : ''}`,
    pin: { kind: 'graha', id: slug, rashi: pinRashi || null },
    editorialIds,
    sections
  };
}

function renderRashi(rawSlug, byId, d9, ctx) {
  const info = rashiInfoBySlug(rawSlug);
  if (!info) return null;
  const activeDiv = (ctx?.division || 'd1').toLowerCase();
  const ascFact = byId.get('natal.vedic.ascendant');
  const d1Lagna = ascFact?.value?.sign ? rashiInfoBySlug(ascFact.value.sign) : null;
  const d1House = d1Lagna ? ((info.idx - d1Lagna.idx + 12) % 12) + 1 : null;
  const d9House = d9?.lagna ? ((info.idx - d9.lagna.d9Idx + 12) % 12) + 1 : null;

  const d1Grahas = [];
  const d9Grahas = [];
  for (const slug of Object.keys(GRAHA_INFO)) {
    const f = byId.get(`natal.vedic.${slug}`);
    if (f?.value?.sign && normSlug(f.value.sign) === info.slug) {
      d1Grahas.push({ slug, deg: f.value.degree });
    }
    const g9 = d9?.grahas?.[slug];
    if (g9?.sign && normSlug(g9.sign) === info.slug) {
      d9Grahas.push({ slug, pada: g9.pada, vargottama: g9.vargottama });
    }
  }

  const rulerFact = info.ruler ? byId.get(`natal.vedic.${info.ruler}`) : null;
  const factItems = [
    { label: 'Element & Quality', value: `${info.element} · ${info.quality}` },
    { label: 'Guna', value: info.guna || '—' }
  ];
  if (info.ruler && GRAHA_INFO[info.ruler]) {
    factItems.push({
      label: 'Planetary Ruler',
      value: GRAHA_INFO[info.ruler].name,
      sub: rulerFact?.value?.sign ? `in ${rulerFact.value.sign}${rulerFact.value.house ? ` · H${rulerFact.value.house}` : ''}` : null,
      detail: `graha:${info.ruler}`
    });
  }
  factItems.push({
    label: 'D1 House',
    value: d1House != null ? `House ${d1House}` : 'Needs birth time',
    tabular: true
  });
  factItems.push({
    label: 'D9 House',
    value: d9House != null ? `House ${d9House}` : 'Needs exact time',
    tabular: true
  });

  const sections = [
    dpTags(
      dpBadge(`${info.element} · ${info.quality}`),
      dpBadge(activeDiv === 'd9' ? 'Viewing D9 Navamsha' : 'Viewing D1 Rāśi')
    ),
    dpKeynote(RASHI_NOTE[info.slug] || `${info.name} (${info.westernName}).`),
    dpFacts(factItems)
  ];

  const primaryList = activeDiv === 'd9' ? d9Grahas : d1Grahas;
  const primaryLabel = activeDiv === 'd9' ? `Grahas in ${info.name} (D9 Navamsha)` : `Grahas in ${info.name} (D1 Rāśi)`;
  sections.push(
    dpSection(
      `${primaryLabel} (${primaryList.length})`,
      primaryList.length
        ? dpChips(...primaryList.map((item) => dpLink('graha', item.slug, `${GRAHA_INFO[item.slug].abbr} ${GRAHA_INFO[item.slug].name}`, {
            sub: activeDiv === 'd9'
              ? (item.vargottama ? 'Vargottama' : (item.pada ? `N${item.pada}` : null))
              : (item.deg != null ? formatDegree(item.deg) : null),
            active: true
          })))
        : dpText(`No grahas occupy ${info.name} in ${activeDiv.toUpperCase()}. Look to its ruler, ${GRAHA_INFO[info.ruler]?.name || titleCase(info.ruler)}.`, 'dp-soft')
    )
  );

  const otherList = activeDiv === 'd9' ? d1Grahas : d9Grahas;
  const otherLabel = activeDiv === 'd9' ? `In D1 Rāśi (${otherList.length})` : `In D9 Navamsha (${otherList.length})`;
  if (otherList.length) {
    sections.push(
      dpSection(
        otherLabel,
        dpChips(...otherList.map((item) => dpLink('graha', item.slug, `${GRAHA_INFO[item.slug].abbr} ${GRAHA_INFO[item.slug].name}`, {
          sub: item.vargottama ? 'Vargottama' : null
        })))
      )
    );
  }

  if (d1Lagna?.slug === info.slug || d9?.lagna?.sign?.toLowerCase() === info.slug) {
    sections.push(
      dpSection('Ascendant (Lagna)', dpChips(dpLink('lagna', 'self', 'Inspect Lagna (D1 & D9)', { active: true })))
    );
  }

  return {
    label: `Jyotish · Rāśi (${activeDiv.toUpperCase()})`,
    title: `${info.name} (${info.westernName})`,
    pin: { kind: 'rashi', id: info.slug },
    sections
  };
}

function renderNakshatra(rawSlug, byId, ctx) {
  const nak = nakshatraBySlug(rawSlug);
  if (!nak) return null;
  const spanDeg = 360 / 27; // 13°20′
  const startLon = (nak.number - 1) * spanDeg;
  const endLon = nak.number * spanDeg;
  const lordSlug = normSlug(nak.lord);
  const lordFact = byId.get(`natal.vedic.${lordSlug}`);

  // Occupants in this chart
  const occupants = [];
  for (const slug of Object.keys(GRAHA_INFO)) {
    const f = byId.get(`natal.vedic.${slug}`);
    if (f?.value?.nakshatra && normSlug(f.value.nakshatra) === normSlug(nak.name)) {
      occupants.push({
        slug,
        pada: f.value.pada,
        isMoon: slug === 'moon'
      });
    }
  }

  // Pada 1-4 Navamsha signs (each pada is exactly 1/4 of a nakshatra = 3°20′ = 1 navamsha sign!)
  const padas = [1, 2, 3, 4].map((p) => {
    const midLon = startLon + (p - 0.5) * (spanDeg / 4);
    const d9p = computeNavamsha(midLon);
    return { pada: p, sign: d9p.sign, slug: d9p.sign.toLowerCase() };
  });

  const factItems = [
    {
      label: 'Planetary Lord',
      value: GRAHA_INFO[lordSlug]?.name || nak.lord,
      sub: lordFact?.value?.sign ? `in ${lordFact.value.sign}` : null,
      detail: GRAHA_INFO[lordSlug] ? `graha:${lordSlug}` : null
    },
    { label: 'Deity', value: nak.deity || '—' },
    { label: 'Symbol', value: nak.symbol || '—' },
    { label: 'Sidereal Span', value: `${formatSiderealPoint(startLon)} – ${formatSiderealPoint(endLon - 0.001)}`, tabular: true }
  ];

  const sections = [
    dpTags(dpBadge(`Nakshatra ${nak.number} of 27`), dpBadge('13°20′ lunar mansion')),
    dpFacts(factItems),
    dpSection(
      'Navamsha Padas (1–4)',
      dpChips(...padas.map((p) => dpLink('rashi', p.slug, `Pada ${p.pada} · ${p.sign}`)))
    ),
    dpSection(
      `Grahas Here (${occupants.length})`,
      occupants.length
        ? dpChips(...occupants.map((o) => dpLink('graha', o.slug, `${GRAHA_INFO[o.slug].abbr} ${GRAHA_INFO[o.slug].name}${o.isMoon ? ' (Janma Moon)' : ''}`, {
            sub: o.pada != null ? `Pada ${o.pada}` : null,
            active: o.isMoon
          })))
        : dpText(`No natal grahas occupy ${nak.name} in this chart.`, 'dp-soft')
    ),
    GRAHA_INFO[lordSlug]
      ? dpSection('Vimshottari Link',
          dpChips(dpLink('dasha', lordSlug, `${GRAHA_INFO[lordSlug].name} Mahadasha`, { sub: `${DASHA_YEARS[lordSlug]}y cycle` }))
        )
      : null
  ].filter(Boolean);

  const editorialIds = [];
  if (occupants.some((o) => o.isMoon)) {
    editorialIds.push(`natal.vedic.moon.${normSlug(nak.name)}`);
  }

  return {
    label: `Nakshatra #${nak.number} of 27`,
    title: nak.name,
    pin: { kind: 'nakshatra', id: normSlug(nak.name), grahas: occupants.map((o) => o.slug) },
    editorialIds,
    sections
  };
}

function renderDasha(rawLord, byId, d9, ctx) {
  const lord = normSlug(rawLord);
  const info = GRAHA_INFO[lord];
  if (!info || !DASHA_YEARS[lord]) return null;

  const schedule = buildDashaSchedule(ctx.era);
  const match = schedule.find((r) => r.lord === lord) || null;
  const isCurrent = Boolean(match?.current);
  const natalFact = byId.get(`natal.vedic.${lord}`);
  const d9Item = d9?.grahas?.[lord] || null;

  const windowText = match?.startIso && match?.endIso
    ? periodDates({ start: match.startIso, end: match.endIso })   // endIso is the next period's first day
    : (isCurrent && ctx.era?.mahadasha ? periodDates(ctx.era.mahadasha) : 'Dates require a resolved birth-time Moon.');

  const badges = [
    dpBadge(`${DASHA_YEARS[lord]} years · 120y cycle`),
    ...(isCurrent ? [dpBadge('Active now', 'defined')] : (match ? [dpBadge('Upcoming')] : []))
  ];

  const natalSummary = natalFact?.value?.sign
    ? `${natalFact.value.sign}${natalFact.value.house ? ` · H${natalFact.value.house}` : ''}${d9Item?.sign ? ` · D9 ${d9Item.sign}` : ''}`
    : null;

  const factItems = [
    { label: 'Date Window', value: windowText, tabular: true },
    { label: 'Cycle Duration', value: `${DASHA_YEARS[lord]} years`, tabular: true },
    {
      label: 'Period Ruler (D1 + D9)',
      value: `${info.abbr} ${info.name}`,
      sub: natalSummary,
      detail: `graha:${lord}`
    }
  ];

  const sections = [
    dpTags(...badges),
    dpKeynote(`In Jyotish, a Mahadasha activates the natal sign, house, and Navamsha held by its ruling graha (${info.name}).`),
    dpFacts(factItems)
  ];

  if (isCurrent && ctx.era?.antardasha) {
    const antarLord = normSlug(ctx.era.antardasha.lord || ctx.era.antardasha.value || '');
    if (GRAHA_INFO[antarLord]) {
      sections.push(
        dpSection('Active Sub-Period (Antardasha)',
          dpChips(dpLink('antardasha', `${lord}.${antarLord}`, `${info.name} – ${GRAHA_INFO[antarLord].name}`, {
            sub: periodDates(ctx.era.antardasha),
            active: true
          }))
        )
      );
    }
  }

  if (schedule.length) {
    sections.push(
      dpSection('Mahadasha Sequence',
        dpChips(...schedule.slice(0, 5).map((row) => dpLink('dasha', row.lord, GRAHA_INFO[row.lord].name, {
          sub: row.startMs != null ? `${formatMonthYear(row.startMs)}` : `${row.years}y`,
          active: row.lord === lord
        })))
      )
    );
  }

  return {
    label: 'Vimshottari Mahadasha',
    title: `${info.name} Mahadasha`,
    pin: { kind: 'graha', id: lord },
    editorialIds: [`dasha.${lord}`],
    sections
  };
}

function renderAntardasha(rawId, byId, d9, ctx) {
  const [mahaRaw, antarRaw] = String(rawId || '').split('.');
  const maha = normSlug(mahaRaw);
  const antar = normSlug(antarRaw);
  const mahaInfo = GRAHA_INFO[maha];
  const antarInfo = GRAHA_INFO[antar];
  if (!mahaInfo || !antarInfo) return null;

  const isCurrent = Boolean(
    ctx.era?.mahadasha && normSlug(ctx.era.mahadasha.lord || ctx.era.mahadasha.value) === maha
    && ctx.era?.antardasha && normSlug(ctx.era.antardasha.lord || ctx.era.antardasha.value) === antar
  );
  const windowText = isCurrent && ctx.era?.antardasha
    ? periodDates(ctx.era.antardasha)
    : `Sub-period within ${mahaInfo.name} Mahadasha`;

  const antarFact = byId.get(`natal.vedic.${antar}`);
  const antarD9 = d9?.grahas?.[antar];

  const factItems = [
    { label: 'Window', value: windowText, tabular: true },
    {
      label: 'Major Period',
      value: `${mahaInfo.name} Mahadasha`,
      detail: `dasha:${maha}`
    },
    {
      label: 'Sub-Period Ruler',
      value: `${antarInfo.abbr} ${antarInfo.name}`,
      sub: antarFact?.value?.sign ? `${antarFact.value.sign}${antarD9?.sign ? ` · D9 ${antarD9.sign}` : ''}` : null,
      detail: `graha:${antar}`
    }
  ];

  const sections = [
    dpTags(...(isCurrent ? [dpBadge('Active now', 'defined')] : [dpBadge('Antardasha sub-period')])),
    dpKeynote(`An Antardasha colors the wider ${mahaInfo.name} Mahadasha through the natal placement of ${antarInfo.name}.`),
    dpFacts(factItems)
  ];

  return {
    label: 'Vimshottari Antardasha',
    title: `${mahaInfo.name} – ${antarInfo.name}`,
    pin: { kind: 'graha', id: antar },
    editorialIds: [`antardasha.${antar}`, `dasha.${maha}`],
    sections
  };
}

function renderLagna(byId, d9, ctx) {
  const ascFact = byId.get('natal.vedic.ascendant');
  const activeDiv = (ctx?.division || 'd1').toLowerCase();

  if (!ascFact?.value?.sign) {
    return {
      label: 'Jyotish · Ascendant',
      title: 'Lagna · Needs birth time',
      pin: null,
      sections: [
        dpKeynote('The Lagna (rising Rāśi) sets House 1 and anchors all twelve Whole-Sign houses in Jyotish.'),
        dpCallout('Without a known birth time and birth place, the Lagna is omitted rather than guessed from noon. D9 Navamsha Lagna moves even faster — roughly one sign every 13 minutes.', { uncertain: true }),
        threadSection(ctx?.thread?.({ scope: 'vedic', kind: 'lagna', id: 'self' }))
      ]
    };
  }

  const d1Rashi = rashiInfoBySlug(ascFact.value.sign);
  const d1Deg = ascFact.value.degree != null ? formatDegree(ascFact.value.degree) : '';
  const d1Lord = d1Rashi?.ruler ? byId.get(`natal.vedic.${d1Rashi.ruler}`) : null;
  const d9Lagna = d9?.lagna || null;
  const d9Rashi = d9Lagna?.sign ? rashiInfoBySlug(d9Lagna.sign) : null;
  const d9Lord = d9Rashi?.ruler ? byId.get(`natal.vedic.${d9Rashi.ruler}`) : null;

  const sections = [
    dpTags(
      dpBadge('Sidereal · Lahiri'),
      ...(d9Lagna?.vargottama ? [dpBadge('Vargottama Lagna', 'defined')] : []),
      ...(d9Lagna?.sensitivity === 'timeSensitive' ? [dpBadge('D9 Lagna time-sensitive', 'uncertain')] : [])
    ),
    dpKeynote('The eastern horizon at birth — sets Whole-Sign House 1 in D1 (Rāśi) and the 9th-harmonic foundation in D9 (Navamsha).')
  ];

  if (d9?.lagnaOmitted) {
    sections.push(dpCallout(`D9 Lagna omitted: ${d9.lagnaReason}.`, { uncertain: true }));
  } else if (d9Lagna?.sensitivity === 'timeSensitive' && d9Lagna.alternatives?.length) {
    const d1Stable = ascFact.sensitivity !== 'timeSensitive';
    sections.push(dpCallout(
      d1Stable
        ? `D1 Lagna stays ${d1Rashi.name} across ±15 min, while D9 Lagna crosses a 3°20′ navamsha division boundary into ${d9Lagna.alternatives.join(' or ')} — shifting all D9 houses by 1.`
        : `Both D1 and D9 Lagna shift across the birth-time window (D9 alternatives: ${d9Lagna.alternatives.join(' or ')}).`,
      { uncertain: true }
    ));
  }

  const factItems = [
    {
      label: 'D1 Lagna (Rāśi)',
      value: `${d1Rashi.name} (${d1Rashi.westernName})`,
      sub: d1Deg || null,
      detail: `rashi:${d1Rashi.slug}`
    },
    {
      label: 'D1 Lagna Lord',
      value: GRAHA_INFO[d1Rashi.ruler]?.name || titleCase(d1Rashi.ruler),
      sub: d1Lord?.value?.sign ? `in ${d1Lord.value.sign}${d1Lord.value.house ? ` · H${d1Lord.value.house}` : ''}` : null,
      detail: `graha:${d1Rashi.ruler}`
    }
  ];

  if (d9Rashi) {
    factItems.push({
      label: 'D9 Lagna (Navamsha)',
      value: `${d9Rashi.name} (${d9Rashi.westernName})`,
      sub: d9Lagna.pada != null ? `Navamsha ${d9Lagna.pada}/9${d9Lagna.vargottama ? ' · Vargottama' : ''}` : null,
      detail: `rashi:${d9Rashi.slug}`
    });
    factItems.push({
      label: 'D9 Lagna Lord',
      value: GRAHA_INFO[d9Rashi.ruler]?.name || titleCase(d9Rashi.ruler),
      sub: d9Lord?.value?.sign ? `D1 ${d9Lord.value.sign}` : null,
      detail: `graha:${d9Rashi.ruler}`
    });
  } else {
    factItems.push({ label: 'D9 Lagna', value: 'Needs exact time' });
  }

  sections.push(dpFacts(factItems));
  sections.push(threadSection(ctx?.thread?.({ scope: 'vedic', kind: 'lagna', id: 'self' })));

  const pinRashi = activeDiv === 'd9' ? d9Rashi?.slug : d1Rashi?.slug;
  return {
    label: 'Jyotish · Ascendant (Lagna)',
    // The Lagna note only when the rising rāśi holds across the birth-time window.
    editorialIds: ascFact.editorialId && ascFact.sensitivity !== 'timeSensitive' ? [ascFact.editorialId] : [],
    title: activeDiv === 'd9' && d9Rashi
      ? `D9 Lagna · ${d9Rashi.name} (${d9Rashi.westernName})`
      : `Lagna · ${d1Rashi.name} ${d1Deg}`.trim(),
    pin: pinRashi ? { kind: 'rashi', id: pinRashi } : null,
    sections
  };
}

export function renderVedicDetail(kind, id, ctx) {
  if (!ctx?.env) return null;
  const byId = factIndex(ctx.env);
  const d9 = ctx.d9 || computeNavamsha(ctx.env);
  if (kind === 'graha') return renderGraha(normSlug(id), byId, d9, ctx);
  if (kind === 'rashi') return renderRashi(id, byId, d9, ctx);
  if (kind === 'nakshatra') return renderNakshatra(id, byId, ctx);
  if (kind === 'dasha') return renderDasha(id, byId, d9, ctx);
  if (kind === 'antardasha') return renderAntardasha(id, byId, d9, ctx);
  if (kind === 'lagna') return renderLagna(byId, d9, ctx);
  return null;
}

registerDetailRenderer('vedic', renderVedicDetail);

export { ENGINE_DASHA_ORDER, ENGINE_DASHA_YEARS };
