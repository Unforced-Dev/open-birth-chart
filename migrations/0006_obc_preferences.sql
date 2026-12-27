-- 0006_obc_preferences.sql
CREATE TABLE IF NOT EXISTS "obc_preferences" (
  "user_id"    TEXT PRIMARY KEY REFERENCES "user"("id") ON DELETE CASCADE,
  "prefs_json" TEXT NOT NULL DEFAULT '{}',             -- <= 4096 bytes, validated field by field
  "updated_at" TEXT NOT NULL
);
