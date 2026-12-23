-- Additive. Where the history of a private conversation starts that is sent to the model word for word; a null
-- conversation is the main chat. The summary columns stay null until a summary is written. Code from before this table
-- keeps working.
CREATE TABLE "conversation_memory" (
    "id" SERIAL NOT NULL,
    "chat_id" BIGINT NOT NULL,
    "conversation_id" UUID,
    "from_sent_at" TIMESTAMPTZ(3) NOT NULL,
    "from_message_id" INTEGER NOT NULL,
    "summary" TEXT,
    "summary_rank" VARCHAR(8),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "conversation_memory_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "conversation_memory_private" CHECK ("chat_id" > 0),
    CONSTRAINT "conversation_memory_summary_ranked" CHECK (("summary" IS NULL) = ("summary_rank" IS NULL) AND "summary_rank" IN ('member', 'officer', 'exec'))
);

-- One row a conversation; nulls are distinct in a plain unique index, so the main chat takes a fixed id here.
CREATE UNIQUE INDEX "conversation_memory_conversation_key" ON "conversation_memory"("chat_id", (COALESCE("conversation_id", '00000000-0000-0000-0000-000000000000'::uuid)));

ALTER TABLE "conversation_memory" ADD CONSTRAINT "conversation_memory_conversation_id_chat_id_fkey" FOREIGN KEY ("conversation_id", "chat_id") REFERENCES "conversations"("id", "user_id") ON DELETE CASCADE ON UPDATE RESTRICT;
