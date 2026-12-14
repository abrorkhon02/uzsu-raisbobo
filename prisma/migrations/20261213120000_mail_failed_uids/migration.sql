-- AlterTable
ALTER TABLE "mail_cursors" DROP COLUMN "stalled_runs",
ADD COLUMN "failed_uids" JSONB NOT NULL DEFAULT '{}';
