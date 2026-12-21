-- Additive. Ideas Rais sent to the developer on a press, and the per-person daily count of proposals. Decided ideas are purged after 180 days.
CREATE TABLE "idea_proposal_daily_usage" (
    "telegram_user_id" BIGINT NOT NULL,
    "day" VARCHAR(10) NOT NULL,
    "proposals" INTEGER NOT NULL,

    CONSTRAINT "idea_proposal_daily_usage_pkey" PRIMARY KEY ("telegram_user_id","day")
);

CREATE TABLE "ideas" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "asker_id" BIGINT NOT NULL,
    "chat_id" BIGINT NOT NULL,
    "tier" VARCHAR(8) NOT NULL,
    "title" VARCHAR(80) NOT NULL,
    "summary" VARCHAR(600) NOT NULL,
    "status" VARCHAR(8) NOT NULL,
    "decided_at" TIMESTAMPTZ(3),
    "notified_at" TIMESTAMPTZ(3),

    CONSTRAINT "ideas_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ideas_tier_check" CHECK ("tier" IN ('exec', 'officer', 'member')),
    CONSTRAINT "ideas_status_check" CHECK ("status" IN ('new', 'taken', 'skipped'))
);

CREATE INDEX "ideas_status_created_at_idx" ON "ideas"("status", "created_at");

