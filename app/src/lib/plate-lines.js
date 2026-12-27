/**
 * One plain line per All Systems plate, read from facts the page already has.
 *
 * A value is said flat only when it holds for the whole birth-time window; otherwise every
 * candidate is listed. A fact that is left out says what would supply it. Nothing is ever
 * computed here for a guessed time.
 */

import { distanceToLineKm } from '@natal/contract';

const uniq = (a) => [...new Set(a.filter(Boolean))];
const either = (a) => (a.length < 3 ? a.join(' or ') : `${a.slice(0, -1).join(', ')} or ${a.at(-1)}`);
// Every value a fact can take, nominal first; [] when it is left out.
const values = (f, pick) => (f ? uniq([f.value, ...(f.alternatives || [])].filter((v) => v != null).map(pick)) : []);

/**
 * @param {'tropical'|'hd'|'gk'|'places'|'vedic'} system
 * @param {object} env        the `standard` profile envelope
 * @param {object} placesEnv  the `full` Places chart envelope (needed for 'places' only)
 */
export function plateLine(system, env, placesEnv) {
  const get = (id) => env.data.systems[system].find((f) => f.id === id);
  const certainty = env.uncertainty.birthTime.certainty;
  const { lat, lon } = env.subject.birth || {};
  const hasPlace = Number.isFinite(lat) && Number.isFinite(lon);

  if (system === 'tropical') {
    const [sun, moon, asc] = ['sun', 'moon', 'ascendant'].map((b) => values(get(`natal.tropical.${b}`), (v) => v.sign));
    // The place is checked first: without one, a better time would not bring the rising sign.
    const missing = certainty !== 'unknown' && !hasPlace
      ? 'a birth place'
      : { exact: 'a birth place', unknown: 'a birth time', approximate: 'a narrower time' }[certainty];
    return `Sun in ${either(sun)}, Moon in ${either(moon)}${asc.length ? `, ${either(asc)} rising` : `. Rising sign needs ${missing}.`}`;
  }
  if (system === 'hd') {
    const type = values(get('natal.hd.type'), (v) => v);
    const profile = values(get('natal.hd.profile'), (v) => v);
    return type.length > 1 || profile.length > 1
      ? `${either(type)}. Profile ${either(profile)}.`
      : `${type[0]}, ${profile[0]}`;
  }
  if (system === 'gk') {
    const f = get('natal.gk.life-work');
    const keys = values(f, (v) => v.key);
    return `Life's Work: Key ${either(keys)}${keys.length === 1 ? `, line ${either(values(f, (v) => v.line))}` : ''}`;
  }
  if (system === 'vedic') return `Moon in ${either(values(get('natal.vedic.moon'), (v) => v.nakshatra))}`;

  if (!env.data.systems.places.length) {
    return certainty === 'unknown' ? 'Lines need a birth time' : 'Lines need a birth time known to within 20 minutes';
  }
  if (!hasPlace) return 'Add a birth place to find your nearest line';
  // A birth-time window slides every line east or west by its band, so look across it, at least
  // every half minute of the 20 a window with lines can have, and name each line that comes out nearest.
  const lineOf = new Map(placesEnv.data.geometry.lines.map((l) => [l.id, l]));
  const nearestAt = (t) => placesEnv.data.facts
    .map((f) => {
      const [from, to] = f.value.bandDeg || [0, 0];
      return { f, km: distanceToLineKm(f, lineOf.get(f.id), lat, lon - (from + (to - from) * t)) };
    })
    .filter((x) => Number.isFinite(x.km))
    .sort((a, b) => a.km - b.km)[0];
  const found = placesEnv.data.facts.some((f) => f.value.bandDeg)
    ? [0.5, ...Array.from({ length: 41 }, (_, i) => i / 40)].map(nearestAt)
    : [nearestAt(0.5)];
  // Four minutes of birth time moves a line about 111 km at the equator, so 50 km steps are fine enough.
  const say = (km) => (Math.round(km / 50) * 50).toLocaleString('en');
  const least = Math.min(...found.map((x) => x.km));
  const most = Math.max(...found.map((x) => x.km));
  let far;
  if (most < 50) far = 'under 50 km';
  else if (say(least) === say(most)) far = `about ${say(most)} km`;
  else far = least < 50 ? `up to about ${say(most)} km` : `about ${say(least)} to ${say(most)} km`;
  return `Nearest line to your birthplace: ${either(uniq(found.map((x) => x.f.label.replace(/ line$/, '').replace(/\bASC\b/, 'AC').replace(/\bDSC\b/, 'DC'))))}, ${far}`;
}
