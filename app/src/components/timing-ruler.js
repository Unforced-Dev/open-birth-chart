/**
 * Zoomable Visual SVG Timeline Ruler for `/timing`.
 *
 * Pure ruler & viewport math ported from
 * open-human-design/src/features/transit-timeline/{ruler,viewport}.js,
 * rendered as a responsive SVG (`<svg class="tl-svg">`) with ZERO inline
 * `[style]` attributes (strict CSP & app-smoke.mjs clean).
 *
 * CSS-import-free so Node tests can import and exercise all math & DOM
 * rendering directly; styles live in `app/src/styles/timing-bond.css`.
 */

import { peakScore, phaseOn } from '@natal/contract';
import { el, clear, formatIsoDateShort } from '../lib/dom.js';
import { showTooltip, moveTooltip, hideTooltip } from '../lib/tooltip.js';
import { periodTitle, periodDates, titleCase } from '../lib/human.js';

export const SECOND = 1000;
export const HOUR = 60 * 60 * SECOND;
export const DAY = 24 * HOUR;

export const ZOOM_PRESETS = Object.freeze([
  { key: '1m', label: '1M', days: 30 },
  { key: '3m', label: '3M', days: 92 },
  { key: '6m', label: '6M', days: 183 },
  { key: '1y', label: '1Y', days: 365 },
  { key: '2y', label: '2Y', days: 732 }
]);

const MIN_SPAN_MS = 14 * DAY;
const MAX_VISIBLE_TRACKS = 8;
const RULER_H = 30;
const ERA_ROW_H = 19;
const ERA_GAP = 3;
const TRACK_H = 30;
const TRACK_GAP = 4;
const BAR_H = 24;
const BOTTOM_PAD = 12;
const DRAG_THRESHOLD_PX = 6;

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}) {
  const node = typeof document.createElementNS === 'function'
    ? document.createElementNS(SVG_NS, tag)
    : document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') node.textContent = String(value);
    else if (key === 'class') node.setAttribute('class', String(value));
    else if (key === 'style') continue; // Strict CSP: never emit inline style
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  return node;
}

// ===========================================================================
// Pure Date / Instant Helpers
// ===========================================================================

/** Parse YYYY-MM-DD as UTC midnight ms (noon when `noon: true`). */
export function isoToUtcMs(iso, { noon = false } = {}) {
  if (!iso || typeof iso !== 'string') return NaN;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), noon ? 12 : 0, 0, 0, 0);
}

/** Convert UTC ms back to YYYY-MM-DD (rounded to nearest UTC calendar day). */
export function utcMsToIso(ms) {
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// ===========================================================================
// Pure Viewport Math (ported from OHD transit-timeline/viewport.js)
// ===========================================================================

function validRange({ start, end } = {}) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    throw new RangeError('Invalid viewport range');
  }
  return end - start;
}

function validRatio(ratio) {
  if (!Number.isFinite(ratio)) throw new RangeError('Invalid viewport ratio');
}

/** Map a relative position (0..1) to an instant; positions outside extrapolate. */
export function instantAt(range, ratio) {
  const span = validRange(range);
  validRatio(ratio);
  return range.start + span * ratio;
}

/** Map an instant to a relative position; offscreen instants remain offscreen. */
export function ratioAt(range, instant) {
  const span = validRange(range);
  if (!Number.isFinite(instant)) throw new RangeError('Invalid viewport instant');
  return (instant - range.start) / span;
}

/** factor > 1 zooms in. Keep anchorRatio fixed to the nearest whole second. */
export function zoomWindow(
  range,
  factor,
  anchorRatio = 0.5,
  { minSpan = MIN_SPAN_MS, maxSpan = 733 * DAY } = {}
) {
  const span = validRange(range);
  if (!Number.isFinite(factor) || factor <= 0 ||
      !Number.isFinite(minSpan) || !Number.isFinite(maxSpan) ||
      minSpan < SECOND || maxSpan < minSpan ||
      !Number.isFinite(anchorRatio) || anchorRatio < 0 || anchorRatio > 1) {
    throw new RangeError('Invalid viewport zoom');
  }
  const nextSpan = Math.round(Math.max(minSpan, Math.min(maxSpan, span / factor)) / SECOND) * SECOND;
  const anchor = instantAt(range, anchorRatio);
  const start = Math.round((anchor - nextSpan * anchorRatio) / SECOND) * SECOND;
  return { start, end: start + nextSpan };
}

/** Shift by a signed duration, rounded to a whole second; preserve exact span. */
export function panWindow(range, deltaMs) {
  validRange(range);
  if (!Number.isFinite(deltaMs)) throw new RangeError('Invalid viewport pan');
  const shift = Math.round(deltaMs / SECOND) * SECOND;
  return { start: range.start + shift, end: range.end + shift };
}

/** Keep a viewport inside calculated [start, end), preserving its span where possible. */
export function clampWindow(range, bounds) {
  const span = validRange(range);
  const boundSpan = validRange(bounds);
  if (span >= boundSpan) return { start: bounds.start, end: bounds.end };
  const start = Math.max(bounds.start, Math.min(range.start, bounds.end - span));
  return { start, end: start + span };
}

/** Pan the window and selected instant; the instant keeps moving at a bound. */
export function panTimeline(range, selected, deltaMs, bounds) {
  if (!Number.isFinite(selected)) throw new RangeError('Invalid viewport instant');
  const shifted = panWindow(range, deltaMs);
  const shift = shifted.start - range.start;
  const span = range.end - range.start;
  let windowShift = shift;
  if (shift > 0 && selected < range.start + span * 0.35) {
    const recovery = Math.ceil((range.start + span * 0.35 - selected) / SECOND) * SECOND;
    windowShift = Math.max(0, shift - recovery);
  } else if (shift < 0 && selected > range.start + span * 0.65) {
    const recovery = Math.ceil((selected - range.start - span * 0.65) / SECOND) * SECOND;
    windowShift = Math.min(0, shift + recovery);
  }
  const nextRange = clampWindow(panWindow(range, windowShift), bounds);
  const nextSelected = Math.round((selected + shift) / SECOND) * SECOND;
  return {
    range: nextRange,
    selected: Math.max(nextRange.start, Math.min(nextRange.end - SECOND, nextSelected))
  };
}

/** Crop an interval to the viewport, preserving its source and prior clip flags. */
export function clipInterval(interval, range) {
  validRange(range);
  validRange(interval);
  const start = Math.max(interval.start, range.start);
  const end = Math.min(interval.end, range.end);
  if (end <= start) return null;
  return {
    ...interval,
    start,
    end,
    clippedStart: Boolean(interval.clippedStart || interval.start < range.start),
    clippedEnd: Boolean(interval.clippedEnd || interval.end > range.end)
  };
}

/** Build a centered clamped viewport range for a zoom preset in days. */
export function rangeForPreset(centerMs, presetDays, bounds) {
  const boundSpan = validRange(bounds);
  const span = Math.min(boundSpan, Math.max(MIN_SPAN_MS, presetDays * DAY));
  const half = Math.round(span / 2);
  return clampWindow({ start: centerMs - half, end: centerMs - half + span }, bounds);
}

// ===========================================================================
// Pure Calendar Ruler Math (ported from OHD transit-timeline/ruler.js)
// ===========================================================================

const zoneCache = new Map();
const labelCache = new Map();

function calendarZone(zone) {
  if (!zoneCache.has(zone)) {
    zoneCache.set(zone, {
      formatter: new Intl.DateTimeFormat('en-CA', {
        timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit'
      }),
      boundaries: new Map()
    });
  }
  return zoneCache.get(zone);
}

function calendarLabels(zone, locale) {
  const key = `${zone}\0${locale}`;
  if (!labelCache.has(key)) {
    labelCache.set(key, {
      date: new Intl.DateTimeFormat(locale, { timeZone: zone, month: 'short', day: 'numeric' }),
      month: new Intl.DateTimeFormat(locale, { timeZone: zone, month: 'short' }),
      monthYear: new Intl.DateTimeFormat(locale, { timeZone: zone, month: 'short', year: 'numeric' })
    });
  }
  return labelCache.get(key);
}

const labelWidth = (label) => Math.ceil([...label].reduce(
  (width, char) => width + (/[^\u0000-\u00ff]/.test(char) ? 9 : /[MW]/.test(char) ? 8 : 5.5),
  0
)) + 2;

/**
 * Local calendar day/week/month cells for the visible range.
 * Always emits human-readable labels (never raw YYYY-MM-DD strings).
 */
export function calendarRuler(range, zone = 'UTC', locale = 'en-US', widthPx = 640) {
  if (!Number.isFinite(range?.start) || !Number.isFinite(range?.end) || range.end <= range.start ||
      !Number.isFinite(widthPx) || widthPx <= 0) {
    throw new RangeError('Invalid calendar ruler range or width');
  }
  const { formatter: dateFormat, boundaries: dayBoundaries } = calendarZone(zone);
  const labels = calendarLabels(zone, locale);
  const dateAt = (instant) => {
    const parts = Object.fromEntries(dateFormat.formatToParts(instant).map((part) => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
  const duration = range.end - range.start;

  if (duration >= 20 * HOUR && duration <= 26 * HOUR) {
    const hourTitle = new Intl.DateTimeFormat(locale, {
      timeZone: zone, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
      timeZoneName: 'shortOffset', hourCycle: 'h23'
    });
    const wallFormatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
    const wallParts = (instant) => Object.fromEntries(wallFormatter.formatToParts(instant).map((part) => [part.type, part.value]));
    const wall = wallParts(range.start);
    let hourStart = range.start - Number(wall.minute) * 60_000 - Number(wall.second) * 1000
      - new Date(range.start).getUTCMilliseconds();
    const cells = [];
    const boundaries = [];
    while (hourStart < range.end) {
      const next = hourStart + HOUR;
      const start = Math.max(range.start, hourStart);
      const end = Math.min(range.end, next);
      if (end > start) {
        const hour = Number(wallParts(hourStart).hour);
        cells.push({
          start, end, dayStart: hourStart, dayEnd: next,
          date: dateAt(start), label: String(hour).padStart(2, '0'), showLabel: true,
          title: hourTitle.format(hourStart),
          tone: cells.length % 2, granularity: 'hour'
        });
        if (next < range.end) boundaries.push(next);
      }
      hourStart = next;
    }
    return { cells, boundaries };
  }

  if (duration > 60 * DAY) {
    const monthAt = (instant) => dateAt(instant).slice(0, 7);
    const cells = [];
    const boundaries = [];
    let start = range.start;
    let monthStart;
    while (start < range.end) {
      const month = monthAt(start);
      if (monthStart === undefined) {
        let low = start - 32 * DAY;
        while (monthAt(low) === month) low -= 32 * DAY;
        let high = start;
        while (high - low > 1) {
          const middle = low + Math.floor((high - low) / 2);
          if (monthAt(middle) === month) high = middle;
          else low = middle;
        }
        monthStart = high;
      }
      let high = start + 32 * DAY;
      while (monthAt(high) === month) high += 32 * DAY;
      let low = start;
      while (high - low > 1) {
        const middle = low + Math.floor((high - low) / 2);
        if (monthAt(middle) === month) low = middle;
        else high = middle;
      }
      const monthEnd = high;
      const end = Math.min(range.end, monthEnd);
      const year = Number(month.slice(0, 4));
      const monthNumber = Number(month.slice(5));
      const center = (monthStart + monthEnd) / 2;
      const space = Math.min(center - start, end - center) / duration * widthPx;
      const shortMonth = labels.month.format(monthStart + 12 * HOUR);
      const fullLabel = monthNumber === 1 ? `${shortMonth} ${year}` : shortMonth;
      const compactLabel = monthNumber === 1 ? String(year) : shortMonth.slice(0, 1);
      const label = labelWidth(fullLabel) / 2 <= space
        ? fullLabel
        : labelWidth(shortMonth) / 2 <= space
          ? shortMonth
          : compactLabel;
      cells.push({
        start, end, dayStart: monthStart, dayEnd: monthEnd,
        date: `${month}-01`, label, dayLabel: String(monthNumber),
        showLabel: labelWidth(label) / 2 <= space,
        tone: (year * 12 + monthNumber) % 2,
        granularity: 'month'
      });
      if (end < range.end) boundaries.push(end);
      start = end;
      monthStart = monthEnd;
    }
    return { cells, boundaries };
  }

  // Day-level ruler (<= 60 days)
  const cells = [];
  const boundaries = [];
  let start = range.start;
  let dayStart;
  while (start < range.end) {
    const date = dateAt(start);
    if (dayStart === undefined) {
      let low = start - DAY;
      while (dateAt(low) === date) low -= DAY;
      let high = start;
      while (high - low > 1) {
        const middle = low + Math.floor((high - low) / 2);
        if (dateAt(middle) === date) high = middle;
        else low = middle;
      }
      dayStart = high;
    }
    let next = dayBoundaries.get(date);
    if (next === undefined || next <= start) {
      let high = start + DAY;
      while (dateAt(high) === date) high += DAY;
      let low = start;
      while (high - low > 1) {
        const middle = low + Math.floor((high - low) / 2);
        if (dateAt(middle) === date) low = middle;
        else high = middle;
      }
      next = high;
      dayBoundaries.set(date, next);
      if (dayBoundaries.size > 128) dayBoundaries.delete(dayBoundaries.keys().next().value);
    }
    const end = Math.min(range.end, next);
    const dayNum = Number(date.slice(-2));
    cells.push({
      start, end, dayStart, dayEnd: next, date,
      label: labels.date.format(dayStart + 12 * HOUR),
      dayLabel: dayNum === 1 ? labels.month.format(dayStart + 12 * HOUR) : String(dayNum),
      showLabel: false,
      tone: cells.length % 2,
      granularity: 'day'
    });
    if (end < range.end) boundaries.push(end);
    start = end;
    dayStart = next;
  }

  const longWindow = duration > 10 * DAY;
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    const center = (cell.dayStart + cell.dayEnd) / 2;
    const leftSpace = (center - cell.start) / duration * widthPx;
    const rightSpace = (cell.end - center) / duration * widthPx;
    const full = cell.label;
    const dayNum = Number(cell.date.slice(-2));
    if (longWindow) {
      // On 14-60d windows show clean week/5-day ticks + month starts so labels never crowd
      const isMilestone = dayNum === 1 || dayNum === 8 || dayNum === 15 || dayNum === 22;
      cell.label = dayNum === 1 ? full : String(dayNum);
      cell.showLabel = isMilestone && labelWidth(cell.label) / 2 <= Math.min(leftSpace, rightSpace) + 12;
    } else {
      cell.label = labelWidth(full) / 2 > Math.min(leftSpace, rightSpace) ? cell.dayLabel : full;
      cell.showLabel = labelWidth(cell.label) / 2 <= Math.min(leftSpace, rightSpace);
    }
  }
  return { cells, boundaries };
}

// ===========================================================================
// Track Selection & Clipping (Pure, Testable)
// ===========================================================================

/**
 * Filter, rank, and clip qualifying chapters for the current viewport range.
 */
export function selectVisibleChapterTracks(chapters, range, selectedDate, bounds, { maxTracks = MAX_VISIBLE_TRACKS } = {}) {
  const clipped = [];
  for (const ch of chapters || []) {
    const startMs = isoToUtcMs(ch.start);
    // Chapter dates are inclusive calendar days; end at end-of-day UTC
    const endMs = isoToUtcMs(ch.end) + DAY;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
    const hit = clipInterval({
      start: startMs,
      end: endMs,
      clippedStart: bounds ? startMs < bounds.start : false,
      clippedEnd: bounds ? endMs > bounds.end : false,
      chapter: ch
    }, range);
    if (!hit) continue;
    const phase = phaseOn(ch, selectedDate);
    const active = phase === 'peak' || phase === 'approaching' || phase === 'integrating';
    clipped.push({
      ...hit,
      phase,
      active,
      peakWeight: peakScore(ch)
    });
  }

  clipped.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    if (b.peakWeight !== a.peakWeight) return b.peakWeight - a.peakWeight;
    return a.chapter.start < b.chapter.start ? -1 : a.chapter.start > b.chapter.start ? 1 : 0;
  });

  return {
    tracks: clipped.slice(0, maxTracks),
    totalInRange: clipped.length,
    hiddenCount: Math.max(0, clipped.length - maxTracks)
  };
}

function truncateForWidth(text, maxPx) {
  const s = String(text || '').trim();
  if (!s || maxPx < 32) return '';
  const maxChars = Math.floor((maxPx - 10) / 6.3);
  if (maxChars < 4) return '';
  if (s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(3, maxChars - 1))}…`;
}

// ===========================================================================
// Interactive SVG Timeline Controller (Zero Inline Styles)
// ===========================================================================

let rulerSeq = 0;

/**
 * Mount a zoomable, pannable SVG timeline ruler inside `container`.
 *
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {string} opts.minDate - YYYY-MM-DD (scan start)
 * @param {string} opts.maxDate - YYYY-MM-DD (scan end)
 * @param {string} opts.todayIso - YYYY-MM-DD
 * @param {string} opts.selectedDate - YYYY-MM-DD
 * @param {object|null} [opts.era] - `{ mahadasha, antardasha }` or null when omitted
 * @param {Array<object>} opts.chapters - chapters from timing envelope
 * @param {string|null} [opts.leadChapterId] - current lead chapter id
 * @param {function} [opts.getHeadline] - (chapter) => string
 * @param {function} [opts.onSelectDate] - (isoDate) => void
 * @param {function} [opts.onSelectChapter] - (chapter) => void
 * @param {function} [opts.onSelectEra] - ('mahadasha'|'antardasha') => void
 * @param {object|null} [opts.dashaSpans] - { maha, antar } Vimshottari spans across the window (Vedic lens); replaces the single `era` bars
 * @param {string} [opts.trackKey] - footer line naming what the rows show
 * @param {string} [opts.emptyLabel] - text when no chapter falls in the window
 * @param {string} [opts.initialPreset] - '1m' | '3m' | '6m' | '1y' | '2y' (default '6m')
 * @param {string} [opts.zone] - IANA timezone (default 'UTC')
 */
export function createTimingRuler(container, opts = {}) {
  const boundsStart = isoToUtcMs(opts.minDate);
  const boundsEnd = isoToUtcMs(opts.maxDate) + DAY;
  const bounds = { start: boundsStart, end: boundsEnd };
  const todayIso = opts.todayIso;
  const todayMs = isoToUtcMs(todayIso, { noon: true });
  const zone = opts.zone || 'UTC';
  const getHeadline = opts.getHeadline || ((ch) => ch.lenses?.[0]?.label || ch.editorialId || ch.id);

  let selectedDate = opts.selectedDate || todayIso;
  let selectedMs = isoToUtcMs(selectedDate, { noon: true });
  let leadChapterId = opts.leadChapterId || null;
  let pinnedKey = null; // e.g. 'chapter:...' or 'era:mahadasha'
  let currentEraSpans = new Map(); // detail key -> span drawn in the Era rows

  /**
   * Era rows: `opts.dashaSpans` ({ maha, antar } span lists, Vedic lens) or today's `opts.era`.
   * Each span: { level, lord, start, end, detail, eraKind?, current?, fullWidth?, endInclusive? }.
   */
  function buildEraRows() {
    if (opts.dashaSpans) {
      const toSpan = (s) => ({
        ...s,
        detail: s.era ? `era:${s.era}` : `dasha:${s.level}:${s.start}`,
        eraKind: s.era || null
      });
      return [
        { level: 'mahadasha', spans: (opts.dashaSpans.maha || []).map(toSpan) },
        { level: 'antardasha', spans: (opts.dashaSpans.antar || []).map(toSpan) }
      ].filter((r) => r.spans.length);
    }
    const maha = opts.era?.mahadasha;
    if (!maha) return [];
    const rows = [{
      level: 'mahadasha',
      spans: [{ ...maha, level: 'mahadasha', detail: 'era:mahadasha', eraKind: 'mahadasha', current: true, fullWidth: true }]
    }];
    const antara = opts.era?.antardasha;
    if (antara?.start && antara?.end) {
      rows.push({
        level: 'antardasha',
        spans: [{ ...antara, level: 'antardasha', detail: 'era:antardasha', eraKind: 'antardasha', current: true }]
      });
    }
    return rows;
  }
  let activePreset = opts.initialPreset || '6m';
  const initPresetObj = ZOOM_PRESETS.find((p) => p.key === activePreset) || ZOOM_PRESETS[2];
  let range = rangeForPreset(selectedMs, initPresetObj.days, bounds);
  let measuredWidth = Math.max(340, Math.min(960, Math.round(container?.clientWidth || 780)));

  clear(container);

  const presetBtns = ZOOM_PRESETS.map((p) => el('button', {
    type: 'button',
    className: `btn btn-subtle btn-sm tl-preset-btn${p.key === activePreset ? ' is-active' : ''}`,
    'aria-pressed': String(p.key === activePreset),
    dataset: { tlPreset: p.key },
    onClick: () => setZoomPreset(p.key)
  }, p.label));

  const zoomOutBtn = el('button', {
    type: 'button',
    className: 'btn btn-subtle btn-sm tl-zoom-btn',
    'aria-label': 'Zoom out timeline',
    dataset: { tlAction: 'zoom-out' },
    onClick: () => zoomBy(0.65, 0.5)
  }, '−');

  const zoomInBtn = el('button', {
    type: 'button',
    className: 'btn btn-subtle btn-sm tl-zoom-btn',
    'aria-label': 'Zoom in timeline',
    dataset: { tlAction: 'zoom-in' },
    onClick: () => zoomBy(1.5, 0.5)
  }, '+');

  const windowSpanLabel = el('span', { className: 'tl-window-label small muted tabular', dataset: { role: 'tl-window-label' } });

  const toolbar = el('div', { className: 'tl-toolbar', dataset: { role: 'tl-toolbar' } },
    el('div', { className: 'tl-preset-group', role: 'group', 'aria-label': 'Timeline zoom range' }, ...presetBtns),
    el('div', { className: 'tl-zoom-controls' }, zoomOutBtn, zoomInBtn),
    windowSpanLabel
  );

  const svgHost = el('div', { className: 'tl-svg-host', dataset: { role: 'tl-svg-host' } });
  const footerNote = el('div', { className: 'tl-footer-note small muted', dataset: { role: 'tl-footer-note' } });

  const root = el('div', { className: 'tl-ruler-wrap', dataset: { role: 'timing-ruler' } },
    toolbar,
    svgHost,
    footerNote
  );
  container.append(root);

  let svgElRef = null;
  let currentTracksById = new Map();
  let dragState = null;
  let suppressClick = false;
  const uid = ++rulerSeq;

  function syncPresetButtons() {
    for (const btn of presetBtns) {
      const on = btn.dataset.tlPreset === activePreset;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
    }
    const spanDays = Math.round((range.end - range.start) / DAY);
    zoomInBtn.disabled = (range.end - range.start) <= MIN_SPAN_MS + DAY;
    zoomOutBtn.disabled = (range.end - range.start) >= (bounds.end - bounds.start) - DAY;
    const fromIso = utcMsToIso(range.start);
    const toIso = utcMsToIso(range.end - DAY);
    windowSpanLabel.textContent = `${formatIsoDateShort(fromIso)} – ${formatIsoDateShort(toIso)} (${spanDays}d)`;
  }

  function buildChapterTooltip(ch, phase) {
    const headline = getHeadline(ch);
    const lines = [
      `${formatIsoDateShort(ch.start)} – ${formatIsoDateShort(ch.end)} · ${titleCase(phase)}`
    ];
    if (ch.peaks?.length && ch.datePrecision !== 'month') {
      const peakStr = ch.peaks.slice(0, 3).map((p) => formatIsoDateShort(p)).join(', ');
      lines.push(`Peak${ch.peaks.length > 1 ? 's' : ''}: ${peakStr}`);
    }
    const leadLens = ch.lenses?.[0];
    if (leadLens?.orbDeg != null) {
      lines.push(`Orb: ${leadLens.orbDeg}° (${leadLens.applying ? 'closing' : 'easing'})`);
    }
    lines.push('Click for details');
    return { title: headline, lines };
  }

  function buildEraTooltip(kind, period) {
    return {
      title: periodTitle(period, kind === 'mahadasha' ? 'Mahadasha' : 'Antardasha'),
      lines: [periodDates(period), 'Click for Vedic era details']
    };
  }

  function render() {
    syncPresetButtons();
    const vw = measuredWidth;
    const xOf = (ms) => ratioAt(range, ms) * vw;

    const ruler = calendarRuler(range, zone, 'en-US', vw);
    const eraRows = buildEraRows();
    const hasEra = eraRows.length > 0;
    const eraBlockH = hasEra ? (eraRows.length > 1 ? ERA_ROW_H * 2 + ERA_GAP + 4 : ERA_ROW_H + 5) : 0;
    const { tracks, hiddenCount } = selectVisibleChapterTracks(opts.chapters, range, selectedDate, bounds);

    let y = RULER_H;
    const eraY = hasEra ? y + 4 : null;
    if (hasEra) y += eraBlockH + 4;

    const tracksTop = y + 4;
    const tracksHeight = tracks.length
      ? tracks.length * (TRACK_H + TRACK_GAP)
      : TRACK_H + 6;
    const vh = Math.max(120, tracksTop + tracksHeight + BOTTOM_PAD);

    const svg = svgEl('svg', {
      class: 'tl-svg',
      viewBox: `0 0 ${vw} ${vh}`,
      width: String(vw),
      height: String(vh),
      role: 'group',
      'aria-label': `Visual timing timeline from ${formatIsoDateShort(utcMsToIso(range.start))} to ${formatIsoDateShort(utcMsToIso(range.end - DAY))}`
    });

    // 1. Background alternating bands & vertical gridlines
    const bgGroup = svgEl('g', { class: 'tl-bg-layer' });
    for (const cell of ruler.cells) {
      const x1 = Math.max(0, xOf(cell.start));
      const x2 = Math.min(vw, xOf(cell.end));
      if (x2 <= x1) continue;
      // Ruler header cell
      bgGroup.appendChild(svgEl('rect', {
        x: x1.toFixed(1),
        y: '0',
        width: (x2 - x1).toFixed(1),
        height: String(RULER_H),
        class: cell.tone ? 'tl-ruler-cell tl-tone-odd' : 'tl-ruler-cell tl-tone-even'
      }));
      // Full-height column band
      bgGroup.appendChild(svgEl('rect', {
        x: x1.toFixed(1),
        y: String(RULER_H),
        width: (x2 - x1).toFixed(1),
        height: String(vh - RULER_H),
        class: cell.tone ? 'tl-band tl-band-odd' : 'tl-band tl-band-even'
      }));
    }
    for (const bMs of ruler.boundaries) {
      const bx = xOf(bMs);
      if (bx <= 0 || bx >= vw) continue;
      bgGroup.appendChild(svgEl('line', {
        x1: bx.toFixed(1),
        y1: '0',
        x2: bx.toFixed(1),
        y2: String(vh),
        class: 'tl-gridline'
      }));
    }
    // Ruler bottom hairline
    bgGroup.appendChild(svgEl('line', {
      x1: '0',
      y1: String(RULER_H),
      x2: String(vw),
      y2: String(RULER_H),
      class: 'tl-ruler-divider'
    }));
    svg.appendChild(bgGroup);

    // 2. Ruler text labels
    const labelGroup = svgEl('g', { class: 'tl-ruler-labels', 'pointer-events': 'none' });
    for (const cell of ruler.cells) {
      if (!cell.showLabel) continue;
      const cellX1 = Math.max(0, xOf(cell.start));
      const cellX2 = Math.min(vw, xOf(cell.end));
      const cellW = cellX2 - cellX1;
      if (cell.granularity === 'month' && cellW < 28) continue;
      const cx = (cellX1 + cellX2) / 2;
      if (cx < 18 || cx > vw - 18) continue;
      labelGroup.appendChild(svgEl('text', {
        x: cx.toFixed(1),
        y: '19',
        'text-anchor': 'middle',
        class: 'tl-ruler-label',
        text: cell.label
      }));
    }
    svg.appendChild(labelGroup);

    // 3. Track 1 — Era rows (Vimshottari Mahadasha / Antardasha), omitted honestly if unknown birth time
    if (hasEra) {
      const eraGroup = svgEl('g', { class: 'tl-era-layer' });
      currentEraSpans = new Map();
      eraRows.forEach((row, rowIdx) => {
        const rowY = eraY + rowIdx * (ERA_ROW_H + ERA_GAP);
        const isSub = row.level === 'antardasha';
        for (const span of row.spans) {
          const sMs = isoToUtcMs(span.start);
          const eMs = isoToUtcMs(span.end) + (span.endInclusive ? DAY : 0);
          const clip = (Number.isFinite(sMs) && Number.isFinite(eMs) && eMs > sMs)
            ? clipInterval({ start: sMs, end: eMs }, range)
            : (span.fullWidth ? { start: range.start, end: range.end } : null);
          if (!clip) continue;
          const x1 = Math.max(0, xOf(clip.start));
          const x2 = Math.min(vw, xOf(clip.end));
          const w = Math.max(isSub ? 6 : 4, x2 - x1);
          const label = periodTitle(span, isSub ? 'Antardasha' : 'Mahadasha');
          const key = span.detail;
          currentEraSpans.set(key, span);
          const g = svgEl('g', {
            class: `tl-era-bar${isSub ? ' tl-era-sub' : ''}${span.current ? ' is-current' : ''}${pinnedKey === key ? ' is-pinned' : ''}`,
            role: 'button',
            tabindex: '0',
            'aria-label': `${label} (${periodDates(span)})`,
            'data-detail': key,
            'data-era-kind': span.eraKind || null,
            'data-era-span': key
          });
          g.appendChild(svgEl('rect', {
            x: x1.toFixed(1),
            y: String(rowY),
            width: w.toFixed(1),
            height: String(ERA_ROW_H),
            rx: '4',
            class: isSub ? 'tl-era-antara-rect' : 'tl-era-maha-rect'
          }));
          // Name the system only when the whole prefixed label fits; never at the cost of the period name.
          const prefixed = isSub ? label : `Vedic Dasha · ${label}`;
          const text = truncateForWidth(prefixed, w - 8) === prefixed ? prefixed : truncateForWidth(label, w - 8);
          if (text) {
            g.appendChild(svgEl('text', {
              x: (x1 + 8).toFixed(1),
              y: String(rowY + 13),
              class: isSub ? 'tl-era-sub-label' : 'tl-era-label',
              'pointer-events': 'none',
              text
            }));
          }
          eraGroup.appendChild(g);
        }
      });
      // Subtle divider below Era track
      eraGroup.appendChild(svgEl('line', {
        x1: '0',
        y1: String(eraY + eraBlockH),
        x2: String(vw),
        y2: String(eraY + eraBlockH),
        class: 'tl-track-divider'
      }));
      svg.appendChild(eraGroup);
    }

    // 4. Tracks 2..N — Qualifying Chapters
    const chGroup = svgEl('g', { class: 'tl-chapters-layer' });
    if (!tracks.length) {
      chGroup.appendChild(svgEl('text', {
        x: String(Math.round(vw / 2)),
        y: String(tracksTop + 18),
        'text-anchor': 'middle',
        class: 'tl-empty-label',
        text: opts.emptyLabel || 'Quiet sky in this date window — zoom out or pan to explore other months.'
      }));
    } else {
      tracks.forEach((t, idx) => {
        const ch = t.chapter;
        const rowY = tracksTop + idx * (TRACK_H + TRACK_GAP);
        const bx1 = Math.max(1, xOf(t.start));
        const bx2 = Math.min(vw - 1, xOf(t.end));
        const bw = Math.max(6, bx2 - bx1);
        const isLead = ch.id === leadChapterId;
        const isPinned = pinnedKey === `chapter:${ch.id}`;
        const headline = getHeadline(ch);

        const barG = svgEl('g', {
          class: `tl-ch-group tl-phase-${t.phase}${isLead ? ' is-lead' : ''}${isPinned ? ' is-pinned' : ''}`,
          role: 'button',
          tabindex: '0',
          'aria-label': `${headline}, ${formatIsoDateShort(ch.start)} to ${formatIsoDateShort(ch.end)}, ${titleCase(t.phase)}`,
          'data-detail': `chapter:${ch.id}`,
          'data-tl-chapter': ch.id,
          'data-phase': t.phase,
          'data-tl-uid': String(uid)
        });

        barG.appendChild(svgEl('rect', {
          x: bx1.toFixed(1),
          y: String(rowY + 2),
          width: bw.toFixed(1),
          height: String(BAR_H),
          rx: '5',
          class: 'tl-ch-bar'
        }));

        // Dashed end-caps when clipped at ±366d boundary or viewport edge
        if (t.clippedStart) {
          barG.appendChild(svgEl('line', {
            x1: bx1.toFixed(1),
            y1: String(rowY + 2),
            x2: bx1.toFixed(1),
            y2: String(rowY + 2 + BAR_H),
            class: 'tl-clip-cap'
          }));
        }
        if (t.clippedEnd) {
          barG.appendChild(svgEl('line', {
            x1: bx2.toFixed(1),
            y1: String(rowY + 2),
            x2: bx2.toFixed(1),
            y2: String(rowY + 2 + BAR_H),
            class: 'tl-clip-cap'
          }));
        }

        // Peak diamond markers tucked along bottom edge so they never collide with bar headline text
        if (ch.peaks?.length && ch.datePrecision !== 'month') {
          const cy = rowY + 2 + BAR_H - 1;
          for (const pIso of ch.peaks) {
            const pMs = isoToUtcMs(pIso, { noon: true });
            if (pMs < range.start || pMs > range.end) continue;
            const px = xOf(pMs);
            const r = 3.5;
            barG.appendChild(svgEl('polygon', {
              points: `${px.toFixed(1)},${(cy - r).toFixed(1)} ${(px + r).toFixed(1)},${cy.toFixed(1)} ${px.toFixed(1)},${(cy + r).toFixed(1)} ${(px - r).toFixed(1)},${cy.toFixed(1)}`,
              class: 'tl-peak-diamond',
              'pointer-events': 'none'
            }));
          }
        }

        // Bar label (inside wide bar or beside narrow bar)
        const innerLabel = truncateForWidth(headline, bw - 14);
        if (innerLabel) {
          barG.appendChild(svgEl('text', {
            x: (bx1 + 8).toFixed(1),
            y: String(rowY + 15.5),
            class: 'tl-ch-label',
            'pointer-events': 'none',
            text: innerLabel
          }));
        } else {
          const roomRight = vw - bx2 - 8;
          const roomLeft = bx1 - 8;
          if (roomRight >= 64) {
            const sideLbl = truncateForWidth(headline, Math.min(220, roomRight));
            if (sideLbl) {
              barG.appendChild(svgEl('text', {
                x: (bx2 + 6).toFixed(1),
                y: String(rowY + 15.5),
                class: 'tl-ch-label-outside',
                'pointer-events': 'none',
                text: sideLbl
              }));
            }
          } else if (roomLeft >= 64) {
            const sideLbl = truncateForWidth(headline, Math.min(220, roomLeft));
            if (sideLbl) {
              barG.appendChild(svgEl('text', {
                x: (bx1 - 6).toFixed(1),
                y: String(rowY + 15.5),
                'text-anchor': 'end',
                class: 'tl-ch-label-outside',
                'pointer-events': 'none',
                text: sideLbl
              }));
            }
          }
        }

        chGroup.appendChild(barG);
      });
    }
    svg.appendChild(chGroup);

    // 5. Today subtle tick hairline
    if (todayMs >= range.start && todayMs <= range.end) {
      const tx = xOf(todayMs);
      const todayG = svgEl('g', { class: 'tl-today-layer', 'pointer-events': 'none' });
      todayG.appendChild(svgEl('line', {
        x1: tx.toFixed(1),
        y1: String(RULER_H),
        x2: tx.toFixed(1),
        y2: String(vh),
        class: 'tl-today-line'
      }));
      todayG.appendChild(svgEl('circle', {
        cx: tx.toFixed(1),
        cy: String(RULER_H),
        r: '3',
        class: 'tl-today-dot'
      }));
      svg.appendChild(todayG);
    }

    // 6. SelectedDate vertical cursor hairline + ruler pointer (starts below month text so labels stay crisp)
    if (selectedMs >= range.start && selectedMs <= range.end) {
      const cx = xOf(selectedMs);
      const curG = svgEl('g', { class: 'tl-cursor-layer', 'pointer-events': 'none' });
      curG.appendChild(svgEl('line', {
        x1: cx.toFixed(1),
        y1: String(RULER_H - 3),
        x2: cx.toFixed(1),
        y2: String(vh),
        class: 'tl-cursor-line'
      }));
      curG.appendChild(svgEl('polygon', {
        points: `${(cx - 5).toFixed(1)},${RULER_H - 7} ${(cx + 5).toFixed(1)},${RULER_H - 7} ${cx.toFixed(1)},${RULER_H}`,
        class: 'tl-cursor-head'
      }));
      svg.appendChild(curG);
    }

    currentTracksById = new Map(tracks.map((t) => [t.chapter.id, t]));

    const prevActive = globalThis.document?.activeElement;
    const focusedDetail = prevActive && svgHost.contains(prevActive)
      ? prevActive.getAttribute?.('data-detail')
      : null;

    clear(svgHost);
    svgHost.append(svg);
    svgElRef = svg;

    if (focusedDetail) {
      const replacement = [...svg.querySelectorAll('[data-detail]')].find(
        (n) => n.getAttribute('data-detail') === focusedDetail
      );
      replacement?.focus?.({ preventScroll: true });
    }

    const trackKey = opts.trackKey || (hasEra ? 'Top rows: Vedic Dasha periods; bars below: Western transit chapters. ' : 'Bars: Western transit chapters. ');
    footerNote.textContent = trackKey + (hiddenCount > 0
      ? `Showing top ${tracks.length} of ${tracks.length + hiddenCount} chapters in view · drag ruler to scrub, drag tracks to pan, click any bar for details.`
      : 'Drag ruler to scrub date · drag tracks to pan · Ctrl/Cmd + scroll to zoom · click any bar for details.');
  }

  function clientXToIso(clientX) {
    const target = svgElRef || svgHost;
    const rect = target?.getBoundingClientRect?.();
    if (!rect || !rect.width) return selectedDate;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ms = instantAt(range, ratio);
    const clampedMs = Math.max(bounds.start, Math.min(bounds.end - DAY, ms));
    return utcMsToIso(clampedMs) || selectedDate;
  }

  function scrubToClientX(clientX) {
    const nextIso = clientXToIso(clientX);
    if (nextIso && nextIso !== selectedDate) {
      selectedDate = nextIso;
      selectedMs = isoToUtcMs(selectedDate, { noon: true });
      render();
      opts.onSelectDate?.(selectedDate);
    }
  }

  // Bind persistent listeners to svgHost so scrub/pan survives inner SVG re-renders
  svgHost.addEventListener('pointerover', (evt) => {
    if (evt.pointerType === 'touch' || dragState) return;
    const chEl = evt.target?.closest?.('[data-tl-chapter]');
    if (chEl && svgHost.contains(chEl)) {
      const t = currentTracksById.get(chEl.getAttribute('data-tl-chapter'));
      if (t) showTooltip(evt, buildChapterTooltip(t.chapter, t.phase));
      return;
    }
    const eraEl = evt.target?.closest?.('[data-era-span]');
    if (eraEl && svgHost.contains(eraEl)) {
      const span = currentEraSpans.get(eraEl.getAttribute('data-era-span'));
      if (span) showTooltip(evt, buildEraTooltip(span.level, span));
    }
  });

  svgHost.addEventListener('pointermove', (evt) => {
    if (dragState) {
      const dx = evt.clientX - dragState.startX;
      if (!dragState.moved && Math.abs(dx) >= DRAG_THRESHOLD_PX) {
        dragState.moved = true;
        try { svgHost.setPointerCapture?.(evt.pointerId); } catch {}
      }
      if (dragState.mode === 'scrub') {
        scrubToClientX(evt.clientX);
        return;
      }
      if (dragState.moved) {
        hideTooltip();
        svgHost.classList.add('is-panning');
        const rect = (svgElRef || svgHost).getBoundingClientRect?.();
        const widthPx = rect?.width || measuredWidth;
        const span = dragState.startRange.end - dragState.startRange.start;
        const deltaMs = -(dx / widthPx) * span;
        const nextRange = clampWindow(panWindow(dragState.startRange, deltaMs), bounds);
        if (nextRange.start !== range.start || nextRange.end !== range.end) {
          range = nextRange;
          activePreset = null;
          render();
        }
      }
      return;
    }
    if (evt.pointerType !== 'touch') moveTooltip(evt);
  });

  svgHost.addEventListener('pointerout', (evt) => {
    const rt = evt.relatedTarget;
    const staying = rt && svgHost.contains(rt) && (rt.closest?.('[data-tl-chapter]') || rt.closest?.('[data-era-span]'));
    if (!staying) hideTooltip();
  });

  svgHost.addEventListener('pointerdown', (evt) => {
    if (evt.button != null && evt.button !== 0) return;
    const rect = (svgElRef || svgHost).getBoundingClientRect?.();
    if (!rect || !rect.width) return;
    const relY = evt.clientY - rect.top;
    const onRuler = relY <= RULER_H + 4;
    const onBar = Boolean(evt.target?.closest?.('[data-tl-chapter], [data-era-span]'));

    dragState = {
      mode: onRuler ? 'scrub' : 'pan',
      onBar,
      startX: evt.clientX,
      startRange: { ...range },
      moved: false,
      pointerId: evt.pointerId
    };

    if (onRuler) {
      scrubToClientX(evt.clientX);
      try { svgHost.setPointerCapture?.(evt.pointerId); } catch {}
    }
  });

  const endDrag = (evt) => {
    if (!dragState) return;
    const st = dragState;
    dragState = null;
    svgHost.classList.remove('is-panning');
    try { svgHost.releasePointerCapture?.(st.pointerId); } catch {}

    if (st.moved) {
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
      return;
    }
    if (st.mode === 'pan' && !st.onBar) {
      scrubToClientX(evt.clientX);
    }
  };

  svgHost.addEventListener('pointerup', endDrag);
  svgHost.addEventListener('pointercancel', endDrag);

  svgHost.addEventListener('click', (evt) => {
    if (suppressClick) {
      suppressClick = false;
      evt.stopPropagation();
      evt.preventDefault();
      return;
    }
    if (opts.onSelectChapter) {
      const chEl = evt.target?.closest?.('[data-tl-chapter]');
      if (chEl) {
        const t = currentTracksById.get(chEl.getAttribute('data-tl-chapter'));
        if (t) opts.onSelectChapter(t.chapter);
        return;
      }
    }
    if (opts.onSelectEra) {
      const eraEl = evt.target?.closest?.('[data-era-kind]');
      if (eraEl) opts.onSelectEra(eraEl.getAttribute('data-era-kind'));
    }
  }, true);

  // Ctrl/Cmd + wheel zooms around cursor
  svgHost.addEventListener('wheel', (evt) => {
    if (!evt.ctrlKey && !evt.metaKey) return;
    evt.preventDefault();
    const rect = (svgElRef || svgHost).getBoundingClientRect?.();
    const anchorRatio = rect?.width
      ? Math.max(0, Math.min(1, (evt.clientX - rect.left) / rect.width))
      : 0.5;
    const factor = evt.deltaY < 0 ? 1.25 : 0.8;
    zoomBy(factor, anchorRatio);
  }, { passive: false });

  function setZoomPreset(key) {
    const preset = ZOOM_PRESETS.find((p) => p.key === key);
    if (!preset) return;
    activePreset = preset.key;
    range = rangeForPreset(selectedMs, preset.days, bounds);
    render();
  }

  function zoomBy(factor, anchorRatio = 0.5) {
    const maxSpan = bounds.end - bounds.start;
    const zoomed = zoomWindow(range, factor, anchorRatio, { minSpan: MIN_SPAN_MS, maxSpan });
    range = clampWindow(zoomed, bounds);
    activePreset = null;
    render();
  }

  function panBy(deltaMs) {
    range = clampWindow(panWindow(range, deltaMs), bounds);
    activePreset = null;
    render();
  }

  function setSelectedDate(iso, { leadId = undefined } = {}) {
    if (leadId !== undefined) leadChapterId = leadId;
    if (!iso) return;
    const ms = isoToUtcMs(iso, { noon: true });
    if (!Number.isFinite(ms)) return;
    selectedDate = iso;
    selectedMs = ms;
    // Keep cursor inside viewport if user jumped via quick-jump pill or date picker
    if (selectedMs < range.start || selectedMs > range.end) {
      const span = range.end - range.start;
      const half = Math.round(span / 2);
      range = clampWindow({ start: selectedMs - half, end: selectedMs - half + span }, bounds);
    }
    render();
  }

  function setPinned(sel) {
    pinnedKey = sel ? `${sel.kind}:${sel.id}` : null;
    if (!svgElRef) return;
    for (const node of svgElRef.querySelectorAll('.is-pinned')) {
      node.classList.remove('is-pinned');
    }
    if (!sel) return;
    if (sel.kind === 'chapter') {
      const target = [...svgElRef.querySelectorAll('[data-tl-chapter]')].find((n) => n.getAttribute('data-tl-chapter') === String(sel.id));
      target?.classList.add('is-pinned');
    } else if (sel.kind === 'era' || sel.kind === 'dasha') {
      const target = [...svgElRef.querySelectorAll('[data-era-span]')].find((n) => n.getAttribute('data-era-span') === pinnedKey);
      target?.classList.add('is-pinned');
    }
  }

  // Responsive ResizeObserver so SVG typography stays 1:1 crisp across viewports
  let ro = null;
  if (typeof globalThis.ResizeObserver === 'function' && container) {
    ro = new globalThis.ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect?.width || 0);
      const clamped = Math.max(320, Math.min(960, w));
      if (clamped > 0 && Math.abs(clamped - measuredWidth) >= 24) {
        measuredWidth = clamped;
        render();
      }
    });
    ro.observe(container);
  }

  render();

  return {
    get svg() { return svgElRef; },
    setSelectedDate,
    setZoomPreset,
    zoomBy,
    panBy,
    setPinned,
    rerender: render,
    getState: () => ({
      selectedDate,
      range: { ...range },
      bounds: { ...bounds },
      activePreset,
      pinnedKey
    }),
    destroy: () => {
      hideTooltip();
      ro?.disconnect?.();
      ro = null;
    }
  };
}
