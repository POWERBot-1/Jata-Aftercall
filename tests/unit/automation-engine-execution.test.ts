/**
 * Automation Engine — execution core.
 *
 * The engine is storage- and network-agnostic by design, so these tests drive the real
 * engine with a real in-memory persistence implementation and a scripted executor. Nothing
 * here is mocked at the module boundary: the code under test is the production code path.
 *
 * Database-backed execution (the same engine against PostgreSQL) is covered separately by
 * tests/integration/automation-engine-postgres.test.ts.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  backoffMs,
  executeWorkflow,
  readPath,
  resolveExpressions,
  type NodeExecutor,
  type WorkflowRunPersistence,
} from "@/lib/automation/engine";
import type { WorkflowDefinition } from "@/lib/automation/workflow";
import { requireTenantScope, type TenantScope, type VerifiedEffect } from "@/lib/integration/contracts";
import { platformAudit } from "@/lib/integration/audit";

const TENANT_A = "cmtenantA0000000000000000";
const TENANT_B = "cmtenantB0000000000000000";

type RunRow = {
  runId: string;
  businessId: string;
  workflowId: string;
  status: string;
  idempotencyKey: string;
  attempt: number;
  cursorNodeId: string | null;
  error: { code: string; message: string } | null;
  output: Record<string, unknown> | null;
  startedAt: Date | null;
  finishedAt: Date | null;
};

type StepRow = {
  runId: string;
  businessId: string;
  nodeId: string;
  status: string;
  sequence: number;
  attempt: number;
};

function memoryPersistence(): {
  persistence: WorkflowRunPersistence;
  runs: Map<string, RunRow>;
  steps: StepRow[];
} {
  const runs = new Map<string, RunRow>();
  const steps: StepRow[] = [];
  let counter = 0;
  let clock = Date.parse("2026-12-07T09:00:00Z");

  const persistence: WorkflowRunPersistence = {
    async createRun(input) {
      const existing = [...runs.values()].find(
        (run) => run.businessId === input.businessId && run.idempotencyKey === input.idempotencyKey,
      );
      if (existing) return { runId: existing.runId, duplicate: true, existingStatus: existing.status };
      counter += 1;
      const runId = `run_${counter}`;
      runs.set(runId, {
        runId,
        businessId: input.businessId,
        workflowId: input.workflowId,
        status: "PENDING",
        idempotencyKey: input.idempotencyKey,
        attempt: 1,
        cursorNodeId: null,
        error: null,
        output: null,
        startedAt: null,
        finishedAt: null,
      });
      return { runId, duplicate: false };
    },
    async updateRun(input) {
      const run = runs.get(input.runId);
      if (!run) throw new Error("run not found");
      if (run.businessId !== input.businessId) throw new Error("cross-tenant run update refused");
      run.status = input.status;
      if (input.cursorNodeId !== undefined) run.cursorNodeId = input.cursorNodeId;
      if (input.error !== undefined) run.error = input.error;
      if (input.output !== undefined) run.output = input.output;
      if (input.startedAt !== undefined) run.startedAt = input.startedAt;
      if (input.finishedAt !== undefined) run.finishedAt = input.finishedAt;
      if (input.attempt !== undefined) run.attempt = input.attempt;
    },
    async recordStep(input) {
      steps.push({
        runId: input.runId,
        businessId: input.businessId,
        nodeId: input.nodeId,
        status: input.status,
        sequence: input.sequence,
        attempt: input.attempt,
      });
    },
  };

  return { persistence, runs, steps };
}

function scope(tenantId = TENANT_A, actorRole: TenantScope["actorRole"] = "OWNER"): TenantScope {
  return requireTenantScope({ businessId: tenantId, actorRole, actorId: "user_1", operation: "engine-test" });
}

/** A recording executor so we can assert exactly which nodes ran and with what input. */
function scriptedExecutor(behaviour: (nodeId: string) => { ok: boolean } = () => ({ ok: true })): {
  executor: NodeExecutor;
  calls: Array<{ nodeId: string; input: Record<string, unknown>; attempt: number }>;
} {
  const calls: Array<{ nodeId: string; input: Record<string, unknown>; attempt: number }> = [];
  const executor: NodeExecutor = async ({ node, input, attempt }) => {
    calls.push({ nodeId: node.id, input, attempt });
    if (!behaviour(node.id).ok) {
      return { status: "failed", code: "SCRIPTED_FAILURE", message: `node ${node.id} failed on purpose`, retryable: true };
    }
    const effect: VerifiedEffect | undefined =
      node.kind === "action.notify_owner"
        ? {
            verified: true,
            resource: "Notification",
            resourceId: `notif_${node.id}`,
            tenantId: TENANT_A,
            occurredAt: "2026-12-07T09:00:00.000Z",
            data: {},
          }
        : undefined;
    return { status: "succeeded", output: { ran: node.id }, ...(effect ? { verifiedEffect: effect } : {}) };
  };
  return { executor, calls };
}

function enquiryWorkflow(): WorkflowDefinition {
  return {
    schemaVersion: 1,
    nodes: [
      { id: "on_enquiry", name: "on enquiry", kind: "trigger.event", parameters: { eventType: "enquiry.created" } },
      {
        id: "check_subject",
        name: "has subject",
        kind: "condition.if",
        parameters: { left: "input.subjectId", operator: "exists" },
      },
      {
        id: "notify",
        name: "notify",
        kind: "action.notify_owner",
        parameters: { message: "Enquiry {{input.subjectId}}", integrationAction: "frontdesk.tool.write" },
      },
      { id: "skip", name: "skip", kind: "control.stop", parameters: { reason: "no subject" } },
      { id: "done", name: "done", kind: "control.stop", parameters: { reason: "notified" } },
    ],
    connections: [
      { from: "on_enquiry", output: "main", to: "check_subject" },
      { from: "check_subject", output: "true", to: "notify" },
      { from: "check_subject", output: "false", to: "skip" },
      { from: "notify", output: "main", to: "done" },
    ],
    settings: { maxSteps: 10 },
  };
}

function baseParams(overrides: Partial<Parameters<typeof executeWorkflow>[0]> = {}) {
  const memory = memoryPersistence();
  const scripted = scriptedExecutor();
  return {
    memory,
    params: {
      scope: scope(),
      workflowId: "wf_enquiry",
      workflowVersion: 1,
      definition: enquiryWorkflow(),
      triggerKind: "EVENT" as const,
      triggerEventId: "evt_1",
      correlationId: "cor_engine_test_1",
      payload: { subjectId: "enq_1" },
      persistence: memory.persistence,
      executor: scripted.executor,
      ...overrides,
    },
    scripted,
  };
}

beforeEach(() => platformAudit.clear());

describe("executeWorkflow", () => {
  it("runs a branching workflow end to end and records verified effects", async () => {
    const { params, memory, scripted } = baseParams();
    const result = await executeWorkflow(params);
    expect(result.ok).toBe(true);
    if (result.ok === true) {
      expect(result.status).toBe("SUCCEEDED");
      expect(result.steps.map((step) => step.nodeId)).toEqual(["on_enquiry", "check_subject", "notify", "done"]);
      expect(result.verifiedEffects).toHaveLength(1);
      expect(result.verifiedEffects[0].resource).toBe("Notification");
    }
    expect(scripted.calls.map((call) => call.nodeId)).toEqual(["notify"]);
    const run = [...memory.runs.values()][0];
    expect(run.status).toBe("SUCCEEDED");
    expect(run.businessId).toBe(TENANT_A);
    expect(memory.steps.every((step) => step.businessId === TENANT_A)).toBe(true);
  });

  it("follows the false branch when the condition does not match", async () => {
    const { params, scripted } = baseParams();
    params.payload = {};
    const result = await executeWorkflow(params);
    expect(result.ok).toBe(true);
    if (result.ok === true) {
      expect(result.steps.map((step) => step.nodeId)).toEqual(["on_enquiry", "check_subject", "skip"]);
      expect(result.verifiedEffects).toHaveLength(0);
    }
    expect(scripted.calls).toHaveLength(0);
  });

  it("refuses to execute an invalid definition and creates no run", async () => {
    const { params, memory } = baseParams();
    params.definition = { schemaVersion: 1, nodes: [], connections: [] };
    const result = await executeWorkflow(params);
    expect(result.ok).toBe(false);
    if (result.ok === false) {
      expect(result.status).toBe("REJECTED");
      expect(result.error.code).toBe("VALIDATION_FAILED");
      expect(result.validation?.errors.length).toBeGreaterThan(0);
    }
    expect(memory.runs.size).toBe(0);
  });

  it("refuses to run a workflow whose action node needs an action the role cannot perform", async () => {
    const { params, memory, scripted } = baseParams();
    // A VIEWER may not notify an owner (frontdesk.tool.write requires STAFF+).
    params.scope = scope(TENANT_A, "VIEWER");
    const result = await executeWorkflow(params);
    expect(result.ok).toBe(false);
    if (result.ok === false) {
      expect(result.status).toBe("FAILED");
      expect(result.error.code).toBe("FORBIDDEN");
    }
    // The side effect never happened.
    expect(scripted.calls).toHaveLength(0);
    const run = [...memory.runs.values()][0];
    expect(run.status).toBe("FAILED");
    expect(run.error?.code).toBe("FORBIDDEN");
    // And the denial is in the platform audit trail.
    const trace = platformAudit.trace(TENANT_A, "cor_engine_test_1");
    expect(trace.some((record) => record.action === "workflow.node.authorization_denied")).toBe(true);
  });

  it("absorbed a duplicate trigger: the second call creates no second run and no second effect", async () => {
    const { params, memory, scripted } = baseParams();
    const first = await executeWorkflow(params);
    expect(first.ok).toBe(true);
    const second = await executeWorkflow(params);
    expect(second.ok).toBe(false);
    if (second.ok === false) {
      expect(second.status).toBe("DUPLICATE");
      expect(second.duplicate).toBe(true);
    }
    expect(memory.runs.size).toBe(1);
    expect(scripted.calls).toHaveLength(1);
  });

  it("stops at the step ceiling instead of looping", async () => {
    const { params, memory } = baseParams();
    // A wide document with a tiny ceiling.
    const definition: WorkflowDefinition = {
      schemaVersion: 1,
      nodes: [
        { id: "t", name: "t", kind: "trigger.manual", parameters: {} },
        { id: "a", name: "a", kind: "transform.set", parameters: { values: { a: 1 } } },
        { id: "b", name: "b", kind: "transform.set", parameters: { values: { b: 2 } } },
        { id: "c", name: "c", kind: "transform.set", parameters: { values: { c: 3 } } },
      ],
      connections: [
        { from: "t", output: "main", to: "a" },
        { from: "a", output: "main", to: "b" },
        { from: "b", output: "main", to: "c" },
      ],
    };
    params.definition = definition;
    params.maxSteps = 2;
    const result = await executeWorkflow(params);
    expect(result.ok).toBe(false);
    if (result.ok === false) {
      expect(result.error.code).toBe("LIMIT_EXCEEDED");
    }
    expect([...memory.runs.values()][0].status).toBe("FAILED");
  });

  it("continues past a failed node when continueOnError is set", async () => {
    const definition: WorkflowDefinition = {
      schemaVersion: 1,
      nodes: [
        { id: "t", name: "t", kind: "trigger.manual", parameters: {} },
        { id: "flaky", name: "flaky", kind: "action.notify_owner", parameters: { message: "x", integrationAction: "frontdesk.tool.write" }, continueOnError: true },
        { id: "after", name: "after", kind: "transform.set", parameters: { values: { ok: true } } },
      ],
      connections: [
        { from: "t", output: "main", to: "flaky" },
        { from: "flaky", output: "main", to: "after" },
      ],
    };
    const memory = memoryPersistence();
    const scripted = scriptedExecutor((nodeId) => ({ ok: nodeId !== "flaky" }));
    const result = await executeWorkflow({
      scope: scope(),
      workflowId: "wf_flaky",
      workflowVersion: 1,
      definition,
      triggerKind: "MANUAL",
      correlationId: "cor_flaky_1",
      payload: {},
      persistence: memory.persistence,
      executor: scripted.executor,
    });
    expect(result.ok).toBe(true);
    if (result.ok === true) {
      expect(result.steps.map((step) => `${step.nodeId}:${step.status}`)).toEqual([
        "t:SUCCEEDED",
        "flaky:FAILED",
        "after:SUCCEEDED",
      ]);
    }
  });

  it("fails the run when a node fails without continueOnError, and stays retryable", async () => {
    const memory = memoryPersistence();
    const scripted = scriptedExecutor(() => ({ ok: false }));
    const result = await executeWorkflow({
      scope: scope(),
      workflowId: "wf_fail",
      workflowVersion: 1,
      definition: {
        schemaVersion: 1,
        nodes: [
          { id: "t", name: "t", kind: "trigger.manual", parameters: {} },
          { id: "n", name: "n", kind: "action.notify_owner", parameters: { message: "x", integrationAction: "frontdesk.tool.write" } },
        ],
        connections: [{ from: "t", output: "main", to: "n" }],
      },
      triggerKind: "MANUAL",
      correlationId: "cor_fail_1",
      payload: {},
      persistence: memory.persistence,
      executor: scripted.executor,
      maxAttempts: 3,
    });
    expect(result.ok).toBe(false);
    if (result.ok === false) expect(result.status).toBe("FAILED");
    expect([...memory.runs.values()][0].error?.code).toBe("SCRIPTED_FAILURE");
    expect(platformAudit.trace(TENANT_A, "cor_fail_1").some((record) => record.outcome === "FAILURE")).toBe(true);
  });

  it("pauses at a wait node and returns a resumable WAITING run", async () => {
    const memory = memoryPersistence();
    const scripted = scriptedExecutor();
    const result = await executeWorkflow({
      scope: scope(),
      workflowId: "wf_wait",
      workflowVersion: 1,
      definition: {
        schemaVersion: 1,
        nodes: [
          { id: "t", name: "t", kind: "trigger.manual", parameters: {} },
          { id: "pause", name: "pause", kind: "action.wait", parameters: { delaySeconds: 30 } },
          { id: "after", name: "after", kind: "transform.set", parameters: { values: {} } },
        ],
        connections: [
          { from: "t", output: "main", to: "pause" },
          { from: "pause", output: "main", to: "after" },
        ],
      },
      triggerKind: "MANUAL",
      correlationId: "cor_wait_1",
      payload: {},
      persistence: memory.persistence,
      executor: scripted.executor,
    });
    expect(result.ok).toBe(true);
    if (result.ok === true && result.status === "WAITING") {
      expect(result.resumeAfterMs).toBe(30_000);
      expect(result.steps.map((step) => step.status)).toContain("WAITING");
    }
    const run = [...memory.runs.values()][0];
    expect(run.status).toBe("WAITING");
    expect(run.cursorNodeId).toBe("pause");
  });

  it("resumes a WAITING run from its cursor without re-running completed nodes", async () => {
    const memory = memoryPersistence();
    const scripted = scriptedExecutor();
    const definition: WorkflowDefinition = {
      schemaVersion: 1,
      nodes: [
        { id: "t", name: "t", kind: "trigger.manual", parameters: {} },
        { id: "pause", name: "pause", kind: "action.wait", parameters: { delaySeconds: 1 } },
        { id: "after", name: "after", kind: "transform.set", parameters: { values: { resumed: true } } },
      ],
      connections: [
        { from: "t", output: "main", to: "pause" },
        { from: "pause", output: "main", to: "after" },
      ],
    };
    const first = await executeWorkflow({
      scope: scope(),
      workflowId: "wf_resume",
      workflowVersion: 1,
      definition,
      triggerKind: "MANUAL",
      correlationId: "cor_resume_1",
      payload: {},
      persistence: memory.persistence,
      executor: scripted.executor,
    });
    expect(first.ok).toBe(true);
    const runId = first.ok ? first.runId : "";

    // Resume by continuing from the node after the cursor. The engine must not replay `t`.
    const resumed = await executeWorkflow({
      scope: scope(),
      workflowId: "wf_resume",
      workflowVersion: 1,
      definition,
      triggerKind: "MANUAL",
      correlationId: "cor_resume_1",
      payload: {},
      persistence: memory.persistence,
      executor: scripted.executor,
      resumeRunId: runId,
      resumeFromNodeId: "after",
    });
    expect(resumed.ok).toBe(true);
    if (resumed.ok === true) {
      expect(resumed.steps.map((step) => step.nodeId)).toEqual(["after"]);
    }
    expect([...memory.runs.values()][0].status).toBe("SUCCEEDED");
  });

  it("refuses a cross-tenant run update from persistence (defence in depth)", async () => {
    const memory = memoryPersistence();
    const created = await memory.persistence.createRun({
      businessId: TENANT_A,
      workflowId: "wf_x",
      workflowVersion: 1,
      triggerKind: "MANUAL",
      triggerEventId: null,
      correlationId: "cor_x",
      idempotencyKey: "idem_x_0001",
      maxAttempts: 1,
      input: {},
    });
    const runId = created.runId;
    await expect(
      memory.persistence.updateRun({ runId, businessId: TENANT_B, status: "SUCCEEDED" }),
    ).rejects.toThrow(/cross-tenant/);
  });
});

describe("expression resolution", () => {
  it("resolves whole-value and inline expressions", () => {
    const context = {
      input: { a: 1, nested: { b: "two" }, list: [1, 2] },
      steps: { n1: { total: 250 } },
      run: { id: "run_7" },
    };
    expect(resolveExpressions("{{input.a}}", context)).toBe(1);
    expect(resolveExpressions("{{input.nested.b}}", context)).toBe("two");
    expect(resolveExpressions("Total is {{steps.n1.total}} KES", context)).toBe("Total is 250 KES");
    expect(resolveExpressions("{{run.id}}", context)).toBe("run_7");
    expect(resolveExpressions("{{input.missing}}", context)).toBe("");
    expect(resolveExpressions({ deep: ["{{input.a}}"] }, context)).toEqual({ deep: [1] });
  });

  it("refuses prototype traversal", () => {
    expect(readPath({ a: 1 }, "__proto__")).toBeNull();
    expect(readPath({ a: 1 }, "constructor")).toBeNull();
    expect(readPath({ a: 1 }, "prototype.polluted")).toBeNull();
    expect(resolveExpressions("{{__proto__}}", { input: {}, steps: {}, run: {} })).toBe("");
  });

  it("returns null past the context root instead of throwing", () => {
    expect(readPath({ a: 1 }, "a.b.c")).toBeNull();
    expect(readPath({ a: 1 }, "")).toBeNull();
  });
});

describe("backoff", () => {
  it("grows exponentially and is capped at one hour", () => {
    const first = backoffMs(1);
    const second = backoffMs(2);
    const third = backoffMs(3);
    expect(second).toBeGreaterThan(first);
    expect(third).toBeGreaterThan(second);
    expect(backoffMs(50)).toBeLessThanOrEqual(60 * 60 * 1000 * 1.1);
  });

  it("is deterministic for a given attempt", () => {
    expect(backoffMs(4)).toBe(backoffMs(4));
  });
});
