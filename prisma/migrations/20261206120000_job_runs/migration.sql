-- CreateTable
CREATE TABLE "job_runs" (
    "key" TEXT NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "claimed_at" TIMESTAMPTZ(3) NOT NULL,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "job_runs_pkey" PRIMARY KEY ("key")
);
