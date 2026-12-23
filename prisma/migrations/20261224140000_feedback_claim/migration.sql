-- The first card of a copy is claimed before it is sent, so one whose sending has no known end is never sent twice. No
-- time is kept with it: it would give an anonymous case a time of day.
ALTER TABLE "feedback_copies" ADD COLUMN "claimed" BOOLEAN NOT NULL DEFAULT false;
UPDATE "feedback_copies" SET "claimed" = true WHERE "message_id" IS NOT NULL;

-- The names a sender gave for persons whose account is not known, for the readers of the case. Settled at the creation
-- like the persons themselves.
ALTER TABLE "feedback_cases" ADD COLUMN "subject_names" VARCHAR(100)[] NOT NULL DEFAULT '{}';
ALTER TABLE "feedback_cases" ADD CONSTRAINT "feedback_cases_subject_names_check" CHECK (
    cardinality("subject_names") <= 5
    AND array_position("subject_names", NULL) IS NULL AND '' <> ALL ("subject_names")
    AND ("subject_names" = '{}' OR "subject_unresolved" OR "subject_ids" <> '{}')
);
CREATE OR REPLACE FUNCTION "feedback_cases_fixed"() RETURNS trigger AS $$
BEGIN
    IF (NEW."id", NEW."kind", NEW."country", NEW."route", NEW."global_only", NEW."subject_ids", NEW."subject_unresolved", NEW."subject_country", NEW."subject_names", NEW."anonymous", NEW."sender_id")
        IS DISTINCT FROM (OLD."id", OLD."kind", OLD."country", OLD."route", OLD."global_only", OLD."subject_ids", OLD."subject_unresolved", OLD."subject_country", OLD."subject_names", OLD."anonymous", OLD."sender_id") THEN
        RAISE EXCEPTION 'a feedback case keeps its kind, country, route, subjects and sender' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."status" IN ('IMPLEMENTED', 'DECLINED', 'WITHDRAWN')
        AND (NEW."status", NEW."closed_on") IS DISTINCT FROM (OLD."status", OLD."closed_on") THEN
        RAISE EXCEPTION 'a closed feedback case stays closed' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
