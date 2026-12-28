-- Additive. What a claimed position needs beside itself: the address it was made with, who was told and where the link to
-- Linear stands. The only address is in position_requests, and it is emptied once that link is settled. That a link
-- state is written for a decided claim alone is held by the store, since it spans two tables.
CREATE TYPE "PositionLink" AS ENUM ('linked', 'none', 'two', 'held', 'country', 'pending', 'failed', 'skipped');

CREATE TYPE "PositionNoticeState" AS ENUM ('sending', 'sent', 'failed');

CREATE TABLE "position_requests" (
    "claim_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "email" VARCHAR(254),
    "username" VARCHAR(32),
    "decider_username" VARCHAR(32),
    "reminded_at" TIMESTAMPTZ(3),
    "owner_told_at" TIMESTAMPTZ(3),
    "link" "PositionLink",
    -- When the link is tried again; empty when it never is.
    "link_next" TIMESTAMPTZ(3),

    CONSTRAINT "position_requests_pkey" PRIMARY KEY ("claim_id"),
    CONSTRAINT "position_requests_version_check" CHECK ("version" >= 1),
    CONSTRAINT "position_requests_email_check" CHECK ("email" <> '' AND "email" = lower("email")),
    CONSTRAINT "position_requests_username_check" CHECK ("username" <> ''),
    CONSTRAINT "position_requests_decider_check" CHECK ("decider_username" <> ''),
    -- The address is there exactly while the link is open: not tried, or tried again later.
    CONSTRAINT "position_requests_settled_check" CHECK (("email" IS NULL) = ("link" IS NOT NULL AND "link_next" IS NULL)),
    CONSTRAINT "position_requests_next_check" CHECK (
        ("link_next" IS NULL OR coalesce("link" IN ('pending', 'none'), false)) AND ("link" IS DISTINCT FROM 'pending' OR "link_next" IS NOT NULL)),
    CONSTRAINT "position_requests_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "positions"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- One message a person about a claim.
CREATE TABLE "position_notices" (
    "claim_id" UUID NOT NULL,
    "recipient" BIGINT NOT NULL,
    "message_id" INTEGER,
    "state" "PositionNoticeState" NOT NULL,
    -- What the message shows: the version of the open claim, 0 for the closed card, empty when it has to be drawn.
    "drawn" INTEGER,

    CONSTRAINT "position_notices_pkey" PRIMARY KEY ("claim_id", "recipient"),
    CONSTRAINT "position_notices_message_check" CHECK (("message_id" IS NOT NULL) = ("state" = 'sent')),
    CONSTRAINT "position_notices_drawn_check" CHECK ("drawn" IS NULL OR ("state" = 'sent' AND "drawn" >= 0)),
    CONSTRAINT "position_notices_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "position_requests"("claim_id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- When somebody with a stored form was asked to add a position.
ALTER TABLE "member_details" ADD COLUMN "position_asked_at" TIMESTAMPTZ(3);
