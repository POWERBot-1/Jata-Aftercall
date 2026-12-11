/**
 * Automation Engine — workflow document model, validation and templates.
 *
 * Proves the n8n-derived model is a from-scratch, closed, tenant-safe implementation: it
 * validates structure, refuses cycles and unreachable graphs, refuses unknown node kinds,
 * and every shipped template is executable.
 */
import { describe, expect, it } from "vitest";
import {
  effectiveMaxSteps,
  isTriggerNode,
  nodeHasBranches,
  nodeRequiresAuthorization,
  summariseWorkflow,
  validateWorkflowDefinition,
  WORKFLOW_MAX_STEPS_CEILING,
  workflowRunIdempotencyKey,
  type WorkflowDefinition,
} from "@/lib/automation/workflow";
import { NODE_CATALOGUE, nodeCatalogueEntry, automatableToolNames } from "@/lib/automation/nodeCatalogue";
import { WORKFLOW_TEMPLATES, instantiateTemplate, workflowTemplateByKey } from "@/lib/automation/templates";
import { eventTypeMatches } from "@/lib/integration/contracts";
import { AI_TOOL_REGISTRY } from "@/lib/ai/toolRegistry";

function linear(): WorkflowDefinition {
  return {
    schemaVersion: 1,
    nodes: [
      { id: "on_manual", name: "Run", kind: "trigger.manual", parameters: {} },
      { id: "set_a", name: "Set", kind: "transform.set", parameters: { values: { a: 1 } } },
      { id: "end", name: "Stop", kind: "control.stop", parameters: {} },
    ],
    connections: [
      { from: "on_manual", output: "main", to: "set_a" },
      { from: "set_a", output: "main", to: "end" },
    ],
  };
}

describe("workflow definition validation", () => {
  it("accepts a valid linear workflow and produces a deterministic order", () => {
    const result = validateWorkflowDefinition(linear());
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.order).toEqual(["on_manual", "set_a", "end"]);
    expect(result.triggerNodeId).toBe("on_manual");
  });

  it("is deterministic: the same document yields the same order every time", () => {
    const doc = linear();
    const orders = new Set<string>();
    for (let index = 0; index < 5; index += 1) {
      orders.add(validateWorkflowDefinition(structuredClone(doc)).order.join(","));
    }
    expect(orders.size).toBe(1);
  });

  it("rejects a non-object definition", () => {
    expect(validateWorkflowDefinition(null).ok).toBe(false);
    expect(validateWorkflowDefinition("workflow").ok).toBe(false);
    expect(validateWorkflowDefinition([1, 2]).ok).toBe(false);
  });

  it("rejects an unsupported schema version", () => {
    const result = validateWorkflowDefinition({ ...linear(), schemaVersion: 99 });
    expect(result.ok).toBe(false);
    expect(result.errors.some((issue) => issue.code === "SCHEMA_UNSUPPORTED")).toBe(true);
  });

  it("requires exactly one trigger", () => {
    const missing = validateWorkflowDefinition({
      schemaVersion: 1,
      nodes: [{ id: "set_a", name: "Set", kind: "transform.set", parameters: { values: {} } }],
      connections: [],
    });
    expect(missing.errors.some((issue) => issue.code === "TRIGGER_MISSING")).toBe(true);

    const doubled = validateWorkflowDefinition({
      schemaVersion: 1,
      nodes: [
        { id: "t1", name: "a", kind: "trigger.manual", parameters: {} },
        { id: "t2", name: "b", kind: "trigger.manual", parameters: {} },
      ],
      connections: [],
    });
    expect(doubled.errors.some((issue) => issue.code === "TRIGGER_DUPLICATE")).toBe(true);
  });

  it("refuses a node kind that is not in the closed catalogue", () => {
    const result = validateWorkflowDefinition({
      schemaVersion: 1,
      nodes: [
        { id: "t1", name: "a", kind: "trigger.manual", parameters: {} },
        { id: "danger", name: "code", kind: "code.execute" as never, parameters: {} },
      ],
      connections: [{ from: "t1", output: "main", to: "danger" }],
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((issue) => issue.code === "NODE_KIND_UNKNOWN")).toBe(true);
  });

  it("detects a cycle instead of looping forever", () => {
    const result = validateWorkflowDefinition({
      schemaVersion: 1,
      nodes: [
        { id: "t1", name: "a", kind: "trigger.manual", parameters: {} },
        { id: "b", name: "b", kind: "transform.set", parameters: { values: {} } },
        { id: "c", name: "c", kind: "transform.set", parameters: { values: {} } },
      ],
      connections: [
        { from: "t1", output: "main", to: "b" },
        { from: "b", output: "main", to: "c" },
        { from: "c", output: "main", to: "b" },
      ],
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((issue) => issue.code === "CYCLE_DETECTED")).toBe(true);
  });

  it("refuses an edge to a node that does not exist, and a self-edge", () => {
    const missing = validateWorkflowDefinition({
      schemaVersion: 1,
      nodes: [{ id: "t1", name: "a", kind: "trigger.manual", parameters: {} }],
      connections: [{ from: "t1", output: "main", to: "ghost" }],
    });
    expect(missing.errors.some((issue) => issue.code === "CONNECTION_TARGET_MISSING")).toBe(true);

    const self = validateWorkflowDefinition({
      schemaVersion: 1,
      nodes: [
        { id: "t1", name: "a", kind: "trigger.manual", parameters: {} },
        { id: "s1", name: "s", kind: "transform.set", parameters: { values: {} } },
      ],
      connections: [
        { from: "t1", output: "main", to: "s1" },
        { from: "s1", output: "main", to: "s1" },
      ],
    });
    expect(self.errors.some((issue) => issue.code === "CONNECTION_SELF")).toBe(true);
  });

  it("refuses true/false branches from a node that has no branches", () => {
    const result = validateWorkflowDefinition({
      schemaVersion: 1,
      nodes: [
        { id: "t1", name: "a", kind: "trigger.manual", parameters: {} },
        { id: "s1", name: "s", kind: "transform.set", parameters: { values: {} } },
      ],
      connections: [{ from: "t1", output: "true", to: "s1" }],
    });
    expect(result.errors.some((issue) => issue.code === "CONNECTION_BRANCH_INVALID")).toBe(true);
  });

  it("warns (not errors) on an unreachable node", () => {
    const result = validateWorkflowDefinition({
      schemaVersion: 1,
      nodes: [
        { id: "t1", name: "a", kind: "trigger.manual", parameters: {} },
        { id: "s1", name: "s", kind: "transform.set", parameters: { values: {} } },
        { id: "orphan", name: "o", kind: "transform.set", parameters: { values: {} } },
      ],
      connections: [{ from: "t1", output: "main", to: "s1" }],
    });
    expect(result.errors).toEqual([]);
    expect(result.warnings.some((issue) => issue.code === "NODE_UNREACHABLE" && issue.nodeId === "orphan")).toBe(true);
  });

  it("validates node parameters per kind", () => {
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ["trigger.event", {}, "PARAM_REQUIRED"],
      ["trigger.event", { eventType: "Not Dotted" }, "PARAM_INVALID"],
      ["trigger.schedule", { intervalMinutes: 2 }, "PARAM_INVALID"],
      ["condition.if", { left: "input.x" }, "PARAM_INVALID"],
      ["action.jata_tool", { integrationAction: "frontdesk.tool.read" }, "PARAM_REQUIRED"],
      ["action.http_request", { url: "http://insecure.example.com" }, "PARAM_INVALID"],
      ["action.wait", { delaySeconds: 9999 }, "PARAM_INVALID"],
    ];
    for (const [kind, parameters, expected] of cases) {
      const result = validateWorkflowDefinition({
        schemaVersion: 1,
        nodes: [
          { id: "t1", name: "a", kind: kind as never, parameters },
          { id: "end", name: "e", kind: "control.stop", parameters: {} },
        ],
        connections: [{ from: "t1", output: "main", to: "end" }],
      });
      expect(result.ok, `${kind} ${JSON.stringify(parameters)}`).toBe(false);
      expect(result.errors.some((issue) => issue.code === expected), `${kind} → ${expected}`).toBe(true);
    }
  });

  it("refuses a document above the node ceiling", () => {
    const nodes = [{ id: "t1", name: "a", kind: "trigger.manual", parameters: {} }];
    for (let index = 0; index < 70; index += 1) {
      nodes.push({ id: `n${index}`, name: `n${index}`, kind: "transform.set", parameters: { values: {} } } as never);
    }
    const result = validateWorkflowDefinition({ schemaVersion: 1, nodes, connections: [] });
    expect(result.errors.some((issue) => issue.code === "NODES_EXCEEDED")).toBe(true);
  });
});

describe("engine limits", () => {
  it("never lets a document raise the step ceiling above the platform cap", () => {
    const definition = linear();
    definition.settings = { maxSteps: 10_000 };
    expect(effectiveMaxSteps(definition)).toBe(WORKFLOW_MAX_STEPS_CEILING);
    expect(effectiveMaxSteps(definition, 1_000_000)).toBe(WORKFLOW_MAX_STEPS_CEILING);
    expect(effectiveMaxSteps(definition, 12)).toBe(12);
    expect(effectiveMaxSteps({ ...definition, settings: {} }, -5)).toBe(1);
  });

  it("classifies triggers, branches and authorizing nodes", () => {
    expect(isTriggerNode("trigger.event")).toBe(true);
    expect(isTriggerNode("action.notify_owner")).toBe(false);
    expect(nodeHasBranches("condition.if")).toBe(true);
    expect(nodeHasBranches("transform.set")).toBe(false);
    expect(nodeRequiresAuthorization("action.jata_tool")).toBe(true);
    expect(nodeRequiresAuthorization("transform.set")).toBe(false);
  });

  it("derives a stable run idempotency key", () => {
    const base = { workflowId: "wf_1", triggerKind: "EVENT", triggerEventId: "evt_1", attempt: 1 };
    expect(workflowRunIdempotencyKey(base)).toBe(workflowRunIdempotencyKey(base));
    expect(workflowRunIdempotencyKey(base)).not.toBe(workflowRunIdempotencyKey({ ...base, attempt: 2 }));
    expect(workflowRunIdempotencyKey(base)).not.toBe(workflowRunIdempotencyKey({ ...base, triggerEventId: "evt_2" }));
  });

  it("summarises a workflow for the owner UI", () => {
    const summary = summariseWorkflow(linear());
    expect(summary.nodeCount).toBe(3);
    expect(summary.connectionCount).toBe(2);
    expect(summary.triggerKind).toBe("trigger.manual");
    expect(summary.actions).toContain("transform.set");
  });
});

describe("node catalogue", () => {
  it("has an entry for every executable node kind", () => {
    const kinds = NODE_CATALOGUE.map((entry) => entry.kind).sort();
    expect(kinds).toEqual(
      [
        "action.front_desk_task",
        "action.http_request",
        "action.jata_tool",
        "action.notify_owner",
        "action.wait",
        "condition.if",
        "control.stop",
        "transform.set",
        "trigger.event",
        "trigger.manual",
        "trigger.schedule",
      ].sort(),
    );
    for (const entry of NODE_CATALOGUE) expect(nodeCatalogueEntry(entry.kind)).not.toBeNull();
  });

  it("excludes every high-risk business tool from automation", () => {
    const automatable = new Set<string>(automatableToolNames());
    const registry = AI_TOOL_REGISTRY as Record<string, { category: string }>;
    for (const tool of Object.keys(registry)) {
      const category = registry[tool].category;
      if (category === "HIGH_RISK") expect(automatable.has(tool as never)).toBe(false);
      else expect(automatable.has(tool as never)).toBe(true);
    }
  });
});

describe("workflow templates", () => {
  it("ships only templates that validate and are genuinely executable", () => {
    expect(WORKFLOW_TEMPLATES.length).toBeGreaterThanOrEqual(5);
    for (const template of WORKFLOW_TEMPLATES) {
      const validation = validateWorkflowDefinition(template.definition);
      expect(validation.errors, `${template.key}: ${JSON.stringify(validation.errors)}`).toEqual([]);
      expect(validation.ok, template.key).toBe(true);
      expect(validation.triggerNodeId, template.key).not.toBeNull();
    }
  });

  it("keeps every template free of high-risk tools and of code execution", () => {
    for (const template of WORKFLOW_TEMPLATES) {
      for (const node of template.definition.nodes) {
        if (node.kind === "action.jata_tool") {
          const tool = String(node.parameters.tool);
          const registry = AI_TOOL_REGISTRY as Record<string, { category: string } | undefined>;
          expect(registry[tool], `${template.key}/${tool}`).toBeDefined();
          expect(registry[tool]!.category, `${template.key}/${tool}`).not.toBe("HIGH_RISK");
        }
        expect(["code", "execute", "shell"].some((word) => String(node.kind).includes(word))).toBe(false);
      }
    }
  });

  it("instantiates a deep clone with a matching trigger", () => {
    const instantiated = instantiateTemplate("enquiry_to_owner");
    expect(instantiated).not.toBeNull();
    expect(instantiated!.trigger.kind).toBe("EVENT");
    expect(instantiated!.trigger.eventType).toBe("enquiry.created");
    // Mutating the instance must not touch the catalogue.
    instantiated!.definition.nodes.pop();
    expect(WORKFLOW_TEMPLATES.find((template) => template.key === "enquiry_to_owner")!.definition.nodes.length).toBeGreaterThan(1);
    expect(instantiateTemplate("does_not_exist")).toBeNull();
    expect(workflowTemplateByKey("daily_health_ping")?.listensFor).toContain("schedule");
  });
});

describe("event type matching", () => {
  it("matches exact names, prefixes and wildcards", () => {
    expect(eventTypeMatches("enquiry.created", "enquiry.created")).toBe(true);
    expect(eventTypeMatches("enquiry.created", "enquiry.created.extra")).toBe(false);
    expect(eventTypeMatches("order.*", "order.created")).toBe(true);
    expect(eventTypeMatches("order.*", "order")).toBe(true);
    expect(eventTypeMatches("order.*", "enquiry.created")).toBe(false);
    expect(eventTypeMatches("*", "anything.at.all")).toBe(true);
    expect(eventTypeMatches(null, "enquiry.created")).toBe(false);
    expect(eventTypeMatches("enquiry.created", "enquiry.CREATED")).toBe(false);
  });
});
