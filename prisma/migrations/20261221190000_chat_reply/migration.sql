-- Additive. On a question row sent as a reply from the web chat: the message id it quotes (no foreign key, never read
-- to build the prompt or the history), the quoted text, and the asker's access rank when the quote was stored, which
-- decides who may read the quote back. All three stay out of `text`.
ALTER TABLE "chat_messages" ADD COLUMN     "quoted_message_id" INTEGER;
ALTER TABLE "chat_messages" ADD COLUMN     "quote_text" TEXT;
ALTER TABLE "chat_messages" ADD COLUMN     "quote_rank" VARCHAR(8);
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_quote_rank_known" CHECK ("quote_rank" IS NULL OR "quote_rank" IN ('exec', 'officer', 'member'));
