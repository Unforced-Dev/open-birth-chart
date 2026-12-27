import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  CHANNELS,
  TYPES,
  AUTHORITIES,
  PROFILES,
  DASHA_ORDER,
  NAKSHATRAS,
  ACG_PLANET_INFO,
  ACG_ANGLE_INFO
} from 'natalengine';

import {
  TAXONOMY,
  TAXONOMY_BY_ID,
  FAMILIES,
  SLICES,
  TAXONOMY_COUNTS,
  HD_CHANNELS,
  HD_TYPES,
  HD_AUTHORITIES,
  HD_PROFILES,
  DASHA_LORDS,
  VEDIC_NAKSHATRAS,
  PLACES_BODIES,
  PLACES_ANGLES,
  isKnownTaxonomyId,
  getSliceManifest
} from '../taxonomy.js';
import { ID_GRAMMAR_RE } from '../schema.js';

function toSlug(str) {
  return str
    .replace(/([a-z])([A-Z])/g, '$1-$2')
    .replace(/[\/\s_]+/g, '-')
    .toLowerCase();
}

describe('Editorial Taxonomy (626 canonical IDs)', () => {
  it('accounts for all 626 entries with zero duplicate IDs', () => {
    assert.equal(TAXONOMY.length, 626);
    assert.equal(TAXONOMY_COUNTS.total, 626);

    const uniqueIds = new Set(TAXONOMY.map((item) => item.id));
    assert.equal(uniqueIds.size, 626, 'Taxonomy must contain zero duplicate IDs');
    assert.equal(Object.keys(TAXONOMY_BY_ID).length, 626);

    for (const item of TAXONOMY) {
      assert.match(item.id, ID_GRAMMAR_RE, `Invalid ID grammar: ${item.id}`);
      assert.equal(isKnownTaxonomyId(item.id), true);
    }
    assert.equal(isKnownTaxonomyId('transit.made.up.id'), false);
  });

  it('has the exact number of entries in each slice and priority', () => {
    assert.deepEqual(TAXONOMY_COUNTS.bySlice, {
      s2a: 143,
      s2b: 113,
      s2c: 253,
      w10p: 117
    });
    assert.equal(SLICES.s2a.length + SLICES.s2b.length + SLICES.s2c.length + SLICES.w10p.length, 626);
    assert.equal(getSliceManifest('s2a').length, 143);
    assert.equal(getSliceManifest('s2b').length, 113);
    assert.equal(getSliceManifest('s2c').length, 253);
    assert.equal(getSliceManifest('w10p').length, 117);

    assert.deepEqual(TAXONOMY_COUNTS.byPriority, {
      P0: 256,
      P1: 339,
      P2: 31
    });

    const familyTotal = FAMILIES.reduce((sum, f) => sum + f.expected, 0);
    assert.equal(familyTotal, 626);
    for (const fam of FAMILIES) {
      const actual = TAXONOMY.filter((i) => i.family === fam.id).length;
      assert.equal(actual, fam.expected, `Family ${fam.id} count mismatch`);
    }
  });

  it('matches natalengine@1.8.2 canonical constants with zero drift', () => {
    // 36 HD channels sorted ascending
    const engineChannels = CHANNELS.map((c) => {
      const [a, b] = c.gates.slice().sort((x, y) => x - y);
      return `${a}-${b}`;
    }).sort((a, b) => {
      const [a1, a2] = a.split('-').map(Number);
      const [b1, b2] = b.split('-').map(Number);
      return a1 - b1 || a2 - b2;
    });
    assert.deepEqual([...HD_CHANNELS], engineChannels);

    // 5 HD types
    assert.deepEqual([...HD_TYPES], Object.keys(TYPES).map(toSlug));

    // 7 HD authorities
    assert.deepEqual([...HD_AUTHORITIES], Object.keys(AUTHORITIES).map(toSlug));

    // 12 HD profiles
    assert.deepEqual([...HD_PROFILES], Object.keys(PROFILES).map(toSlug));

    // 9 Vimshottari Dasha lords
    assert.deepEqual([...DASHA_LORDS], DASHA_ORDER.map((l) => l.toLowerCase()));

    // 27 Vedic nakshatras
    assert.deepEqual(
      [...VEDIC_NAKSHATRAS],
      NAKSHATRAS.map((n) => toSlug(n.name))
    );

    // 10 Places bodies + 4 Places angles
    assert.deepEqual([...PLACES_BODIES], Object.keys(ACG_PLANET_INFO));
    assert.deepEqual(
      [...PLACES_ANGLES],
      Object.keys(ACG_ANGLE_INFO).map((a) => a.toLowerCase())
    );
  });
});
