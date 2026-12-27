// The only file in packages/contract that imports natalengine.
// Pinned to natalengine@1.8.2; tests/engine-conformance.test.js pins every shape used here.
//
// Rules this wrapper enforces:
// - Gene Keys are computed with labels off; the standard labels (sphere and
//   sequence names, the 3-word Shadow/Gift/Siddhi spectrum, codon ring names) are added by name
//   through `spectrumOf` and `ringNameOf`, always with GK_CREDIT. GENE_KEY_DESCRIPTIONS is never imported.
// - Every time-of-sky call takes an explicit date. Nothing here reads the clock.
//   (The engine itself reads the clock inside calculateVedic to fill `dasha.current`;
//   that field is never read or copied. See `vedic` below.)

import {
  calculateHumanDesign,
  calculateGeneKeys,
  calculateAstrology,
  calculateVedic,
  calculateAstroCartography,
  calculateTimingWindows,
  compareCharts,
  compareHumanDesign,
  compareGeneKeys,
  compareAstrology,
  compareVedic,
  resolveUtcOffset,
  ayanamsaOffset,
  toFrame,
  getRashi,
  getNakshatra,
  longitudeToGate,
  longitudeToLine,
  AYANAMSAS,
  VALID_AYANAMSA_IDS,
  CHANNELS,
  GATES,
  TYPES,
  AUTHORITIES,
  calculateVimshottariSubPeriods,
  getCodonRing,
  getProgrammingPartner,
  GENE_KEY_SPECTRUM,
  CODON_RING_LABELS,
  GENE_KEYS_LABELS_CREDIT
} from 'natalengine';
import { bodyLongitudeAtUtc } from 'natalengine/astronomy';

export const ENGINE_NAME = 'natalengine';
export const ENGINE_VERSION = '1.8.2';
export const ENGINE = `${ENGINE_NAME}@${ENGINE_VERSION}`;

/** Slow bodies scanned for chapters. */
export const TIMING_PLANETS = Object.freeze(['jupiter', 'saturn', 'uranus', 'neptune', 'pluto', 'northNode']);
/** Natal points scanned. */
export const TIMING_NATAL_POINTS = Object.freeze([
  'sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn',
  'ascendant', 'midheaven', 'uranus', 'neptune', 'pluto', 'northNode'
]);
export const TIMING_ORB = 2.0;

export const AYANAMSA_IDS = VALID_AYANAMSA_IDS;
export const HD_CHANNELS = Object.freeze(CHANNELS.map((c) => Object.freeze({
  gates: Object.freeze([...c.gates]),
  name: c.name,
  centers: Object.freeze([...c.centers])
})));

/** Human Design gate name from natalengine's gate table (1–64), or null. */
export function gateName(gate) {
  return GATES[gate]?.name ?? null;
}

function frameOptions(compare) {
  if (compare == null) return {};
  if (!VALID_AYANAMSA_IDS.includes(compare)) {
    throw new RangeError(`Unknown comparison frame "${compare}". Use one of: ${VALID_AYANAMSA_IDS.join(', ')}`);
  }
  return { frame: 'sidereal', ayanamsa: compare };
}

/** Human Design chart. `compare` is an ayanamsa id for the labelled sidereal comparison, else tropical. */
export function humanDesign(date, hour, utcOffset, compare = null) {
  return calculateHumanDesign(date, hour, utcOffset, frameOptions(compare));
}

/** Gene Keys structure (numbers, lines, rings by amino acid, pathways). Labels are never requested. */
export function geneKeys(hdChart) {
  return calculateGeneKeys(hdChart);
}

/** Tropical chart. Houses only when lat and lon are given. */
export function tropical(date, hour, utcOffset, lat = null, lon = null, houseSystem = 'whole-sign') {
  return calculateAstrology(date, hour, utcOffset, lat, lon, { houseSystem });
}

/** Vedic (Lahiri) chart. Do not read `.dasha.current`: the engine fills it from the clock. */
export function vedic(date, hour, utcOffset, lat = null, lon = null) {
  return calculateVedic(date, hour, utcOffset, lat, lon);
}

/** Astrocartography lines (frame-independent). */
export function places(date, hour, utcOffset) {
  return calculateAstroCartography(date, hour, utcOffset);
}

/**
 * Timing scan. `targetDate` (YYYY-MM-DD) is required so the engine never falls back to the clock.
 * `natalPoints` lets the caller drop angles and the Moon when the birth time cannot support them.
 */
export function timing(date, hour, utcOffset, lat, lon, { targetDate, daysBefore, daysAfter, natalPoints, houseSystem = 'whole-sign' }) {
  if (typeof targetDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
    throw new TypeError('timing() needs targetDate as YYYY-MM-DD; the contract never reads the clock');
  }
  return calculateTimingWindows(date, hour, utcOffset, lat, lon, {
    targetDate,
    windowDaysBefore: daysBefore,
    windowDaysAfter: daysAfter,
    orb: TIMING_ORB,
    planets: [...TIMING_PLANETS],
    natalPoints: natalPoints ? [...natalPoints] : [...TIMING_NATAL_POINTS],
    houseSystem
  });
}

export function compareHD(hdA, hdB) {
  return compareHumanDesign(hdA, hdB);
}
/** Gene Keys comparison, labels forced off whatever the inputs carry. */
export function compareGK(gkA, gkB) {
  return compareGeneKeys(gkA, gkB, { labels: false });
}
export function compareTropical(astroA, astroB) {
  return compareAstrology(astroA, astroB);
}
/** Ashtakoota inputs. The caller must drop every point value (natal shows no scores). */
export function compareVedicMoons(vedicA, vedicB) {
  return compareVedic(vedicA, vedicB);
}
/** The engine's combined comparison, kept for conformance; bond.js uses the four above. */
export function compareAll(personA, personB, systems = ['astrology', 'humandesign', 'genekeys', 'vedic']) {
  return compareCharts(personA, personB, systems);
}

/** Programming Partner of a key (1–64): the key opposite it on the wheel, as a number. */
export function partnerOf(key) {
  return getProgrammingPartner(key);
}
/** Codon ring of a key by amino acid: { id, aminoAcid, gates }. Its standard name: `ringNameOf(id)`. */
export function ringOf(key) {
  const r = getCodonRing(key);
  return r ? { id: r.id, aminoAcid: r.aminoAcid, gates: [...r.gates] } : null;
}

/** Standard name of a codon ring by id ('glycine' → 'Ring of Alchemy'), or null. */
export function ringNameOf(ringId) {
  return CODON_RING_LABELS[ringId] ?? null;
}

/** The 3-word spectrum labels of a key (1–64): { shadow, gift, siddhi }. Labels only, never book text. */
export function spectrumOf(key) {
  const t = GENE_KEY_SPECTRUM[key];
  return t ? { shadow: t[0], gift: t[1], siddhi: t[2] } : null;
}

/** Credit that goes with every spectrum label or ring name that leaves (the engine's own line). */
export const GK_CREDIT = Object.freeze({ text: GENE_KEYS_LABELS_CREDIT, url: 'https://genekeys.com' });
/** The same credit, short enough for a prompt card or a compact MCP payload. */
export const GK_CREDIT_SHORT = 'Gene Keys labels © Richard Rudd · genekeys.com';

/** Engine key of a Human Design type name: 'Manifesting Generator' → 'manifestingGenerator'. */
export function typeKey(name) {
  return Object.keys(TYPES).find((k) => TYPES[k].name === name) ?? null;
}
/** Engine key of an authority name: 'Emotional Authority' → 'emotional'. */
export function authorityKey(name) {
  return Object.keys(AUTHORITIES).find((k) => AUTHORITIES[k].name === name) ?? null;
}

/**
 * Vimshottari periods in exact UT milliseconds: the active mahadasha, antardasha and
 * pratyantardasha at `targetUtMs`, and every change inside [startMs, endMs].
 */
export function periods(vedicChart, birthUtMs, targetUtMs, startMs, endMs) {
  return calculateVimshottariSubPeriods(vedicChart.positions.moon.nakshatra, birthUtMs, targetUtMs, startMs, endMs);
}

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const norm360 = (a) => ((a % 360) + 360) % 360;

/**
 * Deterministic geocentric tropical ecliptic longitude of (2060) Chiron at a UT instant.
 * Uses JPL Small-Body Database J2000 osculating elements with precession to date and
 * Earth's heliocentric position derived from `bodyLongitudeAtUtc('sun', utMs)`.
 * Clock-free and dependency-free (~0.5° accuracy across 1950–2050, capturing retrograde loops).
 */
export function chironLongitude(utMs) {
  const jd = utMs / 86400000 + 2440587.5;
  const a = 13.700;
  const e = 0.3812;
  const inc = 6.931 * DEG;
  const Omega = 209.383 * DEG;
  const omega = 339.566 * DEG;
  const Tp = 2450127.9; // 1996-02-14.4 UTC perihelion passage
  const n = 0.9856076686 / Math.pow(a, 1.5);
  const M = norm360(n * (jd - Tp)) * DEG;
  let E = M;
  for (let k = 0; k < 8; k++) {
    E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
  }
  const xv = a * (Math.cos(E) - e);
  const yv = a * Math.sqrt(1 - e * e) * Math.sin(E);
  const v = Math.atan2(yv, xv);
  const r = Math.hypot(xv, yv);
  const u = v + omega;
  const xh = r * (Math.cos(Omega) * Math.cos(u) - Math.sin(Omega) * Math.sin(u) * Math.cos(inc));
  const yh = r * (Math.sin(Omega) * Math.cos(u) + Math.cos(Omega) * Math.sin(u) * Math.cos(inc));
  const T = (jd - 2451545.0) / 36525.0;
  const prec = (1.396971 * T) * DEG;
  const lonH = Math.atan2(yh, xh) + prec;
  const rxy = Math.hypot(xh, yh);
  const xhD = rxy * Math.cos(lonH);
  const yhD = rxy * Math.sin(lonH);
  const sunGeo = bodyLongitudeAtUtc('sun', utMs, 'true') * DEG;
  const earthLon = sunGeo + Math.PI;
  const earthM = norm360(357.5291 + 0.98560028 * (jd - 2451545.0)) * DEG;
  const rEarth = 1.00014 - 0.01671 * Math.cos(earthM) - 0.00014 * Math.cos(2 * earthM);
  const xe = rEarth * Math.cos(earthLon);
  const ye = rEarth * Math.sin(earthLon);
  return norm360(Math.atan2(yhD - ye, xhD - xe) * RAD);
}

/** Tropical ecliptic longitude of a body at a UT instant (true node). */
export function skyLongitude(body, utMs) {
  if (body === 'chiron') return chironLongitude(utMs);
  return bodyLongitudeAtUtc(body, utMs, 'true');
}
export function gateOf(longitude) {
  return longitudeToGate(longitude);
}
export function lineOf(longitude) {
  return longitudeToLine(longitude);
}
/** Sidereal sign and nakshatra of a tropical longitude at a UT instant, for a named ayanamsa. */
export function siderealOf(tropicalLongitude, utMs, ayanamsa = 'lahiri') {
  const jd = utMs / 86400000 + 2440587.5;
  const offsetDeg = ayanamsaOffset(ayanamsa, jd);
  const lon = toFrame(tropicalLongitude, offsetDeg);
  const rashi = getRashi(lon);
  return { longitude: lon, offsetDeg, sign: rashi.name, westernName: rashi.westernName, signIndex: rashi.index, nakshatra: getNakshatra(lon).name };
}
export function ayanamsaLabel(id) {
  return AYANAMSAS[id]?.label ?? null;
}

/** Historical UTC offset (hours) of an IANA zone at a local wall time. Uses Intl only. */
export function utcOffsetFor(date, time, iana) {
  return resolveUtcOffset(date, time, iana);
}

/**
 * The label words the IP wall watches: they may leave only as labels, with GK_CREDIT,
 * never woven into prose. assert-neutral.js reads them from here.
 */
export function guardedLabels() {
  return {
    triads: Object.values(GENE_KEY_SPECTRUM).map((t) => [...t]),
    ringNames: Object.values(CODON_RING_LABELS)
  };
}
