-- Additive. Routines: work Rais does at a set time, in the person's own words or by one of their skills. The schedules of
-- the skills move over; "skill_schedules" stays as it is and is no longer read or written, so an older build still runs.
CREATE TABLE "routines" (
  "id" UUID NOT NULL,
  "user_id" BIGINT NOT NULL,
  "title" VARCHAR(60),
  "text" VARCHAR(1000),
  "skill_id" UUID,
  -- ISO weekdays, 1 Monday to 7 Sunday.
  "days" SMALLINT[] NOT NULL,
  -- Minutes after midnight on the Berlin wall clock.
  "minute_of_day" SMALLINT NOT NULL,
  "due_at" TIMESTAMPTZ(3) NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "quiet" BOOLEAN NOT NULL DEFAULT false,
  "failures" SMALLINT NOT NULL DEFAULT 0,
  "paused" VARCHAR(8),
  "claimed_at" TIMESTAMPTZ(3),
  "attempts" SMALLINT NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(3) NOT NULL,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "routines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "routines_skill_id_fkey" FOREIGN KEY ("skill_id") REFERENCES "skills" ("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "routines_asks_check" CHECK (("title" IS NOT NULL AND "text" IS NOT NULL AND "skill_id" IS NULL) OR ("title" IS NULL AND "text" IS NULL AND "skill_id" IS NOT NULL)),
  CONSTRAINT "routines_days_check" CHECK (cardinality("days") BETWEEN 1 AND 7 AND "days" <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::SMALLINT[]),
  CONSTRAINT "routines_minute_check" CHECK ("minute_of_day" BETWEEN 0 AND 1439),
  CONSTRAINT "routines_paused_check" CHECK ("paused" IS NULL OR ("paused" = 'failed' AND NOT "enabled"))
);
CREATE UNIQUE INDEX "routines_skill_id_key" ON "routines" ("skill_id");
CREATE INDEX "routines_user_id_idx" ON "routines" ("user_id");
CREATE INDEX "routines_enabled_due_at_idx" ON "routines" ("enabled", "due_at");

INSERT INTO "routines" ("id", "user_id", "skill_id", "days", "minute_of_day", "due_at", "enabled", "failures", "paused", "claimed_at", "attempts", "created_at", "updated_at")
SELECT "skill_id", "user_id", "skill_id", "days", "minute_of_day", "due_at", "enabled", "failures", "paused", "claimed_at", "attempts", "created_at", "updated_at" FROM "skill_schedules";

-- The person's own days and time of the morning brief, and when they set them. All null: every day at BRIEF_HOUR.
ALTER TABLE "memory_settings" ADD COLUMN "brief_days" SMALLINT[], ADD COLUMN "brief_minute" SMALLINT, ADD COLUMN "brief_set_at" TIMESTAMPTZ(3);
ALTER TABLE "memory_settings" ADD CONSTRAINT "memory_settings_brief_plan_check" CHECK (
  ("brief_days" IS NULL AND "brief_minute" IS NULL AND "brief_set_at" IS NULL)
  OR ("brief_days" IS NOT NULL AND "brief_minute" IS NOT NULL AND "brief_set_at" IS NOT NULL
    AND cardinality("brief_days") BETWEEN 1 AND 7 AND "brief_days" <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::SMALLINT[] AND "brief_minute" BETWEEN 0 AND 1439)
);
