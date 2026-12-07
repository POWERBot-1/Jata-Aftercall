/**
 * JATA AFTERCALL — AI Front Desk stateful graph runtime.
 *
 * Source provenance
 * -----------------
 * The execution model below is adapted from LangGraph's programming model: a typed state
 * document flows through named nodes, each node returns a *partial* state update, edges are
 * static or conditional, execution is checkpointed after every step, and a run can be
 * interrupted and resumed from its last checkpoint. LangGraph is MIT-licensed; no LangGraph
 * code is vendored, because JATA's runtime needs to be dependency-free, synchronous with its
 * own Prisma checkpoints and, above all, only able to run nodes that JATA registered.
 *
 * Divergences from LangGraph (all deliberate):
 *   - No dynamic code, no Python, no arbitrary tool discovery. Nodes are registered by id.
 *   - Every node declares the integration action it needs, and the runtime authorizes it
 *     through lib/integration/authorization.ts before dispatch.
 *   - State is redacted before it is checkpointed (see lib/integration/audit.ts), so a
 *     provider payload cannot end up in the checkpoint table.
 *   - The graph can never *perform* a business transaction. It can only ask a JATA tool to,
 *     and it must present the tool's verified result — not its own decision — as success.
 */

import {
  integrationError,
  type IntegrationError,
  type TenantScope,
} from "../integration/contracts";
import { authorizeIntegrationAction, isIntegrationAction, type IntegrationAction } from "../integration/authorization";
import { platformAudit, redactIntegrationMetadata } from "../integration/audit";

export type GraphStatus = "ACTIVE" | "INTERRUPTED" | "COMPLETED" | "FAILED";

export type GraphState = {
  /** Messages exchanged so far, oldest first. Content is customer-visible text only. */
  messages: Array<{ role: "customer" | "assistant" | "system"; text: string }>;
  /** Structured slots collected during the journey (product, quantity, zone, …). */
  slots: Record<string, unknown>;
  /** Verified effects produced by authoritative tools during this thread. */
  effects: Array<{ resource: string; resourceId: string; at: string }>;
  /** Last reply that may be shown to the customer. */
  reply: string | null;
  /** Machine-readable outcome the caller maps onto the existing AIFrontDeskTurnResult. */
  outcome: string | null;
  /** Diagnostics for the owner console: which tools ran and what they returned. */
  toolCalls: Array<{ tool: string; ok: boolean; category: string }>;
  /** An interrupt payload when the graph needs a human or more input. */
  interrupt: { reason: string; summary: string } | null;
};

export function initialGraphState(input: {
  message: string;
  customerName?: string | null;
  channel?: string;
}): GraphState {
  return {
    messages: [{ role: "customer", text: input.message }],
    slots: {
      ...(input.customerName ? { customerName: input.customerName } : {}),
      ...(input.channel ? { channel: input.channel } : {}),
    },
    effects: [],
    reply: null,
    outcome: null,
    toolCalls: [],
    interrupt: null,
  };
}

export type NodeUpdate = {
  /** Partial state merged into the current state. */
  update?: Partial<GraphState>;
  /**
   * Next node id. Returning `null` ends the graph. A conditional node returns the branch
   * name it chose, which must be one of the ids in `edges`.
   */
  next?: string | null;
  /** Present when the node needs to pause the graph (human handoff, missing input). */
  interrupt?: { reason: string; summary: string };
  /** Present when the node failed and the graph must stop. */
  error?: { code: string; message: string };
};

export type GraphNode = {
  id: string;
  /** The integration action the runtime must authorize before the node runs. */
  action: IntegrationAction;
  /** Short description used by the owner console and the test report. */
  description: string;
  run: (params: {
    state: GraphState;
    scope: TenantScope;
    correlationId: string;
    threadId: string;
  }) => Promise<NodeUpdate>;
};

export type GraphDefinition = {
  id: string;
  version: number;
  entry: string;
  nodes: GraphNode[];
  /** Static edges. A conditional node's `next` must name one of its edges. */
  edges: Record<string, string[]>;
};

export type Checkpoint = {
  threadId: string;
  step: number;
  node: string;
  status: GraphStatus;
  state: GraphState;
};

export type GraphCheckpointStore = {
  load(params: { tenantId: string; threadId: string }): Promise<Checkpoint | null>;
  save(params: {
    tenantId: string;
    threadId: string;
    step: number;
    node: string;
    status: GraphStatus;
    state: GraphState;
    correlationId: string;
    idempotencyKey?: string | null;
  }): Promise<void>;
};

export type GraphRunResult =
  | {
      ok: true;
      status: "COMPLETED";
      state: GraphState;
      steps: GraphStep[];
      resumedFrom: number | null;
    }
  | {
      ok: true;
      status: "INTERRUPTED";
      state: GraphState;
      steps: GraphStep[];
      resumedFrom: number | null;
      interrupt: { reason: string; summary: string };
    }
  | {
      ok: false;
      status: "FAILED" | "REJECTED";
      state: GraphState;
      steps: GraphStep[];
      error: IntegrationError;
      resumedFrom: number | null;
    };

export type GraphStep = {
  node: string;
  step: number;
  durationMs: number;
  updateKeys: string[];
};

const MAX_STEPS = 24;

export class GraphDefinitionError extends Error {}

export function validateGraph(graph: GraphDefinition): void {
  const ids = new Set<string>();
  for (const node of graph.nodes) {
    if (ids.has(node.id)) throw new GraphDefinitionError(`Duplicate node id ${node.id}`);
    ids.add(node.id);
    if (!isIntegrationAction(node.action)) {
      throw new GraphDefinitionError(`Node ${node.id} declares an unknown integration action ${String(node.action)}`);
    }
  }
  if (!ids.has(graph.entry)) throw new GraphDefinitionError(`Entry node ${graph.entry} does not exist`);
  for (const [from, targets] of Object.entries(graph.edges)) {
    if (!ids.has(from)) throw new GraphDefinitionError(`Edge from unknown node ${from}`);
    for (const target of targets) {
      if (!ids.has(target)) throw new GraphDefinitionError(`Edge ${from} → ${target} targets an unknown node`);
    }
  }
  if (graph.nodes.length > MAX_STEPS) throw new GraphDefinitionError(`A graph may contain at most ${MAX_STEPS} nodes`);
}

function mergeState(state: GraphState, update: Partial<GraphState> | undefined): GraphState {
  if (!update) return state;
  return {
    messages: update.messages ? [...state.messages, ...update.messages] : state.messages,
    slots: update.slots ? { ...state.slots, ...update.slots } : state.slots,
    effects: update.effects ? [...state.effects, ...update.effects] : state.effects,
    reply: update.reply !== undefined ? update.reply : state.reply,
    outcome: update.outcome !== undefined ? update.outcome : state.outcome,
    toolCalls: update.toolCalls ? [...state.toolCalls, ...update.toolCalls] : state.toolCalls,
    interrupt: update.interrupt !== undefined ? update.interrupt : state.interrupt,
  };
}

/**
 * Run (or resume) a graph for one thread.
 *
 * Resumption is the property that matters: if a checkpoint exists for this tenant+thread, the
 * runtime continues from the recorded node with the recorded state, and never replays a node
 * that already produced a verified effect.
 */
export async function runGraph(params: {
  graph: GraphDefinition;
  scope: TenantScope;
  threadId: string;
  correlationId: string;
  store: GraphCheckpointStore;
  initial?: GraphState;
  entitlementActive?: boolean;
  highRiskAuthorized?: boolean;
  /** Re-entry turn on an existing thread (e.g. after a human answered). */
  resume?: boolean;
  now?: () => number;
}): Promise<GraphRunResult> {
  const now = params.now ?? (() => Date.now());
  try {
    validateGraph(params.graph);
  } catch (error) {
    return {
      ok: false,
      status: "REJECTED",
      state: params.initial ?? initialGraphState({ message: "" }),
      steps: [],
      resumedFrom: null,
      error: integrationError("VALIDATION_FAILED", error instanceof Error ? error.message : "Invalid graph."),
    };
  }

  const nodesById = new Map(params.graph.nodes.map((node) => [node.id, node]));
  const steps: GraphStep[] = [];

  let state = params.initial ?? initialGraphState({ message: "" });
  let currentNodeId = params.graph.entry;
  let stepNumber = 1;
  let resumedFrom: number | null = null;

  if (params.resume) {
    const checkpoint = await params.store.load({ tenantId: params.scope.tenantId, threadId: params.threadId });
    if (checkpoint) {
      state = checkpoint.state;
      stepNumber = checkpoint.step + 1;
      resumedFrom = checkpoint.step;
      // Continue from the node after the checkpointed one, using the recorded node's edges.
      const nextCandidates = params.graph.edges[checkpoint.node] ?? [];
      currentNodeId = nextCandidates[0] ?? checkpoint.node;
      if (checkpoint.status === "COMPLETED") {
        return { ok: true, status: "COMPLETED", state, steps, resumedFrom };
      }
    }
  }

  for (let guard = 0; guard < MAX_STEPS; guard += 1) {
    const node = nodesById.get(currentNodeId);
    if (!node) {
      return {
        ok: false,
        status: "FAILED",
        state,
        steps,
        resumedFrom,
        error: integrationError("VALIDATION_FAILED", `Graph edge pointed at unknown node ${currentNodeId}.`),
      };
    }

    const decision = authorizeIntegrationAction({
      scope: params.scope,
      action: node.action,
      entitlementActive: params.entitlementActive,
      highRiskAuthorized: params.highRiskAuthorized,
      correlationId: params.correlationId,
    });
    if (decision.allowed === false) {
      await params.store.save({
        tenantId: params.scope.tenantId,
        threadId: params.threadId,
        step: stepNumber,
        node: node.id,
        status: "FAILED",
        state,
        correlationId: params.correlationId,
      });
      platformAudit.record({
        source: "ai_front_desk",
        action: "graph.node.authorization_denied",
        outcome: "DENIED",
        tenantId: params.scope.tenantId,
        actorRole: params.scope.actorRole,
        actorId: params.scope.actorId,
        correlationId: params.correlationId,
        subjectType: "Graph",
        subjectId: params.graph.id,
        metadata: { node: node.id, action: node.action, code: decision.error.code },
      });
      return { ok: false, status: "FAILED", state, steps, resumedFrom, error: decision.error };
    }

    const startedAt = now();
    let update: NodeUpdate;
    try {
      update = await node.run({
        state,
        scope: params.scope,
        correlationId: params.correlationId,
        threadId: params.threadId,
      });
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      update = { error: { code: "NODE_EXCEPTION", message } };
    }
    const durationMs = now() - startedAt;

    if (update.error) {
      steps.push({ node: node.id, step: stepNumber, durationMs, updateKeys: [] });
      // Save the failure so the next turn resumes rather than restarting.
      await params.store.save({
        tenantId: params.scope.tenantId,
        threadId: params.threadId,
        step: stepNumber,
        node: node.id,
        status: "FAILED",
        state: mergeState(state, update.update),
        correlationId: params.correlationId,
      });
      return {
        ok: false,
        status: "FAILED",
        state: mergeState(state, update.update),
        steps,
        resumedFrom,
        error: integrationError("INTERNAL", update.error.message, { correlationId: params.correlationId }),
      };
    }

    if (update.interrupt) {
      state = mergeState(state, { ...update.update, interrupt: update.interrupt });
      steps.push({ node: node.id, step: stepNumber, durationMs, updateKeys: Object.keys(update.update ?? {}) });
      await params.store.save({
        tenantId: params.scope.tenantId,
        threadId: params.threadId,
        step: stepNumber,
        node: node.id,
        status: "INTERRUPTED",
        state,
        correlationId: params.correlationId,
      });
      platformAudit.record({
        source: "ai_front_desk",
        action: "graph.interrupt",
        outcome: "INTERRUPTED",
        tenantId: params.scope.tenantId,
        actorRole: params.scope.actorRole,
        actorId: params.scope.actorId,
        correlationId: params.correlationId,
        subjectType: "Graph",
        subjectId: params.graph.id,
        metadata: { node: node.id, reason: update.interrupt.reason },
      });
      return { ok: true, status: "INTERRUPTED", state, steps, resumedFrom, interrupt: update.interrupt };
    }

    state = mergeState(state, update.update);
    steps.push({ node: node.id, step: stepNumber, durationMs, updateKeys: Object.keys(update.update ?? {}) });
    await params.store.save({
      tenantId: params.scope.tenantId,
      threadId: params.threadId,
      step: stepNumber,
      node: node.id,
      status: update.next === null ? "COMPLETED" : "ACTIVE",
      state,
      correlationId: params.correlationId,
    });

    if (update.next === null) {
      platformAudit.record({
        source: "ai_front_desk",
        action: "graph.complete",
        outcome: "SUCCESS",
        tenantId: params.scope.tenantId,
        actorRole: params.scope.actorRole,
        actorId: params.scope.actorId,
        correlationId: params.correlationId,
        subjectType: "Graph",
        subjectId: params.graph.id,
        metadata: { steps: steps.length, effects: state.effects.length, outcome: state.outcome },
      });
      return { ok: true, status: "COMPLETED", state, steps, resumedFrom };
    }

    // Resolve the next node: an explicit choice, validated against the declared edges.
    const declared = params.graph.edges[node.id] ?? [];
    const next = update.next ?? declared[0] ?? null;
    if (next === null) {
      platformAudit.record({
        source: "ai_front_desk",
        action: "graph.complete",
        outcome: "SUCCESS",
        tenantId: params.scope.tenantId,
        actorRole: params.scope.actorRole,
        actorId: params.scope.actorId,
        correlationId: params.correlationId,
        subjectType: "Graph",
        subjectId: params.graph.id,
        metadata: { steps: steps.length, effects: state.effects.length, outcome: state.outcome },
      });
      return { ok: true, status: "COMPLETED", state, steps, resumedFrom };
    }
    if (!declared.includes(next) && next !== node.id) {
      return {
        ok: false,
        status: "FAILED",
        state,
        steps,
        resumedFrom,
        error: integrationError("VALIDATION_FAILED", `Node ${node.id} chose an undeclared edge ${next}.`),
      };
    }
    currentNodeId = next;
    stepNumber += 1;
  }

  return {
    ok: false,
    status: "FAILED",
    state,
    steps,
    resumedFrom,
    error: integrationError("LIMIT_EXCEEDED", `The graph did not finish within ${MAX_STEPS} steps.`),
  };
}

/** Redact graph state before it is persisted. */
export function redactStateForCheckpoint(state: GraphState): GraphState {
  return redactIntegrationMetadata(state) as GraphState;
}
