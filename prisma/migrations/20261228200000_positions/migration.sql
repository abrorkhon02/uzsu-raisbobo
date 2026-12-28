-- Additive. Who has which position in which country and team. A claimed position gives nothing; nothing is deleted when
-- one is declined or ends. No name and no e-mail address, only Telegram ids and the person's own words for the position.
CREATE TYPE "PositionRank" AS ENUM ('leadership', 'executive', 'officer', 'member');

CREATE TYPE "PositionState" AS ENUM ('claimed', 'confirmed', 'declined', 'ended');

CREATE TYPE "PositionSource" AS ENUM ('claim', 'files');

CREATE TYPE "PositionEnd" AS ENUM ('replaced', 'removed', 'promoted', 'unlisted');

CREATE TABLE "positions" (
    "id" UUID NOT NULL,
    "telegram_id" BIGINT NOT NULL,
    "country" VARCHAR(8) NOT NULL,
    "team" VARCHAR(16),
    "rank" "PositionRank" NOT NULL,
    "title" VARCHAR(64),
    "state" "PositionState" NOT NULL,
    "source" "PositionSource" NOT NULL,
    "claimed_by" BIGINT,
    "claimed_at" TIMESTAMPTZ(3),
    "decided_by" BIGINT,
    "decided_at" TIMESTAMPTZ(3),
    "since" DATE,
    "ended_by" BIGINT,
    "ended_at" TIMESTAMPTZ(3),
    "ended_why" "PositionEnd",
    -- The declined claim this position was confirmed in place of.
    "adjusts" UUID,

    CONSTRAINT "positions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "positions_country_check" CHECK ("country" IN ('DE', 'UK', 'Global')),
    CONSTRAINT "positions_team_check" CHECK ("team" IS NULL OR "team" IN ('operations', 'infocom', 'finance-coop', 'it', 'strategy')),
    CONSTRAINT "positions_leadership_check" CHECK (("rank" = 'leadership') = ("team" IS NULL)),
    CONSTRAINT "positions_title_check" CHECK ("title" <> ''),
    CONSTRAINT "positions_claimed_check" CHECK (
        ("claimed_by" IS NOT NULL) = ("source" = 'claim') AND ("claimed_at" IS NOT NULL) = ("source" = 'claim')),
    -- Somebody decided everything but an open claim and one its person replaced. The files name nobody who did.
    CONSTRAINT "positions_decided_check" CHECK (
        ("decided_at" IS NULL) = ("state" = 'claimed' OR "ended_why" IS NOT DISTINCT FROM 'replaced')
        AND ("decided_by" IS NOT NULL) = ("decided_at" IS NOT NULL AND "source" = 'claim')),
    CONSTRAINT "positions_source_check" CHECK ("source" = 'claim' OR ("state" IN ('confirmed', 'ended') AND "ended_why" IS DISTINCT FROM 'replaced')),
    CONSTRAINT "positions_unlisted_check" CHECK ("ended_why" IS DISTINCT FROM 'unlisted' OR "source" = 'files'),
    CONSTRAINT "positions_since_check" CHECK (
        ("since" IS NOT NULL) = ("source" = 'claim' AND ("state" = 'confirmed' OR coalesce("ended_why" IN ('removed', 'promoted'), false)))),
    CONSTRAINT "positions_ended_check" CHECK (
        ("ended_at" IS NOT NULL) = ("state" = 'ended') AND ("ended_by" IS NOT NULL) = ("state" = 'ended' AND "ended_why" IS DISTINCT FROM 'unlisted') AND ("ended_why" IS NOT NULL) = ("state" = 'ended')),
    -- Nobody decides about themselves; only an own open claim is ended by its person.
    CONSTRAINT "positions_self_check" CHECK (
        "decided_by" IS DISTINCT FROM "telegram_id" AND ("ended_why" IS NULL OR ("ended_why" = 'replaced') = ("ended_by" = "telegram_id"))),
    CONSTRAINT "positions_adjusts_check" CHECK ("adjusts" IS NULL OR "since" IS NOT NULL),
    CONSTRAINT "positions_adjusts_fkey" FOREIGN KEY ("adjusts") REFERENCES "positions"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "positions_telegram_id_idx" ON "positions"("telegram_id");

CREATE UNIQUE INDEX "positions_adjusts_key" ON "positions"("adjusts");

-- One open claim a person.
CREATE UNIQUE INDEX "positions_open_claim_key" ON "positions"("telegram_id") WHERE "state" = 'claimed';

-- The same position once a person.
CREATE UNIQUE INDEX "positions_confirmed_key" ON "positions"("telegram_id", "country", "rank", (coalesce("team", ''))) WHERE "state" = 'confirmed';
