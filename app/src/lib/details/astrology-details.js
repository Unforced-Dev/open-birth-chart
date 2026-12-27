/**
 * Western Astrology (Tropical) Detail Panel Renderer.
 *
 * Registers `registerDetailRenderer('tropical', renderAstrologyDetail)` on import.
 * Handles:
 *   - `planet:<slug>`   (sun..pluto, north-node, south-node, chiron)
 *   - `sign:<slug>`     (aries..pisces)
 *   - `house:<1..12>`   (whole-sign or placidus, honest when omitted/uncertain)
 *   - `aspect:<a-type-b>` (also accepts `<a|b|type>`)
 *   - `angle:<ascendant|midheaven>`
 *
 * Pure CSP-safe DOM builders (zero innerHTML, zero inline [style]).
 * Cold-load safe: zero eager corpus imports; passes editorialIds for async hydration.
 */

import { formatDegree } from '@natal/plates/wheel';
import { chironLongitude, utcOffsetFor } from '@natal/contract';
import { bodyLongitudeAtUtc } from 'natalengine/astronomy';
import { registerDetailRenderer } from '../detail-renderers.js';
import {
  dpSection, dpText, dpKeynote, dpCallout, dpFacts, dpChips, dpRow, dpLink, dpTags, dpBadge, threadSection
} from '../detail-panel.js';
import { el } from '../dom.js';
import { bodyWord, formatHouseSystem, titleCase } from '../human.js';

export const SIGN_ORDER = Object.freeze([
  'aries', 'taurus', 'gemini', 'cancer', 'leo', 'virgo',
  'libra', 'scorpio', 'sagittarius', 'capricorn', 'aquarius', 'pisces'
]);

export const SIGN_INFO = Object.freeze({
  aries: {
    name: 'Aries', glyph: '♈︎', element: 'Fire', modality: 'Cardinal',
    traditionalRuler: 'mars', modernRuler: null,
    keynote: 'Direct initiative, candor, and the spark that begins a cycle.',
    summary: 'Cardinal Fire initiates through movement and clarity. Planets in Aries prefer direct action over waiting for permission.'
  },
  taurus: {
    name: 'Taurus', glyph: '♉︎', element: 'Earth', modality: 'Fixed',
    traditionalRuler: 'venus', modernRuler: null,
    keynote: 'Steady craft, sensory grounding, and durable value.',
    summary: 'Fixed Earth builds what lasts. Planets in Taurus favor patient pacing, tangible results, and physical ease.'
  },
  gemini: {
    name: 'Gemini', glyph: '♊︎', element: 'Air', modality: 'Mutable',
    traditionalRuler: 'mercury', modernRuler: null,
    keynote: 'Curiosity, language, and quick connection between ideas.',
    summary: 'Mutable Air translates between worlds. Planets in Gemini learn by asking questions, comparing notes, and staying agile.'
  },
  cancer: {
    name: 'Cancer', glyph: '♋︎', element: 'Water', modality: 'Cardinal',
    traditionalRuler: 'moon', modernRuler: null,
    keynote: 'Belonging, emotional memory, and protective care.',
    summary: 'Cardinal Water initiates through feeling and shelter. Planets in Cancer respond strongly to safety, loyalty, and home.'
  },
  leo: {
    name: 'Leo', glyph: '♌︎', element: 'Fire', modality: 'Fixed',
    traditionalRuler: 'sun', modernRuler: null,
    keynote: 'Warmth, creative authority, and wholehearted expression.',
    summary: 'Fixed Fire sustains a steady flame. Planets in Leo seek honesty of heart, generous visibility, and work they can stand behind.'
  },
  virgo: {
    name: 'Virgo', glyph: '♍︎', element: 'Earth', modality: 'Mutable',
    traditionalRuler: 'mercury', modernRuler: null,
    keynote: 'Discernment, craft, and practical refinement.',
    summary: 'Mutable Earth notices what is slightly off and improves it. Planets in Virgo thrive on useful detail, skill, and steady service.'
  },
  libra: {
    name: 'Libra', glyph: '♎︎', element: 'Air', modality: 'Cardinal',
    traditionalRuler: 'venus', modernRuler: null,
    keynote: 'Proportion, reciprocity, and meeting another perspective.',
    summary: 'Cardinal Air initiates through dialogue and aesthetic balance. Planets in Libra weigh options carefully to find fair ground.'
  },
  scorpio: {
    name: 'Scorpio', glyph: '♏︎', element: 'Water', modality: 'Fixed',
    traditionalRuler: 'mars', modernRuler: 'pluto',
    keynote: 'Depth, resolve, and unblinking emotional honesty.',
    summary: 'Fixed Water holds intensity without flinching. Planets in Scorpio look beneath polite surfaces toward what is enduring and real.'
  },
  sagittarius: {
    name: 'Sagittarius', glyph: '♐︎', element: 'Fire', modality: 'Mutable',
    traditionalRuler: 'jupiter', modernRuler: null,
    keynote: 'Perspective, candor, and wide horizons.',
    summary: 'Mutable Fire reaches beyond familiar borders. Planets in Sagittarius search for coherent meaning, travel, and room to roam.'
  },
  capricorn: {
    name: 'Capricorn', glyph: '♑︎', element: 'Earth', modality: 'Cardinal',
    traditionalRuler: 'saturn', modernRuler: null,
    keynote: 'Structure, long-horizon mastery, and quiet endurance.',
    summary: 'Cardinal Earth builds institutions and climbs patiently. Planets in Capricorn value competence, clear boundaries, and earned trust.'
  },
  aquarius: {
    name: 'Aquarius', glyph: '♒︎', element: 'Air', modality: 'Fixed',
    traditionalRuler: 'saturn', modernRuler: 'uranus',
    keynote: 'Systems thinking, independence, and civic pattern recognition.',
    summary: 'Fixed Air steps back to inspect the whole system. Planets in Aquarius prize principled autonomy and unconventional solutions.'
  },
  pisces: {
    name: 'Pisces', glyph: '♓︎', element: 'Water', modality: 'Mutable',
    traditionalRuler: 'jupiter', modernRuler: 'neptune',
    keynote: 'Porosity, imagination, and quiet synthesis.',
    summary: 'Mutable Water dissolves rigid boundaries. Planets in Pisces work through empathy, symbol, music, and unhurried intuition.'
  }
});

export const PLANET_INFO = Object.freeze({
  sun: { name: 'Sun', glyph: '☉︎', role: 'Core vitality, conscious direction, and creative center.' },
  moon: { name: 'Moon', glyph: '☽︎', role: 'Emotional rhythm, instincts, bodily comfort, and habits of care.' },
  mercury: { name: 'Mercury', glyph: '☿︎', role: 'Thought, language, perception, and how you link details together.' },
  venus: { name: 'Venus', glyph: '♀︎', role: 'Attraction, aesthetic taste, relational warmth, and what you value.' },
  mars: { name: 'Mars', glyph: '♂︎', role: 'Drive, boundary-setting, courage, and how you cut through friction.' },
  jupiter: { name: 'Jupiter', glyph: '♃︎', role: 'Expansion, faith, mentorship, and where perspective widens.' },
  saturn: { name: 'Saturn', glyph: '♄︎', role: 'Structure, craft, accountability, and mastery built over time.' },
  uranus: { name: 'Uranus', glyph: '♅︎', role: 'Originality, sudden insight, and where you break stale patterns.' },
  neptune: { name: 'Neptune', glyph: '♆︎', role: 'Imagination, subtlety, longing, and dissolving hard edges.' },
  pluto: { name: 'Pluto', glyph: '♇︎', role: 'Deep renewal, power dynamics, and what endures beneath the surface.' },
  'north-node': { name: 'North Node', glyph: '☊︎', role: 'Unfamiliar growth edge — the lunar direction that stretches your range.' },
  'south-node': { name: 'South Node', glyph: '☋︎', role: 'Familiar instincts and automatic habits that come easily.' },
  chiron: { name: 'Chiron', glyph: '⚷', role: 'Tender point of vulnerability that matures into seasoned mentorship.' }
});

export const HOUSE_INFO = Object.freeze({
  1: { ordinal: '1st', type: 'Angular', domain: 'Self & Approach', summary: 'Physical presence, temperament, and how you meet a new room before saying a word.' },
  2: { ordinal: '2nd', type: 'Succedent', domain: 'Resources & Values', summary: 'Livelihood, material stability, portable skills, and what you consider worth keeping.' },
  3: { ordinal: '3rd', type: 'Cadent', domain: 'Mind & Daily Environment', summary: 'Everyday communication, siblings, neighborhood ties, reading, writing, and short journeys.' },
  4: { ordinal: '4th', type: 'Angular', domain: 'Home & Roots', summary: 'Private life, family heritage, living space, and the inner foundation you return to.' },
  5: { ordinal: '5th', type: 'Succedent', domain: 'Creation & Play', summary: 'Creative output, romance, children, delight, and the things you make for their own sake.' },
  6: { ordinal: '6th', type: 'Cadent', domain: 'Craft & Daily Rhythm', summary: 'Routines, work craft, physical maintenance, service, and solving recurring practical problems.' },
  7: { ordinal: '7th', type: 'Angular', domain: 'Partnership & Mirror', summary: 'One-to-one commitments, close collaborators, and what you meet through committed others.' },
  8: { ordinal: '8th', type: 'Succedent', domain: 'Shared Stakes & Depth', summary: 'Interdependence, shared finances, inheritance, vulnerability, and quiet psychological transitions.' },
  9: { ordinal: '9th', type: 'Cadent', domain: 'Horizon & Philosophy', summary: 'Long-distance travel, higher study, ethics, publishing, and the worldview that orients your choices.' },
  10: { ordinal: '10th', type: 'Angular', domain: 'Vocation & Public Role', summary: 'Visible contribution, reputation, career arc, and the responsibilities you carry in public.' },
  11: { ordinal: '11th', type: 'Succedent', domain: 'Allies & Future Aims', summary: 'Friendships, networks, shared causes, patronage, and long-range hopes.' },
  12: { ordinal: '12th', type: 'Cadent', domain: 'Retreat & Quiet Margins', summary: 'Rest, solitude, behind-the-scenes work, dreams, and what restores you away from scrutiny.' }
});

export const ASPECT_INFO = Object.freeze({
  conjunction: {
    name: 'Conjunction', glyph: '☌', angle: 0, quality: 'Focal',
    summary: 'Two bodies occupy the same degree band and act as a single fused impulse.'
  },
  sextile: {
    name: 'Sextile', glyph: '⚹', angle: 60, quality: 'Flowing',
    summary: 'A 60° cooperative angle between compatible elements — opens a door when you actively engage it.'
  },
  square: {
    name: 'Square', glyph: '□', angle: 90, quality: 'Dynamic',
    summary: 'A 90° right-angle tension between signs of the same modality — friction that demands tangible action.'
  },
  trine: {
    name: 'Trine', glyph: '△', angle: 120, quality: 'Flowing',
    summary: 'A 120° harmonic between signs of the same element — natural ease, coherence, and effortless flow.'
  },
  opposition: {
    name: 'Opposition', glyph: '☍', angle: 180, quality: 'Dynamic',
    summary: 'A 180° polarity across opposite signs — pulls between two poles until you learn to balance both.'
  }
});

// Classical essential dignities (+ modern rulers noted for outer planets)
const DIGNITY_TABLE = Object.freeze({
  sun: { domicile: ['leo'], exaltation: ['aries'], detriment: ['aquarius'], fall: ['libra'] },
  moon: { domicile: ['cancer'], exaltation: ['taurus'], detriment: ['capricorn'], fall: ['scorpio'] },
  mercury: { domicile: ['gemini', 'virgo'], exaltation: ['virgo'], detriment: ['sagittarius', 'pisces'], fall: ['pisces'] },
  venus: { domicile: ['taurus', 'libra'], exaltation: ['pisces'], detriment: ['scorpio', 'aries'], fall: ['virgo'] },
  mars: { domicile: ['aries', 'scorpio'], exaltation: ['capricorn'], detriment: ['libra', 'taurus'], fall: ['cancer'] },
  jupiter: { domicile: ['sagittarius', 'pisces'], exaltation: ['cancer'], detriment: ['gemini', 'virgo'], fall: ['capricorn'] },
  saturn: { domicile: ['capricorn', 'aquarius'], exaltation: ['libra'], detriment: ['cancer', 'leo'], fall: ['aries'] },
  uranus: { domicile: ['aquarius'], exaltation: [], detriment: ['leo'], fall: [] },
  neptune: { domicile: ['pisces'], exaltation: [], detriment: ['virgo'], fall: [] },
  pluto: { domicile: ['scorpio'], exaltation: [], detriment: ['taurus'], fall: [] }
});

export function essentialDignity(planetSlug, signSlug) {
  const row = DIGNITY_TABLE[planetSlug];
  const s = String(signSlug || '').toLowerCase();
  if (!row || !s) return null;
  if (row.domicile.includes(s)) return { status: 'Domicile', tone: 'defined', note: 'At home in its own sign — expresses with direct clarity.' };
  if (row.exaltation.includes(s)) return { status: 'Exaltation', tone: 'defined', note: 'Honored guest — elevated, crisp expression.' };
  if (row.detriment.includes(s)) return { status: 'Detriment', tone: '', note: 'Opposite its home sign — works resourcefully through contrast.' };
  if (row.fall.includes(s)) return { status: 'Fall', tone: '', note: 'Opposite its exaltation — asks for patience and grounded adaptation.' };
  return { status: 'Peregrine', tone: '', note: 'No major essential dignity here — guided closely by its sign ruler.' };
}

// ---------------------------------------------------------------------------
// Astronomical motion & aspect phase helpers (pure, wrap-safe, clock-free)
// ---------------------------------------------------------------------------

const ASPECT_ANGLE_MAP = Object.freeze({
  conjunction: 0,
  sextile: 60,
  square: 90,
  trine: 120,
  opposition: 180
});

const ASTRO_EPHEMERIS_BODY = Object.freeze({
  sun: 'sun',
  moon: 'moon',
  mercury: 'mercury',
  venus: 'venus',
  mars: 'mars',
  jupiter: 'jupiter',
  saturn: 'saturn',
  uranus: 'uranus',
  neptune: 'neptune',
  pluto: 'pluto',
  'north-node': 'northNode',
  'south-node': 'southNode',
  northnode: 'northNode',
  southnode: 'southNode'
});

/** Wrap-safe minimal angular separation in [0, 180] degrees: min(|d|, 360 - |d|). */
export function minimalArcDeg(lonA, lonB) {
  const d = Math.abs((((lonA - lonB) % 360) + 360) % 360);
  return Math.min(d, 360 - d);
}

/** Wrap-safe signed longitude delta in (-180, 180] degrees. */
export function wrapDeltaDeg(lonAfter, lonBefore) {
  let d = (((lonAfter - lonBefore) % 360) + 360) % 360;
  if (d > 180) d -= 360;
  return d;
}

/** Resolve nominal birth instant in UT milliseconds from a contract person object. */
export function nominalBirthUtMs(contractPerson) {
  if (!contractPerson?.date) return null;
  const [y, m, d] = String(contractPerson.date).split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return null;
  let timeStr = '12:00';
  if (contractPerson.time?.certainty === 'exact' && contractPerson.time.time) {
    timeStr = contractPerson.time.time;
  } else if (
    contractPerson.time?.certainty === 'approximate'
    && contractPerson.time.window?.start
    && contractPerson.time.window?.end
  ) {
    const [sh, sm] = contractPerson.time.window.start.split(':').map(Number);
    const [eh, em] = contractPerson.time.window.end.split(':').map(Number);
    const sMin = sh * 60 + sm;
    let eMin = eh * 60 + em;
    if (eMin <= sMin) eMin += 1440;
    const mid = Math.floor((sMin + eMin) / 2) % 1440;
    timeStr = `${String(Math.floor(mid / 60)).padStart(2, '0')}:${String(mid % 60).padStart(2, '0')}`;
  }
  const [hh, mm] = timeStr.split(':').map(Number);
  let offsetHrs = typeof contractPerson.utcOffset === 'number' && Number.isFinite(contractPerson.utcOffset)
    ? contractPerson.utcOffset
    : null;
  if (offsetHrs == null && contractPerson.iana) {
    try {
      const resolved = utcOffsetFor(contractPerson.date, timeStr, contractPerson.iana);
      if (typeof resolved === 'number' && Number.isFinite(resolved)) offsetHrs = resolved;
      else if (typeof resolved?.offset === 'number' && Number.isFinite(resolved.offset)) offsetHrs = resolved.offset;
    } catch {}
  }
  return Date.UTC(y, m - 1, d, hh || 0, mm || 0) - (offsetHrs ?? 0) * 3_600_000;
}

/** Ecliptic longitude of a tropical body slug at `utMs` (true lunar node; fixed natal angles). */
export function bodyLongitudeForSlug(slug, utMs, fixedLons = null) {
  const key = String(slug || '').trim().toLowerCase();
  if (key === 'ascendant' || key === 'midheaven') {
    const v = fixedLons?.get?.(key);
    return Number.isFinite(v) ? v : null;
  }
  if (!Number.isFinite(utMs)) return null;
  if (key === 'chiron') {
    try {
      const lon = chironLongitude(utMs);
      return Number.isFinite(lon) ? lon : null;
    } catch {
      return null;
    }
  }
  const body = ASTRO_EPHEMERIS_BODY[key];
  if (!body) return null;
  try {
    const lon = bodyLongitudeAtUtc(body, utMs, 'true');
    return Number.isFinite(lon) ? lon : null;
  } catch {
    return null;
  }
}

/**
 * Determine whether a body is moving retrograde at `utMs` using a centered
 * forward-minus-backward longitude delta (`t + 12h` vs `t - 12h`, wrap-safe).
 * Returns `null` for luminaries (`sun`, `moon`) and chart angles.
 */
export function isBodyRetrograde(slug, utMs, halfSpanMs = 43_200_000) {
  const key = String(slug || '').trim().toLowerCase();
  if (!Number.isFinite(utMs) || key === 'sun' || key === 'moon' || key === 'ascendant' || key === 'midheaven') {
    return null;
  }
  const lonBefore = bodyLongitudeForSlug(key, utMs - halfSpanMs);
  const lonAfter = bodyLongitudeForSlug(key, utMs + halfSpanMs);
  if (!Number.isFinite(lonBefore) || !Number.isFinite(lonAfter)) return null;
  return wrapDeltaDeg(lonAfter, lonBefore) < 0;
}

/**
 * Determine whether a major aspect is applying (`true`) or separating (`false`)
 * directly from real angular separation `sep(lonA(t + dt), lonB(t + dt))` vs
 * `sep(lonA(t), lonB(t))` with `dt = +3600_000` (1 hour forward) and wrap-safe
 * minimal arc `min(|d|, 360 - |d|)`.
 *
 * Angles (`ascendant`, `midheaven`) are held fixed at their natal longitude.
 * Returns `null` if neither body moves or inputs are unavailable.
 */
export function isAspectApplying(slugA, slugB, aspectType, utMs, { dtMs = 3_600_000, fixedLons = null } = {}) {
  const aKey = String(slugA || '').trim().toLowerCase();
  const bKey = String(slugB || '').trim().toLowerCase();
  const target = ASPECT_ANGLE_MAP[String(aspectType || '').trim().toLowerCase()];
  if (target == null || !Number.isFinite(utMs)) return null;
  const isAngle = (k) => k === 'ascendant' || k === 'midheaven';
  if (isAngle(aKey) && isAngle(bKey)) return null;
  const a0 = bodyLongitudeForSlug(aKey, utMs, fixedLons);
  const b0 = bodyLongitudeForSlug(bKey, utMs, fixedLons);
  const a1 = bodyLongitudeForSlug(aKey, utMs + dtMs, fixedLons);
  const b1 = bodyLongitudeForSlug(bKey, utMs + dtMs, fixedLons);
  if (![a0, b0, a1, b1].every(Number.isFinite)) return null;
  const orb0 = Math.abs(minimalArcDeg(a0, b0) - target);
  const orb1 = Math.abs(minimalArcDeg(a1, b1) - target);
  if (Math.abs(orb1 - orb0) < 1e-12) return null;
  return orb1 < orb0;
}

/**
 * Compute authoritative retrograde motion map (mercury..pluto, north-node,
 * south-node, chiron) and applying/separating aspect phase map for a chart.
 */
export function computeAstroMotionAndPhases(contractPerson, aspects = [], env = null) {
  const retrogradeMap = new Map();
  const aspectPhaseMap = new Map();
  const utMs = nominalBirthUtMs(contractPerson);
  if (!Number.isFinite(utMs)) return { retrogradeMap, aspectPhaseMap, birthUtMs: null };

  const motionSlugs = ['mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto', 'north-node'];
  for (const slug of motionSlugs) {
    const rx = isBodyRetrograde(slug, utMs);
    if (typeof rx === 'boolean') retrogradeMap.set(slug, rx);
  }
  if (retrogradeMap.has('north-node')) {
    retrogradeMap.set('south-node', retrogradeMap.get('north-node'));
  }
  const birthYear = Number(String(contractPerson?.date || '').slice(0, 4));
  if (birthYear >= 1950 && birthYear <= 2050) {
    const cRx = isBodyRetrograde('chiron', utMs);
    if (typeof cRx === 'boolean') retrogradeMap.set('chiron', cRx);
  }

  const fixedLons = new Map();
  for (const f of env?.data?.facts || []) {
    if (f.id === 'natal.tropical.ascendant' && Number.isFinite(f.value?.longitude)) {
      fixedLons.set('ascendant', f.value.longitude);
    } else if (f.id === 'natal.tropical.midheaven' && Number.isFinite(f.value?.longitude)) {
      fixedLons.set('midheaven', f.value.longitude);
    }
  }

  for (const asp of aspects || []) {
    const aSlug = normSlug(asp.a);
    const bSlug = normSlug(asp.b);
    const type = normSlug(asp.aspect);
    const applying = isAspectApplying(aSlug, bSlug, type, utMs, { fixedLons });
    if (typeof applying === 'boolean') {
      aspectPhaseMap.set(`${aSlug}|${bSlug}|${type}`, applying);
      aspectPhaseMap.set(`${bSlug}|${aSlug}|${type}`, applying);
    }
  }

  return { retrogradeMap, aspectPhaseMap, birthUtMs: utMs };
}

function normSlug(s) {
  return String(s || '').trim().toLowerCase().replace(/\s+/g, '-');
}

/** True when the chart's birth time is recorded as exact: a "time-sensitive" value then only sits near a boundary. */
const exactTime = (ctx) => ctx?.env?.uncertainty?.birthTime?.certainty === 'exact';
const NEAR = 'only if the recorded birth time were 15 minutes off';

function factIndex(env) {
  const list = env?.data?.facts || env?.data?.systems?.tropical || [];
  return new Map(list.map((f) => [f.id, f]));
}

function planetSens(fact) {
  if (!fact || fact.sensitivity !== 'timeSensitive') return { signTs: false, houseTs: false };
  const v = fact.value;
  const alts = fact.alternatives || [];
  if (!v) return { signTs: true, houseTs: true };
  if (!alts.length) {
    return {
      signTs: !fact.stable?.sign,
      houseTs: v.house != null && !fact.stable?.house
    };
  }
  const signVals = new Set([v.sign, ...alts.map((a) => a?.sign)].filter(Boolean));
  const houseVals = new Set([v.house, ...alts.map((a) => a?.house)].filter((h) => h != null));
  return { signTs: signVals.size > 1, houseTs: houseVals.size > 1 };
}

function resolvePlanetData(slug, byId, ctx) {
  const f = byId.get(`natal.tropical.${slug}`);
  if (f) {
    const sens = planetSens(f);
    return {
      slug,
      fact: f,
      sign: f.value?.sign || f.stable?.sign || null,
      degree: f.value?.degree ?? null,
      longitude: f.value?.longitude ?? null,
      house: f.value?.house ?? null,
      alternatives: f.alternatives || [],
      signTs: sens.signTs,
      houseTs: sens.houseTs
    };
  }
  if (slug === 'south-node') {
    if (ctx?.southNode) return { slug, ...ctx.southNode };
    const nn = byId.get('natal.tropical.north-node');
    if (nn?.value?.longitude != null) {
      const lon = (nn.value.longitude + 180) % 360;
      const signKey = SIGN_ORDER[Math.floor(lon / 30)];
      const houses = byId.get('natal.tropical.houses');
      let house = null;
      if (nn.value.house != null) house = ((nn.value.house + 5) % 12) + 1;
      else if (houses?.value?.signs?.length === 12) {
        house = houses.value.signs.indexOf(SIGN_INFO[signKey].name) + 1 || null;
      }
      const sens = planetSens(nn);
      return {
        slug,
        fact: null,
        sign: SIGN_INFO[signKey].name,
        degree: lon % 30,
        longitude: lon,
        house,
        alternatives: [],
        signTs: sens.signTs,
        houseTs: sens.houseTs
      };
    }
  }
  if (slug === 'chiron' && ctx?.chiron) {
    return { slug, ...ctx.chiron };
  }
  return null;
}

function allOccupants(byId, ctx) {
  const bodies = ['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto', 'north-node', 'south-node', 'chiron'];
  const out = [];
  for (const slug of bodies) {
    const p = resolvePlanetData(slug, byId, ctx);
    if (p && p.sign) out.push(p);
  }
  return out;
}

function aspectList(env) {
  return env?.data?.geometry?.aspects || [];
}

function parseAspectId(rawId) {
  const s = String(rawId || '').trim().toLowerCase();
  if (s.includes('|')) {
    const [a, b, type] = s.split('|');
    if (a && b && ASPECT_INFO[type]) return { a, b, type };
    if (a && ASPECT_INFO[b] && type) return { a, b: type, type: b };
  }
  const m = /^([a-z-]+)-(conjunction|opposition|square|trine|sextile)-([a-z-]+)$/.exec(s);
  if (m) return { a: m[1], b: m[3], type: m[2] };
  return null;
}

function lookupAspectPhase(a, b, type, ctx) {
  if (!ctx?.aspectPhaseMap) return null;
  const k1 = `${a}|${b}|${type}`;
  const k2 = `${b}|${a}|${type}`;
  if (ctx.aspectPhaseMap.has(k1)) return ctx.aspectPhaseMap.get(k1);
  if (ctx.aspectPhaseMap.has(k2)) return ctx.aspectPhaseMap.get(k2);
  return null;
}

function bodyDetailKind(slug) {
  return slug === 'ascendant' || slug === 'midheaven' ? 'angle' : 'planet';
}

function bodyDisplay(slug) {
  if (PLANET_INFO[slug]) return `${PLANET_INFO[slug].glyph} ${PLANET_INFO[slug].name}`;
  if (slug === 'ascendant') return 'Ascendant (AC)';
  if (slug === 'midheaven') return 'Midheaven (MC)';
  return bodyWord(slug);
}

function buildAspectRow(a, selfSlug, ctx) {
  const partner = a.a === selfSlug ? a.b : a.a;
  const aspMeta = ASPECT_INFO[a.aspect] || { name: titleCase(a.aspect), glyph: '·' };
  const fromMap = lookupAspectPhase(a.a, a.b, a.aspect, ctx);
  const applying = typeof fromMap === 'boolean' ? fromMap : (typeof a.applying === 'boolean' ? a.applying : null);
  const phaseTxt = typeof applying === 'boolean' ? (applying ? ' · Applying' : ' · Separating') : '';
  const aspectKey = `${a.a}-${a.aspect}-${a.b}`;
  return el('button', {
    type: 'button',
    className: 'dlink dp-aspect-row',
    dataset: { detail: `aspect:${aspectKey}`, aspectType: a.aspect }
  },
    el('span', { className: 'dp-aspect-main' },
      el('span', { className: `dp-aspect-dot asp-${a.aspect}`, 'aria-hidden': 'true' }),
      el('span', { className: 'dp-aspect-name' }, `${aspMeta.glyph} ${aspMeta.name}`),
      el('span', { className: 'dp-aspect-partner' }, bodyDisplay(partner))
    ),
    el('span', { className: 'dp-aspect-meta tabular' }, `${Number(a.orbDeg).toFixed(2)}°${phaseTxt}`)
  );
}

function renderPlanet(slug, byId, ctx) {
  const info = PLANET_INFO[slug];
  if (!info) return null;
  const data = resolvePlanetData(slug, byId, ctx);
  const housesFact = byId.get('natal.tropical.houses');
  const activeHouseSystem = formatHouseSystem(housesFact?.value?.system || ctx?.houseSystem || 'whole-sign');
  const signSlug = data?.sign ? normSlug(data.sign) : null;
  const signMeta = signSlug ? SIGN_INFO[signSlug] : null;
  const degStr = data?.degree != null
    ? (slug === 'chiron' ? `${Math.floor(((data.degree % 30) + 30) % 30)}°` : formatDegree(data.degree))
    : '';
  const dignity = signSlug ? essentialDignity(slug, signSlug) : null;
  const rx = ctx?.retrogradeMap?.has(slug) ? ctx.retrogradeMap.get(slug) : (data?.retrograde ?? null);

  const aspects = aspectList(ctx.env).filter((a) => a.a === slug || a.b === slug)
    .sort((x, y) => Number(x.orbDeg) - Number(y.orbDeg));

  const sections = [];

  // Badges: element/modality, essential dignity, motion
  const badges = [];
  if (signMeta) badges.push(dpBadge(`${signMeta.element} · ${signMeta.modality}`));
  if (dignity) badges.push(dpBadge(dignity.status, dignity.tone));
  if (rx === true) badges.push(dpBadge('℞ Retrograde'));
  else if (rx === false && slug !== 'sun' && slug !== 'moon') badges.push(dpBadge('Direct'));
  if (badges.length) sections.push(dpTags(...badges));

  sections.push(dpKeynote(info.role));

  // Honest uncertainty callout if sign or house varies
  if (data?.signTs || data?.houseTs) {
    const parts = [];
    if (data.signTs && data.alternatives?.length) {
      const altSigns = [...new Set(data.alternatives.map((a) => a?.sign).filter(Boolean))];
      if (altSigns.length) parts.push(exactTime(ctx)
        ? `Near a sign boundary: it would be ${altSigns.join(' or ')} ${NEAR}.`
        : `Sign could also be ${altSigns.join(' or ')} inside the birth-time window.`);
    }
    if (data.houseTs) {
      const altHouses = [...new Set((data.alternatives || []).map((a) => a?.house).filter((h) => h != null && h !== data.house))];
      parts.push(exactTime(ctx)
        ? (altHouses.length ? `Near a house boundary: it would be House ${altHouses.join(' or ')} ${NEAR}.` : `Near a house boundary: it would shift ${NEAR}.`)
        : altHouses.length
          ? `House shifts to House ${altHouses.join(' or ')} across the birth-time window.`
          : 'House placement shifts inside the birth-time window.');
    }
    if (parts.length) sections.push(dpCallout(parts.join(' '), { uncertain: true }));
  }

  // Core Facts grid
  const factItems = [];
  if (signMeta) {
    factItems.push({
      label: 'Sign',
      value: `${signMeta.glyph} ${signMeta.name}`,
      sub: degStr || null,
      detail: `sign:${signSlug}`
    });
  } else if (data?.alternatives?.length) {
    const altSigns = [...new Set(data.alternatives.map((a) => a?.sign).filter(Boolean))];
    factItems.push({ label: 'Sign', value: altSigns.join(' / ') || 'Varies by time' });
  }

  if (data?.house != null) {
    factItems.push({
      label: `House (${activeHouseSystem})`,
      value: `House ${data.house}`,
      sub: HOUSE_INFO[data.house]?.domain || null,
      detail: `house:${data.house}`
    });
  } else {
    factItems.push({ label: 'House', value: 'Needs birth time' });
  }

  if (signMeta) {
    const rulerSlug = signMeta.traditionalRuler;
    const rulerData = resolvePlanetData(rulerSlug, byId, ctx);
    const rulerSub = rulerData?.sign
      ? `in ${rulerData.sign}${rulerData.house ? ` · H${rulerData.house}` : ''}`
      : null;
    factItems.push({
      label: 'Sign Ruler',
      value: bodyDisplay(rulerSlug),
      sub: rulerSub,
      detail: `planet:${rulerSlug}`
    });
    if (signMeta.modernRuler) {
      const modSlug = signMeta.modernRuler;
      const modData = resolvePlanetData(modSlug, byId, ctx);
      factItems.push({
        label: 'Modern Ruler',
        value: bodyDisplay(modSlug),
        sub: modData?.sign ? `in ${modData.sign}` : null,
        detail: `planet:${modSlug}`
      });
    }
  }

  if (dignity) {
    factItems.push({ label: 'Essential Dignity', value: dignity.status });
  }
  sections.push(dpFacts(factItems));
  if (dignity) sections.push(dpText(dignity.note, 'dp-soft'));
  if (slug === 'chiron') {
    sections.push(dpText('Chiron is computed to ~0.5° precision (1950–2050) and shown in whole degrees.', 'dp-soft'));
  }

  // Active Aspects list (single clean interactive row per aspect with aspect-type dot + spelled-out phase)
  if (aspects.length) {
    const rows = aspects.map((a) => buildAspectRow(a, slug, ctx));
    sections.push(dpSection(`Active Aspects (${aspects.length})`, el('div', { className: 'dp-aspect-list' }, ...rows)));
  } else {
    const noAspectNote = ctx?.env?.uncertainty?.birthTime?.certainty === 'unknown'
      ? 'Aspects require exact planetary degrees, which are omitted when birth time is unknown.'
      : 'No major aspects within orb for this body.';
    sections.push(dpSection('Active Aspects', dpText(noAspectNote, 'dp-soft')));
  }

  sections.push(threadSection(ctx?.thread?.({ scope: 'tropical', kind: 'planet', id: slug })));

  const editorialIds = [];
  if ((slug === 'sun' || slug === 'moon') && signSlug && !data?.signTs) {
    editorialIds.push(`natal.tropical.${slug}.${signSlug}`);
  } else if (slug !== 'sun' && slug !== 'moon' && data?.fact?.editorialId) {
    // The planet primer belongs to the planet, whatever its sign.
    editorialIds.push(data.fact.editorialId);
  }

  return {
    label: 'Western Astrology · Planet',
    title: `${info.glyph} ${info.name}${signMeta ? ` in ${signMeta.name}` : ''}${degStr ? ` ${degStr}` : ''}`,
    pin: { kind: 'planet', id: slug },
    editorialIds,
    sections
  };
}

function renderSign(rawSlug, byId, ctx) {
  const slug = normSlug(rawSlug);
  const info = SIGN_INFO[slug];
  if (!info) return null;

  const housesFact = byId.get('natal.tropical.houses');
  const matchingHouses = [];
  if (housesFact?.value?.signs?.length === 12) {
    housesFact.value.signs.forEach((s, idx) => {
      if (normSlug(s) === slug) matchingHouses.push(idx + 1);
    });
  }

  const occupants = allOccupants(byId, ctx).filter((p) => normSlug(p.sign) === slug);
  const ascFact = byId.get('natal.tropical.ascendant');
  const mcFact = byId.get('natal.tropical.midheaven');
  const angleHits = [];
  if (ascFact?.value?.sign && normSlug(ascFact.value.sign) === slug) angleHits.push({ slug: 'ascendant', label: 'Ascendant (AC)', deg: ascFact.value.degree });
  if (mcFact?.value?.sign && normSlug(mcFact.value.sign) === slug) angleHits.push({ slug: 'midheaven', label: 'Midheaven (MC)', deg: mcFact.value.degree });

  const tradRuler = resolvePlanetData(info.traditionalRuler, byId, ctx);
  const modRuler = info.modernRuler ? resolvePlanetData(info.modernRuler, byId, ctx) : null;

  const factItems = [
    { label: 'Element', value: info.element },
    { label: 'Modality', value: info.modality },
    {
      label: info.modernRuler ? 'Traditional Ruler' : 'Ruler',
      value: bodyDisplay(info.traditionalRuler),
      sub: tradRuler?.sign ? `in ${tradRuler.sign}${tradRuler.house ? ` · H${tradRuler.house}` : ''}` : null,
      detail: `planet:${info.traditionalRuler}`
    }
  ];
  if (info.modernRuler) {
    factItems.push({
      label: 'Modern Ruler',
      value: bodyDisplay(info.modernRuler),
      sub: modRuler?.sign ? `in ${modRuler.sign}${modRuler.house ? ` · H${modRuler.house}` : ''}` : null,
      detail: `planet:${info.modernRuler}`
    });
  }
  if (matchingHouses.length === 1) {
    const h = matchingHouses[0];
    factItems.push({
      label: 'House Cusp',
      value: `House ${h}`,
      sub: HOUSE_INFO[h]?.domain || null,
      detail: `house:${h}`
    });
  } else if (matchingHouses.length > 1) {
    factItems.push({
      label: 'House Cusps',
      value: dpChips(...matchingHouses.map((h) => dpLink('house', String(h), `House ${h}`)))
    });
  } else if (!housesFact?.value?.signs?.length) {
    factItems.push({ label: 'House Cusp', value: 'Needs birth time' });
  } else {
    factItems.push({ label: 'House Cusp', value: 'Intercepted' });
  }

  const sections = [
    dpTags(dpBadge(`${info.element} · ${info.modality}`)),
    dpKeynote(info.keynote),
    dpText(info.summary),
    dpFacts(factItems)
  ];

  const chips = [
    ...occupants.map((p) => dpLink('planet', p.slug, bodyDisplay(p.slug), {
      sub: p.degree != null ? formatDegree(p.degree) : null,
      active: true
    })),
    ...angleHits.map((a) => dpLink('angle', a.slug, a.label, {
      sub: a.deg != null ? formatDegree(a.deg) : null,
      active: true
    }))
  ];
  sections.push(
    dpSection(
      `In Your Chart (${chips.length})`,
      chips.length
        ? dpChips(...chips)
        : dpText(`No natal planets occupy ${info.name} directly. Look to its ruler, ${PLANET_INFO[info.traditionalRuler].name}, to see how this sign speaks in your chart.`, 'dp-soft')
    )
  );

  return {
    label: `Zodiac Sign · ${info.element} · ${info.modality}`,
    title: `${info.glyph} ${info.name}`,
    pin: { kind: 'sign', id: slug },
    sections
  };
}

function renderHouse(rawId, byId, ctx) {
  const num = Number(rawId);
  if (!Number.isInteger(num) || num < 1 || num > 12) return null;
  const info = HOUSE_INFO[num];
  const housesFact = byId.get('natal.tropical.houses');
  const hasHouses = Boolean(housesFact?.value?.signs?.length === 12);
  const sysLabel = formatHouseSystem(housesFact?.value?.system || ctx?.houseSystem || 'whole-sign');
  const sections = [
    dpTags(dpBadge(info.type), dpBadge(sysLabel)),
    dpKeynote(info.domain),
    dpText(info.summary)
  ];

  if (!hasHouses) {
    const certainty = ctx?.env?.uncertainty?.birthTime?.certainty;
    const msg = certainty === 'unknown'
      ? 'Birth time is unknown, so house cusps cannot be calculated without assuming a time of day. Add an exact or narrow birth time to see which sign and planets govern this house.'
      : 'House cusps are omitted here because the rising sign changes across the birth-time window or no birth place was provided.';
    sections.push(dpCallout(msg, { uncertain: true }));
    return {
      label: `House ${num} · ${info.type}`,
      title: `${info.ordinal} House — ${info.domain}`,
      pin: { kind: 'house', id: String(num) },
      // The house note is about the house itself, so it reads without cusps too.
      editorialIds: [`tropical.house.${num}`],
      sections
    };
  }

  if (housesFact.sensitivity === 'timeSensitive') {
    const ascFact = byId.get('natal.tropical.ascendant');
    const ascAlts = (ascFact?.alternatives || []).map((a) => a?.sign).filter(Boolean);
    const note = exactTime(ctx)
      ? (ascAlts.length
        ? `The Ascendant sits near a sign boundary: ${NEAR}, it would be ${[...new Set(ascAlts)].join(' or ')} and the house cusps would move with it.`
        : `The house cusps sit near a boundary: they would move ${NEAR}.`)
      : ascAlts.length
        ? `House cusps are birth-time sensitive: within the uncertainty window, an Ascendant in ${[...new Set(ascAlts)].join(' or ')} shifts the house cusps.`
        : 'House cusps shift within the birth-time window.';
    sections.push(dpCallout(note, { uncertain: true }));
  }

  const cuspSign = housesFact.value.signs[num - 1];
  const cuspSignSlug = normSlug(cuspSign);
  const signMeta = SIGN_INFO[cuspSignSlug];
  const cuspLon = housesFact.value.cusps?.[num - 1];
  const cuspDeg = typeof cuspLon === 'number' ? formatDegree(((cuspLon % 30) + 30) % 30) : '0°00′';
  const rulerSlug = signMeta?.traditionalRuler;
  const rulerData = rulerSlug ? resolvePlanetData(rulerSlug, byId, ctx) : null;

  const factItems = [
    {
      label: `Cusp (${sysLabel})`,
      value: signMeta ? `${signMeta.glyph} ${signMeta.name}` : cuspSign,
      sub: cuspDeg,
      detail: `sign:${cuspSignSlug}`
    }
  ];
  if (rulerSlug) {
    factItems.push({
      label: 'House Ruler',
      value: bodyDisplay(rulerSlug),
      sub: rulerData?.sign ? `in ${rulerData.sign}${rulerData.house ? ` · H${rulerData.house}` : ''}` : null,
      detail: `planet:${rulerSlug}`
    });
  }
  if (signMeta?.modernRuler) {
    const modData = resolvePlanetData(signMeta.modernRuler, byId, ctx);
    factItems.push({
      label: 'Modern Ruler',
      value: bodyDisplay(signMeta.modernRuler),
      sub: modData?.sign ? `in ${modData.sign}${modData.house ? ` · H${modData.house}` : ''}` : null,
      detail: `planet:${signMeta.modernRuler}`
    });
  }
  sections.push(dpFacts(factItems));

  const occupants = allOccupants(byId, ctx).filter((p) => p.house === num);
  sections.push(
    dpSection(
      `Planets in House ${num} (${occupants.length})`,
      occupants.length
        ? dpChips(...occupants.map((p) => dpLink('planet', p.slug, bodyDisplay(p.slug), {
            sub: `${p.sign}${p.degree != null ? ` ${formatDegree(p.degree)}` : ''}`,
            active: true
          })))
        : dpText(`No natal planets sit in the ${info.ordinal} House. Its topics are carried by its ruler, ${rulerSlug ? PLANET_INFO[rulerSlug].name : 'the cusp ruler'}${rulerData?.house ? `, placed in House ${rulerData.house}` : ''}.`, 'dp-soft')
    )
  );

  return {
    label: `House ${num} · ${info.type}`,
    title: `${info.ordinal} House — ${info.domain}`,
    pin: { kind: 'house', id: String(num) },
    editorialIds: [`tropical.house.${num}`],
    sections
  };
}

function renderAspect(rawId, byId, ctx) {
  const parsed = parseAspectId(rawId);
  if (!parsed) return null;
  const { a, b, type } = parsed;
  const info = ASPECT_INFO[type];
  if (!info) return null;

  const match = aspectList(ctx.env).find((x) =>
    x.aspect === type && ((x.a === a && x.b === b) || (x.a === b && x.b === a))
  );
  const orbDeg = match?.orbDeg;
  const fromMap = lookupAspectPhase(a, b, type, ctx);
  const applying = typeof fromMap === 'boolean' ? fromMap : (typeof match?.applying === 'boolean' ? match.applying : null);
  const phaseLabel = typeof applying === 'boolean'
    ? (applying ? 'Applying (closing toward exact)' : 'Separating (moving past exact)')
    : '—';

  const badges = [
    dpBadge(`${info.angle}° ${info.quality}`),
    ...(typeof applying === 'boolean' ? [dpBadge(applying ? 'Applying' : 'Separating', applying ? 'defined' : '')] : [])
  ];

  const factItems = [
    { label: 'Exact Angle', value: `${info.angle}° (${info.name})` },
    { label: 'Orb', value: orbDeg != null ? `${Number(orbDeg).toFixed(2)}°` : '—', tabular: true },
    { label: 'Phase', value: phaseLabel },
    { label: 'Harmonic Quality', value: info.quality }
  ];

  const bodyChips = [a, b].map((slug) => {
    const f = byId.get(`natal.tropical.${slug}`);
    const sub = f?.value?.sign
      ? `${f.value.sign}${f.value.degree != null ? ` ${formatDegree(f.value.degree)}` : ''}`
      : null;
    return dpLink(bodyDetailKind(slug), slug, bodyDisplay(slug), { sub, active: true });
  });

  const signChips = [];
  const seenSigns = new Set();
  for (const slug of [a, b]) {
    const signName = byId.get(`natal.tropical.${slug}`)?.value?.sign;
    const sSlug = normSlug(signName);
    if (sSlug && SIGN_INFO[sSlug] && !seenSigns.has(sSlug)) {
      seenSigns.add(sSlug);
      signChips.push(dpLink('sign', sSlug, `${SIGN_INFO[sSlug].glyph} ${SIGN_INFO[sSlug].name}`));
    }
  }

  const sections = [
    dpTags(...badges),
    dpKeynote(info.summary),
    dpFacts(factItems),
    dpSection('Connected Bodies', dpChips(...bodyChips)),
    signChips.length ? dpSection('Signs Involved', dpChips(...signChips)) : null
  ].filter(Boolean);

  return {
    label: `Major Aspect · ${info.angle}°`,
    title: `${bodyDisplay(a)} ${info.glyph} ${bodyDisplay(b)}`,
    pin: { kind: 'aspect', id: `${a}-${type}-${b}`, bodies: [a, b] },
    sections
  };
}

function renderAngle(rawSlug, byId, ctx) {
  const slug = normSlug(rawSlug);
  if (slug !== 'ascendant' && slug !== 'midheaven') return null;
  const f = byId.get(`natal.tropical.${slug}`);
  const isAsc = slug === 'ascendant';
  const titleBase = isAsc ? 'Ascendant (Rising)' : 'Midheaven (MC)';
  const role = isAsc
    ? 'The eastern horizon at birth — sets the 1st House, chart orientation, and your immediate interface with the world.'
    : 'The meridian peak above the horizon — marks public visibility, vocation, and the highest arc of the chart.';

  if (!f?.value?.sign) {
    return {
      label: 'Chart Angle',
      title: `${titleBase} · Needs birth time`,
      pin: null,
      sections: [
        dpKeynote(role),
        dpCallout('Angles move roughly 1° every four minutes, so they are omitted when birth time or birth place is unknown.', { uncertain: true }),
        threadSection(ctx?.thread?.({ scope: 'tropical', kind: 'angle', id: slug }))
      ]
    };
  }

  const signSlug = normSlug(f.value.sign);
  const signMeta = SIGN_INFO[signSlug];
  const degStr = f.value.degree != null ? formatDegree(f.value.degree) : '';
  const rulerSlug = signMeta?.traditionalRuler;
  const rulerData = rulerSlug ? resolvePlanetData(rulerSlug, byId, ctx) : null;
  const sections = [dpKeynote(role)];

  if (f.sensitivity === 'timeSensitive') {
    const alts = [...new Set((f.alternatives || []).map((a) => a?.sign).filter((s) => s && s !== f.value.sign))];
    sections.push(dpCallout(
      exactTime(ctx)
        ? (alts.length
          ? `Near a sign boundary: the ${titleBase} would be ${alts.join(' or ')} ${NEAR}.`
          : `Near a boundary: the ${titleBase} would shift ${NEAR}.`)
        : alts.length
          ? `Birth-time sensitive: ${titleBase} could also fall in ${alts.join(' or ')} inside the birth-time window.`
          : `${titleBase} shifts within the birth-time window.`,
      { uncertain: true }
    ));
  }

  const factItems = [
    {
      label: 'Sign',
      value: signMeta ? `${signMeta.glyph} ${signMeta.name}` : f.value.sign,
      sub: degStr || null,
      detail: `sign:${signSlug}`
    },
    {
      label: isAsc ? 'Chart Ruler' : 'MC Ruler',
      value: rulerSlug ? bodyDisplay(rulerSlug) : '—',
      sub: rulerData?.sign ? `in ${rulerData.sign}${rulerData.house ? ` · H${rulerData.house}` : ''}` : null,
      detail: rulerSlug ? `planet:${rulerSlug}` : null
    },
    {
      label: 'Anchor House',
      value: isAsc ? 'House 1' : 'House 10',
      detail: isAsc ? 'house:1' : 'house:10'
    }
  ];
  sections.push(dpFacts(factItems));

  const aspects = aspectList(ctx.env).filter((a) => a.a === slug || a.b === slug);
  if (aspects.length) {
    sections.push(
      dpSection(
        `Aspects to ${isAsc ? 'AC' : 'MC'}`,
        el('div', { className: 'dp-aspect-list' }, ...aspects.map((a) => buildAspectRow(a, slug, ctx)))
      )
    );
  }

  sections.push(threadSection(ctx?.thread?.({ scope: 'tropical', kind: 'angle', id: slug })));

  // The Ascendant and Midheaven notes only when the sign holds across the birth-time window.
  const signHolds = f.sensitivity !== 'timeSensitive';
  return {
    label: 'Chart Angle',
    title: `${titleBase} · ${f.value.sign}${degStr ? ` ${degStr}` : ''}`,
    pin: { kind: 'angle', id: slug },
    editorialIds: !signHolds ? [] : isAsc ? [`natal.tropical.ascendant.${signSlug}`] : [f.editorialId].filter(Boolean),
    sections
  };
}

export function renderAstrologyDetail(kind, id, ctx) {
  if (!ctx?.env) return null;
  const byId = factIndex(ctx.env);
  if (kind === 'planet') return renderPlanet(normSlug(id), byId, ctx);
  if (kind === 'sign') return renderSign(id, byId, ctx);
  if (kind === 'house') return renderHouse(id, byId, ctx);
  if (kind === 'aspect') return renderAspect(id, byId, ctx);
  if (kind === 'angle') return renderAngle(id, byId, ctx);
  return null;
}

registerDetailRenderer('tropical', renderAstrologyDetail);
