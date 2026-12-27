-- 0008_obc_readings.sql
CREATE TABLE IF NOT EXISTS "obc_readings" (
  "id"              TEXT PRIMARY KEY,                  -- 'rd_' + 16 base32 chars
  "user_id"         TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "workflow"        TEXT NOT NULL,                     -- 'chapter_deep_dive' | 'bond_synthesis'
  "person_id"       TEXT NOT NULL,
  "other_person_id" TEXT,
  "anchor_id"       TEXT NOT NULL,                     -- chapter id, or bond id
  "input_hash"      TEXT NOT NULL,                     -- sha256 of the canonical request
  "month"           TEXT NOT NULL,                     -- YYYY-MM (UTC) the reading counts against
  "status"          TEXT NOT NULL,                     -- 'pending' | 'done' | 'failed'
  "started_at"      TEXT NOT NULL,                     -- last time it went pending (stale after 120 s)
  "body_json"       TEXT,                              -- the validated reading; NULL until done
  "provenance_json" TEXT NOT NULL,                     -- engine, contract, corpus, model
  "created_at"      TEXT NOT NULL,
  UNIQUE ("user_id", "input_hash")
);
CREATE INDEX IF NOT EXISTS "idx_obc_readings_user_month" ON "obc_readings"("user_id", "month", "status");
