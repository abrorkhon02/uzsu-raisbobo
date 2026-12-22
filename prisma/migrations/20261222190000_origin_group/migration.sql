-- Additive. The group whose page an answer was drawn from: a follow-up or a thread under a page of a group, and everything
-- drawn from that in turn. The page opens, and the answer is followed up on or posted, only for a member of that group.
-- Null for every other row, and for every row stored before this migration.
ALTER TABLE "answer_pages" ADD COLUMN "origin_chat_id" BIGINT;
-- The same on the answer's row: a short answer has no page.
ALTER TABLE "chat_messages" ADD COLUMN "origin_chat_id" BIGINT;
