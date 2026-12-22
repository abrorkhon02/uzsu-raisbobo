-- Additive. What a person typed into the details form about themselves: a claim, kept apart from the register,
-- which decides Linear links and Structure roles. Every register entry that exists now is marked as known before
-- the form; entries added later are not.
CREATE TABLE "member_details" (
    "telegram_id" BIGINT NOT NULL,
    "full_name" VARCHAR(64) NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "position" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "member_details_pkey" PRIMARY KEY ("telegram_id")
);

ALTER TABLE "register_people" ADD COLUMN "before_details" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "register_people" ALTER COLUMN "before_details" SET DEFAULT false;
ALTER TABLE "register_people" ADD COLUMN "details_note_at" TIMESTAMPTZ(3);
