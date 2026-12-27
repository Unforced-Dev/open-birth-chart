-- 0009_obc_digest.sql
CREATE TABLE IF NOT EXISTS "obc_digest" (
  "user_id"        TEXT PRIMARY KEY REFERENCES "user"("id") ON DELETE CASCADE,
  "cadence"        TEXT NOT NULL DEFAULT 'off',        -- 'off' | 'peaks'
  "confirmed_at"   TEXT,                               -- double opt-in; no mail before this is set
  "token_hash"     TEXT NOT NULL,                      -- sha256 of the unsubscribe token
  "planned_through" TEXT,                              -- YYYY-MM-DD: the queue is planned up to this day
  "updated_at"     TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS "obc_digest_queue" (
  "user_id"    TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "item_id"    TEXT NOT NULL,                          -- chapter id, or bond-overlap id
  "kind"       TEXT NOT NULL,                          -- 'chapter_peak' | 'relational_peak'
  "send_on"    TEXT NOT NULL,                          -- YYYY-MM-DD (UTC)
  "sent_at"    TEXT,                                   -- set when mailed
  "skipped"    TEXT,                                   -- 'cap' | 'late' | 'gone'; set instead of sent_at
  PRIMARY KEY ("user_id", "item_id")
);
CREATE INDEX IF NOT EXISTS "idx_obc_digest_due" ON "obc_digest_queue"("send_on", "sent_at", "skipped");
