-- Additive. One row per application and recipient: the delivery state of an application alert, so a failed
-- or interrupted send is retried and a read of the same application twice never sends twice.
ALTER TABLE "application_cursors" ADD COLUMN "baseline_done" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "application_alert_deliveries" (
    "id" SERIAL NOT NULL,
    "application_id" VARCHAR(64) NOT NULL,
    "recipient" BIGINT NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL,
    "last_error_code" VARCHAR(64),
    "lease_token" VARCHAR(36),
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "application_alert_deliveries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "application_alert_deliveries_status_check" CHECK ("status" IN ('pending', 'sent', 'denied', 'forbidden', 'failed_permanent'))
);

CREATE UNIQUE INDEX "application_alert_deliveries_application_id_recipient_key" ON "application_alert_deliveries"("application_id", "recipient");
CREATE INDEX "application_alert_deliveries_status_next_attempt_at_idx" ON "application_alert_deliveries"("status", "next_attempt_at");
