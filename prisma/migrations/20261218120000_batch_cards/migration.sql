-- Additive. Several actions proposed in one turn share one card: each keeps its own row, linked by the id of the
-- card's first action and ordered by its place on the card. Both columns stay null for an action on its own card.
ALTER TABLE "pending_actions" ADD COLUMN "batch_id" UUID,
ADD COLUMN "batch_index" INTEGER;

CREATE INDEX "pending_actions_batch_id_idx" ON "pending_actions"("batch_id");
