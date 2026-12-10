-- Additive evidence timestamp. Existing payments remain NULL; do not backfill from updatedAt.
ALTER TABLE "Payment" ADD COLUMN "verifiedAt" TIMESTAMP(3);
CREATE INDEX "Payment_verifiedAt_status_purpose_idx" ON "Payment"("verifiedAt", "status", "purpose");
