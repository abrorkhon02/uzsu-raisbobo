-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "pending_state" AS ENUM ('pending', 'running', 'done', 'failed', 'cancelled', 'expired');

-- CreateEnum
CREATE TYPE "action_outcome" AS ENUM ('done', 'failed', 'cancelled', 'expired', 'refused');

-- CreateTable
CREATE TABLE "pending_actions" (
    "id" UUID NOT NULL,
    "telegram_user_id" BIGINT NOT NULL,
    "chat_id" BIGINT NOT NULL,
    "card_message_id" INTEGER,
    "kind" VARCHAR(32) NOT NULL,
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "state" "pending_state" NOT NULL,
    "resolved_at" TIMESTAMPTZ(3),

    CONSTRAINT "pending_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "action_log" (
    "id" BIGSERIAL NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL,
    "telegram_user_id" BIGINT NOT NULL,
    "kind" VARCHAR(32) NOT NULL,
    "linear_identifier" VARCHAR(32),
    "outcome" "action_outcome" NOT NULL,

    CONSTRAINT "action_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_records" (
    "id" BIGSERIAL NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL,
    "telegram_user_id" BIGINT NOT NULL,
    "model" VARCHAR(64) NOT NULL,
    "input_tokens" INTEGER NOT NULL,
    "output_tokens" INTEGER NOT NULL,
    "cache_write_tokens" INTEGER NOT NULL,
    "cache_read_tokens" INTEGER NOT NULL,
    "cost_micro_usd" BIGINT NOT NULL,

    CONSTRAINT "usage_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "pending_actions_state_expires_at_idx" ON "pending_actions"("state", "expires_at");

-- CreateIndex
CREATE INDEX "pending_actions_resolved_at_idx" ON "pending_actions"("resolved_at");

-- CreateIndex
CREATE INDEX "pending_actions_created_at_idx" ON "pending_actions"("created_at");

-- CreateIndex
CREATE INDEX "action_log_at_idx" ON "action_log"("at");

-- CreateIndex
CREATE INDEX "usage_records_at_idx" ON "usage_records"("at");

