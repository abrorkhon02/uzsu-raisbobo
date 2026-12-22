-- Additive. The separate conversations of a person's private chat, and the conversation a stored message belongs to.
-- Null means the main chat, which is the Telegram private chat: every row stored before this migration, and every row
-- written by code that does not know the column.
CREATE TABLE "conversations" (
    "id" UUID NOT NULL,
    "user_id" BIGINT NOT NULL,
    "kind" VARCHAR(8) NOT NULL,
    "title" TEXT NOT NULL,
    "origin_page_id" VARCHAR(22),
    "origin_message_id" INTEGER,
    "parent_conversation_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "last_message_at" TIMESTAMPTZ(3) NOT NULL,
    "seen_at" TIMESTAMPTZ(3),
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "conversations_user_id_person" CHECK ("user_id" > 0),
    CONSTRAINT "conversations_kind_known" CHECK ("kind" IN ('chat', 'thread')),
    -- A thread starts from an answer (its page, its message or both); a chat starts from nothing.
    CONSTRAINT "conversations_origin_of_thread" CHECK (("kind" = 'thread') = ("origin_page_id" IS NOT NULL OR "origin_message_id" IS NOT NULL)),
    CONSTRAINT "conversations_parent_of_thread" CHECK ("kind" = 'thread' OR "parent_conversation_id" IS NULL)
);

-- The target of the foreign key below.
CREATE UNIQUE INDEX "conversations_id_user_id_key" ON "conversations"("id", "user_id");

ALTER TABLE "chat_messages" ADD COLUMN "conversation_id" UUID;

CREATE INDEX "chat_messages_conversation_id_sent_at_message_id_idx" ON "chat_messages"("conversation_id", "sent_at", "message_id");

-- A private chat's id is its person's id, so a row fits only a conversation of its own person, and a group row, whose
-- chat id is negative, fits none. RESTRICT: a conversation goes only after its rows, which never fall back to the main chat.
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_conversation_id_chat_id_fkey" FOREIGN KEY ("conversation_id", "chat_id") REFERENCES "conversations"("id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT;
