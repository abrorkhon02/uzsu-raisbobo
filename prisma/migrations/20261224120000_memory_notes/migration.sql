-- Additive. Short notes Rais keeps about a person, private to that person, what each answer did to them, and the person's
-- switch. Code from before these tables keeps working.
CREATE TABLE "memory_notes" (
  "id" UUID NOT NULL,
  "user_id" BIGINT NOT NULL,
  "text" VARCHAR(160) NOT NULL,
  "conversation_id" UUID,
  "version" INTEGER NOT NULL DEFAULT 1,
  "noted_at" TIMESTAMPTZ(3) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "memory_notes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "memory_notes_user_check" CHECK ("user_id" > 0),
  CONSTRAINT "memory_notes_text_check" CHECK ("text" <> '')
);
CREATE INDEX "memory_notes_user_id_noted_at_idx" ON "memory_notes" ("user_id", "noted_at");
CREATE INDEX "memory_notes_conversation_id_idx" ON "memory_notes" ("conversation_id");

CREATE TABLE "memory_changes" (
  "id" UUID NOT NULL,
  "user_id" BIGINT NOT NULL,
  "message_id" INTEGER,
  "note_id" UUID NOT NULL,
  "verb" VARCHAR(10) NOT NULL,
  "text" VARCHAR(160),
  "previous" JSONB,
  "version" INTEGER NOT NULL,
  "undone_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "memory_changes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "memory_changes_user_check" CHECK ("user_id" > 0),
  CONSTRAINT "memory_changes_verb_check" CHECK ("verb" IN ('remembered', 'updated', 'forgot'))
);
CREATE INDEX "memory_changes_user_id_message_id_idx" ON "memory_changes" ("user_id", "message_id");
CREATE INDEX "memory_changes_note_id_idx" ON "memory_changes" ("note_id");
CREATE INDEX "memory_changes_created_at_idx" ON "memory_changes" ("created_at");

CREATE TABLE "memory_settings" (
  "user_id" BIGINT NOT NULL,
  "enabled" BOOLEAN NOT NULL,
  CONSTRAINT "memory_settings_pkey" PRIMARY KEY ("user_id"),
  CONSTRAINT "memory_settings_user_check" CHECK ("user_id" > 0)
);
