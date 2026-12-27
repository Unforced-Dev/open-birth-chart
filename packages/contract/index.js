// @natal/contract — the calculation contract shared by the SPA, the Worker and Node tests.
// DOM-free, fetch-free, clock-free: callers pass `now`.

export { buildEnvelope, computePerson, envelopeId, subjectKey, subjectRef, subjectOf, provenanceOf, editorialFor, toInstant, resolveAsOf,
  CONTRACT, CONTRACT_VERSION, KINDS, SYSTEMS, CHORD_BODIES, HOUSE_SYSTEMS, NO_CORPUS } from './envelope.js';
export { buildBondEnvelope, classifyChannel, compositeCenters, BOND_RULES } from './bond.js';
export { ids, seg, engineKey, isCalcId, parseId, editorialTargets, resolveEditorial, aspectFamily, cycleFor,
  CYCLES, ASPECTS, ASPECT_ANGLE, SYNASTRY_BODIES } from './ids.js';
export { normalizePerson, normalizeBirthTime, parseDate, samplePlan, compareSamples, mergeChapterSamples, datePrecision, weaker,
  buildUncertainty, wallTimeStatus, OMISSION_RULES, sensitivityWords } from './uncertainty.js';
export { chaptersFromArcs, chaptersFromPeriods, classifyArc, chironReturnArcs, milestoneFor, buildDailySkyNote,
  phaseOn, scoreOn, peakScore, isActive, isCertainlyActive,
  selectRightNow, activeCausesOn, topChapters, lensesFor, buildTiming, timingOn, findBannedWords,
  WEIGHTS, RULES, BANNED_WORDS, PERIOD_CAUSE } from './chapters.js';
export { encodeShareUrl, decodeShareUrl, carriesBirthDetails, anyPrivateFlag, isPrivateKey, ORIGIN, ROUTES, BOND_CONTEXTS } from './share-url.js';
export { renderMarkdown, renderPromptCard, formatValue, formatFact, factLabel, formatChapterDates, toYaml, CARD_TASKS, CARD_TOKEN_LIMIT, CARD_TOKEN_LIMIT_WITH_MEANINGS } from './render-md.js';
export { entitlementsFor, tierFor } from './entitlements.js';
export * as limits from './limits.js';
export { assertNeutral, assertNeutralText, findNeutralViolations, findNeutralTextViolations, NeutralityError,
  NEUTRAL_TERMS, FORBIDDEN_KEYS, SPECTRUM_KEYS, hasCredit } from './assert-neutral.js';
export { ENGINE, ENGINE_VERSION, AYANAMSA_IDS, utcOffsetFor, chironLongitude, spectrumOf, ringNameOf, GK_CREDIT, GK_CREDIT_SHORT } from './engine.js';
export { BODY_NAME, GK_SOURCES, GK_SPHERE_NAMES, GK_SEQUENCES, GK_SEQUENCE_OF, GK_SPHERE_NAME_BY_ID } from './facts.js';
export { carriesGeneKeysLabels, withInterpretations, EDITORIAL_ATTRIBUTION } from './envelope.js';
export {
  computeAnnualProfection,
  ZODIAC_SIGNS,
  extractPinnedRisingSign,
  profectionFromNatal,
  TRADITIONAL_RULER,
  TRADITIONAL_RULER_SLUG
} from './profections.js';
export {
  EARTH_RADIUS_KM,
  KM_PER_DEG,
  haversineKm,
  meridianDistanceKm,
  minDistanceToCurveKm,
  distanceToLineKm,
  nearestLinesForPlace
} from './places-distance.js';
export {
  MINUTE_MS,
  HOUR_MS,
  DAY_MS,
  SKY_BODIES,
  SHIFT_BODIES,
  noonUtcMs,
  msToIso,
  firstNoonIso,
  gateAt,
  skyOn,
  sunWindowAt,
  keyInfo,
  gkPulse,
  sunSchedule,
  upcomingGateShifts,
  hdSkyReport,
  gateLabel,
  gkSpheresOf,
  gkResonances,
  hdNatalFromFacts,
  buildHumanDesignSky,
  buildGeneKeysPulse
} from './sky-transits.js';
export { withTimingSky } from './timing-sky.js';
