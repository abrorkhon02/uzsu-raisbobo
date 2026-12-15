-- Additive. The web link of a knowledge page published to the web in Notion; NULL when it is not
-- published. Members read only pages with a link, and get that link instead of the workspace url.
-- Existing rows take NULL and stay hidden from members until the next sync reads the link.
ALTER TABLE "knowledge_pages" ADD COLUMN "public_url" TEXT;
