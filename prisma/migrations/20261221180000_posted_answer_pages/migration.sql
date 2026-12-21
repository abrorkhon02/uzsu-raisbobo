-- Additive. A page created by Post to chat opens for its target group; every other page stays for its asker only.
ALTER TABLE "answer_pages" ADD COLUMN "posted" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "answer_page_tombstones" ADD COLUMN "posted" BOOLEAN NOT NULL DEFAULT false;
