// Deterministic Hellenistic Annual Profections (Whole Sign houses, traditional rulers).
// Pure, clock-free, DOM-free. Honestly returns null when the birth time is not narrow enough
// to pin the Ascendant sign.

export const ZODIAC_SIGNS = Object.freeze([
  'Aries', 'Taurus', 'Gemini', 'Cancer', 'Leo', 'Virgo',
  'Libra', 'Scorpio', 'Sagittarius', 'Capricorn', 'Aquarius', 'Pisces'
]);

export const TRADITIONAL_RULER = Object.freeze({
  Aries: 'Mars',
  Taurus: 'Venus',
  Gemini: 'Mercury',
  Cancer: 'Moon',
  Leo: 'Sun',
  Virgo: 'Mercury',
  Libra: 'Venus',
  Scorpio: 'Mars',
  Sagittarius: 'Jupiter',
  Capricorn: 'Saturn',
  Aquarius: 'Saturn',
  Pisces: 'Jupiter'
});

export const TRADITIONAL_RULER_SLUG = Object.freeze({
  Aries: 'mars',
  Taurus: 'venus',
  Gemini: 'mercury',
  Cancer: 'moon',
  Leo: 'sun',
  Virgo: 'mercury',
  Libra: 'venus',
  Scorpio: 'mars',
  Sagittarius: 'jupiter',
  Capricorn: 'saturn',
  Aquarius: 'saturn',
  Pisces: 'jupiter'
});

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseIso(str) {
  const m = ISO_RE.exec(String(str || ''));
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

function isLeapYear(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function daysInMonth(y, m) {
  if (m === 2) return isLeapYear(y) ? 29 : 28;
  return [4, 6, 9, 11].includes(m) ? 30 : 31;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function birthdayInYear(year, bm, bd) {
  const day = Math.min(bd, daysInMonth(year, bm));
  return `${String(year).padStart(4, '0')}-${pad2(bm)}-${pad2(day)}`;
}

/**
 * Extract the Whole Sign rising sign ONLY when birth time is narrow enough to pin it unambiguously.
 * Returns null when the Ascendant is omitted or spans multiple signs inside the birth-time window.
 */
export function extractPinnedRisingSign(tropicalFacts) {
  if (!Array.isArray(tropicalFacts)) return null;
  const asc = tropicalFacts.find((f) => f?.id === 'natal.tropical.ascendant');
  if (!asc) return null;
  const sign = asc.value?.sign || asc.stable?.sign || null;
  if (!sign || !ZODIAC_SIGNS.includes(sign)) return null;
  if (Array.isArray(asc.alternatives) && asc.alternatives.length) {
    const distinct = new Set([sign, ...asc.alternatives.map((a) => a?.sign).filter(Boolean)]);
    if (distinct.size > 1) return null;
  }
  return sign;
}

/**
 * Compute deterministic Hellenistic Annual Profection for `birthDate` on `asOf`.
 *
 * @param {object} opts
 * @param {string} opts.birthDate      YYYY-MM-DD
 * @param {string} opts.asOf           YYYY-MM-DD
 * @param {string|null} opts.risingSign Whole Sign rising sign (null -> omitted)
 * @param {Array} [opts.tropicalFacts]  Natal tropical facts array
 * @param {Array} [opts.aspects]        Natal tropical geometry aspects array
 * @returns {object|null}
 */
export function computeAnnualProfection({
  birthDate,
  asOf,
  risingSign,
  tropicalFacts = [],
  aspects = []
} = {}) {
  const b = parseIso(birthDate);
  const a = parseIso(asOf);
  if (!b || !a || !risingSign) return null;
  const risingIdx = ZODIAC_SIGNS.indexOf(risingSign);
  if (risingIdx < 0) return null;

  const thisYearBday = birthdayInYear(a.y, b.m, b.d);
  let age = a.y - b.y;
  if (asOf < thisYearBday) age -= 1;
  if (age < 0) return null;

  const startYear = b.y + age;
  const periodStart = birthdayInYear(startYear, b.m, b.d);
  const periodEnd = birthdayInYear(startYear + 1, b.m, b.d);

  const house = (age % 12) + 1;
  const sign = ZODIAC_SIGNS[(risingIdx + house - 1) % 12];
  const timeLord = TRADITIONAL_RULER[sign];
  const timeLordSlug = TRADITIONAL_RULER_SLUG[sign];

  const lordFact = Array.isArray(tropicalFacts)
    ? tropicalFacts.find((f) => f?.id === `natal.tropical.${timeLordSlug}`)
    : null;

  const natalSign = lordFact?.value?.sign ?? lordFact?.stable?.sign ?? null;
  const natalDegree = typeof lordFact?.value?.degree === 'number'
    ? Math.round(lordFact.value.degree * 100) / 100
    : null;
  // Always Whole Sign from the rising sign, whatever house system the chart was built
  // with: profections are a Whole Sign technique, and the card says so.
  let natalHouse = null;
  if (natalSign) {
    const signIdx = ZODIAC_SIGNS.indexOf(natalSign);
    if (signIdx >= 0) natalHouse = ((signIdx - risingIdx + 12) % 12) + 1;
  }

  const keyAspects = Array.isArray(aspects)
    ? aspects
        .filter((asp) => asp && (asp.a === timeLordSlug || asp.b === timeLordSlug))
        .sort((x, y) => (x.orbDeg ?? 99) - (y.orbDeg ?? 99))
        .slice(0, 4)
        .map((asp) => ({
          aspect: asp.aspect,
          with: asp.a === timeLordSlug ? asp.b : asp.a,
          orbDeg: typeof asp.orbDeg === 'number' ? Math.round(asp.orbDeg * 100) / 100 : null
        }))
    : [];

  return {
    age,
    house,
    sign,
    risingSign,
    timeLord,
    timeLordSlug,
    natalPlacement: {
      sign: natalSign,
      degree: natalDegree,
      house: natalHouse,
      aspects: keyAspects
    },
    periodStart,
    periodEnd
  };
}

/**
 * Convenience helper: build Annual Profection from a computed `natal` object (from computeNatal).
 */
export function profectionFromNatal(natal, birthDate, asOf) {
  if (!natal?.facts?.tropical || !birthDate || !asOf) return null;
  const risingSign = extractPinnedRisingSign(natal.facts.tropical);
  if (!risingSign) return null;
  return computeAnnualProfection({
    birthDate,
    asOf,
    risingSign,
    tropicalFacts: natal.facts.tropical,
    aspects: natal.geometry?.tropical?.aspects || []
  });
}
