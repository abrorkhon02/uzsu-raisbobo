-- Additive. The chats an answer of the bot was drawn from, on every message of it: its text is given out only while its
-- reader may read them all. Empty on every other row. Code from before this column keeps working and leaves it empty.
ALTER TABLE "chat_messages" ADD COLUMN "source_chat_ids" BIGINT[] NOT NULL DEFAULT '{}';

-- Earlier answers: from their page, while it exists. An earlier answer without a page left no mark to fill it from.
UPDATE "chat_messages" m SET "source_chat_ids" = p."source_chat_ids"
FROM "answer_pages" p
WHERE p."id" = m."page_id" AND cardinality(p."source_chat_ids") > 0;
