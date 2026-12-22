-- Additive: the previous build writes rows without the new columns and never reads the new outcome.
-- AlterEnum
ALTER TYPE "action_outcome" ADD VALUE 'unconfirmed';

-- AlterTable
ALTER TABLE "action_log" ADD COLUMN     "action_id" UUID,
ADD COLUMN     "step" INTEGER,
ADD COLUMN     "write_id" UUID,
ADD COLUMN     "write_key" VARCHAR(64);

-- CreateIndex
CREATE INDEX "action_log_write_key_idx" ON "action_log"("write_key");
