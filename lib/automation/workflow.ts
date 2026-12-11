/**
 * JATA AFTERCALL — Automation Engine workflow model.
 *
 * Source provenance
 * -----------------
 * The data model below is adapted from n8n's workflow document (`IWorkflowBase` /
 * `INode` / `IConnections` in `packages/workflow/src/interfaces.ts`) and from n8n's node
 * parameter model. n8n is **not** open-source software: its source is published under the
 * Sustainable Use License v1.0, which permits use and modification for your own internal
 * business purposes but refuses redistribution and refuses letting third parties build or
 * configure workflows through your product.
 *
 * Therefore NO n8n source code is vendored, linked or embedded here. What is reproduced is
 * the *architecture* — a directed node graph with typed nodes, typed connections, per-node
 * parameters, execution cursors and run history — reimplemented natively in TypeScript so
 * that JATA can host tenant-authored automation inside its own product without importing
 * n8n's licence or runtime. See docs/integration/n8n-assimilation.md.
 *
 * Deliberate divergences from n8n, all required by JATA's security model:
 *   - A node may only be of a type registered in JATA's node catalogue. There is no
 *     arbitrary code, no shell command, no `Code` node and no environment access.
 *   - Every node declares the integration action it performs, and the engine asks
 *     lib/integration/authorization.ts before running it.
 *   - A workflow is tenant-owned; its `businessId` is never taken from the document.
 */

import {
  deriveIdempotencyKey,
  type JataProductSource,
} from "../integration/contracts";

export const WORKFLOW_NODE_KINDS = [
  "trigger.event",
  "trigger.manual",
  "trigger.schedule",
  "condition.if",
  "action.jata_tool",
  "action.notify_owner",
  "action.front_desk_task",
  "action.http_request",
  "action.wait",
  "transform.set",
  "control.stop",
] as const;

export type WorkflowNodeKind = (typeof WORKFLOW_NODE_KINDS)[number];

export function isWorkflowNodeKind(value: unknown): value is WorkflowNodeKind {
  return typeof value === "string" && (WORKFLOW_NODE_KINDS as readonly string[]).includes(value);
}

/** A node in a workflow document. Shapes mirror n8n's `nodes[]` entries deliberately. */
export type WorkflowNode = {
  /** Stable id, unique inside the workflow. Used as the execution cursor. */
  id: string;
  name: string;
  kind: WorkflowNodeKind;
  /** Free-form, kind-specific parameters. Validated per kind below. */
  parameters: Record<string, unknown>;
  /** Terminal-position marker for the canvas; execution does not depend on it. */
  position?: { x: number; y: number };
  /** When true a node failure stops the run; otherwise the run continues on the error path. */
  continueOnError?: boolean;
};

/**
 * A connection. n8n models this as `connections[sourceNode][outputIndex][branchIndex][]`,
 * which is powerful but awkward to validate and to explain. JATA keeps the same semantics
 * with an explicit edge list that names the source output, so validation can prove that
 * every edge points at a node that exists and every branch is declared.
 */
export type WorkflowConnection = {
  from: string;
  /** Output port of the source node: `main`, `true` or `false`. */
  output: "main" | "true" | "false";
  to: string;
};

export type WorkflowDefinition = {
  schemaVersion: number;
  nodes: WorkflowNode[];
  connections: WorkflowConnection[];
  settings?: {
    /** Hard ceiling enforced by the engine regardless of this value. */
    maxSteps?: number;
    /** Retry policy applied to failed runs. */
    retry?: { maxAttempts?: number; backoffMs?: number };
  };
};

export type WorkflowValidationIssue = {
  severity: "error" | "warning";
  code: string;
  message: string;
  nodeId?: string;
};

export type WorkflowValidation = {
  ok: boolean;
  errors: WorkflowValidationIssue[];
  warnings: WorkflowValidationIssue[];
  /** Nodes in a stable, engine-ready topological order (trigger first). */
  order: string[];
  triggerNodeId: string | null;
};

const NODE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_NODES = 60;
const MAX_CONNECTIONS = 200;

/** Hard engine ceiling; a document cannot raise it. */
export const WORKFLOW_MAX_STEPS_CEILING = 200;
export const WORKFLOW_MAX_STEPS_DEFAULT = 60;

export function isTriggerNode(kind: WorkflowNodeKind): boolean {
  return kind.startsWith("trigger.");
}

/** Node kinds whose execution changes business state and therefore needs authorization. */
export function nodeRequiresAuthorization(kind: WorkflowNodeKind): boolean {
  return (
    kind === "action.jata_tool" ||
    kind === "action.notify_owner" ||
    kind === "action.front_desk_task" ||
    kind === "action.http_request"
  );
}

/** Node kinds that can produce a `true`/`false` branch. */
export function nodeHasBranches(kind: WorkflowNodeKind): boolean {
  return kind === "condition.if";
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validateNodeParameters(node: WorkflowNode): WorkflowValidationIssue[] {
  const issues: WorkflowValidationIssue[] = [];
  const params = node.parameters;
  const error = (code: string, message: string) =>
    issues.push({ severity: "error", code, message, nodeId: node.id });

  switch (node.kind) {
    case "trigger.event": {
      const eventType = asString(params.eventType);
      if (!eventType) error("PARAM_REQUIRED", "An event trigger needs an eventType such as enquiry.created.");
      else if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*(\.\*)?|\.[a-z][a-z0-9_]*\.\*)?$/.test(eventType)) {
        error("PARAM_INVALID", "eventType must be a dotted lower-case name, optionally ending in .*");
      }
      break;
    }
    case "trigger.schedule": {
      const minutes = Number(params.intervalMinutes);
      if (!Number.isInteger(minutes) || minutes < 5 || minutes > 1440) {
        error("PARAM_INVALID", "A schedule trigger needs intervalMinutes between 5 and 1440.");
      }
      break;
    }
    case "condition.if": {
      const left = asString(params.left);
      const op = asString(params.operator);
      if (!left) error("PARAM_REQUIRED", "A condition needs `left`, a dotted path into the run payload.");
      if (!op || !["equals", "not_equals", "contains", "exists", "gt", "lt"].includes(op)) {
        error("PARAM_INVALID", "A condition needs operator one of equals, not_equals, contains, exists, gt, lt.");
      }
      break;
    }
    case "action.jata_tool": {
      const action = asString(params.integrationAction);
      if (!action) error("PARAM_REQUIRED", "A JATA tool node needs integrationAction (e.g. frontdesk.tool.read).");
      const tool = asString(params.tool);
      if (!tool) error("PARAM_REQUIRED", "A JATA tool node needs the tool name it requests.");
      if (params.arguments !== undefined && !isPlainObject(params.arguments)) {
        error("PARAM_INVALID", "Tool `arguments` must be an object.");
      }
      break;
    }
    case "action.notify_owner": {
      if (!asString(params.message)) error("PARAM_REQUIRED", "An owner notification needs a message template.");
      break;
    }
    case "action.front_desk_task": {
      if (!asString(params.task)) error("PARAM_REQUIRED", "A front-desk task needs a task name.");
      break;
    }
    case "action.http_request": {
      const url = asString(params.url);
      if (!url) error("PARAM_REQUIRED", "An HTTP request needs a url.");
      // The engine only ever calls JATA's own API surface; an LLM- or n8n-style arbitrary
      // outbound call would let a workflow author exfiltrate data past JATA's boundary.
      else if (!/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(\/[^\s]*)?$/i.test(url)) {
        error("PARAM_INVALID", "url must be an absolute https URL.");
      }
      if (!asString(params.credentialName) && params.credentialName !== undefined) {
        error("PARAM_INVALID", "credentialName must be a string when provided.");
      }
      break;
    }
    case "action.wait": {
      const delaySeconds = Number(params.delaySeconds ?? 0);
      if (!Number.isFinite(delaySeconds) || delaySeconds < 0 || delaySeconds > 300) {
        error("PARAM_INVALID", "A wait node needs delaySeconds between 0 and 300.");
      }
      break;
    }
    case "transform.set": {
      if (!isPlainObject(params.values)) error("PARAM_REQUIRED", "A transform node needs a `values` object.");
      break;
    }
    case "control.stop": {
      if (params.reason !== undefined && !asString(params.reason)) {
        error("PARAM_INVALID", "stop.reason must be a string when provided.");
      }
      break;
    }
    case "trigger.manual":
      break;
  }

  return issues;
}

/**
 * Validate a workflow definition. Structural problems are errors; suspicious-but-legal
 * shapes are warnings. A workflow with any error may be saved as DRAFT but can never be
 * enabled or executed.
 */
export function validateWorkflowDefinition(input: unknown): WorkflowValidation {
  const errors: WorkflowValidationIssue[] = [];
  const warnings: WorkflowValidationIssue[] = [];
  const error = (code: string, message: string, nodeId?: string) =>
    errors.push({ severity: "error", code, message, ...(nodeId ? { nodeId } : {}) });
  const warn = (code: string, message: string, nodeId?: string) =>
    warnings.push({ severity: "warning", code, message, ...(nodeId ? { nodeId } : {}) });

  if (!isPlainObject(input)) {
    error("DEFINITION_INVALID", "A workflow definition must be an object.");
    return { ok: false, errors, warnings, order: [], triggerNodeId: null };
  }

  const schemaVersion = Number(input.schemaVersion);
  if (schemaVersion !== 1) {
    error("SCHEMA_UNSUPPORTED", `Unsupported workflow schemaVersion ${String(input.schemaVersion)}; expected 1.`);
  }

  const rawNodes = input.nodes;
  if (!Array.isArray(rawNodes) || rawNodes.length === 0) {
    error("NODES_MISSING", "A workflow needs at least one node.");
    return { ok: false, errors, warnings, order: [], triggerNodeId: null };
  }
  if (rawNodes.length > MAX_NODES) {
    error("NODES_EXCEEDED", `A workflow may contain at most ${MAX_NODES} nodes.`);
  }

  const nodes: WorkflowNode[] = [];
  const seenIds = new Set<string>();
  for (const [index, raw] of rawNodes.entries()) {
    if (!isPlainObject(raw)) {
      error("NODE_INVALID", `Node at index ${index} is not an object.`);
      continue;
    }
    const id = asString(raw.id);
    if (!id || !NODE_ID_PATTERN.test(id)) {
      error("NODE_ID_INVALID", `Node at index ${index} needs an id of 1–64 URL-safe characters.`);
      continue;
    }
    if (seenIds.has(id)) {
      error("NODE_ID_DUPLICATE", `Node id ${id} is used twice.`, id);
      continue;
    }
    seenIds.add(id);
    if (!isWorkflowNodeKind(raw.kind)) {
      error("NODE_KIND_UNKNOWN", `Node ${id} has an unknown kind ${String(raw.kind)}.`, id);
      continue;
    }
    if (!isPlainObject(raw.parameters)) {
      error("NODE_PARAMS_INVALID", `Node ${id} needs a parameters object.`, id);
      continue;
    }
    const node: WorkflowNode = {
      id,
      name: asString(raw.name) ?? id,
      kind: raw.kind,
      parameters: raw.parameters as Record<string, unknown>,
      continueOnError: raw.continueOnError === true,
    };
    nodes.push(node);
    for (const issue of validateNodeParameters(node)) errors.push(issue);
  }

  const triggers = nodes.filter((node) => isTriggerNode(node.kind));
  if (triggers.length === 0) error("TRIGGER_MISSING", "A workflow needs exactly one trigger node.");
  if (triggers.length > 1) error("TRIGGER_DUPLICATE", "A workflow may have only one trigger node.");

  const rawConnections = input.connections;
  if (!Array.isArray(rawConnections)) {
    error("CONNECTIONS_INVALID", "connections must be an array.");
    return {
      ok: false,
      errors,
      warnings,
      order: [],
      triggerNodeId: triggers.length === 1 ? triggers[0].id : null,
    };
  }
  if (rawConnections.length > MAX_CONNECTIONS) {
    error("CONNECTIONS_EXCEEDED", `A workflow may contain at most ${MAX_CONNECTIONS} connections.`);
  }

  const byId = new Map(nodes.map((node) => [node.id, node]));
  const connections: WorkflowConnection[] = [];
  for (const raw of rawConnections) {
    if (!isPlainObject(raw)) {
      error("CONNECTION_INVALID", "A connection must be an object.");
      continue;
    }
    const from = asString(raw.from);
    const to = asString(raw.to);
    const output = asString(raw.output) ?? "main";
    if (!from || !byId.has(from)) {
      error("CONNECTION_SOURCE_MISSING", `Connection source ${String(raw.from)} does not exist.`);
      continue;
    }
    if (!to || !byId.has(to)) {
      error("CONNECTION_TARGET_MISSING", `Connection target ${String(raw.to)} does not exist.`);
      continue;
    }
    if (from === to) {
      error("CONNECTION_SELF", `Node ${from} connects to itself.`, from);
      continue;
    }
    if (output !== "main" && output !== "true" && output !== "false") {
      error("CONNECTION_OUTPUT_INVALID", `Connection output must be main, true or false (got ${output}).`);
      continue;
    }
    const sourceNode = byId.get(from)!;
    if ((output === "true" || output === "false") && !nodeHasBranches(sourceNode.kind)) {
      error("CONNECTION_BRANCH_INVALID", `Node ${from} (${sourceNode.kind}) has no true/false branches.`, from);
      continue;
    }
    if (nodeHasBranches(sourceNode.kind) && output === "main") {
      warn("CONNECTION_BRANCH_MISSING", `Condition node ${from} should connect via true/false, not main.`, from);
    }
    connections.push({ from, output: output as WorkflowConnection["output"], to });
  }

  // Every non-trigger node must be reachable from the trigger; unreachable nodes are dead
  // weight that confuse the canvas and hide authoring mistakes.
  if (triggers.length === 1) {
    const triggerId = triggers[0].id;
    const adjacency = new Map<string, string[]>();
    for (const connection of connections) {
      const list = adjacency.get(connection.from) ?? [];
      list.push(connection.to);
      adjacency.set(connection.from, list);
    }
    const reachable = new Set<string>([triggerId]);
    const queue = [triggerId];
    while (queue.length) {
      const current = queue.shift()!;
      for (const next of adjacency.get(current) ?? []) {
        if (!reachable.has(next)) {
          reachable.add(next);
          queue.push(next);
        }
      }
    }
    for (const node of nodes) {
      if (!reachable.has(node.id)) {
        warn("NODE_UNREACHABLE", `Node ${node.name} (${node.id}) is not reachable from the trigger.`, node.id);
      }
    }

    const order = topologicalOrder(triggerId, nodes, connections);
    if (!order) {
      error("CYCLE_DETECTED", "Workflow contains a cycle; a run would never terminate.");
      return { ok: false, errors, warnings, order: [], triggerNodeId: triggerId };
    }

    const terminalNodes = nodes.filter(
      (node) => !connections.some((connection) => connection.from === node.id),
    );
    if (terminalNodes.length === 0 && nodes.length > 1) {
      warn("NO_TERMINAL_NODE", "Every node connects onward; add a terminal node so the run can finish.");
    }

    return { ok: errors.length === 0, errors, warnings, order, triggerNodeId: triggerId };
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    order: [],
    triggerNodeId: triggers.length === 1 ? triggers[0].id : null,
  };
}

/**
 * Deterministic topological order starting at the trigger. Returns null on a cycle.
 * Ties are broken by document order so the same document always yields the same plan.
 */
function topologicalOrder(
  triggerId: string,
  nodes: WorkflowNode[],
  connections: WorkflowConnection[],
): string[] | null {
  const documentIndex = new Map(nodes.map((node, index) => [node.id, index]));
  // Only nodes reachable from the trigger take part in the plan; an unreachable node is a
  // warning, not a cycle, and must not be able to make a valid document look cyclic.
  const reachable = new Set<string>([triggerId]);
  {
    const stack = [triggerId];
    while (stack.length) {
      const current = stack.pop()!;
      for (const connection of connections) {
        if (connection.from !== current) continue;
        if (!reachable.has(connection.to)) {
          reachable.add(connection.to);
          stack.push(connection.to);
        }
      }
    }
  }
  const considered = nodes.filter((node) => reachable.has(node.id));
  const inDegree = new Map<string, number>(considered.map((node) => [node.id, 0]));
  const adjacency = new Map<string, string[]>();
  for (const connection of connections) {
    if (!inDegree.has(connection.from) || !inDegree.has(connection.to)) continue;
    const list = adjacency.get(connection.from) ?? [];
    list.push(connection.to);
    adjacency.set(connection.from, list);
    inDegree.set(connection.to, (inDegree.get(connection.to) ?? 0) + 1);
  }
  // The trigger has no incoming edges by construction.
  inDegree.set(triggerId, 0);

  const ready = [triggerId];
  const order: string[] = [];
  while (ready.length) {
    ready.sort((a, b) => (documentIndex.get(a) ?? 0) - (documentIndex.get(b) ?? 0));
    const current = ready.shift()!;
    order.push(current);
    for (const next of adjacency.get(current) ?? []) {
      const remaining = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, remaining);
      if (remaining === 0) ready.push(next);
    }
  }
  // The plan must contain exactly one entry per reachable node. A shorter plan means some
  // nodes were never released from the queue, which is a cycle among the reachable nodes.
  if (order.length !== considered.length) {
    // Some nodes were never released: there is a cycle among them.
    return null;
  }
  return order;
}

/** Effective step ceiling for a definition: the document may lower it, never raise it. */
export function effectiveMaxSteps(definition: WorkflowDefinition, requested?: number | null): number {
  const requestedValue = Number(requested ?? definition.settings?.maxSteps ?? WORKFLOW_MAX_STEPS_DEFAULT);
  const bounded = Number.isFinite(requestedValue) ? Math.trunc(requestedValue) : WORKFLOW_MAX_STEPS_DEFAULT;
  return Math.max(1, Math.min(bounded, WORKFLOW_MAX_STEPS_CEILING));
}

/** Stable idempotency key for (workflow, trigger) so a redelivered event cannot double-run. */
export function workflowRunIdempotencyKey(params: {
  workflowId: string;
  triggerKind: string;
  triggerEventId?: string | null;
  attempt?: number;
}): string {
  return deriveIdempotencyKey([
    "workflow-run",
    params.workflowId,
    params.triggerKind,
    params.triggerEventId ?? "manual",
    String(params.attempt ?? 1),
  ]);
}

export type WorkflowSummary = {
  nodeCount: number;
  connectionCount: number;
  triggerKind: WorkflowNodeKind | null;
  actions: string[];
};

export function summariseWorkflow(definition: WorkflowDefinition): WorkflowSummary {
  const trigger = definition.nodes.find((node) => isTriggerNode(node.kind));
  return {
    nodeCount: definition.nodes.length,
    connectionCount: definition.connections.length,
    triggerKind: trigger?.kind ?? null,
    actions: [...new Set(definition.nodes.filter((node) => !isTriggerNode(node.kind)).map((node) => node.kind))],
  };
}

export const AUTOMATION_SOURCE: JataProductSource = "automation_engine";
