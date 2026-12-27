/**
 * Per-minute request limits, kept in better-auth's D1 `rateLimit` table.
 *
 * Windows are 60 s for everyone: better-auth deletes rows older than its own longest window
 * (60 s) whenever one of its counters resets, so a longer one would be forgotten early.
 * A database error lets the request through and logs it.
 */
import { errorKind, logEvent } from './log.js';

export const RATE_WINDOW_MS = 60_000;

/**
 * Who is calling, from Cloudflare's own header, or null (local and test requests).
 * IPv6 is cut to its /64, the block one home connection gets, and an IPv4-mapped address becomes
 * the IPv4 one: the same keys better-auth uses for sign-in.
 */
export function clientIp(request) {
  const ip = (request.headers.get('cf-connecting-ip') || '').trim().toLowerCase();
  if (!ip.includes(':')) return ip || null;
  let host;
  try {
    host = new URL(`http://[${ip}]/`).hostname.slice(1, -1); // canonical: compressed, hex only
  } catch {
    return ip;
  }
  const [left, right] = host.split('::').map((side) => (side ? side.split(':') : []));
  const groups = right ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  if (groups.slice(0, 5).every((g) => g === '0') && groups[5] === 'ffff') {
    return groups.slice(6).flatMap((g) => [parseInt(g, 16) >> 8, parseInt(g, 16) & 255]).join('.');
  }
  return groups.map((g, i) => (i < 4 ? g.padStart(4, '0') : '0000')).join(':');
}

/**
 * Delete finished windows: their keys hold visitors' addresses, and nothing else is sure to clear
 * them. `askday:…:<UTC day>` rows (Ask's mock mode) are stamped with the end of their day, so they
 * last until that day is over.
 */
export async function pruneRateLimits(env, nowMs = Date.now()) {
  if (!env?.DB) return;
  try {
    await env.DB.prepare('DELETE FROM "rateLimit" WHERE "lastRequest" <= ?1').bind(nowMs - RATE_WINDOW_MS).run();
  } catch (err) {
    logEvent('rate_limit_prune_failed', errorKind(err));
  }
}

/** Count one request against `key`. Returns null when allowed, else the seconds to wait. */
export async function overRateLimit(env, key, limit, nowMs = Date.now()) {
  if (!env?.DB || env.DISABLE_RATE_LIMIT === 'true') return null;
  let row;
  try {
    // One atomic upsert: count and window reset happen in the same statement, so
    // parallel requests cannot all read a count under the limit.
    row = await env.DB.prepare(`
      INSERT INTO "rateLimit" ("id", "key", "count", "lastRequest") VALUES (?1, ?1, 1, ?2)
      ON CONFLICT ("key") DO UPDATE SET
        "count" = CASE WHEN ?2 - "lastRequest" >= ?3 THEN 1 ELSE "count" + 1 END,
        "lastRequest" = CASE WHEN ?2 - "lastRequest" >= ?3 THEN ?2 ELSE "lastRequest" END
      RETURNING "count", "lastRequest"
    `).bind(key, nowMs, RATE_WINDOW_MS).first();
  } catch (err) {
    logEvent('rate_limit_unavailable', errorKind(err));
    return null;
  }
  if (!row || Number(row.count) <= limit) return null;
  return Math.max(1, Math.ceil((RATE_WINDOW_MS - (nowMs - Number(row.lastRequest || 0))) / 1000));
}
