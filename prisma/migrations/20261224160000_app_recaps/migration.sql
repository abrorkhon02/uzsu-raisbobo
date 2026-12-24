-- Additive. The recaps of what a person asked in the Mini App: which stored rows each covers and the message that shows it.
-- Ids and times only. The covered and the told rows have no foreign key: a told row that is gone takes the recap away.
CREATE TABLE "app_recaps" (
    "id" UUID NOT NULL,
    "user_id" BIGINT NOT NULL,
    "message_id" INTEGER,
    "first_message_id" INTEGER NOT NULL,
    "last_message_id" INTEGER NOT NULL,
    "first_answer_at" TIMESTAMPTZ(3) NOT NULL,
    "last_at" TIMESTAMPTZ(3) NOT NULL,
    "told_message_ids" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
    "state" VARCHAR(8) NOT NULL,
    "claimed_at" TIMESTAMPTZ(3) NOT NULL,
    "sent_at" TIMESTAMPTZ(3),
    "sealed_at" TIMESTAMPTZ(3),

    CONSTRAINT "app_recaps_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "app_recaps_state_check" CHECK ("state" IN ('claimed', 'sent', 'merged', 'closed')),
    CONSTRAINT "app_recaps_sent_check" CHECK (
        ("message_id" IS NULL) = ("sent_at" IS NULL)
        AND ("state" NOT IN ('sent', 'merged') OR "message_id" IS NOT NULL)
    )
);

-- The claim of a sitting: its last answer is recapped once.
CREATE UNIQUE INDEX "app_recaps_user_id_last_message_id_key" ON "app_recaps"("user_id", "last_message_id");
CREATE INDEX "app_recaps_user_id_last_at_idx" ON "app_recaps"("user_id", "last_at");
