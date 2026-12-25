-- Additive. A card of a kind whose chat memory text masks emails keeps the text the asker sees in the Mini App in
-- `shown_text`; every other row and every old row leaves it null.
ALTER TABLE "chat_messages" ADD COLUMN "shown_text" TEXT;
