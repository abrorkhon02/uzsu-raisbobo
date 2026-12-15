-- Additive. One row per member-tier Telegram id and Berlin date: the requests counted against the daily cap
-- and whether the over-cap line was already sent that day. Holds no message content.
CREATE TABLE "member_daily_usage" (
    "telegram_user_id" BIGINT NOT NULL,
    "day" VARCHAR(10) NOT NULL,
    "requests" INTEGER NOT NULL,
    "capped_notice" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "member_daily_usage_pkey" PRIMARY KEY ("telegram_user_id","day")
);
