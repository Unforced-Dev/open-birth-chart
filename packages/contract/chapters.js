// Chapter selection and the never-double-count rules.
//
// The engine gives transit arcs, period changes and today's Human Design sky. This file turns them
// into chapters, scores them with natal's own fixed weights, and picks Right Now or Quiet Sky.
// The engine's own `phase`, `significance`, `activeOnTarget` and `convergence` are ignored.
//
// Never double-count, structurally:
// - a chapter's score is its own weight × its own phase. Nothing else enters it: not lenses, not
//   related facts, not how many systems can describe the same passage;
// - Human Design facts never rank. They attach as lenses or related facts;
// - `activeCauses` counts distinct causes. Two chapters from one body are one cause.

import * as engine from './engine.js';
import { ids, seg, engineKey, cycleFor, aspectFamily, ASPECT_ANGLE, resolveEditorial } from './ids.js';
import { addDays, daysBetween, parseDate, formatDate, mergeChapterSamples } from './uncertainty.js';
import { BODY_NAME } from './facts.js';
import {
  CHAPTER_THRESHOLD, PEAK_SPAN_DAYS, MERGE_GAP_DAYS, PERIOD_HALF_SPAN_DAYS, SPREAD_APPROX_MAX
} from './limits.js';

const DAY_MS = 86400000;

/** natal's v1 weights. One place to tune them; a change bumps provenance.contract. */
export const WEIGHTS = Object.freeze({
  body: Object.freeze({ saturn: 1.0, pluto: 1.0, uranus: 0.9, neptune: 0.9, chiron: 0.85, jupiter: 0.7, 'north-node': 0.7 }),
  cycleBoost: 1.2,
  point: Object.freeze({ sun: 1.0, moon: 1.0, ascendant: 0.9, midheaven: 0.9, venus: 0.8, mars: 0.8, mercury: 0.7, jupiter: 0.6, saturn: 0.6 }),
  aspect: Object.freeze({ conjunction: 1.0, hard: 0.9, soft: 0.6 }),
  period: Object.freeze({ mahadasha: 0.85, antardasha: 0.60 }),
  phase: Object.freeze({ peak: 1.0, approaching: 0.8, integrating: 0.8, upcomingSoon: 0.5 })
});
const TRANSIT_BODIES = ['jupiter', 'saturn', 'uranus', 'neptune', 'pluto'];
const UPCOMING_SOON_DAYS = 30;
const ENGINE_EXTEND_DAYS = 365;   // natalengine 1.8.2 extends an open arc this far past the scan, no further
export const PERIOD_CAUSE = 'period.vimshottari';

const round2 = (n) => Math.round(n * 100) / 100;
const round4 = (n) => Math.round(n * 10000) / 10000;
const isoDay = (iso) => iso.slice(0, 10);

/** The never-double-count rules, one line each. These go in `data.rules` of every profile, timing and bond response. */
export const RULES = Object.freeze([
  'A chapter is one event: one moving body, one aspect, one birth point (or one period change). Its dates are that arc\'s dates only.',
  'Lenses restate the same event in another system\'s notation. A lens adds no weight and no date.',
  'Related facts share a cause but are other events. List them apart; never call them support.',
  'Each chapter has one cause. Two chapters from one body are one cause; say two cycles overlap only when activeCauses holds two or more.',
  'Never present lenses or related facts as proof of each other. One sky seen in several systems is one sky.',
  'One body at one longitude is one fact in five notations: tropical sign, sidereal sign and nakshatra, Human Design gate and line, Gene Keys key and line, Places lines.',
  'When systems differ (tropical Gemini, sidereal Taurus) say so plainly: they measure from different starting points. Name the frame with every sign.',
  'Use only values present. An omitted fact is unknown: do not estimate it.'
]);

/** Words that must not describe lenses or related facts, matched as stems. */
export const BANNED_WORDS = Object.freeze(['confirm', 'confirmed', 'agree', 'aligned', 'convergence']);
const BANNED_RE = /\b(confirm\w*|agree\w*|align\w*|convergen\w*)\b/gi;
/** Every banned word in a text, lowercased. Empty when clean. */
export function findBannedWords(text) {
  return [...String(text).matchAll(BANNED_RE)].map((m) => m[0].toLowerCase());
}

// ---------------------------------------------------------------------------------------------
// Arcs → chapters

/** Classify one engine arc: { kind, editorialId, body, aspect, point, weight } or null when dropped. */
export function classifyArc(arc) {
  const body = seg(arc.transitPlanet), point = seg(arc.natalPoint), aspect = arc.aspect;
  if (!(aspect in ASPECT_ANGLE)) return null;
  const editorialId = ids.transit(body, aspect, point);
  if (cycleFor(body, aspect, point)) {
    return { kind: 'cycle', editorialId, body, aspect, point, weight: round4(WEIGHTS.body[body] * WEIGHTS.cycleBoost) };
  }
  if (body === point) return null;                                   // any other self-aspect
  if (!TRANSIT_BODIES.includes(body) || !(point in WEIGHTS.point)) return null;   // the 43 pairs only
  return {
    kind: 'transit', editorialId, body, aspect, point,
    weight: round4(WEIGHTS.body[body] * WEIGHTS.point[point] * WEIGHTS.aspect[aspectFamily(aspect)])
  };
}

/**
 * Engine arcs → raw chapters. Arcs of the same body, aspect and point closer than 45 days are one
 * chapter (the passes of one retrograde loop): start = earliest, end = latest, peaks = every exact
 * date, or the closest approach for an arc that never becomes exact.
 */
export function chaptersFromArcs(transitArcs) {
  const groups = new Map();
  for (const arc of transitArcs) {
    const c = classifyArc(arc);
    if (!c) continue;
    if (!groups.has(c.editorialId)) groups.set(c.editorialId, { c, arcs: [] });
    groups.get(c.editorialId).arcs.push(arc);
  }
  const out = [];
  for (const { c, arcs } of groups.values()) {
    arcs.sort((a, b) => (a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : 0));
    let cur = null;
    const flush = () => {
      if (!cur) return;
      out.push({
        ...c, cause: ids.sky(c.body),
        start: isoDay(cur.start), end: isoDay(cur.end),
        peaks: [...new Set(cur.peaks.map(isoDay))].sort()
      });
    };
    for (const arc of arcs) {
      const peaks = arc.exactDates.length ? arc.exactDates : [arc.peakDate];
      if (cur && Date.parse(arc.startDate) - Date.parse(cur.end) < MERGE_GAP_DAYS * DAY_MS) {
        if (arc.endDate > cur.end) cur.end = arc.endDate;
        cur.peaks.push(...peaks);
      } else {
        flush();
        cur = { start: arc.startDate, end: arc.endDate, peaks: [...peaks] };
      }
    }
    flush();
  }
  return out;
}

/**
 * Period changes → raw chapters. One per mahadasha or antardasha change: 30 days either side.
 * A mahadasha change is also the first antardasha change; that is one event and makes one chapter.
 */
export function chaptersFromPeriods(transitions) {
  const mahaDates = new Set(transitions.filter((t) => t.level === 'mahadasha').map((t) => t.date));
  const out = [];
  for (const t of transitions) {
    if (t.level !== 'mahadasha' && t.level !== 'antardasha') continue;
    if (t.level === 'antardasha' && mahaDates.has(t.date)) continue;
    const day = isoDay(t.date);
    out.push({
      kind: 'period', level: t.level,
      editorialId: t.level === 'mahadasha' ? ids.dasha(t.toLord) : ids.dasha(t.mahadashaLord, t.toLord),
      from: t.fromLord ? seg(t.fromLord) : null, to: seg(t.toLord),
      cause: PERIOD_CAUSE, weight: WEIGHTS.period[t.level],
      start: addDays(day, -PERIOD_HALF_SPAN_DAYS), end: addDays(day, PERIOD_HALF_SPAN_DAYS), peaks: [day]
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Phase, score, selection (all pure functions of dates; Time Travel needs no engine call)

/** upcoming | approaching | peak | integrating | past. */
export function phaseOn(chapter, date) {
  if (date < chapter.start) return 'upcoming';
  if (date > chapter.end) return 'past';
  if (!chapter.peaks.length) {
    // Month precision: peaks are not shown, so there is no peak phase.
    const half = Math.floor(daysBetween(chapter.start, chapter.end) / 2);
    return date <= addDays(chapter.start, half) ? 'approaching' : 'integrating';
  }
  if (chapter.peaks.some((p) => Math.abs(daysBetween(p, date)) <= PEAK_SPAN_DAYS)) return 'peak';
  return chapter.peaks.some((p) => p > date) ? 'approaching' : 'integrating';
}

/** score = B × P × A × T, 2 decimals. */
export function scoreOn(chapter, date) {
  const phase = phaseOn(chapter, date);
  let t = 0;
  if (phase === 'peak') t = WEIGHTS.phase.peak;
  else if (phase === 'approaching' || phase === 'integrating') t = WEIGHTS.phase[phase];
  else if (phase === 'upcoming' && daysBetween(date, chapter.start) <= UPCOMING_SOON_DAYS) t = WEIGHTS.phase.upcomingSoon;
  return round2(chapter.weight * t);
}

/** The score a chapter reaches at its first peak (T = 1.0, or 0.8 when its dates are only month-precise). */
export function peakScore(chapter) {
  return round2(chapter.weight * (chapter.peaks.length ? WEIGHTS.phase.peak : WEIGHTS.phase.approaching));
}

/** Active on a date: inside the chapter's window. */
export function isActive(chapter, date) {
  return chapter.start <= date && date <= chapter.end;
}
/** Eligible for Right Now: active on the date at every birth-time sample. */
export function isCertainlyActive(chapter, date) {
  if (chapter.certain === undefined) return isActive(chapter, date);
  return chapter.certain.some((s) => s.start <= date && date <= s.end);
}

/**
 * Right Now = the highest-scoring certainly-active chapter at or above 0.45; ties break on id.
 * None → Quiet Sky, whose `next` is the earliest upcoming chapter that reaches 0.45 at its peak.
 * Quiet Sky is never padded with a weaker chapter.
 */
export function selectRightNow(chapters, date) {
  const byScore = chapters
    .filter((c) => isCertainlyActive(c, date))
    .map((c) => ({ c, score: scoreOn(c, date) }))
    .filter((x) => x.score >= CHAPTER_THRESHOLD)
    .sort((a, b) => b.score - a.score || (a.c.id < b.c.id ? -1 : 1));
  if (byScore.length) return { chapterId: byScore[0].c.id };
  const next = chapters
    .filter((c) => c.start > date && peakScore(c) >= CHAPTER_THRESHOLD)
    .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.id < b.id ? -1 : 1))[0];
  return { quietSky: true, next: next ? { chapterId: next.id, start: next.start } : null };
}

/** Right Now for a scanned range. A Quiet Sky says how far the scan looked: `next: null` means none before `scannedTo`. */
function rightNowFor(chapters, date, range) {
  const pick = selectRightNow(chapters, date);
  return pick.quietSky ? { ...pick, scannedTo: range.to } : pick;
}

/** Distinct causes among chapters active on a date. */
export function activeCausesOn(chapters, date) {
  return [...new Set(chapters.filter((c) => isActive(c, date)).map((c) => c.cause))].sort();
}

/** Top `n` chapters by score on a date (score desc, id asc); zero-score chapters are left out. */
export function topChapters(chapters, date, n = 3) {
  return chapters
    .map((c) => ({ c, score: scoreOn(c, date) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || (a.c.id < b.c.id ? -1 : 1))
    .slice(0, n)
    .map((x) => x.c);
}

// ---------------------------------------------------------------------------------------------
// Lenses and related facts

const noonMs = (date) => parseDate(date) + DAY_MS / 2;
const separation = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

/**
 * The same event in other notations. Lead first. A lens never carries a weight or a date of its own.
 * @param {object} chapter  with body/aspect/point (transit, cycle) or level/from/to (period)
 * @param {string} date     the day the lens describes
 * @param {{ longitudeOf(point): number|null, gateOf(point): number|null, lagnaIndex: number|null }} natal
 */
export function lensesFor(chapter, date, natal) {
  if (chapter.kind === 'period') {
    const what = chapter.level === 'mahadasha' ? 'major period' : 'sub-period';
    return [{
      system: 'vedic', factId: 'natal.vedic.moon', date,
      label: `The Vimshottari ${what} changes${chapter.from ? ` from ${cap(chapter.from)}` : ''} to ${cap(chapter.to)}. It is counted from the birth Moon, not from today's sky.`
    }];
  }
  const bodyKey = engineKey(chapter.body), pointKey = engineKey(chapter.point);
  const bodyName = BODY_NAME[bodyKey], pointName = BODY_NAME[pointKey];
  const ms = noonMs(date);
  const skyLon = engine.skyLongitude(bodyKey, ms);
  const lenses = [];

  const lead = {
    system: 'tropical', factId: ids.natal('tropical', chapter.point), date,
    label: `${bodyName} ${chapter.aspect} birth ${pointName} (${ASPECT_ANGLE[chapter.aspect]}°)`
  };
  const natalLon = natal.longitudeOf(pointKey);
  if (natalLon != null) {
    const orb = Math.abs(separation(skyLon, natalLon) - ASPECT_ANGLE[chapter.aspect]);
    const next = Math.abs(separation(engine.skyLongitude(bodyKey, ms + DAY_MS), natalLon) - ASPECT_ANGLE[chapter.aspect]);
    lead.orbDeg = round2(orb);
    lead.applying = next < orb;
  }
  lenses.push(lead);

  const sid = engine.siderealOf(skyLon, ms, 'lahiri');
  const house = natal.lagnaIndex == null ? '' : `, house ${((sid.signIndex - natal.lagnaIndex + 12) % 12) + 1} from the birth rising sign`;
  lenses.push({
    system: 'vedic', factId: ids.sky(chapter.body), date,
    label: `${bodyName} is in sidereal ${sid.westernName} (${sid.sign}, Lahiri)${house}`
  });

  const gate = engine.gateOf(skyLon), line = engine.lineOf(skyLon);
  const natalGate = natal.gateOf(pointKey);
  lenses.push({
    system: 'hd', factId: natalGate == null ? ids.sky(chapter.body) : ids.natal('hd', 'personality', chapter.point), date,
    label: natalGate == null
      ? `${bodyName} is in gate ${gate}.${line}`
      : `${bodyName} is in gate ${gate}.${line}; birth ${pointName} is in gate ${natalGate}`
  });
  return lenses;
}
const cap = (s) => s[0].toUpperCase() + s.slice(1);

// ---------------------------------------------------------------------------------------------
// Era and weather

function eraFact(level, perSample, certainty, parentLord) {
  const mid = perSample.length === 1 ? perSample[0] : perSample[1];
  if (!mid) return { fact: null, omitted: true };
  const lords = [...new Set(perSample.map((p) => (p ? seg(p.lord) : 'none')))];
  if (lords.length > 1 && certainty === 'unknown') return { fact: null, omitted: true };
  const lord = seg(mid.lord);
  const days = (field) => perSample.map((p) => isoDay(p[field])).sort();
  let start = null, end = null;
  if (lords.length === 1) {
    const s = days('startDate'), e = days('endDate');
    const spread = Math.max(daysBetween(s[0], s[s.length - 1]), daysBetween(e[0], e[e.length - 1]));
    if (spread <= SPREAD_APPROX_MAX) { start = isoDay(mid.startDate); end = isoDay(mid.endDate); }
  }
  const id = level === 'mahadasha' ? ids.dasha(lord) : ids.dasha(parentLord, lord);
  const fact = {
    id, layer: 'fact', system: 'vedic',
    label: level === 'mahadasha' ? 'Major period (Vimshottari mahadasha)' : 'Sub-period (antardasha)',
    value: lord, sensitivity: lords.length === 1 ? 'invariant' : 'timeSensitive',
    lord, start, end, editorialId: id
  };
  if (lords.length > 1) fact.alternatives = lords.filter((l) => l !== lord && l !== 'none');
  return { fact, omitted: false };
}

/** The Era strip: { mahadasha, antardasha } or null when the period lord cannot be stated. */
export function buildEra(periodSamples, certainty) {
  const maha = eraFact('mahadasha', periodSamples.map((p) => p.mahadasha), certainty, null);
  if (!maha.fact) return null;
  const antar = maha.fact.sensitivity === 'invariant'
    ? eraFact('antardasha', periodSamples.map((p) => p.antardasha), certainty, maha.fact.lord)
    : { fact: null };
  return { mahadasha: maha.fact, antardasha: antar.fact };
}

/** Today's Human Design sky: gate of each body, and the channels the sky completes with the chart. */
export function buildWeather(hdTransitSamples, certainty) {
  const mid = hdTransitSamples.length === 1 ? hdTransitSamples[0] : hdTransitSamples[1];
  const facts = [];
  for (const [body, g] of Object.entries(mid.skyGates)) {
    facts.push({
      id: ids.sky(body), layer: 'fact', system: 'hd', label: `${BODY_NAME[body]} today (gate.line at 12:00 UTC)`,
      value: { gate: g.gate, line: g.line }, sensitivity: 'invariant'
    });
  }
  const idOf = (c) => ids.hdChannelEm(c.gates[0], c.gates[1]);
  for (const c of mid.electromagneticChannels) {
    const id = idOf(c);
    const everywhere = hdTransitSamples.every((s) => s.electromagneticChannels.some((x) => idOf(x) === id && x.transitPlanet === c.transitPlanet));
    if (!everywhere && certainty === 'unknown') continue;
    facts.push({
      id, layer: 'fact', system: 'hd', label: `Channel ${[...c.gates].sort((a, b) => a - b).join('-')} completed by ${BODY_NAME[c.transitPlanet]} today`,
      value: { gates: [...c.gates].sort((a, b) => a - b), centers: [...c.centers], natalGate: c.natalGate, transitGate: c.transitGate, transitBody: seg(c.transitPlanet) },
      sensitivity: everywhere ? 'invariant' : 'timeSensitive', editorialId: id
    });
  }
  return facts;
}

/**
 * Deterministic Chiron Return arcs (`transitPlanet: 'chiron'`, `aspect: 'conjunction'`, `natalPoint: 'chiron'`).
 * Extends open arcs outward up to `ENGINE_EXTEND_DAYS` so hero and full scans yield identical chapter boundaries
 * and exact multi-pass retrograde peak dates. Fast early-out (< 0.05 ms) when Chiron is not near its birth degree.
 */
const CHIRON_MIN_RETURN_AGE_YEARS = 25;   // half of Chiron's ~50.7-year cycle

export function chironReturnArcs(birthUtMs, range) {
  if (!Number.isFinite(birthUtMs) || !range?.from || !range?.to) return [];
  const natalLon = engine.chironLongitude(birthUtMs);
  const signedDiff = (a, b) => {
    let d = (((a - b) % 360) + 360) % 360;
    if (d > 180) d -= 360;
    return d;
  };
  const fromMs = parseDate(range.from) + DAY_MS / 2;
  const toMs = parseDate(range.to) + DAY_MS / 2;
  const midMs = Math.round((fromMs + toMs) / 2);
  // Chiron moves <= ~15 deg/year; if more than 18 deg away across the window, no conjunction occurs.
  const minSample = Math.min(
    Math.abs(signedDiff(engine.chironLongitude(fromMs), natalLon)),
    Math.abs(signedDiff(engine.chironLongitude(midMs), natalLon)),
    Math.abs(signedDiff(engine.chironLongitude(toMs), natalLon))
  );
  if (minSample > 18) return [];

  const extFrom = addDays(range.from, -ENGINE_EXTEND_DAYS);
  const extTo = addDays(range.to, ENGINE_EXTEND_DAYS);
  const totalDays = daysBetween(extFrom, extTo);
  const orb = engine.TIMING_ORB;
  const rawArcs = [];
  let inArc = null;
  let prevDiff = null;
  let prevDay = null;

  for (let i = 0; i <= totalDays; i++) {
    const day = addDays(extFrom, i);
    const ms = parseDate(day) + DAY_MS / 2;
    const diff = signedDiff(engine.chironLongitude(ms), natalLon);
    const absDiff = Math.abs(diff);

    if (absDiff <= orb) {
      if (!inArc) {
        inArc = { startDate: day, endDate: day, exactDates: [], peakDate: day, minAbs: absDiff };
      } else {
        inArc.endDate = day;
        if (absDiff < inArc.minAbs) {
          inArc.minAbs = absDiff;
          inArc.peakDate = day;
        }
      }
      if (prevDiff !== null && ((prevDiff <= 0 && diff >= 0) || (prevDiff >= 0 && diff <= 0)) && Math.abs(diff - prevDiff) < 30) {
        const exactDay = Math.abs(prevDiff) <= absDiff ? prevDay : day;
        if (!inArc.exactDates.includes(exactDay)) inArc.exactDates.push(exactDay);
      }
    } else if (inArc) {
      rawArcs.push(inArc);
      inArc = null;
    }
    prevDiff = diff;
    prevDay = day;
  }
  if (inArc) rawArcs.push(inArc);
  // A self-conjunction in the first decades of life is Chiron still near its birth degree, not a return.
  const earliestReturnMs = birthUtMs + CHIRON_MIN_RETURN_AGE_YEARS * 365.2425 * DAY_MS;
  for (let i = rawArcs.length - 1; i >= 0; i--) {
    if (parseDate(rawArcs[i].startDate) < earliestReturnMs) rawArcs.splice(i, 1);
  }
  if (!rawArcs.length) return [];

  // Group passes closer than MERGE_GAP_DAYS and keep only groups overlapping [range.from, range.to].
  const groups = [];
  for (const a of rawArcs) {
    const last = groups[groups.length - 1];
    if (last && daysBetween(last[last.length - 1].endDate, a.startDate) < MERGE_GAP_DAYS) {
      last.push(a);
    } else {
      groups.push([a]);
    }
  }
  const overlapping = groups
    .filter((g) => g[0].startDate <= range.to && g[g.length - 1].endDate >= range.from)
    .flat();

  return overlapping.map((a) => ({
    transitPlanet: 'chiron',
    aspect: 'conjunction',
    natalPoint: 'chiron',
    startDate: `${a.startDate}T12:00:00.000Z`,
    endDate: `${a.endDate}T12:00:00.000Z`,
    exactDates: a.exactDates.map((d) => `${d}T12:00:00.000Z`),
    peakDate: `${a.peakDate}T12:00:00.000Z`
  }));
}

const MILESTONE_MIN_AGE_YEARS = Object.freeze({
  'saturn.conjunction.saturn': 14.7,          // first return ~29.5
  'jupiter.conjunction.jupiter': 5.9,         // first return ~11.9
  'north-node.conjunction.north-node': 9.3,   // first return ~18.6
  'north-node.opposition.north-node': 4.6,    // first opposition ~9.3
  'uranus.opposition.uranus': 21,             // opposition ~42
  'chiron.conjunction.chiron': CHIRON_MIN_RETURN_AGE_YEARS
});

/**
 * Identify life-defining milestone return metadata for a chapter (`Saturn Return 1st/2nd`,
 * `Uranus Opposition`, `Chiron Return`, `Jupiter Return`, `Nodal Return`, `Nodal Opposition`).
 * Pure function of the chapter's body/aspect/point/dates and optional `birthDate` (`YYYY-MM-DD`).
 */
export function milestoneFor(chapter, birthDate = null) {
  if (!chapter || chapter.kind !== 'cycle') return null;
  const refDate = chapter.peaks?.[0] || chapter.start;
  const ageYears =
    birthDate && refDate && /^\d{4}-\d{2}-\d{2}$/.test(birthDate) && /^\d{4}-\d{2}-\d{2}$/.test(refDate)
      ? daysBetween(birthDate, refDate) / 365.2425
      : null;
  // Below half the age a milestone first falls due, a slow body still sits near its birth degree:
  // that is the birth position lingering, not a return. No label.
  const minAge = MILESTONE_MIN_AGE_YEARS[`${chapter.body}.${chapter.aspect}.${chapter.point}`];
  if (minAge != null && ageYears != null && ageYears < minAge) return null;

  if (chapter.body === 'saturn' && chapter.aspect === 'conjunction' && chapter.point === 'saturn') {
    if (ageYears != null && ageYears >= 24 && ageYears <= 35) {
      return { id: 'saturn-return-1', label: 'First Saturn Return', ordinal: 1, editorialId: 'cycle.saturn.return-first' };
    }
    if (ageYears != null && ageYears >= 53 && ageYears <= 65) {
      return { id: 'saturn-return-2', label: 'Second Saturn Return', ordinal: 2, editorialId: 'cycle.saturn.return-second' };
    }
    const ordinal = ageYears != null && ageYears > 0 ? Math.max(1, Math.round(ageYears / 29.46)) : null;
    return {
      id: 'saturn-return',
      label: ordinal === 3 ? 'Third Saturn Return' : 'Saturn Return',
      ...(ordinal ? { ordinal } : {}),
      editorialId: 'cycle.saturn.return'
    };
  }
  if (chapter.body === 'uranus' && chapter.aspect === 'opposition' && chapter.point === 'uranus') {
    return { id: 'uranus-opposition', label: 'Uranus Opposition', editorialId: 'cycle.uranus.opposition' };
  }
  if (chapter.body === 'chiron' && chapter.aspect === 'conjunction' && chapter.point === 'chiron') {
    return { id: 'chiron-return', label: 'Chiron Return', editorialId: 'cycle.chiron.return' };
  }
  if (chapter.body === 'jupiter' && chapter.aspect === 'conjunction' && chapter.point === 'jupiter') {
    const ordinal = ageYears != null && ageYears > 0 ? Math.max(1, Math.round(ageYears / 11.86)) : null;
    return {
      id: 'jupiter-return',
      label: 'Jupiter Return',
      ...(ordinal ? { ordinal } : {}),
      editorialId: 'cycle.jupiter.return'
    };
  }
  if (chapter.body === 'north-node' && chapter.aspect === 'conjunction' && chapter.point === 'north-node') {
    const ordinal = ageYears != null && ageYears > 0 ? Math.max(1, Math.round(ageYears / 18.61)) : null;
    return {
      id: 'nodal-return',
      label: 'Nodal Return',
      ...(ordinal ? { ordinal } : {}),
      editorialId: 'cycle.nodal.return'
    };
  }
  if (chapter.body === 'north-node' && chapter.aspect === 'opposition' && chapter.point === 'north-node') {
    return { id: 'nodal-opposition', label: 'Nodal Opposition', editorialId: 'cycle.nodal.reversal' };
  }
  return null;
}

/**
 * Deterministic daily sky micro-note for today's Sun and Moon gates at 12:00 UTC ($0 AI cost).
 * Strictly honors the editorial status gate via `resolveEditorial` (`approved` only by default,
 * `reviewed` only when `corpus.allowReviewed === true`, never `draft`).
 */
export function buildDailySkyNote(asOf, weather = [], corpus = null, detail = 'summary') {
  const skyGateFor = (body) => {
    const found = weather.find((w) => w.id === ids.sky(body));
    if (found?.value && Number.isInteger(found.value.gate)) {
      return { gate: found.value.gate, line: found.value.line };
    }
    const lon = engine.skyLongitude(body, noonMs(asOf));
    return { gate: engine.gateOf(lon), line: engine.lineOf(lon) };
  };
  const slotFor = (body) => {
    const { gate, line } = skyGateFor(body);
    const editorialId = ids.dailyGate(gate);
    const { entries } = resolveEditorial(editorialId, corpus);
    const entry = entries[0] ?? null;
    const out = { gate, line, editorialId };
    if (entry) {
      out.headline = entry.headline;
      out.note = entry.tension;
      if (detail !== 'summary') {
        out.question = entry.question;
        out.tradition = entry.tradition;
        out.license = entry.license;
      }
    }
    return out;
  };
  return {
    asOf,
    sun: slotFor('sun'),
    moon: slotFor('moon')
  };
}

// ---------------------------------------------------------------------------------------------
// TimingData

/**
 * @param {object} input
 *   arcSamples        engine timing() results, [only] or [start, midpoint, end]
 *   periodSamples     engine periods() results, same order
 *   asOf, range       dates
 *   certainty         'exact' | 'approximate' | 'unknown'
 *   anglesOmitted     true when the Ascendant and Midheaven are omitted for this person
 *   natal             lens context (see lensesFor)
 *   birthDate         optional YYYY-MM-DD (used to distinguish 1st vs 2nd Saturn Return & milestone ordinals)
 *   birthUtMsSamples  optional UT ms per timing sample (enables Chiron Return chapter detection)
 */
export function buildTiming({ arcSamples, periodSamples, asOf, range, certainty, anglesOmitted, natal, birthDate = null, birthUtMsSamples = null }) {
  const raw = arcSamples.map((t, i) => {
    const chironArcs = Array.isArray(birthUtMsSamples) && Number.isFinite(birthUtMsSamples[i])
      ? chironReturnArcs(birthUtMsSamples[i], range)
      : [];
    return [
      ...chaptersFromArcs([...t.transitArcs, ...chironArcs]),
      ...chaptersFromPeriods(periodSamples[i].transitions)
    ];
  });
  const merged = mergeChapterSamples(raw, { certainty, anglesOmitted })
    .map((c) => {
      const m = milestoneFor(c, birthDate);
      const editorialId =
        m && (m.editorialId === 'cycle.saturn.return-first' || m.editorialId === 'cycle.saturn.return-second')
          ? m.editorialId
          : c.editorialId;
      const milestone = m
        ? { id: m.id, label: m.label, ...(m.ordinal ? { ordinal: m.ordinal } : {}) }
        : null;
      // The chapter id keeps the general cycle id, so notes and readings anchored before
      // milestones existed still find their chapter; only the editorial lookup moves.
      return { ...c, editorialId, milestone, id: ids.chapter(c.editorialId, c.start) };
    })
    .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.id < b.id ? -1 : 1));

  const weather = buildWeather(arcSamples.map((t) => t.hdTransits), certainty);
  const chapters = merged.map((c) => {
    const lensDate = asOf < c.start ? c.start : asOf > c.end ? c.end : asOf;
    const related = [];
    for (const other of merged) {
      if (other.id !== c.id && other.cause === c.cause && isActive(other, asOf)) related.push(other.id);
    }
    if (c.kind !== 'period' && isActive(c, asOf)) {
      for (const w of weather) if (w.value.transitBody === c.body) related.push(w.id);
    }
    const chapter = {
      id: c.id, kind: c.kind, editorialId: c.editorialId, resolved: [],
      start: c.start, end: c.end, peaks: c.peaks,
      datePrecision: c.datePrecision, dateSpreadDays: c.dateSpreadDays,
      phase: phaseOn(c, asOf), score: scoreOn(c, asOf), weight: c.weight,
      cause: c.cause, lenses: lensesFor(c, lensDate, natal), related,
      sensitivity: c.sensitivity, certain: c.certain
    };
    if (c.milestone) chapter.milestone = c.milestone;
    // The engine follows an arc back at most 365 days from the start of the scan. A chapter that
    // reaches that limit began on or before `start`: its true start, and so its id, need a wider scan.
    if (c.kind !== 'period' && daysBetween(c.start, range.from) >= ENGINE_EXTEND_DAYS) chapter.startOpen = true;
    return chapter;
  });
  return {
    asOf,
    range,
    rightNow: rightNowFor(chapters, asOf, range),
    chapters,
    era: buildEra(periodSamples, certainty),
    weather,
    activeCauses: activeCausesOn(chapters, asOf),
    rules: [...RULES]
  };
}

/**
 * Re-read computed timing on another date inside its range (Time Travel). No engine call: phase,
 * score, related chapters, Right Now and active causes follow from the dates. What needs the engine
 * for the new day is not carried over as if it were current: `weather` is emptied, `era` is kept
 * only while the new date is still inside the same sub-period, and lenses keep the `date` they
 * describe. For those on the new day, build a fresh envelope with that asOf.
 */
export function timingOn(timingData, date) {
  if (date < timingData.range.from || date > timingData.range.to) {
    throw new RangeError(`${date} is outside the computed range ${timingData.range.from} to ${timingData.range.to}`);
  }
  if (date === timingData.asOf) return timingData;
  const chapters = timingData.chapters.map((c) => ({
    ...c, phase: phaseOn(c, date), score: scoreOn(c, date),
    related: timingData.chapters.filter((o) => o.id !== c.id && o.cause === c.cause && isActive(o, date)).map((o) => o.id)
  }));
  const pick = rightNowFor(chapters, date, timingData.range);
  const insight = timingData.natalInsight ?? timingData.rightNow.natalInsight;
  const insightRef = timingData.natalInsightRef ?? timingData.rightNow.natalInsightRef;
  const rightNow = pick.quietSky
    ? {
        ...pick,
        ...(insight !== undefined ? { natalInsight: insight } : {}),
        ...(insightRef !== undefined ? { natalInsightRef: insightRef } : {})
      }
    : pick;
  // An era's end is the next period's first day (natalengine's endDate is exclusive).
  const inside = (f) => !!f && f.start != null && f.start <= date && date < f.end;
  const era = timingData.era && inside(timingData.era.mahadasha) && inside(timingData.era.antardasha) ? timingData.era : null;
  const moved = { ...timingData, asOf: date, rightNow, chapters, era, weather: [], activeCauses: activeCausesOn(chapters, date) };
  if ('lead' in timingData) moved.lead = chapters.find((c) => c.id === rightNow.chapterId) ?? null;   // an envelope's data carries the lead chapter
  return moved;
}
