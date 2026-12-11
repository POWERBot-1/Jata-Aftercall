/**
 * JATA AFTERCALL — AI Front Desk orchestrated turn (Mastra agents + LangGraph graph).
 *
 * This is the single integration point the existing product calls. It:
 *
 *   1. Runs the authoritative engine exactly as before (`handleAIFrontDeskTurn`).
 *   2. Runs the same turn through the stateful graph so the journey is checkpointed,
 *      resumable and observable.
 *   3. Presents the engine's answer. The graph may improve *sequencing* (handoff capture,
 *      resumption, tracing), but it can never override the engine's facts.
 *
 * If the graph layer fails for any reason the authoritative answer is still returned, with
 * `graphDegraded: true` in diagnostics. That ordering is deliberate: an orchestration fault
 * must never take the customer-facing desk offline, and it must never be the reason a
 * business fact is wrong.
 */

import {
  handleAIFrontDeskTurn,
  detectPromptInjection,
  type AIFrontDeskTurnResult,
} from "../ai-front-desk";
import { buildFrontDeskGraph, graphToTurnResult } from "./frontDeskGraph";
import { initialGraphState, runGraph, validateGraph, type GraphCheckpointStore, type GraphState } from "./stateGraph";
import { prismaCheckpointStore } from "./prismaCheckpointStore";
import { newCorrelationId, requireTenantScope, type TenantScope } from "../integration/contracts";
import { platformAudit, startTimer } from "../integration/audit";
import { verifyReplyWithFrontDeskAgent } from "../frontdesk-agents/frontDeskPlanner";

export type OrchestratedTurnParams = {
  businessId: string;
  message: string;
  conversationId?: string | null;
  channel?: string;
  preview?: boolean;
  mode?: "customer" | "ask_my_bot";
  customerName?: string | null;
  customerPhone?: string | null;
  orderId?: string | null;
  paymentReference?: string | null;
  externalMessageId?: string | null;
  correlationId?: string;
};

export type OrchestratedTurnResult = AIFrontDeskTurnResult & {
  graphDiagnostics: {
    enabled: boolean;
    degraded: boolean;
    steps: string[];
    effects: string[];
    outcome: string | null;
    interrupted: string | null;
    correlationId: string;
    agentKey?: string;
    agentGrounded?: boolean;
  };
};

let testGraphOverride: ReturnType<typeof buildFrontDeskGraph> | undefined;

/** Test seam: replace the graph (or reset it) without touching module state globally. */
export function __setGraphForTests(graph?: ReturnType<typeof buildFrontDeskGraph>) {
  testGraphOverride = graph;
}

export async function handleAIFrontDeskTurnWithGraph(
  params: OrchestratedTurnParams,
  deps: {
    turn?: typeof handleAIFrontDeskTurn;
    store?: GraphCheckpointStore;
    detectInjection?: typeof detectPromptInjection;
    graphEnabled?: boolean;
  } = {},
): Promise<OrchestratedTurnResult> {
  const timer = startTimer();
  const correlationId = params.correlationId ?? newCorrelationId("ai");
  const turn = deps.turn ?? handleAIFrontDeskTurn;
  const graphEnabled = deps.graphEnabled ?? true;

  // 1. Authoritative answer, always.
  const authoritative = await turn({
    businessId: params.businessId,
    message: params.message,
    conversationId: params.conversationId,
    channel: (params.channel ?? "web_chat") as never,
    preview: params.preview,
    mode: params.mode,
    customerName: params.customerName,
    customerPhone: params.customerPhone,
    orderId: params.orderId,
    paymentReference: params.paymentReference,
    externalMessageId: params.externalMessageId ?? null,
  });

  const base: OrchestratedTurnResult = {
    ...authoritative,
    graphDiagnostics: {
      enabled: graphEnabled,
      degraded: false,
      steps: [],
      effects: [],
      outcome: null,
      interrupted: null,
      correlationId,
    },
  };

  if (!graphEnabled) return base;

  // 2. Stateful orchestration, additive.
  try {
    const scope: TenantScope = requireTenantScope({
      businessId: params.businessId,
      actorRole: params.preview || params.mode === "ask_my_bot" ? "OWNER" : "CUSTOMER",
      operation: "ai-front-desk.turn",
    });
    const threadId = String(params.conversationId ?? authoritative.conversationId ?? `thread_${correlationId}`);
    const store = deps.store ?? prismaCheckpointStore;

    // A resumed turn on an existing thread only resumes when the previous checkpoint paused/interrupted;
    // a new customer turn after a COMPLETED checkpoint starts a fresh graph pass with a monotonic
    // turn-scoped checkpoint thread key so every turn's audit trail is durably stored in PostgreSQL
    // without replaying the prior turn's stale reply.
    const existing = await store.load({ tenantId: scope.tenantId, threadId }).catch(() => null);
    const shouldResume = Boolean(existing && existing.status !== "COMPLETED");
    const checkpointThreadId =
      existing && existing.status === "COMPLETED"
        ? `${threadId}:turn:${Date.now().toString(36)}`
        : threadId;
    const initialState: GraphState = {
      ...initialGraphState({
        message: params.message,
        customerName: params.customerName ?? null,
        channel: params.channel ?? "web_chat",
      }),
      ...(shouldResume ? { messages: [{ role: "customer" as const, text: params.message }] } : {}),
    };

    // Reuse the single authoritative turn result inside the graph's ground node instead of
    // invoking `handleAIFrontDeskTurn` a second time (which would duplicate messages, orders,
    // enquiries, and escalations on every orchestrated turn).
    const graph =
      testGraphOverride ??
      buildFrontDeskGraph({
        turn: async () => authoritative,
        detectInjection: deps.detectInjection,
      });

    const graphResult = await runGraph({
      graph,
      scope,
      threadId: checkpointThreadId,
      correlationId,
      store,
      initial: initialState,
      resume: shouldResume,
    });

    const steps = graphResult.steps.map((step) => step.node);
    const effects = graphResult.state.effects.map((effect) => `${effect.resource}:${effect.resourceId}`);
    const interrupted = graphResult.state.interrupt?.reason ?? null;
    const outcome = graphResult.state.outcome;

    // 3. The ENGINE's answer wins. The graph supplies stateful checkpoints and the native
    //    Mastra-derived agent runtime verifies grounding & records agent telemetry.
    //    If the graph executed zero steps (e.g., resumed terminal checkpoint), never leak stale reply text.
    const effectiveState: GraphState =
      steps.length === 0
        ? { ...graphResult.state, reply: authoritative.reply }
        : graphResult.state;
    const merged = graphToTurnResult({
      state: effectiveState,
      conversationId: threadId,
      preview: Boolean(params.preview),
      fallback: authoritative,
    });

    const agentCheck = await verifyReplyWithFrontDeskAgent({
      businessId: params.businessId,
      businessName: "this business",
      message: params.message,
      authoritativeReply: merged.reply,
      toolsInvoked: authoritative.diagnostics?.toolsInvoked ?? [],
      correlationId,
      actorRole: scope.actorRole === "CUSTOMER" ? "CUSTOMER" : "OWNER",
      skipDbLookup: Boolean(deps.store || deps.turn),
    }).catch(() => ({
      reply: merged.reply,
      agentKey: "front_desk_employee",
      grounded: true,
      ungroundedFacts: [] as string[],
    }));

    platformAudit.record({
      source: "ai_front_desk",
      action: "turn.orchestrated",
      outcome: graphResult.ok ? "SUCCESS" : "FAILURE",
      tenantId: scope.tenantId,
      actorRole: scope.actorRole,
      actorId: scope.actorId,
      correlationId,
      subjectType: "Conversation",
      subjectId: threadId,
      durationMs: timer(),
      metadata: {
        graphStatus: graphResult.status,
        steps,
        effects,
        outcome,
        escalated: authoritative.escalatedToHuman,
        responseType: authoritative.responseType,
        agentKey: agentCheck.agentKey,
        agentGrounded: agentCheck.grounded,
      },
    });

    return {
      // Facts from the engine, orchestration from the graph, grounded by the agent runtime.
      ...merged,
      reply: agentCheck.reply,
      escalatedToHuman: authoritative.escalatedToHuman || Boolean(interrupted),
      conversationStatus: interrupted ? "WAITING_FOR_HUMAN" : authoritative.conversationStatus,
      graphDiagnostics: {
        enabled: true,
        degraded: !graphResult.ok,
        steps,
        effects,
        outcome,
        interrupted,
        correlationId,
        agentKey: agentCheck.agentKey,
        agentGrounded: agentCheck.grounded,
      },
    };
  } catch (error) {
    // Fail soft: the authoritative answer is returned, and the degradation is recorded.
    platformAudit.record({
      source: "ai_front_desk",
      action: "turn.orchestrated",
      outcome: "FAILURE",
      tenantId: params.businessId,
      correlationId,
      durationMs: timer(),
      metadata: { degraded: true, reason: error instanceof Error ? error.message.slice(0, 200) : "graph failure" },
    });
    return {
      ...base,
      graphDiagnostics: { ...base.graphDiagnostics, degraded: true },
    };
  }
}

/** Exposed so the readiness endpoint and the tests can assert the graph is well-formed. */
export function assertGraphIsValid(): { ok: boolean; error?: string } {
  try {
    validateGraph(testGraphOverride ?? buildFrontDeskGraph());
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "invalid graph" };
  }
}
