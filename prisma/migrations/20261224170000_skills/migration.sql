-- Additive. The skills a person writes: a name and a sentence, private to that person. Code from before this table keeps
-- working.
CREATE TABLE "skills" (
  "id" UUID NOT NULL,
  "user_id" BIGINT NOT NULL,
  "name" VARCHAR(24) NOT NULL,
  "text" VARCHAR(1000) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "skills_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "skills_user_check" CHECK ("user_id" > 0),
  CONSTRAINT "skills_text_check" CHECK ("text" <> '')
);
CREATE UNIQUE INDEX "skills_user_id_name_key" ON "skills" ("user_id", "name");
