ALTER TABLE "mail_cursors" ADD COLUMN "owed_after" BIGINT NOT NULL DEFAULT 0;

-- Counts written by the earlier rule were kept in another order and could hold
-- more than 50 keys. Start every mailbox with no debt; the read position stays.
UPDATE "mail_cursors" SET "failed_uids" = '{}'::jsonb, "owed_after" = 0;
