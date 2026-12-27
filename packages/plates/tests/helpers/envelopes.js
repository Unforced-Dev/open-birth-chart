// Envelopes for the ten fixture births, built once per test process with the real contract.
import { buildEnvelope, AYANAMSA_IDS } from '@natal/contract';
import fx from '@natal/contract/fixtures/births.json' with { type: 'json' };

export const BIRTHS = fx.births;
export const SYSTEMS = ['hd', 'gk', 'tropical', 'vedic', 'places'];
export { AYANAMSA_IDS };

const cache = new Map();
function memo(key, make) {
  if (!cache.has(key)) cache.set(key, make());
  return cache.get(key);
}

/** profile (standard), chart per system (full), timing (standard) for one fixture. */
export function envelopesFor(birth, extra = {}) {
  const key = birth.id + JSON.stringify(extra);
  return memo(key, () => {
    const base = { person: { ...birth.person, ...(extra.person ?? {}) }, now: birth.now, neutralNames: extra.neutralNames, includeBirth: extra.includeBirth };
    const out = {
      profile: buildEnvelope({ ...base, kind: 'profile', detail: 'standard' }),
      timing: buildEnvelope({ ...base, kind: 'timing', detail: 'standard' })
    };
    for (const s of SYSTEMS) out[s] = buildEnvelope({ ...base, kind: 'chart', system: s, detail: 'full', compare: extra.compare });
    return out;
  });
}

/** A chapter that is a transit (for transit markers), or null. */
export function transitChapter(timing) {
  return timing.data.chapters.find((c) => c.kind === 'transit' && c.phase !== 'past') ?? timing.data.chapters.find((c) => c.kind === 'transit') ?? null;
}
