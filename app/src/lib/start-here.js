/**
 * "Start Here": three places to begin on a system page. One card for all five
 * systems; each step opens its panel (`data-detail`) or runs an action. Dismissal is kept per
 * system in localStorage (`obc_<sys>_starthere_dismissed_v1`), so returning readers keep a clean
 * page and can bring the card back. Strict CSP: zero inline `[style]` attributes.
 *
 * Human Design builds its own steps in `hd-starthere.js` (`buildStartHereSteps`, `NOTICE_ORDER`).
 */

import { el } from './dom.js';
import { BODY_NAME, GK_SPHERE_NAMES } from '@natal/contract';
import { orList } from './trace-text.js';

const storageKey = (system) => `obc_${system}_starthere_dismissed_v1`;

export function isStartHereDismissed(system) {
  try {
    return globalThis.localStorage?.getItem(storageKey(system)) === '1';
  } catch {
    return false;
  }
}

export function setStartHereDismissed(system, dismissed) {
  try {
    if (dismissed) globalThis.localStorage?.setItem(storageKey(system), '1');
    else globalThis.localStorage?.removeItem(storageKey(system));
  } catch {}
}

function stepNode(s, idx) {
  const parts = [
    el('span', { className: 'starthere-num' }, s.step),
    el('span', { className: 'starthere-title' }, s.title),
    el('span', { className: 'starthere-sub' }, s.subtitle)
  ];
  const dataset = { startHereStep: String(idx + 1) };
  if (s.detail) return el('button', { type: 'button', className: 'starthere-step', dataset: { ...dataset, detail: s.detail } }, ...parts);
  if (s.onClick) return el('button', { type: 'button', className: 'starthere-step', dataset: { ...dataset, action: s.action || 'starthere-step' }, onClick: s.onClick }, ...parts);
  return el('div', { className: 'starthere-step', dataset: { ...dataset, inert: 'true' } }, ...parts);
}

/**
 * The card. `steps` is an array, or a function returning one, read on every draw: a step that
 * fills in later (the Vedic period) calls `host.redraw()`.
 * @param {{ system: string, heading: string, steps: Array | (() => Array) }} o
 * @returns {HTMLElement} the host, with `redraw()`
 */
export function renderStartHereCard({ system, heading, steps }) {
  const host = el('div', { className: 'starthere-wrap', dataset: { role: `${system}-starthere-wrap` } });

  function draw() {
    // A redraw (the Vedic period arriving) keeps keyboard focus on the same step.
    const active = globalThis.document?.activeElement;
    const focusedStep = active && host.contains?.(active) ? active.dataset?.startHereStep : null;
    while (host.firstChild) host.removeChild(host.firstChild);

    if (isStartHereDismissed(system)) {
      host.append(
        el('button', {
          type: 'button',
          className: 'btn-text small starthere-restore',
          dataset: { action: 'starthere-restore' },
          onClick: () => {
            setStartHereDismissed(system, false);
            draw();
            host.querySelector('[data-action="starthere-dismiss"]')?.focus?.({ preventScroll: true });
          }
        }, 'Show Start Here guide ▸')
      );
      return;
    }

    const list = (typeof steps === 'function' ? steps() : steps) || [];
    host.append(el('section', {
      className: 'starthere-card',
      'aria-label': `Start Here ${heading} guide`,
      dataset: { role: `${system}-starthere` }
    },
      el('div', { className: 'starthere-head' },
        el('div', {},
          el('div', { className: 'kicker' }, `Start Here · New to ${heading}?`),
          el('p', { className: 'small muted' }, 'Focus on these three places first — click any step to read it in the detail panel.')
        ),
        el('button', {
          type: 'button',
          className: 'btn btn-ghost btn-sm',
          dataset: { action: 'starthere-dismiss' },
          onClick: () => {
            setStartHereDismissed(system, true);
            draw();
            host.querySelector('[data-action="starthere-restore"]')?.focus?.({ preventScroll: true });
          }
        }, 'Dismiss')
      ),
      el('div', { className: 'starthere-steps' }, ...list.map(stepNode))
    ));
    if (focusedStep) host.querySelector?.(`[data-start-here-step="${focusedStep}"]`)?.focus?.({ preventScroll: true });
  }

  draw();
  host.redraw = draw;
  return host;
}

// ---------------------------------------------------------------------------------------------
// Steps for Astrology, Gene Keys, Astrocartography and Vedic, from each page's chart envelope.

const factsOf = (env) => new Map((env?.data?.facts || []).map((f) => [f.id, f]));
const NEEDS_TIME = 'Needs a birth time';

/**
 * The field as it holds across the birth-time window, or every candidate ("Scorpio or
 * Sagittarius") when it changes inside it. An inexact time's nominal value is never shown as
 * certain; an exact time keeps its value, as the facts beside the card do.
 */
function heldOr(f, field, { exact = false, name = String } = {}) {
  if (f?.stable?.[field] != null) return name(f.stable[field]);
  if (exact && f?.value?.[field] != null) return name(f.value[field]);
  const candidates = [f?.value?.[field], ...(f?.alternatives || []).map((a) => a?.[field])]
    .filter((x) => x != null).map(name);
  if (!candidates.length) return null;
  return f?.sensitivity === 'timeSensitive' ? orList(candidates) : candidates[0];
}

const isExact = (env) => env?.uncertainty?.birthTime?.certainty === 'exact';
const RASHI_WESTERN = Object.freeze({
  Mesha: 'Aries', Vrishabha: 'Taurus', Mithuna: 'Gemini', Karka: 'Cancer', Simha: 'Leo', Kanya: 'Virgo',
  Tula: 'Libra', Vrishchika: 'Scorpio', Dhanu: 'Sagittarius', Makara: 'Capricorn', Kumbha: 'Aquarius', Meena: 'Pisces'
});
const withWestern = (rashi) => (RASHI_WESTERN[rashi] ? `${rashi} (${RASHI_WESTERN[rashi]})` : String(rashi));

export function buildAstrologySteps(env) {
  const byId = factsOf(env);
  const exact = isExact(env);
  const sun = heldOr(byId.get('natal.tropical.sun'), 'sign', { exact });
  const moon = heldOr(byId.get('natal.tropical.moon'), 'sign', { exact });
  const ascSign = heldOr(byId.get('natal.tropical.ascendant'), 'sign', { exact });
  return [
    { step: 'Step 1 · Sun', title: sun ? `Sun in ${sun}` : 'Sun', subtitle: 'Where you put your energy', detail: 'planet:sun' },
    { step: 'Step 2 · Moon', title: moon ? `Moon in ${moon}` : 'Moon', subtitle: 'What settles you', detail: 'planet:moon' },
    ascSign
      ? { step: 'Step 3 · Rising', title: `${ascSign} rising`, subtitle: 'How people first meet you', detail: 'angle:ascendant' }
      : { step: 'Step 3 · Rising', title: 'Rising sign', subtitle: NEEDS_TIME, detail: 'angle:ascendant' }
  ];
}

const GK_STEPS = Object.freeze([
  ['lifeWork', 'life-work', 'Read from your Sun'],
  ['evolution', 'evolution', 'Read from the Earth, opposite your Sun'],
  ['radiance', 'radiance', 'Read from your Design Sun, about three months before birth (88° earlier)']
]);

export function buildGeneKeysSteps(env) {
  const byId = factsOf(env);
  return GK_STEPS.map(([camel, slug, sub], i) => {
    const key = heldOr(byId.get(`natal.gk.${slug}`), 'key', { exact: isExact(env) });
    return {
      step: `Step ${i + 1} · ${GK_SPHERE_NAMES[camel]}`,
      title: key ? `${GK_SPHERE_NAMES[camel]}, Key ${key}` : GK_SPHERE_NAMES[camel],
      subtitle: key ? sub : NEEDS_TIME,
      detail: `sphere:${slug}`
    };
  });
}

// The map, its legend and tables write AC and DC.
const ANGLE_ABBR = Object.freeze({ mc: 'MC', ic: 'IC', asc: 'AC', dsc: 'DC' });

/**
 * Astrocartography steps, or null when the lines are left out (an unknown or wide birth time):
 * the page then says so in one line instead of a card.
 */
export function buildPlacesSteps(env, { onFindCity } = {}) {
  const lines = (env?.data?.facts || []).filter((f) => f.id.startsWith('natal.places.') && Number.isFinite(f.value?.distanceDeg));
  if (!lines.length) return null;
  const nearest = [...lines].sort((a, b) => a.value.distanceDeg - b.value.distanceDeg)[0];
  const [, , planet, angle] = nearest.id.split('.');
  const birth = env?.subject?.birth;
  const hasBirth = Number.isFinite(birth?.lat) && Number.isFinite(birth?.lon);
  return [
    { step: 'Step 1 · Nearest line', title: `${BODY_NAME[planet] || planet} ${ANGLE_ABBR[angle] || angle.toUpperCase()}`, subtitle: 'Your nearest line', detail: `line:${planet}-${angle}` },
    hasBirth
      ? { step: 'Step 2 · Birthplace', title: 'Your birthplace', subtitle: 'What runs near it', detail: 'city:birth' }
      : { step: 'Step 2 · Birthplace', title: 'Your birthplace', subtitle: 'Needs a birth place' },
    { step: 'Step 3 · A city', title: 'A city you know', subtitle: 'Look it up', action: 'starthere-find-city', onClick: onFindCity }
  ];
}

export function buildVedicSteps(env, era = undefined) {
  const byId = factsOf(env);
  const exact = isExact(env);
  const nak = heldOr(byId.get('natal.vedic.moon'), 'nakshatra', { exact });
  const lagna = heldOr(byId.get('natal.vedic.ascendant'), 'sign', { exact, name: withWestern });
  const lord = era?.mahadasha?.lord || null;
  const lordName = lord ? (BODY_NAME[String(lord).toLowerCase()] || lord) : null;
  const timeUnknown = env?.uncertainty?.birthTime?.certainty === 'unknown';
  return [
    { step: 'Step 1 · Moon', title: nak ? `Moon in ${nak}` : 'Moon', subtitle: 'Where Vedic reading starts', detail: 'graha:moon' },
    lagna
      ? { step: 'Step 2 · Lagna', title: `${lagna} rising`, subtitle: 'Your Lagna, which sets the houses', detail: 'lagna:self' }
      : { step: 'Step 2 · Lagna', title: 'Lagna', subtitle: NEEDS_TIME, detail: 'lagna:self' },
    lordName
      ? { step: 'Step 3 · Period', title: `${lordName} period`, subtitle: 'Your current Mahadasha', detail: `dasha:${String(lord).toLowerCase()}` }
      : { step: 'Step 3 · Period', title: 'Your current period', subtitle: era === undefined ? 'Working it out…' : timeUnknown ? NEEDS_TIME : 'Not available for this date' }
  ];
}
