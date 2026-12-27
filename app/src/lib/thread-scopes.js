/**
 * The other four systems on a chart page, for the Thread.
 *
 * A system page computes only its own envelope. When a Thread row opens another system's panel,
 * that system's scope is registered here and computes its envelope on first use, from one shared
 * calculation of the same person. Sibling scopes have no plate on the page, so no `onShow` or
 * `onClose`: the page's own highlight is cleared by the panel when the system changes.
 */

import { buildEnvelope } from '@natal/contract';
import { computeShared } from './chart-compute.js';
import { registerScope, unregisterScope } from './detail-panel.js';
import { envelopeToHdModel } from '../components/hd-bodygraph.js';
import { buildThread } from './thread.js';
import { vakriFromCalc } from './vedic-motion.js';
// Each renderer registers itself on import; a page may not have loaded the other four yet.
import './details/astrology-details.js';
import './details/hd-details.js';
import './details/genekeys-details.js';
import './details/places-details.js';
import './details/vedic-details.js';

export const THREAD_SYSTEMS = Object.freeze(['tropical', 'hd', 'gk', 'places', 'vedic']);

/**
 * @param {object} o
 *   own             the page's own scope ('tropical' | 'hd' | 'gk' | 'places' | 'vedic')
 *   person          the contract person, as entered (an inexact time is never replaced)
 *   asOf, now, origin
 *   getHouseSystem  () => 'whole-sign' | 'placidus' (the page's current choice)
 *   getCompare      () => ayanamsa id or null: the HD rows then say "Tropical frame"
 *   getEra          () => the Vimshottari era from the page's timing scan, or null
 *   getPinnedCities () => the cities pinned on this person's map (shown, not removable, from here)
 * @returns {{ thread: (target) => object | null, context: (system) => object | null, sharedCalc: () => object, destroy: () => void }}
 */
export function mountThreadScopes({ own, person, asOf, now, origin, getHouseSystem = () => 'whole-sign', getCompare = () => null, getEra = () => null, getPinnedCities = () => [] }) {
  // The Thread reads the birth chart's standard frame, so the shared calculation has no comparison.
  const shared = () => computeShared({ person, asOf, timing: 'none', houseSystem: getHouseSystem() || 'whole-sign', compare: null });
  const cache = new Map(); // system -> { from, env, extra }

  function envFor(system) {
    const sh = shared();
    const hit = cache.get(system);
    if (hit?.from === sh) return hit;
    const env = buildEnvelope({
      kind: 'chart',
      system,
      person,
      now,
      asOf,
      detail: 'full',
      ...(system === 'tropical' ? { houseSystem: getHouseSystem() || 'whole-sign' } : {}),
      origin,
      computed: sh.forSystem(system)
    });
    const entry = { from: sh, env, extra: {} };
    if (system === 'hd') entry.extra.chart = envelopeToHdModel(env, { useCompare: false });
    if (system === 'vedic') entry.extra.retrogradeMap = vakriFromCalc(sh.natal);
    cache.set(system, entry);
    return entry;
  }

  function thread(target) {
    try {
      return buildThread(shared().natal.natal, target, { compare: Boolean(getCompare()) });
    } catch {
      return null;
    }
  }

  const contexts = {
    tropical: () => {
      const { env } = envFor('tropical');
      return { env, houseSystem: getHouseSystem() || 'whole-sign', thread };
    },
    hd: () => {
      const { env, extra } = envFor('hd');
      return { chart: extra.chart, chartEnv: env, useCompare: false, thread };
    },
    gk: () => ({ chartEnv: envFor('gk').env, thread }),
    // No removeCity: pins are changed on the Astrocartography page, and the panel hides Remove without it.
    places: () => ({ chartEnv: envFor('places').env, pinnedCities: getPinnedCities() || [], thread }),
    vedic: () => {
      const { env, extra } = envFor('vedic');
      return { env, era: getEra() || null, retrogradeMap: extra.retrogradeMap, thread };
    }
  };

  const siblings = THREAD_SYSTEMS.filter((s) => s !== own);
  for (const system of siblings) {
    registerScope(system, { renderer: system, context: contexts[system] });
  }

  return {
    thread,
    /** The panel context a sibling system renders with (the same one its scope uses). */
    context: (system) => contexts[system]?.() ?? null,
    /** The shared natal calculation (`.natal.charts` holds the birth-window samples). */
    sharedCalc: () => shared().natal,
    destroy() {
      for (const system of siblings) unregisterScope(system);
      cache.clear();
    }
  };
}
