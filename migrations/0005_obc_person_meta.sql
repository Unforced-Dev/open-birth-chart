-- 0005_obc_person_meta.sql
-- Birth-time certainty and relationship, beside the shared people row (which has only time_unknown).
-- Compatibility rule: people.birth_time holds the nominal time (the stated time, the window midpoint,
-- or '12:00' when unknown); people.time_unknown = 1 only when certainty = 'unknown'.
CREATE TABLE IF NOT EXISTS "obc_person_meta" (
  "user_id"           TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "person_id"         TEXT NOT NULL,
  "time_certainty"    TEXT NOT NULL DEFAULT 'exact',   -- 'exact' | 'approximate' | 'unknown'
  "time_window_start" TEXT,                            -- HH:MM local, approximate only
  "time_window_end"   TEXT,                            -- HH:MM local, approximate only (may wrap midnight)
  "relationship"      TEXT,                            -- 'romantic' | 'friend' | 'family' | 'cofounder' | NULL
  "is_self"           INTEGER NOT NULL DEFAULT 0,
  "updated_at"        TEXT NOT NULL,                   -- LWW key, server-stamped
  "deleted_at"        TEXT,
  PRIMARY KEY ("user_id", "person_id")
);
