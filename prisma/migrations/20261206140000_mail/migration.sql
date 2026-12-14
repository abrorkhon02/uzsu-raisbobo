-- CreateTable
CREATE TABLE "mail_cursors" (
    "label" VARCHAR(20) NOT NULL,
    "uid_validity" BIGINT NOT NULL,
    "last_uid" BIGINT NOT NULL,
    "stalled_runs" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "mail_cursors_pkey" PRIMARY KEY ("label")
);
