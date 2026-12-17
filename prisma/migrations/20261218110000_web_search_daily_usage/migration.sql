-- Additive. Web searches one Telegram id made on a Berlin date, counted against the daily search cap. Holds no query or result text.
CREATE TABLE "web_search_daily_usage" (
    "telegram_user_id" BIGINT NOT NULL,
    "day" VARCHAR(10) NOT NULL,
    "searches" INTEGER NOT NULL,

    CONSTRAINT "web_search_daily_usage_pkey" PRIMARY KEY ("telegram_user_id","day")
);
