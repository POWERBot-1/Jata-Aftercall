/**
 * JATA AFTERCALL — the AI Front Desk conversation graph.
 *
 * This is where LangGraph's stateful orchestration meets JATA's existing authoritative
 * engine. The division of responsibility is deliberate and is what makes the upgrade safe:
 *
 *   The GRAPH decides *sequence and state*: greet → guard → ground → act/route → reply →
 *   hand off. It can pause, resume, branch and recover.
 *
 *   The ENGINE decides *facts*: `handleAIFrontDeskTurn` (lib/ai-front-desk.ts) remains the
 *   single source of truth for what the business sells, at what price, in what stock, and
 *   it — not the graph — owns order creation, payment verification and handoff records.
 *
 * Consequently the "ground" node calls the existing engine and copies its verdict into graph
 * state. The graph never composes a price, never asserts stock, and never marks an order
 * paid. If the engine says UNKNOWN, the graph cannot produce a KNOWN answer.
 */

import {
  handleAIFrontDeskTurn,
  detectPromptInjection,
  type AIFrontDeskTurnResult,
} from "../ai-front-desk";
import type { GraphDefinition, GraphNode, GraphState } from "./stateGraph";

export type FrontDeskGraphDeps = {
  turn: typeof handleAIFrontDeskTurn;
  detectInjection: typeof detectPromptInjection;
};

export const defaultFrontDeskDeps: FrontDeskGraphDeps = {
  turn: handleAIFrontDeskTurn,
  detectInjection: detectPromptInjection,
};

const HANDOFF_OUTCOMES = new Set(["HANDOFF", "ESCALATED"]);

/**
 * Build the conversation graph. `deps` is injectable so the same production graph can be
 * exercised deterministically in tests without a database or an LLM.
 */
export function buildFrontDeskGraph(deps: FrontDeskGraphDeps = defaultFrontDeskDeps): GraphDefinition {
  const safeTurn = async (
    state: GraphState,
    params: { businessId: string; conversationId: string; channel: string; customerName?: string | null },
  ): Promise<AIFrontDeskTurnResult> => {
    const lastCustomer = [...state.messages].reverse().find((message) => message.role === "customer");
    return deps.turn({
      businessId: params.businessId,
      message: lastCustomer?.text ?? "",
      conversationId: params.conversationId,
      channel: params.channel as never,
      customerName: params.customerName ?? null,
    });
  };

  const nodes: GraphNode[] = [
    {
      id: "guard",
      action: "frontdesk.converse",
      description: "Screen the customer message for prompt injection and unsafe instructions.",
      async run({ state }) {
        const lastCustomer = [...state.messages].reverse().find((message) => message.role === "customer");
        const verdict = deps.detectInjection(lastCustomer?.text ?? "");
        if (verdict.isInjection) {
          return {
            update: {
              reply: "I can only help with questions about this business. Let me pass this to the team.",
              outcome: "BLOCKED",
              toolCalls: [{ tool: "prompt_injection_guard", ok: false, category: "GUARD" }],
            },
            next: "handoff",
          };
        }
        return { update: { toolCalls: [{ tool: "prompt_injection_guard", ok: true, category: "GUARD" }] }, next: "ground" };
      },
    },
    {
      id: "ground",
      action: "frontdesk.converse",
      description: "Ask the authoritative JATA Front Desk engine for a grounded answer.",
      async run({ state, scope, threadId }) {
        const channel = typeof state.slots.channel === "string" ? state.slots.channel : "web_chat";
        const customerName = typeof state.slots.customerName === "string" ? state.slots.customerName : null;
        const result = await safeTurn(state, {
          businessId: scope.tenantId,
          conversationId: threadId,
          channel,
          customerName,
        });
        const toolCalls = result.diagnostics.toolsInvoked.map((tool) => ({
          tool: String(tool),
          ok: true,
          category: "ENGINE",
        }));
        const effects =
          result.orderCreated && typeof result.orderCreated === "object"
            ? [
                {
                  resource: "Order",
                  resourceId: String((result.orderCreated as { id?: string }).id ?? "unknown"),
                  at: new Date().toISOString(),
                },
              ]
            : [];
        return {
          update: {
            reply: result.reply,
            outcome: result.escalatedToHuman ? "HANDOFF" : result.responseType === "ACTION_REQUIRED" ? "ACTION" : "ANSWERED",
            slots: {
              responseType: result.responseType,
              confidence: result.confidence,
              source: result.source,
              cartSummary: result.cartSummary ?? null,
            },
            toolCalls,
            effects,
          },
          next: result.escalatedToHuman ? "handoff" : "finalize",
        };
      },
    },
    {
      id: "handoff",
      action: "frontdesk.handoff",
      description: "Record that a human must take over; never claim the handoff is complete on its own.",
      async run({ state }) {
        const reply =
          state.reply ?? "I'll pass this to the business team so a person can help you directly.";
        return {
          update: {
            reply,
            // Preserve a stronger upstream reason (e.g. a blocked injection) as the outcome;
            // a plain escalation records HANDOFF.
            outcome: state.outcome ?? "HANDOFF",
            messages: [{ role: "assistant" as const, text: reply }],
          },
          // Top-level interrupt pauses the graph: the thread stays resumable when a human
          // replies, and the checkpoint records INTERRUPTED rather than COMPLETED.
          interrupt: { reason: "HUMAN_HANDOFF", summary: reply },
        };
      },
    },
    {
      id: "finalize",
      action: "frontdesk.converse",
      description: "Emit the customer-visible reply and close the turn.",
      async run({ state }) {
        const reply = state.reply ?? "How can I help you today?";
        return {
          update: {
            reply,
            messages: [{ role: "assistant" as const, text: reply }],
          },
          next: null,
        };
      },
    },
  ];

  return {
    id: "jata_front_desk",
    version: 1,
    entry: "guard",
    nodes,
    edges: {
      guard: ["ground", "handoff"],
      ground: ["handoff", "finalize"],
      handoff: [],
      finalize: [],
    },
  };
}

/**
 * Map a completed graph onto the existing turn-result contract so every caller of
 * `handleAIFrontDeskTurn` (chat route, channels, voice) keeps working unchanged.
 */
export function graphToTurnResult(params: {
  state: GraphState;
  conversationId: string;
  preview?: boolean;
  fallback: AIFrontDeskTurnResult;
}): AIFrontDeskTurnResult {
  const { state, fallback } = params;
  const interrupted = HANDOFF_OUTCOMES.has(String(state.outcome));
  const responseType: AIFrontDeskTurnResult["responseType"] =
    state.outcome === "BLOCKED"
      ? "ACTION_REQUIRED"
      : ((state.slots.responseType as AIFrontDeskTurnResult["responseType"]) ?? fallback.responseType);
  return {
    ...fallback,
    reply: state.reply ?? fallback.reply,
    responseType,
    escalatedToHuman: interrupted || fallback.escalatedToHuman,
    conversationStatus: interrupted ? "WAITING_FOR_HUMAN" : fallback.conversationStatus,
    diagnostics: {
      ...fallback.diagnostics,
      graph: {
        outcome: state.outcome,
        steps: state.toolCalls.map((call) => call.tool),
        effects: state.effects.map((effect) => `${effect.resource}:${effect.resourceId}`),
        interrupted: state.interrupt ? state.interrupt.reason : null,
      },
    },
  };
}
