-- Telegram-source register entries follow self-chosen profile names, so they never hold a Structure role.
UPDATE "structure_roles" SET "register_person_id" = NULL
WHERE "register_person_id" IN (SELECT "id" FROM "register_people" WHERE "source" = 'telegram');

-- A Telegram id attached by username alone never carries a Structure role.
ALTER TABLE "register_people" ADD COLUMN "telegram_id_by_username" BOOLEAN NOT NULL DEFAULT false;
