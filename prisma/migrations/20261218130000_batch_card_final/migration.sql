-- Additive. When a shared card got its last edit: null while its actions wait or run, and for an action on a card of
-- its own. Recovery edits once the card of a batch whose actions all ended while this is still null.
ALTER TABLE "pending_actions" ADD COLUMN "card_final_at" TIMESTAMPTZ(3);
