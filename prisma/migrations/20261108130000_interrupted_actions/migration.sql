-- AlterEnum
ALTER TYPE "pending_state" ADD VALUE 'interrupted';

-- AlterEnum
ALTER TYPE "action_outcome" ADD VALUE 'interrupted';

-- AlterTable
ALTER TABLE "pending_actions" ADD COLUMN     "claimed_at" TIMESTAMPTZ(3);

-- CreateIndex
CREATE INDEX "pending_actions_state_claimed_at_idx" ON "pending_actions"("state", "claimed_at");

