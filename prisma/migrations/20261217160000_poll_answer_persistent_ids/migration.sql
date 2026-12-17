-- Additive. The persistent ids of the options a vote chose; empty for votes stored before they were kept.
ALTER TABLE "poll_answers" ADD COLUMN "option_persistent_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
