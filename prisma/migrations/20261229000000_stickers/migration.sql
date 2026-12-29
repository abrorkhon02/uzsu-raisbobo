-- Additive. The stickers Rais sends on his own: who switched them off, the one sticker a day of a chat and of a person,
-- and the tasks finished on a day, counted for the third one. Ids and Berlin days only; older days are deleted.
CREATE TABLE "sticker_offs" (
    "user_id" BIGINT NOT NULL,

    CONSTRAINT "sticker_offs_pkey" PRIMARY KEY ("user_id")
);

CREATE TABLE "sticker_sends" (
    "day" VARCHAR(10) NOT NULL,
    "chat_id" BIGINT NOT NULL,
    "user_id" BIGINT NOT NULL,

    CONSTRAINT "sticker_sends_pkey" PRIMARY KEY ("day", "chat_id")
);

CREATE UNIQUE INDEX "sticker_sends_day_user_id_key" ON "sticker_sends"("day", "user_id");

CREATE TABLE "sticker_finishes" (
    "user_id" BIGINT NOT NULL,
    "day" VARCHAR(10) NOT NULL,
    "issue_id" VARCHAR(64) NOT NULL,

    CONSTRAINT "sticker_finishes_pkey" PRIMARY KEY ("user_id", "day", "issue_id")
);
