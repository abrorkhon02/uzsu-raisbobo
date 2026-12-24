-- Before the build with routines starts again after an older one ran: the bot is stopped, and the routines of skills
-- become what "skill_schedules" says now. Routines in a person's own words and "only when it matters" stay as they are.
BEGIN;
DELETE FROM "routines" r WHERE r."skill_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "skill_schedules" s WHERE s."skill_id" = r."skill_id");
INSERT INTO "routines" ("id", "user_id", "skill_id", "days", "minute_of_day", "due_at", "enabled", "failures", "paused", "claimed_at", "attempts", "created_at", "updated_at")
SELECT "skill_id", "user_id", "skill_id", "days", "minute_of_day", "due_at", "enabled", "failures", "paused", NULL, 0, "created_at", "updated_at" FROM "skill_schedules"
ON CONFLICT ("skill_id") DO UPDATE SET "days" = EXCLUDED."days", "minute_of_day" = EXCLUDED."minute_of_day", "due_at" = EXCLUDED."due_at", "enabled" = EXCLUDED."enabled",
  "failures" = EXCLUDED."failures", "paused" = EXCLUDED."paused", "claimed_at" = NULL, "attempts" = 0, "updated_at" = EXCLUDED."updated_at";
COMMIT;
