-- Additive. On a question row sent as a reply from the web chat: the message id it replies to (no foreign key, never
-- read to build the prompt or history) and the quoted text stored with the question. Both stay out of `text`.
ALTER TABLE "chat_messages" ADD COLUMN     "reply_to_message_id" INTEGER;
ALTER TABLE "chat_messages" ADD COLUMN     "reply_quote" TEXT;
