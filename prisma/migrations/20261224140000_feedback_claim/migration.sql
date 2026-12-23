-- The first card of a copy is claimed before it is sent, so one whose sending has no known end is never sent twice. No
-- time is kept with it: it would give an anonymous case a time of day.
ALTER TABLE "feedback_copies" ADD COLUMN "claimed" BOOLEAN NOT NULL DEFAULT false;
UPDATE "feedback_copies" SET "claimed" = true WHERE "message_id" IS NOT NULL;
