/**
 * Timing lenses (All | Astrology | Human Design | Gene Keys | Vedic): which lens opens, what each
 * one puts on the ruler, and the Vimshottari spans the Vedic lens draws. Pure, DOM-free, clock-free.
 */

import { parseId } from '@natal/contract';
import { TIMING_LENSES, normalizeTimingLens, timingLensForSystem } from './systems.js';

export { TIMING_LENSES };

/** What each lens reads from, in one plain line under the title. */
export const TIMING_SCOPE_LINES = Object.freeze({
  all: 'Western transits, Human Design & Gene Keys sky, plus Vedic periods.',
  astrology: 'Western slow-planet transits to your birth chart (Tropical).',
  hd: 'The Human Design transit sky on your bodygraph: gates, channels and centers.',
  'gene-keys': 'The Sun and Earth keys of the day, and where the sky meets your 11 spheres.',
  vedic: 'Vimshottari Dasha periods, counted from your birth Moon (Lahiri sidereal).'
});

/** Shown when there is no chart yet. */
export const TIMING_EMPTY_SCOPE_LINE = 'Timing follows your chart through Astrology, Human Design, Gene Keys, and Vedic lenses.';

/** The lens to open: `?system=` first, then the chart system last viewed, else All. */
export function resolveTimingLens({ param = null, lastActive = null } = {}) {
  return normalizeTimingLens(param) || timingLensForSystem(lastActive) || 'all';
}

/** A Western transit chapter (not a Vimshottari period change). */
export function isWesternChapter(ch) {
  return ch?.kind !== 'period';
}

function lordsOf(ch) {
  try {
    const p = parseId(ch.editorialId);
    if (p?.family !== 'dasha' || !p.lord) return null;
    return { maha: p.lord, antar: p.sublord || p.lord, mahaChange: !p.sublord };
  } catch {
    return null;
  }
}

const dayBefore = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);

function spanList(anchors, era, windowEnd) {
  const sorted = anchors.filter((a) => a.start < windowEnd).sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  const out = [];
  sorted.forEach((a, i) => {
    if (out.length && out[out.length - 1].start === a.start) return;
    const next = sorted.slice(i + 1).find((n) => n.start > a.start);
    // era.end is the next period's first day (exclusive), so its last day held is the day before.
    const eraEnd = era && era.start === a.start && era.end ? dayBefore(era.end) : null;
    // Every end is the last day held: a change day belongs to the next span.
    out.push({ ...a, end: next ? dayBefore(next.start) : (eraEnd || windowEnd), open: !next && !eraEnd, endInclusive: true });
  });
  return out;
}

/**
 * Mahadasha and antardasha spans across the computed window, from the period-change chapters
 * (their peak is the change day) and the current era. Spans run from one change to the next;
 * before the first known change nothing is drawn rather than guessed.
 * Returns { maha: [{ level, lord, maha, start, end, current }], antar: [...] }, ISO dates.
 */
export function dashaSpans(timingData) {
  const empty = { maha: [], antar: [] };
  if (!timingData) return empty;
  const era = timingData.era || null;
  const windowEnd = timingData.range?.to || null;
  const mahaAnchors = [];
  const antarAnchors = [];
  for (const ch of timingData.chapters || []) {
    if (ch.kind !== 'period' || !ch.peaks?.[0]) continue;
    const lords = lordsOf(ch);
    if (!lords) continue;
    const start = ch.peaks[0];
    if (lords.mahaChange) mahaAnchors.push({ level: 'mahadasha', lord: lords.maha, maha: lords.maha, start, chapterId: ch.id });
    antarAnchors.push({ level: 'antardasha', lord: lords.antar, maha: lords.maha, start, chapterId: ch.id });
  }
  const m = era?.mahadasha;
  const a = era?.antardasha;
  if (m?.start && m?.end) mahaAnchors.push({ level: 'mahadasha', lord: m.lord, maha: m.lord, start: m.start, era: 'mahadasha' });
  if (a?.start && a?.end) antarAnchors.push({ level: 'antardasha', lord: a.lord, maha: m?.lord, start: a.start, era: 'antardasha' });

  if (!windowEnd) return empty;
  // The span the era describes (today's period) carries `era`, so it opens the era detail.
  const mark = (list, eraFact, kind) => list.map((s) => {
    const current = Boolean(eraFact && eraFact.start === s.start && eraFact.lord === s.lord);
    return { ...s, current, era: current ? kind : null };
  });
  return {
    maha: mark(spanList(mahaAnchors, m, windowEnd), m, 'mahadasha'),
    antar: mark(spanList(antarAnchors, a, windowEnd), a, 'antardasha')
  };
}

/** Whether a span holds a date (its end is inclusive when `endInclusive`). */
export function spanHolds(span, iso) {
  return Boolean(span) && span.start <= iso && (iso < span.end || (span.endInclusive && iso === span.end));
}

/** The spans holding a date: { maha, antar } (either may be null). */
export function dashaOn(spans, iso) {
  const hit = (list) => (list || []).find((s) => spanHolds(s, iso)) || null;
  return { maha: hit(spans?.maha), antar: hit(spans?.antar) };
}

/**
 * Ruler setup per lens. All and Astrology draw Western chapters only (no Vedic rows); Vedic draws
 * the Dasha spans over its period-change chapters; Human Design and Gene Keys show no ruler (their
 * sky changes daily, the scrubber still sets the date).
 */
export function rulerOptionsForLens(lens, timingData, spans = null) {
  const chapters = timingData?.chapters || [];
  if (lens === 'hd' || lens === 'gene-keys') return { show: false, era: null, dashaSpans: null, chapters: [] };
  if (lens === 'vedic') {
    const s = spans || dashaSpans(timingData);
    const periodChapters = chapters.filter((c) => !isWesternChapter(c));
    return {
      // Nothing to draw (no era, no change in the window): no empty ruler
      show: Boolean(timingData?.era || s.maha.length || periodChapters.length),
      era: timingData?.era || null,
      dashaSpans: s,
      chapters: periodChapters,
      initialPreset: '2y',
      trackKey: 'Top rows: Vimshottari Mahadasha and Antardasha; bars below: the month around each period change. ',
      emptyLabel: 'No Dasha period changes in this date window. Zoom out or pan to see others.'
    };
  }
  return { show: true, era: null, dashaSpans: null, chapters: chapters.filter(isWesternChapter) };
}
