#!/usr/bin/env node
/**
 * Editorial Corpus Coverage & 50-Birth Quiet Sky Measurement.
 *
 * 1. Reports exact coverage counts (draft, reviewed, approved, missing) per family,
 *    priority (P0/P1/P2), and slice against every taxonomy entry.
 * 2. Measures the Quiet Sky rate across 50 deterministic sample adult birth dates
 *    using `natalengine@1.8.2` (`calculateTimingWindows`) and the contract's chapter
 *    selection and scoring rules.
 *
 * Usage:
 *   node scripts/corpus-coverage.mjs
 *   node scripts/corpus-coverage.mjs --json
 *   node scripts/corpus-coverage.mjs --as-of=2026-12-16
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { calculateTimingWindows } from 'natalengine';

import {
  FAMILIES,
  TAXONOMY,
  TAXONOMY_BY_ID,
  TAXONOMY_COUNTS
} from '../packages/editorial/taxonomy.js';
import { CYCLE_LOOKUP, resolve } from '../packages/editorial/resolve.js';
import { buildCorpus } from '../packages/editorial/build.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_AS_OF = '2026-12-16';
export const QUIET_SKY_THRESHOLD = 0.45;

const DAY_MS = 86400000;

const TIMING_PLANETS = [
  'jupiter',
  'saturn',
  'uranus',
  'neptune',
  'pluto',
  'northNode'
];

const TIMING_NATAL_POINTS = [
  'sun',
  'moon',
  'mercury',
  'venus',
  'mars',
  'jupiter',
  'saturn',
  'ascendant',
  'midheaven',
  'uranus',
  'neptune',
  'pluto',
  'northNode'
];

const ALLOWED_TRANSIT_BODIES = new Set([
  'jupiter',
  'saturn',
  'uranus',
  'neptune',
  'pluto'
]);

const ALLOWED_TRANSIT_POINTS = new Set([
  'sun',
  'moon',
  'mercury',
  'venus',
  'mars',
  'jupiter',
  'saturn',
  'ascendant',
  'midheaven'
]);

const BODY_WEIGHT = Object.freeze({
  saturn: 1.0,
  pluto: 1.0,
  uranus: 0.9,
  neptune: 0.9,
  jupiter: 0.7,
  'north-node': 0.7
});

const POINT_WEIGHT = Object.freeze({
  sun: 1.0,
  moon: 1.0,
  ascendant: 0.9,
  midheaven: 0.9,
  venus: 0.8,
  mars: 0.8,
  mercury: 0.7,
  jupiter: 0.6,
  saturn: 0.6
});

const ASPECT_WEIGHT = Object.freeze({
  conjunction: 1.0,
  square: 0.9,
  opposition: 0.9,
  trine: 0.6,
  sextile: 0.6
});

const CITIES = Object.freeze([
  { name: 'New York', lat: 40.7128, lon: -74.006, tz: -5 },
  { name: 'Denver', lat: 39.7392, lon: -104.9903, tz: -7 },
  { name: 'Los Angeles', lat: 34.0522, lon: -118.2437, tz: -8 },
  { name: 'London', lat: 51.5074, lon: -0.1278, tz: 0 },
  { name: 'Paris', lat: 48.8566, lon: 2.3522, tz: 1 },
  { name: 'Tokyo', lat: 35.6762, lon: 139.6503, tz: 9 },
  { name: 'Sydney', lat: -33.8688, lon: 151.2093, tz: 10 },
  { name: 'Mumbai', lat: 19.076, lon: 72.8777, tz: 5.5 },
  { name: 'Sao Paulo', lat: -23.5505, lon: -46.6333, tz: -3 },
  { name: 'Toronto', lat: 43.6532, lon: -79.3832, tz: -5 }
]);

/**
 * 50 deterministic sample adult birth dates spanning ages ~21–75 (1951–2005),
 * spread across all 12 months, times of day, and 10 global cities.
 */
export const SAMPLE_50_BIRTHS = Object.freeze(
  Array.from({ length: 50 }, (_, i) => {
    const year = 1951 + Math.floor((i * 54) / 49);
    const month = ((i * 5) % 12) + 1;
    const day = ((i * 7 + 3) % 28) + 1;
    const hour = Math.round((((i * 4.7 + 1.25) % 24) * 4)) / 4;
    const city = CITIES[i % CITIES.length];
    const birthDate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return Object.freeze({
      id: `birth-${String(i + 1).padStart(2, '0')}`,
      birthDate,
      birthHour: hour,
      timezone: city.tz,
      lat: city.lat,
      lon: city.lon,
      place: city.name
    });
  })
);

function normBody(body) {
  return body === 'northNode' ? 'north-node' : body.toLowerCase();
}

function isoDateOnly(iso) {
  return typeof iso === 'string' ? iso.slice(0, 10) : '';
}

function parseUtcDayMs(ymd) {
  return Date.parse(`${ymd}T00:00:00.000Z`);
}

function addDaysYmd(ymd, deltaDays) {
  return new Date(parseUtcDayMs(ymd) + deltaDays * DAY_MS).toISOString().slice(0, 10);
}

function daysBetweenYmd(a, b) {
  return Math.round((parseUtcDayMs(b) - parseUtcDayMs(a)) / DAY_MS);
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

/**
 * Determine phase of a chapter on date `asOf` as the contract does.
 */
function computePhase(asOf, start, end, peaks) {
  if (asOf < start) return 'upcoming';
  if (asOf > end) return 'past';
  for (const peak of peaks) {
    if (Math.abs(daysBetweenYmd(peak, asOf)) <= 14) {
      return 'peak';
    }
  }
  const hasFuturePeak = peaks.some((p) => p > asOf);
  return hasFuturePeak ? 'approaching' : 'integrating';
}

function phaseWeight(phase, asOf, start) {
  if (phase === 'peak') return 1.0;
  if (phase === 'approaching' || phase === 'integrating') return 0.8;
  if (phase === 'upcoming' && daysBetweenYmd(asOf, start) <= 30) return 0.5;
  return 0;
}

/**
 * Map a timing arc from `natalengine@1.8.2` into an editorial ID and kind by the contract's first selection rule.
 * Returns `null` if the arc is dropped by chapter selection.
 */
function classifyArc(arc) {
  const body = normBody(arc.transitPlanet);
  const aspect = arc.aspect.toLowerCase();
  const point = normBody(arc.natalPoint);

  const cycleKey = `${body}.${aspect}.${point}`;
  if (CYCLE_LOOKUP[cycleKey]) {
    return {
      kind: 'cycle',
      body,
      aspect,
      point,
      editorialId: CYCLE_LOOKUP[cycleKey]
    };
  }

  if (
    ALLOWED_TRANSIT_BODIES.has(body) &&
    ALLOWED_TRANSIT_POINTS.has(point) &&
    !(body === 'jupiter' && point === 'jupiter') &&
    !(body === 'saturn' && point === 'saturn') &&
    aspect in ASPECT_WEIGHT
  ) {
    return {
      kind: 'transit',
      body,
      aspect,
      point,
      editorialId: `transit.${body}.${aspect}.${point}`
    };
  }

  return null;
}

/**
 * Convert `calculateTimingWindows` output into scored chapters on `asOf`.
 */
export function selectChaptersForBirth(birth, asOf = DEFAULT_AS_OF) {
  const scan = (windowDaysBefore) =>
    calculateTimingWindows(birth.birthDate, birth.birthHour, birth.timezone, birth.lat, birth.lon, {
      targetDate: asOf,
      windowDaysBefore,
      windowDaysAfter: 30,
      orb: 2.0,
      planets: TIMING_PLANETS,
      natalPoints: TIMING_NATAL_POINTS,
      houseSystem: 'whole-sign'
    });
  // Transit arcs: the hero scan (0 days back; open arcs come back with their true start).
  const tw = scan(0);
  // Dasha changes: 30 days back, because a period chapter runs change ± 30 days and the engine
  // only returns changes inside its window, so last month's change must still be seen.
  const dashaTransitions = scan(30).dasha?.transitions || [];

  // 1. Filter & group arcs by (body, aspect, point) then merge gaps < 45 days
  const grouped = new Map();
  for (const arc of tw.transitArcs || []) {
    const info = classifyArc(arc);
    if (!info) continue;
    const key = `${info.body}|${info.aspect}|${info.point}`;
    if (!grouped.has(key)) grouped.set(key, { info, arcs: [] });
    grouped.get(key).arcs.push({
      start: isoDateOnly(arc.startDate),
      end: isoDateOnly(arc.endDate),
      peaks:
        Array.isArray(arc.exactDates) && arc.exactDates.length > 0
          ? arc.exactDates.map(isoDateOnly)
          : arc.peakDate
            ? [isoDateOnly(arc.peakDate)]
            : []
    });
  }

  const chapters = [];

  for (const { info, arcs } of grouped.values()) {
    arcs.sort((a, b) => a.start.localeCompare(b.start));
    const merged = [];
    for (const arc of arcs) {
      const prev = merged[merged.length - 1];
      if (prev && daysBetweenYmd(prev.end, arc.start) < 45) {
        if (arc.end > prev.end) prev.end = arc.end;
        prev.peaks = Array.from(new Set([...prev.peaks, ...arc.peaks])).sort();
      } else {
        merged.push({ ...arc, peaks: Array.from(new Set(arc.peaks)).sort() });
      }
    }

    for (const m of merged) {
      const phase = computePhase(asOf, m.start, m.end, m.peaks);
      const T = phaseWeight(phase, asOf, m.start);
      const baseB = BODY_WEIGHT[info.body] ?? 0;
      const B = info.kind === 'cycle' ? baseB * 1.2 : baseB;
      const P = info.kind === 'cycle' ? 1.0 : (POINT_WEIGHT[info.point] ?? 0);
      const A = info.kind === 'cycle' ? 1.0 : (ASPECT_WEIGHT[info.aspect] ?? 0);
      const score = round2(B * P * A * T);
      const active = m.start <= asOf && asOf <= m.end;

      chapters.push({
        id: `ch:${info.editorialId}@${m.start}`,
        kind: info.kind,
        editorialId: info.editorialId,
        start: m.start,
        end: m.end,
        peaks: m.peaks,
        phase,
        score,
        active,
        cause: `sky.${info.body}`
      });
    }
  }

  // 2. Period chapters for mahadasha / antardasha transitions
  for (const tr of dashaTransitions) {
    if (tr.level !== 'mahadasha' && tr.level !== 'antardasha') continue;
    const changeDate = isoDateOnly(tr.date || tr.startDate);
    if (!changeDate) continue;
    const start = addDaysYmd(changeDate, -30);
    const end = addDaysYmd(changeDate, 30);
    const peaks = [changeDate];
    const phase = computePhase(asOf, start, end, peaks);
    const T = phaseWeight(phase, asOf, start);
    const bpa = tr.level === 'mahadasha' ? 0.85 : 0.6;
    const score = round2(bpa * T);
    const active = start <= asOf && asOf <= end;
    const editorialId =
      tr.level === 'mahadasha'
        ? `dasha.${String(tr.toLord).toLowerCase()}`
        : `dasha.${String(tr.mahadashaLord).toLowerCase()}.${String(tr.toLord).toLowerCase()}`;

    chapters.push({
      id: `ch:${editorialId}@${start}`,
      kind: 'period',
      editorialId,
      start,
      end,
      peaks,
      phase,
      score,
      active,
      cause: 'period.vimshottari'
    });
  }

  // Right Now = highest-scoring active chapter with score >= 0.45 (ties break on id ascending)
  const qualifying = chapters
    .filter((c) => c.active && c.score >= QUIET_SKY_THRESHOLD)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  return {
    chapters,
    qualifying,
    rightNow: qualifying[0] || null,
    quietSky: qualifying.length === 0
  };
}

/**
 * Compute coverage table against the taxonomy.
 */
export function computeCoverage(corpus) {
  const entriesMap = corpus?.entries && typeof corpus.entries === 'object' ? corpus.entries : {};

  const byFamily = FAMILIES.map((fam) => {
    const items = TAXONOMY.filter((t) => t.family === fam.id);
    const counts = { approved: 0, reviewed: 0, draft: 0, missing: 0 };
    for (const item of items) {
      const entry = entriesMap[item.id];
      if (!entry) {
        counts.missing += 1;
      } else if (entry.status === 'approved') {
        counts.approved += 1;
      } else if (entry.status === 'reviewed') {
        counts.reviewed += 1;
      } else {
        counts.draft += 1;
      }
    }
    return {
      family: fam.id,
      label: fam.label,
      slice: fam.slice,
      priority: fam.priority,
      expected: items.length,
      ...counts
    };
  });

  const sumRows = (rows) =>
    rows.reduce(
      (acc, r) => ({
        expected: acc.expected + r.expected,
        approved: acc.approved + r.approved,
        reviewed: acc.reviewed + r.reviewed,
        draft: acc.draft + r.draft,
        missing: acc.missing + r.missing
      }),
      { expected: 0, approved: 0, reviewed: 0, draft: 0, missing: 0 }
    );

  const bySlice = {
    s2a: sumRows(byFamily.filter((r) => r.slice === 's2a')),
    s2b: sumRows(byFamily.filter((r) => r.slice === 's2b')),
    s2c: sumRows(byFamily.filter((r) => r.slice === 's2c')),
    w10p: sumRows(byFamily.filter((r) => r.slice === 'w10p'))
  };

  const byPriority = {
    P0: sumRows(byFamily.filter((r) => r.priority === 'P0')),
    P1: sumRows(byFamily.filter((r) => r.priority === 'P1')),
    P2: sumRows(byFamily.filter((r) => r.priority === 'P2'))
  };

  const total = sumRows(byFamily);
  const extraIds = Object.keys(entriesMap).filter((id) => !(id in TAXONOMY_BY_ID));

  return {
    taxonomyTotal: TAXONOMY_COUNTS.total,
    byFamily,
    bySlice,
    byPriority,
    total,
    extraIds
  };
}

/**
 * Measure Quiet Sky rate and hero chapter corpus resolution across `births` (default 50).
 */
export function measureQuietSky(corpus, births = SAMPLE_50_BIRTHS, asOf = DEFAULT_AS_OF) {
  let quietSkyCount = 0;
  let activeCount = 0;
  let totalQualifyingChapters = 0;
  let resolvedApproved = 0;
  let resolvedWithReviewed = 0;
  const heroIdsSeen = new Map();

  for (const birth of births) {
    const res = selectChaptersForBirth(birth, asOf);
    if (res.quietSky) {
      quietSkyCount += 1;
    } else {
      activeCount += 1;
      totalQualifyingChapters += res.qualifying.length;
      const heroId = res.rightNow.editorialId;
      heroIdsSeen.set(heroId, (heroIdsSeen.get(heroId) || 0) + 1);

      const prodRes = resolve(heroId, corpus, { allowReviewed: false });
      const stagingRes = resolve(heroId, corpus, { allowReviewed: true });
      if (!prodRes.fallback) resolvedApproved += 1;
      if (!stagingRes.fallback) resolvedWithReviewed += 1;
    }
  }

  const totalBirths = births.length;
  const topHeroIds = Array.from(heroIdsSeen.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([id, count]) => ({ id, count }));

  return {
    asOf,
    threshold: QUIET_SKY_THRESHOLD,
    birthsTested: totalBirths,
    activeCount,
    quietSkyCount,
    quietSkyRatePct: totalBirths ? round2((quietSkyCount / totalBirths) * 100) : 0,
    activeRatePct: totalBirths ? round2((activeCount / totalBirths) * 100) : 0,
    avgQualifyingWhenActive: activeCount ? round2(totalQualifyingChapters / activeCount) : 0,
    heroResolution: {
      approvedCount: resolvedApproved,
      approvedPct: activeCount ? round2((resolvedApproved / activeCount) * 100) : 0,
      withReviewedCount: resolvedWithReviewed,
      withReviewedPct: activeCount ? round2((resolvedWithReviewed / activeCount) * 100) : 0
    },
    topHeroIds
  };
}

function loadCorpus() {
  // Always compile from entries/ so the report never shows a stale dist/. If an entry fails the
  // lint or IP wall, print the errors (the build's own message) and stop: there is no valid corpus.
  let corpus;
  try {
    ({ corpus } = buildCorpus({ write: false }));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  return { corpus, source: 'packages/editorial/entries/ (in-memory)' };
}

function padRight(str, width) {
  return String(str).padEnd(width, ' ');
}

function padLeft(str, width) {
  return String(str).padStart(width, ' ');
}

function formatReport(coverage, quietSky, corpusMeta) {
  const lines = [];
  lines.push(`Editorial Corpus Coverage (${corpusMeta.version}, source: ${corpusMeta.source})`);
  lines.push('='.repeat(88));
  lines.push(
    `${padRight('Family', 22)} ${padRight('Slice', 5)} ${padRight('Prio', 4)} ` +
      `${padLeft('Exp', 5)} ${padLeft('Appr', 5)} ${padLeft('Rev', 5)} ${padLeft('Draft', 6)} ${padLeft('Miss', 5)} ${padLeft('Appr%', 7)}`
  );
  lines.push('-'.repeat(88));

  for (const r of coverage.byFamily) {
    const pct = r.expected ? `${((r.approved / r.expected) * 100).toFixed(1)}%` : '0.0%';
    lines.push(
      `${padRight(r.label, 22)} ${padRight(r.slice, 5)} ${padRight(r.priority, 4)} ` +
        `${padLeft(r.expected, 5)} ${padLeft(r.approved, 5)} ${padLeft(r.reviewed, 5)} ${padLeft(r.draft, 6)} ${padLeft(r.missing, 5)} ${padLeft(pct, 7)}`
    );
  }

  lines.push('-'.repeat(88));
  const totalPct = `${((coverage.total.approved / coverage.total.expected) * 100).toFixed(1)}%`;
  lines.push(
    `${padRight('TOTAL', 22)} ${padRight('all', 5)} ${padRight('all', 4)} ` +
      `${padLeft(coverage.total.expected, 5)} ${padLeft(coverage.total.approved, 5)} ${padLeft(coverage.total.reviewed, 5)} ` +
      `${padLeft(coverage.total.draft, 6)} ${padLeft(coverage.total.missing, 5)} ${padLeft(totalPct, 7)}`
  );
  lines.push('');

  lines.push('By Slice:');
  for (const slice of ['s2a', 's2b', 's2c', 'w10p']) {
    const s = coverage.bySlice[slice];
    lines.push(
      `  ${slice}: expected=${s.expected}, approved=${s.approved}, reviewed=${s.reviewed}, draft=${s.draft}, missing=${s.missing}`
    );
  }

  lines.push('By Priority:');
  for (const prio of ['P0', 'P1', 'P2']) {
    const p = coverage.byPriority[prio];
    lines.push(
      `  ${prio}: expected=${p.expected}, approved=${p.approved}, reviewed=${p.reviewed}, draft=${p.draft}, missing=${p.missing}`
    );
  }

  if (coverage.extraIds.length > 0) {
    lines.push(`Extra (non-taxonomy) IDs (${coverage.extraIds.length}): ${coverage.extraIds.join(', ')}`);
  }

  lines.push('');
  lines.push(
    `50-Birth Quiet Sky Measurement (natalengine@1.8.2, asOf=${quietSky.asOf}, score >= ${quietSky.threshold})`
  );
  lines.push('='.repeat(88));
  lines.push(
    `  Births tested:      ${quietSky.birthsTested}\n` +
      `  Active chapter:     ${quietSky.activeCount} (${quietSky.activeRatePct}%)\n` +
      `  Quiet Sky:          ${quietSky.quietSkyCount} (${quietSky.quietSkyRatePct}%)\n` +
      `  Avg qualifying/act: ${quietSky.avgQualifyingWhenActive}\n` +
      `  Hero resolution:    approved=${quietSky.heroResolution.approvedCount}/${quietSky.activeCount} (${quietSky.heroResolution.approvedPct}%) · ` +
      `withReviewed=${quietSky.heroResolution.withReviewedCount}/${quietSky.activeCount} (${quietSky.heroResolution.withReviewedPct}%)`
  );

  if (quietSky.topHeroIds.length > 0) {
    lines.push('  Top hero chapters seen:');
    for (const { id, count } of quietSky.topHeroIds) {
      lines.push(`    - ${id} (${count})`);
    }
  }

  return lines.join('\n');
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const asOfArg = args.find((a) => a.startsWith('--as-of='));
  const asOf = asOfArg ? asOfArg.slice('--as-of='.length) : DEFAULT_AS_OF;

  const { corpus, source } = loadCorpus();
  const coverage = computeCoverage(corpus);
  const quietSky = measureQuietSky(corpus, SAMPLE_50_BIRTHS, asOf);

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          version: corpus.version,
          source,
          coverage,
          quietSky
        },
        null,
        2
      )
    );
  } else {
    console.log(formatReport(coverage, quietSky, { version: corpus.version, source }));
  }
}
