// The 1:1 Bond envelope: structure, today's snapshot and, for Personal, the overlap
// timeline. Four contexts get the same structure; the context picks the question.
//
// No compatibility score and no tier label exists here. The engine's `overallScore`, `scoreLabel`,
// `harmony`, Ashtakoota points, percentage and verdict are never copied: every field below is built
// from an allowlist of structural values (gate and key numbers, bodies, aspects, signs, dates).
//
// Each fact takes the weaker birth-time sensitivity of the two people, and `limits` says
// whose uncertainty limits which part.

import * as engine from './engine.js';
import { ids, SYNASTRY_BODIES, ASPECTS } from './ids.js';
import { weaker, daysBetween, addDays } from './uncertainty.js';
import { RULES, peakScore } from './chapters.js';
import {
  computePerson, subjectOf, subjectKey, subjectRef, provenanceOf, editorialFor, assemble, toInstant, resolveAsOf, NO_CORPUS
} from './envelope.js';
import { encodeShareUrl, ORIGIN, BOND_CONTEXTS } from './share-url.js';
import { GK_SOURCES } from './facts.js';
import { CHAPTER_THRESHOLD, PEAK_SPAN_DAYS, DETAIL_LEVELS } from './limits.js';

export const BOND_RULES = Object.freeze([
  'There is no compatibility score here. Do not produce, estimate or imply one.',
  'Each Bond fact takes the weaker birth-time certainty of the two people.'
]);
const CHANNEL_TYPES = ['electromagnetic', 'companionship', 'compromise', 'dominance'];
const TIMELINE_LIMIT = Object.freeze({ summary: 10, standard: 50, full: Infinity });
const round2 = (n) => Math.round(n * 100) / 100;

/**
 * Classify one channel between two people from who holds which gate (the engine's four types).
 * Returns 'electromagnetic:both' | 'companionship:both' | 'compromise:a|b' | 'dominance:a|b' | 'none'.
 */
export function classifyChannel(a1, a2, b1, b2) {
  const aFull = a1 && a2, bFull = b1 && b2;
  if (aFull && bFull) return 'companionship:both';
  if (aFull && !b1 && !b2) return 'dominance:a';
  if (bFull && !a1 && !a2) return 'dominance:b';
  if (aFull && (b1 || b2)) return 'compromise:a';
  if (bFull && (a1 || a2)) return 'compromise:b';
  if ((a1 && b2 && !a2 && !b1) || (a2 && b1 && !a1 && !b2)) return 'electromagnetic:both';
  return 'none';
}

function gateSets(calc) {
  const sets = calc.natal.charts.map((c) => new Set(c.hd.gates.all));
  const ever = new Set(sets.flatMap((s) => [...s]));
  const core = new Set([...ever].filter((g) => sets.every((s) => s.has(g))));
  const nominal = calc.plan.nominal == null ? null : sets[calc.plan.nominal];
  const combos = (g1, g2) => {
    const seen = new Map();
    for (const s of sets) { const k = `${+s.has(g1)}${+s.has(g2)}`; if (!seen.has(k)) seen.set(k, [s.has(g1), s.has(g2)]); }
    return [...seen.values()];
  };
  return { ever, core, nominal, combos };
}

/** Centers defined by the two people's gates together. */
export function compositeCenters(gatesA, gatesB) {
  const centers = new Set();
  for (const ch of engine.HD_CHANNELS) {
    const [g1, g2] = ch.gates;
    if ((gatesA.has(g1) || gatesB.has(g1)) && (gatesA.has(g2) || gatesB.has(g2))) ch.centers.forEach((c) => centers.add(c));
  }
  return centers;
}

/** The engine's connection chart for two charts, as channel → outcome in classifyChannel's terms. */
export function engineConnections(hdA, hdB) {
  const map = new Map();
  const chart = engine.compareHD(hdA, hdB).connectionChart;
  for (const [type, list] of Object.entries(chart.connections)) {
    for (const c of list) {
      const held = type === 'compromise' || type === 'dominance' ? c.dominant.toLowerCase() : 'both';
      map.set([...c.gates].sort((x, y) => x - y).join('-'), `${type}:${held}`);
    }
  }
  return { map, definedTogether: chart.compositeCenters.length };
}

function hdStructure(calcA, calcB, limited) {
  const ga = gateSets(calcA), gb = gateSets(calcB);
  // With a reported time for both people the structure is the engine's own comparison.
  // The sample sets then say which links would change inside either person's birth-time window.
  const fromEngine = ga.nominal && gb.nominal ? engineConnections(calcA.natal.nominalCharts.hd, calcB.natal.nominalCharts.hd) : null;
  const channels = [];
  let unstated = 0;
  for (const ch of engine.HD_CHANNELS) {
    const [g1, g2] = ch.gates;
    const ca = ga.combos(g1, g2), cb = gb.combos(g1, g2);
    const outcomes = new Set();
    for (const x of ca) for (const y of cb) outcomes.add(classifyChannel(x[0], x[1], y[0], y[1]));
    const nominal = fromEngine ? (fromEngine.map.get([...ch.gates].sort((x, y) => x - y).join('-')) ?? 'none') : null;
    if (outcomes.size > 1) {
      if (ca.length > 1) limited.a.add('structure.channels');
      if (cb.length > 1) limited.b.add('structure.channels');
    }
    let outcome, sensitivity;
    if (outcomes.size === 1) { outcome = [...outcomes][0]; sensitivity = 'invariant'; }
    else if (nominal) { outcome = nominal; sensitivity = 'timeSensitive'; }
    else { unstated++; continue; }                     // someone's time is unknown and the link depends on it
    if (outcome === 'none') continue;
    const [type, held] = outcome.split(':');
    const gates = [...ch.gates].sort((x, y) => x - y);
    const item = {
      id: type === 'electromagnetic' ? ids.hdChannelEm(g1, g2) : ids.hdChannel(g1, g2),
      type, held, gates, sensitivity, editorialId: ids.bondChannelType(type)
    };
    if (sensitivity === 'timeSensitive') {
      item.alternatives = [...outcomes].filter((o) => o !== outcome).map((o) => o.split(':')[0]).sort();
    }
    channels.push(item);
  }
  channels.sort((x, y) => CHANNEL_TYPES.indexOf(x.type) - CHANNEL_TYPES.indexOf(y.type) || x.gates[0] - y.gates[0] || x.gates[1] - y.gates[1]);

  const min = compositeCenters(ga.core, gb.core).size, max = compositeCenters(ga.ever, gb.ever).size;
  let definition;
  if (fromEngine) {
    const n = fromEngine.definedTogether;
    definition = { id: ids.bondDefinition(n), definedTogether: n, open: 9 - n, sensitivity: min === max ? 'invariant' : 'timeSensitive' };
  } else if (min === max) {
    definition = { id: ids.bondDefinition(min), definedTogether: min, open: 9 - min, sensitivity: 'invariant' };
  } else {
    definition = { id: null, definedTogether: null, open: null, sensitivity: 'timeSensitive' };
  }
  if (min !== max) {
    definition.range = [min, max];
    if (ga.ever.size !== ga.core.size) limited.a.add('structure.definition');
    if (gb.ever.size !== gb.core.size) limited.b.add('structure.definition');
  }
  return { definition, channels, unstated };
}

const SYN_ENGINE = SYNASTRY_BODIES;   // engine keys equal the id segments for these six

function synastry(calcA, calcB, limited) {
  // Exact: the time and 15 minutes either side. Otherwise both ends of the window (or the day) and the midpoint.
  const chartsOf = (calc) => (calc.person.time.certainty === 'exact' ? calc.natal.charts : calc.plan.timing.map((i) => calc.natal.charts[i])).map((ch) => ch.astro);
  const A = chartsOf(calcA), B = chartsOf(calcB);
  const aspectsOf = (x, y) => {
    const map = new Map();
    for (const s of engine.compareTropical(x, y).synastryAspects) {
      if (!SYN_ENGINE.includes(s.personA) || !SYN_ENGINE.includes(s.personB) || !ASPECTS.includes(s.aspect)) continue;
      map.set(`${s.personA}|${s.aspect}|${s.personB}`, s.orb);
    }
    return map;
  };
  const corners = [];
  for (const x of A) for (const y of B) corners.push(aspectsOf(x, y));
  const bothNominal = calcA.natal.nominalCharts && calcB.natal.nominalCharts;
  const base = bothNominal ? aspectsOf(calcA.natal.nominalCharts.astro, calcB.natal.nominalCharts.astro) : corners[0];
  const out = [];
  let moved = false;
  for (const [key, orb] of base) {
    const everywhere = corners.every((c) => c.has(key));
    if (!everywhere) moved = true;
    if (!everywhere && !bothNominal) continue;       // cannot be stated for an unknown time
    const [a, aspect, b] = key.split('|');
    const item = {
      id: ids.bondSynastry(a, aspect, b), a, b, aspect,
      orbDeg: round2(bothNominal ? orb : Math.max(...corners.map((c) => c.get(key)))),
      sensitivity: everywhere ? 'invariant' : 'timeSensitive'
    };
    if (!bothNominal) item.orbIs = 'widest across the day';
    out.push(item);
  }
  if (moved) {
    // Whose birth time does it: hold the other person still and see whether anything moves.
    const baseA = bothNominal ? calcA.natal.nominalCharts.astro : A[0], baseB = bothNominal ? calcB.natal.nominalCharts.astro : B[0];
    const moves = (list) => list.some((c) => [...base.keys()].some((k) => !c.has(k)));
    if (moves(A.map((x) => aspectsOf(x, baseB)))) limited.a.add('structure.synastry');
    if (moves(B.map((y) => aspectsOf(baseA, y)))) limited.b.add('structure.synastry');
  }
  out.sort((x, y) => x.orbDeg - y.orbDeg || (x.id < y.id ? -1 : x.id > y.id ? 1 : x.a < y.a ? -1 : 1));
  return out.slice(0, 3);
}

/** Gene Keys comparison: shared keys (with their credited triads), Programming Partner pairs, shared Codon Rings. */
function geneKeysStructure(calcA, calcB, limited) {
  const settled = (calc, who) => {
    const out = [];
    for (const sphere of Object.keys(GK_SOURCES)) {
      const f = calc.natal.facts.gk.find((x) => x.id === ids.natal('gk', sphere));
      const key = f?.value?.key ?? f?.stable?.key ?? null;
      if (key == null) { limited[who].add('structure.geneKeys'); continue; }   // the key itself changes during the day
      // Only the key number matters here; a line that moves does not make the key uncertain.
      const keyHolds = f.sensitivity === 'invariant' || f.stable?.key != null;
      if (!keyHolds) limited[who].add('structure.geneKeys');
      out.push({ id: f.id, key, sensitivity: keyHolds ? 'invariant' : 'timeSensitive' });
    }
    return out;
  };
  const a = settled(calcA, 'a'), b = settled(calcB, 'b');
  const worst = (list) => list.reduce((s, x) => weaker(s, x.sensitivity), 'invariant');
  const keysA = [...new Set(a.map((x) => x.key))].sort((x, y) => x - y);
  const keysB = new Set(b.map((x) => x.key));

  const sharedKeys = keysA.filter((k) => keysB.has(k)).map((key) => {
    const ia = a.filter((x) => x.key === key), ib = b.filter((x) => x.key === key);
    return { key, spectrum: engine.spectrumOf(key), a: ia.map((x) => x.id), b: ib.map((x) => x.id), sensitivity: worst([...ia, ...ib]), editorialId: ids.hexagram(key) };
  });
  const partners = [];
  for (const key of keysA) {
    const partner = engine.partnerOf(key);
    if (!keysB.has(partner)) continue;
    const ia = a.filter((x) => x.key === key), ib = b.filter((x) => x.key === partner);
    partners.push({ keyA: key, keyB: partner, a: ia.map((x) => x.id), b: ib.map((x) => x.id), sensitivity: worst([...ia, ...ib]) });
  }
  const rings = new Map();
  const note = (list, side) => {
    for (const x of list) {
      const ring = engine.ringOf(x.key);
      if (!ring) continue;
      if (!rings.has(ring.id)) rings.set(ring.id, { ring: ring.id, aminoAcid: ring.aminoAcid, keysA: new Set(), keysB: new Set(), items: [] });
      const r = rings.get(ring.id);
      r[side].add(x.key); r.items.push(x);
    }
  };
  note(a, 'keysA'); note(b, 'keysB');
  const sharedRings = [...rings.values()].filter((r) => r.keysA.size && r.keysB.size)
    .map((r) => ({ ring: r.ring, name: engine.ringNameOf(r.ring), aminoAcid: r.aminoAcid, keysA: [...r.keysA].sort((x, y) => x - y), keysB: [...r.keysB].sort((x, y) => x - y), sensitivity: worst(r.items) }))
    .sort((x, y) => (x.ring < y.ring ? -1 : 1));
  return { sharedKeys, partners, sharedRings };
}

/** The two Moons in Jyotish terms, without a single point (natal shows no scores). */
function vedicStructure(calcA, calcB, limited) {
  const moon = (calc, who) => {
    const f = calc.natal.facts.vedic.find((x) => x.id === 'natal.vedic.moon');
    if (!f || f.value == null) { limited[who].add('structure.vedic'); return null; }
    if (f.sensitivity !== 'invariant') limited[who].add('structure.vedic');
    return f;
  };
  const fa = moon(calcA, 'a'), fb = moon(calcB, 'b');
  if (!fa || !fb) return null;
  const chart = (calc) => (calc.natal.nominalCharts ?? calc.natal.charts[0]).vedic;
  const cmp = engine.compareVedicMoons(chart(calcA), chart(calcB));
  const side = (m) => ({ sign: m.rashi, westernName: m.westernSign, nakshatra: m.nakshatra, signLord: m.lord });
  return {
    a: side(cmp.moonComparison.personA), b: side(cmp.moonComparison.personB),
    signDistance: cmp.kutas.bhakoot.distance,
    sensitivity: weaker(fa.sensitivity, fb.sensitivity)
  };
}

function overlaps(chaptersA, chaptersB) {
  const strong = (list) => list.filter((c) => peakScore(c) >= CHAPTER_THRESHOLD);
  const out = [];
  const mid = (start, end) => addDays(start, Math.floor(daysBetween(start, end) / 2));
  for (const a of strong(chaptersA)) {
    for (const b of strong(chaptersB)) {
      const start = a.start > b.start ? a.start : b.start;
      const end = a.end < b.end ? a.end : b.end;
      if (start > end) continue;
      let peak = null;
      for (const pa of a.peaks) {
        for (const pb of b.peaks) {
          // Where both are within 14 days of a peak, kept inside the overlap itself.
          let s = addDays(pa > pb ? pa : pb, -PEAK_SPAN_DAYS), e = addDays(pa < pb ? pa : pb, PEAK_SPAN_DAYS);
          if (s < start) s = start;
          if (e > end) e = end;
          if (s <= e) { const m = mid(s, e); if (peak == null || m < peak) peak = m; }
        }
      }
      const spread = Math.max(a.dateSpreadDays, b.dateSpreadDays);
      out.push({
        id: ids.overlap(a.id, b.id), start, end, peak: peak ?? mid(start, end), a: a.id, b: b.id,
        distinctCauses: a.cause === b.cause ? 1 : 2,
        dateSpreadDays: spread,
        datePrecision: a.datePrecision === 'month' || b.datePrecision === 'month' ? 'month' : a.datePrecision === 'approx' || b.datePrecision === 'approx' ? 'approx' : 'day'
      });
    }
  }
  return out.sort((x, y) => (x.start < y.start ? -1 : x.start > y.start ? 1 : x.id < y.id ? -1 : 1));
}

/**
 * Build the Bond envelope.
 * @param {object} o
 *   a, b          two people (see normalizePerson)
 *   context       'romantic' | 'friend' (default) | 'family' | 'cofounder'
 *   now           required
 *   asOf, detail, houseSystem, corpus, origin, neutralNames, includeBirth   as buildEnvelope
 *   entitlements  the result of entitlementsFor(); the timeline is built only with
 *                 `relationalTimeline`. Omit it (public routes) and no timeline is computed.
 *   includeTiming default true; false skips the snapshot too (snapshot: null)
 */
export function buildBondEnvelope(o) {
  const { corpus = null, origin = ORIGIN, neutralNames = false, includeBirth = true, includeTiming = true } = o;
  const context = o.context ?? 'friend';
  if (!BOND_CONTEXTS.includes(context)) throw new RangeError(`Unknown bond context ${JSON.stringify(context)}`);
  const detail = o.detail ?? 'summary';
  if (!DETAIL_LEVELS.includes(detail)) throw new RangeError(`detail must be one of ${DETAIL_LEVELS.join(', ')}`);
  const nowMs = toInstant(o.now);
  const asOf = resolveAsOf(nowMs, o.asOf);
  const houseSystem = o.houseSystem ?? 'whole-sign';
  const wantTimeline = includeTiming && o.entitlements?.relationalTimeline === true;
  const timing = !includeTiming ? 'none' : wantTimeline ? 'full' : 'hero';

  const calcA = computePerson(o.a, { asOf, timing, houseSystem });
  const calcB = computePerson(o.b, { asOf, timing, houseSystem });
  const limited = { a: new Set(), b: new Set() };

  const hd = hdStructure(calcA, calcB, limited);
  const structure = {
    definition: hd.definition,
    channels: hd.channels,
    synastry: synastry(calcA, calcB, limited),
    geneKeys: geneKeysStructure(calcA, calcB, limited),
    vedic: vedicStructure(calcA, calcB, limited)
  };

  let snapshot = null;
  if (includeTiming) {
    const a = calcA.timing.rightNow.chapterId ?? null, b = calcB.timing.rightNow.chapterId ?? null;
    snapshot = { state: a && b ? 'both-active' : a || b ? 'one-active' : 'both-quiet', a, b };
  }
  const data = { context, structure, snapshot, entitlement: { timeline: wantTimeline } };
  if (wantTimeline) {
    const all = overlaps(calcA.timing.chapters, calcB.timing.chapters);
    const shown = all.filter((x) => x.end >= asOf).slice(0, TIMELINE_LIMIT[detail]);
    data.timeline = { overlaps: detail === 'full' ? all : shown, total: all.length };
    if (all.some((x) => x.dateSpreadDays > 0)) {
      if (calcA.person.time.certainty !== 'exact') limited.a.add('timeline');
      if (calcB.person.time.certainty !== 'exact') limited.b.add('timeline');
    }
  }

  const label = (calc, fallback) => (neutralNames || !calc.person.name ? fallback : calc.person.name);
  const limitNote = (calc, who, fallback) => {
    const name = label(calc, fallback), c = calc.person.time.certainty;
    const fields = [...limited[who]].sort();
    const left = calc.natal.omissions.map((x) => x.short);
    const parts = [];
    if (c === 'exact') parts.push(`${name}'s birth time is recorded as exact; placements are calculated for that minute.`);
    else if (c === 'approximate') parts.push(includeBirth ? `${name}'s birth time is approximate (${calc.person.time.window.start} to ${calc.person.time.window.end}).` : `${name}'s birth time is approximate.`);
    else parts.push(`${name}'s birth time is unknown.`);
    if (left.length) parts.push(`Left out for ${name}: ${left.join('; ')}.`);
    if (fields.length) parts.push(`It limits: ${fields.join(', ')}.`);
    return { who, ref: subjectRef(calc.person), certainty: c, fields, note: parts.join(' ') };
  };
  data.limits = [limitNote(calcA, 'a', 'Person A'), limitNote(calcB, 'b', 'Person B')];
  if (hd.unstated) data.limits.push({ who: 'both', fields: ['structure.channels'], note: `${hd.unstated} channel ${hd.unstated === 1 ? 'link is' : 'links are'} left out: ${hd.unstated === 1 ? 'it depends' : 'they depend'} on a birth time that is unknown.` });
  data.rules = [...RULES, ...BOND_RULES];

  const editorialIds = [
    structure.definition.id,
    ...structure.channels.flatMap((c) => [c.type === 'electromagnetic' ? c.id : null, c.editorialId]),
    ...structure.synastry.map((s) => s.id),
    ...structure.geneKeys.sharedKeys.map((k) => k.editorialId),
    snapshot ? ids.bondTiming(snapshot.state) : null
  ];
  const ed = editorialFor(editorialIds, corpus, detail, context);
  const editorialStatus = corpus
    ? ((corpus.allowReviewed === true || ed.hasReviewed) ? 'staging-reviewed' : 'approved-only')
    : null;

  const subjects = [calcA, calcB].map((calc) => ({ key: subjectKey(calc.person), subject: subjectOf(calc.person, { neutralNames, includeBirth }) }));
  const linkBase = includeBirth
    ? { route: 'bond', a: calcA.person, b: calcB.person, context, neutral: neutralNames, origin }
    : { route: 'bond', refA: subjectRef(calcA.person), refB: subjectRef(calcB.person), private: true, context, neutral: neutralNames, origin };

  return assemble({
    kind: 'bond', nowMs, asOf, subjects,
    // What is computed is part of the id: a Bond with the timeline is not the Bond without it.
    idOptions: { context, asOf, houseSystem, timing: includeTiming, timeline: wantTimeline },
    provenance: provenanceOf(calcA, corpus?.version ?? NO_CORPUS),
    // One block per person: the sidereal offset is taken at each birth, so the two differ.
    frames: [calcA.natal.frames, calcB.natal.frames],
    uncertainty: includeBirth ? [calcA.uncertainty, calcB.uncertainty] : [calcA.uncertaintyPrivate, calcB.uncertaintyPrivate],
    data, editorial: ed.record,
    editorialStatus,
    links: {
      human: encodeShareUrl({ ...linkBase, ext: '' }),
      json: encodeShareUrl({ ...linkBase, ext: 'json' }),
      md: encodeShareUrl({ ...linkBase, ext: 'md' })
    }
  });
}
