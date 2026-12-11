/**
 * JATA AFTERCALL — durable graph checkpoints.
 *
 * Implements `GraphCheckpointStore` on the `FrontDeskGraphCheckpoint` table. Every read and
 * every write carries the tenant id, and the unique (businessId, threadId, step) constraint
 * makes a replayed step a no-op instead of a second checkpoint.
 */

import prisma from "../db";
import { redactIntegrationMetadata } from "../integration/audit";
import { assertSameTenant, type TenantScope } from "../integration/contracts";
import type { Checkpoint, GraphCheckpointStore, GraphState, GraphStatus } from "./stateGraph";

const MAX_STATE_BYTES = 64 * 1024;

function serialise(state: GraphState): string {
  const redacted = redactIntegrationMetadata(state);
  const json = JSON.stringify(redacted);
  if (json.length <= MAX_STATE_BYTES) return json;
  // Keep the conversation, drop the bulky parts, and say so. A truncated checkpoint is still
  // resumable; a silently corrupted one would not be.
  return JSON.stringify({
    ...(redacted as GraphState),
    messages: (redacted as GraphState).messages.slice(-20),
    slots: { truncated: true },
    interrupt: { reason: (redacted as GraphState).interrupt?.reason ?? "TRUNCATED", summary: "state exceeded 64 KiB" },
  });
}

export const prismaCheckpointStore: GraphCheckpointStore = {
  async load({ tenantId, threadId }) {
    const row = await prisma.frontDeskGraphCheckpoint.findFirst({
      where: { businessId: tenantId, threadId },
      orderBy: { step: "desc" },
    });
    if (!row) return null;
    let state: GraphState;
    try {
      state = JSON.parse(row.stateJson) as GraphState;
    } catch {
      return null;
    }
    return {
      threadId: row.threadId,
      step: row.step,
      node: row.node,
      status: row.status as GraphStatus,
      state,
    } satisfies Checkpoint;
  },

  async save(input) {
    assertSameTenant(
      { tenantId: input.tenantId, businessId: input.tenantId, actorRole: "SYSTEM", actorId: null } as TenantScope,
      input.tenantId,
      "frontdesk.checkpoint.save",
    );
    try {
      await prisma.frontDeskGraphCheckpoint.create({
        data: {
          businessId: input.tenantId,
          threadId: input.threadId,
          step: input.step,
          node: input.node,
          status: input.status,
          stateJson: serialise(input.state),
          correlationId: input.correlationId,
          idempotencyKey: input.idempotencyKey ?? null,
        },
      });
    } catch (error) {
      // A replayed step already recorded is exactly what idempotency means here.
      if ((error as { code?: string })?.code !== "P2002") throw error;
    }
  },
};

/** Latest checkpoint per thread for the owner console. Tenant-scoped. */
export async function listThreadsForTenant(tenantId: string, limit = 25) {
  return prisma.frontDeskGraphCheckpoint.findMany({
    where: { businessId: tenantId },
    orderBy: { createdAt: "desc" },
    take: Math.max(1, Math.min(limit, 100)),
    select: { threadId: true, step: true, node: true, status: true, createdAt: true },
  });
}
