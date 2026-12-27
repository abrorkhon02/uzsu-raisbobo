-- Additive. Who last wrote the email of a register entry; null when a sync or the start wrote it. The old rows take the
-- last editor of the entry, the only writer known for them.
ALTER TABLE "register_people" ADD COLUMN "email_by" BIGINT;
UPDATE "register_people" SET "email_by" = "updated_by" WHERE "updated_by" IS NOT NULL;
