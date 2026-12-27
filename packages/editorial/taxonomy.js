/**
 * Machine-readable manifest of all 626 required editorial entry IDs.
 * Pure, DOM-free module safe for Node, Cloudflare Workers, and browsers.
 *
 * Split into four slices. The names are only labels, shared with the folders in entries/:
 * - S2a (143): Transit chapters (129) + Life cycles & milestone returns (14) [all P0]
 * - S2b (113): Dasha (9) + Antardasha (9) + Natal (87) + System (5) + Quiet (3) [all P0]
 * - S2c (253): HD channels (36) + Bond HD (9) + Bond synastry (63) + Bond timing (3)
 *              + Neutral hexagrams (64) + Daily sky gates (64) [all P1] + Places (14) [P2]
 * - W10P (117): HD natal channels (36) + HD centers (18) + HD strategies (5) + HD definitions (5)
 *               + Vedic Lagna (12) + Tropical MC (12) + Tropical houses (12) [P1: 100]
 *               + Tropical planet primers (9) + Vedic graha primers (8) [P2: 17]
 * Total: 626 (P0: 256, P1: 339, P2: 31).
 */

export const SLOW_TRANSIT_BODIES = Object.freeze([
  'jupiter',
  'saturn',
  'uranus',
  'neptune',
  'pluto'
]);

export const TRANSIT_NATAL_POINTS = Object.freeze([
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

export const ASPECT_FAMILIES = Object.freeze(['conjunction', 'hard', 'soft']);

export const CYCLE_NAMES = Object.freeze([
  'jupiter.return',
  'saturn.return',
  'saturn.return-first',
  'saturn.return-second',
  'saturn.opposition',
  'saturn.square',
  'uranus.square',
  'uranus.opposition',
  'uranus.return',
  'neptune.square',
  'pluto.square',
  'chiron.return',
  'nodal.return',
  'nodal.reversal'
]);

export const DASHA_LORDS = Object.freeze([
  'ketu',
  'venus',
  'sun',
  'moon',
  'mars',
  'rahu',
  'jupiter',
  'saturn',
  'mercury'
]);

export const ZODIAC_SIGNS = Object.freeze([
  'aries',
  'taurus',
  'gemini',
  'cancer',
  'leo',
  'virgo',
  'libra',
  'scorpio',
  'sagittarius',
  'capricorn',
  'aquarius',
  'pisces'
]);

export const HD_TYPES = Object.freeze([
  'manifestor',
  'generator',
  'manifesting-generator',
  'projector',
  'reflector'
]);

export const HD_AUTHORITIES = Object.freeze([
  'emotional',
  'sacral',
  'splenic',
  'ego',
  'self',
  'mental',
  'lunar'
]);

export const HD_PROFILES = Object.freeze([
  '1-3',
  '1-4',
  '2-4',
  '2-5',
  '3-5',
  '3-6',
  '4-6',
  '4-1',
  '5-1',
  '5-2',
  '6-2',
  '6-3'
]);

export const VEDIC_NAKSHATRAS = Object.freeze([
  'ashwini',
  'bharani',
  'krittika',
  'rohini',
  'mrigashira',
  'ardra',
  'punarvasu',
  'pushya',
  'ashlesha',
  'magha',
  'purva-phalguni',
  'uttara-phalguni',
  'hasta',
  'chitra',
  'swati',
  'vishakha',
  'anuradha',
  'jyeshtha',
  'mula',
  'purva-ashadha',
  'uttara-ashadha',
  'shravana',
  'dhanishtha',
  'shatabhisha',
  'purva-bhadrapada',
  'uttara-bhadrapada',
  'revati'
]);

export const SYSTEM_PLATES = Object.freeze([
  'hd',
  'gk',
  'tropical',
  'vedic',
  'places'
]);

export const HD_CHANNELS = Object.freeze([
  '1-8',
  '2-14',
  '3-60',
  '4-63',
  '5-15',
  '6-59',
  '7-31',
  '9-52',
  '10-20',
  '10-34',
  '10-57',
  '11-56',
  '12-22',
  '13-33',
  '16-48',
  '17-62',
  '18-58',
  '19-49',
  '20-34',
  '20-57',
  '21-45',
  '23-43',
  '24-61',
  '25-51',
  '26-44',
  '27-50',
  '28-38',
  '29-46',
  '30-41',
  '32-54',
  '34-57',
  '35-36',
  '37-40',
  '39-55',
  '42-53',
  '47-64'
]);

export const BOND_HD_KEYS = Object.freeze([
  '9-0',
  '8-1',
  '7-2',
  '6-3',
  'open',
  'electromagnetic',
  'compromise',
  'dominance',
  'companionship'
]);

export const BOND_SYN_BODIES = Object.freeze([
  'sun',
  'moon',
  'mercury',
  'venus',
  'mars',
  'saturn'
]);

export const BOND_TIMING_STATES = Object.freeze([
  'both-active',
  'one-active',
  'both-quiet'
]);

export const PLACES_BODIES = Object.freeze([
  'sun',
  'moon',
  'mercury',
  'venus',
  'mars',
  'jupiter',
  'saturn',
  'uranus',
  'neptune',
  'pluto'
]);

export const PLACES_ANGLES = Object.freeze(['mc', 'ic', 'asc', 'dsc']);

export const HD_CENTER_IDS = Object.freeze([
  'head',
  'ajna',
  'throat',
  'g',
  'heart',
  'sacral',
  'solar-plexus',
  'spleen',
  'root'
]);

export const HD_DEFINITION_IDS = Object.freeze([
  'single',
  'split',
  'triple-split',
  'quadruple-split',
  'none'
]);

export const VEDIC_RASHIS = Object.freeze([
  'mesha',
  'vrishabha',
  'mithuna',
  'karka',
  'simha',
  'kanya',
  'tula',
  'vrishchika',
  'dhanu',
  'makara',
  'kumbha',
  'meena'
]);

export const TROPICAL_HOUSE_NUMBERS = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

export const TROPICAL_PLANET_PRIMERS = Object.freeze([
  'mercury',
  'venus',
  'mars',
  'jupiter',
  'saturn',
  'uranus',
  'neptune',
  'pluto',
  'north-node'
]);

export const VEDIC_GRAHA_PRIMERS = Object.freeze([
  'sun',
  'mercury',
  'venus',
  'mars',
  'jupiter',
  'saturn',
  'rahu',
  'ketu'
]);

export const EXEMPLAR_IDS = Object.freeze([
  'transit.saturn.hard.sun',
  'bond.hd.electromagnetic',
  'hexagram.23'
]);

function buildTaxonomy() {
  /** @type {Array<{ id: string, kind: string, family: string, slice: 's2a'|'s2b'|'s2c', priority: 'P0'|'P1'|'P2', tradition: string, recommendedFile: string }>} */
  const items = [];

  // S2a: Transit chapters (129, P0)
  for (const body of SLOW_TRANSIT_BODIES) {
    for (const point of TRANSIT_NATAL_POINTS) {
      // jupiter->jupiter and saturn->saturn belong to cycle.*
      if ((body === 'jupiter' && point === 'jupiter') || (body === 'saturn' && point === 'saturn')) {
        continue;
      }
      for (const family of ASPECT_FAMILIES) {
        items.push({
          id: `transit.${body}.${family}.${point}`,
          kind: 'transit',
          family: 'transit-chapters',
          slice: 's2a',
          priority: 'P0',
          tradition: 'western',
          recommendedFile: `entries/s2a/transit-${body}.json`
        });
      }
    }
  }

  // S2a: Life cycles & milestone returns (14, P0)
  for (const name of CYCLE_NAMES) {
    const isMilestoneAdd =
      name === 'saturn.return-first' ||
      name === 'saturn.return-second' ||
      name === 'chiron.return';
    items.push({
      id: `cycle.${name}`,
      kind: 'cycle',
      family: 'life-cycles',
      slice: 's2a',
      priority: 'P0',
      tradition: 'western',
      recommendedFile: isMilestoneAdd ? 'entries/s2a/milestone-returns.json' : 'entries/s2a/cycles.json'
    });
  }

  // S2b: Dasha periods (9, P0)
  for (const lord of DASHA_LORDS) {
    items.push({
      id: `dasha.${lord}`,
      kind: 'dasha',
      family: 'dasha-periods',
      slice: 's2b',
      priority: 'P0',
      tradition: 'vedic',
      recommendedFile: 'entries/s2b/dasha.json'
    });
  }

  // S2b: Antardasha sub-periods (9, P0)
  for (const lord of DASHA_LORDS) {
    items.push({
      id: `antardasha.${lord}`,
      kind: 'antardasha',
      family: 'antardasha-subperiods',
      slice: 's2b',
      priority: 'P0',
      tradition: 'vedic',
      recommendedFile: 'entries/s2b/antardasha.json'
    });
  }

  // S2b: Natal lead insights (87, P0)
  for (const sign of ZODIAC_SIGNS) {
    items.push({
      id: `natal.tropical.sun.${sign}`,
      kind: 'natal',
      family: 'natal-insights',
      slice: 's2b',
      priority: 'P0',
      tradition: 'western',
      recommendedFile: 'entries/s2b/natal-tropical-sun.json'
    });
  }
  for (const sign of ZODIAC_SIGNS) {
    items.push({
      id: `natal.tropical.moon.${sign}`,
      kind: 'natal',
      family: 'natal-insights',
      slice: 's2b',
      priority: 'P0',
      tradition: 'western',
      recommendedFile: 'entries/s2b/natal-tropical-moon.json'
    });
  }
  for (const sign of ZODIAC_SIGNS) {
    items.push({
      id: `natal.tropical.ascendant.${sign}`,
      kind: 'natal',
      family: 'natal-insights',
      slice: 's2b',
      priority: 'P0',
      tradition: 'western',
      recommendedFile: 'entries/s2b/natal-tropical-ascendant.json'
    });
  }
  for (const type of HD_TYPES) {
    items.push({
      id: `natal.hd.type.${type}`,
      kind: 'natal',
      family: 'natal-insights',
      slice: 's2b',
      priority: 'P0',
      tradition: 'human-design',
      recommendedFile: 'entries/s2b/natal-hd.json'
    });
  }
  for (const authority of HD_AUTHORITIES) {
    items.push({
      id: `natal.hd.authority.${authority}`,
      kind: 'natal',
      family: 'natal-insights',
      slice: 's2b',
      priority: 'P0',
      tradition: 'human-design',
      recommendedFile: 'entries/s2b/natal-hd.json'
    });
  }
  for (const profile of HD_PROFILES) {
    items.push({
      id: `natal.hd.profile.${profile}`,
      kind: 'natal',
      family: 'natal-insights',
      slice: 's2b',
      priority: 'P0',
      tradition: 'human-design',
      recommendedFile: 'entries/s2b/natal-hd.json'
    });
  }
  for (const nakshatra of VEDIC_NAKSHATRAS) {
    items.push({
      id: `natal.vedic.moon.${nakshatra}`,
      kind: 'natal',
      family: 'natal-insights',
      slice: 's2b',
      priority: 'P0',
      tradition: 'vedic',
      recommendedFile: 'entries/s2b/natal-vedic-nakshatras.json'
    });
  }

  // S2b: Plate primers (5, P0)
  for (const plate of SYSTEM_PLATES) {
    items.push({
      id: `system.${plate}`,
      kind: 'system',
      family: 'plate-primers',
      slice: 's2b',
      priority: 'P0',
      tradition: 'natal-own',
      recommendedFile: 'entries/s2b/system-primers.json'
    });
  }

  // S2b: Quiet Sky (3, P0)
  for (let n = 0; n < 3; n++) {
    items.push({
      id: `quiet.${n}`,
      kind: 'quiet',
      family: 'quiet-sky',
      slice: 's2b',
      priority: 'P0',
      tradition: 'natal-own',
      recommendedFile: 'entries/s2b/quiet-sky.json'
    });
  }

  // S2c: HD channels (36, P1)
  for (const pair of HD_CHANNELS) {
    items.push({
      id: `hd.channel.${pair}.em`,
      kind: 'hd-channel',
      family: 'hd-channels',
      slice: 's2c',
      priority: 'P1',
      tradition: 'human-design',
      recommendedFile: 'entries/s2c/hd-channels.json'
    });
  }

  // S2c: Bond structure (9, P1)
  for (const key of BOND_HD_KEYS) {
    items.push({
      id: `bond.hd.${key}`,
      kind: 'bond-hd',
      family: 'bond-structure',
      slice: 's2c',
      priority: 'P1',
      tradition: 'human-design',
      recommendedFile: 'entries/s2c/bond-hd.json'
    });
  }

  // S2c: Bond synastry (63, P1) — 21 unordered pairs including same-body × 3 families
  for (let i = 0; i < BOND_SYN_BODIES.length; i++) {
    for (let j = i; j < BOND_SYN_BODIES.length; j++) {
      const a = BOND_SYN_BODIES[i];
      const b = BOND_SYN_BODIES[j];
      for (const family of ASPECT_FAMILIES) {
        items.push({
          id: `bond.syn.${a}.${family}.${b}`,
          kind: 'bond-syn',
          family: 'bond-synastry',
          slice: 's2c',
          priority: 'P1',
          tradition: 'western',
          recommendedFile: 'entries/s2c/bond-synastry.json'
        });
      }
    }
  }

  // S2c: Relational timing (3, P1)
  for (const state of BOND_TIMING_STATES) {
    items.push({
      id: `bond.timing.${state}`,
      kind: 'bond-timing',
      family: 'relational-timing',
      slice: 's2c',
      priority: 'P1',
      tradition: 'natal-own',
      recommendedFile: 'entries/s2c/bond-timing.json'
    });
  }

  // S2c: Neutral hexagrams (64, P1)
  for (let n = 1; n <= 64; n++) {
    items.push({
      id: `hexagram.${n}`,
      kind: 'hexagram',
      family: 'neutral-hexagrams',
      slice: 's2c',
      priority: 'P1',
      tradition: 'i-ching',
      recommendedFile: 'entries/s2c/hexagrams.json'
    });
  }

  // S2c: Daily sky gate micro-notes (64, P1)
  for (let n = 1; n <= 64; n++) {
    items.push({
      id: `daily.gate.${n}`,
      kind: 'daily-gate',
      family: 'daily-sky-gates',
      slice: 's2c',
      priority: 'P1',
      tradition: 'human-design',
      recommendedFile: 'entries/s2c/daily-gates.json'
    });
  }

  // S2c: Places (14, P2) — 10 bodies + 4 angles
  for (const body of PLACES_BODIES) {
    items.push({
      id: `places.${body}`,
      kind: 'places',
      family: 'places',
      slice: 's2c',
      priority: 'P2',
      tradition: 'western',
      recommendedFile: 'entries/s2c/places.json'
    });
  }
  for (const angle of PLACES_ANGLES) {
    items.push({
      id: `places.angle.${angle}`,
      kind: 'places',
      family: 'places',
      slice: 's2c',
      priority: 'P2',
      tradition: 'western',
      recommendedFile: 'entries/s2c/places.json'
    });
  }

  // W10P: Natal-framed HD channels (36, P1)
  for (const pair of HD_CHANNELS) {
    items.push({
      id: `hd.channel.${pair}.natal`,
      kind: 'hd-channel',
      family: 'hd-channels-natal',
      slice: 'w10p',
      priority: 'P1',
      tradition: 'human-design',
      recommendedFile: 'entries/w10p/hd-channels-natal.json'
    });
  }

  // W10P: HD centers (18, P1)
  for (const center of HD_CENTER_IDS) {
    for (const state of ['defined', 'undefined']) {
      items.push({
        id: `hd.center.${center}.${state}`,
        kind: 'natal',
        family: 'hd-centers',
        slice: 'w10p',
        priority: 'P1',
        tradition: 'human-design',
        recommendedFile: 'entries/w10p/hd-centers.json'
      });
    }
  }

  // W10P: HD strategies (5, P1)
  for (const type of HD_TYPES) {
    items.push({
      id: `hd.strategy.${type}`,
      kind: 'natal',
      family: 'hd-strategies',
      slice: 'w10p',
      priority: 'P1',
      tradition: 'human-design',
      recommendedFile: 'entries/w10p/hd-strategy-definition.json'
    });
  }

  // W10P: HD definitions (5, P1)
  for (const def of HD_DEFINITION_IDS) {
    items.push({
      id: `hd.definition.${def}`,
      kind: 'natal',
      family: 'hd-definitions',
      slice: 'w10p',
      priority: 'P1',
      tradition: 'human-design',
      recommendedFile: 'entries/w10p/hd-strategy-definition.json'
    });
  }

  // W10P: Vedic Lagna rashis (12, P1)
  for (const rashi of VEDIC_RASHIS) {
    items.push({
      id: `vedic.lagna.${rashi}`,
      kind: 'natal',
      family: 'vedic-lagna',
      slice: 'w10p',
      priority: 'P1',
      tradition: 'vedic',
      recommendedFile: 'entries/w10p/vedic-lagna.json'
    });
  }

  // W10P: Tropical Midheaven signs (12, P1)
  for (const sign of ZODIAC_SIGNS) {
    items.push({
      id: `tropical.mc.${sign}`,
      kind: 'natal',
      family: 'tropical-mc',
      slice: 'w10p',
      priority: 'P1',
      tradition: 'western',
      recommendedFile: 'entries/w10p/tropical-mc-houses.json'
    });
  }

  // W10P: Tropical Houses (12, P1)
  // Intentionally not wired directly to `natal.tropical.houses`, which is a single aggregate
  // fact holding all 12 cusps together. Individual house references resolve via `lookup_reference`
  // using canonical `tropical.house.1`..`tropical.house.12` IDs.
  for (const num of TROPICAL_HOUSE_NUMBERS) {
    items.push({
      id: `tropical.house.${num}`,
      kind: 'natal',
      family: 'tropical-houses',
      slice: 'w10p',
      priority: 'P1',
      tradition: 'western',
      recommendedFile: 'entries/w10p/tropical-mc-houses.json'
    });
  }

  // W10P: Tropical planet primers (9, P2)
  for (const body of TROPICAL_PLANET_PRIMERS) {
    items.push({
      id: `tropical.planet.${body}`,
      kind: 'natal',
      family: 'tropical-planet-primers',
      slice: 'w10p',
      priority: 'P2',
      tradition: 'western',
      recommendedFile: 'entries/w10p/planet-graha-primers.json'
    });
  }

  // W10P: Vedic graha primers (8, P2)
  for (const body of VEDIC_GRAHA_PRIMERS) {
    items.push({
      id: `vedic.graha.${body}`,
      kind: 'natal',
      family: 'vedic-graha-primers',
      slice: 'w10p',
      priority: 'P2',
      tradition: 'vedic',
      recommendedFile: 'entries/w10p/planet-graha-primers.json'
    });
  }

  // The three reference exemplars live in entries/exemplars/. Other files must not redefine
  // these ids, or the build fails with BUILD_DUPLICATE_ID.
  for (const item of items) {
    if (EXEMPLAR_IDS.includes(item.id)) item.recommendedFile = `entries/exemplars/${item.id}.json`;
  }

  return Object.freeze(items.map((item) => Object.freeze(item)));
}

export const TAXONOMY = buildTaxonomy();

export const TAXONOMY_BY_ID = Object.freeze(
  Object.fromEntries(TAXONOMY.map((item) => [item.id, item]))
);

export const FAMILIES = Object.freeze([
  { id: 'transit-chapters', label: 'Transit chapters', slice: 's2a', priority: 'P0', expected: 129 },
  { id: 'life-cycles', label: 'Life cycles', slice: 's2a', priority: 'P0', expected: 14 },
  { id: 'dasha-periods', label: 'Dasha periods', slice: 's2b', priority: 'P0', expected: 9 },
  { id: 'antardasha-subperiods', label: 'Dasha sub-periods', slice: 's2b', priority: 'P0', expected: 9 },
  { id: 'natal-insights', label: 'Natal lead insights', slice: 's2b', priority: 'P0', expected: 87 },
  { id: 'plate-primers', label: 'Plate primers', slice: 's2b', priority: 'P0', expected: 5 },
  { id: 'quiet-sky', label: 'Quiet Sky', slice: 's2b', priority: 'P0', expected: 3 },
  { id: 'hd-channels', label: 'HD channels', slice: 's2c', priority: 'P1', expected: 36 },
  { id: 'bond-structure', label: 'Bond structure', slice: 's2c', priority: 'P1', expected: 9 },
  { id: 'bond-synastry', label: 'Bond synastry', slice: 's2c', priority: 'P1', expected: 63 },
  { id: 'relational-timing', label: 'Relational timing', slice: 's2c', priority: 'P1', expected: 3 },
  { id: 'neutral-hexagrams', label: 'Neutral hexagrams', slice: 's2c', priority: 'P1', expected: 64 },
  { id: 'daily-sky-gates', label: 'Daily sky gates', slice: 's2c', priority: 'P1', expected: 64 },
  { id: 'places', label: 'Places', slice: 's2c', priority: 'P2', expected: 14 },
  { id: 'hd-channels-natal', label: 'HD natal channels', slice: 'w10p', priority: 'P1', expected: 36 },
  { id: 'hd-centers', label: 'HD centers', slice: 'w10p', priority: 'P1', expected: 18 },
  { id: 'hd-strategies', label: 'HD strategies', slice: 'w10p', priority: 'P1', expected: 5 },
  { id: 'hd-definitions', label: 'HD definitions', slice: 'w10p', priority: 'P1', expected: 5 },
  { id: 'vedic-lagna', label: 'Vedic Lagna', slice: 'w10p', priority: 'P1', expected: 12 },
  { id: 'tropical-mc', label: 'Tropical Midheaven', slice: 'w10p', priority: 'P1', expected: 12 },
  { id: 'tropical-houses', label: 'Tropical houses', slice: 'w10p', priority: 'P1', expected: 12 },
  { id: 'tropical-planet-primers', label: 'Tropical planet primers', slice: 'w10p', priority: 'P2', expected: 9 },
  { id: 'vedic-graha-primers', label: 'Vedic graha primers', slice: 'w10p', priority: 'P2', expected: 8 }
]);

export const SLICES = Object.freeze({
  s2a: Object.freeze(TAXONOMY.filter((i) => i.slice === 's2a').map((i) => i.id)),
  s2b: Object.freeze(TAXONOMY.filter((i) => i.slice === 's2b').map((i) => i.id)),
  s2c: Object.freeze(TAXONOMY.filter((i) => i.slice === 's2c').map((i) => i.id)),
  w10p: Object.freeze(TAXONOMY.filter((i) => i.slice === 'w10p').map((i) => i.id))
});

export const TAXONOMY_COUNTS = Object.freeze({
  total: TAXONOMY.length,
  bySlice: Object.freeze({
    s2a: SLICES.s2a.length,
    s2b: SLICES.s2b.length,
    s2c: SLICES.s2c.length,
    w10p: SLICES.w10p.length
  }),
  byPriority: Object.freeze({
    P0: TAXONOMY.filter((i) => i.priority === 'P0').length,
    P1: TAXONOMY.filter((i) => i.priority === 'P1').length,
    P2: TAXONOMY.filter((i) => i.priority === 'P2').length
  })
});

/**
 * Check if an ID is one of the canonical taxonomy IDs.
 * @param {string} id
 * @returns {boolean}
 */
export function isKnownTaxonomyId(id) {
  return Object.prototype.hasOwnProperty.call(TAXONOMY_BY_ID, id);
}

/**
 * Return taxonomy entries filtered by slice ('s2a' | 's2b' | 's2c').
 * @param {'s2a'|'s2b'|'s2c'} slice
 */
export function getSliceManifest(slice) {
  return TAXONOMY.filter((item) => item.slice === slice);
}
