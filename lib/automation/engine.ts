/**
 * JATA AFTERCALL — Automation Engine execution core.
 *
 * This is the n8n-derived execution model, implemented natively:
 *
 *   n8n concept                     JATA implementation
 *   ------------------------------  ------------------------------------------------------
 *   workflow execution              executeWorkflow() below: a durable run row plus a
 *                                   step-by-step execution plan
 *   execution cursor                `cursorNodeId` on the run; a resumed run continues at
 *                                   the next node instead of replaying completed side effects
 *   node execution                  one `AutomationWorkflowStep` row per (node, attempt)
 *   error path / continueOnError    per-node failure handling with an explicit error port
 *   retry with backoff              attempt/maxAttempts/availableAt on the run row
 *   expression evaluation           a closed JSON-path/payload resolver — never `eval`
 *   wait / resume                   WAITING run state with a resumable checkpoint
 *   execution data pruning          bounded step history (engine ceiling), documented below
 *
 * What is deliberately absent, because JATA cannot allow it:
 *   - No arbitrary JavaScript (`Code` node), no shell, no filesystem, no environment read.
 *   - No node may bypass the authorization broker: every action node is checked against
 *     lib/integration/authorization.ts with the run's tenant scope and role before it runs.
 *   - No node receives a decrypted credential unless it declared that credential by name.
 *
 * Determinism matters here: the same run document and the same trigger payload must produce
 * the same plan. That is what makes the tests meaningful and a replayed run safe.
 */

import {
  deriveIdempotencyKey,
  integrationError,
  isVerifiedEffect,
  type IntegrationError,
  type TenantScope,
  type VerifiedEffect,
} from "../integration/contracts";
import {
  authorizeIntegrationAction,
  isIntegrationAction,
  type IntegrationAction,
} from "../integration/authorization";
import { platformAudit, startTimer } from "../integration/audit";
import {
  effectiveMaxSteps,
  isTriggerNode,
  nodeHasBranches,
  nodeRequiresAuthorization,
  validateWorkflowDefinition,
  type WorkflowDefinition,
  type WorkflowNode,
  type WorkflowValidation,
} from "./workflow";

/** Side-effect boundary so the engine is testable without a database or network. */
export type NodeExecutor = (params: {
  node: WorkflowNode;
  /** Resolved inputs: trigger payload merged with previous node output. */
  input: Record<string, unknown>;
  scope: TenantScope;
  correlationId: string;
  runId: string;
  attempt: number;
}) => Promise<NodeExecutionOutcome>;

export type NodeExecutionOutcome =
  | {
      status: "succeeded";
      output: Record<string, unknown>;
      /** Present when the node produced an authoritative JATA record. */
      verifiedEffect?: VerifiedEffect;
    }
  | { status: "failed"; code: string; message: string; retryable?: boolean }
  | { status: "waiting"; reason: string; resumeAfterMs: number; output?: Record<string, unknown> }
  | { status: "skipped"; reason: string };

export type WorkflowRunPersistence = {
  createRun(input: {
    businessId: string;
    workflowId: string;
    workflowVersion: number;
    triggerKind: string;
    triggerEventId: string | null;
    correlationId: string;
    idempotencyKey: string;
    maxAttempts: number;
    input: Record<string, unknown>;
  }): Promise<{ runId: string; duplicate: boolean; existingStatus?: string }>;
  updateRun(input: {
    runId: string;
    businessId: string;
    status: string;
    cursorNodeId?: string | null;
    checkpoint?: Record<string, unknown> | null;
    output?: Record<string, unknown> | null;
    error?: { code: string; message: string } | null;
    startedAt?: Date | null;
    finishedAt?: Date | null;
    durationMs?: number | null;
    attempt?: number;
    availableAt?: Date | null;
  }): Promise<void>;
  recordStep(input: {
    runId: string;
    businessId: string;
    nodeId: string;
    nodeType: string;
    sequence: number;
    status: string;
    attempt: number;
    input: Record<string, unknown> | null;
    output: Record<string, unknown> | null;
    error?: { code: string; message: string } | null;
    durationMs: number | null;
  }): Promise<void>;
};

export type ExecuteWorkflowParams = {
  scope: TenantScope;
  workflowId: string;
  workflowVersion: number;
  definition: unknown;
  triggerKind: "MANUAL" | "EVENT" | "WEBHOOK" | "SCHEDULE" | "REPLAY";
  triggerEventId?: string | null;
  correlationId: string;
  payload: Record<string, unknown>;
  persistence: WorkflowRunPersistence;
  executor: NodeExecutor;
  /** Runs already claimed by the caller may pass a runId to continue instead of create. */
  resumeRunId?: string;
  resumeFromNodeId?: string | null;
  attempt?: number;
  maxAttempts?: number;
  maxSteps?: number | null;
  /** Role check inputs resolved by the caller from the authenticated session. */
  entitlementActive?: boolean;
  highRiskAuthorized?: boolean;
  now?: () => number;
};

export type StepTrace = {
  nodeId: string;
  nodeType: string;
  status: "SUCCEEDED" | "FAILED" | "SKIPPED" | "WAITING";
  sequence: number;
  durationMs: number;
  output?: Record<string, unknown>;
  error?: { code: string; message: string };
};

export type WorkflowRunResult =
  | {
      ok: true;
      runId: string;
      status: "SUCCEEDED";
      duplicate: boolean;
      steps: StepTrace[];
      output: Record<string, unknown>;
      verifiedEffects: VerifiedEffect[];
      durationMs: number;
    }
  | {
      ok: true;
      runId: string;
      status: "WAITING";
      duplicate: boolean;
      steps: StepTrace[];
      output: Record<string, unknown>;
      resumeAfterMs: number;
      verifiedEffects: VerifiedEffect[];
      durationMs: number;
    }
  | {
      ok: false;
      runId: string | null;
      status: "FAILED" | "REJECTED" | "DUPLICATE";
      duplicate: boolean;
      steps: StepTrace[];
      error: IntegrationError;
      validation?: WorkflowValidation;
      durationMs: number;
    };

/** A closed expression resolver: `{{input.customer.name}}` or `{{steps.node1.total}}`. */
const EXPRESSION = /\{\{\s*([A-Za-z0-9_.]{1,120})\s*\}\}/g;

export function resolveExpressions(
  value: unknown,
  context: { input: Record<string, unknown>; steps: Record<string, Record<string, unknown>>; run: Record<string, unknown> },
  depth = 0,
): unknown {
  if (depth > 6) return null;
  if (typeof value === "string") {
    const whole = value.match(/^\{\{\s*([A-Za-z0-9_.]{1,120})\s*\}\}$/);
    if (whole) {
      const resolved = readPath(context, whole[1]);
      // A whole-value reference keeps its type (so `{{input.count}}` stays a number), but a
      // missing path yields "" exactly like the inline form, never the string "null".
      return resolved === null || resolved === undefined ? "" : resolved;
    }
    return value.replace(EXPRESSION, (_match, path: string) => {
      const resolved = readPath(context, path);
      if (resolved === null || resolved === undefined) return "";
      return typeof resolved === "string" ? resolved : JSON.stringify(resolved);
    });
  }
  if (Array.isArray(value)) return value.map((entry) => resolveExpressions(entry, context, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      out[key] = resolveExpressions(nested, context, depth + 1);
    }
    return out;
  }
  return value;
}

/** Read a dotted path from a closed context. Refuses prototype access. */
export function readPath(context: Record<string, unknown>, path: string): unknown {
  const segments = path.split(".");
  let current: unknown = context;
  for (const segment of segments) {
    if (segment === "__proto__" || segment === "constructor" || segment === "prototype") return null;
    if (current === null || current === undefined || typeof current !== "object") return null;
    current = (current as Record<string, unknown>)[segment];
  }
  return current ?? null;
}

function compare(left: unknown, operator: string, right: unknown): boolean {
  const asNumber = (value: unknown): number | null => {
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  switch (operator) {
    case "exists":
      return left !== null && left !== undefined && left !== "";
    case "equals":
      return left === right || String(left) === String(right);
    case "not_equals":
      return !(left === right || String(left) === String(right));
    case "contains":
      return String(left ?? "").toLowerCase().includes(String(right ?? "").toLowerCase());
    case "gt": {
      const a = asNumber(left);
      const b = asNumber(right);
      return a !== null && b !== null && a > b;
    }
    case "lt": {
      const a = asNumber(left);
      const b = asNumber(right);
      return a !== null && b !== null && a < b;
    }
    default:
      return false;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(ms, 300))));

/**
 * Execute one workflow. Pure with respect to infrastructure: everything that touches the
 * database or the network arrives through `persistence` and `executor`.
 */
export async function executeWorkflow(params: ExecuteWorkflowParams): Promise<WorkflowRunResult> {
  const now = params.now ?? (() => Date.now());
  const startedAt = now();
  const elapsed = () => now() - startedAt;
  const steps: StepTrace[] = [];
  const verifiedEffects: VerifiedEffect[] = [];

  const validation = validateWorkflowDefinition(params.definition);
  if (!validation.ok) {
    platformAudit.record({
      source: "automation_engine",
      action: "workflow.execute",
      outcome: "FAILURE",
      tenantId: params.scope.tenantId,
      actorRole: params.scope.actorRole,
      actorId: params.scope.actorId,
      correlationId: params.correlationId,
      subjectType: "AutomationWorkflow",
      subjectId: params.workflowId,
      metadata: { reason: "VALIDATION_FAILED", errorCount: validation.errors.length },
    });
    return {
      ok: false,
      runId: null,
      status: "REJECTED",
      duplicate: false,
      steps,
      error: integrationError("VALIDATION_FAILED", "The workflow definition is not executable.", {
        detail: validation.errors.map((issue) => `${issue.code}: ${issue.message}`).join(" | ").slice(0, 600),
        correlationId: params.correlationId,
      }),
      validation,
      durationMs: elapsed(),
    };
  }

  const definition = params.definition as WorkflowDefinition;
  const nodesById = new Map(definition.nodes.map((node) => [node.id, node]));
  const outgoing = new Map<string, WorkflowDefinition["connections"]>();
  for (const connection of definition.connections) {
    const list = outgoing.get(connection.from) ?? [];
    list.push(connection);
    outgoing.set(connection.from, list);
  }

  const idempotencyKey = deriveIdempotencyKey([
    "workflow-run",
    params.workflowId,
    params.triggerKind,
    params.triggerEventId ?? "manual",
    String(params.attempt ?? 1),
  ]);

  let runId: string | null = params.resumeRunId ?? null;
  let duplicate = false;
  if (!runId) {
    const created = await params.persistence.createRun({
      businessId: params.scope.tenantId,
      workflowId: params.workflowId,
      workflowVersion: params.workflowVersion,
      triggerKind: params.triggerKind,
      triggerEventId: params.triggerEventId ?? null,
      correlationId: params.correlationId,
      idempotencyKey,
      maxAttempts: params.maxAttempts ?? definition.settings?.retry?.maxAttempts ?? 3,
      input: params.payload,
    });
    runId = created.runId;
    duplicate = created.duplicate;
    if (created.duplicate) {
      platformAudit.record({
        source: "automation_engine",
        action: "workflow.execute",
        outcome: "SKIPPED",
        tenantId: params.scope.tenantId,
        actorRole: params.scope.actorRole,
        actorId: params.scope.actorId,
        correlationId: params.correlationId,
        subjectType: "AutomationWorkflow",
        subjectId: params.workflowId,
        metadata: { reason: "DUPLICATE_TRIGGER", idempotencyKey, existingStatus: created.existingStatus ?? null },
      });
      return {
        ok: false,
        runId,
        status: "DUPLICATE",
        duplicate: true,
        steps,
        error: integrationError("CONFLICT", "This trigger has already produced a run; a duplicate was refused.", {
          correlationId: params.correlationId,
        }),
        durationMs: elapsed(),
      };
    }
  }

  const attempt = params.attempt ?? 1;
  const maxSteps = effectiveMaxSteps(definition, params.maxSteps);
  const stepOutputs: Record<string, Record<string, unknown>> = {};
  const contextBase: Record<string, unknown> = { input: params.payload, steps: stepOutputs, run: { id: runId, attempt } };

  // Resume: skip every node that precedes the recorded cursor in the deterministic order.
  let startIndex = 0;
  if (params.resumeFromNodeId) {
    const index = validation.order.indexOf(params.resumeFromNodeId);
    startIndex = index >= 0 ? index : 0;
  }

  const timer = startTimer();
  await params.persistence.updateRun({
    runId,
    businessId: params.scope.tenantId,
    status: "RUNNING",
    startedAt: new Date(now()),
    attempt,
  });

  let sequence = 0;
  let output: Record<string, unknown> = { ...params.payload };
  let nextNodeId: string | null = validation.order[startIndex] ?? null;

  try {
    while (nextNodeId) {
      if (sequence >= maxSteps) {
        throw Object.assign(new Error(`Step ceiling of ${maxSteps} reached.`), {
          integrationCode: "LIMIT_EXCEEDED" as const,
        });
      }
      const node = nodesById.get(nextNodeId);
      if (!node) {
        // A connection referred to a node that validation would have rejected; treat as fatal.
        throw Object.assign(new Error(`Node ${nextNodeId} missing from definition.`), {
          integrationCode: "VALIDATION_FAILED" as const,
        });
      }
      sequence += 1;

      // ── Authorization gate ────────────────────────────────────────────────────────────
      if (nodeRequiresAuthorization(node.kind)) {
        const action = String(node.parameters.integrationAction ?? defaultActionFor(node));
        if (!isIntegrationAction(action)) {
          const denied = this_denied(node, "The node declares an unknown integration action.");
          await persistStep(params.persistence, { runId, businessId: params.scope.tenantId, node, sequence, attempt, status: "FAILED", input: null, output: null, error: denied, durationMs: 0 });
          steps.push({ nodeId: node.id, nodeType: node.kind, status: "FAILED", sequence, durationMs: 0, error: denied });
          throw Object.assign(new Error(denied.message), { integrationCode: "FORBIDDEN" as const, nodeError: denied });
        }
        const decision = authorizeIntegrationAction({
          scope: params.scope,
          action: action as IntegrationAction,
          entitlementActive: params.entitlementActive,
          highRiskAuthorized: params.highRiskAuthorized,
          correlationId: params.correlationId,
        });
        if (decision.allowed === false) {
          const deniedError = { code: decision.error.code, message: decision.error.message };
          await persistStep(params.persistence, { runId, businessId: params.scope.tenantId, node, sequence, attempt, status: "FAILED", input: null, output: null, error: deniedError, durationMs: 0 });
          steps.push({ nodeId: node.id, nodeType: node.kind, status: "FAILED", sequence, durationMs: 0, error: deniedError });
          platformAudit.record({
            source: "automation_engine",
            action: "workflow.node.authorization_denied",
            outcome: "DENIED",
            tenantId: params.scope.tenantId,
            actorRole: params.scope.actorRole,
            actorId: params.scope.actorId,
            correlationId: params.correlationId,
            subjectType: "AutomationWorkflow",
            subjectId: params.workflowId,
            metadata: { nodeId: node.id, nodeKind: node.kind, integrationAction: action, code: decision.error.code },
          });
          throw Object.assign(new Error(decision.error.message), {
            integrationCode: "FORBIDDEN" as const,
            nodeError: deniedError,
          });
        }
      }

      // ── Node dispatch ─────────────────────────────────────────────────────────────────
      const nodeStarted = now();
      const resolvedParams = resolveExpressions(node.parameters, {
        input: params.payload,
        steps: stepOutputs,
        run: contextBase.run as Record<string, unknown>,
      }) as Record<string, unknown>;
      const input = { ...params.payload, previous: output };

      let outcome: NodeExecutionOutcome;
      let chosenBranch: "main" | "true" | "false" = "main";

      if (node.kind === "trigger.event" || node.kind === "trigger.manual" || node.kind === "trigger.schedule") {
        outcome = { status: "succeeded", output: { trigger: node.kind, payload: params.payload } };
      } else if (node.kind === "condition.if") {
        const left = readPath({ input: params.payload, steps: stepOutputs, run: contextBase.run, params: resolvedParams }, String(resolvedParams.left ?? ""));
        const matched = compare(left, String(resolvedParams.operator ?? ""), resolvedParams.value);
        chosenBranch = matched ? "true" : "false";
        outcome = { status: "succeeded", output: { matched, branch: chosenBranch } };
      } else if (node.kind === "transform.set") {
        outcome = { status: "succeeded", output: { ...(resolvedParams.values as Record<string, unknown>) } };
      } else if (node.kind === "control.stop") {
        outcome = { status: "succeeded", output: { stopped: true, reason: String(resolvedParams.reason ?? "") } };
      } else if (node.kind === "action.wait") {
        const delaySeconds = Number(resolvedParams.delaySeconds ?? 0);
        outcome = {
          status: "waiting",
          reason: "Scheduled wait",
          resumeAfterMs: Math.max(1000, Math.round(delaySeconds * 1000)),
          output: { waitedSeconds: delaySeconds },
        };
      } else {
        // Actions are executed by the injected executor, which owns the real side effect.
        try {
          outcome = await params.executor({
            node: { ...node, parameters: resolvedParams },
            input,
            scope: params.scope,
            correlationId: params.correlationId,
            runId,
            attempt,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          outcome = {
            status: "failed",
            code: (error as { integrationCode?: string })?.integrationCode ?? "NODE_EXCEPTION",
            message: message.slice(0, 500),
            retryable: true,
          };
        }
      }

      const durationMs = now() - nodeStarted;

      if (outcome.status === "waiting") {
        await persistStep(params.persistence, { runId, businessId: params.scope.tenantId, node, sequence, attempt, status: "WAITING", input, output: outcome.output ?? {}, error: null, durationMs });
        steps.push({ nodeId: node.id, nodeType: node.kind, status: "WAITING", sequence, durationMs, output: outcome.output });
        await params.persistence.updateRun({
          runId,
          businessId: params.scope.tenantId,
          status: "WAITING",
          cursorNodeId: node.id,
          checkpoint: { nodeId: node.id, resumeAfterMs: outcome.resumeAfterMs, steps: stepOutputs },
          output: { ...output, ...(outcome.output ?? {}) },
          availableAt: new Date(now() + outcome.resumeAfterMs),
        });
        platformAudit.record({
          source: "automation_engine",
          action: "workflow.execute",
          outcome: "INTERRUPTED",
          tenantId: params.scope.tenantId,
          actorRole: params.scope.actorRole,
          actorId: params.scope.actorId,
          correlationId: params.correlationId,
          subjectType: "AutomationWorkflowRun",
          subjectId: runId,
          durationMs: timer(),
          metadata: { workflowId: params.workflowId, waitingAt: node.id, resumeAfterMs: outcome.resumeAfterMs, stepCount: steps.length },
        });
        return {
          ok: true,
          runId,
          status: "WAITING",
          duplicate,
          steps,
          output: { ...output, ...(outcome.output ?? {}) },
          resumeAfterMs: outcome.resumeAfterMs,
          verifiedEffects,
          durationMs: elapsed(),
        };
      }

      if (outcome.status === "failed") {
        const failure = { code: outcome.code, message: outcome.message };
        await persistStep(params.persistence, { runId, businessId: params.scope.tenantId, node, sequence, attempt, status: "FAILED", input, output: null, error: failure, durationMs });
        steps.push({ nodeId: node.id, nodeType: node.kind, status: "FAILED", sequence, durationMs, error: failure });
        if (!node.continueOnError) {
          throw Object.assign(new Error(outcome.message), {
            integrationCode: "NODE_FAILED" as const,
            nodeError: failure,
            retryable: outcome.retryable !== false,
          });
        }
        // continueOnError: record the failure and follow the `false` port when present.
        chosenBranch = "false";
        output = { ...output, [`${node.id}_error`]: failure };
      } else if (outcome.status === "skipped") {
        await persistStep(params.persistence, { runId, businessId: params.scope.tenantId, node, sequence, attempt, status: "SKIPPED", input, output: null, error: null, durationMs });
        steps.push({ nodeId: node.id, nodeType: node.kind, status: "SKIPPED", sequence, durationMs });
      } else {
        await persistStep(params.persistence, { runId, businessId: params.scope.tenantId, node, sequence, attempt, status: "SUCCEEDED", input, output: outcome.output, error: null, durationMs });
        steps.push({ nodeId: node.id, nodeType: node.kind, status: "SUCCEEDED", sequence, durationMs, output: outcome.output });
        stepOutputs[node.id] = outcome.output;
        output = { ...output, ...outcome.output };
        if (outcome.verifiedEffect) {
          if (!isVerifiedEffect(outcome.verifiedEffect)) {
            throw Object.assign(new Error("An executor reported an unverified effect; refusing to record it."), {
              integrationCode: "VALIDATION_FAILED" as const,
            });
          }
          verifiedEffects.push(outcome.verifiedEffect);
        }
      }

      // ── Next node ─────────────────────────────────────────────────────────────────────
      if (node.kind === "control.stop") {
        nextNodeId = null;
        break;
      }
      const edges = outgoing.get(node.id) ?? [];
      const branchEdges = edges.filter((edge) => edge.output === chosenBranch);
      const fallbackEdges = nodeHasBranches(node.kind) ? [] : edges.filter((edge) => edge.output === "main");
      const candidates = branchEdges.length ? branchEdges : fallbackEdges;
      nextNodeId = candidates.length ? candidates[0].to : null;
    }

    await params.persistence.updateRun({
      runId,
      businessId: params.scope.tenantId,
      status: "SUCCEEDED",
      cursorNodeId: null,
      checkpoint: null,
      output,
      error: null,
      finishedAt: new Date(now()),
      durationMs: timer(),
    });
    platformAudit.record({
      source: "automation_engine",
      action: "workflow.execute",
      outcome: "SUCCESS",
      tenantId: params.scope.tenantId,
      actorRole: params.scope.actorRole,
      actorId: params.scope.actorId,
      correlationId: params.correlationId,
      subjectType: "AutomationWorkflowRun",
      subjectId: runId,
      durationMs: timer(),
      metadata: { workflowId: params.workflowId, stepCount: steps.length, verifiedEffects: verifiedEffects.length },
    });

    return {
      ok: true,
      runId,
      status: "SUCCEEDED",
      duplicate,
      steps,
      output,
      verifiedEffects,
      durationMs: elapsed(),
    };
  } catch (error) {
    const integrationCode = (error as { integrationCode?: string }).integrationCode ?? "NODE_FAILED";
    const nodeError = (error as { nodeError?: { code: string; message: string } }).nodeError;
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    const code = nodeError?.code ?? integrationCode;
    const retryable = (error as { retryable?: boolean }).retryable !== false;

    await params.persistence.updateRun({
      runId,
      businessId: params.scope.tenantId,
      status: "FAILED",
      cursorNodeId: null,
      error: { code, message },
      finishedAt: new Date(now()),
      durationMs: timer(),
      availableAt: retryable && attempt < (params.maxAttempts ?? 3) ? new Date(now() + backoffMs(attempt)) : null,
      attempt,
    });
    platformAudit.record({
      source: "automation_engine",
      action: "workflow.execute",
      outcome: code === "FORBIDDEN" ? "DENIED" : "FAILURE",
      tenantId: params.scope.tenantId,
      actorRole: params.scope.actorRole,
      actorId: params.scope.actorId,
      correlationId: params.correlationId,
      subjectType: "AutomationWorkflowRun",
      subjectId: runId,
      durationMs: timer(),
      metadata: { workflowId: params.workflowId, code, stepCount: steps.length },
    });

    const errorCode =
      code === "FORBIDDEN"
        ? "FORBIDDEN"
        : code === "LIMIT_EXCEEDED"
          ? "LIMIT_EXCEEDED"
          : code === "VALIDATION_FAILED"
            ? "VALIDATION_FAILED"
            : "INTERNAL";

    return {
      ok: false,
      runId,
      status: "FAILED",
      duplicate,
      steps,
      error: integrationError(errorCode, message, { correlationId: params.correlationId }),
      durationMs: elapsed(),
    };
  }
}

/** Exponential backoff with jitter, capped at one hour — the same shape n8n documents. */
export function backoffMs(attempt: number, baseMs = 2000, capMs = 60 * 60 * 1000): number {
  const exponent = Math.max(0, attempt - 1);
  const raw = Math.min(capMs, baseMs * Math.pow(2, exponent));
  // Deterministic jitter derived from the attempt keeps tests reproducible.
  const jitter = Math.floor(raw * 0.1 * ((attempt * 37) % 100) / 100);
  return raw + jitter;
}

function defaultActionFor(node: WorkflowNode): string {
  switch (node.kind) {
    case "action.jata_tool":
      return "frontdesk.tool.read";
    case "action.notify_owner":
      return "frontdesk.tool.write";
    case "action.front_desk_task":
      return "frontdesk.converse";
    case "action.http_request":
      return "events.emit";
    default:
      return "automation.execute";
  }
}

function this_denied(node: WorkflowNode, message: string): { code: string; message: string } {
  return { code: "FORBIDDEN", message: `${message} (node ${node.id})` };
}

async function persistStep(
  persistence: WorkflowRunPersistence,
  step: {
    runId: string;
    businessId: string;
    node: WorkflowNode;
    sequence: number;
    attempt: number;
    status: string;
    input: Record<string, unknown> | null;
    output: Record<string, unknown> | null;
    error: { code: string; message: string } | null;
    durationMs: number | null;
  },
): Promise<void> {
  await persistence.recordStep({
    runId: step.runId,
    businessId: step.businessId,
    nodeId: step.node.id,
    nodeType: step.node.kind,
    sequence: step.sequence,
    status: step.status,
    attempt: step.attempt,
    input: step.input,
    output: step.output,
    error: step.error,
    durationMs: step.durationMs,
  });
}

/** Re-export for call sites that need the trigger predicate without importing the model. */
export { isTriggerNode, nodeHasBranches };
export type { WorkflowDefinition, WorkflowNode };
export { sleep };
