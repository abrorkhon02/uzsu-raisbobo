-- Additive. State of the Deadline Goose takeover: reminders, mutes, snoozes,
-- seen issues (new-task notices), honks, private pings and department boards.
-- No existing table changes. The once-per-day run guard is a job_runs row.

-- CreateEnum
CREATE TYPE "ReminderKind" AS ENUM ('BEFORE', 'DUE', 'OVERDUE', 'SNOOZE');

-- CreateEnum
CREATE TYPE "HonkKind" AS ENUM ('BEFORE', 'DUE', 'OVERDUE', 'SNOOZE', 'NEW_TASK');

-- CreateEnum
CREATE TYPE "HonkState" AS ENUM ('live', 'handled', 'gone');

-- CreateEnum
CREATE TYPE "MuteReason" AS ENUM ('STOPPED', 'DONE');

-- CreateTable
CREATE TABLE "reminder_people" (
    "id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "seeded_at" TIMESTAMPTZ(3),
    "paused_until" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reminder_people_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sent_reminders" (
    "id" UUID NOT NULL,
    "issue_id" VARCHAR(128) NOT NULL,
    "kind" "ReminderKind" NOT NULL,
    "due_date" DATE NOT NULL,
    "person_id" UUID NOT NULL,
    "identifier" VARCHAR(32) NOT NULL,
    "title" VARCHAR(512) NOT NULL,
    "url" VARCHAR(1024) NOT NULL,
    "team_name" VARCHAR(128) NOT NULL,
    "chat_id" BIGINT,
    "claimed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ(3),
    "message_id" INTEGER,

    CONSTRAINT "sent_reminders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "issue_mutes" (
    "id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "issue_id" VARCHAR(128) NOT NULL,
    "reason" "MuteReason" NOT NULL,
    "due_date" DATE,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "issue_mutes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seen_issues" (
    "person_id" UUID NOT NULL,
    "issue_id" VARCHAR(128) NOT NULL,
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "identifier" VARCHAR(32),
    "title" VARCHAR(512),
    "url" VARCHAR(1024),
    "team_name" VARCHAR(128),
    "chat_id" BIGINT,
    "message_id" INTEGER,

    CONSTRAINT "seen_issues_pkey" PRIMARY KEY ("person_id","issue_id")
);

-- CreateTable
CREATE TABLE "snoozes" (
    "person_id" UUID NOT NULL,
    "issue_id" VARCHAR(128) NOT NULL,
    "send_on" DATE NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "snoozes_pkey" PRIMARY KEY ("person_id","issue_id")
);

-- CreateTable
CREATE TABLE "honks" (
    "chat_id" BIGINT NOT NULL,
    "message_id" INTEGER NOT NULL,
    "person_id" UUID NOT NULL,
    "issue_id" VARCHAR(128) NOT NULL,
    "kind" "HonkKind" NOT NULL,
    "identifier" VARCHAR(32) NOT NULL,
    "title" VARCHAR(512) NOT NULL,
    "url" VARCHAR(1024) NOT NULL,
    "posted_at" TIMESTAMPTZ(3) NOT NULL,
    "state" "HonkState" NOT NULL DEFAULT 'live',
    "remove_after" TIMESTAMPTZ(3),

    CONSTRAINT "honks_pkey" PRIMARY KEY ("chat_id","message_id")
);

-- CreateTable
CREATE TABLE "pings" (
    "group_chat_id" BIGINT NOT NULL,
    "group_message_id" INTEGER NOT NULL,
    "chat_id" BIGINT NOT NULL,
    "message_id" INTEGER NOT NULL,
    "sent_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "pings_pkey" PRIMARY KEY ("group_chat_id","group_message_id")
);

-- CreateTable
CREATE TABLE "department_boards" (
    "department_key" VARCHAR(32) NOT NULL,
    "chat_id" BIGINT NOT NULL,
    "topic_id" INTEGER NOT NULL,
    "message_id" INTEGER NOT NULL,
    "content_hash" VARCHAR(64) NOT NULL,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "department_boards_pkey" PRIMARY KEY ("department_key")
);

-- CreateIndex
CREATE UNIQUE INDEX "reminder_people_email_key" ON "reminder_people"("email");

-- CreateIndex
CREATE INDEX "sent_reminders_person_id_issue_id_idx" ON "sent_reminders"("person_id", "issue_id");

-- CreateIndex
CREATE INDEX "sent_reminders_chat_id_message_id_idx" ON "sent_reminders"("chat_id", "message_id");

-- CreateIndex
CREATE UNIQUE INDEX "sent_reminders_person_issue_kind_due_key" ON "sent_reminders"("person_id", "issue_id", "kind", "due_date");

-- CreateIndex
CREATE UNIQUE INDEX "issue_mutes_person_issue_key" ON "issue_mutes"("person_id", "issue_id");

-- CreateIndex
CREATE INDEX "seen_issues_chat_id_message_id_idx" ON "seen_issues"("chat_id", "message_id");

-- CreateIndex
CREATE INDEX "honks_person_id_issue_id_state_idx" ON "honks"("person_id", "issue_id", "state");

-- CreateIndex
CREATE INDEX "honks_state_remove_after_idx" ON "honks"("state", "remove_after");

-- CreateIndex
CREATE INDEX "pings_sent_at_idx" ON "pings"("sent_at");

-- AddForeignKey
ALTER TABLE "sent_reminders" ADD CONSTRAINT "sent_reminders_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "reminder_people"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issue_mutes" ADD CONSTRAINT "issue_mutes_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "reminder_people"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seen_issues" ADD CONSTRAINT "seen_issues_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "reminder_people"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "snoozes" ADD CONSTRAINT "snoozes_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "reminder_people"("id") ON DELETE CASCADE ON UPDATE CASCADE;

