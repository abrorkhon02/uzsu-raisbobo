-- Before an older build than the routines starts again: the bot is stopped, and "skill_schedules" becomes what the
-- routines of skills say now. Routines in a person's own words stay where they are and wait for the newer build.
BEGIN;
DELETE FROM "skill_schedules" s WHERE NOT EXISTS (SELECT 1 FROM "routines" r WHERE r."skill_id" = s."skill_id");
INSERT INTO "skill_schedules" ("skill_id", "user_id", "days", "minute_of_day", "due_at", "enabled", "failures", "paused", "claimed_at", "attempts", "created_at", "updated_at")
SELECT "skill_id", "user_id", "days", "minute_of_day", "due_at", "enabled", "failures", "paused", NULL, 0, "created_at", "updated_at" FROM "routines" WHERE "skill_id" IS NOT NULL
ON CONFLICT ("skill_id") DO UPDATE SET "days" = EXCLUDED."days", "minute_of_day" = EXCLUDED."minute_of_day", "due_at" = EXCLUDED."due_at", "enabled" = EXCLUDED."enabled",
  "failures" = EXCLUDED."failures", "paused" = EXCLUDED."paused", "claimed_at" = NULL, "attempts" = 0, "updated_at" = EXCLUDED."updated_at";
COMMIT;
