-- Event lease columns for the durable automation worker.
--
-- Purely additive: three nullable columns and one index. No existing row changes meaning,
-- because a NULL lease on a PENDING row is exactly what the pre-existing rows already are.
-- A worker claims by transitioning status PENDING|FAILED -> PROCESSING under a compare, so a
-- claim is atomic; a crashed worker leaves a stale lease that the sweep recovers rather than
-- losing the event.

ALTER TABLE "IntegrationEventRecord" ADD COLUMN "leaseOwner" TEXT;
ALTER TABLE "IntegrationEventRecord" ADD COLUMN "leaseExpiresAt" TIMESTAMP(3);
ALTER TABLE "IntegrationEventRecord" ADD COLUMN "receivedAt" TIMESTAMP(3);

CREATE INDEX "IntegrationEventRecord_status_leaseExpiresAt_idx"
  ON "IntegrationEventRecord"("status", "leaseExpiresAt");
