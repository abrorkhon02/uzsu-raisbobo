-- CreateTable
CREATE TABLE "mail_cursors" (
    "label" VARCHAR(20) NOT NULL,
    "uid_validity" BIGINT NOT NULL,
    "last_uid" BIGINT NOT NULL,

    CONSTRAINT "mail_cursors_pkey" PRIMARY KEY ("label")
);

-- CreateTable
CREATE TABLE "mail_watch_runs" (
    "slot" VARCHAR(16) NOT NULL,

    CONSTRAINT "mail_watch_runs_pkey" PRIMARY KEY ("slot")
);
