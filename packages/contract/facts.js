// Natal facts for one person: every placement and structure fact of the five systems, computed at
// each birth-time sample and compared (the Fact shape is in README.md). Only allowlisted engine fields are copied:
// numbers, signs, gates, lines, centers, amino-acid ring ids. Engine display names,
// keynotes, themes and descriptions are dropped here and nowhere else.

import * as engine from './engine.js';
import { ids, seg } from './ids.js';
import { distanceToLineKm, KM_PER_DEG } from './places-distance.js';
import { compareSamples, OMISSION_RULES } from './uncertainty.js';

export const BODY_NAME = Object.freeze({
  sun: 'Sun', moon: 'Moon', mercury: 'Mercury', venus: 'Venus', mars: 'Mars', jupiter: 'Jupiter',
  saturn: 'Saturn', uranus: 'Uranus', neptune: 'Neptune', pluto: 'Pluto', chiron: 'Chiron', earth: 'Earth',
  northNode: 'North Node', southNode: 'South Node', rahu: 'Rahu', ketu: 'Ketu',
  ascendant: 'Ascendant', midheaven: 'Midheaven'
});
export const TROPICAL_BODIES = Object.freeze(['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto', 'northNode']);
export const HD_BODIES = Object.freeze(['sun', 'earth', 'moon', 'northNode', 'southNode', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto']);
export const VEDIC_BODIES = Object.freeze(['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'rahu', 'ketu']);
export const PLACES_BODIES = Object.freeze(['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto']);
export const HD_CENTERS = Object.freeze(['head', 'ajna', 'throat', 'g', 'heart', 'sacral', 'spleen', 'solar', 'root']);

/** The 11 Gene Keys positions and the Human Design activation each is read from. */
export const GK_SOURCES = Object.freeze({
  lifeWork: ['personality', 'sun'], evolution: ['personality', 'earth'],
  radiance: ['design', 'sun'], purpose: ['design', 'earth'],
  attraction: ['design', 'moon'], iq: ['personality', 'venus'], eq: ['personality', 'mars'], sq: ['design', 'venus'],
  vocation: ['design', 'mars'], culture: ['design', 'jupiter'], pearl: ['personality', 'jupiter']
});

/** Standard sphere names (Gene Keys chart terms). */
export const GK_SPHERE_NAMES = Object.freeze({
  lifeWork: "Life's Work", evolution: 'Evolution', radiance: 'Radiance', purpose: 'Purpose',
  attraction: 'Attraction', iq: 'IQ', eq: 'EQ', sq: 'SQ',
  vocation: 'Vocation', culture: 'Culture', pearl: 'Pearl'
});
/** The three sequences, in reading order. Vocation is also the Core of the Venus Sequence. */
export const GK_SEQUENCES = Object.freeze([
  Object.freeze({ id: 'activation', name: 'Activation Sequence', spheres: Object.freeze(['lifeWork', 'evolution', 'radiance', 'purpose']) }),
  Object.freeze({ id: 'venus', name: 'Venus Sequence', spheres: Object.freeze(['attraction', 'iq', 'eq', 'sq']) }),
  Object.freeze({ id: 'pearl', name: 'Pearl Sequence', spheres: Object.freeze(['vocation', 'culture', 'pearl']) })
]);
export const GK_SEQUENCE_OF = Object.freeze(Object.fromEntries(GK_SEQUENCES.flatMap((q) => q.spheres.map((sp) => [sp, q.name]))));
/** Sphere name by fact id ('natal.gk.life-work' → "Life's Work"), for facts whose value is withheld. */
export const GK_SPHERE_NAME_BY_ID = Object.freeze(Object.fromEntries(Object.entries(GK_SPHERE_NAMES).map(([sp, name]) => [ids.natal('gk', sp), name])));

const r2 = (n) => Math.round(n * 100) / 100;
const cap = (s) => s[0].toUpperCase() + s.slice(1);

const VEDIC_RASHI_NAMES = Object.freeze([
  'Mesha', 'Vrishabha', 'Mithuna', 'Karka', 'Simha', 'Kanya',
  'Tula', 'Vrishchika', 'Dhanu', 'Makara', 'Kumbha', 'Meena'
]);
const VEDIC_WESTERN_NAMES = Object.freeze([
  'Aries', 'Taurus', 'Gemini', 'Cancer', 'Leo', 'Virgo',
  'Libra', 'Scorpio', 'Sagittarius', 'Capricorn', 'Aquarius', 'Pisces'
]);
// Parashara element start signs: Fire->Mesha(0), Earth->Makara(9), Air->Tula(6), Water->Karka(3)
const NAVAMSHA_START = Object.freeze([0, 9, 6, 3]);

function navamshaOfLon(siderealLon) {
  if (!Number.isFinite(siderealLon)) return null;
  const norm = ((siderealLon % 360) + 360) % 360;
  const rashiIdx = Math.floor(norm / 30);
  const degInSign = norm - rashiIdx * 30;
  const padaIdx = Math.min(8, Math.floor((degInSign * 9) / 30));
  const d9Idx = (NAVAMSHA_START[rashiIdx % 4] + padaIdx) % 12;
  return {
    rashiIdx,
    d9Idx,
    sign: VEDIC_RASHI_NAMES[d9Idx],
    westernName: VEDIC_WESTERN_NAMES[d9Idx],
    pada: padaIdx + 1,
    vargottama: rashiIdx === d9Idx
  };
}

/**
 * Attach Parashara Navamsha (D9) placements and independent D9 birth-time uncertainty onto
 * `natal.vedic.*` facts without altering D1 sensitivity counts or fact count.
 */
function attachVedicNavamsha(vedicFactList, charts, plan, person, flags) {
  if (!vedicFactList.length || !charts.length) return;
  const byId = new Map(vedicFactList.map((f) => [f.id, f]));
  const nomIdx = plan.nominal;
  const certainty = person.time.certainty;

  // Compute D9 Lagna across every birth-time sample independently of D1 Lagna.
  let d9LagnaValid = false;
  let d9LagnaIdx = -1;
  let d9LagnaTs = false;
  const ascSamples = flags.angles
    ? charts.map((c) => (c.vedic.positions.ascendant ? navamshaOfLon(c.vedic.positions.ascendant.longitude) : null))
    : [];
  const ascFact = byId.get(ids.natal('vedic', 'ascendant'));

  if (ascFact && nomIdx != null && ascSamples[nomIdx]) {
    const ascSigns = [...new Set(ascSamples.filter(Boolean).map((d) => d.sign))];
    if (certainty === 'approximate' && ascSigns.length >= 3) {
      ascFact.d9Uncertainty = {
        sensitivity: 'omitted',
        reason: `D9 Lagna has ${ascSigns.length} candidates inside the birth-time window`,
        alternatives: ascSigns
      };
    } else {
      const nomAsc = ascSamples[nomIdx];
      d9LagnaValid = true;
      d9LagnaIdx = nomAsc.d9Idx;
      d9LagnaTs = ascSigns.length > 1;
      if (ascFact.value && typeof ascFact.value === 'object') {
        ascFact.value = {
          ...ascFact.value,
          navamsha: {
            sign: nomAsc.sign,
            westernName: nomAsc.westernName,
            pada: nomAsc.pada,
            house: 1,
            vargottama: nomAsc.vargottama
          }
        };
      }
      if (d9LagnaTs) {
        ascFact.d9Uncertainty = {
          sensitivity: 'timeSensitive',
          alternatives: ascSigns.filter((s) => s !== nomAsc.sign)
        };
      }
    }
  }

  for (const body of VEDIC_BODIES) {
    const fact = byId.get(ids.natal('vedic', body));
    if (!fact) continue;
    const samples = charts.map((c) => navamshaOfLon(c.vedic.positions[body]?.longitude));
    const valid = samples.filter(Boolean);
    if (!valid.length) continue;
    const signs = [...new Set(valid.map((d) => d.sign))];
    const padas = [...new Set(valid.map((d) => d.pada))];

    if (nomIdx == null) {
      // Unknown birth time: never assume noon, never emit D9 house.
      if (signs.length === 1) {
        const d0 = valid[0];
        const nav = {
          sign: d0.sign,
          westernName: d0.westernName,
          ...(padas.length === 1 ? { pada: d0.pada } : {}),
          vargottama: d0.vargottama
        };
        if (fact.value && typeof fact.value === 'object') {
          fact.value = { ...fact.value, navamsha: nav };
        } else {
          fact.d9Uncertainty = { sensitivity: 'invariant', navamsha: nav };
        }
      } else {
        fact.d9Uncertainty = { sensitivity: 'timeSensitive', alternatives: signs };
      }
      continue;
    }

    const nom = samples[nomIdx];
    if (!nom) continue;
    const house = d9LagnaValid ? ((nom.d9Idx - d9LagnaIdx + 12) % 12) + 1 : null;
    const nav = {
      sign: nom.sign,
      westernName: nom.westernName,
      pada: nom.pada,
      ...(house != null ? { house } : {}),
      vargottama: nom.vargottama
    };
    if (fact.value && typeof fact.value === 'object') {
      fact.value = { ...fact.value, navamsha: nav };
    }
    const signChanged = signs.length > 1;
    let houseChanged = false;
    if (d9LagnaValid) {
      const houses = new Set();
      for (let i = 0; i < samples.length; i++) {
        if (samples[i] && ascSamples[i]) {
          houses.add(((samples[i].d9Idx - ascSamples[i].d9Idx + 12) % 12) + 1);
        }
      }
      houseChanged = houses.size > 1;
    }
    if (signChanged || houseChanged) {
      fact.d9Uncertainty = {
        sensitivity: 'timeSensitive',
        signChanged,
        houseChanged,
        alternatives: signChanged ? signs.filter((s) => s !== nom.sign) : []
      };
    }
  }
}

function tropicalPoint(astro, body) {
  if (body === 'sun') return astro.sun;
  if (body === 'moon') return astro.moon;
  if (body === 'northNode') return astro.nodes.north;
  return astro.planets[body];
}

/** Engine charts at one sample instant. */
function chartsAt(person, sample, houseSystem, compare) {
  const { utcOffset, lat, lon } = person;
  const hd = engine.humanDesign(sample.date, sample.hour, utcOffset);
  const charts = {
    hd,
    gk: engine.geneKeys(hd),
    astro: engine.tropical(sample.date, sample.hour, utcOffset, lat, lon, houseSystem),
    vedic: engine.vedic(sample.date, sample.hour, utcOffset, lat, lon)
  };
  if (compare) {
    charts.hdCompare = engine.humanDesign(sample.date, sample.hour, utcOffset, compare);
    charts.gkCompare = engine.geneKeys(charts.hdCompare);
  }
  return charts;
}

const HD_DEFINITION_KEY = Object.freeze({
  'Single Definition': 'single',
  'Split Definition': 'split',
  'Triple Split Definition': 'triple-split',
  'Quadruple Split Definition': 'quadruple-split',
  'No Definition': 'none'
});

function hdFacts(hd, flags, channelUnion, out) {
  const add = (id, label, shown, extra, detail, editorialId) =>
    out.push({ id, system: 'hd', label, shown, level: extra ? { ...shown, ...extra } : shown, value: extra || detail ? { ...shown, ...extra, ...detail } : shown, editorialId });
  const typeKey = engine.typeKey(hd.type.name);
  const authKey = engine.authorityKey(hd.authority.name);
  const defKey = HD_DEFINITION_KEY[hd.definition];
  add(ids.natal('hd', 'type'), 'Type', hd.type.name, null, null, typeKey && ids.natal('hd', 'type', typeKey));
  if (hd.type.strategy) add(ids.natal('hd', 'strategy'), 'Strategy', hd.type.strategy, null, null, typeKey && `hd.strategy.${seg(typeKey)}`);
  add(ids.natal('hd', 'authority'), 'Authority', hd.authority.name, null, null, authKey && ids.natal('hd', 'authority', authKey));
  add(ids.natal('hd', 'profile'), 'Profile', hd.profile.numbers, null, null, ids.natal('hd', 'profile', hd.profile.numbers));
  add(ids.natal('hd', 'definition'), 'Definition', hd.definition, null, null, defKey && `hd.definition.${defKey}`);
  add(ids.natal('hd', 'cross'), 'Incarnation cross gates', { angle: hd.incarnationCross.angle, gates: [...hd.incarnationCross.gates] });
  if (flags.variable) {
    const v = hd.variable;
    const part = (p) => ({ arrow: p.arrow, color: p.color, tone: p.tone });
    add(ids.natal('hd', 'variable'), 'Variable', {
      notation: v.notation, determination: part(v.determination), environment: part(v.environment),
      motivation: part(v.motivation), perspective: part(v.perspective)
    });
  }
  for (const side of ['personality', 'design']) {
    for (const body of HD_BODIES) {
      const g = hd.gates[side][body];
      const shown = flags.moonLine || body !== 'moon' ? { gate: g.gate, line: g.line } : { gate: g.gate };
      add(ids.natal('hd', side, body), `${cap(side)} ${BODY_NAME[body]}`, shown, { center: g.center }, { longitude: r2(g.longitude) }, ids.hexagram(g.gate));
    }
  }
  const defined = new Set(hd.centers.definedNames), open = new Set(hd.centers.openNames);
  for (const c of HD_CENTERS) {
    const centerEd = c === 'solar' ? 'solar-plexus' : c;
    const isDef = defined.has(c);
    add(ids.hdCenter(c), `${c === 'g' ? 'G' : cap(c)} center`, isDef ? 'defined' : open.has(c) ? 'open' : 'not defined', null, null, `hd.center.${centerEd}.${isDef ? 'defined' : 'undefined'}`);   // never the string 'undefined': too easy to mistake for a bug
  }
  const mine = new Set(hd.channels.map((c) => ids.hdChannel(c.gates[0], c.gates[1])));
  for (const ch of channelUnion) {
    const state = mine.has(ch.id) ? 'defined' : 'absent';
    const channelEd = state === 'defined' ? `hd.channel.${ch.gates[0]}-${ch.gates[1]}.natal` : undefined;
    add(ch.id, `Channel ${ch.gates[0]}-${ch.gates[1]}`, { state }, { gates: ch.gates, centers: ch.centers }, null, channelEd);
  }
}

function gkFacts(gk, flags, out) {
  for (const [sphere, [side, body]] of Object.entries(GK_SOURCES)) {
    const s = gk.spheres[sphere];
    const withLine = flags.moonLine || body !== 'moon';
    const shown = withLine ? { key: s.key, line: s.line } : { key: s.key };
    const extra = {
      ...(withLine ? { keyLine: s.keyLine } : {}),
      source: `${side}.${seg(body)}`,
      sphereName: GK_SPHERE_NAMES[sphere],
      sequence: GK_SEQUENCE_OF[sphere],
      spectrum: engine.spectrumOf(s.key),
      programmingPartner: s.programmingPartner,
      codonRing: { id: s.codonRing.id, name: engine.ringNameOf(s.codonRing.id), aminoAcid: s.codonRing.aminoAcid, gates: [...s.codonRing.gates] },
      url: s.url
    };
    out.push({
      id: ids.natal('gk', sphere), system: 'gk', label: `${cap(side)} ${BODY_NAME[body]}`,
      shown, level: { ...shown, ...extra }, value: { ...shown, ...extra }, editorialId: ids.hexagram(s.key)
    });
  }
}

function tropicalFacts(astro, flags, out) {
  for (const body of TROPICAL_BODIES) {
    const p = tropicalPoint(astro, body);
    const shown = { sign: p.sign.name };
    if (flags.houses && p.house != null) shown.house = p.house;
    const value = { ...shown, degree: r2(p.longitude % 30), longitude: r2(p.longitude) };
    if (typeof p.retrograde === 'boolean') value.retrograde = p.retrograde;
    out.push({
      id: ids.natal('tropical', body), system: 'tropical', label: BODY_NAME[body], shown, level: shown,
      value,
      editorialId: body === 'sun' || body === 'moon' ? ids.natal('tropical', body, p.sign.name) : `tropical.planet.${seg(body)}`
    });
  }
  if (flags.angles) {
    const asc = astro.rising, mc = astro.midheaven;
    out.push({
      id: ids.natal('tropical', 'ascendant'), system: 'tropical', label: 'Ascendant', shown: { sign: asc.sign.name }, level: { sign: asc.sign.name },
      value: { sign: asc.sign.name, degree: r2(asc.longitude % 30), longitude: r2(asc.longitude) },
      editorialId: ids.natal('tropical', 'ascendant', asc.sign.name)
    });
    out.push({
      id: ids.natal('tropical', 'midheaven'), system: 'tropical', label: 'Midheaven', shown: { sign: mc.sign.name }, level: { sign: mc.sign.name },
      value: { sign: mc.sign.name, degree: r2(mc.longitude % 30), longitude: r2(mc.longitude) },
      editorialId: `tropical.mc.${seg(mc.sign.name)}`
    });
  }
  if (flags.houses) {
    const shown = { system: astro.houses.system, signs: astro.houses.cusps.map((c) => c.sign) };
    out.push({
      id: ids.natal('tropical', 'houses'), system: 'tropical', label: 'Houses', shown, level: shown,
      value: { ...shown, cusps: astro.houses.cusps.map((c) => r2(c.longitude)) }
    });
  }
}

function vedicFacts(vedic, flags, out) {
  const lagnaIndex = vedic.positions.ascendant?.rashi.index ?? null;
  for (const body of VEDIC_BODIES) {
    const p = vedic.positions[body];
    const shown = { sign: p.rashi.name, nakshatra: p.nakshatra.name };
    if (flags.houses && lagnaIndex != null) shown.house = ((p.rashi.index - lagnaIndex + 12) % 12) + 1;
    const extra = { westernName: p.rashi.westernName, nakshatraLord: p.nakshatra.lord };
    out.push({
      id: ids.natal('vedic', body), system: 'vedic', label: BODY_NAME[body], shown, level: { ...shown, ...extra },
      value: { ...shown, ...extra, pada: p.nakshatra.pada, degree: r2(p.rashi.degreeInSign), longitude: r2(p.longitude) },
      editorialId: body === 'moon' ? ids.natal('vedic', 'moon', p.nakshatra.name) : `vedic.graha.${seg(body)}`
    });
  }
  if (flags.angles && vedic.positions.ascendant) {
    const a = vedic.positions.ascendant;
    const shown = { sign: a.rashi.name };
    out.push({
      id: ids.natal('vedic', 'ascendant'), system: 'vedic', label: 'Lagna (rising sign)', shown, level: { ...shown, westernName: a.rashi.westernName },
      value: { ...shown, westernName: a.rashi.westernName, degree: r2(a.rashi.degreeInSign), longitude: r2(a.longitude) },
      editorialId: `vedic.lagna.${seg(a.rashi.name)}`
    });
  }
}

const wrap180 = (d) => ((((d + 180) % 360) + 360) % 360) - 180;

function placesFacts(person, plan, reason) {
  if (reason) return { facts: [], geometry: null, frame: null };
  const call = (s) => engine.places(s.date, s.hour, person.utcOffset);
  const nominal = call(plan.natal[plan.nominal]);
  const band = person.time.certainty === 'approximate'
    ? { start: call(plan.natal[0]), end: call(plan.natal[plan.natal.length - 1]) }
    : null;
  const mcOf = (acg, body) => acg.lines.find((l) => l.planet === body && l.angle === 'MC').longitude;
  const facts = [];
  const lines = nominal.lines.filter((l) => PLACES_BODIES.includes(l.planet)).map((l) => ({
    planet: l.planet, angle: l.angle, longitude: l.longitude,
    geo: { id: ids.natal('places', l.planet, l.angle), type: l.type, points: l.points.map((p) => [r2(p.lat), r2(p.lon)]) }
  }));
  for (const line of lines) {
    const value = { type: line.geo.type };
    if (value.type === 'meridian') value.longitude = r2(line.longitude);
    // Measured on the published geometry with the shared helper, so the map, `check_places`,
    // Ask and exports all give one number. A curve with no points has no distance;
    // Infinity must never reach JSON.
    const km = distanceToLineKm({ value }, line.geo, person.lat, person.lon);
    if (Number.isFinite(km)) value.distanceDeg = r2(km / KM_PER_DEG);
    const fact = {
      id: ids.natal('places', line.planet, line.angle), layer: 'fact', system: 'places',
      label: `${BODY_NAME[line.planet]} ${line.angle} line`, value, sensitivity: 'invariant',
      editorialId: `places.${seg(line.planet)}`
    };
    if (band) {
      // Every line of a body slides east–west together as the birth time moves (about 1° per 4 minutes).
      const mid = mcOf(nominal, line.planet);
      fact.sensitivity = 'timeSensitive';
      fact.value.bandDeg = [r2(wrap180(mcOf(band.start, line.planet) - mid)), r2(wrap180(mcOf(band.end, line.planet) - mid))];
      fact.alternatives = [];
    }
    facts.push(fact);
  }
  const lineKey = (planet, angle) => `${seg(planet)}.${angle.toLowerCase()}`;
  const geometry = {
    lines: lines.map((l) => l.geo),
    crossings: nominal.parans.map((p) => ({ a: lineKey(p.planet1, p.angle1), b: lineKey(p.planet2, p.angle2), lat: r2(p.lat), lon: r2(p.lon) }))
  };
  return { facts, geometry, frame: nominal.meta.frame };
}

/**
 * Compute every natal fact for a person across the sample plan.
 * @returns {{
 *   facts: { hd: Fact[], gk: Fact[], tropical: Fact[], vedic: Fact[], places: Fact[] },
 *   compare: null | { frame: object, facts: { hd: Fact[], gk: Fact[] } },
 *   frames: object, omissions: Array, counts: object, geometry: object,
 *   charts: Array, nominalCharts: object|null, houseSystem: string|null, notes: string[]
 * }}
 */
export function computeNatal(person, plan, { houseSystem = 'whole-sign', compare = null } = {}) {
  const hasPlace = person.lat != null;
  const placeLabel = !hasPlace && typeof person.place === 'string' && person.place.trim() ? person.place.trim() : null;
  const charts = plan.natal.map((s) => chartsAt(person, s, houseSystem, compare));
  const nominalCharts = plan.nominal == null ? null : charts[plan.nominal];

  const risingSigns = hasPlace ? new Set(charts.map((c) => c.astro.rising.sign.name)) : new Set();
  const ctx = {
    certainty: person.time.certainty, hasPlace, placeLabel, windowMinutes: plan.interval.length,
    risingCandidates: risingSigns.size, risingInvariant: risingSigns.size === 1
  };
  const reasons = {
    angles: OMISSION_RULES.angles(ctx), houses: OMISSION_RULES.houses(ctx), variable: OMISSION_RULES.variable(ctx),
    moonLine: OMISSION_RULES.moonLine(ctx), places: OMISSION_RULES.places(ctx)
  };
  const flags = { angles: !reasons.angles, houses: !reasons.houses, variable: !reasons.variable, moonLine: !reasons.moonLine };

  const unionOf = (pick) => {
    const seen = new Map();
    for (const c of charts) {
      for (const ch of pick(c).channels) {
        const id = ids.hdChannel(ch.gates[0], ch.gates[1]);
        if (!seen.has(id)) seen.set(id, { id, gates: [...ch.gates].sort((a, b) => a - b), centers: [...ch.centers] });
      }
    }
    return [...seen.values()].sort((a, b) => a.gates[0] - b.gates[0] || a.gates[1] - b.gates[1]);
  };

  const build = (rawPerSample) => {
    const order = [];
    const seen = new Set();
    const maps = rawPerSample.map((list) => new Map(list.map((f) => [f.id, f])));
    const first = plan.nominal == null ? 0 : plan.nominal;
    for (const list of [rawPerSample[first], ...rawPerSample]) {
      for (const f of list) if (!seen.has(f.id)) { seen.add(f.id); order.push(f.id); }
    }
    return order.map((id) => {
      const perSample = maps.map((m) => m.get(id) ?? null);
      const ref = perSample[first] ?? perSample.find(Boolean);
      const cmp = compareSamples(perSample, plan.nominal);
      const fact = { id, layer: 'fact', system: ref.system, label: ref.label, value: cmp.value, sensitivity: cmp.sensitivity };
      if (id === 'natal.hd.variable') {
        // Variable is computed for an exact time and always marked time-sensitive.
        fact.sensitivity = 'timeSensitive';
        fact.alternatives = cmp.alternatives ?? [];
      } else if (cmp.alternatives) {
        fact.alternatives = cmp.alternatives;
      }
      if (cmp.stable) fact.stable = cmp.stable;
      // An editorial id needs one settled value: an invariant fact, or the nominal sample's.
      const settled = cmp.sensitivity === 'invariant' ? ref : (plan.nominal == null ? null : perSample[plan.nominal]);
      if (settled?.editorialId) fact.editorialId = settled.editorialId;
      return fact;
    });
  };

  const channelUnion = unionOf((c) => c.hd);
  const raw = { hd: [], gk: [], tropical: [], vedic: [] };
  for (const c of charts) {
    const hd = [], gk = [], tropical = [], vedic = [];
    hdFacts(c.hd, flags, channelUnion, hd);
    gkFacts(c.gk, flags, gk);
    tropicalFacts(c.astro, flags, tropical);
    vedicFacts(c.vedic, flags, vedic);
    raw.hd.push(hd); raw.gk.push(gk); raw.tropical.push(tropical); raw.vedic.push(vedic);
  }
  const places = placesFacts(person, plan, reasons.places);
  const facts = { hd: build(raw.hd), gk: build(raw.gk), tropical: build(raw.tropical), vedic: build(raw.vedic), places: places.facts };
  attachVedicNavamsha(facts.vedic, charts, plan, person, flags);

  let compareOut = null;
  if (compare) {
    const union = unionOf((c) => c.hdCompare);
    const hdRaw = [], gkRaw = [];
    for (const c of charts) {
      const hd = [], gk = [];
      hdFacts(c.hdCompare, flags, union, hd);
      gkFacts(c.gkCompare, flags, gk);
      hdRaw.push(hd); gkRaw.push(gk);
    }
    compareOut = { frame: charts[0].hdCompare.meta.frame, facts: { hd: build(hdRaw), gk: build(gkRaw) } };
  }

  const omissions = [];
  if (reasons.angles) {
    omissions.push({
      what: 'Rising sign (Ascendant, Lagna) and Midheaven are', short: 'rising sign and Midheaven', reason: reasons.angles,
      ids: ['natal.tropical.ascendant', 'natal.tropical.midheaven', 'natal.vedic.ascendant']
    });
  }
  if (reasons.houses) omissions.push({ what: 'Houses are', short: 'houses', reason: reasons.houses, ids: ['natal.tropical.houses'] });
  if (reasons.variable) omissions.push({ what: 'Human Design Variable (color and tone) is', short: 'Human Design Variable', reason: reasons.variable, ids: ['natal.hd.variable'] });
  if (reasons.moonLine) omissions.push({ what: "The Moon's line (Human Design and Gene Keys) is", short: "the Moon's line", reason: reasons.moonLine, ids: [] });
  // `ids` may hold a prefix: 'natal.places' stands for all 40 lines. `count` is the number of facts.
  if (reasons.places) omissions.push({ what: 'Places lines are', short: 'Places lines', reason: reasons.places, ids: ['natal.places'], count: PLACES_BODIES.length * 4 });

  const counts = { invariant: 0, timeSensitive: 0 };
  for (const list of Object.values(facts)) for (const f of list) counts[f.sensitivity]++;

  const ref = nominalCharts ?? charts[0];
  const notes = [];
  const actualHouseSystem = hasPlace ? ref.astro.houses.system : null;
  if (hasPlace && actualHouseSystem !== houseSystem) {
    notes.push(`${cap(houseSystem)} houses cannot be computed at this latitude; ${actualHouseSystem} houses are used instead.`);
  }
  if (facts.places.length && person.time.certainty === 'exact') {
    notes.push('Places lines move about 1° of longitude for every 4 minutes of birth time.');
  }

  const geometry = {
    gk: nominalCharts ? {
      pathways: nominalCharts.gk.pathways.map((p) => ({ id: p.id, sequence: p.sequence, from: p.from, to: p.to, fromKey: p.fromKey, toKey: p.toKey, style: p.style, ...(p.via ? { via: p.via } : {}) })),
      spokes: nominalCharts.gk.spokes.map((p) => ({ sequence: p.sequence, from: p.from, to: p.to, fromKey: p.fromKey, toKey: p.toKey, style: p.style })),
      aliases: { ...nominalCharts.gk.aliases }
    } : null,
    tropical: nominalCharts ? {
      aspects: nominalCharts.astro.aspects
        .filter((a) => flags.angles || (a.planet1 !== 'ascendant' && a.planet2 !== 'ascendant' && a.planet1 !== 'midheaven' && a.planet2 !== 'midheaven'))
        .map((a) => ({
          a: seg(a.planet1), b: seg(a.planet2), aspect: a.aspect, orbDeg: a.orb,
          ...(typeof a.applying === 'boolean' ? { applying: a.applying } : {})
        }))
    } : null,
    places: places.geometry
  };

  return {
    facts, compare: compareOut, omissions, counts, geometry, charts, nominalCharts, notes, flags,
    houseSystem: actualHouseSystem,
    provenance: { ephemeris: ref.hd.meta.ephemeris, nodeType: ref.hd.meta.nodeType, designSolarArc: ref.hd.meta.designSolarArc },
    frames: {
      hd: ref.hd.meta.frame, gk: ref.gk.meta.frame, tropical: ref.astro.meta.frame, vedic: ref.vedic.meta.frame,
      places: places.frame ?? { zodiac: 'n/a', reason: 'angles are frame-independent' }
    }
  };
}
