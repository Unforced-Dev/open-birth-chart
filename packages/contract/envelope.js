// The calculation envelope: one versioned shape for everything computed, built the
// same way in the browser, the Worker and Node. Callers pass `now`; nothing here reads the clock.
//
//   buildEnvelope({ kind: 'profile' | 'chart' | 'chord' | 'timing', person, now, ...options })
//   (kind 'bond' is built by bond.js on the same parts)
//
// The envelope `id` names the calculation: subject key(s), kind, the options that change what is
// computed (asOf, range, house system, comparison frame, system, body, bond context) and
// provenance. It does not include `generatedAt`, `detail`, paging, names or links, so the screen
// and an agent asking for the same person and day get the same id at any detail level.
//
// Every envelope passes assertNeutral() before it is returned; a leak throws NeutralityError.

import * as engine from './engine.js';
import { ids, seg, resolveEditorial } from './ids.js';
import { sha256, base32, canonical, digest } from './hash.js';
import {
  normalizePerson, samplePlan, buildUncertainty, parseDate, formatDate, addDays, daysBetween
} from './uncertainty.js';
import { computeNatal, BODY_NAME, GK_SOURCES, PLACES_BODIES } from './facts.js';
import { buildTiming, buildDailySkyNote, topChapters, selectRightNow, activeCausesOn, RULES } from './chapters.js';
import { profectionFromNatal } from './profections.js';
import { encodeShareUrl, ORIGIN } from './share-url.js';
import { assertNeutral } from './assert-neutral.js';
import { GK_CREDIT } from './engine.js';
import { TIME_TRAVEL_DAYS, HERO_SCAN_DAYS, DETAIL_LEVELS, TIMING_PAGE_LIMIT } from './limits.js';

/** Does this data carry Gene Keys spectrum labels or ring names? */
export function carriesGeneKeysLabels(data) {
  return /"(?:spectrum|shadow)":|"name":"Ring of /.test(JSON.stringify(data));
}

export const CONTRACT = 'natal.calc/1';
// 1.1.0: Chiron Return chapters and weight, milestone labels, profile dailySkyNote.
// 1.2.0: Gene Keys facts carry sphereName, sequence, spectrum and codonRing.name, with `attribution`.
export const CONTRACT_VERSION = '1.2.0';
export const KINDS = Object.freeze(['profile', 'chart', 'chord', 'timing', 'bond']);
export const SYSTEMS = Object.freeze(['hd', 'gk', 'tropical', 'vedic', 'places']);
export const CHORD_BODIES = Object.freeze(['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto', 'northNode']);
export const HOUSE_SYSTEMS = Object.freeze(['whole-sign', 'placidus']);
export const NO_CORPUS = 'editorial@none';

const DAY_MS = 86400000;

/** `now` as UT milliseconds. Required: a Date, an ISO 8601 string, or a number of milliseconds. */
export function toInstant(now) {
  const ms = now instanceof Date ? now.getTime() : typeof now === 'number' ? now : typeof now === 'string' ? Date.parse(now) : NaN;
  if (!Number.isFinite(ms)) throw new TypeError('`now` is required (a Date, an ISO 8601 string or milliseconds). The contract never reads the clock.');
  return ms;
}

/** The day used as "today", checked against the ±366-day Time Travel limit. */
export function resolveAsOf(nowMs, asOf) {
  const today = formatDate(nowMs);
  if (asOf == null) return today;
  parseDate(asOf);
  if (Math.abs(daysBetween(today, asOf)) > TIME_TRAVEL_DAYS) {
    throw new RangeError(`asOf ${asOf} is more than ${TIME_TRAVEL_DAYS} days from ${today}`);
  }
  return asOf;
}

/** sha256 over the birth data that fixes the calculation. Never leaves the contract. */
export function subjectKey(person) {
  return base32(sha256(canonical({
    date: person.date, time: person.time, utcOffset: person.utcOffset, lat: person.lat, lon: person.lon
  })));
}
/** The public, stable person ref: 'p_' + 12 chars. Derived from the birth data, not a database id. */
export function subjectRef(person) {
  return 'p_' + subjectKey(person).slice(0, 12);
}

/** Subject block. `neutralNames` drops the name; `includeBirth: false` drops every birth detail. */
export function subjectOf(person, { neutralNames = false, includeBirth = true } = {}) {
  const subject = { ref: subjectRef(person) };
  if (!neutralNames) subject.name = person.name;
  if (includeBirth) {
    subject.birth = {
      date: person.date,
      time: person.time.certainty === 'exact' ? person.time.time : null,
      utcOffset: person.utcOffset, iana: person.iana, lat: person.lat, lon: person.lon, place: person.place
    };
  }
  return subject;
}

function timingWindow(asOf, timing) {
  if (timing === 'hero') return { before: 0, after: HERO_SCAN_DAYS };
  if (timing === 'full') return { before: TIME_TRAVEL_DAYS, after: TIME_TRAVEL_DAYS };
  // A custom range must contain asOf (the engine scans around it) and stay within ±366 days of it.
  if (timing === null || typeof timing !== 'object' || Array.isArray(timing)) throw new RangeError("scan must be 'hero', 'full' or { from, to }");
  const before = timing.from == null ? TIME_TRAVEL_DAYS : daysBetween(timing.from, asOf);
  const after = timing.to == null ? TIME_TRAVEL_DAYS : daysBetween(asOf, timing.to);
  if (before < 0 || after < 0) throw new RangeError(`The timing range must contain the as-of date ${asOf} (from ≤ asOf ≤ to)`);
  if (before > TIME_TRAVEL_DAYS || after > TIME_TRAVEL_DAYS) throw new RangeError(`The timing range may reach at most ${TIME_TRAVEL_DAYS} days either side of ${asOf}`);
  return { before, after };
}

/**
 * Everything computed for one person: natal facts across the birth-time samples and, when asked,
 * timing across the three timing samples.
 * @param {object} personInput  see normalizePerson
 * @param {object} o
 *   asOf         YYYY-MM-DD, required when timing is computed
 *   timing       'none' | 'hero' (asOf … +30 days) | 'full' (±366) | { from, to }
 *   houseSystem  'whole-sign' | 'placidus'
 *   compare      ayanamsa id for the labelled sidereal comparison of HD and Gene Keys, or null
 */
export function computePerson(personInput, { asOf = null, timing = 'none', houseSystem = 'whole-sign', compare = null } = {}) {
  if (!HOUSE_SYSTEMS.includes(houseSystem)) throw new RangeError(`Unknown house system ${JSON.stringify(houseSystem)}`);
  const person = normalizePerson(personInput);
  const plan = samplePlan(person.date, person.time);
  const natal = computeNatal(person, plan, { houseSystem, compare });
  const omissions = [...natal.omissions];
  let timingData = null;

  if (timing !== 'none') {
    if (!asOf) throw new TypeError('computePerson: asOf is required when timing is computed');
    const { before, after } = timingWindow(asOf, timing);
    const certainty = person.time.certainty;
    const anglesOmitted = !natal.flags.angles;
    let natalPoints = [...engine.TIMING_NATAL_POINTS];
    if (anglesOmitted) natalPoints = natalPoints.filter((p) => p !== 'ascendant' && p !== 'midheaven');
    if (certainty === 'unknown') natalPoints = natalPoints.filter((p) => p !== 'moon');

    const asOfMs = parseDate(asOf) + DAY_MS / 2;   // 12:00 UTC, the engine's reading of a bare date
    const arcSamples = [], periodSamples = [], birthUtMsSamples = [];
    for (const index of plan.timing) {
      const s = plan.natal[index];
      arcSamples.push(engine.timing(s.date, s.hour, person.utcOffset, person.lat, person.lon, {
        targetDate: asOf, daysBefore: before, daysAfter: after, natalPoints, houseSystem
      }));
      // Period changes are scanned 30 days wider than the arcs: a period chapter runs 30 days either
      // side of its change, so one that changed 20 days ago is still active today.
      const birthUtMs = parseDate(s.date) + (s.hour - person.utcOffset) * 3600000;
      birthUtMsSamples.push(birthUtMs);
      periodSamples.push(engine.periods(natal.charts[index].vedic, birthUtMs, asOfMs,
        asOfMs - (before + 30) * DAY_MS, asOfMs + (after + 60) * DAY_MS));
    }
    const nominal = natal.nominalCharts;
    const nominalBirthUtMs = plan.nominal != null
      ? parseDate(plan.natal[plan.nominal].date) + (plan.natal[plan.nominal].hour - person.utcOffset) * 3600000
      : null;
    const hdFact = (point) => natal.facts.hd.find((f) => f.id === ids.natal('hd', 'personality', point));
    timingData = buildTiming({
      arcSamples, periodSamples, asOf,
      range: { from: addDays(asOf, -before), to: addDays(asOf, after) },
      certainty, anglesOmitted,
      birthDate: person.date,
      birthUtMsSamples,
      natal: {
        longitudeOf(point) {
          if (!nominal) return null;
          if (point === 'chiron') return Number.isFinite(nominalBirthUtMs) ? engine.chironLongitude(nominalBirthUtMs) : null;
          const a = nominal.astro;
          if (point === 'ascendant') return natal.flags.angles ? a.rising.longitude : null;
          if (point === 'midheaven') return natal.flags.angles ? a.midheaven.longitude : null;
          if (point === 'sun') return a.sun.longitude;
          if (point === 'moon') return a.moon.longitude;
          if (point === 'northNode') return a.nodes.north.longitude;
          return a.planets[point]?.longitude ?? null;
        },
        gateOf(point) {
          if (point === 'chiron') {
            if (Number.isFinite(nominalBirthUtMs)) return engine.gateOf(engine.chironLongitude(nominalBirthUtMs));
            const gates = [...new Set(birthUtMsSamples.map((ms) => engine.gateOf(engine.chironLongitude(ms))))];
            return gates.length === 1 ? gates[0] : null;
          }
          const f = hdFact(point);
          return f ? (f.value?.gate ?? f.stable?.gate ?? null) : null;
        },
        lagnaIndex: nominal && natal.flags.houses ? nominal.vedic.positions.ascendant.rashi.index : null
      }
    });
    if (!timingData.era) {
      omissions.push({
        what: 'The Vimshottari period lord is', short: 'the period lord',
        reason: certainty === 'unknown' ? 'the birth time is unknown and the lord changes during the day' : 'it cannot be computed for this date',
        ids: ['dasha']
      });
    }
  }
  const uncertainty = buildUncertainty(person, plan, natal.counts, omissions, natal.notes);
  // The same block with no birth detail in it, for envelopes built with includeBirth: false.
  const uncertaintyPrivate = buildUncertainty(person, plan, natal.counts, omissions, natal.notes, { withBirth: false });
  return { person, plan, natal, timing: timingData, uncertainty, uncertaintyPrivate, houseSystem, compare };
}

/** Provenance block. `corpus` is the corpus version string in use. */
export function provenanceOf(calc, corpusVersion = NO_CORPUS) {
  return {
    engine: engine.ENGINE,
    ephemeris: calc.natal.provenance.ephemeris,
    contract: CONTRACT_VERSION,
    corpus: corpusVersion,
    nodeType: calc.natal.provenance.nodeType,
    designSolarArc: calc.natal.provenance.designSolarArc,
    houseSystem: calc.natal.houseSystem
  };
}

/**
 * Editorial refs for a set of calc ids. Accepts a corpus `{ version, entries, allowReviewed? }`
 * (e.g. from `selectCorpus`). By default only `approved` entries resolve; `reviewed` entries
 * resolve ONLY when `corpus.allowReviewed === true`. `draft` NEVER resolves.
 * Returns { record, resolve(id) → corpus ids used, hasReviewed }.
 */
export function editorialFor(calcIds, corpus, detail, context = null) {
  const record = {};
  const allowReviewed = corpus?.allowReviewed === true;
  let hasReviewed = false;
  const resolve = (id) => {
    const { entries, path } = resolveEditorial(id, corpus?.entries, { allowReviewed });
    entries.forEach((e, i) => {
      if (e.status === 'reviewed') hasReviewed = true;
      // In a Bond the context picks the question; the rest of the entry is the same.
      const question = (context && e.byContext?.[context]) || e.question;
      record[path[i]] = detail === 'summary'
        ? { id: path[i] }
        : { id: path[i], headline: e.headline, tension: e.tension, question, tradition: e.tradition, layer: 'tradition', license: e.license };
    });
    return path;
  };
  for (const id of calcIds) if (id) resolve(id);
  return { record, resolve, hasReviewed };
}

/**
 * Every editorial id the envelope's placements point at (`editorialId` on any fact, HD gates' hexagrams,
 * chapter `resolved` paths, existing record keys), with the fact or chapter ids that point at
 * it (so a grounded note says which placements it belongs to, and an AI never has to guess).
 * @returns {Map<string, Set<string>>}
 */
function envelopeEditorialOwners(envelope) {
  const found = new Map();
  const add = (id, owner) => {
    if (!found.has(id)) found.set(id, new Set());
    if (owner) found.get(id).add(owner);
  };
  for (const id of Object.keys(envelope.editorial ?? {})) add(id, null);
  const walk = (v, owner) => {
    if (Array.isArray(v)) { for (const x of v) walk(x, owner); return; }
    if (!v || typeof v !== 'object') return;
    // A fact or a chapter owns the ids found inside it.
    const own = typeof v.id === 'string' && (v.layer === 'fact' || Array.isArray(v.resolved)) ? v.id : owner;
    // An HD gate position carries no editorialId of its own; its gate is the I Ching hexagram of the
    // same number, the entry Gene Keys positions already point at.
    if (v.layer === 'fact' && v.system === 'hd' && !v.editorialId && Number.isInteger(v.value?.gate)) add(`hexagram.${v.value.gate}`, own);
    // With an inexact time a gate or key can be certain while its line is not: its note still applies.
    if (v.layer === 'fact' && v.value == null && !v.editorialId) {
      const n = v.stable?.key ?? v.stable?.gate;
      if (Number.isInteger(n)) add(`hexagram.${n}`, own);
    }
    for (const [k, x] of Object.entries(v)) {
      if (k === 'editorialId' && typeof x === 'string') add(x, own);
      else if (k === 'resolved' && Array.isArray(x)) x.filter((id) => typeof id === 'string').forEach((id) => add(id, own));
      else if (x && typeof x === 'object') walk(x, own);
    }
  };
  walk(envelope.data, null);
  return found;
}

export const EDITORIAL_ATTRIBUTION = Object.freeze({
  text: 'Grounded tradition notes: original reference notes from the Open Birth Chart editorial library, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). They describe what each tradition associates with a placement; they are not advice.',
  license: 'CC-BY-4.0'
});

/**
 * Hydrate an envelope's `editorial` record with every corpus entry its placements point at, whatever
 * the detail level it was built at. Pure: returns a copy; the browser and the Worker share it.
 * `corpus` is the selected corpus `{ version, entries, allowReviewed? }` (same as buildEnvelope).
 * Only `approved` entries resolve, plus `reviewed` when `corpus.allowReviewed`; draft never does.
 * A bond's questions follow its context. Adds `attribution.editorial` when anything resolved.
 */
export function withInterpretations(envelope, corpus) {
  if (!envelope || typeof envelope !== 'object') throw new TypeError('withInterpretations: envelope required');
  const context = envelope.kind === 'bond' ? (envelope.data?.context ?? null) : null;
  const entries = corpus?.entries ?? {};
  const allowReviewed = corpus?.allowReviewed === true;
  const shown = (e) => e && (e.status === 'approved' || (allowReviewed && e.status === 'reviewed'));
  const record = {};
  const owners = envelopeEditorialOwners(envelope);
  for (const [id, by] of owners) {
    // A corpus id (a chapter's `resolved` path, a record key) is used as is; a calc id walks the ladder.
    let found;
    if (Object.prototype.hasOwnProperty.call(entries, id)) found = { entries: [entries[id]], path: [id] };
    else {
      try { found = resolveEditorial(id, entries, { allowReviewed }); } catch { continue; }
    }
    found.entries.forEach((e, i) => {
      if (!shown(e)) return;
      const question = (context && e.byContext?.[context]) || e.question;
      const key = found.path[i];
      // The placements this note belongs to: kept across every id that resolved to it.
      const appliesTo = [...new Set([...(record[key]?.appliesTo ?? []), ...by])].sort();
      record[key] = { id: key, headline: e.headline, tension: e.tension, question, tradition: e.tradition, layer: 'tradition', license: e.license, ...(appliesTo.length ? { appliesTo } : {}) };
    });
  }
  const editorial = { ...(envelope.editorial ?? {}), ...record };
  const hydrated = Object.values(record).some((e) => e.headline);
  const out = { ...envelope, editorial };
  if (hydrated) out.attribution = { ...(envelope.attribution ?? {}), editorial: { ...EDITORIAL_ATTRIBUTION } };
  return assertNeutral(out);
}

/** Deterministic calculation id from subjects, kind, options, and provenance. */
export function envelopeId({ subjects, kind, options, provenance }) {
  return 'calc_' + digest({ subjects, kind, options, provenance }, 16);
}

/** Put the parts together. Shared with bond.js. */
export function assemble({ kind, nowMs, asOf, subjects, idOptions, provenance, frames, uncertainty, data, editorial, links, page, editorialStatus = null }) {
  const subjectKeys = subjects.map((s) => s.key);
  const envelope = {
    contract: CONTRACT,
    kind,
    id: envelopeId({ subjects: subjectKeys, kind, options: idOptions, provenance }),
    generatedAt: new Date(nowMs).toISOString(),
    asOf,
    provenance,
    subject: subjects.length === 1 ? subjects[0].subject : subjects.map((s) => s.subject),
    frames,
    uncertainty,
    data,
    editorial,
    links
  };
  // Gene Keys spectrum labels and ring names never leave without their credit line.
  if (carriesGeneKeysLabels(data)) envelope.attribution = { geneKeys: { ...GK_CREDIT } };
  if (page) envelope.page = page;
  if (editorialStatus) envelope.editorialStatus = editorialStatus;
  // The wall is not optional: no envelope is returned that fails it, whoever the caller is.
  return assertNeutral(envelope);
}

// At `summary` a fact keeps what is shown (sign, degree, gate, line, key, compact GK spectrum) and
// drops the finer or derivable detail; a chapter keeps its lead lens. `standard` and `full` carry everything.
const SUMMARY_DROP = ['longitude', 'codonRing', 'url', 'programmingPartner', 'sequence', 'cusps', 'nakshatraLord', 'centers'];
function summaryFact(fact) {
  if (fact.value === null || typeof fact.value !== 'object' || Array.isArray(fact.value)) return fact;
  if (fact.system === 'places') return fact;   // a meridian's longitude is the fact itself
  const value = { ...fact.value };
  for (const k of SUMMARY_DROP) delete value[k];
  return { ...fact, value };
}
function withoutDistance(fact) {
  if (fact.value === null || typeof fact.value !== 'object') return fact;
  // bandDeg goes too: its width is the length of the birth-time window.
  const { distanceDeg, bandDeg, ...value } = fact.value;
  return { ...fact, value };
}
function summaryChapter(chapter) {
  return { ...chapter, lenses: chapter.lenses.slice(0, 1) };
}

function checkDetail(detail) {
  if (!DETAIL_LEVELS.includes(detail)) throw new RangeError(`detail must be one of ${DETAIL_LEVELS.join(', ')}`);
  return detail;
}

function linksFor(route, calc, { origin, compare, neutralNames, includeBirth }, extra = {}) {
  const base = includeBirth
    ? { route, person: calc.person, frame: compare, neutral: neutralNames, origin, ...extra }
    : { route, ref: subjectRef(calc.person), private: true, frame: compare, neutral: neutralNames, origin, ...extra };
  return {
    human: encodeShareUrl({ ...base, ext: '' }),
    json: encodeShareUrl({ ...base, ext: 'json' }),
    md: encodeShareUrl({ ...base, ext: 'md' })
  };
}

/** Lead natal insight for Quiet Sky: HD type → tropical Sun sign → Moon nakshatra. */
function leadNatalInsightRef(natal, corpus) {
  const allowReviewed = corpus?.allowReviewed === true;
  const candidates = [
    natal.facts.hd.find((f) => f.id === 'natal.hd.type'),
    natal.facts.tropical.find((f) => f.id === 'natal.tropical.sun'),
    natal.facts.vedic.find((f) => f.id === 'natal.vedic.moon')
  ].filter((f) => f && f.sensitivity === 'invariant' && f.editorialId);
  const resolved = candidates.find((f) => resolveEditorial(f.editorialId, corpus?.entries, { allowReviewed }).path.length);
  const chosen = resolved ?? candidates[0] ?? null;
  return chosen ? { factId: chosen.id, editorialId: chosen.editorialId } : null;
}

function finishTiming(calc, corpus) {
  const t = calc.timing;
  const ref = leadNatalInsightRef(calc.natal, corpus);
  // Kept beside rightNow too, so timingOn() can show it on a day that turns out quiet.
  t.natalInsight = ref?.factId ?? null;
  t.natalInsightRef = ref;
  if (t.rightNow.quietSky) {
    t.rightNow = { ...t.rightNow, natalInsight: t.natalInsight, natalInsightRef: ref };
  }
  return t;
}

function summaryFacts(calc) {
  const { facts } = calc.natal;
  const pick = (list, wanted) => wanted.map((id) => list.find((f) => f.id === id)).filter(Boolean);
  const places = [...facts.places].sort((a, b) => (a.value.distanceDeg ?? Infinity) - (b.value.distanceDeg ?? Infinity) || (a.id < b.id ? -1 : 1)).slice(0, 3);
  const vedic = pick(facts.vedic, ['natal.vedic.moon', 'natal.vedic.ascendant']);
  if (calc.timing?.era) vedic.push(calc.timing.era.mahadasha);
  const out = {
    hd: pick(facts.hd, ['natal.hd.type', 'natal.hd.strategy', 'natal.hd.authority', 'natal.hd.profile']),
    gk: pick(facts.gk, ['natal.gk.life-work', 'natal.gk.evolution', 'natal.gk.radiance', 'natal.gk.purpose']),
    tropical: pick(facts.tropical, ['natal.tropical.sun', 'natal.tropical.moon', 'natal.tropical.ascendant']),
    vedic,
    places
  };
  for (const k of Object.keys(out)) out[k] = out[k].map(summaryFact);
  return out;
}

function chordData(calc, body) {
  const { facts, nominalCharts } = calc.natal;
  const idBody = seg(body);
  const find = (system, id) => facts[system].find((f) => f.id === id) ?? null;
  const tropical = find('tropical', ids.natal('tropical', idBody));
  const omittedNote = (prefix) => {
    const o = calc.natal.omissions.find((x) => x.ids.some((i) => i.startsWith(prefix)));
    return o ? `${o.what} left out: ${o.reason}.` : undefined;
  };
  const row = (system, fact, note, also) => {
    const r = { system, fact };
    if (note) r.note = note;
    if (also && also.length) r.also = also;
    return r;
  };

  const vedicBody = body === 'northNode' ? 'rahu' : body;
  const vedicFact = find('vedic', ids.natal('vedic', vedicBody));
  const hdP = find('hd', ids.natal('hd', 'personality', idBody));
  const hdD = find('hd', ids.natal('hd', 'design', idBody));
  const gkSpheres = Object.entries(GK_SOURCES).filter(([, [, b]]) => b === body);
  gkSpheres.sort((a, b) => (a[1][0] === 'personality' ? 0 : 1) - (b[1][0] === 'personality' ? 0 : 1));
  const gkFacts = gkSpheres.map(([sphere]) => find('gk', ids.natal('gk', sphere)));
  const placeLines = PLACES_BODIES.includes(body) ? ['MC', 'IC', 'ASC', 'DSC'].map((a) => find('places', ids.natal('places', body, a))).filter(Boolean) : [];

  const notations = [
    row('tropical', tropical),
    row('vedic', vedicFact, vedicFact ? (body === 'northNode' ? 'Jyotish names the North Node Rahu.' : undefined)
      : `Jyotish uses the Sun, the Moon, five planets and the two nodes; ${BODY_NAME[body]} has no place in this chart.`),
    row('hd', hdP, hdD ? 'Personality is the birth moment. Design is the moment the Sun stood 88° earlier, so it is a different position of the same body.' : undefined, hdD ? [hdD] : []),
    row('gk', gkFacts[0] ?? null, gkFacts.length ? `Read from the ${gkSpheres[0][1][0]} ${BODY_NAME[body]}.` : `No Gene Keys position is read from ${BODY_NAME[body]}.`, gkFacts.slice(1)),
    row('places', placeLines[0] ?? null,
      placeLines.length ? undefined : PLACES_BODIES.includes(body) ? omittedNote('natal.places') : `Places draws no line for the ${BODY_NAME[body]}.`,
      placeLines.slice(1))
  ];

  const differs = [];
  const tSign = tropical?.value?.sign ?? tropical?.stable?.sign;
  const vSign = vedicFact?.value?.westernName ?? null;
  if (tSign && vSign && tSign !== vSign) {
    differs.push(`Tropical ${tSign} and sidereal ${vSign} (${vedicFact.value.sign}) differ because they measure from different starting points, ${calc.natal.frames.vedic.offsetDeg}° apart at birth (${calc.natal.frames.vedic.label}).`);
  }
  let tropicalLongitude = null;
  if (nominalCharts) {
    const a = nominalCharts.astro;
    const p = body === 'sun' ? a.sun : body === 'moon' ? a.moon : body === 'northNode' ? a.nodes.north : a.planets[body];
    tropicalLongitude = Math.round(p.longitude * 100) / 100;
  }
  return { body: idBody, tropicalLongitude, notations, differs };
}

/**
 * Build an envelope for one person.
 * @param {object} o
 *   kind         'profile' | 'chart' | 'chord' | 'timing'
 *   person       see normalizePerson
 *   now          required: Date | ISO string | ms
 *   asOf         YYYY-MM-DD, default the UTC day of `now`; within ±366 days of it
 *   detail       'summary' (default) | 'standard' | 'full'
 *   houseSystem  'whole-sign' (default) | 'placidus'
 *   compare      ayanamsa id: adds the labelled sidereal comparison (HD and Gene Keys charts)
 *   system       chart only: 'hd' | 'gk' | 'tropical' | 'vedic' | 'places'
 *   body         chord only: sun … pluto, northNode
 *   scan         profile: always 'hero'. timing: 'full' (default) | 'hero' | { from, to }
 *   cursor       timing: opaque paging cursor from a previous page
 *   chapterKinds timing: keep only chapters of these kinds (e.g. ['period'] for Dasha periods), before paging
 *   view         timing: a caller's filtered view (MCP get_timing `system`); part of the id so views never share one
 *   corpus       { version, entries }: the editorial corpus (packages/editorial); optional
 *   neutralNames drop names · includeBirth: false drops birth details (links become private)
 *   origin       link origin, default ORIGIN
 */
export function buildEnvelope(o) {
  const { kind, corpus = null, origin = ORIGIN, neutralNames = false, includeBirth = true } = o;
  if (!KINDS.includes(kind) || kind === 'bond') throw new RangeError(`buildEnvelope: kind must be profile, chart, chord or timing (use buildBondEnvelope for a bond)`);
  const detail = checkDetail(o.detail ?? 'summary');
  const nowMs = toInstant(o.now);
  const asOf = resolveAsOf(nowMs, o.asOf);
  const houseSystem = o.houseSystem ?? 'whole-sign';
  const compare = o.compare ?? null;

  const scan = kind === 'profile' ? 'hero' : kind === 'timing' ? (o.scan ?? 'full') : 'none';
  if (kind === 'timing' && scan === 'none') throw new RangeError("scan must be 'hero', 'full' or { from, to }");
  const computed = o.computed ?? computePerson(o.person, { asOf, timing: scan, houseSystem, compare });
  // How far each Places line runs from the birth place is enough to find the place (a fit over the
  // meridians gives it to a hundredth of a degree). Without birth details the lines carry no distance,
  // and nothing is chosen by nearness.
  const calc = includeBirth ? computed : {
    ...computed,
    natal: { ...computed.natal, facts: { ...computed.natal.facts, places: computed.natal.facts.places.map(withoutDistance) } }
  };
  const subject = { key: subjectKey(calc.person), subject: subjectOf(calc.person, { neutralNames, includeBirth }) };
  const provenance = provenanceOf(calc, corpus?.version ?? NO_CORPUS);
  const linkOpts = { origin, compare, neutralNames, includeBirth };
  const idOptions = { houseSystem, compare: compare ?? null };
  let data, editorialIds = [], links, page, timing = null;
  let frames = calc.natal.frames;

  if (calc.timing) timing = finishTiming(calc, corpus);

  if (kind === 'profile') {
    idOptions.asOf = asOf;
    const systems = detail === 'summary' ? summaryFacts(calc) : { ...calc.natal.facts };
    const lead = timing.rightNow.chapterId ? timing.chapters.find((c) => c.id === timing.rightNow.chapterId) : null;
    const top = topChapters(timing.chapters.filter((c) => c !== lead), asOf, lead ? 2 : 3);
    const chapters = lead ? [lead, ...top] : top;
    const dailySkyNote = buildDailySkyNote(asOf, timing.weather, corpus, detail);
    // `scan` says how far this profile looked: the short hero scan, not the full ±366 days.
    const profection = includeBirth ? profectionFromNatal(calc.natal, calc.person.date, asOf) : null;
    data = {
      systems, rightNow: timing.rightNow, natalInsightRef: timing.natalInsightRef,
      dailySkyNote,
      profection,
      chapters: detail === 'summary' ? chapters.map(summaryChapter) : chapters,
      scan: { kind: 'hero', from: timing.range.from, to: timing.range.to }, rules: [...RULES]
    };
    // `full` adds what the fact tables leave out: the Vimshottari era and the tropical aspects
    // (same shape as a tropical chart envelope's `geometry`). Drawing-only geometry (Places map
    // points, Gene Keys pathways) stays on the single-system chart envelopes.
    if (detail === 'full') {
      if (timing.era) data.era = timing.era;
      if (calc.natal.geometry?.tropical) data.geometry = { tropical: calc.natal.geometry.tropical };
    }
    if (compare && calc.natal.compare) {
      const pick = (list, wanted) => wanted.map((id) => list.find((f) => f.id === id)).filter(Boolean);
      const hdCompare = detail === 'summary'
        ? pick(calc.natal.compare.facts.hd, ['natal.hd.type', 'natal.hd.strategy', 'natal.hd.authority', 'natal.hd.profile']).map(summaryFact)
        : calc.natal.compare.facts.hd;
      const gkCompare = detail === 'summary'
        ? pick(calc.natal.compare.facts.gk, ['natal.gk.life-work', 'natal.gk.evolution', 'natal.gk.radiance', 'natal.gk.purpose']).map(summaryFact)
        : calc.natal.compare.facts.gk;
      data.compare = {
        frame: calc.natal.compare.frame,
        facts: { hd: hdCompare, gk: gkCompare }
      };
      frames = { ...calc.natal.frames, hdCompare: calc.natal.compare.frame };
    }
    editorialIds = [
      ...Object.values(systems).flat().map((f) => f.editorialId),
      ...data.chapters.map((c) => c.editorialId),
      dailySkyNote.sun.editorialId,
      dailySkyNote.moon.editorialId,
      data.era?.mahadasha.editorialId,
      data.era?.antardasha?.editorialId
    ];
    links = linksFor('chart', calc, linkOpts);
  } else if (kind === 'chart') {
    if (!SYSTEMS.includes(o.system)) throw new RangeError(`chart: system must be one of ${SYSTEMS.join(', ')}`);
    idOptions.system = o.system;
    const shape = (list) => (detail === 'summary' ? list.map(summaryFact) : list);
    data = { system: o.system, facts: shape(calc.natal.facts[o.system]) };
    if (o.system === 'tropical') {
      data.profection = includeBirth ? profectionFromNatal(calc.natal, calc.person.date, asOf) : null;
    }
    if (compare && (o.system === 'hd' || o.system === 'gk')) {
      data.compare = { frame: calc.natal.compare.frame, facts: shape(calc.natal.compare.facts[o.system]) };
    }
    if (detail === 'full' && calc.natal.geometry[o.system]) data.geometry = calc.natal.geometry[o.system];
    editorialIds = data.facts.map((f) => f.editorialId);
    links = linksFor('chart', calc, linkOpts);
  } else if (kind === 'chord') {
    if (!CHORD_BODIES.includes(o.body)) throw new RangeError(`chord: body must be one of ${CHORD_BODIES.join(', ')}`);
    idOptions.body = seg(o.body);
    data = chordData(calc, o.body);
    editorialIds = data.notations.flatMap((n) => [n.fact?.editorialId, ...(n.also ?? []).map((f) => f.editorialId)]);
    links = linksFor('chart', calc, linkOpts);
  } else {
    idOptions.asOf = asOf;
    idOptions.range = timing.range;
    const limit = TIMING_PAGE_LIMIT[detail];
    const kinds = Array.isArray(o.chapterKinds) && o.chapterKinds.length ? [...o.chapterKinds].sort() : null;
    const view = o.view ? String(o.view) : 'all';
    if (kinds) idOptions.chapterKinds = kinds;
    if (view !== 'all') idOptions.view = view;
    const kindsKey = kinds ? kinds.join(',') : '';
    const cursorSig = digest({ view, kinds: kindsKey, asOf }, 8);
    const listed = kinds ? timing.chapters.filter((c) => kinds.includes(c.kind)) : timing.chapters;
    const total = listed.length;
    const offset = decodeCursor(o.cursor, total, { view, kindsKey, asOf, sig: cursorSig });
    const pageOf = listed.slice(offset, offset + limit);
    const chapters = detail === 'summary' ? pageOf.map(summaryChapter) : pageOf;
    page = { cursor: offset + limit < total ? `c${offset + limit}.${view}.${cursorSig}` : null, limit, total };
    // A filtered view picks its own Right Now from the chapters it keeps.
    let rightNow = timing.rightNow;
    if (kinds) {
      const pick = selectRightNow(listed, asOf);
      // Same fallback as timingOn: the insight sits on rightNow only when the full view is quiet.
      const natalInsight = timing.natalInsight ?? timing.rightNow.natalInsight;
      const natalInsightRef = timing.natalInsightRef ?? timing.rightNow.natalInsightRef;
      rightNow = pick.quietSky
        ? {
            ...pick,
            scannedTo: timing.range.to,
            ...(natalInsight !== undefined ? { natalInsight } : {}),
            ...(natalInsightRef !== undefined ? { natalInsightRef } : {})
          }
        : pick;
    }
    // The Right Now chapter travels with every page, wherever it falls in the list.
    const leadChapter = rightNow.chapterId ? listed.find((c) => c.id === rightNow.chapterId) ?? null : null;
    const profection = includeBirth ? profectionFromNatal(calc.natal, calc.person.date, asOf) : null;
    const activeCauses = kinds ? activeCausesOn(listed, asOf) : timing.activeCauses;
    data = { ...timing, rightNow, activeCauses, profection, chapters, lead: leadChapter ? (detail === 'summary' ? summaryChapter(leadChapter) : leadChapter) : null };
    editorialIds = [
      ...chapters.map((c) => c.editorialId), data.lead?.editorialId,
      timing.era?.mahadasha.editorialId, timing.era?.antardasha?.editorialId,
      ...timing.weather.map((w) => w.editorialId)
    ];
    links = linksFor('timing', calc, linkOpts, scan === 'full' ? {} : { from: timing.range.from, to: timing.range.to });
  }

  // The Lead Natal Insight entry rides on Quiet Sky days, and on timing envelopes, whose
  // timingOn() can move the view to a day that turns out quiet.
  const wantsInsight = timing && (timing.rightNow.quietSky || kind === 'timing');
  if (wantsInsight && timing.natalInsightRef?.editorialId) {
    editorialIds.push(timing.natalInsightRef.editorialId);
  } else if (timing?.rightNow.natalInsight) {
    const f = Object.values(calc.natal.facts).flat().find((x) => x.id === timing.rightNow.natalInsight);
    editorialIds.push(f?.editorialId);
  }
  const ed = editorialFor(editorialIds, corpus, detail);
  for (const c of data.chapters ?? []) c.resolved = ed.resolve(c.editorialId);
  if (data.lead) data.lead.resolved = ed.resolve(data.lead.editorialId);
  const editorialStatus = corpus
    ? ((corpus.allowReviewed === true || ed.hasReviewed) ? 'staging-reviewed' : 'approved-only')
    : null;

  return assemble({
    kind, nowMs, asOf, subjects: [subject], idOptions, provenance,
    frames, uncertainty: includeBirth ? calc.uncertainty : calc.uncertaintyPrivate, data, editorial: ed.record, links, page,
    editorialStatus
  });
}

function decodeCursor(cursor, total, filter = { view: 'all', kindsKey: '', asOf: '', sig: '' }) {
  if (cursor == null) return 0;
  const raw = String(cursor);
  const typed = /^c(\d+)\.([a-z0-9-]+)\.([a-z0-9]+)$/i.exec(raw);
  if (typed) {
    const [, offStr, cView, cSig] = typed;
    if (cView !== filter.view || cSig !== filter.sig) {
      throw new RangeError(
        `cursor ${JSON.stringify(cursor)} belongs to a different timing system/filter ` +
        `(cursor system "${cView}", requested system "${filter.view}"); omit cursor when changing system, asOf, or filters`
      );
    }
    const offset = Number(offStr);
    if (offset > total) throw new RangeError(`Bad cursor ${JSON.stringify(cursor)}`);
    return offset;
  }
  const legacy = /^c(\d+)$/.exec(raw);
  if (legacy) {
    const offset = Number(legacy[1]);
    if (filter.view === 'all' && !filter.kindsKey && offset <= total) return offset;
    throw new RangeError(
      `cursor ${JSON.stringify(cursor)} is incompatible with timing system "${filter.view}" or its active filters; omit cursor when changing system`
    );
  }
  throw new RangeError(`Bad cursor ${JSON.stringify(cursor)}`);
}

