/**
 * Decentralized Detail Panel Renderer Registry.
 *
 * Each system registers its own pure renderer without editing a shared switch:
 *   registerDetailRenderer('hd', renderHdDetail);
 *   registerDetailRenderer('tropical', renderAstrologyDetail);
 *   registerDetailRenderer('vedic', renderVedicDetail);
 *   registerDetailRenderer('places', renderPlacesDetail);
 *   registerDetailRenderer('gk', renderGeneKeysDetail);
 *   registerDetailRenderer('timing', renderTimingDetail);
 *   registerDetailRenderer('bond', renderBondDetail);
 *
 * Renderer signature:
 *   (kind: string, id: string, ctx: object) => null | {
 *     label: string,
 *     title: string,
 *     pin?: { kind: string, id: string, related?: string[] } | null,
 *     editorialIds?: string[],
 *     sections?: Array<Node | string | null | false>
 *   }
 */

const LENS_STORAGE_KEY = 'obc_detail_lens_v1';
const VALID_LENSES = new Set(['hd', 'iching']);

const renderers = new Map();
let activeLens = readStoredLens();

function readStoredLens() {
  try {
    const raw = globalThis.localStorage?.getItem(LENS_STORAGE_KEY);
    if (raw && VALID_LENSES.has(raw)) return raw;
  } catch {}
  return 'hd';
}

export function registerDetailRenderer(scope, fn) {
  if (!scope || typeof fn !== 'function') {
    throw new TypeError('registerDetailRenderer(scope, fn) requires a scope name and function');
  }
  renderers.set(String(scope), fn);
}

export function unregisterDetailRenderer(scope) {
  renderers.delete(String(scope));
}

export function getDetailRenderer(scope) {
  return renderers.get(String(scope)) || null;
}

export function listDetailRenderers() {
  return [...renderers.keys()];
}

export function renderDetail(scope, kind, id, ctx) {
  const fn = renderers.get(String(scope));
  if (!fn) return null;
  return fn(String(kind), String(id), ctx) || null;
}

export function getLens() {
  return activeLens;
}

export function setLens(lens) {
  const next = VALID_LENSES.has(lens) ? lens : 'hd';
  activeLens = next;
  try {
    globalThis.localStorage?.setItem(LENS_STORAGE_KEY, next);
  } catch {}
  return activeLens;
}
