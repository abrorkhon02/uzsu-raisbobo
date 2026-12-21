-- Additive. Long model answers shown on a page, and the ids and gates of pages already deleted. A page is deleted after
-- 30 days and leaves a tombstone for 180 days that keeps its id and gate (chat, asker, required tier), never its content.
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
    "chat_id" BIGINT NOT NULL,
    "asker_id" BIGINT NOT NULL,
    "required_tier" VARCHAR(8) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "answer_page_tombstones_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "answer_page_tombstones_required_tier_known" CHECK ("required_tier" IN ('exec', 'officer', 'member'))
);

CREATE INDEX "answer_page_tombstones_deleted_at_idx" ON "answer_page_tombstones"("deleted_at");
