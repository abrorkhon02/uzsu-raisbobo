-- Additive. What deleting and renaming a conversation needs to know.
-- "deleted_with" is the conversation whose delete took this one, its own id included: an undo brings back exactly these.
-- Null on a deleted conversation means nothing brings it back.
ALTER TABLE "conversations" ADD COLUMN "deleted_with" UUID;
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_deleted_with_of_deleted" CHECK ("deleted_with" IS NULL OR "deleted_at" IS NOT NULL);
-- True once the person chose the title; until then it holds words of the first question and goes with it.
ALTER TABLE "conversations" ADD COLUMN "title_chosen" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "conversations_user_id_last_message_at_idx" ON "conversations"("user_id", "last_message_at");

-- The conversation whose answer the page holds, set also when the answer's row never came to be. Null for the main chat
-- and groups. No foreign key: a page a thread started from outlives the conversation it was made in.
ALTER TABLE "answer_pages" ADD COLUMN "conversation_id" UUID;
CREATE INDEX "answer_pages_conversation_id_idx" ON "answer_pages"("conversation_id");
