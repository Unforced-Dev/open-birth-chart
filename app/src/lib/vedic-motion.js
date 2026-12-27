/**
 * Vakri (retrograde ℞) for the Vedic grahas Mercury–Saturn, read from the samples of one
 * calculation across the birth-time window. The person is never given a guessed time: with an
 * unknown time the samples cover the whole day, and a planet that turns inside it is reported
 * as changing that day rather than as one or the other.
 */

export const VAKRI_GRAHAS = Object.freeze(['mercury', 'venus', 'mars', 'jupiter', 'saturn']);

/** What the ℞ slot and panel say for a planet that turns inside the birth window. */
export const CHANGES_THAT_DAY = 'changes that day';
export const CHANGES_IN_WINDOW = 'changes within the birth window';

/** The words for 'changes': the whole day for an unknown time, else the window. */
export function changesText(certainty = 'unknown') {
  return certainty === 'unknown' ? CHANGES_THAT_DAY : CHANGES_IN_WINDOW;
}

function wrapDelta(d) {
  if (d > 180) return d - 360;
  if (d < -180) return d + 360;
  return d;
}

/**
 * @param {object} calc  `computePerson(person)` or a `computeShared(...)` result (`.natal.charts`)
 * @returns {Map<string, true | false | 'changes'>} true retrograde, false direct, 'changes' when it turns
 */
export function vakriFromCalc(calc) {
  const charts = calc?.natal?.charts || [];
  const out = new Map();
  if (charts.length < 2) return out;
  // An exact time has one answer: the net motion across its ±15 minutes (first and last sample,
  // as before), never "changes". A station inside that half hour is read by its net direction.
  const exact = calc?.person?.time?.certainty === 'exact';
  for (const slug of VAKRI_GRAHAS) {
    if (exact) {
      const a = charts[0]?.vedic?.positions?.[slug]?.longitude;
      const b = charts[charts.length - 1]?.vedic?.positions?.[slug]?.longitude;
      if (Number.isFinite(a) && Number.isFinite(b)) out.set(slug, wrapDelta(b - a) < 0);
      continue;
    }
    let back = false;
    let fwd = false;
    let prev = charts[0]?.vedic?.positions?.[slug]?.longitude;
    for (let i = 1; i < charts.length; i++) {
      const lon = charts[i]?.vedic?.positions?.[slug]?.longitude;
      if (!Number.isFinite(prev) || !Number.isFinite(lon)) { prev = lon; continue; }
      const d = wrapDelta(lon - prev);
      if (d < 0) back = true;
      else if (d > 0) fwd = true;
      prev = lon;
    }
    if (back || fwd) out.set(slug, back && fwd ? 'changes' : back);
  }
  return out;
}

/** The ℞ cell text: "℞", "℞ changes that day" (or "within the birth window") for a planet that turns, else "". */
export function vakriMark(state, certainty = 'unknown') {
  if (state === 'changes') return `℞ ${changesText(certainty)}`;
  return state === true ? '℞' : '';
}
