-- Additive. The people sync: a group membership register, roles extracted from the
-- Notion Structure pages, and the telegram source for register entries created from them.
ALTER TABLE "register_people" DROP CONSTRAINT "register_people_source_check";
ALTER TABLE "register_people" ADD CONSTRAINT "register_people_source_check"
  CHECK ("source" IN ('people', 'linear', 'card', 'telegram'));

-- One row per Telegram person and known group. Status is member or left; source is
-- join, leave, message or import.
CREATE TABLE "group_memberships" (
    "chat_id" BIGINT NOT NULL,
    "telegram_id" BIGINT NOT NULL,
    "status" VARCHAR(6) NOT NULL,
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL,
    "left_at" TIMESTAMPTZ(3),
    "source" VARCHAR(8) NOT NULL,

    CONSTRAINT "group_memberships_pkey" PRIMARY KEY ("chat_id", "telegram_id"),
    CONSTRAINT "group_memberships_status_check" CHECK ("status" IN ('member', 'left')),
    CONSTRAINT "group_memberships_source_check" CHECK ("source" IN ('join', 'leave', 'message', 'import'))
);

CREATE INDEX "group_memberships_telegram_id_idx" ON "group_memberships"("telegram_id");

-- Roles extracted from the Structure page of one workspace, replaced as a set in one transaction.
CREATE TABLE "structure_roles" (
    "id" UUID NOT NULL,
    "workspace" VARCHAR(2) NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "register_person_id" UUID,
    "branch" VARCHAR(8) NOT NULL,
    "team" VARCHAR(16) NOT NULL,
    "role" VARCHAR(128) NOT NULL,
    "level" VARCHAR(32) NOT NULL,
    "to_confirm" BOOLEAN NOT NULL,
    "extracted_at" TIMESTAMPTZ(3) NOT NULL,
    "page_edited_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "structure_roles_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "structure_roles_workspace_check" CHECK ("workspace" IN ('DE', 'UK')),
    CONSTRAINT "structure_roles_branch_check" CHECK ("branch" IN ('DE', 'UK', 'Global')),
    CONSTRAINT "structure_roles_team_check" CHECK ("team" IN ('leadership', 'operations', 'infocom', 'finance-coop', 'it', 'strategy', 'other')),
    CONSTRAINT "structure_roles_level_check" CHECK ("level" IN ('chairperson', 'branch-leadership', 'executive', 'head-of-office', 'officer')),
    CONSTRAINT "structure_roles_register_person_id_fkey" FOREIGN KEY ("register_person_id") REFERENCES "register_people"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "structure_roles_workspace_idx" ON "structure_roles"("workspace");
