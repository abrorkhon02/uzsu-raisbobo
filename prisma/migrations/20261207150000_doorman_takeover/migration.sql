-- CreateTable
CREATE TABLE "members" (
    "user_id" BIGINT NOT NULL,
    "first_name" VARCHAR(256) NOT NULL,
    "username" VARCHAR(64),
    "joined_at" TIMESTAMPTZ(3) NOT NULL,
    "welcome_message_id" INTEGER NOT NULL,
    "reminder_due_at" TIMESTAMPTZ(3),
    "reminder_claimed_at" TIMESTAMPTZ(3),
    "reminder_message_id" INTEGER,
    "done_at" TIMESTAMPTZ(3),
    "left_at" TIMESTAMPTZ(3),

    CONSTRAINT "members_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "scheduled_deletions" (
    "message_id" INTEGER NOT NULL,
    "delete_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "scheduled_deletions_pkey" PRIMARY KEY ("message_id")
);

-- CreateIndex
CREATE INDEX "members_reminder_due_at_idx" ON "members"("reminder_due_at");

-- CreateIndex
CREATE INDEX "scheduled_deletions_delete_at_idx" ON "scheduled_deletions"("delete_at");

