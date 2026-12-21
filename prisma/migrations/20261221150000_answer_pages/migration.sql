-- Additive. Long model answers shown on a page, the ids of pages already deleted, and the follow-up questions asked on
-- a page. A page is deleted after 30 days and leaves a tombstone for 180 days; its follow-ups go with it.
CREATE TABLE "answer_pages" (
    "id" VARCHAR(22) NOT NULL,
    "chat_id" BIGINT NOT NULL,
    "asker_id" BIGINT NOT NULL,
    "thread_id" INTEGER,
    "required_tier" VARCHAR(8) NOT NULL,
    "question" VARCHAR(300) NOT NULL,
    "markdown" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "answer_pages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "answer_pages_required_tier_known" CHECK ("required_tier" IN ('exec', 'officer', 'member'))
);

CREATE INDEX "answer_pages_created_at_idx" ON "answer_pages"("created_at");

CREATE TABLE "answer_page_tombstones" (
    "id" VARCHAR(22) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "answer_page_tombstones_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "answer_page_tombstones_deleted_at_idx" ON "answer_page_tombstones"("deleted_at");

CREATE TABLE "answer_follow_ups" (
    "id" UUID NOT NULL,
    "page_id" VARCHAR(22) NOT NULL,
    "user_id" BIGINT NOT NULL,
    "question" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "posted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "answer_follow_ups_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "answer_follow_ups_page_id_fkey" FOREIGN KEY ("page_id") REFERENCES "answer_pages"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "answer_follow_ups_page_id_user_id_idx" ON "answer_follow_ups"("page_id", "user_id");
