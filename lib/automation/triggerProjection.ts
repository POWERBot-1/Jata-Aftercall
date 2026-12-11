/**
 * JATA AFTERCALL — automation trigger projection.
 *
 * `AutomationWorkflowTrigger` is derived state: the workflow definition is the truth, and this
 * module rebuilds the derived rows to match it. The dispatcher finds work by querying that table
 * and nothing else, and it only considers workflows whose own row says `isEnabled && status ===
 * "ACTIVE"`. Both facts matter, because they are what the safety argument below is built on.
 *
 * WHAT WAS WRONG WITH THE FIRST TWO ATTEMPTS
 *
 *   1. `deleteMany` then a loop of `create`, no transaction. A crash in between left an `ACTIVE`
 *      workflow with zero triggers: structurally unable to fire, indistinguishable from healthy.
 *   2. A "unique-index sentinel trap" was bolted on to make serialization look database-enforced.
 *      It did not work. Measured on real PostgreSQL 16.2 with two independent connections:
 *        - the projection's own `DELETE ... WHERE workflowId` removes any competitor's sentinel,
 *          so the trap can be defeated by the very statement it was meant to guard;
 *        - with the row lock present the second transaction simply waits and then succeeds, so the
 *          sentinel never contends at all;
 *        - and the unique index `(workflowId, kind, eventType, intervalMinutes)` is **inert for both
 *          real trigger kinds**, because PostgreSQL treats NULLs as distinct. Two identical
 *          SCHEDULE rows and two identical EVENT rows can coexist. It could never have been a
 *          backstop for anything.
 *      The claim "serialization is database-enforced by a constraint" was therefore false. It is
 *      withdrawn rather than rephrased.
 *
 * WHAT ACTUALLY GUARANTEES CORRECTNESS NOW
 *
 * A **status claim via compare-and-swap**. The projection is not allowed to declare a workflow
 * ACTIVE unless it is the transaction that won the right to. In one transaction:
 *
 *   1. `UPDATE "AutomationWorkflow" SET status = 'PROJECTING' WHERE id = ? AND businessId = ?
 *      AND status IN ('DRAFT','ACTIVE','PAUSED','BLOCKED')`
 *   2. if that update matched **zero rows**, someone else is projecting (or the row is archived):
 *      abort with a typed `ProjectionConflictError`. Nothing has been written.
 *   3. otherwise rewrite the trigger rows and finally set the real status (`ACTIVE`/`DRAFT`).
 *
 * Why this is a real guarantee and the sentinel was not:
 *
 *   - `UPDATE ... WHERE id = ?` takes a row lock that **PostgreSQL releases only at COMMIT**, so a
 *     competing projection waits and then re-evaluates its predicate against the committed row.
 *
 * WHY THE COMPARISON VALUE IS `version` AND NOT `status`
 *
 *   `status` alone is a bad comparison value, because it is **not monotonic**: every successful
 *   projection commits it back to `ACTIVE`, which is itself claimable. That is an ABA cycle, and it
 *   admits a *stale* saver: a projection that started from an older definition waits, is admitted
 *   after the newer one commits (because it sees a claimable `ACTIVE`), and then writes its old
 *   trigger rows over the new ones. Measured on native PG 16.2 before this was fixed — the stored
 *   definition said `enquiry.created` while the live trigger said `order.created`, status `ACTIVE`.
 *   See `scripts/verification/native-concurrency-proof.mjs`, section 4.
 *
 *   The claim therefore compares the workflow's **`version`**, which only ever increases: a save
 *   states the version it read, and the claim succeeds only if the stored value is *still* that
 *   version. A saver whose document was superseded states a stale number, matches nothing, and is
 *   refused. `version` cannot return to a previous value, so no stale claimant can satisfy an
 *   equality CAS. The status predicate is kept as a second guard, so an ARCHIVED workflow still
 *   cannot be raced back into service.
 *
 *   `version` is only sound because `updateWorkflow` now increments it **in the database**
 *   (`{ increment: 1 }`) rather than computing `existing.version + 1` from an out-of-transaction
 *   read — the latter gave two concurrent saves the same number and would have made the CAS admit
 *   both.
 *   - The loser can never observe a partial state, because the winner's writes are invisible until
 *     it commits.
 *   - Most importantly, the status claim is what makes an inconsistent state unrepresentable:
 *     `ACTIVE` is only ever written by a transaction that has just finished writing the rows it
 *     describes, in the same commit. There is no window in which a workflow reads ACTIVE with a
 *     trigger set that does not match its definition.
 *
 * The lock is doing the serialization, and this module says so. Earlier versions claimed a
 * constraint was doing it; that claim was not true.
 *
 * REPEATED SAVES
 *
 * Because the projection replaces the whole set, replaying it is idempotent: five identical saves
 * leave exactly the rows one save would.
 *
 * EXACT MECHANICS, FOR REVIEW
 *
 *   Isolation level     READ COMMITTED — the PostgreSQL default; this module sets nothing.
 *   Row lock            taken implicitly by the claim `UPDATE "AutomationWorkflow"` and held to COMMIT.
 *   DELETE predicate    `{ businessId, workflowId }` — every row for this workflow and tenant.
 *   Insertion order     claim → (optional fault/hold hook) → DELETE → createMany → status → COMMIT.
 *   Status written last so the commit that publishes rows is the same one that publishes ACTIVE.
 *   Unique index        `AutomationWorkflowTrigger_workflow_kind_event_interval_key` on
 *                       (workflowId, kind, eventType, intervalMinutes). It exists, but it is NOT
 *                       what serializes anything: with NULL eventType or NULL intervalMinutes —
 *                       i.e. every real SCHEDULE and EVENT row — PostgreSQL treats the rows as
 *                       distinct. It cannot prevent duplicates and this module does not rely on it.
 *   Concurrency proof   scripts/verification/native-concurrency-proof.mjs against real
 *                       PostgreSQL: the second projection measurably blocks, and a control without
 *                       the claim interleaves to a blended two-row state.
 */

import prisma from "../db";
import type { WorkflowDefinition } from "./workflow";

/** The two trigger kinds that become rows. `trigger.manual` executes directly and needs none. */
export type ProjectableTriggerKind = "EVENT" | "SCHEDULE";

/** The trigger kinds the engine keeps. Deliberately exhaustively enumerated. */
export const PROJECTABLE_TRIGGER_KINDS: readonly ProjectableTriggerKind[] = ["EVENT", "SCHEDULE"] as const;

/**
 * The status a workflow holds *while* its projection is being written.
 *
 * It is a claim, not a UI state: only the transaction that set it can move the row out of it, and
 * if that transaction aborts the value is rolled back with everything else. If it were ever
 * observed, `describeWorkflowReadiness` treats it as not operational and the dispatcher's
 * `status === "ACTIVE"` filter excludes it — so a stuck claim fails closed.
 */
export const PROJECTING_STATUS = "PROJECTING";

/** Statuses a projection may claim from. ARCHIVED is deliberately excluded. */
export const CLAIMABLE_STATUSES = ["DRAFT", "ACTIVE", "PAUSED", "BLOCKED"] as const;

/**
 * Raised when two projections for the same workflow overlap.
 *
 * This is a *clean* failure, not corruption: the loser wrote nothing and the winner's rows stand.
 * Callers should treat it as a retryable conflict (HTTP 409) rather than an error.
 */
export class ProjectionConflictError extends Error {
  readonly code = "TRIGGER_PROJECTION_CONFLICT";
  readonly workflowId: string;
  constructor(workflowId: string, reason = "Another save for this workflow is in progress. Nothing was changed; retry in a moment.") {
    super(`${reason} (workflow ${workflowId})`);
    this.name = "ProjectionConflictError";
    this.workflowId = workflowId;
  }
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
 * `PROJECTING` and `BLOCKED` needs no migration.
 *
 *   DRAFT      — saved, not enabled, never fires.
 *   ACTIVE     — enabled, and by construction has every trigger row its dispatcher needs.
 *   BLOCKED    — enabled in intent but unprojectable; does not fire, and the UI says so.
 *   PROJECTING — transient claim held while a projection is being written. Never observable
 *                after a crash (it rolls back), and not operational if it ever were.
 *   ARCHIVED   — retired; history kept, triggers switched off.
 */
export const WORKFLOW_STATUS = {
  DRAFT: "DRAFT",
  ACTIVE: "ACTIVE",
  BLOCKED: "BLOCKED",
  PROJECTING: "PROJECTING",
  ARCHIVED: "ARCHIVED",
} as const;

/**
 * True when an error means "you lost a race", rather than "something is broken".
 *
 * Postgres raises 40001 (serialization failure) and 40P01 (deadlock detected) for exactly this;
 * Prisma surfaces the first as P2034.
 */
function isSerializationFailure(error: unknown): boolean {
  const e = error as { code?: string } | null;
  return e?.code === "P2034" || e?.code === "40001" || e?.code === "40P01";
}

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
  /**
   * The workflow `version` this caller read and is projecting.
   *
   * Omit it to claim on status alone — correct for create, where the caller owns a row nobody
   * else has seen. Pass it for an update: the claim then also requires the stored version to be
   * *exactly* this value, so a saver whose document was superseded matches zero rows and is
   * refused.
   */
  expectedVersion?: number;
  /** Test-only fault injection, invoked after the delete and before the creates. */
  __faultAfterDelete?: () => void | Promise<void>;
  /**
   * Test-only hook invoked while the transaction holds the status claim. Lets a test make two
   * projections genuinely overlap; without it, a fast engine simply runs them one after the other
   * and the serialization path is never exercised.
   */
  __holdAfterClaim?: () => void | Promise<void>;
}): Promise<ProjectionOutcome> {
  const plan = planTriggerProjection(params.definition, params.enabled);

  // Refuse before touching the database at all. A refused projection must leave the previous
  // triggers completely intact, and the cheapest way to guarantee that is not to open a
  // transaction that would rewrite them.
  if (plan.refused.length > 0) {
    const message = describeRefusals(plan.refused);
    // Marking BLOCKED is still a write to the same row, so it takes the same version guard. A
    // refusal from a saver whose document was already superseded must not stomp the newer
    // workflow back to BLOCKED — that would turn a rejected stale save into a live outage.
    await writeStatus({
      businessId: params.businessId,
      workflowId: params.workflowId,
      status: WORKFLOW_STATUS.BLOCKED,
      expectedVersion: params.expectedVersion,
    });
    return { ok: false, status: WORKFLOW_STATUS.BLOCKED, refusals: plan.refused, message };
  }

  const status = params.enabled ? WORKFLOW_STATUS.ACTIVE : WORKFLOW_STATUS.DRAFT;

  try {
    const claimed = await prisma.$transaction(async (tx: typeof prisma) => {
      // ── The claim ───────────────────────────────────────────────────────────────────────────
      // This statement is the serialization point, and the reason an inconsistent state cannot be
      // committed. It takes a row lock that PostgreSQL holds until COMMIT, so a competing
      // projection either waits here or matches zero rows and aborts. Requiring the current
      // status to be claimable also means an ARCHIVED workflow cannot be raced back into service.
      // The claim is a compare-and-swap on a MONOTONIC value. `status` alone would be an ABA:
      // it returns to claimable 'ACTIVE' after every successful projection, which lets a stale
      // saver in after a newer one has committed. `version` only ever increases, so a claimant
      // holding an older number can never satisfy the equality predicate.
      //
      // `updateMany` cannot express a column-to-parameter comparison, so this is a guarded raw
      // UPDATE. It still runs inside `tx`, so the row lock is held until COMMIT exactly as before.
      // The version predicate is the exclusion. `expectedVersion` set => equality CAS: the row
      // must still be at the version this caller read. Omitted => the caller is creating the row
      // and there is nothing to be stale against.
      //
      // The claim SQL uses two static SQL constants with positional placeholders ($1..$7) rather
      // than `Prisma.join` or string interpolation. `$executeRaw` tags its SQL with the `Prisma`
      // namespace imported by THIS module, and a driver-adapter client (the WASM harness) creates
      // that fragment from its own namespace instance; static positional SQL behaves identically
      // on native `@prisma/client` and driver adapters while keeping SQL construction strictly
      // non-interpolated.
      const CLAIM_SQL_STATUS_ONLY = `UPDATE "AutomationWorkflow"
            SET status = $1
          WHERE id = $2
            AND "businessId" = $3
            AND status IN ($4, $5, $6)`;
      const CLAIM_SQL_WITH_VERSION = `UPDATE "AutomationWorkflow"
            SET status = $1
          WHERE id = $2
            AND "businessId" = $3
            AND status IN ($4, $5, $6)
            AND "version" = $7`;
      const [s1, s2, s3] = CLAIMABLE_STATUSES;
      if (CLAIMABLE_STATUSES.length !== 3) {
        throw new Error("CLAIMABLE_STATUSES length mismatch with static claim SQL placeholders");
      }
      const claim =
        params.expectedVersion !== undefined
          ? await tx.$executeRawUnsafe(
              CLAIM_SQL_WITH_VERSION,
              PROJECTING_STATUS,
              params.workflowId,
              params.businessId,
              s1,
              s2,
              s3,
              params.expectedVersion,
            )
          : await tx.$executeRawUnsafe(
              CLAIM_SQL_STATUS_ONLY,
              PROJECTING_STATUS,
              params.workflowId,
              params.businessId,
              s1,
              s2,
              s3,
            );

      if (claim === 0) {
        // Distinguish "gone", "archived", "superseded" and "someone else holds it" so the caller
        // can act. A superseded save is a distinct outcome from a concurrent one: the caller's
        // definition is older than what is already stored, so retrying it would be wrong.
        // A raw read rather than `tx.automationWorkflow.findFirst`, so it runs on the transaction's
        // own connection and therefore resolves tables through the same `search_path` the claim
        // just used. The typed model query builds its own schema-qualified SQL from the datasource,
        // which under a per-connection `search_path` can address a different schema than the
        // statement that failed — and a diagnostic that reads the wrong table is worse than none.
        const existingRows = await tx.$queryRaw<Array<{ status: string; version: number }>>`
          SELECT status, version FROM "AutomationWorkflow"
           WHERE id = ${params.workflowId} AND "businessId" = ${params.businessId}
           LIMIT 1
        `;
        const existing = existingRows[0];
        if (!existing) return { won: false as const, reason: "This workflow no longer exists." };
        if (existing.status === WORKFLOW_STATUS.ARCHIVED) {
          return { won: false as const, reason: "This workflow is archived; a save cannot re-enable it." };
        }
        if (params.expectedVersion !== undefined && existing.version !== params.expectedVersion) {
          return {
            won: false as const,
            reason:
              "A newer save of this workflow has already been applied. Nothing was changed; reload before saving again.",
          };
        }
        return { won: false as const, reason: "Another save for this workflow is in progress. Nothing was changed; retry in a moment." };
      }

      // ── The rewrite, while holding the claim ───────────────────────────────────────────────
      if (params.__holdAfterClaim) await params.__holdAfterClaim();

      await tx.automationWorkflowTrigger.deleteMany({
        where: { businessId: params.businessId, workflowId: params.workflowId },
      });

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

      // ── The release ─────────────────────────────────────────────────────────────────────────
      // Status and rows are written in the same transaction, so "ACTIVE" and "has the triggers the
      // dispatcher needs" cannot diverge: no commit exists in which one is true and the other is
      // not. This is the property the sentinel trap was supposed to give and did not.
      await tx.automationWorkflow.update({
        where: { id: params.workflowId },
        data: { status },
      });

      return { won: true as const };
    });

    if (claimed.won === false) throw new ProjectionConflictError(params.workflowId, claimed.reason);
  } catch (error) {
    if (error instanceof ProjectionConflictError) throw error;
    if (isSerializationFailure(error)) throw new ProjectionConflictError(params.workflowId);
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
async function writeStatus(params: {
  businessId: string;
  workflowId: string;
  status: string;
  /** When set, the write applies only if the row is still at this version. */
  expectedVersion?: number;
}): Promise<void> {
  // Scoped by businessId as well as id: an id-only filter would let a status write cross a tenant
  // boundary if a caller ever passed an id it did not own. `updateMany` so a zero-row match is a
  // quiet no-op rather than a P2025 throw — a superseded refusal is not an error worth raising.
  await prisma.automationWorkflow.updateMany({
    where: {
      id: params.workflowId,
      businessId: params.businessId,
      ...(params.expectedVersion === undefined ? {} : { version: params.expectedVersion }),
    },
    data: { status: params.status },
  });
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
  }));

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
