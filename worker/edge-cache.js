/**
 * Keys for the Cloudflare edge cache (`caches.default`).
 *
 * The key carries a version, so a rendering or engine change is seen at once instead of when the
 * old copy expires. Bump EDGE_CACHE_VERSION when the output of a cached route changes without an
 * engine bump. Only pass a query string that belongs in the key.
 */
import { ENGINE_VERSION } from '@natal/contract';

export const EDGE_CACHE_VERSION = 3;

export function edgeCache() {
  return typeof caches !== 'undefined' && caches?.default ? caches.default : null;
}

export function edgeCacheKey(origin, pathname, search = '') {
  return new Request(`${origin}/_edge/${ENGINE_VERSION}-${EDGE_CACHE_VERSION}${pathname}${search}`, { method: 'GET' });
}
