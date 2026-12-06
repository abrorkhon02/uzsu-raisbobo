-- CreateTable
CREATE TABLE "mail_cursors" (
    "label" VARCHAR(20) NOT NULL,
    "uid_validity" BIGINT NOT NULL,
    "last_uid" BIGINT NOT NULL,

    CONSTRAINT "mail_cursors_pkey" PRIMARY KEY ("label")
);
