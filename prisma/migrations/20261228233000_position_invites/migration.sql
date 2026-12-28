-- Additive. Invites by link: a position offered to somebody Rais does not know yet. Only the hash of the code is kept. The
-- first name and the address are emptied when the invite ends, the address also when it is taken: from then on the only
-- one is in position_requests, until "link_until" at the latest.
CREATE TYPE "PositionInviteState" AS ENUM ('open', 'taken', 'withdrawn', 'replaced');

-- The link waits for the word of the inviter. The checks below compare the value as text, since a new value of a type
-- cannot be used in the transaction that adds it.
ALTER TYPE "PositionLink" ADD VALUE 'waiting';

ALTER TABLE "position_requests"
    -- For a position given by an invite: when the link is given up and the address emptied, whatever its state.
    ADD COLUMN "link_until" TIMESTAMPTZ(3),
    DROP CONSTRAINT "position_requests_next_check",
    ADD CONSTRAINT "position_requests_next_check" CHECK (
        ("link_next" IS NULL OR coalesce("link"::text IN ('pending', 'none', 'waiting'), false))
        AND (NOT coalesce("link"::text IN ('pending', 'waiting'), false) OR "link_next" IS NOT NULL)),
    ADD CONSTRAINT "position_requests_until_check" CHECK (
        ("link"::text IS DISTINCT FROM 'waiting' OR "link_until" IS NOT NULL) AND ("link_next" IS NULL OR "link_until" IS NULL OR "link_next" <= "link_until"));

CREATE TABLE "position_invites" (
    "id" UUID NOT NULL,
    "code_hash" VARCHAR(64) NOT NULL,
    "inviter" BIGINT NOT NULL,
    "first_name" VARCHAR(64),
    "country" VARCHAR(8) NOT NULL,
    "team" VARCHAR(16),
    "rank" "PositionRank" NOT NULL,
    "title" VARCHAR(64),
    "email" VARCHAR(254),
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "state" "PositionInviteState" NOT NULL,
    "taken_by" BIGINT,
    "taken_at" TIMESTAMPTZ(3),
    "claim_id" UUID,
    -- When the inviter said "Not them".
    "disowned_at" TIMESTAMPTZ(3),
    -- The register entries as they were before the link made through this invite, without an address; empty without one.
    "link_made" JSONB,
    -- The form the taker had before the one of the taking, for "Not them" to put back; empty without one and after it.
    "form_before" JSONB,
    -- The one link into the group of the team that Rais made for the taker, until it is revoked or used or its day is over.
    "group_chat" BIGINT,
    "group_link" VARCHAR(255),
    "group_until" TIMESTAMPTZ(3),

    CONSTRAINT "position_invites_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "position_invites_code_check" CHECK ("code_hash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "position_invites_country_check" CHECK ("country" IN ('DE', 'UK', 'Global')),
    CONSTRAINT "position_invites_team_check" CHECK ("team" IS NULL OR "team" IN ('operations', 'infocom', 'finance-coop', 'it', 'strategy')),
    CONSTRAINT "position_invites_leadership_check" CHECK (("rank" = 'leadership') = ("team" IS NULL)),
    CONSTRAINT "position_invites_title_check" CHECK ("title" <> ''),
    CONSTRAINT "position_invites_name_check" CHECK ("first_name" <> ''),
    CONSTRAINT "position_invites_email_check" CHECK ("email" <> '' AND "email" = lower("email")),
    -- Seven days in hours: a day is not always 24 of them where the clocks change.
    CONSTRAINT "position_invites_ends_check" CHECK ("ends_at" > "created_at" AND "ends_at" <= "created_at" + interval '168 hours'),
    -- One taker, never the inviter, and never after the end.
    CONSTRAINT "position_invites_taken_check" CHECK (
        ("taken_by" IS NOT NULL) = ("state" = 'taken') AND ("taken_at" IS NOT NULL) = ("state" = 'taken') AND ("claim_id" IS NOT NULL) = ("state" = 'taken')),
    CONSTRAINT "position_invites_taker_check" CHECK ("taken_by" <> "inviter"),
    CONSTRAINT "position_invites_in_time_check" CHECK ("taken_at" < "ends_at"),
    CONSTRAINT "position_invites_private_check" CHECK (
        ("email" IS NULL OR "state" = 'open') AND ("first_name" IS NULL OR "state" IN ('open', 'taken'))),
    CONSTRAINT "position_invites_after_check" CHECK ("state" = 'taken' OR ("disowned_at" IS NULL AND "link_made" IS NULL AND "form_before" IS NULL AND "group_link" IS NULL)),
    CONSTRAINT "position_invites_form_check" CHECK ("disowned_at" IS NULL OR "form_before" IS NULL),
    CONSTRAINT "position_invites_group_check" CHECK (("group_chat" IS NULL) = ("group_link" IS NULL) AND ("group_until" IS NULL) = ("group_link" IS NULL)),
    CONSTRAINT "position_invites_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "positions"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "position_invites_code_hash_key" ON "position_invites"("code_hash");

CREATE UNIQUE INDEX "position_invites_claim_id_key" ON "position_invites"("claim_id");

CREATE INDEX "position_invites_state_idx" ON "position_invites"("state");
