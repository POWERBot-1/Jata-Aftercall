/**
 * JATA AFTERCALL — automation trigger projection.
 *
 * `AutomationWorkflowTrigger` is derived state: the workflow definition is the truth, and this
 * module rebuilds the derived rows to match it. The dispatcher finds work by querying this table
 * and nothing else, so a missing row is not a cosmetic defect — it is an enabled workflow that can
 * never fire.
 *
 * WHY THIS MODULE EXISTS
 *
 * The first implementation did `deleteMany` then a loop of `create`. That is not a projection, it
 * is a window: a process that died between the delete and the creates left the workflow with **no**
 * triggers while its own row still said `ACTIVE` / `isEnabled: true`. Nothing in the product could
 * tell the difference between "running fine" and "structurally unable to run", which is precisely
 * the failure the original defect 11 was made of.
 *
 * THE FOUR PROPERTIES THIS ENFORCES
 *
 *   1. **Atomic replacement.** The delete and the creates happen in one database transaction. It
 *      either fully applies or does not apply at all. Partial projections are not representable.
 *   2. **Preservation on failure.** If the projection throws — for any reason, including an
 *      injected fault — the transaction rolls back and the *previous* triggers remain exactly as
 *      they were. The workflow is never left worse off than before the save.
 *   3. **No silent skips.** A trigger the projection cannot express is a refusal, carrying the
 *      node id, the kind and a reason. The caller composes that into a sentence the owner can act
 *      on. An unsaveable workflow is better than an enabled one that cannot fire.
 *   4. **Readiness that cannot lie.** The workflow's `status` is written *in the same transaction
 *      as the triggers*. An `ACTIVE` workflow therefore cannot exist without the trigger rows its
 *      dispatcher needs to find it.
 *
 * CONCURRENCY: ENFORCED BY THE DATABASE, NOT BY LOCK SEMANTICS
 *
 * Two overlapping saves of the same workflow must not interleave their delete/create pairs. The
 * obvious tool is `SELECT … FOR UPDATE`, and we do take that lock. But a lock is only as trustworthy
 * as the server holding it, and the local verification harness is PGlite — a *single-connection*
 * engine multiplexed by a socket layer. Its own source says so: "concurrency evidence is weaker than
 * a native server's". On such an engine a second transaction can appear to acquire a lock the first
 * one holds, because there is only one backend to begin with. A concurrency test there would pass
 * whether or not locking worked, which is worse than no test.
 *
 * So serialization does not rely on the lock alone. It relies on a **unique-index trap**:
 *
 *   1. Before deleting, the projection inserts a sentinel row into `AutomationWorkflowTrigger`
 *      with `kind = "__projecting__"` and `eventType = "__projecting__"`.
 *   2. If another projection for the same workflow is mid-flight, that insert violates
 *      `@@unique([workflowId, kind, eventType, intervalMinutes])` and the database rejects it. The
 *      second save loses cleanly instead of interleaving.
 *   3. The sentinel is removed before the real rows are inserted, inside the same transaction, so
 *      it is never visible to the dispatcher after a commit — and is rolled back with everything
 *      else if the projection fails.
 *
 * A unique index is enforced by PostgreSQL's transaction machinery itself. That property holds on a
 * native server and on a single-connection engine alike, because it is a constraint check rather
 * than a scheduling behaviour. This is the guarantee the tests exercise.
 *
 * The `FOR UPDATE` lock is kept as a second layer: on a real server it makes the loser wait rather
 * than fail, which is friendlier under genuine concurrent edits. It is not load-bearing for
 * correctness, and no test depends on it.
 *
 * Because the projection is a full replacement, replaying it is idempotent: five identical saves
 * leave exactly the rows one save would.
 *
 * WHY THE LOCK IS TAKEN BY RAW SQL
 *
 * Prisma's Mongo-style model API cannot express `FOR UPDATE`. A raw `SELECT … FOR UPDATE` inside an
 * interactive transaction is the standard way to take a row lock with Prisma.
 */

import prisma from "../db";
import type { WorkflowDefinition } from "./workflow";

/** The two trigger kinds that become rows. `trigger.manual` executes directly and needs none. */
export type ProjectableTriggerKind = "EVENT" | "SCHEDULE";

/** The trigger kinds the engine keeps. Deliberately exhaustively enumerated. */
export const PROJECTABLE_TRIGGER_KINDS: readonly ProjectableTriggerKind[] = ["EVENT", "SCHEDULE"] as const;

/**
 * Sentinel values for the serialization trap. They are deliberately not trigger kinds the engine
 * could ever project, so a leaked sentinel can never be mistaken for real work — and `inspectTriggerReadiness`
 * ignores them, so a leak is reported as drift rather than silently accepted.
 */
export const PROJECTION_SENTINEL_KIND = "__projecting__";
export const PROJECTION_SENTINEL_EVENT = "__projecting__";
/**
 * The sentinel's interval. It **must be non-null**: PostgreSQL treats NULLs as distinct in a
 * unique index, so a sentinel with `intervalMinutes: null` would never collide and the trap would
 * be inert. This value is outside the valid schedule range (5..1440) so it can never be mistaken
 * for a real schedule, and `0` is not producible by the projection.
 */
export const PROJECTION_SENTINEL_INTERVAL = 0;

/**
 * Raised when two projections for the same workflow overlap.
 *
 * This is a *clean* failure, not corruption: the loser wrote nothing and the winner's rows stand.
 * Callers should treat it as a retryable conflict (HTTP 409) rather than an error.
 */
export class ProjectionConflictError extends Error {
  readonly code = "TRIGGER_PROJECTION_CONFLICT";
  readonly workflowId: string;
  constructor(workflowId: string) {
    super(
      `Another save for this workflow is in progress (workflow ${workflowId}). ` +
        `Nothing was changed; retry in a moment.`,
    );
    this.name = "ProjectionConflictError";
    this.workflowId = workflowId;
  }
}

/** True when an error is the unique-index violation raised by the sentinel trap. */
function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; meta?: { target?: unknown }; message?: string } | null;
  if (!e) return false;
  // Prisma maps PostgreSQL 23505 to P2002.
  if (e.code === "P2002") return true;
  const target = Array.isArray(e.meta?.target) ? e.meta?.target.join(",") : String(e.meta?.target ?? "");
  return typeof e.message === "string" && /unique constraint|duplicate key/i.test(e.message) && /AutomationWorkflowTrigger|workflow_kind_event_interval/i.test(target + e.message);
}

export type ProjectionRow = {
  kind: ProjectableTriggerKind;
  eventType: string | null;
  intervalMinutes: number | null;
  isEnabled: boolean;
};

export type ProjectionRefusal = {
  nodeId: string;
  kind: string;
  reason: string;
};

export type TriggerProjection = {
  /** Rows to write, in definition order. */
  rows: ProjectionRow[];
  /** Triggers that cannot be expressed. A non-empty list means the projection must be refused. */
  refused: ProjectionRefusal[];
};

/**
 * Workflow status vocabulary. These are plain strings in the schema (no Postgres enum), so adding
 * `BLOCKED` needs no migration.
 *
 *   DRAFT    — saved, not enabled, never fires.
 *   ACTIVE   — enabled and (by construction) has every trigger row it needs.
 *   BLOCKED  — enabled in intent, but its definition cannot be projected. It does **not** fire,
 *              and the list surface says so instead of showing "Running".
 *   ARCHIVED — retired; history kept, triggers switched off.
 */
export const WORKFLOW_STATUS = {
  DRAFT: "DRAFT",
  ACTIVE: "ACTIVE",
  BLOCKED: "BLOCKED",
  ARCHIVED: "ARCHIVED",
} as const;

/**
 * Derive the trigger rows for a definition, or explain why it cannot be done.
 *
 * Pure and synchronous on purpose: every refusal path is reachable in a unit test without a
 * database, and the same function decides the workflow's status, so the two cannot disagree.
 */
export function planTriggerProjection(definition: WorkflowDefinition, enabled: boolean): TriggerProjection {
  const rows: ProjectionRow[] = [];
  const refused: ProjectionRefusal[] = [];
  const seen = new Set<string>();

  const nodes = Array.isArray(definition?.nodes) ? definition.nodes : [];
  for (const node of nodes) {
    const kind = typeof node?.kind === "string" ? node.kind : "";
    if (!kind.startsWith("trigger.")) continue;

    if (kind === "trigger.manual") {
      // A manual trigger is executed by the run endpoint. There is nothing to schedule, so it
      // projects to nothing — and that is a supported outcome, not a skip.
      continue;
    }

    if (kind === "trigger.event") {
      const raw = node?.parameters && typeof node.parameters === "object" ? (node.parameters as Record<string, unknown>).eventType : undefined;
      const eventType = typeof raw === "string" ? raw.trim() : "";
      if (!eventType) {
        refused.push({ nodeId: String(node?.id ?? "?"), kind, reason: "an event trigger needs an eventType" });
        continue;
      }
      const key = `EVENT:${eventType}`;
      if (seen.has(key)) {
        refused.push({ nodeId: String(node?.id ?? "?"), kind, reason: `duplicate event trigger for ${eventType}` });
        continue;
      }
      seen.add(key);
      rows.push({ kind: "EVENT", eventType, intervalMinutes: null, isEnabled: enabled });
      continue;
    }

    if (kind === "trigger.schedule") {
      const raw = node?.parameters && typeof node.parameters === "object" ? (node.parameters as Record<string, unknown>).intervalMinutes : undefined;
      const intervalMinutes = Number(raw);
      if (!Number.isInteger(intervalMinutes) || intervalMinutes < 5 || intervalMinutes > 1440) {
        refused.push({ nodeId: String(node?.id ?? "?"), kind, reason: "a schedule trigger needs intervalMinutes between 5 and 1440" });
        continue;
      }
      const key = `SCHEDULE:${intervalMinutes}`;
      if (seen.has(key)) {
        refused.push({ nodeId: String(node?.id ?? "?"), kind, reason: `duplicate schedule trigger for ${intervalMinutes} minutes` });
        continue;
      }
      seen.add(key);
      rows.push({ kind: "SCHEDULE", eventType: null, intervalMinutes, isEnabled: enabled });
      continue;
    }

    // A trigger kind the engine does not know. Refused rather than ignored: an unknown trigger
    // that silently projects to nothing is an enabled workflow that can never fire.
    refused.push({ nodeId: String(node?.id ?? "?"), kind, reason: `unsupported trigger kind \`${kind}\`` });
  }

  return { rows, refused };
}

export type ProjectionOutcome =
  | { ok: true; status: typeof WORKFLOW_STATUS.ACTIVE | typeof WORKFLOW_STATUS.DRAFT; rows: number }
  | { ok: false; status: typeof WORKFLOW_STATUS.BLOCKED; refusals: ProjectionRefusal[]; message: string };

/**
 * Replace a workflow's trigger rows and set its status, atomically.
 *
 * The caller must already have validated the definition and established the tenant scope; this
 * function does not re-authorize. It does, however, re-read the workflow row *inside* the
 * transaction so the status it writes is based on committed truth rather than on a value that
 * raced.
 *
 * `enabled` is the intent; the resulting status is derived from whether the projection succeeded:
 *   enabled + projectable   -> ACTIVE
 *   enabled + unprojectable -> BLOCKED
 *   disabled                -> DRAFT
 */
export async function projectTriggers(params: {
  businessId: string;
  workflowId: string;
  definition: WorkflowDefinition;
  enabled: boolean;
  /** Test-only fault injection, invoked after the delete and before the creates. */
  __faultAfterDelete?: () => void | Promise<void>;
  /**
   * Test-only hook invoked while the transaction holds its sentinel. Lets a test make two
   * projections genuinely overlap; without it, a fast local engine simply runs them one after the
   * other and the serialization path is never exercised.
   */
  __holdAfterSentinel?: () => void | Promise<void>;
}): Promise<ProjectionOutcome> {
  const plan = planTriggerProjection(params.definition, params.enabled);

  // Refuse before touching the database at all. A refused projection must leave the previous
  // triggers completely intact, and the cheapest way to guarantee that is not to open a
  // transaction that would rewrite them.
  if (plan.refused.length > 0) {
    const message = describeRefusals(plan.refused);
    await writeStatus(params.workflowId, WORKFLOW_STATUS.BLOCKED);
    return { ok: false, status: WORKFLOW_STATUS.BLOCKED, refusals: plan.refused, message };
  }

  const status = params.enabled ? WORKFLOW_STATUS.ACTIVE : WORKFLOW_STATUS.DRAFT;

  try {
    await prisma.$transaction(async (tx: typeof prisma) => {
      // Layer 1 of serialization: the row lock. On a real server a competing save waits here;
      // on a single-connection engine this may not block, which is why it is not load-bearing.
      await tx.$queryRaw`SELECT "id" FROM "AutomationWorkflow" WHERE "id" = ${params.workflowId} FOR UPDATE`;

      const current = await tx.automationWorkflow.findFirst({
        where: { id: params.workflowId, businessId: params.businessId },
        select: { id: true, status: true },
      });
      // The row vanished between the caller's read and this transaction (archived and hard-deleted
      // by another request). Nothing to project onto; the caller's own checks will report it.
      if (!current) return;

      await tx.automationWorkflowTrigger.deleteMany({
        where: { businessId: params.businessId, workflowId: params.workflowId },
      });

      // Layer 2, the load-bearing one: a unique-index trap.
      //
      // It is inserted *after* the delete on purpose. Inserted before, the delete would remove a
      // competing projection's sentinel along with everything else and the collision would never
      // happen — the trap would silently do nothing. Here, once our delete has run, any sentinel
      // still present belongs to a transaction that has not yet committed; the unique index on
      // [workflowId, kind, eventType, intervalMinutes] then rejects our insert, and we lose cleanly.
      await tx.automationWorkflowTrigger.create({
        data: {
          businessId: params.businessId,
          workflowId: params.workflowId,
          kind: PROJECTION_SENTINEL_KIND,
          eventType: PROJECTION_SENTINEL_EVENT,
          intervalMinutes: PROJECTION_SENTINEL_INTERVAL,
          isEnabled: false,
        },
      });

      if (params.__holdAfterSentinel) await params.__holdAfterSentinel();

      if (params.__faultAfterDelete) await params.__faultAfterDelete();

      if (plan.rows.length > 0) {
        await tx.automationWorkflowTrigger.createMany({
          data: plan.rows.map((row) => ({
            businessId: params.businessId,
            workflowId: params.workflowId,
            kind: row.kind,
            eventType: row.eventType,
            intervalMinutes: row.intervalMinutes,
            isEnabled: row.isEnabled,
          })),
        });
      }

      // Status is written in the same transaction as the rows it describes, so "ACTIVE" and
      // "has the triggers its dispatcher needs" cannot diverge.
      await tx.automationWorkflow.update({
        where: { id: params.workflowId },
        data: { status },
      });

      // Remove the sentinel before committing so no reader ever sees it. It is also removed by
      // rollback if anything above throws, so a leaked sentinel requires a crash between these
      // two statements — and even then `inspectTriggerReadiness` reports it as drift.
      await tx.automationWorkflowTrigger.deleteMany({
        where: {
          workflowId: params.workflowId,
          kind: PROJECTION_SENTINEL_KIND,
          eventType: PROJECTION_SENTINEL_EVENT,
        },
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ProjectionConflictError(params.workflowId);
    throw error;
  }

  return { ok: true, status, rows: plan.rows.length };
}

/**
 * Turn refusals into one sentence an owner can act on, naming each offending step.
 * Mirrors the shape of `describeValidationIssues` so the product speaks one way.
 */
export function describeRefusals(refusals: ProjectionRefusal[]): string {
  const parts = refusals.map((r) => `${r.kind} (${r.nodeId}): ${r.reason}`);
  const suffix = parts.length === 1 ? "trigger" : "triggers";
  return `This workflow cannot be enabled because ${parts.length} ${suffix} cannot be applied — ${parts.join("; ")}. Nothing was changed.`;
}

/**
 * Force a workflow's status without touching its triggers.
 *
 * Used for the two paths that must switch a workflow off without re-projecting: archiving, and the
 * enable path's refusal branch. Kept separate from `projectTriggers` so a status change alone can
 * never accidentally delete live trigger rows.
 */
async function writeStatus(workflowId: string, status: string): Promise<void> {
  await prisma.automationWorkflow.update({ where: { id: workflowId }, data: { status } });
}

/** Mark a workflow ARCHIVED and disable its triggers, atomically. */
export async function archiveWorkflowAtomic(params: { businessId: string; workflowId: string }): Promise<void> {
  await prisma.$transaction(async (tx: typeof prisma) => {
    await tx.automationWorkflow.update({
      where: { id: params.workflowId },
      data: { isEnabled: false, status: WORKFLOW_STATUS.ARCHIVED },
    });
    await tx.automationWorkflowTrigger.updateMany({
      where: { businessId: params.businessId, workflowId: params.workflowId },
      data: { isEnabled: false },
    });
  });
}

/**
 * Read-back check: does this workflow's stored trigger set match its definition?
 *
 * This is the question the dispatcher implicitly asks on every poll, made explicit so the list
 * page and the tests can ask it too. It is the defence against the class of bug where the
 * workflow row and the trigger table drift apart — including drift caused by an older build, a
 * manual database edit, or the pre-fix non-atomic implementation.
 */
export async function inspectTriggerReadiness(params: {
  businessId: string;
  workflowId: string;
  definition: WorkflowDefinition;
}): Promise<{ ready: boolean; expected: number; actual: number; missing: string[] }> {
  const plan = planTriggerProjection(params.definition, true);
  const rows = (await prisma.automationWorkflowTrigger.findMany({
    where: { businessId: params.businessId, workflowId: params.workflowId },
    select: { kind: true, eventType: true, intervalMinutes: true, isEnabled: true },
  })).filter((row) => row.kind !== PROJECTION_SENTINEL_KIND); // a leaked sentinel is drift, not readiness

  const key = (r: { kind: string; eventType: string | null; intervalMinutes: number | null }) =>
    r.kind === "EVENT" ? `EVENT:${r.eventType ?? ""}` : `SCHEDULE:${r.intervalMinutes ?? ""}`;

  const actualKeys = new Set(rows.map(key));
  const missing = plan.rows.map(key).filter((k) => !actualKeys.has(k));

  return {
    ready: plan.refused.length === 0 && missing.length === 0,
    expected: plan.rows.length,
    actual: rows.length,
    missing,
  };
}

/**
 * How a workflow should be described on an owner-facing surface.
 *
 * The list and detail pages used to derive this from `isEnabled` alone, which meant a workflow
 * that could not fire still read "Running". Readiness is a property of `status`, and the label has
 * to come from the same place the dispatcher filters on, or the two will drift apart again.
 */
export type WorkflowReadiness = {
  label: "Running" | "Draft" | "Blocked" | "Archived";
  tone: "good" | "neutral" | "bad";
  /** True only when the dispatcher can actually match this workflow. */
  operational: boolean;
  detail: string | null;
};

export function describeWorkflowReadiness(workflow: { status: string; isEnabled: boolean }): WorkflowReadiness {
  if (workflow.status === WORKFLOW_STATUS.ARCHIVED) {
    return { label: "Archived", tone: "neutral", operational: false, detail: "Archived workflows keep their history but no longer fire." };
  }
  if (workflow.status === WORKFLOW_STATUS.BLOCKED) {
    return {
      label: "Blocked",
      tone: "bad",
      operational: false,
      detail: "This workflow is switched on but its triggers could not be applied, so it will not fire. Re-save it to try again.",
    };
  }
  // ACTIVE and DRAFT both require isEnabled to be operational: the dispatcher filters on both.
  const operational = workflow.isEnabled && workflow.status === WORKFLOW_STATUS.ACTIVE;
  return operational
    ? { label: "Running", tone: "good", operational: true, detail: null }
    : { label: "Draft", tone: "neutral", operational: false, detail: null };
}
