-- Additive. The Notion workspace a knowledge page was synced from: DE (UzSU Germany) or UK (UzSU UK).
-- Every existing row came from the single workspace the bot read so far, the Germany one.
ALTER TABLE "knowledge_pages" ADD COLUMN "workspace" VARCHAR(2) NOT NULL DEFAULT 'DE';
