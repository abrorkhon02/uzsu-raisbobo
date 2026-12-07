-- CreateTable
CREATE TABLE "application_cursors" (
    "key" VARCHAR(32) NOT NULL,
    "last_created_at" TIMESTAMPTZ(3) NOT NULL,
    "last_id" VARCHAR(64) NOT NULL,

    CONSTRAINT "application_cursors_pkey" PRIMARY KEY ("key")
);
