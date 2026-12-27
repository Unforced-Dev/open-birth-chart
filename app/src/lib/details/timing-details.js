/**
 * Timing Slide-In Detail Panel Renderer.
 *
 * Registers `registerDetailRenderer('timing', renderTimingDetail)` covering:
 * - `chapter:<id>`   — qualifying transit/cycle/period chapters with pass dates,
 *                      cross-tradition notations, async @natal/editorial card, and actions
 * - `era:<kind>`     — Vimshottari Mahadasha / Antardasha period spans
 * - `dasha:<level>:<start>` — any other Mahadasha / Antardasha span on the Vedic lens ruler
 * - `weather:<id>`   — Today's Human Design sky weather facts
 * - `gate:<1..64>`   — Interactive transit bodygraph gates (birth vs. transit vs. both)
 * - `center:<key>`   — Interactive transit bodygraph centers
 *
 * Strictly pure DOM construction (ZERO innerHTML, ZERO inline [style] attributes),
 * zero raw ISO dates, zero raw `ch:` IDs, zero banned words, and zero Rudd IP.
 */

import {
  GATES,
  CHANNELS,
  CENTERS,
  GATE_DESCRIPTIONS,
  DASHA_YEARS
} from 'natalengine';
import { el, formatIsoDateShort } from '../dom.js';
import { isCorpusLoaded, loadCorpus, resolveEntry, traditionName } from '../corpus.js';
import { registerDetailRenderer } from '../detail-renderers.js';
import {
  dpSection,
  dpText,
  dpKeynote,
  dpCallout,
  dpFacts,
  dpChips,
  dpRow,
  dpLink,
  dpCard,
  dpTags,
  dpBadge
} from '../detail-panel.js';
import {
  bodyWord,
  chapterLeadSentence,
  citeLabel,
  humanRange,
  periodDates,
  periodTitle,
  titleCase,
  weatherPillText
} from '../human.js';
import { PLANET_NAMES, planetGlyph } from '../hd-glossary.js';
import { TRANSIT_SOURCE_LABELS } from '../hd-transit-graph.js';
import { spanHolds } from '../timing-lenses.js';

const SYSTEM_LABELS = Object.freeze({
  tropical: 'Western astrology (Tropical)',
  vedic: 'Jyotish (Lahiri Sidereal)',
  hd: 'Human Design',
  gk: 'Gene Keys',
  places: 'Astrocartography'
});

export const CENTER_DISPLAY = Object.freeze({
  head: 'Head',
  ajna: 'Ajna',
  throat: 'Throat',
  g: 'G',
  heart: 'Heart (Ego)',
  spleen: 'Spleen',
  solar: 'Solar Plexus',
  sacral: 'Sacral',
  root: 'Root'
});

function chapterHeadline(ch, ctx) {
  if (!ch) return '';
  const envEd = ctx?.fullTimingEnv?.editorial;
  for (const rid of (ch.resolved || [])) {
    if (envEd?.[rid]?.headline) return envEd[rid].headline;
  }
  if (ch.editorialId && isCorpusLoaded()) {
    const res = resolveEntry(ch.editorialId);
    if (res?.entry?.headline) return res.entry.headline;
  }
  return ch.lenses?.[0]?.label || citeLabel(ch.id);
}

function chapterPrimaryEntry(ch, ctx) {
  const envEd = ctx?.fullTimingEnv?.editorial;
  for (const rid of (ch.resolved || [])) {
    if (envEd?.[rid]?.headline) return envEd[rid];
  }
  if (ch?.editorialId && isCorpusLoaded()) {
    const res = resolveEntry(ch.editorialId);
    if (res?.entry?.headline) return res.entry;
  }
  return null;
}

function formatChapterWindow(ch) {
  if (!ch?.start || !ch?.end) return '—';
  if (ch.datePrecision === 'month') {
    const s = formatIsoDateShort(ch.start).replace(/ \d+,/, '');
    const e = formatIsoDateShort(ch.end).replace(/ \d+,/, '');
    return s === e ? `Around ${s}` : `Around ${s} — ${e}`;
  }
  const prefix = ch.datePrecision === 'approx' ? 'About ' : '';
  return `${prefix}${humanRange(ch.start, ch.end)}`;
}

function renderChapterDetail(id, ctx) {
  const chapters = ctx?.viewData?.chapters || ctx?.fullTimingEnv?.data?.chapters || [];
  const ch = chapters.find((c) => c.id === id)
    || (ctx?.fullTimingEnv?.data?.chapters || []).find((c) => c.id === id);
  if (!ch) return null;

  const selectedDate = ctx.selectedDate || ctx.viewData?.asOf || ctx.todayIso;
  const headline = chapterHeadline(ch, ctx);
  const primary = chapterPrimaryEntry(ch, ctx);
  const leadSentence = chapterLeadSentence(ch, selectedDate);
  const leadLens = ch.lenses?.[0] || null;
  const phase = ch.phase || 'upcoming';
  const isActive = phase === 'peak' || phase === 'approaching' || phase === 'integrating';

  const causeLabel = ch.kind === 'period'
    ? 'Vimshottari Dasha'
    : ch.body
      ? bodyWord(ch.body)
      : 'Slow-planet cycle';

  const factItems = [
    { label: 'Window', value: formatChapterWindow(ch), tabular: true },
    { label: 'Phase', value: titleCase(phase) },
    { label: 'Cause', value: causeLabel }
  ];
  if (leadLens?.orbDeg != null) {
    factItems.push({
      label: 'Orb on date',
      value: `${leadLens.orbDeg}° · ${leadLens.applying ? 'Closing' : 'Easing'}`,
      tabular: true
    });
  }

  const sections = [];

  if (leadSentence) {
    sections.push(dpCallout(leadSentence, { active: isActive }));
  }

  if (ch.sensitivity === 'timeSensitive') {
    sections.push(dpCallout(
      ctx?.fullTimingEnv?.uncertainty?.birthTime?.certainty === 'exact'
        ? 'This chapter touches a natal point that sits near a boundary: its dates would shift only if the recorded birth time were 15 minutes off.'
        : 'This chapter touches a time-sensitive natal point. Dates or exactness shift across your birth-time window.',
      { uncertain: true }
    ));
  }

  sections.push(dpFacts(factItems));

  // Exact pass dates (with jump-to-date buttons when wired)
  if (ch.peaks?.length && ch.datePrecision !== 'month') {
    const passChips = ch.peaks.map((pIso, idx) => {
      const lbl = ch.peaks.length > 1 ? `Pass ${idx + 1}: ${formatIsoDateShort(pIso)}` : formatIsoDateShort(pIso);
      if (ctx.actions?.onJumpToDate) {
        return el('button', {
          type: 'button',
          className: `dlink${pIso === selectedDate ? ' on' : ''}`,
          dataset: { jumpPeakDate: pIso },
          onClick: () => ctx.actions.onJumpToDate(pIso)
        }, lbl);
      }
      return dpBadge(lbl, pIso === selectedDate ? 'active' : '');
    });
    sections.push(dpSection(
      ch.peaks.length > 1 ? `Exact passes (${ch.peaks.length})` : 'Exact peak date',
      dpChips(...passChips),
      ctx.actions?.onJumpToDate
        ? dpText('Select a pass date to move the timeline cursor directly to that exact moment.', 'dp-soft')
        : null
    ));
  }

  // Cross-tradition notations (restate same event without double-counting)
  if (ch.lenses?.length) {
    const lensCards = ch.lenses.map((lens) => dpCard(
      SYSTEM_LABELS[lens.system] || titleCase(lens.system),
      [dpText(lens.label)],
      { meta: lens.system === ch.lenses[0].system ? 'Lead' : 'Notation' }
    ));
    sections.push(dpSection(
      'Same sky across notations',
      ...lensCards,
      dpText('Each notation describes the same astronomical position in its own coordinate frame without adding separate weight.', 'dp-soft')
    ));
  }

  // Related chapters sharing the same moving body (listed apart, never merged)
  const relatedChapters = (ch.related || [])
    .map((rid) => chapters.find((c) => c.id === rid))
    .filter(Boolean);
  if (relatedChapters.length) {
    sections.push(dpSection(
      'Other chapters from the same planet',
      dpChips(...relatedChapters.slice(0, 6).map((rel) => dpLink(
        'chapter',
        rel.id,
        chapterHeadline(rel, ctx),
        { sub: titleCase(rel.phase) }
      )))
    ));
  }

  // Actions: Write a note, Chapter reading, Copy for AI
  if (ctx.actions) {
    const actionBtns = [];
    if (ctx.actions.onWriteNote) {
      actionBtns.push(el('button', {
        type: 'button',
        className: 'btn btn-subtle btn-sm',
        dataset: { action: 'dp-write-note' },
        // The chapter's one question goes in the note box; the library may still be loading when the panel drew.
        onClick: async (e) => {
          const btn = e.currentTarget || e.target;
          if (btn.disabled) return;
          let question = primary?.question || null;
          if (!question && ch.editorialId) {
            btn.disabled = true;
            try {
              if (!isCorpusLoaded()) await loadCorpus();
              question = chapterPrimaryEntry(ch, ctx)?.question || null;
            } catch { /* write without the question */ }
            btn.disabled = false;
          }
          ctx.actions.onWriteNote(ch, headline, question);
        }
      }, 'Write a note'));
    }
    if (ctx.actions.onChapterReading) {
      actionBtns.push(el('button', {
        type: 'button',
        className: 'btn btn-subtle btn-sm',
        dataset: { action: 'dp-chapter-reading' },
        onClick: () => ctx.actions.onChapterReading(ch, headline)
      }, 'Chapter reading'));
    }
    if (ctx.actions.onCopyForAi) {
      actionBtns.push(el('button', {
        type: 'button',
        className: 'btn btn-subtle btn-sm',
        dataset: { action: 'dp-copy-ai' },
        onClick: () => ctx.actions.onCopyForAi(ch)
      }, 'Copy for AI'));
    }
    if (actionBtns.length) {
      sections.push(dpSection('Actions', el('div', { className: 'dp-action-row' }, ...actionBtns)));
    }
  }

  const editorialIds = [...new Set([...(ch.resolved || []), ch.editorialId].filter(Boolean))];

  return {
    label: `${ch.kind === 'period' ? 'Period Chapter' : 'Transit Chapter'} · ${titleCase(phase)}`,
    title: headline,
    pin: { kind: 'chapter', id: ch.id },
    editorialIds,
    sections
  };
}

function renderEraDetail(id, ctx) {
  const era = ctx?.fullTimingEnv?.data?.era;
  if (!era) return null;
  const kind = id === 'antardasha' ? 'antardasha' : 'mahadasha';
  const period = era[kind];
  if (!period) return null;

  const isMaha = kind === 'mahadasha';
  const title = periodTitle(period, isMaha ? 'Mahadasha' : 'Antardasha');
  const lordKey = String(period.lord || '').toLowerCase();
  const cycleYears = DASHA_YEARS?.[lordKey] ?? DASHA_YEARS?.[titleCase(lordKey)] ?? null;

  const facts = [
    { label: 'Tier', value: isMaha ? 'Major period (Mahadasha)' : 'Sub-period (Antardasha)' },
    { label: 'Dates', value: periodDates(period), tabular: true }
  ];
  if (isMaha && cycleYears != null) {
    facts.push({ label: 'Full cycle length', value: `${cycleYears} years`, tabular: true });
  }
  if (!isMaha && era.mahadasha) {
    facts.push({
      label: 'Inside Mahadasha',
      value: periodTitle(era.mahadasha, 'Mahadasha'),
      detail: 'era:mahadasha'
    });
  }

  const sections = [
    dpCallout(
      isMaha
        ? 'Vimshottari Mahadasha sets the multi-year background climate, counted from your birth Moon’s sidereal nakshatra (Lahiri).'
        : 'The Antardasha sub-period colors the current stretch inside your longer Mahadasha cycle.',
      { active: true }
    ),
    dpFacts(facts)
  ];

  if (period.sensitivity === 'timeSensitive') {
    sections.push(dpCallout(
      'Your birth-time window crosses a Moon boundary, so the exact transition dates or sub-lord can vary.',
      { uncertain: true }
    ));
  }

  const siblingKind = isMaha ? 'antardasha' : 'mahadasha';
  if (era[siblingKind]) {
    sections.push(dpSection(
      isMaha ? 'Current sub-period' : 'Parent major period',
      dpChips(dpLink(
        'era',
        siblingKind,
        periodTitle(era[siblingKind], siblingKind === 'mahadasha' ? 'Mahadasha' : 'Antardasha'),
        { sub: periodDates(era[siblingKind]) }
      ))
    ));
  }

  const edIds = [];
  if (period.editorialId) edIds.push(period.editorialId);
  if (period.id && !edIds.includes(period.id)) edIds.push(period.id);
  if (!isMaha && period.lord) edIds.push(`antardasha.${period.lord}`);

  return {
    label: 'Vimshottari Era · Jyotish (Lahiri)',
    title,
    pin: { kind: 'era', id: kind },
    editorialIds: edIds,
    sections
  };
}

/** A Vimshottari span from the Vedic lens ruler that is not today's era: `dasha:<level>:<start>`. */
function renderDashaSpanDetail(id, ctx) {
  const i = id.indexOf(':');
  const level = id.slice(0, i);
  const start = id.slice(i + 1);
  const list = level === 'mahadasha' ? ctx?.dashaSpans?.maha : ctx?.dashaSpans?.antar;
  const span = (list || []).find((s) => s.start === start);
  if (!span) return null;
  const isMaha = level === 'mahadasha';
  const title = periodTitle(span, isMaha ? 'Mahadasha' : 'Antardasha');
  const selectedDate = ctx.selectedDate || ctx.todayIso;
  const facts = [
    { label: 'Tier', value: isMaha ? 'Major period (Mahadasha)' : 'Sub-period (Antardasha)' },
    { label: 'Dates', value: periodDates(span), tabular: true }
  ];
  if (!isMaha && span.maha) facts.push({ label: 'Inside Mahadasha', value: periodTitle({ lord: span.maha }, 'Mahadasha') });
  const sections = [
    dpCallout(
      span.start > selectedDate
        ? `Begins ${formatIsoDateShort(span.start)}. Counted from your birth Moon’s sidereal nakshatra (Lahiri), not from the sky on that day.`
        : 'A Vimshottari period inside the ±366-day window, counted from your birth Moon’s sidereal nakshatra (Lahiri).',
      { active: spanHolds(span, selectedDate) }
    ),
    dpFacts(facts)
  ];
  const inWindow = !ctx.minDate || (span.start >= ctx.minDate && span.start <= ctx.maxDate);
  if (ctx.actions?.onJumpToDate && inWindow && span.start !== selectedDate) {
    sections.push(dpSection('Time Travel',
      dpChips(el('button', {
        type: 'button',
        className: 'dlink',
        dataset: { jumpPeakDate: span.start },
        onClick: () => ctx.actions.onJumpToDate(span.start)
      }, `Go to ${formatIsoDateShort(span.start)}`))
    ));
  }
  const edIds = isMaha ? [`dasha.${span.lord}`] : [`dasha.${span.maha}.${span.lord}`, `antardasha.${span.lord}`];
  return {
    label: 'Vimshottari Period · Jyotish (Lahiri)',
    title,
    pin: { kind: 'dasha', id },
    editorialIds: edIds,
    sections
  };
}

function renderWeatherDetail(id, ctx) {
  const weather = ctx?.fullTimingEnv?.data?.weather || [];
  const fact = weather.find((f) => f.id === id) || weather[Number(id)] || null;
  if (!fact) return null;

  const pillLabel = weatherPillText(fact);
  const gate = fact.value?.gate ?? null;
  const line = fact.value?.line ?? null;
  const isChannel = /^Channel /i.test(fact.label || '');
  const gateMatch = isChannel ? /(\d+)\s*[–-]\s*(\d+)/.exec(fact.label || '') : null;

  const sections = [
    dpCallout(
      isChannel
        ? 'Today’s sky bridges a complete Human Design channel with your birth chart. This is daily weather, scored separately from slow-planet chapters.'
        : 'Today’s transiting planet position in Human Design gate.line notation (Tropical frame). Daily sky weather does not change slow-planet chapter rankings.',
      { active: true }
    ),
    dpFacts([
      { label: 'Placement', value: pillLabel, tabular: true },
      { label: 'System', value: 'Human Design (Tropical)' },
      ...(gate != null ? [{ label: 'Gate', value: `Gate ${gate}${GATES[gate]?.name ? ` · ${GATES[gate].name}` : ''}`, detail: `gate:${gate}` }] : []),
      ...(line != null ? [{ label: 'Line', value: `Line ${line}`, tabular: true }] : [])
    ])
  ];

  if (gateMatch) {
    const g1 = Number(gateMatch[1]);
    const g2 = Number(gateMatch[2]);
    sections.push(dpSection(
      'Gates in this transit channel',
      dpChips(
        dpLink('gate', String(g1), `Gate ${g1}`, { sub: GATES[g1]?.name || '' }),
        dpLink('gate', String(g2), `Gate ${g2}`, { sub: GATES[g2]?.name || '' })
      )
    ));
  }

  return {
    label: 'Human Design Sky Weather',
    title: pillLabel,
    pin: gate != null ? { kind: 'gate', id: gate } : null,
    editorialIds: gate != null ? [`hexagram.${gate}`] : [],
    sections
  };
}

function renderTransitGateDetail(id, ctx) {
  const g = Number(id);
  const gate = GATES[g];
  if (!Number.isInteger(g) || !gate) return null;

  const transitGraph = ctx?.transitGraph || null;
  const source = transitGraph ? transitGraph.gateSource(g) : null;
  const transitActs = [];
  for (const [planet, act] of Object.entries(ctx?.transitActivations || {})) {
    if (act?.gate === g) transitActs.push({ planet, line: act.line });
  }
  const desc = GATE_DESCRIPTIONS?.[g] || null;
  const touchingChannels = CHANNELS.filter((ch) => ch.gates.includes(g));

  const sections = [];
  if (source) {
    sections.push(dpTags(dpBadge(TRANSIT_SOURCE_LABELS[source] || source, source === 'transit' || source === 'both' ? 'active' : '')));
  }

  if (transitActs.length) {
    sections.push(dpSection(
      `Transiting planets here (${formatIsoDateShort(ctx.selectedDate || ctx.todayIso)})`,
      ...transitActs.map((a) => dpRow(
        `${planetGlyph(a.planet)} ${PLANET_NAMES[a.planet] || titleCase(a.planet)}`,
        `Gate ${g}.${a.line}`
      ))
    ));
  }

  if (desc?.keynote) sections.push(dpKeynote(desc.keynote));
  if (desc?.description) sections.push(dpText(desc.description));

  if (touchingChannels.length) {
    sections.push(dpSection(
      'Connected channels',
      ...touchingChannels.map((ch) => {
        const other = ch.gates[0] === g ? ch.gates[1] : ch.gates[0];
        const isActiveCh = transitGraph?.channels?.some((c) => c.gates[0] === ch.gates[0] && c.gates[1] === ch.gates[1]);
        const chSource = isActiveCh ? transitGraph.channelSource(ch) : null;
        return dpRow(
          dpLink('gate', String(other), `${ch.gates.join('–')} ${ch.name}`),
          chSource ? TRANSIT_SOURCE_LABELS[chSource] : 'Open today'
        );
      })
    ));
  }

  if (gate.center) {
    sections.push(dpSection(
      'Center',
      dpChips(dpLink('center', gate.center, CENTER_DISPLAY[gate.center] || gate.center))
    ));
  }

  return {
    label: `Transit Sky · Gate ${g}`,
    title: gate.name || `Gate ${g}`,
    pin: { kind: 'gate', id: g },
    editorialIds: [`hexagram.${g}`],
    sections
  };
}

function renderTransitCenterDetail(id, ctx) {
  const c = CENTERS[id];
  if (!c) return null;
  const dn = CENTER_DISPLAY[id] || c.name || id;
  const transitGraph = ctx?.transitGraph || null;
  const definedNow = Boolean(transitGraph?.definedCenters?.has(id));
  const natalDefined = Boolean(transitGraph?.natalCenters?.has(id));

  const statusText = natalDefined
    ? 'Defined in your birth chart'
    : definedNow
      ? 'Temporarily defined by today’s transit sky'
      : 'Open in today’s sky';

  const centerGates = Object.keys(GATES)
    .map(Number)
    .filter((g) => GATES[g].center === id && transitGraph?.activeGates?.has(g))
    .sort((a, b) => a - b);

  const sections = [
    dpCallout(statusText, { active: definedNow }),
    c.definedMeaning ? dpText(c.definedMeaning) : null,
    centerGates.length
      ? dpSection(
          'Active gates in this center today',
          dpChips(...centerGates.map((g) => dpLink('gate', String(g), `Gate ${g}`, { sub: GATES[g]?.name || '' })))
        )
      : dpText('No active birth or transit gates in this center on this date.', 'dp-soft')
  ].filter(Boolean);

  return {
    label: `Transit Sky · ${dn} Center`,
    title: c.theme || `${dn} Center`,
    pin: { kind: 'center', id },
    sections
  };
}

export function renderTimingDetail(kind, id, ctx) {
  if (!ctx) return null;
  switch (kind) {
    case 'chapter': return renderChapterDetail(id, ctx);
    case 'era': return renderEraDetail(id, ctx);
    case 'dasha': return renderDashaSpanDetail(id, ctx);
    case 'weather': return renderWeatherDetail(id, ctx);
    case 'gate': return renderTransitGateDetail(id, ctx);
    case 'center': return renderTransitCenterDetail(id, ctx);
    default: return null;
  }
}

registerDetailRenderer('timing', renderTimingDetail);
