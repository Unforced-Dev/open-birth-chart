// Ported from open-human-design@6b619a4 worker/sync.js
/**
 * People sync — LWW deltas with tombstones.
 *
 *   POST /api/sync  { since?: ISO, changes?: [PersonRecord] }
 *     → { now: ISO, changes: [PersonRecord incl. tombstones since `since`] }
 *
 * Per-record last-write-wins: an incoming change applies iff its updatedAt
 * is newer than the stored row's. Accepted writes are re-stamped with
 * server time so the cursor clock is trustworthy. Tombstones (deletedAt)
 * propagate like edits; a strictly newer live write revives a tombstone and
 * counts against the live cap.
 *
 * One push is one `DB.batch()`: a person and its certainty row are saved together or not at all.
 * A half-saved approximate time would read back as exact, and the retry would skip it as not newer.
 * Another device can write between this push's read and its batch, so every statement checks the
 * stored stamp again: the people row must be older than the edit, and everything that follows from
 * it (certainty, Me) runs only if the people row took this push's stamp.
 *
 * Live rows are capped at MAX_PEOPLE_FREE (100 on every plan) and all
 * rows at MAX_ROWS (10x), with body capped at 256 KB.
 *
 * /api/sync also carries obc_person_meta, obc_preferences and obc_notes.
 */

export const MAX_PEOPLE_FREE = 100;
export const MAX_ROWS = MAX_PEOPLE_FREE * 10; // live + tombstones (~100 B each once cleared)
export const MAX_BODY_BYTES = 256 * 1024;
// A pull looks this far behind the client's cursor. A row is stamped just before its batch commits,
// so another device can pull between the two and get a cursor newer than the row. D1 ends a batch
// after 30 s; a row sent twice is harmless (clients keep it only if it is newer).
export const CURSOR_OVERLAP_MS = 60_000;

const HHMM_RE = /^([01]?\d|2[0-3]):[0-5]\d$/;
const WINDOW_RE = /^([01]?\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?$/;
const VALID_CERTAINTIES = new Set(['exact', 'approximate', 'unknown']);
const VALID_RELATIONSHIPS = new Set(['self', 'partner', 'romantic', 'family', 'friend', 'cofounder', 'other']);

function padTime(hhmm) {
  const [h, m] = String(hhmm).split(':');
  return `${h.padStart(2, '0')}:${m}`;
}

function windowMidpoint(start, end) {
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  const sMin = sh * 60 + sm;
  let eMin = eh * 60 + em;
  if (eMin <= sMin) eMin += 1440;
  const mid = Math.floor((sMin + eMin) / 2) % 1440;
  return `${String(Math.floor(mid / 60)).padStart(2, '0')}:${String(mid % 60).padStart(2, '0')}`;
}

function parseTimeMeta(raw) {
  if (raw == null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const certainty = raw.certainty;
  if (typeof certainty !== 'string' || !VALID_CERTAINTIES.has(certainty)) return undefined;
  const rawStart = raw.windowStart !== undefined ? raw.windowStart : raw.window?.start;
  const rawEnd = raw.windowEnd !== undefined ? raw.windowEnd : raw.window?.end;
  if (certainty === 'approximate') {
    // An approximate time without a full window is no time at all: store it as unknown,
    // so readers of `people` alone (Open HD) never take the nominal 12:00 as known.
    if (rawStart == null || rawEnd == null) {
      return { certainty: 'unknown', windowStart: null, windowEnd: null };
    }
    // `<input type=time>` can carry seconds; keep HH:MM.
    if (typeof rawStart !== 'string' || !WINDOW_RE.test(rawStart) || typeof rawEnd !== 'string' || !WINDOW_RE.test(rawEnd)) {
      return undefined;
    }
    return { certainty: 'approximate', windowStart: padTime(rawStart), windowEnd: padTime(rawEnd) };
  }
  return { certainty, windowStart: null, windowEnd: null };
}

/**
 * The optional obc_person_meta fields of a live wire record. A field that is absent or not
 * valid comes back `undefined` and is treated as not sent, so one odd value (an old
 * relationship string, a malformed window) never blocks the rest of the person's edit.
 * (The app always sends HH:MM windows: the contract formats them on save.)
 */
export function readPersonMeta(c) {
  const time = c.time != null ? parseTimeMeta(c.time) : undefined;
  const relationship = c.relationship === null || (typeof c.relationship === 'string' && VALID_RELATIONSHIPS.has(c.relationship))
    ? c.relationship
    : undefined;
  const isSelf = typeof c.isSelf === 'boolean' ? c.isSelf : undefined;
  return { time, relationship, isSelf, present: time !== undefined || relationship !== undefined || isSelf !== undefined };
}

/** Statements that turn a row older than `incoming` into a tombstone: keep id + time, clear everything personal (including obc_person_meta). */
function tombstoneStatements(db, userId, id, now, incoming) {
  return [
    db.prepare(`
      UPDATE people SET name = '', birth_date = '', birth_time = '', time_unknown = 0,
        loc_lat = NULL, loc_lon = NULL, loc_timezone = NULL, loc_iana = NULL, loc_name = NULL,
        ai_access = 0, updated_at = ?1, deleted_at = ?1
      WHERE user_id = ?2 AND id = ?3 AND updated_at < ?4
    `).bind(now, userId, id, incoming),
    db.prepare(`
      UPDATE obc_person_meta SET time_window_start = NULL, time_window_end = NULL,
        relationship = NULL, is_self = 0, updated_at = ?1, deleted_at = ?1
      WHERE user_id = ?2 AND person_id = ?3
        AND EXISTS (SELECT 1 FROM people WHERE user_id = ?2 AND id = ?3 AND updated_at = ?1)
    `).bind(now, userId, id),
    // Their private calendar address goes for good: bringing the person back does not reopen it.
    db.prepare(`
      UPDATE obc_calendar_tokens SET revoked_at = ?1
      WHERE user_id = ?2 AND person_id = ?3 AND revoked_at IS NULL
        AND EXISTS (SELECT 1 FROM people WHERE user_id = ?2 AND id = ?3 AND updated_at = ?1)
    `).bind(now, userId, id)
  ];
}

/**
 * Clear Me from everyone but `id`, so at most one person is Me. Bumps people.updated_at too, so
 * every client pulls the change instead of pushing the old Me back. Runs after `id` itself is
 * written, and only if that write took (its row carries the stamp `now`).
 */
export function clearOtherSelfStatements(db, userId, id, now) {
  return [
    db.prepare(`
      UPDATE people SET updated_at = ?1
      WHERE user_id = ?2 AND id != ?3 AND id IN (
        SELECT person_id FROM obc_person_meta
        WHERE user_id = ?2 AND person_id != ?3 AND is_self = 1 AND deleted_at IS NULL
      ) AND EXISTS (SELECT 1 FROM people WHERE user_id = ?2 AND id = ?3 AND updated_at = ?1)
    `).bind(now, userId, id),
    db.prepare(`
      UPDATE obc_person_meta SET is_self = 0, updated_at = ?1
      WHERE user_id = ?2 AND person_id != ?3 AND is_self = 1 AND deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM people WHERE user_id = ?2 AND id = ?3 AND updated_at = ?1)
    `).bind(now, userId, id)
  ];
}

/**
 * Make the digest plan due again because of the people `ids`, written at `now`: their shared peaks
 * are not in it. `updated_at` moves too, so a plan being made right now sees it is out of date.
 */
export function replanDigestStatement(db, userId, ids, now) {
  return db.prepare(`
    UPDATE obc_digest SET planned_through = NULL, updated_at = ?1
    WHERE user_id = ?2 AND confirmed_at IS NOT NULL
      AND EXISTS (SELECT 1 FROM people WHERE user_id = ?2 AND updated_at = ?1 AND id IN (SELECT value FROM json_each(?3)))
  `).bind(now, userId, JSON.stringify(ids));
}

/** What a chart is computed from: a change here makes a different chart. */
function birthKey(r) {
  return JSON.stringify([
    r.birth_date, r.birth_time, Number(r.time_unknown || 0), r.loc_lat ?? null, r.loc_lon ?? null,
    r.loc_timezone ?? null, r.loc_iana ?? null, r.time_certainty ?? null,
    r.time_window_start ?? null, r.time_window_end ?? null
  ]);
}

/**
 * Drop the digest emails still waiting that were planned from a birth written over at `now`, so the
 * next plan (`replanDigestStatement`) puts them on the new chart's peaks. A new Me (`self`) takes all
 * of them, since every shared peak is planned from Me too; a followed person (`people`) takes only
 * the shared peaks with them. Sent and skipped rows stay: nothing is mailed twice.
 */
export function digestBirthStatements(db, userId, { self = [], people = [] }, now) {
  const writes = [];
  if (self.length) {
    writes.push(db.prepare(`
      DELETE FROM obc_digest_queue
      WHERE user_id = ?2 AND sent_at IS NULL AND skipped IS NULL
        AND EXISTS (SELECT 1 FROM people WHERE user_id = ?2 AND updated_at = ?1 AND id IN (SELECT value FROM json_each(?3)))
    `).bind(now, userId, JSON.stringify(self)));
  }
  if (people.length) {
    // A shared peak's item id ends in '#' and the person's id.
    writes.push(db.prepare(`
      DELETE FROM obc_digest_queue
      WHERE user_id = ?2 AND sent_at IS NULL AND skipped IS NULL AND kind = 'relational_peak'
        AND EXISTS (
          SELECT 1 FROM people p
          WHERE p.user_id = ?2 AND p.updated_at = ?1 AND p.id IN (SELECT value FROM json_each(?3))
            AND substr(obc_digest_queue.item_id, -length(p.id) - 1) = '#' || p.id
        )
    `).bind(now, userId, JSON.stringify(people)));
  }
  return writes;
}

function rowToWire(r) {
  if (r.deleted_at) return { id: r.id, updatedAt: r.updated_at, deletedAt: r.deleted_at };
  const certainty = r.time_certainty || (r.time_unknown ? 'unknown' : 'exact');
  const time = certainty === 'approximate'
    ? { certainty: 'approximate', windowStart: r.time_window_start ?? null, windowEnd: r.time_window_end ?? null }
    : { certainty };
  return {
    id: r.id,
    name: r.name,
    birthDate: r.birth_date,
    birthTime: r.birth_time,
    timeUnknown: !!r.time_unknown,
    time,
    relationship: r.relationship ?? null,
    isSelf: Boolean(r.is_self),
    location: (r.loc_lat != null || r.loc_name || r.loc_iana) ? {
      lat: r.loc_lat,
      lon: r.loc_lon,
      timezone: r.loc_timezone,
      iana: r.loc_iana,
      name: r.loc_name
    } : null,
    aiAccess: !!r.ai_access,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    deletedAt: null
  };
}

const isNum = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const optNum = (v, min, max) => v == null || isNum(v, min, max);
const optStr = (v, max) => v == null || (typeof v === 'string' && v.length <= max);
const isStamp = (v) => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));

function validDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function validLocation(l) {
  if (l == null) return true;
  return typeof l === 'object' && !Array.isArray(l) &&
    optNum(l.lat, -90, 90) && optNum(l.lon, -180, 180) && optNum(l.timezone, -14, 14) &&
    optStr(l.iana, 64) && (l.iana == null || /^[A-Za-z0-9_+\-\/]+$/.test(l.iana)) &&
    optStr(l.name, 2000); // place labels are stored cut to 200
}

/** 'tombstone' | 'live' | null (rejected). */
export function classifyChange(c) {
  if (!c || typeof c !== 'object' || typeof c.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(c.id)) return null;
  if (c.updatedAt != null && !isStamp(c.updatedAt)) return null;
  if (c.deletedAt) return isStamp(c.deletedAt) ? 'tombstone' : null;
  const parsedTime = readPersonMeta(c).time ?? null;
  const hasValidBirthTime = typeof c.birthTime === 'string' && HHMM_RE.test(c.birthTime);
  const canDeriveBirthTime = c.birthTime == null && parsedTime != null && parsedTime.certainty !== 'exact';
  const ok = typeof c.name === 'string' && c.name.length <= 200 &&
    validDate(c.birthDate) &&
    (hasValidBirthTime || canDeriveBirthTime) &&
    validLocation(c.location) &&
    (c.createdAt == null || isStamp(c.createdAt));
  return ok ? 'live' : null;
}

export async function handleSync(env, session, request) {
  if (Number(request.headers.get('content-length') || 0) > MAX_BODY_BYTES) {
    return Response.json({ error: 'request too large' }, { status: 413 });
  }
  let body;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
      return Response.json({ error: 'request too large' }, { status: 413 });
    }
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return Response.json({ error: 'invalid JSON' }, { status: 400 });
  }

  const userId = session.user.id;
  const since = isStamp(body.since) ? new Date(body.since).toISOString() : '';
  const changes = Array.isArray(body.changes) ? body.changes.slice(0, 200) : [];
  const classified = changes.map((c) => [classifyChange(c), c]).filter(([kind]) => kind);

  let total = 0;
  let live = 0;
  const stored = new Map(); // id → what we hold, kept current as this push is applied
  if (classified.length) {
    const [counts, rows] = await env.DB.batch([
      env.DB.prepare('SELECT COUNT(*) AS total, COALESCE(SUM(deleted_at IS NULL), 0) AS live FROM people WHERE user_id = ?1')
        .bind(userId),
      // One JSON parameter: D1 allows 100 bound parameters, a push up to 200 ids.
      env.DB.prepare(`
        SELECT p.id, p.updated_at, p.deleted_at, p.birth_date, p.birth_time, p.time_unknown,
               p.loc_lat, p.loc_lon, p.loc_timezone, p.loc_iana,
               m.time_certainty, m.time_window_start, m.time_window_end, m.relationship, m.is_self,
               m.deleted_at AS meta_deleted_at
        FROM people p
        LEFT JOIN obc_person_meta m
          ON m.user_id = p.user_id AND m.person_id = p.id
        WHERE p.user_id = ?1 AND p.id IN (SELECT value FROM json_each(?2))
      `).bind(userId, JSON.stringify(classified.map(([, c]) => c.id)))
    ]);
    ({ total, live } = counts.results[0]);
    for (const row of rows.results) stored.set(row.id, row);
  }

  // The old Me's own edit goes first: once a new Me takes over, that row carries this push's stamp and
  // the edit (AI access off, say) would look older than it.
  const editsOldMe = ([, c]) => Boolean(stored.get(c.id)?.is_self) && c.isSelf !== true;
  classified.sort((a, b) => editsOldMe(b) - editsOldMe(a));

  const now = new Date().toISOString();
  const writes = [];
  const followed = []; // people who gained or changed a relationship
  const newSelf = [];  // Me, when its birth changed or it became Me
  const reborn = [];   // followed people whose birth changed

  for (const [kind, c] of classified) {
    const existing = stored.get(c.id);

    // LWW: apply iff strictly newer than what we hold
    // (compare normalized ISO: isStamp accepts any Date.parse-able string)
    const incoming = c.updatedAt ? new Date(c.updatedAt).toISOString() : '';
    if (existing && incoming <= existing.updated_at) continue;

    if (kind === 'tombstone') {
      if (!existing) continue; // never synced, nothing to propagate
      writes.push(...tombstoneStatements(env.DB, userId, c.id, now, incoming));
      if (existing.deleted_at == null) live = Math.max(0, live - 1);
      stored.set(c.id, { ...existing, updated_at: now, deleted_at: now, meta_deleted_at: now });
      continue;
    }

    // A strictly newer live write revives a
    // tombstoned row. A new row or a revival counts against the live cap.
    if (!existing || existing.deleted_at != null) {
      if (live >= MAX_PEOPLE_FREE) continue;
      if (!existing && total >= MAX_ROWS) continue;
      live++;
      if (!existing) total++;
    }

    const meta = readPersonMeta(c);
    const parsedTime = meta.time ?? null;
    const hasMeta = meta.present;

    // Nominal birth_time & time_unknown compatibility:
    // people.time_unknown = 1 ONLY when certainty = 'unknown' (never 1 for 'approximate').
    const birthTime = typeof c.birthTime === 'string' && HHMM_RE.test(c.birthTime)
      ? c.birthTime
      : (parsedTime?.certainty === 'approximate' && parsedTime.windowStart && parsedTime.windowEnd
        ? windowMidpoint(parsedTime.windowStart, parsedTime.windowEnd)
        : '12:00');
    const hasLiveMeta = existing && existing.time_certainty != null && existing.meta_deleted_at == null;
    // An unreadable `time` never writes meta. people.time_unknown then follows the stored
    // certainty, so the two tables agree; with nothing stored, a claimed-approximate time is
    // unknown (never the nominal time as known) and any other label falls back to timeUnknown.
    const timeInvalid = c.time != null && meta.time === undefined;
    const timeUnknown = parsedTime
      ? (parsedTime.certainty === 'unknown' ? 1 : 0)
      : timeInvalid && hasLiveMeta
        ? (existing.time_certainty === 'unknown' ? 1 : 0)
        : ((timeInvalid && c.time?.certainty === 'approximate') || c.timeUnknown ? 1 : 0);

    writes.push(env.DB.prepare(`
      INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown,
                          loc_lat, loc_lon, loc_timezone, loc_iana, loc_name,
                          ai_access, created_at, updated_at, deleted_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, NULL)
      ON CONFLICT (user_id, id) DO UPDATE SET
        name = excluded.name,
        birth_date = excluded.birth_date,
        birth_time = excluded.birth_time,
        time_unknown = excluded.time_unknown,
        loc_lat = excluded.loc_lat,
        loc_lon = excluded.loc_lon,
        loc_timezone = excluded.loc_timezone,
        loc_iana = excluded.loc_iana,
        loc_name = excluded.loc_name,
        ai_access = excluded.ai_access,
        updated_at = excluded.updated_at,
        deleted_at = NULL
      WHERE people.updated_at < ?15
    `).bind(
      userId, c.id,
      c.name || 'Unnamed',
      c.birthDate,
      birthTime,
      timeUnknown,
      c.location?.lat ?? null,
      c.location?.lon ?? null,
      c.location?.timezone ?? null,
      c.location?.iana ?? null,
      c.location?.name?.slice(0, 200) ?? null,
      c.aiAccess ? 1 : 0,
      c.createdAt || now,
      now,                       // server-stamped LWW clock
      incoming
    ));
    const next = {
      ...existing, id: c.id, updated_at: now, deleted_at: null,
      birth_date: c.birthDate, birth_time: birthTime, time_unknown: timeUnknown,
      loc_lat: c.location?.lat ?? null, loc_lon: c.location?.lon ?? null,
      loc_timezone: c.location?.timezone ?? null, loc_iana: c.location?.iana ?? null
    };

    if (hasMeta) {
      const certainty = parsedTime
        ? parsedTime.certainty
        : (hasLiveMeta ? existing.time_certainty : (timeUnknown ? 'unknown' : 'exact'));
      const windowStart = parsedTime
        ? parsedTime.windowStart
        : (hasLiveMeta && certainty === 'approximate' ? existing.time_window_start : null);
      const windowEnd = parsedTime
        ? parsedTime.windowEnd
        : (hasLiveMeta && certainty === 'approximate' ? existing.time_window_end : null);
      const relationship = meta.relationship !== undefined
        ? meta.relationship
        : (hasLiveMeta ? (existing.relationship ?? null) : null);
      const isSelf = meta.isSelf !== undefined
        ? (meta.isSelf ? 1 : 0)
        : (hasLiveMeta ? (existing.is_self ? 1 : 0) : 0);

      const before = hasLiveMeta && existing.deleted_at == null && !existing.is_self ? existing.relationship : null;
      if (relationship && !isSelf && relationship !== before) followed.push(c.id);

      if (isSelf === 1) {
        writes.push(...clearOtherSelfStatements(env.DB, userId, c.id, now));
        for (const [id, row] of stored) if (row.is_self) stored.set(id, { ...row, is_self: 0, updated_at: now });
      }

      writes.push(env.DB.prepare(`
        INSERT INTO obc_person_meta (
          user_id, person_id, time_certainty, time_window_start, time_window_end,
          relationship, is_self, updated_at, deleted_at
        )
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL
        WHERE EXISTS (SELECT 1 FROM people WHERE user_id = ?1 AND id = ?2 AND updated_at = ?8)
        ON CONFLICT (user_id, person_id) DO UPDATE SET
          time_certainty = excluded.time_certainty,
          time_window_start = excluded.time_window_start,
          time_window_end = excluded.time_window_end,
          relationship = excluded.relationship,
          is_self = excluded.is_self,
          updated_at = excluded.updated_at,
          deleted_at = NULL
      `).bind(
        userId, c.id, certainty, windowStart, windowEnd, relationship, isSelf, now
      ));
      Object.assign(next, {
        time_certainty: certainty, time_window_start: windowStart, time_window_end: windowEnd,
        relationship, is_self: isSelf, meta_deleted_at: null
      });
    } else if (hasLiveMeta && !timeInvalid) {
      // Legacy Open HD client omitting meta fields: NEVER wipe existing obc_person_meta!
      // Only re-derive certainty if the legacy client explicitly changed birthTime or timeUnknown.
      const prevTimeUnknown = existing.time_unknown ? 1 : 0;
      const timeChanged = existing.birth_time !== birthTime || prevTimeUnknown !== timeUnknown;
      // A new exact time replaces unknown, or an approximate window whose nominal time changed.
      const certainty = !timeChanged ? null
        : timeUnknown === 1 ? 'unknown'
          : existing.time_certainty === 'unknown' || (existing.time_certainty === 'approximate' && existing.birth_time !== birthTime) ? 'exact'
            : null;
      if (certainty) {
        writes.push(env.DB.prepare(`
          UPDATE obc_person_meta
          SET time_certainty = ?4, time_window_start = NULL, time_window_end = NULL, updated_at = ?1
          WHERE user_id = ?2 AND person_id = ?3
            AND EXISTS (SELECT 1 FROM people WHERE user_id = ?2 AND id = ?3 AND updated_at = ?1)
        `).bind(now, userId, c.id, certainty));
        Object.assign(next, { time_certainty: certainty, time_window_start: null, time_window_end: null });
      }
    }
    // The digest plan was made from the old birth: its waiting emails go and it is made again.
    const wasLive = existing && existing.deleted_at == null && existing.meta_deleted_at == null;
    const birthChanged = !wasLive || birthKey(existing) !== birthKey(next);
    if (next.is_self && (birthChanged || !existing.is_self)) newSelf.push(c.id);
    else if (!next.is_self && next.relationship && birthChanged) reborn.push(c.id);
    stored.set(c.id, next);
  }

  writes.push(...digestBirthStatements(env.DB, userId, { self: newSelf, people: reborn }, now));
  const replan = [...new Set([...followed, ...newSelf, ...reborn])];
  if (replan.length) writes.push(replanDigestStatement(env.DB, userId, replan, now));
  if (writes.length) await env.DB.batch(writes);

  // Delta pull: everything newer than the client's cursor (incl. tombstones) with obc_person_meta joined.
  const from = since && new Date(Math.max(0, Date.parse(since) - CURSOR_OVERLAP_MS)).toISOString();
  const { results } = await env.DB.prepare(`
    SELECT p.*, m.time_certainty, m.time_window_start, m.time_window_end, m.relationship, m.is_self
    FROM people p
    LEFT JOIN obc_person_meta m
      ON m.user_id = p.user_id AND m.person_id = p.id AND m.deleted_at IS NULL
    WHERE p.user_id = ?1 AND (p.updated_at > ?2 OR m.updated_at > ?2)
    ORDER BY p.updated_at
  `).bind(userId, from).all();

  return Response.json({ now, changes: results.map(rowToWire) });
}
