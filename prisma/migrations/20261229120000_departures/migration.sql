-- Additive. Somebody leaves UzSU in one country: what was ended step by step, so that a stop goes on where it was and the
-- whole can be taken back within a day. No name, address, title or text is kept here.

-- A question that ended because its asker, or the only one asked, left.
ALTER TYPE "QuestionCloseReason" ADD VALUE 'left';

CREATE TABLE "departures" (
    "id" UUID NOT NULL,
    "telegram_id" BIGINT NOT NULL,
    "country" VARCHAR(8) NOT NULL,
    -- Who pressed first, and on whose right the steps run now.
    "started_by" BIGINT NOT NULL,
    "actor" BIGINT NOT NULL,
    "state" VARCHAR(16) NOT NULL,
    -- Why nothing goes on by itself; empty while the tick may go on.
    "stopped" VARCHAR(16),
    -- What each step ended or switched off, by its id, and the same for taking it back.
    "steps" JSONB NOT NULL,
    "back_steps" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "changed_at" TIMESTAMPTZ(3) NOT NULL,
    "back_by" BIGINT,
    "back_at" TIMESTAMPTZ(3),
    -- The picture for the day of taking back. Nobody is shown it, and it is emptied after that.
    "avatar" VARCHAR(32),
    "photo" BYTEA,
    "thumb" BYTEA,
    "picture_type" VARCHAR(16),

    CONSTRAINT "departures_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "departures_country_check" CHECK ("country" IN ('DE', 'UK', 'Global')),
    CONSTRAINT "departures_state_check" CHECK ("state" IN ('leaving', 'left', 'returning', 'returned')),
    CONSTRAINT "departures_stopped_check" CHECK ("stopped" IS NULL OR ("stopped" IN ('refused', 'failed') AND "state" IN ('leaving', 'returning'))),
    CONSTRAINT "departures_self_check" CHECK ("started_by" <> "telegram_id" AND "actor" <> "telegram_id"),
    CONSTRAINT "departures_steps_check" CHECK (jsonb_typeof("steps") = 'object' AND jsonb_typeof("back_steps") = 'object'),
    -- Taken back within 24 hours or not at all.
    CONSTRAINT "departures_back_check" CHECK (
        ("back_at" IS NOT NULL) = ("state" IN ('returning', 'returned')) AND ("back_by" IS NULL) = ("back_at" IS NULL) AND ("back_at" IS NULL OR "back_at" < "created_at" + interval '24 hours')),
    CONSTRAINT "departures_picture_check" CHECK (
        ("photo" IS NULL) = ("thumb" IS NULL) AND ("photo" IS NULL) = ("picture_type" IS NULL) AND ("avatar" IS NULL OR "photo" IS NULL))
);

CREATE INDEX "departures_telegram_id_country_idx" ON "departures"("telegram_id", "country");

-- One at a time for a person in a country.
CREATE UNIQUE INDEX "departures_under_way_key" ON "departures"("telegram_id", "country") WHERE "state" IN ('leaving', 'returning');

-- Somebody with a position left a group of the country: whoever is above is asked once whether they left UzSU.
CREATE TABLE "group_leavings" (
    "id" UUID NOT NULL,
    "telegram_id" BIGINT NOT NULL,
    "country" VARCHAR(8) NOT NULL,
    "chat_id" BIGINT NOT NULL,
    "left_at" TIMESTAMPTZ(3) NOT NULL,
    "state" VARCHAR(16) NOT NULL,
    -- Of the last question: to whom it went, null when nobody could be reached, and when.
    "asked_to" BIGINT,
    "asked_at" TIMESTAMPTZ(3),

    CONSTRAINT "group_leavings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "group_leavings_country_check" CHECK ("country" IN ('DE', 'UK')),
    CONSTRAINT "group_leavings_state_check" CHECK ("state" IN ('waiting', 'asked', 'again', 'answered', 'over')),
    CONSTRAINT "group_leavings_asked_check" CHECK (("state" NOT IN ('asked', 'again', 'answered') OR "asked_at" IS NOT NULL) AND ("asked_to" IS NULL OR "asked_at" IS NOT NULL)),
    CONSTRAINT "group_leavings_self_check" CHECK ("asked_to" IS DISTINCT FROM "telegram_id")
);

-- One question a person and country at a time.
CREATE UNIQUE INDEX "group_leavings_open_key" ON "group_leavings"("telegram_id", "country") WHERE "state" IN ('waiting', 'asked', 'again');
