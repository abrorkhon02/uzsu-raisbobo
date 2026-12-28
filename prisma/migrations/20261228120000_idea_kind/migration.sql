-- Additive. What was sent to the developer: an idea, a fault or a report. Every earlier row is an idea.
ALTER TABLE "ideas" ADD COLUMN "kind" VARCHAR(8) NOT NULL DEFAULT 'idea';
