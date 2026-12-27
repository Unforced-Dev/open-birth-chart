/**
 * The Thread: one position, read by each of the five systems.
 *
 * Pure: a clicked panel target plus the natal facts of one calculation give the rows shown at the
 * foot of that panel. A row that can be opened carries `detail: { scope, kind, id }`; a system
 * that leaves the position out, or has no such body, gets plain text and no `detail`.
 *
 * The Design moment (the Sun 88° earlier) is a different position of the same body, so its rows
 * sit under their own heading and never under "the same position".
 */

import { BODY_NAME, GK_SOURCES, GK_SPHERE_NAMES, seg } from '@natal/contract';
import { candidatesText, formatFullLon, orList, tracedText } from './trace-text.js';

export const THREAD_BODIES = Object.freeze([
  'sun', 'earth', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto',
  'northNode', 'southNode', 'ascendant', 'midheaven'
]);

export const SYSTEM_NAMES = Object.freeze({
  tropical: 'Astrology', hd: 'Human Design', gk: 'Gene Keys', places: 'Astrocartography', vedic: 'Vedic'
});
const ORDER = Object.freeze(['tropical', 'hd', 'gk', 'places', 'vedic']);

const PLANETS = new Set(['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto']);
const HD_BODIES = new Set([...PLANETS, 'earth', 'northNode', 'southNode']);
const VEDIC_SLUG = Object.freeze({
  sun: 'sun', moon: 'moon', mercury: 'mercury', venus: 'venus', mars: 'mars', jupiter: 'jupiter', saturn: 'saturn',
  northNode: 'rahu', southNode: 'ketu', ascendant: 'ascendant'
});
const VEDIC_BODY = Object.freeze(Object.fromEntries(Object.entries(VEDIC_SLUG).map(([b, s]) => [s, b])));
const SIGNS = Object.freeze(['Aries', 'Taurus', 'Gemini', 'Cancer', 'Leo', 'Virgo', 'Libra', 'Scorpio', 'Sagittarius', 'Capricorn', 'Aquarius', 'Pisces']);

/** 'north-node' | 'northNode' → 'northNode'. */
function bodyKey(raw) {
  const s = String(raw || '').trim();
  const camel = s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  return THREAD_BODIES.includes(camel) ? camel : null;
}

const the = (body) => (PLANETS.has(body) && body !== 'sun' && body !== 'moon' ? BODY_NAME[body] : `the ${BODY_NAME[body]}`);

/**
 * Which body (and which moment) a panel target is about, or null when the target is not one
 * position (a sign, house, aspect, channel, center, city, rāśi or period).
 * @returns {{ body: string, moment: 'birth' | 'design' } | null}
 */
export function threadTarget(scope, kind, id) {
  const raw = String(id || '');
  if (scope === 'tropical') {
    if (kind === 'planet') {
      const body = bodyKey(raw);
      return body && body !== 'ascendant' && body !== 'midheaven' && body !== 'earth' ? { body, moment: 'birth' } : null;
    }
    if (kind === 'angle') return raw === 'ascendant' || raw === 'midheaven' ? { body: raw, moment: 'birth' } : null;
    return null;
  }
  if (scope === 'hd' && kind === 'planet') {
    const [side, planet] = raw.split('.');
    const body = bodyKey(planet);
    if (!body || !HD_BODIES.has(body) || (side !== 'personality' && side !== 'design')) return null;
    return { body, moment: side === 'design' ? 'design' : 'birth' };
  }
  if (scope === 'gk' && kind === 'sphere') {
    const camel = raw.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const src = GK_SOURCES[camel];
    return src ? { body: src[1], moment: src[0] === 'design' ? 'design' : 'birth' } : null;
  }
  if (scope === 'places' && kind === 'line') {
    const planet = raw.split('-')[0];
    return PLANETS.has(planet) ? { body: planet, moment: 'birth' } : null;
  }
  if (scope === 'vedic') {
    if (kind === 'graha') {
      const body = VEDIC_BODY[raw];
      return body ? { body, moment: 'birth' } : null;
    }
    if (kind === 'lagna') return { body: 'ascendant', moment: 'birth' };
  }
  return null;
}

/** A row: `{ system, name, text, detail, here, moment }`; `detail` is null for plain-text rows. */
function row(system, text, detail, moment = 'birth') {
  return { system, name: SYSTEM_NAMES[system], text, detail: detail || null, here: false, moment };
}

function omissionFor(natal, factId) {
  return (natal.omissions || []).find((o) => (o.ids || []).some((i) => factId === i || factId.startsWith(`${i}.`)));
}

/** "Needs a birth time", or the envelope's reason when it says something else. */
function leftOutText(natal, factId, { lines = false } = {}) {
  const o = omissionFor(natal, factId);
  const reason = o?.reason || 'the birth time is unknown';
  if (/birth time is unknown/.test(reason)) return lines ? 'Lines need a birth time' : 'Needs a birth time';
  if (lines && /wider than (\d+) minutes/.test(reason)) {
    return `Lines need a birth time known to within ${reason.match(/wider than (\d+) minutes/)[1]} minutes`;
  }
  return `Left out: ${reason}`;
}

function tropicalRow(natal, byId, body) {
  if (body === 'earth') return row('tropical', 'Astrology reads the Earth only as the point opposite the Sun.');
  if (body === 'southNode') {
    // View data only: the point opposite the North Node.
    const nn = byId.get('natal.tropical.north-node');
    const v = nn?.value;
    const sign = v?.sign || nn?.stable?.sign;
    if (!sign) return row('tropical', leftOutText(natal, 'natal.tropical.north-node'));
    const opp = SIGNS[(SIGNS.indexOf(sign) + 6) % 12];
    const deg = Number.isFinite(v?.degree) ? `${formatFullLon(v.degree)} ` : '';
    const house = v?.house != null ? ` · House ${((v.house + 5) % 12) + 1}` : '';
    return row('tropical', `${deg}${opp}${house}`, { scope: 'tropical', kind: 'planet', id: 'south-node' });
  }
  const factId = `natal.tropical.${seg(body)}`;
  const f = byId.get(factId);
  const kind = body === 'ascendant' || body === 'midheaven' ? 'angle' : 'planet';
  if (!f) return row('tropical', leftOutText(natal, factId));
  const text = tracedText({ system: 'tropical', fact: f });
  if (!text) return row('tropical', leftOutText(natal, factId));
  return row('tropical', text, { scope: 'tropical', kind, id: seg(body) });
}

function hdFactText(f) {
  if (!f) return null;
  return tracedText({ system: 'hd', fact: f }, { design: false });
}

function hdRow(byId, body, side, { compare = false } = {}) {
  if (!HD_BODIES.has(body)) return row('hd', `Human Design doesn't use ${the(body)}.`);
  const f = byId.get(`natal.hd.${side}.${seg(body)}`);
  const text = hdFactText(f);
  if (!text) return row('hd', 'Needs a birth time', null, side === 'design' ? 'design' : 'birth');
  const r = row('hd', text, { scope: 'hd', kind: 'planet', id: `${side}.${seg(body)}` }, side === 'design' ? 'design' : 'birth');
  if (compare) r.frame = 'Tropical frame';
  return r;
}

function gkSpheresOf(body, side) {
  return Object.entries(GK_SOURCES).filter(([, [s, b]]) => b === body && s === side).map(([camel]) => camel);
}

function gkRow(byId, camel, moment) {
  const f = byId.get(`natal.gk.${seg(camel)}`);
  const name = GK_SPHERE_NAMES[camel];
  const v = f?.value;
  let text;
  if (v?.key != null) text = tracedText({ system: 'gk', fact: f });
  else if (f?.alternatives?.length) text = `${candidatesText(f, 'gk')} · ${name}`;
  if (!text) return row('gk', `${name}: needs a birth time`, null, moment);
  return row('gk', text, { scope: 'gk', kind: 'sphere', id: seg(camel) }, moment);
}

function gkBirthRow(byId, body) {
  const spheres = gkSpheresOf(body, 'personality');
  if (spheres.length) return gkRow(byId, spheres[0], 'birth');
  if (gkSpheresOf(body, 'design').length) return row('gk', `Gene Keys reads ${the(body)} only at the Design moment.`);
  return row('gk', `Gene Keys reads no sphere from ${the(body)}.`);
}

function placesRow(natal, byId, body) {
  if (!PLANETS.has(body)) return row('places', `Astrocartography draws no line for ${the(body)}.`);
  const angles = [['mc', 'MC'], ['ic', 'IC'], ['asc', 'AC'], ['dsc', 'DC']].filter(([a]) => byId.has(`natal.places.${body}.${a}`));
  if (!angles.length) return row('places', leftOutText(natal, `natal.places.${body}.mc`, { lines: true }));
  const names = angles.map(([, n]) => n);
  const text = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)} lines` : `${names[0]} line`;
  return row('places', text, { scope: 'places', kind: 'line', id: `${body}-${angles[0][0]}` });
}

function vedicRow(natal, byId, body) {
  const slug = VEDIC_SLUG[body];
  if (!slug) return row('vedic', `Vedic doesn't use ${the(body)}.`);
  const factId = `natal.vedic.${slug}`;
  const f = byId.get(factId);
  const text = f ? tracedText({ system: 'vedic', fact: f }) : null;
  if (!text) return row('vedic', leftOutText(natal, factId));
  return row('vedic', text, slug === 'ascendant'
    ? { scope: 'vedic', kind: 'lagna', id: 'self' }
    : { scope: 'vedic', kind: 'graha', id: slug });
}

function sameDetail(a, b) {
  return Boolean(a && b && a.scope === b.scope && a.kind === b.kind && a.id === b.id);
}

/**
 * The Thread for one panel target.
 * @param {object} natal   `computePerson(...).natal` (facts of all five systems, omissions, frames)
 * @param {{ scope: string, kind: string, id: string }} target  the panel on show
 * @param {{ compare?: boolean }} [o]  an HD sidereal comparison is on: the HD rows say "Tropical frame"
 * @returns {null | { body, moment, same: Row[], design: Row[], note: string }}
 */
export function buildThread(natal, target, { compare = false } = {}) {
  const t = target && threadTarget(target.scope, target.kind, target.id);
  if (!t || !natal?.facts) return null;
  const { body } = t;
  const byId = new Map(ORDER.flatMap((s) => (natal.facts[s] || []).map((f) => [f.id, f])));

  const same = [
    tropicalRow(natal, byId, body),
    hdRow(byId, body, 'personality', { compare }),
    gkBirthRow(byId, body),
    placesRow(natal, byId, body),
    vedicRow(natal, byId, body)
  ];

  const design = [];
  if (HD_BODIES.has(body)) {
    design.push(hdRow(byId, body, 'design', { compare }));
    for (const camel of gkSpheresOf(body, 'design')) design.push(gkRow(byId, camel, 'design'));
  }

  // "You are here": the row this panel shows. Links that open the same system elsewhere stay links.
  const here = { scope: target.scope, kind: target.kind, id: String(target.id) };
  const all = [...same, ...design];
  let hereRow = all.find((r) => sameDetail(r.detail, here));
  if (!hereRow) {
    // A target named another way (an HD planet in camelCase, a Places line other than MC) still
    // marks its system's row in its own moment.
    // A panel whose own position is left out (an unknown-time Ascendant) is still "here".
    const block = t.moment === 'design' ? design : same;
    hereRow = block.find((r) => r.system === target.scope && r.detail) || block.find((r) => r.system === target.scope);
  }
  if (hereRow) hereRow.here = true;

  const parts = [`One ${BODY_NAME[body]}, measured once.`];
  const vedic = same.find((r) => r.system === 'vedic');
  const offset = natal.frames?.vedic?.offsetDeg;
  if (vedic?.detail && Number.isFinite(offset)) {
    parts.push(`Vedic counts from a different starting point, ${Math.round(offset * 10) / 10}° away, so its sign can differ.`);
  }
  return { body, moment: t.moment, same, design, note: parts.join(' ') };
}

/** Every string a Thread shows, for checks on its wording. */
export function threadStrings(thread) {
  if (!thread) return [];
  return [...thread.same, ...thread.design].flatMap((r) => [r.name, r.text, r.frame || '']).concat(thread.note).filter(Boolean);
}

export { orList };
