-- Additive. Meetings Rais created in Google Calendar: the Google event id (unique, chosen by Rais before the
-- insert), the title, start and end, the Meet link (null until Google confirms), how many people were invited
-- (never their emails), the Telegram id of the person who asked (the authority for who may change or cancel),
-- and where it was asked. A row is inserted as pending before Google is called, so it counts against the daily
-- limit and names the event to clean up when the insert fails; it becomes active once Google confirms, or discarding
-- once cleanup claims it, and cancelled when its event is deleted. The revision rises when a confirmed change claims
-- the row and again when its result is written. Active and cancelled rows ended more than 90 days ago are deleted by
-- the minute sweep; pending and discarding rows are kept until cleanup finishes.
CREATE TABLE "calendar_meetings" (
    "id" UUID NOT NULL,
    "event_id" VARCHAR(256) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "start_at" TIMESTAMPTZ(3) NOT NULL,
    "end_at" TIMESTAMPTZ(3) NOT NULL,
    "meet_link" VARCHAR(128),
    "invitee_count" SMALLINT NOT NULL,
    "creator_telegram_id" BIGINT NOT NULL,
    "chat_id" BIGINT NOT NULL,
    "thread_id" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "state" VARCHAR(16) NOT NULL DEFAULT 'pending',
    "revision" INTEGER NOT NULL DEFAULT 0,
    "cancelled_at" TIMESTAMPTZ(3),

    CONSTRAINT "calendar_meetings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "calendar_meetings_state_check" CHECK ("state" IN ('pending', 'active', 'discarding', 'cancelled')),
    CONSTRAINT "calendar_meetings_cancelled_check" CHECK (("state" = 'cancelled') = ("cancelled_at" IS NOT NULL)),
    CONSTRAINT "calendar_meetings_link_check" CHECK ("state" <> 'active' OR "meet_link" IS NOT NULL)
);

CREATE UNIQUE INDEX "calendar_meetings_event_id_key" ON "calendar_meetings"("event_id");
CREATE INDEX "calendar_meetings_creator_telegram_id_created_at_idx" ON "calendar_meetings"("creator_telegram_id", "created_at");
CREATE INDEX "calendar_meetings_start_at_idx" ON "calendar_meetings"("start_at");
CREATE INDEX "calendar_meetings_state_created_at_idx" ON "calendar_meetings"("state", "created_at");
