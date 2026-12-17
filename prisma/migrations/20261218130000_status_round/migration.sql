-- Additive. Forum topic names learned from group messages, and the status asks
-- posted by status_round with when each was answered.
CREATE TABLE IF NOT EXISTS "forum_topics" (
    "chat_id" BIGINT NOT NULL,
    "thread_id" INTEGER NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "forum_topics_pkey" PRIMARY KEY ("chat_id", "thread_id")
);

CREATE TABLE IF NOT EXISTS "status_asks" (
    "chat_id" BIGINT NOT NULL,
    "message_id" INTEGER NOT NULL,
    "thread_id" INTEGER NOT NULL,
    "person_telegram_id" BIGINT NOT NULL,
    "issue_identifiers" TEXT[] NOT NULL,
    "asked_by_telegram_id" BIGINT NOT NULL,
    "asked_at" TIMESTAMPTZ(3) NOT NULL,
    "answered_at" TIMESTAMPTZ(3),

    CONSTRAINT "status_asks_pkey" PRIMARY KEY ("chat_id", "message_id")
);

CREATE INDEX IF NOT EXISTS "status_asks_chat_id_asked_at_idx" ON "status_asks"("chat_id", "asked_at");
