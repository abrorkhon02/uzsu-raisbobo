-- Reminders of a task asked through Rais. Additive: nothing that exists changes.
CREATE TYPE "NudgeState" AS ENUM ('waiting', 'claimed', 'sent', 'canceled', 'dropped');

CREATE TABLE "task_nudges" (
    "id" UUID NOT NULL,
    "batch" UUID NOT NULL,
    "asker_id" BIGINT NOT NULL,
    "user_id" BIGINT NOT NULL,
    "issue_id" VARCHAR(128) NOT NULL,
    "identifier" VARCHAR(32) NOT NULL,
    "title" VARCHAR(512) NOT NULL,
    "url" VARCHAR(1024) NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "line" VARCHAR(600) NOT NULL,
    "day" DATE NOT NULL,
    "due_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "state" "NudgeState" NOT NULL DEFAULT 'waiting',
    "reason" VARCHAR(16),
    "card_message_id" INTEGER,

    CONSTRAINT "task_nudges_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "task_nudges_batch_user_id_issue_id_key" ON "task_nudges"("batch", "user_id", "issue_id");
CREATE INDEX "task_nudges_state_due_at_idx" ON "task_nudges"("state", "due_at");
CREATE INDEX "task_nudges_user_id_day_idx" ON "task_nudges"("user_id", "day");
CREATE INDEX "task_nudges_asker_id_state_idx" ON "task_nudges"("asker_id", "state");

-- At most one asked-for reminder of a task to a person on a day, whoever asked. A taken-back or unsent one frees the day.
CREATE UNIQUE INDEX "task_nudges_one_a_day_key" ON "task_nudges"("user_id", "issue_id", "day") WHERE "state" IN ('waiting', 'claimed', 'sent');
