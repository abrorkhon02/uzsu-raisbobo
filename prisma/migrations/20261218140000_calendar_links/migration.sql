-- Additive. Google Calendar: the one connected Rais account, at most one row (the boolean key
-- can only be true), with the admin who connected it and the refresh token encrypted
-- (AES-256-GCM, bound to that admin's Telegram id); and the one-time links of /calendar connect.
-- Link secrets and OAuth states are stored only as SHA-256 hashes; requests older than a day
-- are deleted by the minute sweep.
CREATE TABLE "calendar_links" (
    "id" BOOLEAN NOT NULL DEFAULT true,
    "telegram_user_id" BIGINT NOT NULL,
    "google_email" VARCHAR(320) NOT NULL,
    "refresh_token_enc" TEXT NOT NULL,
    "scopes" TEXT NOT NULL,
    "connected_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "calendar_links_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "calendar_links_single_row" CHECK ("id")
);

CREATE TABLE "calendar_link_requests" (
    "id" UUID NOT NULL,
    "telegram_user_id" BIGINT NOT NULL,
    "secret_hash" CHAR(64) NOT NULL,
    "state_hash" CHAR(64),
    "pkce_verifier_enc" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "consumed_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "calendar_link_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "calendar_link_requests_secret_hash_key" ON "calendar_link_requests"("secret_hash");
CREATE UNIQUE INDEX "calendar_link_requests_state_hash_key" ON "calendar_link_requests"("state_hash");
CREATE INDEX "calendar_link_requests_telegram_user_id_idx" ON "calendar_link_requests"("telegram_user_id");
CREATE INDEX "calendar_link_requests_created_at_idx" ON "calendar_link_requests"("created_at");
