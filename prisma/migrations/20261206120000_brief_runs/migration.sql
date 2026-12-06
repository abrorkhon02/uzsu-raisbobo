-- CreateTable
CREATE TABLE "brief_runs" (
    "date" VARCHAR(10) NOT NULL,
    "sent_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "brief_runs_pkey" PRIMARY KEY ("date")
);
