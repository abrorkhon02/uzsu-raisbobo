-- Additive. The people register: UzSU people with their Telegram, email, country, team and role, kept only in
-- this database. Seeded from config/people.json and the Linear users, then changed by exec confirmation cards.
-- Email and Telegram username are stored lowercased and are unique; the application enforces the lowercasing.
CREATE TABLE "register_people" (
    "id" UUID NOT NULL,
    "name" VARCHAR(64) NOT NULL,
    "telegram_id" BIGINT,
    "telegram_username" VARCHAR(33),
    "email" VARCHAR(254),
    "linear_id" VARCHAR(64),
    "country" VARCHAR(8),
    "team" VARCHAR(64),
    "role" VARCHAR(64),
    "source" VARCHAR(16) NOT NULL,
    "updated_by" BIGINT,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "register_people_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "register_people_country_check" CHECK ("country" IN ('DE', 'UK', 'Global')),
    CONSTRAINT "register_people_source_check" CHECK ("source" IN ('people', 'linear', 'card')),
    -- Only the email column may hold an @, and a stored username has one fixed shape.
    CONSTRAINT "register_people_name_no_at" CHECK (position('@' in "name") = 0),
    CONSTRAINT "register_people_team_no_at" CHECK (position('@' in "team") = 0),
    CONSTRAINT "register_people_role_no_at" CHECK (position('@' in "role") = 0),
    CONSTRAINT "register_people_username_shape" CHECK ("telegram_username" ~ '^[a-z0-9_]{4,32}$')
);

CREATE UNIQUE INDEX "register_people_telegram_id_key" ON "register_people"("telegram_id");
CREATE UNIQUE INDEX "register_people_telegram_username_key" ON "register_people"("telegram_username");
CREATE UNIQUE INDEX "register_people_email_key" ON "register_people"("email");
CREATE UNIQUE INDEX "register_people_linear_id_key" ON "register_people"("linear_id");
-- One person per name, ignoring case and surrounding spaces.
CREATE UNIQUE INDEX "register_people_name_key" ON "register_people"(lower(btrim("name")));
