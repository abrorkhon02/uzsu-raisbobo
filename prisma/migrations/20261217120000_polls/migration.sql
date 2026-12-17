-- Additive. Polls Rais created and the votes cast on them. Only polls created through Rais are stored; the
-- poll_answer and poll updates of any other poll are ignored. Anonymous polls report per-option counts only.
CREATE TABLE "polls" (
    "id" UUID NOT NULL,
    "telegram_poll_id" VARCHAR(64) NOT NULL,
    "chat_id" BIGINT NOT NULL,
    "thread_id" INTEGER,
    "message_id" INTEGER NOT NULL,
    "question" VARCHAR(300) NOT NULL,
    "options" JSONB NOT NULL,
    "anonymous" BOOLEAN NOT NULL,
    "multiple" BOOLEAN NOT NULL,
    "created_by" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "closed_at" TIMESTAMPTZ(3),
    "totals" JSONB,

    CONSTRAINT "polls_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "polls_options_array" CHECK (jsonb_typeof("options") = 'array')
);

CREATE UNIQUE INDEX "polls_telegram_poll_id_key" ON "polls"("telegram_poll_id");
CREATE INDEX "polls_chat_id_created_at_idx" ON "polls"("chat_id", "created_at");

-- One current vote per person and poll. A retracted vote deletes the row. The voter name is the Telegram display
-- name at vote time. Polls and votes are purged with the chat memory, after the same 180 days.
CREATE TABLE "poll_answers" (
    "poll_id" UUID NOT NULL,
    "telegram_user_id" BIGINT NOT NULL,
    "option_ids" INTEGER[] NOT NULL,
    "voter_name" VARCHAR(256),
    "answered_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "poll_answers_pkey" PRIMARY KEY ("poll_id", "telegram_user_id"),
    CONSTRAINT "poll_answers_option_ids_not_empty" CHECK (cardinality("option_ids") > 0),
    CONSTRAINT "poll_answers_poll_id_fkey" FOREIGN KEY ("poll_id") REFERENCES "polls"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
