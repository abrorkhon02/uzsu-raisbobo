-- Additive. Voice messages a member sent on a Berlin date, counted against the daily voice cap. Holds no audio or text.
ALTER TABLE "member_daily_usage" ADD COLUMN "voice_notes" INTEGER NOT NULL DEFAULT 0;
