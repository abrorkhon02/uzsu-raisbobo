-- Additive. Messages the access register's owner sent for the development session. Rows read more than 30 days ago are deleted.
CREATE TABLE "dev_messages" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "telegram_message_id" BIGINT NOT NULL,
    "text" VARCHAR(4096) NOT NULL,
    "reply_text" VARCHAR(4096),
    "file_id" VARCHAR(255),
    "file_kind" VARCHAR(16),
    "read_at" TIMESTAMPTZ(3),

    CONSTRAINT "dev_messages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "dev_messages_file_kind_check" CHECK ("file_kind" IN ('photo', 'document', 'voice', 'audio', 'video'))
);

CREATE UNIQUE INDEX "dev_messages_telegram_message_id_key" ON "dev_messages"("telegram_message_id");
CREATE INDEX "dev_messages_read_at_created_at_idx" ON "dev_messages"("read_at", "created_at");
