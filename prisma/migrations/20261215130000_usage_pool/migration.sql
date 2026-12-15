-- Additive. Splits the monthly spend into two pools: member answers and everything else.
-- Existing rows take the default and count as exec.
ALTER TABLE "usage_records" ADD COLUMN "pool" VARCHAR(16) NOT NULL DEFAULT 'exec';

CREATE INDEX "usage_records_pool_at_idx" ON "usage_records"("pool", "at");
