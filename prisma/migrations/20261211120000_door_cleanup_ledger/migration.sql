-- Additive. The cleanup ledger of the door: the owner of a scheduled deletion and whether the
-- message is the thanks line. Rows copied from the Doorman keep the defaults.
ALTER TABLE "scheduled_deletions" ADD COLUMN "user_id" BIGINT;
ALTER TABLE "scheduled_deletions" ADD COLUMN "thanks" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "scheduled_deletions_user_id_idx" ON "scheduled_deletions"("user_id");
