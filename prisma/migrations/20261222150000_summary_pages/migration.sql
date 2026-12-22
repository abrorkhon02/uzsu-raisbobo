-- What an answer page holds: an ordinary answer, or a chat summary, which opens only while its asker may still summarise
-- every chat it names. Code from before this column keeps writing ordinary answers. A summary page always names its
-- chats and is never posted into a group.
ALTER TABLE "answer_pages" ADD COLUMN "kind" VARCHAR(8) NOT NULL DEFAULT 'answer';
ALTER TABLE "answer_pages" ADD CONSTRAINT "answer_pages_kind_known" CHECK ("kind" IN ('answer', 'summary'));
ALTER TABLE "answer_pages" ADD CONSTRAINT "answer_pages_summary_sources"
  CHECK ("kind" <> 'summary' OR (COALESCE(CARDINALITY("source_chat_ids"), 0) > 0 AND NOT "posted"));
