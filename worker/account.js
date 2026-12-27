/**
 * Your whole account (`/api/account`): a copy of everything in it, and deleting it.
 *
 *   GET     → what the account holds, as one JSON document
 *   DELETE  → everything gone: AIs disconnected, then every row, in that order. Needs a sign-in from the
 *             last few minutes (403 `sign_in_again` otherwise), so an open laptop is not enough.
 */

import { errorKind, logEvent } from './log.js';

const FRESH_SIGN_IN_MS = 15 * 60 * 1000; // as long as a sign-in link lasts

export async function handleAccount(env, session, request) {
  if (!env?.DB) return Response.json({ error: 'db_unavailable' }, { status: 503 });
  try {
    if (request.method === 'GET') return await exportAccount(env, session);
    if (request.method === 'DELETE') return await deleteAccount(env, session);
  } catch (err) {
    logEvent(request.method === 'GET' ? 'account_export_failed' : 'account_delete_failed', errorKind(err));
    return Response.json(
      { error: 'temporarily_unavailable', message: request.method === 'GET'
        ? 'Your data can’t be read right now. Try again in a minute.'
        : 'Your account could not be deleted just now. Try again in a minute.' },
      { status: 503, headers: { 'retry-after': '30' } }
    );
  }
  return Response.json({ error: 'method_not_allowed' }, { status: 405, headers: { allow: 'GET, DELETE' } });
}

/** Every AI connection of this person, however many pages of them there are. */
async function allGrants(env, userId) {
  const grants = [];
  let cursor;
  do {
    const page = await env.OAUTH_PROVIDER.listUserGrants(userId, cursor ? { cursor } : undefined);
    grants.push(...(page.items || []));
    cursor = page.cursor && page.cursor !== cursor ? page.cursor : null;
  } while (cursor);
  return grants;
}

async function deleteAccount(env, session) {
  const { id: userId, email } = session.user;
  const signedInAt = new Date(session.session?.createdAt ?? 0).getTime();
  if (!(new Date(env.NOW ?? Date.now()).getTime() - signedInAt < FRESH_SIGN_IN_MS)) {
    return Response.json({ error: 'sign_in_again', message: 'Sign in again to delete your account.' }, { status: 403 });
  }
  // The AIs first: they live in another store, so if one can't be disconnected nothing is deleted yet
  // and trying again finishes the job.
  for (const grant of await allGrants(env, userId)) await env.OAUTH_PROVIDER.revokeGrant(grant.id, userId);
  // Deleting the user takes every row that refers to it: people, notes, preferences, readings, peak
  // emails, calendar addresses and sessions. Usage counts and unused sign-in links don't refer to it.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM "usage" WHERE user_id = ?1').bind(userId),
    env.DB.prepare(`DELETE FROM "verification" WHERE json_valid(value) AND json_extract(value, '$.email') = ?1 COLLATE NOCASE`).bind(email ?? ''),
    env.DB.prepare('DELETE FROM "user" WHERE id = ?1').bind(userId)
  ]);
  return Response.json({ deleted: true });
}

const parsed = (json) => {
  try { return JSON.parse(json); } catch { return json ?? null; }
};

async function exportAccount(env, session) {
  const { id: userId, email } = session.user;
  const rows = async (sql) => (await env.DB.prepare(sql).bind(userId).all()).results;
  const [people, notes, prefs, readings, digest, calendars, grants] = await Promise.all([
    rows(`SELECT p.id, p.name, p.birth_date, p.birth_time, p.time_unknown, p.loc_name, p.loc_lat, p.loc_lon, p.loc_iana, p.loc_timezone,
            p.ai_access, p.created_at, p.updated_at, m.time_certainty, m.time_window_start, m.time_window_end, m.relationship, m.is_self
          FROM people p LEFT JOIN obc_person_meta m ON m.user_id = p.user_id AND m.person_id = p.id AND m.deleted_at IS NULL
          WHERE p.user_id = ?1 AND p.deleted_at IS NULL ORDER BY p.created_at`),
    rows(`SELECT id, person_id, other_person_id, anchor_kind, anchor_id, anchor_date, body, author, ai_client, ai_access, created_at, updated_at
          FROM obc_notes WHERE user_id = ?1 AND deleted_at IS NULL ORDER BY created_at`),
    rows('SELECT prefs_json FROM obc_preferences WHERE user_id = ?1'),
    rows(`SELECT id, workflow, person_id, other_person_id, anchor_id, body_json, created_at
          FROM obc_readings WHERE user_id = ?1 AND status = 'done' ORDER BY created_at`),
    rows('SELECT cadence, confirmed_at FROM obc_digest WHERE user_id = ?1'),
    rows('SELECT person_id, created_at FROM obc_calendar_tokens WHERE user_id = ?1 AND revoked_at IS NULL'),
    env.OAUTH_PROVIDER ? allGrants(env, userId) : []
  ]);
  return Response.json({
    exportedAt: new Date(env.NOW ?? Date.now()).toISOString(),
    account: { email: email ?? null },
    people: people.map((p) => ({
      id: p.id,
      name: p.name,
      birthDate: p.birth_date,
      birthTime: p.time_unknown || p.time_certainty === 'approximate' ? null : p.birth_time,
      timeCertainty: p.time_certainty ?? (p.time_unknown ? 'unknown' : 'exact'),
      ...(p.time_certainty === 'approximate' ? { timeWindow: [p.time_window_start, p.time_window_end] } : {}),
      place: p.loc_name, lat: p.loc_lat, lon: p.loc_lon, timeZone: p.loc_iana, utcOffset: p.loc_timezone,
      relationship: p.relationship ?? null,
      isMe: Boolean(p.is_self),
      aiCanSee: Boolean(p.ai_access),
      createdAt: p.created_at,
      updatedAt: p.updated_at
    })),
    notes: notes.map((n) => ({
      id: n.id, personId: n.person_id, otherPersonId: n.other_person_id,
      about: n.anchor_kind ? { kind: n.anchor_kind, id: n.anchor_id } : null, date: n.anchor_date,
      text: n.body, writtenBy: n.author === 'ai' ? (n.ai_client || 'AI') : 'you',
      aiCanRead: Boolean(n.ai_access), createdAt: n.created_at, updatedAt: n.updated_at
    })),
    readings: readings.map((r) => ({
      id: r.id, kind: r.workflow, personId: r.person_id, otherPersonId: r.other_person_id, about: r.anchor_id,
      createdAt: r.created_at, reading: parsed(r.body_json)
    })),
    preferences: prefs[0] ? parsed(prefs[0].prefs_json) : {},
    peakEmails: { on: digest[0]?.cadence === 'peaks' && Boolean(digest[0].confirmed_at) },
    calendarAddresses: calendars.map((c) => ({ personId: c.person_id, createdAt: c.created_at })),
    connectedAIs: grants.map((g) => ({
      name: g.metadata?.clientName ?? g.clientId,
      allowed: g.scope ?? [],
      connectedAt: g.createdAt ? new Date(g.createdAt * 1000).toISOString() : null
    }))
  });
}
