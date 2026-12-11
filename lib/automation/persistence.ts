/**
 * JATA AFTERCALL — Automation Engine persistence adapter.
 *
 * The engine is deliberately storage-agnostic (see lib/automation/engine.ts). This module is
 * the Prisma implementation of `WorkflowRunPersistence`, and it is where the tenant boundary
 * is enforced on every statement rather than trusted from the caller.
 */

import prisma from "../db";
import { redactIntegrationMetadata } from "../integration/audit";
import type { WorkflowRunPersistence } from "./engine";

const MAX_JSON_BYTES = 64 * 1024;

function boundedJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  const redacted = redactIntegrationMetadata(value);
  let serialised: string;
  try {
    serialised = JSON.stringify(redacted);
  } catch {
    serialised = JSON.stringify({ unserialisable: true });
  }
  if (serialised.length > MAX_JSON_BYTES) {
    return JSON.stringify({ truncated: true, bytes: serialised.length, preview: serialised.slice(0, 2000) });
  }
  return serialised;
}

export const prismaWorkflowRunPersistence: WorkflowRunPersistence = {
  async createRun(input) {
    try {
      const run = await prisma.automationWorkflowRun.create({
        data: {
          businessId: input.businessId,
          workflowId: input.workflowId,
          workflowVersion: input.workflowVersion,
          status: "PENDING",
          triggerKind: input.triggerKind,
          triggerEventId: input.triggerEventId,
          correlationId: input.correlationId,
          idempotencyKey: input.idempotencyKey,
          maxAttempts: input.maxAttempts,
          inputJson: boundedJson(input.input),
        },
        select: { id: true, status: true },
      });
      return { runId: run.id, duplicate: false };
    } catch (error) {
      if ((error as { code?: string })?.code === "P2002") {
        const existing = await prisma.automationWorkflowRun.findFirst({
          where: { businessId: input.businessId, idempotencyKey: input.idempotencyKey },
          select: { id: true, status: true },
        });
        if (existing) return { runId: existing.id, duplicate: true, existingStatus: existing.status };
      }
      throw error;
    }
  },

  async updateRun(input) {
    await prisma.automationWorkflowRun.updateMany({
      where: { id: input.runId, businessId: input.businessId },
      data: {
        status: input.status,
        ...(input.cursorNodeId !== undefined ? { cursorNodeId: input.cursorNodeId } : {}),
        ...(input.checkpoint !== undefined ? { checkpointJson: input.checkpoint === null ? null : boundedJson(input.checkpoint) } : {}),
        ...(input.output !== undefined ? { outputJson: input.output === null ? null : boundedJson(input.output) } : {}),
        ...(input.error !== undefined ? { errorCode: input.error?.code ?? null, errorMessage: input.error?.message ?? null } : {}),
        ...(input.startedAt !== undefined ? { startedAt: input.startedAt } : {}),
        ...(input.finishedAt !== undefined ? { finishedAt: input.finishedAt } : {}),
        ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
        ...(input.attempt !== undefined ? { attempt: input.attempt } : {}),
        ...(input.availableAt !== undefined && input.availableAt ? { availableAt: input.availableAt } : {}),
      },
    });
  },

  async recordStep(input) {
    try {
      await prisma.automationWorkflowStep.create({
        data: {
          runId: input.runId,
          businessId: input.businessId,
          nodeId: input.nodeId,
          nodeType: input.nodeType,
          sequence: input.sequence,
          status: input.status,
          attempt: input.attempt,
          inputJson: input.input === null ? null : boundedJson(input.input),
          outputJson: input.output === null ? null : boundedJson(input.output),
          errorCode: input.error?.code ?? null,
          errorMessage: input.error?.message ?? null,
          durationMs: input.durationMs,
          finishedAt: new Date(),
        },
      });
    } catch (error) {
      // A step row is evidence, not the effect. Losing it must not fail the run, but it must
      // be visible: the engine's audit trail still records the node result.
      if ((error as { code?: string })?.code !== "P2002") {
        console.warn("[automation] step record failed", {
          runId: input.runId,
          nodeId: input.nodeId,
          code: (error as { code?: string })?.code ?? "unknown",
        });
      }
    }
  },
};

/** Load one workflow for one tenant. Cross-tenant ids resolve to null, never to a row. */
export async function loadWorkflowForTenant(businessId: string, workflowId: string) {
  return prisma.automationWorkflow.findFirst({
    where: { id: workflowId, businessId },
    include: { triggers: true },
  });
}

export async function listWorkflowsForTenant(businessId: string) {
  return prisma.automationWorkflow.findMany({
    where: { businessId },
    orderBy: { updatedAt: "desc" },
    include: { triggers: true, _count: { select: { runs: true } } },
  });
}

/** Latest runs for one tenant, optionally for one workflow. Never crosses tenants. */
export async function listRunsForTenant(businessId: string, options: { workflowId?: string; limit?: number } = {}) {
  return prisma.automationWorkflowRun.findMany({
    where: { businessId, ...(options.workflowId ? { workflowId: options.workflowId } : {}) },
    orderBy: { createdAt: "desc" },
    take: Math.max(1, Math.min(options.limit ?? 25, 100)),
    include: { workflow: { select: { name: true } } },
  });
}

/** Step evidence for one run, tenant-checked. */
export async function listStepsForRun(businessId: string, runId: string) {
  return prisma.automationWorkflowStep.findMany({
    where: { runId, businessId },
    orderBy: [{ sequence: "asc" }, { startedAt: "asc" }],
  });
}
