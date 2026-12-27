-- 0007_obc_notebook.sql
CREATE TABLE IF NOT EXISTS "obc_notes" (
  "user_id"         TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "id"              TEXT NOT NULL,                     -- client UUID
  "person_id"       TEXT,                              -- whose chart it is about (NULL = general)
  "other_person_id" TEXT,                              -- set for a note on a Bond
  "anchor_kind"     TEXT,                              -- 'chapter' | 'calc' | 'bond' | 'date' | NULL
  "anchor_id"       TEXT,                              -- chapter id or calc id
  "anchor_date"     TEXT,                              -- YYYY-MM-DD the note refers to
  "body"            TEXT NOT NULL,                     -- <= 8000 chars, plain Markdown
  "author"          TEXT NOT NULL DEFAULT 'person',    -- 'person' | 'ai'
  "ai_client"       TEXT,                              -- OAuth client name when author = 'ai'
  "ai_access"       INTEGER NOT NULL DEFAULT 0,        -- may an AI with notes:read see it
  "created_at"      TEXT NOT NULL,
  "updated_at"      TEXT NOT NULL,                     -- LWW key, server-stamped
  "deleted_at"      TEXT,                              -- tombstone: body cleared, row kept
  PRIMARY KEY ("user_id", "id")
);
CREATE INDEX IF NOT EXISTS "idx_obc_notes_user_updated" ON "obc_notes"("user_id", "updated_at");
CREATE INDEX IF NOT EXISTS "idx_obc_notes_person" ON "obc_notes"("user_id", "person_id", "anchor_id");
