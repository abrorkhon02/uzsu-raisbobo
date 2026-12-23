-- Marks the answers an older build stored after migration 20261224100000_answer_source_chats: they name no source chat although
-- their page does, so they would stay open to a reader who left that chat. The backfill of the migration, for unmarked rows
-- only, so it may be run any number of times. An answer without a page cannot be marked.
UPDATE "chat_messages" m SET "source_chat_ids" = p."source_chat_ids"
FROM "answer_pages" p
WHERE p."id" = m."page_id" AND cardinality(p."source_chat_ids") > 0 AND cardinality(m."source_chat_ids") = 0;
