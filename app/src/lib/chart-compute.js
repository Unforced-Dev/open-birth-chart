/**
 * One calculation for everything All Systems draws. Each envelope used to run its own.
 *
 * What may be shared, and what may not:
 * - A Placidus result only serves the envelopes that show Placidus houses. The other four systems
 *   would get its house system, its id and its count of uncertain facts, so they get a default one.
 * - The plates and the planet tracer read the result without its timing. With timing left in, a
 *   quiet-sky chart picks up a stray natal insight note in systems it does not belong to.
 */

import { computePerson } from '@natal/contract';

const DEFAULT_HOUSES = 'whole-sign';

/** The systems whose envelopes know nothing of the chosen house system. */
const HOUSE_FREE = new Set(['hd', 'gk', 'vedic', 'places']);

let last = null; // the last result only: { key, value }

/**
 * @returns {{ timed: object, natal: object, forSystem: (system: string) => object }} values for
 *   `buildEnvelope({ computed })`: `timed` for the profile and timing envelopes, `natal` for the
 *   planet tracer, `forSystem(system)` for a single-system chart.
 */
export function computeShared({ person, asOf, timing = 'hero', houseSystem = DEFAULT_HOUSES, compare = null }) {
  const key = JSON.stringify([person, asOf, timing, houseSystem, compare]);
  if (last?.key === key) return last.value;

  const timed = computePerson(person, { asOf, timing, houseSystem, compare });
  const natal = { ...timed, timing: null };
  let houseFree = houseSystem === DEFAULT_HOUSES ? natal : null;

  const value = {
    timed,
    natal,
    forSystem(system) {
      if (!HOUSE_FREE.has(system)) return natal;
      houseFree ??= computePerson(person, { houseSystem: DEFAULT_HOUSES, compare });
      return houseFree;
    }
  };
  last = { key, value };
  return value;
}
