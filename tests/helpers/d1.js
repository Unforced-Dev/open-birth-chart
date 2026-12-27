/**
 * In-memory D1 on `node:sqlite` with every migration applied.
 *
 * `batch()` is a real transaction, like D1: one failing statement rolls all of them back.
 * `failWhen(sql => boolean)` makes the next matching statement throw once.
 * `beforeNextWrite(fn)` runs `fn` once before the next write, to interleave another request.
 * `stats.queries` counts round trips (a batch is one, as in Cloudflare's per-invocation limit);
 * `stats.statements` counts every statement run, batched or not.
 */
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MIGRATIONS = fileURLToPath(new URL('../../migrations/', import.meta.url));

export function makeD1({ users = ['u-1'] } = {}) {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort()) {
    raw.exec(readFileSync(`${MIGRATIONS}/${f}`, 'utf8'));
  }
  const stamp = '2026-01-01T00:00:00.000Z';
  for (const id of users) {
    raw.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)')
      .run(id, id, `${id}@example.test`, stamp, stamp);
  }
  const stats = { queries: 0, statements: 0 };
  let fail = null;
  let beforeWrite = null;
  // Runs once, just before the next write (single statement or batch) reaches the database.
  const pause = async (writes) => {
    if (!beforeWrite || !writes) return;
    const fn = beforeWrite;
    beforeWrite = null;
    await fn();
  };
  const isWrite = (sql) => /^\s*(insert|update|delete)\b/i.test(sql);
  const exec = (sql, params, mode) => {
    stats.statements++;
    if (fail?.(sql)) {
      fail = null;
      throw new Error('D1_ERROR: transient');
    }
    const stmt = raw.prepare(sql);
    if (mode === 'first') return stmt.get(...params) ?? null;
    if (mode === 'run') { const r = stmt.run(...params); return { success: true, results: [], meta: { changes: Number(r.changes) } }; }
    return { success: true, results: stmt.all(...params), meta: { changes: 0, last_row_id: 0 } };
  };
  const statement = (sql, params = []) => ({
    bind: (...p) => statement(sql, p),
    async first() { stats.queries++; return exec(sql, params, 'first'); },
    async all() { stats.queries++; return exec(sql, params, 'all'); },
    async run() { await pause(isWrite(sql)); stats.queries++; return exec(sql, params, 'run'); },
    writes: isWrite(sql),
    execInBatch: () => exec(sql, params, /^\s*(select|with)\b|\breturning\b/i.test(sql) ? 'all' : 'run')
  });
  return {
    raw,
    stats,
    failWhen(match) { fail = match; },
    beforeNextWrite(fn) { beforeWrite = fn; },
    resetStats() { stats.queries = 0; stats.statements = 0; },
    prepare: (sql) => statement(sql),
    async batch(statements) {
      await pause(statements.some((s) => s.writes));
      stats.queries++;
      raw.exec('BEGIN');
      try {
        const out = statements.map((s) => s.execInBatch());
        raw.exec('COMMIT');
        return out;
      } catch (err) {
        raw.exec('ROLLBACK');
        throw err;
      }
    }
  };
}

/** Insert a person (and certainty row) directly. */
export function seedPerson(db, { userId = 'u-1', id, name, date = '1991-05-18', time = '04:20', aiAccess = 1, certainty = 'exact', isSelf = 0, now = '2026-01-01T00:00:00.000Z' }) {
  db.raw.prepare(`INSERT INTO people (user_id, id, name, birth_date, birth_time, time_unknown, loc_lat, loc_lon, loc_timezone, loc_iana, loc_name, ai_access, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 40.015, -105.2705, -6, 'America/Denver', 'Boulder, CO', ?, ?, ?)`)
    .run(userId, id, name, date, time, certainty === 'unknown' ? 1 : 0, aiAccess, now, now);
  db.raw.prepare('INSERT INTO obc_person_meta (user_id, person_id, time_certainty, is_self, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(userId, id, certainty, isSelf, now);
}
