-- Telegram-source register entries follow self-chosen profile names, so they never hold a Structure role.
UPDATE "structure_roles" SET "register_person_id" = NULL
WHERE "register_person_id" IN (SELECT "id" FROM "register_people" WHERE "source" = 'telegram');
