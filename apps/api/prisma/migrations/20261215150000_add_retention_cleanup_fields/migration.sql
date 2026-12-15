-- Step 6.3: Retention cleanup columns (payment_proofs status/expired_at & push_subscriptions failure tracking)

ALTER TABLE "payment_proofs"
  ADD COLUMN "status" TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN "expired_at" TIMESTAMP(3);

CREATE INDEX "payment_proofs_status_created_at_idx" ON "payment_proofs"("status", "created_at");

ALTER TABLE "push_subscriptions"
  ADD COLUMN "failure_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "last_failed_at" TIMESTAMP(3);

CREATE INDEX "push_subscriptions_failure_count_idx" ON "push_subscriptions"("failure_count");
