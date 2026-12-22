-- The chats whose content an answer page was drawn from. Null for every page that names none; code from before this column keeps working.
ALTER TABLE "answer_pages" ADD COLUMN "source_chat_ids" BIGINT[];
