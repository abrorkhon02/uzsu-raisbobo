-- The sources an answer lists, as [{"title", "url", "pageId"}]; pageId names the Notion page whose access decides who sees
-- the entry. Null for rows from before this column, rows without sources, chat summaries and withheld answers. Code from
-- before this column keeps working.
ALTER TABLE "chat_messages" ADD COLUMN "sources" JSONB;
