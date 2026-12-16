-- Additive. Discussion memory: every chat message RaisBobo receives, and its own answers, kept word for word
-- for 90 days (the daily memory-purge job deletes older rows), and the facts execs save from conversations.
-- The bot's own rows also carry the exchange they belong to (reply_to, asker_id, tier, card), which the short-term
-- window reads back: the last days of one person's exchanges with the bot in one chat and thread.
-- `revision` counts the edits of a stored message, so a save card saves only the wording it showed.
-- A saved fact carries the confirmation card it came from (action_id), so one card saves at most one fact.
-- The search columns are generated from the text with the 'simple' configuration, since the chats mix Uzbek,
-- Russian and English and no stemmer fits all three.
CREATE TABLE "chat_messages" (
    "chat_id" BIGINT NOT NULL,
    "message_id" INTEGER NOT NULL,
    "thread_id" INTEGER,
    "sender_id" BIGINT,
    "sender_name" VARCHAR(256) NOT NULL,
    "chat_title" VARCHAR(256),
    "sent_at" TIMESTAMPTZ(3) NOT NULL,
    "text" TEXT NOT NULL,
    "reply_to" INTEGER,
    "asker_id" BIGINT,
    "tier" VARCHAR(8),
    "card" BOOLEAN NOT NULL DEFAULT false,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "search" tsvector GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, "text")) STORED,

    CONSTRAINT "chat_messages_pkey" PRIMARY KEY ("chat_id","message_id"),
    CONSTRAINT "chat_messages_tier_check" CHECK ("tier" IN ('exec', 'member'))
);

CREATE INDEX "chat_messages_sent_at_idx" ON "chat_messages"("sent_at");
CREATE INDEX "chat_messages_chat_id_sent_at_idx" ON "chat_messages"("chat_id", "sent_at");
CREATE INDEX "chat_messages_chat_id_asker_id_sent_at_idx" ON "chat_messages"("chat_id", "asker_id", "sent_at");
CREATE INDEX "chat_messages_search_idx" ON "chat_messages" USING GIN ("search");

CREATE TABLE "saved_facts" (
    "id" UUID NOT NULL,
    "action_id" UUID,
    "text" TEXT NOT NULL,
    "saved_by" BIGINT NOT NULL,
    "source_chat_id" BIGINT NOT NULL,
    "source_message_id" INTEGER,
    "source_chat_title" VARCHAR(256),
    "source_date" TIMESTAMPTZ(3) NOT NULL,
    "saved_at" TIMESTAMPTZ(3) NOT NULL,
    "visibility" VARCHAR(8) NOT NULL,
    "search" tsvector GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, "text")) STORED,

    CONSTRAINT "saved_facts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "saved_facts_visibility_check" CHECK ("visibility" IN ('exec', 'members'))
);

CREATE UNIQUE INDEX "saved_facts_action_id_key" ON "saved_facts"("action_id");
CREATE INDEX "saved_facts_search_idx" ON "saved_facts" USING GIN ("search");
