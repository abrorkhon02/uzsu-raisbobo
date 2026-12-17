-- Additive. Reminders set in chats: Rais posts the text in the chat (and topic) when it is due. A claim marks a row
-- being sent; a stale claim is taken over by the next tick. Finished rows are purged with the chat memory.
CREATE TABLE "chat_reminders" (
    "id" UUID NOT NULL,
    "chat_id" BIGINT NOT NULL,
    "thread_id" INTEGER,
    "created_by" BIGINT NOT NULL,
    "created_by_tier" VARCHAR(8) NOT NULL,
    "text" VARCHAR(500) NOT NULL,
    "due_at" TIMESTAMPTZ(3) NOT NULL,
    "repeat" VARCHAR(8) NOT NULL,
    "status" VARCHAR(10) NOT NULL,
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "claimed_at" TIMESTAMPTZ(3),
    "sent_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "chat_reminders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chat_reminders_tier_check" CHECK ("created_by_tier" IN ('exec', 'member')),
    CONSTRAINT "chat_reminders_repeat_check" CHECK ("repeat" IN ('none', 'daily', 'weekly')),
    CONSTRAINT "chat_reminders_status_check" CHECK ("status" IN ('active', 'sent', 'canceled', 'missed'))
);

CREATE INDEX "chat_reminders_status_due_at_idx" ON "chat_reminders"("status", "due_at");
CREATE INDEX "chat_reminders_chat_id_status_idx" ON "chat_reminders"("chat_id", "status");
