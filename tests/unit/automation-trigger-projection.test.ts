/**
 * Trigger projection — the pure planning half.
 *
 * These cases exist because the projection decides two things that must never disagree: which
 * trigger rows a workflow gets, and whether that workflow is allowed to call itself active. When
 * those two disagree you get the original defect 11 again — a workflow that reads "Running" and
 * cannot fire — so the decision is a pure function of the definition, testable without a database.
 *
 * Every trigger kind is covered independently: event, schedule and manual, plus the kinds the
 * engine does not support. A kind that silently projects to nothing is treated here as a bug,
 * because that is exactly how the original defect hid.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  planTriggerProjection,
  describeRefusals,
  describeWorkflowReadiness,
  WORKFLOW_STATUS,
  PROJECTABLE_TRIGGER_KINDS,
  CLAIMABLE_STATUSES,
} from "@/lib/automation/triggerProjection";
import type { WorkflowDefinition } from "@/lib/automation/workflow";

function definition(nodes: Array<{ id: string; kind: string; parameters?: Record<string, unknown> }>): WorkflowDefinition {
  return {
    schemaVersion: 1,
    name: "Projection under test",
    nodes: nodes.map((n) => ({ id: n.id, kind: n.kind, name: n.id, parameters: n.parameters ?? {} })),
    connections: [],
  } as unknown as WorkflowDefinition;
}

describe("planTriggerProjection — every trigger kind independently", () => {
  it("projects an event trigger to one EVENT row carrying its eventType", () => {
    const plan = planTriggerProjection(
      definition([
        { id: "t", kind: "trigger.event", parameters: { eventType: "enquiry.created" } },
        { id: "a", kind: "action.notify" },
      ]),
      true,
    );
    expect(plan.refused).toEqual([]);
    expect(plan.rows).toEqual([{ kind: "EVENT", eventType: "enquiry.created", intervalMinutes: null, isEnabled: true }]);
  });

  it("projects a schedule trigger to one SCHEDULE row carrying its interval", () => {
    const plan = planTriggerProjection(
      definition([{ id: "t", kind: "trigger.schedule", parameters: { intervalMinutes: 15 } }]),
      false,
    );
    expect(plan.refused).toEqual([]);
    expect(plan.rows).toEqual([{ kind: "SCHEDULE", eventType: null, intervalMinutes: 15, isEnabled: false }]);
  });

  it("projects a manual trigger to nothing, and that is a success not a skip", () => {
    const plan = planTriggerProjection(definition([{ id: "t", kind: "trigger.manual", parameters: {} }]), true);
    expect(plan.refused).toEqual([]);
    expect(plan.rows).toEqual([]);
  });

  it("carries the workflow's enabled flag onto every row it writes", () => {
    const off = planTriggerProjection(definition([{ id: "t", kind: "trigger.event", parameters: { eventType: "order.created" } }]), false);
    const on = planTriggerProjection(definition([{ id: "t", kind: "trigger.event", parameters: { eventType: "order.created" } }]), true);
    expect(off.rows.every((r) => r.isEnabled === false)).toBe(true);
    expect(on.rows.every((r) => r.isEnabled === true)).toBe(true);
  });

  it("covers exactly the kinds that become rows, so a new kind cannot be added unnoticed", () => {
    expect([...PROJECTABLE_TRIGGER_KINDS].sort()).toEqual(["EVENT", "SCHEDULE"]);
  });
});

describe("planTriggerProjection — refusals, never silent skips", () => {
  it("refuses an event trigger with no eventType instead of dropping it", () => {
    const plan = planTriggerProjection(definition([{ id: "t1", kind: "trigger.event", parameters: {} }]), true);
    expect(plan.rows).toEqual([]);
    expect(plan.refused).toHaveLength(1);
    expect(plan.refused[0]).toMatchObject({ nodeId: "t1", kind: "trigger.event" });
    expect(plan.refused[0].reason).toMatch(/eventType/);
  });

  it("refuses an event trigger whose eventType is only whitespace", () => {
    const plan = planTriggerProjection(definition([{ id: "t1", kind: "trigger.event", parameters: { eventType: "   " } }]), true);
    expect(plan.refused).toHaveLength(1);
  });

  it.each([0, 4, 1441, 5.5, Number.NaN])("refuses a schedule interval of %s", (intervalMinutes) => {
    const plan = planTriggerProjection(
      definition([{ id: "t1", kind: "trigger.schedule", parameters: { intervalMinutes } }]),
      true,
    );
    expect(plan.refused).toHaveLength(1);
    expect(plan.refused[0].reason).toMatch(/intervalMinutes/);
  });

  it.each([5, 60, 1440])("accepts a schedule interval of %s", (intervalMinutes) => {
    const plan = planTriggerProjection(
      definition([{ id: "t1", kind: "trigger.schedule", parameters: { intervalMinutes } }]),
      true,
    );
    expect(plan.refused).toEqual([]);
    expect(plan.rows).toHaveLength(1);
  });

  it("refuses an unsupported trigger kind rather than ignoring it", () => {
    const plan = planTriggerProjection(definition([{ id: "t1", kind: "trigger.webhook", parameters: {} }]), true);
    expect(plan.rows).toEqual([]);
    expect(plan.refused).toHaveLength(1);
    expect(plan.refused[0].reason).toMatch(/unsupported trigger kind/);
  });

  it("refuses two event triggers for the same eventType, because one row cannot mean two things", () => {
    const plan = planTriggerProjection(
      definition([
        { id: "t1", kind: "trigger.event", parameters: { eventType: "enquiry.created" } },
        { id: "t2", kind: "trigger.event", parameters: { eventType: "enquiry.created" } },
      ]),
      true,
    );
    expect(plan.rows).toHaveLength(1);
    expect(plan.refused).toHaveLength(1);
    expect(plan.refused[0].reason).toMatch(/duplicate/);
  });

  it("reports every refusal, not just the first, so one save tells the owner everything wrong", () => {
    const plan = planTriggerProjection(
      definition([
        { id: "t1", kind: "trigger.event", parameters: {} },
        { id: "t2", kind: "trigger.schedule", parameters: { intervalMinutes: 2 } },
      ]),
      true,
    );
    expect(plan.refused.map((r) => r.nodeId)).toEqual(["t1", "t2"]);
  });

  it("treats a nil-or-malformed definition as unprojectable rather than crashing", () => {
    expect(planTriggerProjection({} as WorkflowDefinition, true)).toEqual({ rows: [], refused: [] });
    expect(planTriggerProjection(null as unknown as WorkflowDefinition, true)).toEqual({ rows: [], refused: [] });
  });
});

describe("describeRefusals — the sentence an owner reads", () => {
  it("names each offending step and says nothing was changed", () => {
    const message = describeRefusals([{ nodeId: "t1", kind: "trigger.event", reason: "an event trigger needs an eventType" }]);
    expect(message).toContain("t1");
    expect(message).toContain("trigger.event");
    expect(message).toContain("an event trigger needs an eventType");
    expect(message).toContain("Nothing was changed");
  });

  it("pluralises without becoming unreadable", () => {
    const one = describeRefusals([{ nodeId: "a", kind: "trigger.event", reason: "x" }]);
    const two = describeRefusals([{ nodeId: "a", kind: "trigger.event", reason: "x" }, { nodeId: "b", kind: "trigger.schedule", reason: "y" }]);
    expect(one).toContain("1 trigger cannot");
    expect(two).toContain("2 triggers cannot");
  });
});

describe("describeWorkflowReadiness — status cannot claim to run when it cannot", () => {
  it("calls an ACTIVE and enabled workflow Running and operational", () => {
    expect(describeWorkflowReadiness({ status: WORKFLOW_STATUS.ACTIVE, isEnabled: true })).toMatchObject({
      label: "Running",
      operational: true,
    });
  });

  it("calls a BLOCKED workflow Blocked and NOT operational, even though it is switched on", () => {
    const readiness = describeWorkflowReadiness({ status: WORKFLOW_STATUS.BLOCKED, isEnabled: true });
    expect(readiness.label).toBe("Blocked");
    expect(readiness.operational).toBe(false);
    expect(readiness.tone).toBe("bad");
    expect(readiness.detail).toMatch(/will not fire/);
  });

  it("never calls a workflow Running when it is enabled but not ACTIVE", () => {
    for (const status of [WORKFLOW_STATUS.DRAFT, WORKFLOW_STATUS.BLOCKED, WORKFLOW_STATUS.ARCHIVED, "SOMETHING_NEW"]) {
      expect(describeWorkflowReadiness({ status, isEnabled: true }).label).not.toBe("Running");
    }
  });

  it("reports an archived workflow as archived, not as a draft", () => {
    expect(describeWorkflowReadiness({ status: WORKFLOW_STATUS.ARCHIVED, isEnabled: false }).label).toBe("Archived");
  });

  it("agrees with the dispatcher: only ACTIVE and enabled is operational", () => {
    // The dispatcher filters on `workflow.isEnabled && workflow.status === "ACTIVE"`.
    // This asserts the UI uses the same conjunction, so the badge and the queue cannot disagree.
    for (const status of [WORKFLOW_STATUS.DRAFT, WORKFLOW_STATUS.ACTIVE, WORKFLOW_STATUS.BLOCKED, WORKFLOW_STATUS.ARCHIVED]) {
      for (const isEnabled of [true, false]) {
        const dispatcherWouldFire = isEnabled && status === "ACTIVE";
        expect(describeWorkflowReadiness({ status, isEnabled }).operational).toBe(dispatcherWouldFire);
      }
    }
  });

  it("constructs the CAS claim SQL strictly from static constants with positional bindings (no template interpolation)", () => {
    const source = readFileSync(path.resolve(process.cwd(), "lib/automation/triggerProjection.ts"), "utf8");
    expect(CLAIMABLE_STATUSES).toHaveLength(4);
    expect(source).toContain("const CLAIM_SQL_STATUS_ONLY =");
    expect(source).toContain("const CLAIM_SQL_WITH_VERSION =");
    expect(source).toContain("AND status IN ($4, $5, $6, $7)");
    expect(source).toContain('AND "version" = $8');
    expect(source).not.toMatch(/\$executeRawUnsafe\(\s*`[^`]*\$\{/);
  });
});
