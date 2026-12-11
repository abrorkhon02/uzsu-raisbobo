-- Additive. The cleanup ledger of the door: the owner of a scheduled deletion and, for a thanks line,
-- the time after which no thanks edit is sent. Rows copied from the Doorman keep the defaults.
ALTER TABLE "scheduled_deletions" ADD COLUMN "user_id" BIGINT;
ALTER TABLE "scheduled_deletions" ADD COLUMN "thanks_until" TIMESTAMPTZ(3);
CREATE INDEX "scheduled_deletions_user_id_idx" ON "scheduled_deletions"("user_id");
