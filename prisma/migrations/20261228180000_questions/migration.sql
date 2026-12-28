-- Additive. Questions through Rais: one row per question and one per person asked. A file is an entry
-- {fileId, name, kind, size} that names a file in Telegram; no byte of a file is stored. 5 files of 20 MB each at most.
CREATE TYPE "QuestionCloseReason" AS ENUM ('answered', 'asker', 'time');

CREATE TYPE "QuestionSendState" AS ENUM ('waiting', 'claimed', 'sent', 'not_reached');

CREATE TABLE "questions" (
    "id" UUID NOT NULL,
    "asker_id" BIGINT NOT NULL,
    "text" VARCHAR(1000) NOT NULL,
    "files" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "closed_at" TIMESTAMPTZ(3),
    "closed_why" "QuestionCloseReason",
    "end_claimed_at" TIMESTAMPTZ(3),
    "end_sent_at" TIMESTAMPTZ(3),
    "withdrawn_at" TIMESTAMPTZ(3),

    CONSTRAINT "questions_pkey" PRIMARY KEY ("id"),
    -- A withdrawn question keeps its row, so that it still counts for the day, and nothing that was said in it.
    CONSTRAINT "questions_text_check" CHECK (("withdrawn_at" IS NULL) = (char_length("text") > 0)),
    CONSTRAINT "questions_withdrawn_check" CHECK ("withdrawn_at" IS NULL OR "files" = '[]'::jsonb),
    CONSTRAINT "questions_files_check" CHECK (
        CASE WHEN jsonb_typeof("files") = 'array'
             THEN jsonb_array_length("files") <= 5 AND NOT jsonb_path_exists("files", '$[*] ? (@.size > 20971520)')
             ELSE false END),
    CONSTRAINT "questions_closed_check" CHECK (("closed_at" IS NULL) = ("closed_why" IS NULL)),
    CONSTRAINT "questions_end_check" CHECK (
        ("end_claimed_at" IS NULL OR "closed_at" IS NOT NULL) AND ("end_sent_at" IS NULL OR "end_claimed_at" IS NOT NULL))
);

CREATE TABLE "question_people" (
    "question_id" UUID NOT NULL,
    "user_id" BIGINT NOT NULL,
    "state" "QuestionSendState" NOT NULL DEFAULT 'waiting',
    "message_id" INTEGER,
    "answer" VARCHAR(4000),
    "answer_files" JSONB NOT NULL DEFAULT '[]',
    "answered_at" TIMESTAMPTZ(3),
    "mentioned_on" DATE,
    -- The messages with the question's files below the message with the question: a reply to one of them answers it too.
    "file_message_ids" INTEGER[] NOT NULL DEFAULT '{}',
    -- The person's own message that holds the answer, so that an edit of it changes the answer; NULL for one given in the app.
    "answer_message_id" INTEGER,

    CONSTRAINT "question_people_pkey" PRIMARY KEY ("question_id", "user_id"),
    CONSTRAINT "question_people_message_check" CHECK (("state" = 'sent') = ("message_id" IS NOT NULL)),
    CONSTRAINT "question_people_files_check" CHECK (
        CASE WHEN jsonb_typeof("answer_files") = 'array'
             THEN jsonb_array_length("answer_files") <= 5 AND NOT jsonb_path_exists("answer_files", '$[*] ? (@.size > 20971520)')
             ELSE false END),
    -- An answer is text, files or both, and only somebody who was sent the question has one.
    CONSTRAINT "question_people_answer_message_check" CHECK ("answered_at" IS NOT NULL OR "answer_message_id" IS NULL),
    CONSTRAINT "question_people_answer_check" CHECK (
        CASE WHEN "answered_at" IS NULL THEN "answer" IS NULL AND "answer_files" = '[]'::jsonb
             ELSE "answer" IS NOT NULL AND "state" = 'sent' AND ("answer" <> '' OR "answer_files" <> '[]'::jsonb) END),
    CONSTRAINT "question_people_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "questions"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "questions_asker_id_created_at_idx" ON "questions"("asker_id", "created_at");

CREATE INDEX "questions_closed_at_end_claimed_at_idx" ON "questions"("closed_at", "end_claimed_at");

CREATE INDEX "questions_created_at_idx" ON "questions"("created_at");

-- A reply in a private chat names one question; the chat id is the person's own id.
CREATE UNIQUE INDEX "question_people_user_id_message_id_key" ON "question_people"("user_id", "message_id");
