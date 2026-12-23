-- Additive. The running summary of a private conversation: up to which place it reaches (it covers the messages before
-- it; a place without a summary means nothing before it was worth one), the rank of the reader it was written for, and
-- the claim of the one call that writes it. Code from before these columns keeps working and leaves them alone.
ALTER TABLE "conversation_memory"
    ADD COLUMN "summary_to_sent_at" TIMESTAMPTZ(3),
    ADD COLUMN "summary_to_message_id" INTEGER,
    ADD COLUMN "summary_view" VARCHAR(8),
    ADD COLUMN "summary_epoch" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "summary_claimed_at" TIMESTAMPTZ(3),
    ADD CONSTRAINT "conversation_memory_summary_reach" CHECK (
        ("summary_to_sent_at" IS NULL) = ("summary_to_message_id" IS NULL)
        AND ("summary_to_sent_at" IS NULL) = ("summary_view" IS NULL)
        AND ("summary" IS NULL OR "summary_to_sent_at" IS NOT NULL)
        AND "summary_view" IN ('member', 'officer', 'exec'));

-- Forgetting. A message deleted or changed before the start of the history takes the summary with it, and any summary
-- being written, whose epoch no longer fits. A trigger, so that no way to delete or change a message can miss it, the
-- 180-day purge and a server from before the summary included. The shared lock orders it after or before a claim, which
-- takes the same lock alone: a claim never reads a message whose deletion is still open. The row is changed only while
-- there is a summary or a claim to forget, so a purge of thousands of messages changes it once.
CREATE FUNCTION "forget_conversation_summary"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('conversation_summary', OLD."chat_id"));
    UPDATE "conversation_memory"
    SET "summary" = NULL, "summary_rank" = NULL, "summary_view" = NULL, "summary_to_sent_at" = NULL, "summary_to_message_id" = NULL,
        "summary_claimed_at" = NULL, "summary_epoch" = "summary_epoch" + 1
    WHERE "chat_id" = OLD."chat_id" AND "conversation_id" IS NOT DISTINCT FROM OLD."conversation_id"
        AND ("summary_to_sent_at" IS NOT NULL OR "summary_claimed_at" IS NOT NULL)
        AND ((OLD."sent_at", OLD."message_id") < ("from_sent_at", "from_message_id")
            OR (OLD."sent_at", OLD."message_id") < ("summary_to_sent_at", "summary_to_message_id"));
    RETURN NULL;
END;
$$;

CREATE TRIGGER "chat_messages_deleted_forget_summary" AFTER DELETE ON "chat_messages"
    FOR EACH ROW WHEN (OLD."chat_id" > 0) EXECUTE FUNCTION "forget_conversation_summary"();

CREATE TRIGGER "chat_messages_changed_forget_summary" AFTER UPDATE OF "text" ON "chat_messages"
    FOR EACH ROW WHEN (OLD."chat_id" > 0 AND OLD."text" IS DISTINCT FROM NEW."text") EXECUTE FUNCTION "forget_conversation_summary"();
