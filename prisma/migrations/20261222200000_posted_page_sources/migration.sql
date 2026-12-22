-- The sources of a page posted to a group, as [{"title", "url", "pageId"}], judged at every read. Null for every other page,
-- whose sources stand on its answer's row, and for posted pages from before this column. Code from before this column keeps
-- working.
ALTER TABLE "answer_pages" ADD COLUMN "sources" JSONB;
