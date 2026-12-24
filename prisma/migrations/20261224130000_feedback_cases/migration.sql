-- Additive. Feedback cases: who sent one (named cases only), whom it is about, what happened to it, its cards in Telegram.
-- Code from before these tables keeps working. No message below holds a value of a row.

-- CreateTable
CREATE TABLE "feedback_cases" (
    "id" UUID NOT NULL,
    "reference" VARCHAR(7) NOT NULL,
    "access_key_hash" CHAR(64),
    "anonymous" BOOLEAN NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "country" VARCHAR(6) NOT NULL,
    "route" VARCHAR(12) NOT NULL,
    "global_only" BOOLEAN NOT NULL,
    "subject_ids" BIGINT[] NOT NULL,
    "subject_unresolved" BOOLEAN NOT NULL,
    "subject_country" VARCHAR(6),
    "status" VARCHAR(11) NOT NULL DEFAULT 'RECEIVED',
    "body" VARCHAR(1200) NOT NULL,
    "submitted_on" DATE NOT NULL,
    "submitted_at" TIMESTAMPTZ(3),
    "closed_on" DATE,
    "event_seq" INTEGER NOT NULL DEFAULT 0,
    "delivery_pending" BOOLEAN NOT NULL DEFAULT true,
    "sender_id" UUID,

    CONSTRAINT "feedback_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "feedback_senders" (
    "id" UUID NOT NULL,
    "telegram_id" BIGINT NOT NULL,
    "username" VARCHAR(64),
    "display_name" VARCHAR(256) NOT NULL,

    CONSTRAINT "feedback_senders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "feedback_events" (
    "id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "kind" VARCHAR(15) NOT NULL,
    "text" VARCHAR(1200),
    "from_status" VARCHAR(11),
    "to_status" VARCHAR(11),
    "actor_id" BIGINT,
    "actor_name" VARCHAR(64),
    "occurred_on" DATE NOT NULL,
    "occurred_at" TIMESTAMPTZ(3),
    "push_pending" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "feedback_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "feedback_copies" (
    "id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "kind" VARCHAR(12) NOT NULL,
    "chat_id" BIGINT NOT NULL,
    "thread_id" INTEGER,
    "message_id" INTEGER,
    "delivery_pending" BOOLEAN NOT NULL DEFAULT true,
    "refresh_pending" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "feedback_copies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "feedback_notices" (
    "id" UUID NOT NULL,
    "copy_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "delivery_pending" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "feedback_notices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "feedback_cases_reference_key" ON "feedback_cases"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "feedback_cases_access_key_hash_key" ON "feedback_cases"("access_key_hash");

-- CreateIndex
CREATE UNIQUE INDEX "feedback_cases_sender_id_key" ON "feedback_cases"("sender_id");

-- CreateIndex
CREATE INDEX "feedback_cases_route_status_idx" ON "feedback_cases"("route", "status");

-- CreateIndex
CREATE INDEX "feedback_cases_closed_on_idx" ON "feedback_cases"("closed_on");

-- CreateIndex
CREATE INDEX "feedback_senders_telegram_id_idx" ON "feedback_senders"("telegram_id");

-- CreateIndex
CREATE UNIQUE INDEX "feedback_events_case_id_seq_key" ON "feedback_events"("case_id", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "feedback_copies_case_id_kind_chat_id_key" ON "feedback_copies"("case_id", "kind", "chat_id");

-- CreateIndex
CREATE INDEX "feedback_notices_event_id_idx" ON "feedback_notices"("event_id");

-- CreateIndex
CREATE UNIQUE INDEX "feedback_notices_copy_id_event_id_key" ON "feedback_notices"("copy_id", "event_id");

-- AddForeignKey
ALTER TABLE "feedback_cases" ADD CONSTRAINT "feedback_cases_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "feedback_senders"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "feedback_events" ADD CONSTRAINT "feedback_events_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "feedback_cases"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "feedback_copies" ADD CONSTRAINT "feedback_copies_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "feedback_cases"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "feedback_notices" ADD CONSTRAINT "feedback_notices_copy_id_fkey" FOREIGN KEY ("copy_id") REFERENCES "feedback_copies"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "feedback_notices" ADD CONSTRAINT "feedback_notices_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "feedback_events"("id") ON DELETE CASCADE ON UPDATE NO ACTION;


-- An anonymous case has a key and nothing of its sender: no sender row, no time of day.
ALTER TABLE "feedback_cases" ADD CONSTRAINT "feedback_cases_anonymous_check" CHECK (
    ("anonymous" AND "access_key_hash" IS NOT NULL AND "sender_id" IS NULL AND "submitted_at" IS NULL)
    OR (NOT "anonymous" AND "access_key_hash" IS NULL AND "sender_id" IS NOT NULL AND "submitted_at" IS NOT NULL)
);
ALTER TABLE "feedback_cases" ADD CONSTRAINT "feedback_cases_values_check" CHECK (
    "reference" ~ '^UZ-[0-9A-HJKMNP-TV-Z]{4}$'
    AND "access_key_hash" ~ '^[0-9a-f]{64}$' IS NOT FALSE
    AND "kind" IN ('IDEA', 'FEEDBACK', 'PERSON', 'COMPLIANCE')
    AND "country" IN ('DE', 'UK', 'Global')
    AND "body" <> ''
    AND 0 < ALL ("subject_ids") AND array_position("subject_ids", NULL) IS NULL
    AND "subject_country" IN ('DE', 'UK', 'Global') IS NOT FALSE
);
-- The open leadership topic is for ideas and feedback that concern nobody. "UzSU Global only" is kept. Nobody can tell
-- which groups an unresolved person is in, so a case about one stays with UzSU Global.
ALTER TABLE "feedback_cases" ADD CONSTRAINT "feedback_cases_route_check" CHECK (
    ("route" = 'team' AND "kind" IN ('IDEA', 'FEEDBACK') AND "country" <> 'Global' AND "subject_ids" = '{}' AND NOT "global_only")
    OR ("route" = 'confidential' AND ("kind" IN ('PERSON', 'COMPLIANCE') OR "subject_ids" <> '{}') AND NOT "global_only")
    OR ("route" = 'star' AND NOT "global_only")
    OR "route" = 'global'
    OR ("route" = 'about_global' AND "subject_ids" <> '{}')
);
ALTER TABLE "feedback_cases" ADD CONSTRAINT "feedback_cases_unresolved_check" CHECK ("route" = 'global' OR NOT "subject_unresolved");
ALTER TABLE "feedback_cases" ADD CONSTRAINT "feedback_cases_status_check" CHECK (
    ("status" IN ('RECEIVED', 'SEEN', 'IN_PROGRESS') AND "closed_on" IS NULL)
    OR ("status" IN ('IMPLEMENTED', 'DECLINED', 'WITHDRAWN') AND "closed_on" IS NOT NULL)
);

ALTER TABLE "feedback_senders" ADD CONSTRAINT "feedback_senders_telegram_id_check" CHECK ("telegram_id" > 0);

-- What a reader does names the reader and the time; what the sender does names nobody. Only a named sender is told, and
-- only of a new status or a reply. A closing carries its result or reason.
ALTER TABLE "feedback_events" ADD CONSTRAINT "feedback_events_actor_check" CHECK (
    ("kind" IN ('SENDER_ADDITION', 'WITHDRAWN') AND "actor_id" IS NULL AND "actor_name" IS NULL)
    OR ("kind" IN ('STATUS_CHANGE', 'PUBLIC_REPLY', 'INTERNAL_NOTE')
        AND "actor_id" IS NOT NULL AND "actor_name" IS NOT NULL AND "occurred_at" IS NOT NULL)
);
ALTER TABLE "feedback_events" ADD CONSTRAINT "feedback_events_push_check" CHECK (
    NOT "push_pending" OR "kind" IN ('STATUS_CHANGE', 'PUBLIC_REPLY')
);
ALTER TABLE "feedback_events" ADD CONSTRAINT "feedback_events_text_check" CHECK (
    COALESCE("text", '') <> ''
    OR "kind" = 'WITHDRAWN'
    OR ("kind" = 'STATUS_CHANGE' AND "to_status" IN ('SEEN', 'IN_PROGRESS') IS TRUE)
);

-- A copy in a group goes to a group, a private one to a person; it is delivered once it has its message.
ALTER TABLE "feedback_copies" ADD CONSTRAINT "feedback_copies_kind_check" CHECK (
    ("kind" IN ('TEAM', 'CONFIDENTIAL', 'STAR') AND "chat_id" < 0)
    OR ("kind" = 'PRIVATE' AND "chat_id" > 0 AND "thread_id" IS NULL)
);
ALTER TABLE "feedback_copies" ADD CONSTRAINT "feedback_copies_message_check" CHECK (
    "delivery_pending" = ("message_id" IS NULL)
);

-- What decides the readers, and whether there is a sender, is settled at the creation. A closed case stays closed.
CREATE FUNCTION "feedback_cases_fixed"() RETURNS trigger AS $$
BEGIN
    IF (NEW."id", NEW."kind", NEW."country", NEW."route", NEW."global_only", NEW."subject_ids", NEW."subject_unresolved", NEW."subject_country", NEW."anonymous", NEW."sender_id")
        IS DISTINCT FROM (OLD."id", OLD."kind", OLD."country", OLD."route", OLD."global_only", OLD."subject_ids", OLD."subject_unresolved", OLD."subject_country", OLD."anonymous", OLD."sender_id") THEN
        RAISE EXCEPTION 'a feedback case keeps its kind, country, route, subjects and sender' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."status" IN ('IMPLEMENTED', 'DECLINED', 'WITHDRAWN')
        AND (NEW."status", NEW."closed_on") IS DISTINCT FROM (OLD."status", OLD."closed_on") THEN
        RAISE EXCEPTION 'a closed feedback case stays closed' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "feedback_cases_fixed" BEFORE UPDATE ON "feedback_cases"
    FOR EACH ROW EXECUTE FUNCTION "feedback_cases_fixed"();

-- What the sender of an anonymous case does has a date and no time, and an anonymous sender is never written to.
-- Nobody acts on a case about themselves.
CREATE FUNCTION "feedback_events_match_case"() RETURNS trigger AS $$
DECLARE
    is_anonymous BOOLEAN;
    subjects BIGINT[];
BEGIN
    SELECT "anonymous", "subject_ids" INTO is_anonymous, subjects FROM "feedback_cases" WHERE "id" = NEW."case_id";
    IF is_anonymous IS NULL THEN
        RETURN NEW; -- The foreign key reports a missing case.
    END IF;
    IF NEW."kind" IN ('SENDER_ADDITION', 'WITHDRAWN') AND is_anonymous <> (NEW."occurred_at" IS NULL) THEN
        RAISE EXCEPTION 'only an anonymous sender acts without a time' USING ERRCODE = 'check_violation';
    END IF;
    IF is_anonymous AND NEW."push_pending" THEN
        RAISE EXCEPTION 'an anonymous sender is never written to' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."actor_id" = ANY (subjects) THEN
        RAISE EXCEPTION 'nobody acts on a case about themselves' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "feedback_events_match_case" BEFORE INSERT OR UPDATE ON "feedback_events"
    FOR EACH ROW EXECUTE FUNCTION "feedback_events_match_case"();

-- The copies each route allows: TEAM on team, CONFIDENTIAL on confidential, STAR on star and on a confidential case about
-- somebody, PRIVATE on every route, so global and about_global hold private copies only. Never one in the private chat of
-- a subject.
CREATE FUNCTION "feedback_copies_match_case"() RETURNS trigger AS $$
DECLARE
    case_route VARCHAR;
    subjects BIGINT[];
BEGIN
    SELECT "route", "subject_ids" INTO case_route, subjects FROM "feedback_cases" WHERE "id" = NEW."case_id";
    IF case_route IS NULL THEN
        RETURN NEW; -- The foreign key reports a missing case.
    END IF;
    IF NOT (
        NEW."kind" = 'PRIVATE'
        OR (NEW."kind" = 'TEAM' AND case_route = 'team')
        OR (NEW."kind" = 'CONFIDENTIAL' AND case_route = 'confidential')
        OR (NEW."kind" = 'STAR' AND (case_route = 'star' OR (case_route = 'confidential' AND subjects <> '{}')))
    ) THEN
        RAISE EXCEPTION 'this route has no copy of this kind' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."chat_id" = ANY (subjects) THEN
        RAISE EXCEPTION 'nobody gets a copy of a case about themselves' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "feedback_copies_match_case" BEFORE INSERT OR UPDATE ON "feedback_copies"
    FOR EACH ROW EXECUTE FUNCTION "feedback_copies_match_case"();

-- A notice stands under a delivered card of the case its event belongs to.
CREATE FUNCTION "feedback_notices_match_copy"() RETURNS trigger AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM "feedback_copies" c JOIN "feedback_events" e ON e."case_id" = c."case_id"
        WHERE c."id" = NEW."copy_id" AND e."id" = NEW."event_id" AND c."message_id" IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'a notice belongs under a delivered card of its own case' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "feedback_notices_match_copy" BEFORE INSERT OR UPDATE ON "feedback_notices"
    FOR EACH ROW EXECUTE FUNCTION "feedback_notices_match_copy"();
