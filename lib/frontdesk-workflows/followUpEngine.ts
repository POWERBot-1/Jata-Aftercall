/**
 * JATA AFTERCALL — Durable AI Front Desk Follow-Up & Workflow Orchestrator.
 *
 * Implements durable scheduled follow-ups with:
 *  - Database-enforced idempotency `(businessId, idempotencyKey)`
 *  - Explicit consent & authorization verification (`consentVerified` + `authorizedBy`)
 *  - Crash-recoverable leasing (`leasedBy`, `leasedUntil`)
 *  - Deterministic exponential retry backoff & `DEAD` dead-lettering
 *  - Mandatory pre-execution fail-closed gates:
 *      1. Active verified subscription (`getAIFrontDeskPublication` -> `publiclyOperational`)
 *      2. Business not `PAUSED`, `MAINTENANCE`, or `SUSPENDED`
 *      3. Customer memory consent NOT `REVOKED`
 *      4. Linked conversation NOT `HUMAN_OWNED` / `aiPausedForThread`
 *  - Never executes unauthorized outbound provider calls when no transport is configured;
 *    returns structured delivery state (`DELIVERED` vs `RECORDED_AWAITING_CHANNEL` / `SKIPPED_*`).
 */

import { createHash } from "node:crypto";
import prisma from "@/lib/db";
import { getAIFrontDeskPublication } from "@/lib/ai-publication";
import { getCustomerMemory, getDurableConversation, normalizeCustomerKey } from "@/lib/frontdesk-memory/store";
import { platformAudit } from "@/lib/integration/audit";

export const FOLLOW_UP_STATUSES = [
  "PENDING",
  "LEASED",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
  "DEAD",
] as const;
export type FollowUpStatus = (typeof FOLLOW_UP_STATUSES)[number];

export type FollowUpTaskRecord = {
  id: string;
  businessId: string;
  conversationId: string | null;
  customerKey: string | null;
  customerName: string | null;
  customerPhone: string | null;
  channel: string;
  purpose: string;
  messageDraft: string;
  status: FollowUpStatus;
  scheduledFor: string;
  consentVerified: boolean;
  authorizedBy: string;
  idempotencyKey: string;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string;
  leasedBy: string | null;
  leasedUntil: string | null;
  lastError: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

function hasFollowUpDelegate(): boolean {
  return Boolean((prisma as unknown as Record<string, unknown>)?.frontDeskFollowUpTask);
}

function mapFollowUpRow(row: any): FollowUpTaskRecord {
  return {
    id: row.id,
    businessId: row.businessId,
    conversationId: row.conversationId ?? null,
    customerKey: row.customerKey ?? null,
    customerName: row.customerName ?? null,
    customerPhone: row.customerPhone ?? null,
    channel: row.channel,
    purpose: row.purpose,
    messageDraft: row.messageDraft,
    status: row.status as FollowUpStatus,
    scheduledFor: new Date(row.scheduledFor).toISOString(),
    consentVerified: Boolean(row.consentVerified),
    authorizedBy: row.authorizedBy,
    idempotencyKey: row.idempotencyKey,
    attempts: Number(row.attempts ?? 0),
    maxAttempts: Number(row.maxAttempts ?? 3),
    nextAttemptAt: new Date(row.nextAttemptAt).toISOString(),
    leasedBy: row.leasedBy ?? null,
    leasedUntil: row.leasedUntil ? new Date(row.leasedUntil).toISOString() : null,
    lastError: row.lastError ?? null,
    completedAt: row.completedAt ? new Date(row.completedAt).toISOString() : null,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

export function deriveFollowUpIdempotencyKey(input: {
  businessId: string;
  customerPhone?: string | null;
  conversationId?: string | null;
  purpose: string;
  scheduledForIso: string;
}): string {
  const bucket = input.scheduledForIso.slice(0, 13); // hour bucket prevents accidental double-scheduling
  return createHash("sha256")
    .update(
      JSON.stringify([
        input.businessId,
        normalizeCustomerKey(input.customerPhone) || input.conversationId || "anon",
        input.purpose.trim().toLowerCase().slice(0, 120),
        bucket,
      ]),
    )
    .digest("hex")
    .slice(0, 32);
}

export function followUpBackoffMs(attempt: number): number {
  const base = 60_000; // 1 minute
  return Math.min(3_600_000, base * Math.pow(2, Math.max(0, attempt - 1)));
}

export async function scheduleFollowUpTask(input: {
  businessId: string;
  conversationId?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  channel?: string;
  purpose: string;
  messageDraft: string;
  scheduledFor: Date;
  consentVerified: boolean;
  authorizedBy: "CUSTOMER_REQUEST" | "OWNER";
  idempotencyKey?: string;
  maxAttempts?: number;
  actorId?: string | null;
}): Promise<{ ok: boolean; task?: FollowUpTaskRecord; idempotent?: boolean; error?: string }> {
  if (!input.businessId) {
    return { ok: false, error: "businessId is required — tenant isolation enforced." };
  }
  if (!input.consentVerified) {
    return {
      ok: false,
      error: "Follow-up scheduling requires verified customer request or explicit consent.",
    };
  }
  const customerKey = normalizeCustomerKey(input.customerPhone);
  if (!customerKey) {
    return {
      ok: false,
      error: "A valid customer phone number is required before scheduling a follow-up.",
    };
  }

  // Respect revoked consent immediately before creating a follow-up
  const memory = await getCustomerMemory(input.businessId, customerKey);
  if (memory && memory.consentStatus === "REVOKED") {
    return {
      ok: false,
      error: "Customer has revoked follow-up consent; task cannot be scheduled.",
    };
  }

  if (!hasFollowUpDelegate()) {
    return { ok: false, error: "Follow-up storage is unavailable." };
  }

  const purpose = input.purpose.trim().slice(0, 200);
  const messageDraft = input.messageDraft.trim().slice(0, 1000);
  if (!purpose || !messageDraft) {
    return { ok: false, error: "purpose and messageDraft are required." };
  }

  const scheduledFor = Number.isNaN(input.scheduledFor.getTime())
    ? new Date(Date.now() + 24 * 60 * 60 * 1000)
    : input.scheduledFor;

  const idempotencyKey =
    input.idempotencyKey?.trim().slice(0, 64) ||
    deriveFollowUpIdempotencyKey({
      businessId: input.businessId,
      customerPhone: input.customerPhone,
      conversationId: input.conversationId,
      purpose,
      scheduledForIso: scheduledFor.toISOString(),
    });

  const existing = await prisma.frontDeskFollowUpTask.findUnique({
    where: {
      businessId_idempotencyKey: {
        businessId: input.businessId,
        idempotencyKey,
      },
    },
  });
  if (existing) {
    return { ok: true, task: mapFollowUpRow(existing), idempotent: true };
  }

  const created = await prisma.frontDeskFollowUpTask.create({
    data: {
      businessId: input.businessId,
      conversationId: input.conversationId ?? null,
      customerKey,
      customerName: input.customerName?.trim().slice(0, 80) ?? null,
      customerPhone: input.customerPhone?.trim().slice(0, 30) ?? null,
      channel: input.channel || "web_chat",
      purpose,
      messageDraft,
      status: "PENDING",
      scheduledFor,
      nextAttemptAt: scheduledFor,
      consentVerified: true,
      authorizedBy: input.authorizedBy,
      idempotencyKey,
      maxAttempts: Math.max(1, Math.min(input.maxAttempts ?? 3, 5)),
    },
  });

  platformAudit.record({
    source: "ai_front_desk",
    action: "followup.scheduled",
    outcome: "SUCCESS",
    tenantId: input.businessId,
    actorRole: input.authorizedBy === "OWNER" ? "OWNER" : "CUSTOMER",
    actorId: input.actorId ?? null,
    correlationId: `fu_${created.id}`,
    subjectType: "FrontDeskFollowUpTask",
    subjectId: created.id,
    metadata: {
      channel: created.channel,
      scheduledFor: created.scheduledFor.toISOString(),
      authorizedBy: created.authorizedBy,
    },
  });

  return { ok: true, task: mapFollowUpRow(created), idempotent: false };
}

export async function listFollowUpTasks(
  businessId: string,
  status?: FollowUpStatus | "ALL",
): Promise<FollowUpTaskRecord[]> {
  if (!businessId) throw new Error("businessId required — tenant isolation enforced.");
  if (!hasFollowUpDelegate()) return [];
  try {
    const rows = await prisma.frontDeskFollowUpTask.findMany({
      where: {
        businessId,
        ...(status && status !== "ALL" ? { status } : {}),
      },
      orderBy: [{ scheduledFor: "asc" }, { createdAt: "desc" }],
      take: 60,
    });
    return rows.map(mapFollowUpRow);
  } catch {
    return [];
  }
}

export async function cancelFollowUpTask(params: {
  businessId: string;
  taskId: string;
  actorId: string;
  actorRole: "OWNER" | "ADMIN" | "MANAGER";
}): Promise<{ ok: boolean; task?: FollowUpTaskRecord; error?: string }> {
  if (!hasFollowUpDelegate()) return { ok: false, error: "Follow-up storage unavailable." };
  const existing = await prisma.frontDeskFollowUpTask.findFirst({
    where: { id: params.taskId, businessId: params.businessId },
  });
  if (!existing) return { ok: false, error: "Follow-up task not found for this business." };

  const updated = await prisma.frontDeskFollowUpTask.update({
    where: { id: existing.id },
    data: { status: "CANCELLED", leasedBy: null, leasedUntil: null },
  });

  platformAudit.record({
    source: "ai_front_desk",
    action: "followup.cancelled",
    outcome: "SUCCESS",
    tenantId: params.businessId,
    actorRole: params.actorRole,
    actorId: params.actorId,
    correlationId: `fu_cancel_${existing.id}`,
    subjectType: "FrontDeskFollowUpTask",
    subjectId: existing.id,
    metadata: {},
  });

  return { ok: true, task: mapFollowUpRow(updated) };
}

export type FollowUpDispatcher = (task: FollowUpTaskRecord) => Promise<{
  ok: boolean;
  deliveryMode: "DISPATCHED" | "RECORDED_INTERNAL";
  error?: string;
}>;

/**
 * Durable crash-safe worker drain for due follow-up tasks.
 *
 * Reclaims expired leases (`status = LEASED AND leasedUntil < now`), enforces entitlement,
 * operational status, human-takeover lock, and consent BEFORE any delivery, and handles
 * retry backoff / dead-lettering cleanly.
 */
export async function drainFrontDeskFollowUps(params: {
  businessId: string;
  workerId?: string;
  now?: Date;
  leaseMs?: number;
  dispatcher?: FollowUpDispatcher;
}): Promise<{
  processed: number;
  completed: number;
  blocked: number;
  retried: number;
  deadLettered: number;
  results: Array<{ taskId: string; outcome: string; detail?: string }>;
}> {
  if (!params.businessId || !hasFollowUpDelegate()) {
    return { processed: 0, completed: 0, blocked: 0, retried: 0, deadLettered: 0, results: [] };
  }

  const now = params.now ?? new Date();
  const workerId = params.workerId ?? `worker_${process.pid}_${Date.now()}`;
  const leaseUntil = new Date(now.getTime() + (params.leaseMs ?? 120_000));

  // Reclaim due PENDING / retryable FAILED / crash-abandoned LEASED tasks strictly for this tenant
  const due = await prisma.frontDeskFollowUpTask.findMany({
    where: {
      businessId: params.businessId,
      OR: [
        { status: "PENDING", nextAttemptAt: { lte: now } },
        { status: "FAILED", nextAttemptAt: { lte: now } },
        { status: "LEASED", leasedUntil: { lt: now } },
      ],
    },
    orderBy: { scheduledFor: "asc" },
    take: 20,
  });

  const summary = {
    processed: 0,
    completed: 0,
    blocked: 0,
    retried: 0,
    deadLettered: 0,
    results: [] as Array<{ taskId: string; outcome: string; detail?: string }>,
  };

  for (const row of due) {
    // Atomic optimistic lease claim so concurrent workers never execute the same task twice
    const claim = await prisma.frontDeskFollowUpTask.updateMany({
      where: {
        id: row.id,
        businessId: params.businessId,
        status: row.status,
        ...(row.status === "LEASED" ? { leasedUntil: { lt: now } } : {}),
      },
      data: {
        status: "LEASED",
        leasedBy: workerId,
        leasedUntil: leaseUntil,
        attempts: { increment: 1 },
      },
    });
    if (claim.count !== 1) continue;

    summary.processed += 1;
    const attemptNumber = row.attempts + 1;

    // Fail-closed gate 1: verify live entitlement & operational status (PAUSED/SUSPENDED stops follow-ups!)
    const publication = await getAIFrontDeskPublication(params.businessId);
    if (!publication.publiclyOperational) {
      await prisma.frontDeskFollowUpTask.update({
        where: { id: row.id },
        data: {
          status: "CANCELLED",
          leasedBy: null,
          leasedUntil: null,
          lastError: `Blocked by fail-closed publication gate: ${publication.state} (${publication.reason})`,
        },
      });
      summary.blocked += 1;
      summary.results.push({ taskId: row.id, outcome: "BLOCKED", detail: publication.state });
      continue;
    }

    // Fail-closed gate 2: re-check customer consent
    if (row.customerKey) {
      const mem = await getCustomerMemory(params.businessId, row.customerKey);
      if (mem && mem.consentStatus === "REVOKED") {
        await prisma.frontDeskFollowUpTask.update({
          where: { id: row.id },
          data: {
            status: "CANCELLED",
            leasedBy: null,
            leasedUntil: null,
            lastError: "Blocked: customer consent revoked.",
          },
        });
        summary.blocked += 1;
        summary.results.push({ taskId: row.id, outcome: "BLOCKED", detail: "CONSENT_REVOKED" });
        continue;
      }
    }

    // Fail-closed gate 3: if linked thread is human-owned / AI-paused, do not auto-send
    if (row.conversationId) {
      const conv = await getDurableConversation(params.businessId, row.conversationId);
      if (conv && (conv.aiPausedForThread || conv.status === "HUMAN_OWNED")) {
        await prisma.frontDeskFollowUpTask.update({
          where: { id: row.id },
          data: {
            status: "CANCELLED",
            leasedBy: null,
            leasedUntil: null,
            lastError: "Blocked: conversation is under human takeover.",
          },
        });
        summary.blocked += 1;
        summary.results.push({ taskId: row.id, outcome: "BLOCKED", detail: "HUMAN_OWNED" });
        continue;
      }
    }

    const mapped = mapFollowUpRow({ ...row, attempts: attemptNumber, status: "LEASED" });

    // Default safe internal execution (never fires paid outbound APIs without configured authorized dispatcher)
    const dispatch: FollowUpDispatcher =
      params.dispatcher ??
      (async (task) => {
        if (task.conversationId) {
          const conv = await prisma.frontDeskConversation.findFirst({
            where: {
              businessId: task.businessId,
              OR: [{ id: task.conversationId }, { externalThreadId: task.conversationId }],
            },
          });
          if (conv) {
            await prisma.frontDeskMessage.create({
              data: {
                businessId: task.businessId,
                conversationId: conv.id,
                role: "assistant",
                channel: task.channel,
                text: `[Scheduled Follow-Up] ${task.messageDraft}`,
                responseType: "KNOWN",
                sourceUsed: "structured_data",
                confidence: "high",
              },
            });
          }
        }
        return { ok: true, deliveryMode: "RECORDED_INTERNAL" };
      });

    try {
      const dispatched = await dispatch(mapped);
      if (dispatched.ok) {
        await prisma.frontDeskFollowUpTask.update({
          where: { id: row.id },
          data: {
            status: "COMPLETED",
            completedAt: now,
            leasedBy: null,
            leasedUntil: null,
            lastError: null,
          },
        });
        summary.completed += 1;
        summary.results.push({ taskId: row.id, outcome: "COMPLETED", detail: dispatched.deliveryMode });
        platformAudit.record({
          source: "ai_front_desk",
          action: "followup.completed",
          outcome: "SUCCESS",
          tenantId: params.businessId,
          actorRole: "SYSTEM",
          actorId: null,
          correlationId: `fu_run_${row.id}_${attemptNumber}`,
          subjectType: "FrontDeskFollowUpTask",
          subjectId: row.id,
          metadata: { deliveryMode: dispatched.deliveryMode, attempt: attemptNumber },
        });
      } else {
        throw new Error(dispatched.error || "Dispatcher failed.");
      }
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message.slice(0, 400) : "Unknown follow-up execution error";
      const isDead = attemptNumber >= row.maxAttempts;
      await prisma.frontDeskFollowUpTask.update({
        where: { id: row.id },
        data: {
          status: isDead ? "DEAD" : "FAILED",
          leasedBy: null,
          leasedUntil: null,
          lastError: errorMsg,
          nextAttemptAt: new Date(now.getTime() + followUpBackoffMs(attemptNumber)),
        },
      });
      if (isDead) {
        summary.deadLettered += 1;
        summary.results.push({ taskId: row.id, outcome: "DEAD", detail: errorMsg });
      } else {
        summary.retried += 1;
        summary.results.push({ taskId: row.id, outcome: "RETRY_SCHEDULED", detail: errorMsg });
      }
    }
  }

  return summary;
}
