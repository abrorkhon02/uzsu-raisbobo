-- Additive. Marks the knowledge pages published to the web in Notion; members read only those.
-- Existing rows take the default and stay hidden from members until the next sync reads the flag.
ALTER TABLE "knowledge_pages" ADD COLUMN "public" BOOLEAN NOT NULL DEFAULT false;
