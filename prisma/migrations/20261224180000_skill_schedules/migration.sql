-- Additive. When a skill runs by itself, the person's switch of the morning brief, and private reminders that are
-- switched off. Code from before this migration keeps working: it leaves the table and the column alone, and a reminder
-- that is off is one it does not send.
CREATE TABLE "skill_schedules" (
  "skill_id" UUID NOT NULL,
  "user_id" BIGINT NOT NULL,
  -- ISO weekdays, 1 Monday to 7 Sunday.
  "days" SMALLINT[] NOT NULL,
  -- Minutes after midnight on the Berlin wall clock.
  "minute_of_day" SMALLINT NOT NULL,
  "due_at" TIMESTAMPTZ(3) NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "failures" SMALLINT NOT NULL DEFAULT 0,
  "paused" VARCHAR(8),
  "claimed_at" TIMESTAMPTZ(3),
  "attempts" SMALLINT NOT NULL DEFAULT 0,
  "last_run_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "skill_schedules_pkey" PRIMARY KEY ("skill_id"),
  CONSTRAINT "skill_schedules_skill_id_fkey" FOREIGN KEY ("skill_id") REFERENCES "skills" ("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "skill_schedules_days_check" CHECK (cardinality("days") BETWEEN 1 AND 7 AND "days" <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::SMALLINT[]),
  CONSTRAINT "skill_schedules_minute_check" CHECK ("minute_of_day" BETWEEN 0 AND 1439),
  CONSTRAINT "skill_schedules_paused_check" CHECK ("paused" IS NULL OR ("paused" = 'failed' AND NOT "enabled"))
);
CREATE INDEX "skill_schedules_user_id_idx" ON "skill_schedules" ("user_id");
CREATE INDEX "skill_schedules_enabled_due_at_idx" ON "skill_schedules" ("enabled", "due_at");

ALTER TABLE "memory_settings" ADD COLUMN "brief" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "chat_reminders" DROP CONSTRAINT "chat_reminders_status_check";
ALTER TABLE "chat_reminders" ADD CONSTRAINT "chat_reminders_status_check" CHECK ("status" IN ('active', 'sent', 'canceled', 'missed', 'off'));
