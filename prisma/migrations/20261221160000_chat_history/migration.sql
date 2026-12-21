-- Additive. The answer page a stored bot answer links to, the access rank of a bot answer (null on rows written before
-- ranks), and one id counter per chat for messages that do not come
-- through Telegram (the web chat). Counter ids count up from -2147483647 and must stay below zero, so they never meet
-- a Telegram message id in the same chat.
ALTER TABLE "chat_messages" ADD COLUMN     "page_id" VARCHAR(22);
ALTER TABLE "chat_messages" ADD COLUMN     "answer_rank" VARCHAR(8);
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_answer_rank_known" CHECK ("answer_rank" IS NULL OR "answer_rank" IN ('exec', 'officer', 'member'));

CREATE TABLE "chat_id_counters" (
    "chat_id" BIGINT NOT NULL,
    "last_id" INTEGER NOT NULL,

    CONSTRAINT "chat_id_counters_pkey" PRIMARY KEY ("chat_id"),
    CONSTRAINT "chat_id_counters_last_id_negative" CHECK ("last_id" < 0)
);
