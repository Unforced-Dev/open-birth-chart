-- 0010_obc_calendar_tokens.sql
-- Private calendar addresses: /api/timing.ics?token=<opaque>. Only the SHA-256 of a token is kept;
-- the token itself is shown once, when it is made, and can't be read back from here.
-- Each address belongs to one saved person (the API resolves "me" to that person when it is made),
-- so marking someone else as "me" later never changes whose calendar an address opens.
-- No last-used column: a calendar app polls for years, and a poll should not write.
--
-- Rollback (every private address stops working; nothing else reads this table):
--   DROP TABLE IF EXISTS "obc_calendar_tokens";
--   DELETE FROM d1_migrations WHERE name = '0010_obc_calendar_tokens.sql';
CREATE TABLE IF NOT EXISTS "obc_calendar_tokens" (
  "token_hash" TEXT NOT NULL,                          -- sha256 hex of the token; never the token
  "user_id"    TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "person_id"  TEXT NOT NULL,                          -- people.id of the same user
  "created_at" TEXT NOT NULL,
  "revoked_at" TEXT                                    -- set on revoke or rotate; the feed answers 404 from then on
);
CREATE UNIQUE INDEX IF NOT EXISTS "idx_obc_calendar_tokens_hash" ON "obc_calendar_tokens"("token_hash");
CREATE INDEX IF NOT EXISTS "idx_obc_calendar_tokens_user" ON "obc_calendar_tokens"("user_id");
-- At most one working address per person, even when two rotations race.
CREATE UNIQUE INDEX IF NOT EXISTS "idx_obc_calendar_tokens_active"
  ON "obc_calendar_tokens"("user_id", "person_id") WHERE "revoked_at" IS NULL;
