-- Additive. What a question of the web chat names with "@", as [{"kind", "id"}] or [{"kind", "search"}], without any name.
-- Null for every other row, and for every row stored before this migration. Code from before this column keeps working.
ALTER TABLE "chat_messages" ADD COLUMN "mentions" JSONB;
