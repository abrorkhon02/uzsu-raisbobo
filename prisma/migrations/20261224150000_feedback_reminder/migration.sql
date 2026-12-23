-- Additive. Which quiet stretch of a case the readers of a card were last reminded of: the number of the reader's event
-- that began it, 0 for the sending. A number and no time, which an anonymous case must not have.
ALTER TABLE "feedback_copies" ADD COLUMN "reminded_seq" INTEGER;
ALTER TABLE "feedback_copies" ADD CONSTRAINT "feedback_copies_reminded_check" CHECK (
    "reminded_seq" IS NULL OR ("reminded_seq" >= 0 AND "message_id" IS NOT NULL)
);
