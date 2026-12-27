/**
 * Opt-in Peak-Chapter Digest — double opt-in, one-click unsubscribe, queue planner,
 * and daily Cron Trigger runner (`0 15 * * *`).
 *
 * Routes:
 *   GET  /api/digest           (and /api/v1/digest)   — status & queue summary (signed-in)
 *   POST /api/digest           (and /api/v1/digest)   — opt-in (`cadence: 'peaks'`) or opt-out (`'off'`)
 *   GET  /digest/confirm       ?token=...             — page with a Confirm button (changes nothing)
 *   POST /digest/confirm       ?token=...             — double-opt-in confirmation (the daily job plans)
 *   GET  /digest/unsubscribe   ?token=...             — page with an Unsubscribe button (changes nothing)
 *   POST /digest/unsubscribe   ?token=...             — unsubscribe; also RFC 8058 List-Unsubscribe-Post
 *   (GETs never change state: mail scanners prefetch links.)
 *
 * Cron:
 *   runDigestCron(env, ctx) wired into worker/index.js `scheduled(event, env, ctx)`.
 *
 * Guarantees:
 * - Zero mail before `confirmed_at` is set (double opt-in).
 * - Stateless domain-separated HMAC tokens bound to `obc_digest.token_hash`: confirm tokens
 *   cannot unsubscribe, unsubscribe tokens cannot confirm, and re-subscribing rotates `token_hash`.
 * - Free: own chapter peaks only (`peakScore >= 0.6`, `dateSpreadDays <= 3`), max 2 emails / 30 days.
 * - Personal & Open Beta: own + relational peaks (`relationship IS NOT NULL`), max 4 emails / 30 days.
 * - Strict deduplication via `PRIMARY KEY (user_id, item_id)` in `obc_digest_queue`; a relational
 *   item_id is `<overlap id>#<person id>`, so two followed people never share a row.
 * - Skipped rows (`cap` | `late` | `gone`) never count toward the 30-day cap.
 * - Zero emails on Quiet Sky or uncertain chapters (`dateSpreadDays > 3`).
 * - One email per chapter, naming each of its peaks.
 * - Exact deep links by reference, carrying no birth: a private `/timing?p=…#chapter=<id>` or
 *   `/bond?a.p=…&b.p=…#overlap=<id>`, which open where the reader's people are saved.
 * - Server-side `assertNeutralText` before any email leaves.
 */

import {
  buildEnvelope,
  buildBondEnvelope,
  peakScore,
  encodeShareUrl,
  assertNeutralText,
  limits
} from '@natal/contract';
import { SITE, getEmailFrom, isTestSite, siteOrigin } from './security.js';
import { loadContractCorpus, resolveEditorialIds } from './editorial.js';
import { collectMaskStrings } from './exports.js';
import { DEFAULT_PREFS, entitlementsForUserId } from './api.js';
import { formatHumanDate } from './readings.js';
import { errorKind, logEvent } from './log.js';

const DAY_MS = 86_400_000;
const DIGEST_MIN_PEAK_SCORE = 0.6;
const DIGEST_LEAD_DAYS = 3;
const DIGEST_LATE_DAYS = 7;
const DIGEST_REPLAN_HORIZON_DAYS = 30;
const DIGEST_PLAN_DAYS = 366;
const CONFIRM_RESEND_MS = 10 * 60 * 1000;
// These bound one cron run's envelope math and keep it under D1's 1,000 queries per run (about 8 per
// person planned and 8 per row sent); what is left over waits for the next day.
const DIGEST_REPLAN_PER_RUN = 50;  // people whose year is planned
const DIGEST_BONDS_PER_PLAN = 25;  // followed people planned per person
const DIGEST_SEND_PER_RUN = 60;    // due queue rows
const DIGEST_ROWS_PER_PERSON = 10; // of those, so one person's failing rows can't take every place

// A relational queue item is one overlap with one followed person. Overlap ids name only the two
// chapters, so two people with the same chapter would collide without the person id.
function relationalItemId(overlapId, personId) {
  return `${overlapId}#${personId}`;
}

function parseRelationalItemId(itemId) {
  const i = String(itemId).lastIndexOf('#');
  return i < 0 ? { anchorId: itemId, personId: null } : { anchorId: itemId.slice(0, i), personId: itemId.slice(i + 1) };
}
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const escHtml = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function nowInstantMs(env) {
  if (env?.NOW != null) {
    const ms = env.NOW instanceof Date ? env.NOW.getTime() : Date.parse(String(env.NOW));
    if (Number.isFinite(ms)) return ms;
  }
  return Date.now();
}

/** 'a', 'a and b', 'a, b and c'. */
function joinWords(words) {
  return words.length < 2 ? (words[0] || '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

function isoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function parseDayMs(dayStr) {
  return Date.parse(`${dayStr}T00:00:00Z`);
}

function addDaysIso(dayStr, days) {
  return isoDay(parseDayMs(dayStr) + days * DAY_MS);
}

function daysBetweenIso(fromDay, toDay) {
  return Math.round((parseDayMs(toDay) - parseDayMs(fromDay)) / DAY_MS);
}

function base64UrlEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(str) {
  const padded = String(str).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(str).length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function randomHex(numBytes = 32) {
  const bytes = new Uint8Array(numBytes);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function digestSecret(env) {
  if (env?.DIGEST_TOKEN_SECRET) return String(env.DIGEST_TOKEN_SECRET);
  // This code is public, so a built-in secret would let anyone forge these links: only a local test
  // run has one. Staging may borrow the sign-in secret; the real site must set its own.
  if (isTestSite(env) && env.BETTER_AUTH_SECRET) return String(env.BETTER_AUTH_SECRET);
  if (env?.LOCAL_TEST_MODE === 'true') return 'natal-dev-digest-secret';
  throw new Error('digest: DIGEST_TOKEN_SECRET is not set');
}

async function hmacSha256Hex(secret, message) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Derive a domain-separated signed token (`confirm` or `unsub`) from `(userId, tokenHash)`.
 * No plaintext token is ever stored in D1; re-subscribing rotates `token_hash` and invalidates
 * all previous confirm/unsubscribe links.
 */
export async function makeDigestToken(env, purpose, userId, tokenHash) {
  const sig = await hmacSha256Hex(digestSecret(env), `${purpose}:${userId}:${tokenHash}`);
  return `${purpose}.${base64UrlEncode(userId)}.${sig}`;
}

export async function verifyDigestToken(env, expectedPurpose, rawToken) {
  if (typeof rawToken !== 'string' || !rawToken) return null;
  const parts = rawToken.trim().split('.');
  if (parts.length !== 3) return null;
  const [purpose, encodedUser, sig] = parts;
  if (purpose !== expectedPurpose || !encodedUser || !/^[a-f0-9]{64}$/.test(sig)) return null;

  let userId;
  try {
    userId = base64UrlDecode(encodedUser);
  } catch {
    return null;
  }
  if (!userId || !env?.DB) return null;

  const row = await env.DB.prepare('SELECT * FROM obc_digest WHERE user_id = ?1')
    .bind(userId).first();
  if (!row || !row.token_hash) return null;

  let secret;
  try {
    secret = digestSecret(env);
  } catch {
    return null; // misconfigured: show "invalid link", never a 500
  }
  const expectedSig = await hmacSha256Hex(secret, `${expectedPurpose}:${userId}:${row.token_hash}`);
  if (!constantTimeEqual(sig, expectedSig)) return null;
  return row;
}

function savedRowToPerson(row) {
  const certainty = row.time_certainty || (row.time_unknown ? 'unknown' : 'exact');
  let time;
  if (certainty === 'unknown' || row.time_unknown) {
    time = { certainty: 'unknown' };
  } else if (certainty === 'approximate' && row.time_window_start && row.time_window_end) {
    time = { certainty: 'approximate', window: { start: row.time_window_start, end: row.time_window_end } };
  } else if (certainty === 'approximate') {
    time = { certainty: 'unknown' };
  } else if (row.birth_time && TIME_RE.test(row.birth_time)) {
    time = { certainty: 'exact', time: row.birth_time };
  } else {
    time = { certainty: 'unknown' };
  }
  const person = { date: row.birth_date, time, name: row.name };
  if (row.loc_lat != null && row.loc_lon != null) {
    person.lat = row.loc_lat;
    person.lon = row.loc_lon;
  }
  if (row.loc_timezone != null) person.utcOffset = row.loc_timezone;
  if (row.loc_iana) person.iana = row.loc_iana;
  if (row.loc_name) person.place = row.loc_name;
  return person;
}

async function loadSelfPersonRow(env, userId) {
  return env.DB.prepare(`
    SELECT p.*, m.time_certainty, m.time_window_start, m.time_window_end, m.relationship, m.is_self
    FROM people p
    INNER JOIN obc_person_meta m
      ON m.user_id = p.user_id AND m.person_id = p.id AND m.deleted_at IS NULL
    WHERE p.user_id = ?1 AND p.deleted_at IS NULL AND m.is_self = 1
    ORDER BY p.updated_at DESC
    LIMIT 1
  `).bind(userId).first();
}

/** People this user follows (Me and people without a relationship excluded), or just `personId`. */
async function loadFollowedBondRows(env, userId, personId = null) {
  const { results } = await env.DB.prepare(`
    SELECT p.*, m.time_certainty, m.time_window_start, m.time_window_end, m.relationship, m.is_self
    FROM people p
    INNER JOIN obc_person_meta m
      ON m.user_id = p.user_id AND m.person_id = p.id AND m.deleted_at IS NULL
    WHERE p.user_id = ?1 AND p.deleted_at IS NULL
      AND m.is_self = 0 AND m.relationship IS NOT NULL
      AND (?2 IS NULL OR p.id = ?2)
    ORDER BY p.id
  `).bind(userId, personId).all();
  return results || [];
}

/** Rows a write changed. */
const changed = (res) => Number(res?.meta?.changes ?? 0);

/**
 * An unfinished plan in `planned_through`: the day, then `>` and the id of the last followed person
 * reached, then `!` if someone could not be planned. Still sorts as its day, so it stays due.
 */
const UNFINISHED_PLAN_RE = /^\d{4}-\d{2}-\d{2}>([\w-]+)(!?)$/;

async function loadUserPrefs(env, userId) {
  if (!env?.DB || !userId) return { ...DEFAULT_PREFS };
  try {
    const row = await env.DB.prepare('SELECT prefs_json FROM obc_preferences WHERE user_id = ?1')
      .bind(userId).first();
    if (!row?.prefs_json) return { ...DEFAULT_PREFS };
    return { ...DEFAULT_PREFS, ...JSON.parse(row.prefs_json) };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

async function countSentLastWindow(env, userId, nowMs) {
  const cutoffIso = new Date(nowMs - limits.DIGEST_WINDOW_DAYS * DAY_MS).toISOString();
  const row = await env.DB.prepare(`
    SELECT COUNT(*) AS n FROM obc_digest_queue
    WHERE user_id = ?1 AND sent_at IS NOT NULL AND sent_at >= ?2
  `).bind(userId, cutoffIso).first();
  return Number(row?.n || 0);
}

// ---------------------------------------------------------------------------
// Email Delivery (SEND_EMAIL + local/test capture)
// ---------------------------------------------------------------------------

/**
 * `SEND_EMAIL.send()` error codes that mean the message was refused before sending
 * (developers.cloudflare.com/email-service/api/send-emails/workers-api). Not here, as either can
 * follow an accepted message: E_DELIVERY_FAILED, E_INTERNAL_SERVER_ERROR, and errors with no code.
 */
const REFUSED_SEND_CODES = new Set([
  'E_VALIDATION_ERROR', 'E_FIELD_MISSING', 'E_TOO_MANY_RECIPIENTS', 'E_TOO_MANY_ATTACHMENTS', 'E_CONTENT_TOO_LARGE',
  'E_SENDER_NOT_VERIFIED', 'E_SENDER_DOMAIN_NOT_AVAILABLE', 'E_SENDER_DOMAIN_NOT_CONFIGURED', 'E_EMAIL_SENDING_NOT_READY',
  'E_RECIPIENT_NOT_ALLOWED', 'E_RECIPIENT_PLAN_RESTRICTED', 'E_RECIPIENT_SUPPRESSED',
  'E_ACCOUNT_SUSPENDED', 'E_RATE_LIMIT_EXCEEDED', 'E_DAILY_LIMIT_EXCEEDED',
  'E_HEADER_NOT_ALLOWED', 'E_HEADER_USE_API_FIELD', 'E_HEADER_VALUE_INVALID', 'E_HEADER_VALUE_TOO_LONG',
  'E_HEADER_NAME_INVALID', 'E_HEADERS_TOO_LARGE', 'E_HEADERS_TOO_MANY'
]);

/** The mail service failed in a way that does not say whether it took the message. */
class MaybeAcceptedError extends Error {}

async function deliverEmail(env, message) {
  // Neutrality wall before any email leaves (masking person names/places passed in _mask)
  const mask = message._mask || [];
  assertNeutralText(message.subject, { mask });
  assertNeutralText(message.text, { mask });
  assertNeutralText(message.html, { mask });

  const wire = {
    to: message.to,
    from: { email: getEmailFrom(env), name: SITE.emailName },
    subject: message.subject,
    text: message.text,
    html: message.html,
    ...(message.headers ? { headers: message.headers } : {})
  };

  if (env?.SEND_EMAIL && typeof env.SEND_EMAIL.send === 'function') {
    try {
      await env.SEND_EMAIL.send(wire);
    } catch (err) {
      throw REFUSED_SEND_CODES.has(err?.code) ? err : new MaybeAcceptedError('send result unclear', { cause: err });
    }
    if (Array.isArray(env?.DIGEST_CAPTURE)) {
      env.DIGEST_CAPTURE.push({ ...wire, meta: message._meta || null });
    }
    return { delivered: true, transport: 'send_email' };
  }

  if (Array.isArray(env?.DIGEST_CAPTURE)) {
    env.DIGEST_CAPTURE.push({ ...wire, meta: message._meta || null });
  }

  if (env?.LOCAL_TEST_MODE === 'true' && env?.OAUTH_KV) {
    await env.OAUTH_KV.put(
      `natal:dev-digest-email:${String(wire.to).trim().toLowerCase()}`,
      JSON.stringify({ ...wire, capturedAt: new Date(nowInstantMs(env)).toISOString() }),
      { expirationTtl: 600 }
    );
    return { delivered: true, transport: 'kv_capture' };
  }

  if (Array.isArray(env?.DIGEST_CAPTURE)) {
    return { delivered: true, transport: 'memory_capture' };
  }

  // Staging/local without SEND_EMAIL bound: do not throw in dev, log cleanly.
  if (env?.STAGING === 'true' || env?.LOCAL_TEST_MODE === 'true') {
    return { delivered: true, transport: 'noop_dev' };
  }

  throw new Error('SEND_EMAIL binding is not configured.');
}

// ---------------------------------------------------------------------------
// Email Rendering (Calm plain-HTML + plain-text, corpus-grounded, deep link)
// ---------------------------------------------------------------------------

function buildConfirmEmail({ to, confirmUrl, unsubUrl }) {
  const subject = `Confirm peak-chapter emails from ${SITE.name}`;
  const text = [
    `You asked ${SITE.name} to email you when a major timing chapter is about to peak.`,
    '',
    'Confirm your subscription:',
    confirmUrl,
    '',
    'We only write when a real chapter peaks (never on a fixed schedule, and never on a quiet sky).',
    '',
    `If you did not request this, you can ignore this email or opt out here: ${unsubUrl}`
  ].join('\n');

  const html = [
    '<div style="font-family:system-ui,-apple-system,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#1a1714;background:#faf8f5">',
    `<h2 style="font-family:Georgia,serif;font-weight:500;margin:0 0 12px">Confirm peak-chapter emails</h2>`,
    `<p style="line-height:1.55">You asked ${escHtml(SITE.name)} to email you a few days before a major timing chapter peaks. We never email on a fixed schedule or on a quiet sky.</p>`,
    `<p style="margin:20px 0"><a href="${escHtml(confirmUrl)}" style="display:inline-block;background:#9a5e1c;color:#ffffff;text-decoration:none;padding:10px 20px;border-radius:8px">Confirm peak-chapter emails</a></p>`,
    `<p style="color:#6b6560;font-size:13px;line-height:1.5">If you didn't request this, ignore this message or <a href="${escHtml(unsubUrl)}" style="color:#6b6560">unsubscribe in one click</a>.</p>`,
    '</div>'
  ].join('');

  return {
    to,
    subject,
    text,
    html,
    headers: {
      'List-Unsubscribe': `<${unsubUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
    },
    _meta: { kind: 'confirm', confirmUrl, unsubUrl }
  };
}

export function buildPeakEmail({
  to,
  kind,
  headline,
  datesLine,
  tension,
  question,
  deepLink,
  lastNoteUrl,
  lastNoteDate,
  unsubUrl,
  mask
}) {
  const label = kind === 'relational_peak' ? 'RELATIONAL CHAPTER PEAK' : 'CHAPTER PEAK';
  const subject = `${SITE.name}: ${headline}`;
  const cleanQuestion = typeof question === 'string' ? question.trim() : '';
  const formattedNoteDate = lastNoteDate ? formatHumanDate(lastNoteDate) : null;

  const textLines = [
    label,
    headline,
    datesLine,
    '',
    tension
  ];
  if (cleanQuestion) {
    textLines.push('', cleanQuestion);
  }
  textLines.push('', `Open this chapter: ${deepLink}`);
  if (lastNoteUrl) {
    textLines.push(`Your last note (${formattedNoteDate || 'saved'}): ${lastNoteUrl}`);
  }
  textLines.push('', `Unsubscribe in one click: ${unsubUrl}`);

  const tensionMargin = cleanQuestion ? '0 0 14px' : '0 0 22px';
  const htmlParts = [
    '<div style="font-family:system-ui,-apple-system,sans-serif;max-width:540px;margin:0 auto;padding:24px;color:#1a1714;background:#faf8f5">',
    `<p style="font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#9a5e1c;margin:0 0 6px">${escHtml(label)}</p>`,
    `<h1 style="font-family:Georgia,serif;font-weight:500;font-size:24px;line-height:1.25;margin:0 0 6px">${escHtml(headline)}</h1>`,
    `<p style="font-size:14px;color:#6b6560;margin:0 0 18px">${escHtml(datesLine)}</p>`,
    `<p style="font-family:Georgia,serif;font-size:17px;line-height:1.6;margin:${tensionMargin}">${escHtml(tension)}</p>`
  ];
  if (cleanQuestion) {
    htmlParts.push(
      `<p style="font-family:Georgia,serif;font-style:italic;font-size:16px;line-height:1.55;color:#3d3833;margin:0 0 22px">${escHtml(cleanQuestion)}</p>`
    );
  }
  htmlParts.push(
    `<p style="margin:0 0 14px"><a href="${escHtml(deepLink)}" style="display:inline-block;background:#9a5e1c;color:#ffffff;text-decoration:none;padding:10px 20px;border-radius:8px">Open this chapter</a></p>`
  );
  if (lastNoteUrl) {
    htmlParts.push(
      `<p style="font-size:14px;margin:0 0 20px"><a href="${escHtml(lastNoteUrl)}" style="color:#9a5e1c">Revisit your last note${formattedNoteDate ? ` (${escHtml(formattedNoteDate)})` : ''}</a></p>`
    );
  }
  htmlParts.push(
    `<hr style="border:none;border-top:1px solid #e5e0da;margin:24px 0 12px"/>`,
    `<p style="font-size:12px;color:#6b6560;margin:0">Sent only when a timing chapter peaks. <a href="${escHtml(unsubUrl)}" style="color:#6b6560">Unsubscribe in one click</a>.</p>`,
    '</div>'
  );

  return {
    to,
    subject,
    text: textLines.join('\n'),
    html: htmlParts.join(''),
    headers: {
      'List-Unsubscribe': `<${unsubUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
    },
    _mask: mask,
    _meta: { kind, deepLink, lastNoteUrl, unsubUrl }
  };
}

// ---------------------------------------------------------------------------
// Planner (`planDigestForUser`)
// ---------------------------------------------------------------------------

/**
 * Plan the next 366 days of peak-chapter (and, for `own+relational`, relational overlap)
 * queue items for one user. Uses `INSERT OR IGNORE` so every item is planned once ever.
 * Followed people are taken DIGEST_BONDS_PER_PLAN at a time; the rest are planned on later days.
 */
export async function planDigestForUser(env, userId, nowInput = null) {
  if (!env?.DB || !userId) return { planned: 0, plannedThrough: null };

  const nowMs = nowInput != null
    ? (nowInput instanceof Date ? nowInput.getTime() : Date.parse(String(nowInput)))
    : nowInstantMs(env);
  const now = new Date(nowMs);
  const today = isoDay(nowMs);
  const horizonEnd = addDaysIso(today, DIGEST_PLAN_DAYS);
  const nowIso = now.toISOString();

  const selfRow = await loadSelfPersonRow(env, userId);
  if (!selfRow) {
    return { planned: 0, plannedThrough: null, reason: 'no_self_person' };
  }

  const entitlements = await entitlementsForUserId(env, userId);
  if (entitlements.digest === 'none') {
    return { planned: 0, plannedThrough: null, reason: 'digest_disabled' };
  }

  const prefs = await loadUserPrefs(env, userId);
  const houseSystem = prefs.houseSystem || 'whole-sign';
  const corpus = await loadContractCorpus(env);
  const mePerson = savedRowToPerson(selfRow);
  // Read before the followed people: whoever is added after this resets the plan again.
  const digest = await env.DB.prepare('SELECT planned_through, updated_at FROM obc_digest WHERE user_id = ?1').bind(userId).first();

  const timingEnv = buildEnvelope({
    kind: 'timing',
    person: mePerson,
    now,
    asOf: today,
    detail: 'full',
    houseSystem,
    scan: 'full',
    corpus
  });

  // Only peaks from tomorrow on: what is planned here is mailed tomorrow at the earliest.
  const writes = [];
  const plan = (itemId, kind, peak) => writes.push(env.DB.prepare(`
    INSERT OR IGNORE INTO obc_digest_queue (user_id, item_id, kind, send_on, sent_at, skipped)
    VALUES (?1, ?2, ?3, ?4, NULL, NULL)
  `).bind(userId, itemId, kind, addDaysIso(peak, -DIGEST_LEAD_DAYS)));

  for (const ch of timingEnv.data?.chapters || []) {
    if (ch.dateSpreadDays > limits.DIGEST_MAX_SPREAD_DAYS) continue;
    if (peakScore(ch) < DIGEST_MIN_PEAK_SCORE) continue;
    const upcomingPeaks = (ch.peaks || []).filter((p) => p > today && p <= horizonEnd).sort();
    if (!upcomingPeaks.length) continue;

    plan(ch.id, 'chapter_peak', upcomingPeaks[0]);
  }

  let skippedPeople = 0;
  let reached = null; // the last person of this batch, when there are more to come
  if (entitlements.digest === 'own+relational') {
    const followed = await loadFollowedBondRows(env, userId);
    const [, last = '', retry = ''] = UNFINISHED_PLAN_RE.exec(digest?.planned_through ?? '') ?? [];
    const left = followed.filter((p) => p.id > last);
    const batch = left.slice(0, DIGEST_BONDS_PER_PLAN);
    if (left.length > batch.length) reached = batch.at(-1).id;
    if (retry) skippedPeople = 1;
    for (const otherRow of batch) {
      let bondEnv;
      try {
        bondEnv = buildBondEnvelope({
          a: mePerson,
          b: savedRowToPerson(otherRow),
          context: otherRow.relationship,
          now,
          asOf: today,
          detail: 'full',
          houseSystem,
          entitlements,
          includeTiming: true,
          corpus
        });
      } catch (err) {
        logEvent('digest_bond_failed', errorKind(err));
        skippedPeople++; // one followed person's bad data must not stop the rest of the plan
        continue;
      }

      for (const ov of bondEnv.data?.timeline?.overlaps || []) {
        if (ov.dateSpreadDays > limits.DIGEST_MAX_SPREAD_DAYS) continue;
        if (!ov.peak || ov.peak <= today || ov.peak > horizonEnd) continue;
        plan(relationalItemId(ov.id, otherRow.id), 'relational_peak', ov.peak);
      }
    }
  }

  // More people to come: due again tomorrow, at the next batch. All reached but someone was
  // skipped: due again tomorrow, from the start.
  const plannedThrough = reached || skippedPeople ? today : horizonEnd;
  const progress = reached ? `${today}>${reached}${skippedPeople ? '!' : ''}` : plannedThrough;
  // Unless the plan was reset meanwhile (`replanDigestStatement`): then it stays due.
  writes.push(env.DB.prepare(
    'UPDATE obc_digest SET planned_through = ?1, updated_at = ?2 WHERE user_id = ?3 AND updated_at = ?4'
  ).bind(progress, nowIso, userId, digest?.updated_at ?? null));
  // One batch: the rows and the note of how far planning got are saved together.
  const results = await env.DB.batch(writes);
  const planned = results.slice(0, -1).reduce((n, res) => n + changed(res), 0);

  return { planned, plannedThrough };
}

// ---------------------------------------------------------------------------
// Daily Cron Runner (`0 15 * * *`)
// ---------------------------------------------------------------------------

/**
 * Scheduled cron handler (`0 15 * * *`).
 * 1. Drains up to DIGEST_SEND_PER_RUN due items from `obc_digest_queue`, enforcing late/gone/cap
 *    rules, corpus copy, exact chapter deep links, neutrality wall, and one-click unsubscribe
 *    headers. Each row is claimed (`sent_at`) before its email leaves and released only if the
 *    message was clearly not accepted, so nothing is mailed twice; a crash or an unclear error
 *    loses that one email.
 * 2. Then re-plans any confirmed opted-in user whose `planned_through` is unset or < 30 days ahead.
 *    Planning takes seconds of CPU per person, so it comes last: a run cut short has sent its mail.
 */
export async function runDigestCron(env, _ctx = null) {
  if (!env?.DB) {
    return { checkedUsers: 0, replanned: 0, sent: 0, skipped: { cap: 0, late: 0, gone: 0 }, leftDue: 0, errors: 0 };
  }

  const nowMs = nowInstantMs(env);
  const now = new Date(nowMs);
  const today = isoDay(nowMs);
  const nowIso = now.toISOString();
  const replanCutoff = addDaysIso(today, DIGEST_REPLAN_HORIZON_DAYS);
  const origin = env?.DIGEST_ORIGIN || siteOrigin(env);

  const stats = { checkedUsers: 0, replanned: 0, sent: 0, skipped: { cap: 0, late: 0, gone: 0 }, leftDue: 0, errors: 0 };

  await sendDueRows(env, { nowMs, now, today, nowIso, origin }, stats);
  await replanDueUsers(env, { now, nowIso, replanCutoff }, stats);
  return stats;
}

/** Plan the year of confirmed opted-in users whose horizon is < 30 days ahead, or was reset. */
async function replanDueUsers(env, { now, nowIso, replanCutoff }, stats) {
  const { results: optedUsers } = await env.DB.prepare(`
    SELECT d.user_id, d.planned_through, d.updated_at, d.token_hash, u.email
    FROM obc_digest d
    INNER JOIN "user" u ON u.id = d.user_id
    WHERE d.cadence = 'peaks' AND d.confirmed_at IS NOT NULL
  `).all();

  stats.checkedUsers = (optedUsers || []).length;
  // Least recently attempted first, capped per run; a failure records the attempt too, so people
  // whose planning keeps failing go to the back instead of taking every day's slots.
  const toReplan = (optedUsers || [])
    .filter((u) => !u.planned_through || u.planned_through < replanCutoff)
    .sort((x, y) => String(x.updated_at || '').localeCompare(String(y.updated_at || '')))
    .slice(0, DIGEST_REPLAN_PER_RUN);
  for (const u of toReplan) {
    try {
      await planDigestForUser(env, u.user_id, now);
      stats.replanned++;
    } catch (err) {
      logEvent('digest_plan_failed', errorKind(err));
      stats.errors++;
    }
    try {
      // Every attempt, even an early return, moves this person to the back of the line.
      await env.DB.prepare('UPDATE obc_digest SET updated_at = ?1 WHERE user_id = ?2')
        .bind(nowIso, u.user_id).run();
    } catch { /* ordering only */ }
  }
}

/** Mail the due queue rows of confirmed opted-in users. */
async function sendDueRows(env, { nowMs, now, today, nowIso, origin }, stats) {
  // Late rows go first, in one statement, so a backlog of them never takes the places of rows
  // that can still be sent.
  const late = await env.DB.prepare(`
    UPDATE obc_digest_queue SET skipped = 'late'
    WHERE send_on < ?1 AND sent_at IS NULL AND skipped IS NULL
      AND user_id IN (SELECT user_id FROM obc_digest WHERE cadence = 'peaks' AND confirmed_at IS NOT NULL)
  `).bind(addDaysIso(today, -DIGEST_LATE_DAYS)).run();
  stats.skipped.late = changed(late);

  const { results: dueRows } = await env.DB.prepare(`
    SELECT * FROM (
      SELECT q.user_id, q.item_id, q.kind, q.send_on, d.token_hash, u.email,
        COUNT(*) OVER () AS due,
        -- own chapters first: another person's bad data can't use up this person's places
        ROW_NUMBER() OVER (PARTITION BY q.user_id ORDER BY q.kind, q.send_on, q.item_id) AS nth
      FROM obc_digest_queue q
      INNER JOIN obc_digest d ON d.user_id = q.user_id
      INNER JOIN "user" u ON u.id = q.user_id
      WHERE q.send_on <= ?1
        AND q.sent_at IS NULL
        AND q.skipped IS NULL
        AND d.cadence = 'peaks'
        AND d.confirmed_at IS NOT NULL
    )
    WHERE nth <= ?3
    ORDER BY send_on ASC, item_id ASC
    LIMIT ?2
  `).bind(today, DIGEST_SEND_PER_RUN, DIGEST_ROWS_PER_PERSON).all();

  if (!dueRows || !dueRows.length) return;
  stats.leftDue = dueRows[0].due - dueRows.length;

  const corpus = await loadContractCorpus(env);

  // What one person's rows share, computed on first use: a shared peak needs only the bond it names.
  const loadUser = async (userId) => {
    const entitlements = await entitlementsForUserId(env, userId);
    const selfRow = await loadSelfPersonRow(env, userId);
    const houseSystem = (await loadUserPrefs(env, userId)).houseSystem || 'whole-sign';
    const mePerson = selfRow ? savedRowToPerson(selfRow) : null;
    let timingEnv = null;
    const bonds = new Map();
    return {
      userId,
      entitlements,
      mePerson,
      timing() {
        timingEnv ??= buildEnvelope({
          kind: 'timing',
          person: mePerson,
          now,
          asOf: today,
          detail: 'full',
          houseSystem,
          scan: 'full',
          corpus,
          origin
        });
        return timingEnv;
      },
      bond(otherRow) {
        if (!bonds.has(otherRow.id)) {
          bonds.set(otherRow.id, {
            otherRow,
            bondEnv: buildBondEnvelope({
              a: mePerson,
              b: savedRowToPerson(otherRow),
              context: otherRow.relationship,
              now,
              asOf: today,
              detail: 'full',
              houseSystem,
              entitlements,
              includeTiming: true,
              corpus,
              origin
            })
          });
        }
        return bonds.get(otherRow.id);
      }
    };
  };

  const markSkipped = async (userId, itemId, reason) => {
    await env.DB.prepare(
      'UPDATE obc_digest_queue SET skipped = ?1 WHERE user_id = ?2 AND item_id = ?3 AND sent_at IS NULL'
    ).bind(reason, userId, itemId).run();
    stats.skipped[reason]++;
  };

  let user = null;
  const processRow = async (row) => {
    if (!row.email) {
      await markSkipped(row.user_id, row.item_id, 'gone');
      return;
    }

    if (user?.userId !== row.user_id) user = await loadUser(row.user_id);
    const { entitlements, mePerson } = user;

    if (!mePerson) {
      await markSkipped(row.user_id, row.item_id, 'gone');
      return;
    }

    if (row.kind === 'relational_peak' && entitlements.digest !== 'own+relational') {
      await markSkipped(row.user_id, row.item_id, 'gone');
      return;
    }

    // Rolling 30-day cap: skipped rows never count
    const sentRecently = await countSentLastWindow(env, row.user_id, nowMs);
    if (sentRecently >= entitlements.digestMaxPerWindow) {
      await markSkipped(row.user_id, row.item_id, 'cap');
      return;
    }

    let emailSpec = null;
    const unsubToken = await makeDigestToken(env, 'unsub', row.user_id, row.token_hash);
    const unsubUrl = `${origin}/digest/unsubscribe?token=${encodeURIComponent(unsubToken)}`;

    // Find user's last note anchored to this chapter / overlap
    const { anchorId, personId } = row.kind === 'relational_peak'
      ? parseRelationalItemId(row.item_id)
      : { anchorId: row.item_id, personId: null };
    const lastNote = await env.DB.prepare(`
      SELECT id, anchor_date, updated_at FROM obc_notes
      WHERE user_id = ?1 AND anchor_id = ?2 AND deleted_at IS NULL
      ORDER BY updated_at DESC LIMIT 1
    `).bind(row.user_id, anchorId).first();
    const lastNoteUrl = lastNote ? `${origin}/notebook?anchor=${encodeURIComponent(anchorId)}` : null;
    const lastNoteDate = lastNote?.anchor_date || (lastNote?.updated_at ? String(lastNote.updated_at).slice(0, 10) : null);

    if (row.kind === 'chapter_peak') {
      const timingEnv = user.timing();
      const ch = (timingEnv.data?.chapters || []).find((c) => c.id === row.item_id);
      if (!ch || ch.dateSpreadDays > limits.DIGEST_MAX_SPREAD_DAYS || peakScore(ch) < DIGEST_MIN_PEAK_SCORE) {
        await markSkipped(row.user_id, row.item_id, 'gone');
        return;
      }

      const resolvedEd = await resolveEditorialIds([ch.editorialId], env);
      const edEntry = Object.values(resolvedEd.entries || {})[0] || null;
      const leadLens = ch.lenses?.[0]?.label || ch.editorialId;
      const startLabel = formatHumanDate(ch.start);
      const endLabel = formatHumanDate(ch.end);
      // A chapter can peak more than once: its one email names each peak still to come (today's
      // too: a send can run on the day), in date order. Peaks already past are not news; only when
      // all are past (a late send) does the one it was planned for stand alone.
      const allPeaks = [...new Set(ch.peaks || [])].sort();
      const plannedPeak = addDaysIso(row.send_on, DIGEST_LEAD_DAYS);
      const coming = allPeaks.filter((p) => p >= today);
      // The coming peak nearest the planned one (birth data corrected since can move it by a day).
      const away = (peak) => Math.abs(Date.parse(peak) - Date.parse(plannedPeak));
      const pool = coming.length ? coming : allPeaks;
      const nearest = pool.length ? pool.reduce((a, b) => (away(b) < away(a) ? b : a)) : null;
      const peakLabel = nearest ? formatHumanDate(nearest) : null;
      const peakWords = joinWords((coming.length ? coming : [nearest].filter(Boolean)).map((p) => formatHumanDate(p)));

      const headline = edEntry?.headline || leadLens;
      const datesLine = !peakLabel ? `${startLabel} – ${endLabel}`
        : `${startLabel} – ${endLabel} · peaks ${peakWords}`;
      const tension = edEntry?.tension || `${leadLens} reaches its peak around ${peakLabel || startLabel}.`;
      const question = edEntry?.question || null;
      // By reference, like a shared peak's link: a forwarded email gives away no birth. The reader's
      // Me is saved in their account, where the link opens.
      const timingUrl = encodeShareUrl({ route: 'timing', ref: timingEnv.subject.ref, private: true, origin });
      const deepLink = `${timingUrl}#chapter=${encodeURIComponent(ch.id)}`;

      emailSpec = buildPeakEmail({
        to: row.email,
        kind: 'chapter_peak',
        headline,
        datesLine,
        tension,
        question,
        deepLink,
        lastNoteUrl,
        lastNoteDate,
        unsubUrl,
        mask: collectMaskStrings(timingEnv)
      });
    } else if (row.kind === 'relational_peak') {
      // Bad data throws here: counted as an error and retried until 'late'.
      let match = null;
      for (const otherRow of await loadFollowedBondRows(env, row.user_id, personId)) {
        const bond = user.bond(otherRow);
        const ov = (bond.bondEnv.data?.timeline?.overlaps || []).find((x) => x.id === anchorId);
        if (ov) {
          match = { ov, ...bond };
          break;
        }
      }
      if (!match || match.ov.dateSpreadDays > limits.DIGEST_MAX_SPREAD_DAYS) {
        await markSkipped(row.user_id, row.item_id, 'gone');
        return;
      }

      const { ov, otherRow, bondEnv } = match;
      const otherName = otherRow.name || 'your connection';
      const startLabel = formatHumanDate(ov.start);
      const endLabel = formatHumanDate(ov.end);
      const peakLabel = formatHumanDate(ov.peak);
      const headline = `Shared timing peak with ${otherName}`;
      const datesLine = `${startLabel} – ${endLabel} · peaks ${peakLabel}`;
      const tension = ov.distinctCauses === 2
        ? `Two separate timing chapters overlap between your chart and ${otherName}'s chart around ${peakLabel}.`
        : `One shared planetary cycle reaches both your chart and ${otherName}'s chart around ${peakLabel}.`;
      const question = null;
      // By reference, so a forwarded email gives away nobody's birth: the reader has both people saved.
      const [refA, refB] = bondEnv.subject.map((s) => s.ref);
      const bondUrl = encodeShareUrl({ route: 'bond', refA, refB, private: true, origin });
      const deepLink = `${bondUrl}#overlap=${encodeURIComponent(ov.id)}`;

      emailSpec = buildPeakEmail({
        to: row.email,
        kind: 'relational_peak',
        headline,
        datesLine,
        tension,
        question,
        deepLink,
        lastNoteUrl,
        lastNoteDate,
        unsubUrl,
        mask: collectMaskStrings(bondEnv)
      });
    } else {
      await markSkipped(row.user_id, row.item_id, 'gone');
      return;
    }

    const claim = await env.DB.prepare(`
      UPDATE obc_digest_queue SET sent_at = ?1
      WHERE user_id = ?2 AND item_id = ?3 AND sent_at IS NULL AND skipped IS NULL
    `).bind(nowIso, row.user_id, row.item_id).run();
    if (!changed(claim)) return; // another run has it

    try {
      await deliverEmail(env, emailSpec);
      stats.sent++;
    } catch (err) {
      stats.errors++;
      if (err instanceof MaybeAcceptedError) {
        logEvent('digest_send_unclear', errorKind(err.cause));
        return; // it may have gone out: keep the claim rather than mail it twice
      }
      logEvent('digest_send_failed', errorKind(err));
      // Give the row back so tomorrow's cron can retry while within 7 days.
      await env.DB.prepare(
        'UPDATE obc_digest_queue SET sent_at = NULL WHERE user_id = ?1 AND item_id = ?2 AND sent_at = ?3'
      ).bind(row.user_id, row.item_id, nowIso).run();
    }
  };

  // Person by person (each one's rows stay oldest first), so only one person's charts are held in memory.
  const byUser = Map.groupBy(dueRows, (row) => row.user_id);
  for (const row of [...byUser.values()].flat()) {
    try {
      await processRow(row);
    } catch (err) {
      logEvent('digest_item_failed', errorKind(err));
      // One person's bad data must not stop everyone else's mail; the row retries until 'late'.
      stats.errors++;
    }
  }
}

// ---------------------------------------------------------------------------
// HTTP Handlers: /api/digest, /digest/confirm, /digest/unsubscribe
// ---------------------------------------------------------------------------

/** `GET` / `POST` `/api/digest` (and `/api/v1/digest`) */
export async function handleDigestApi(request, env, session) {
  if (!session?.user?.id) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (!env?.DB) {
    return Response.json({ error: 'db_unavailable' }, { status: 503 });
  }

  const userId = session.user.id;
  const nowMs = nowInstantMs(env);
  const nowIso = new Date(nowMs).toISOString();
  const entitlements = await entitlementsForUserId(env, userId);

  if (request.method === 'GET') {
    const row = await env.DB.prepare('SELECT * FROM obc_digest WHERE user_id = ?1')
      .bind(userId).first();
    const sentLast30Days = await countSentLastWindow(env, userId, nowMs);
    const queuedRow = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM obc_digest_queue WHERE user_id = ?1 AND sent_at IS NULL AND skipped IS NULL'
    ).bind(userId).first();

    return Response.json({
      cadence: row?.cadence || 'off',
      confirmed: Boolean(row?.confirmed_at),
      confirmedAt: row?.confirmed_at ?? null,
      plannedThrough: row?.planned_through?.slice(0, 10) ?? null,
      entitlement: entitlements.digest,
      maxPer30Days: entitlements.digestMaxPerWindow,
      sentLast30Days,
      queuedCount: Number(queuedRow?.n || 0)
    }, { status: 200 });
  }

  if (request.method !== 'POST') {
    return Response.json({ error: 'method_not_allowed' }, { status: 405, headers: { allow: 'GET, POST' } });
  }

  const ct = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (ct !== 'application/json') {
    return Response.json({ error: 'expected application/json' }, { status: 415 });
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'invalid_json' }, { status: 400 });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return Response.json({ error: 'invalid_json' }, { status: 400 });
  }

  const cadence = body.cadence;
  if (cadence !== 'peaks' && cadence !== 'off') {
    return Response.json(
      { error: 'invalid_cadence', message: 'cadence must be "peaks" or "off".' },
      { status: 400 }
    );
  }

  if (cadence === 'off') {
    await env.DB.prepare(
      "UPDATE obc_digest SET cadence = 'off', confirmed_at = NULL, updated_at = ?1 WHERE user_id = ?2"
    ).bind(nowIso, userId).run();
    return Response.json({ cadence: 'off', confirmed: false }, { status: 200 });
  }

  // cadence === 'peaks': requires email + synced "me" person
  const userRow = await env.DB.prepare('SELECT email FROM "user" WHERE id = ?1')
    .bind(userId).first();
  const email = userRow?.email || session.user.email || null;
  if (!email) {
    return Response.json(
      { error: 'missing_email', message: 'A verified email address is required for peak-chapter emails.' },
      { status: 400 }
    );
  }

  const selfRow = await loadSelfPersonRow(env, userId);
  if (!selfRow) {
    return Response.json(
      { error: 'no_self_person', message: 'Save your own birth chart ("me") before enabling the peak-chapter digest.' },
      { status: 400 }
    );
  }

  const existing = await env.DB.prepare('SELECT cadence, confirmed_at, updated_at FROM obc_digest WHERE user_id = ?1')
    .bind(userId).first();
  if (existing?.cadence === 'peaks' && existing.confirmed_at) {
    // Already on: keep the confirmation and the token, so sent emails' unsubscribe links still work.
    return Response.json(
      {
        cadence: 'peaks',
        confirmed: true,
        pendingConfirmation: false,
        entitlement: entitlements.digest,
        maxPer30Days: entitlements.digestMaxPerWindow
      },
      { status: 200 }
    );
  }

  if (existing?.cadence === 'peaks' && !existing.confirmed_at && existing.updated_at
      && nowMs - Date.parse(existing.updated_at) < CONFIRM_RESEND_MS) {
    // A confirmation went out minutes ago: don't mail again (and don't break that link).
    return Response.json(
      {
        cadence: 'peaks',
        confirmed: false,
        pendingConfirmation: true,
        emailSent: false,
        entitlement: entitlements.digest,
        maxPer30Days: entitlements.digestMaxPerWindow,
        message: 'Check your email to confirm peak-chapter digest notifications.'
      },
      { status: 200 }
    );
  }

  const tokenHash = await sha256Hex(randomHex(32));
  await env.DB.prepare(`
    INSERT INTO obc_digest (user_id, cadence, confirmed_at, token_hash, planned_through, updated_at)
    VALUES (?1, 'peaks', NULL, ?2, NULL, ?3)
    ON CONFLICT (user_id) DO UPDATE SET
      cadence = 'peaks',
      confirmed_at = NULL,
      token_hash = excluded.token_hash,
      planned_through = NULL,
      updated_at = excluded.updated_at
  `).bind(userId, tokenHash, nowIso).run();

  const url = new URL(request.url);
  const origin = env?.DIGEST_ORIGIN || url.origin;
  try {
    const confirmToken = await makeDigestToken(env, 'confirm', userId, tokenHash);
    const unsubToken = await makeDigestToken(env, 'unsub', userId, tokenHash);
    const confirmUrl = `${origin}/digest/confirm?token=${encodeURIComponent(confirmToken)}`;
    const unsubUrl = `${origin}/digest/unsubscribe?token=${encodeURIComponent(unsubToken)}`;
    await deliverEmail(env, buildConfirmEmail({ to: email, confirmUrl, unsubUrl }));
  } catch (err) {
    // Nothing was sent, so the resend guard must not hold the next try back.
    await env.DB.prepare("UPDATE obc_digest SET updated_at = '1970-01-01T00:00:00.000Z' WHERE user_id = ?1")
      .bind(userId).run();
    throw err;
  }

  return Response.json(
    {
      cadence: 'peaks',
      confirmed: false,
      pendingConfirmation: true,
      emailSent: true,
      entitlement: entitlements.digest,
      maxPer30Days: entitlements.digestMaxPerWindow,
      message: 'Check your email to confirm peak-chapter digest notifications.'
    },
    { status: 200 }
  );
}

const DIGEST_PAGE_STYLE = [
  'body{font-family:system-ui,-apple-system,sans-serif;background:#faf8f5;color:#1a1714;margin:0;padding:48px 20px}',
  'main{max-width:460px;margin:0 auto;background:#fff;border:1px solid #e5e0da;border-radius:12px;padding:28px}',
  'h1{font-family:Georgia,serif;font-weight:500;font-size:24px;margin:0 0 12px}',
  'p{line-height:1.6;color:#3d3833;margin:0 0 22px}',
  '.btn{display:inline-block;background:#9a5e1c;color:#fff;text-decoration:none;border:0;padding:10px 18px;border-radius:8px;font:inherit;cursor:pointer}'
].join('');

function renderStatusHtml({ title, heading, body, ctaHref = '/settings', ctaLabel = 'Open settings', status = 200 }) {
  const html = [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${escHtml(title)} — ${escHtml(SITE.name)}</title>`,
    `<style>${DIGEST_PAGE_STYLE}</style>`,
    '</head><body>',
    '<main>',
    `<h1>${escHtml(heading)}</h1>`,
    `<p>${escHtml(body)}</p>`,
    `<a class="btn" href="${escHtml(ctaHref)}">${escHtml(ctaLabel)}</a>`,
    '</main></body></html>'
  ].join('');
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store'
    }
  });
}

function renderActionHtml({ title, heading, body, action, buttonLabel }) {
  const html = [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="robots" content="noindex">',
    `<title>${escHtml(title)} — ${escHtml(SITE.name)}</title>`,
    `<style>${DIGEST_PAGE_STYLE}</style>`,
    '</head><body>',
    '<main>',
    `<h1>${escHtml(heading)}</h1>`,
    `<p>${escHtml(body)}</p>`,
    `<form method="post" action="${escHtml(action)}">`,
    `<button class="btn" type="submit">${escHtml(buttonLabel)}</button>`,
    '</form></main></body></html>'
  ].join('');
  return new Response(html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
  });
}

function wantsJson(request) {
  return (request.headers.get('accept') || '').toLowerCase().includes('application/json');
}

/** `GET /digest/confirm?token=...` — double-opt-in confirmation */
export async function handleDigestConfirm(request, env) {
  if (request.method !== 'GET' && request.method !== 'POST') {
    return Response.json({ error: 'method_not_allowed' }, { status: 405, headers: { allow: 'GET, POST' } });
  }
  const url = new URL(request.url);
  const token = url.searchParams.get('token') || '';
  const row = await verifyDigestToken(env, 'confirm', token);

  if (!row || row.cadence !== 'peaks') {
    if (wantsJson(request)) {
      return Response.json({ error: 'invalid_token', message: 'Invalid or expired confirmation link.' }, { status: 400 });
    }
    return renderStatusHtml({
      title: 'Link expired',
      heading: 'This confirmation link is invalid or expired',
      body: 'Turn peak-chapter emails on again from Settings to receive a fresh confirmation link.',
      status: 400
    });
  }

  // Mail scanners prefetch links: a GET only shows a button; the POST confirms.
  if (request.method === 'GET') {
    return renderActionHtml({
      title: 'Confirm peak-chapter emails',
      heading: 'Confirm peak-chapter emails',
      body: 'Press the button to start getting an email a few days before a major timing chapter peaks.',
      action: url.pathname + url.search,
      buttonLabel: 'Confirm'
    });
  }

  const nowIso = new Date(nowInstantMs(env)).toISOString();

  if (!row.confirmed_at) {
    await env.DB.prepare(
      'UPDATE obc_digest SET confirmed_at = ?1, updated_at = ?1 WHERE user_id = ?2'
    ).bind(nowIso, row.user_id).run();
    // planned_through is still NULL, so the next daily job plans the year.
  }

  if (wantsJson(request)) {
    return Response.json({
      confirmed: true,
      confirmedAt: row.confirmed_at || nowIso
    }, { status: 200 });
  }

  return renderStatusHtml({
    title: 'Digest confirmed',
    heading: 'Peak-chapter emails are on',
    body: 'We will email you a few days before a major timing chapter peaks — never on a fixed schedule and never on a quiet sky.',
    ctaHref: '/timing',
    ctaLabel: 'View your timing',
    status: 200
  });
}

/** `GET` / `POST` `/digest/unsubscribe?token=...` — one-click unsubscribe (RFC 8058) */
export async function handleDigestUnsubscribe(request, env) {
  if (request.method !== 'GET' && request.method !== 'POST') {
    return Response.json({ error: 'method_not_allowed' }, { status: 405, headers: { allow: 'GET, POST' } });
  }
  const url = new URL(request.url);
  const token = url.searchParams.get('token') || '';
  const row = await verifyDigestToken(env, 'unsub', token);

  if (!row) {
    if (wantsJson(request)) {
      return Response.json({ error: 'invalid_token', message: 'Invalid unsubscribe link.' }, { status: 400 });
    }
    return renderStatusHtml({
      title: 'Invalid link',
      heading: 'This unsubscribe link is invalid',
      body: 'You can manage peak-chapter emails anytime in your account Settings.',
      status: 400
    });
  }

  // RFC 8058: the one-click action is the POST; a GET (which mail scanners send) only shows a button.
  if (request.method === 'GET') {
    return renderActionHtml({
      title: 'Unsubscribe',
      heading: 'Stop peak-chapter emails?',
      body: 'Press the button and we will send you no more peak-chapter emails.',
      action: url.pathname + url.search,
      buttonLabel: 'Unsubscribe'
    });
  }

  const nowIso = new Date(nowInstantMs(env)).toISOString();
  await env.DB.prepare(
    "UPDATE obc_digest SET cadence = 'off', confirmed_at = NULL, updated_at = ?1 WHERE user_id = ?2"
  ).bind(nowIso, row.user_id).run();

  if (wantsJson(request)) {
    return Response.json({ unsubscribed: true, cadence: 'off' }, { status: 200 });
  }

  return renderStatusHtml({
    title: 'Unsubscribed',
    heading: 'You are unsubscribed',
    body: 'You will not receive any more peak-chapter emails. You can turn them back on anytime in Settings.',
    status: 200
  });
}
