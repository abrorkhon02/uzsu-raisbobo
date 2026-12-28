-- Additive. One row per task for several people: the main issue, who asked, and its post in the group. A reminder post
-- carries its kind and days, and the message it replaced until that one is gone. The passed_ columns hold the title, due
-- date and labels of the main issue as its parts were last given them.
CREATE TABLE "shared_tasks" (
    "issue_id" VARCHAR(128) NOT NULL,
    "asker_id" BIGINT NOT NULL,
    "identifier" VARCHAR(32) NOT NULL,
    "title" VARCHAR(512) NOT NULL,
    "url" VARCHAR(1024) NOT NULL,
    "passed_title" TEXT NOT NULL,
    "passed_due" DATE,
    "passed_labels" TEXT[],
    "chat_id" BIGINT,
    "message_id" INTEGER,
    "post_kind" "ReminderKind",
    "post_day" DATE,
    "post_due" DATE,
    "old_chat_id" BIGINT,
    "old_message_id" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "closed_at" TIMESTAMPTZ(3),
    "asker_told_at" TIMESTAMPTZ(3),

    CONSTRAINT "shared_tasks_pkey" PRIMARY KEY ("issue_id")
);

CREATE INDEX "shared_tasks_asker_told_at_idx" ON "shared_tasks"("asker_told_at");

CREATE INDEX "shared_tasks_closed_at_idx" ON "shared_tasks"("closed_at");
