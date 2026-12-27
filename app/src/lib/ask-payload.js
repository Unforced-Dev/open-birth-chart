/**
 * What the Ask panel sends to POST /api/v1/ask. Pure, so node tests can load it.
 * The request always carries the birth object (works signed-in or not, synced or not) and a focus
 * that says what is on screen, so the server builds its grounding envelope around the right thing.
 */

import { getActivePerson, toContractPerson } from './store.js';

/**
 * What the server should build its grounding envelope around. The page knows what is on screen:
 * a system page asks about that chart, All Systems about the whole profile, Timing about a chapter,
 * Connections about the bond.
 */
export function askFocusFor(envelope, { chapterId = null, focus = null } = {}) {
  if (focus) return focus;
  if (chapterId) return { kind: 'chapter', id: chapterId };
  if (envelope?.kind === 'chart' && envelope.data?.system) return { kind: 'chart', system: envelope.data.system };
  if (envelope?.kind === 'bond') return { kind: 'bond', context: envelope.data?.context || 'friend' };
  if (envelope?.kind === 'chord' && envelope.data?.body) return { kind: 'chord', body: envelope.data.body === 'north-node' ? 'northNode' : envelope.data.body };
  return { kind: 'profile' };
}

/** A person record as the birth object /api/v1/ask takes (works signed-in or not, synced or not). */
export function askPersonPayload(record) {
  if (!record) return null;
  try {
    const p = toContractPerson(record);
    const out = { date: p.date, time: p.time };
    for (const k of ['name', 'place', 'iana', 'utcOffset', 'lat', 'lon']) if (p[k] != null) out[k] = p[k];
    return out;
  } catch {
    return null;
  }
}

export function buildAskPayload({ question, envelope, person, other = null, chapterId = null, focus = null, houseSystem = null, compare = null }) {
  const payload = {
    question,
    person: askPersonPayload(person || getActivePerson()),
    focus: askFocusFor(envelope, { chapterId, focus })
  };
  const otherPayload = askPersonPayload(other);
  if (otherPayload) payload.other = otherPayload;
  if (payload.focus.kind === 'bond' && payload.focus.context) payload.context = payload.focus.context;
  if (envelope?.asOf) payload.asOf = envelope.asOf;
  // Answer from the chart on screen: its house system and any sidereal HD comparison frame.
  if (houseSystem) payload.houseSystem = houseSystem;
  if (compare) payload.compare = compare;
  return payload;
}

