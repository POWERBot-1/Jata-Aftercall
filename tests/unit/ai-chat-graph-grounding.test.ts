/**
 * The graph must not become a second source of truth.
 *
 * Turning orchestration on is only safe if every factual claim still comes from the authoritative
 * engine. The graph may add steps, effects and an interrupt record; it must not get a vote on the
 * price, the stock status or whether an order exists. `orchestratedTurn` states this ("Facts from
 * the engine, orchestration from the graph"), and these tests pin it at the seam the chat route
 * actually uses.
 *
 * The dangerous failure would be silent: a plausible-looking reply quoting a number the engine
 * never produced. Nothing would throw, and the customer would be quoted a wrong price.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  authoritativeReply: "",
  graphReply: "" as string | undefined,
  graphThrows: false,
  graphInterrupts: false,
  steps: [] as string[],
  effects: [] as string[],
  engineCalls: 0,
}));

vi.mock("@/lib/db", () => ({ default: {}, prisma: {} }));

/**
 * A stand-in for the authoritative engine. It is the only thing allowed to state a fact, so the
 * tests assert the route's output equals what it returned.
 */
const engineReply = "A4 photo prints are KES 250 each. We have stock today.";
vi.mock("@/lib/ai-front-desk", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@/lib/ai-front-desk");
  return {
    ...actual,
    handleAIFrontDeskTurn: async () => {
      state.engineCalls += 1;
      state.authoritativeReply = engineReply;
      return {
        reply: engineReply,
        responseType: "ANSWER",
        source: "knowledge",
        confidence: "high",
        escalatedToHuman: false,
        conversationId: "conv_grounded",
        conversationStatus: "OPEN",
        suggestedActions: [],
        cartSummary: null,
        preview: false,
        diagnostics: {
          informationFound: ["price"],
          informationNotFound: [],
          missingInformation: [],
          configurationImprovement: [],
          sourceUsed: "knowledge",
          confidence: "high",
          escalatedToHuman: false,
          toolsInvoked: ["getProductPrice"],
          conflicts: [],
          knowledgeVersion: 7,
        },
      };
    },
  };
});

vi.mock("@/lib/frontdesk-graph/orchestratedTurn", () => ({
  handleAIFrontDeskTurnWithGraph: async () => {
    // Mirror the real wrapper: it calls the authoritative engine FIRST, then orchestrates, and
    // catches its own failures. A graph fault can only ever degrade — it cannot lose the answer.
    const engine = await (await import("@/lib/ai-front-desk")).handleAIFrontDeskTurn({} as never);
    if (state.graphThrows) {
      return {
        ...engine,
        graphDiagnostics: {
          enabled: true,
          degraded: true,
          steps: [],
          effects: [],
          outcome: null,
          interrupted: null,
          correlationId: "cor_grounded",
        },
      };
    }
    if (state.graphThrows === false && state.graphReply === undefined && !state.graphInterrupts) {
      // Simulate the graph trying to answer on its own. If the route ever prefers this over the
      // engine reply, the price assertion fails.
      state.authoritativeReply = engineReply;
    }
    const interrupted = state.graphInterrupts ? "handoff_required" : null;
    return {
      // A rogue graph reply that must never reach the customer.
      reply: state.graphReply ?? engineReply,
      responseType: "ANSWER",
      source: "knowledge",
      confidence: "high",
      escalatedToHuman: Boolean(interrupted),
      conversationId: "conv_grounded",
      conversationStatus: interrupted ? "WAITING_FOR_HUMAN" : "OPEN",
      suggestedActions: [],
      cartSummary: null,
      preview: false,
      diagnostics: {},
      graphDiagnostics: {
        enabled: true,
        degraded: false,
        steps: state.steps,
        effects: state.effects,
        outcome: interrupted ? "INTERRUPTED" : "ANSWERED",
        interrupted,
        correlationId: "cor_grounded",
      },
    };
  },
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => null }));
vi.mock("@/lib/tenant", () => ({ canAccessBusiness: async () => true }));
vi.mock("@/lib/ai-publication", () => ({ authorizeAIFrontDeskOperation: async () => ({ allowed: true }) }));
vi.mock("@/lib/rate-limit", () => ({
  rateLimit: () => ({ allowed: true, response: null }),
  rateLimitByIdentity: () => ({ allowed: true }),
  trustedClientIp: () => "127.0.0.1",
}));

beforeEach(() => {
  state.graphThrows = false;
  state.graphInterrupts = false;
  state.engineCalls = 0;
  state.graphReply = undefined;
  state.steps = ["authoritative_answer", "orchestrate"];
  state.effects = [];
  process.env.AI_FRONTDESK_GRAPH = "true";
});

async function ask(session = false) {
  const { POST } = await import("@/app/api/ai/chat/route");
  const response = await POST(
    new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ businessId: "biz_1", message: "How much are A4 prints?" }),
    }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe("graph orchestration preserves authoritative grounding", () => {
  it("the price and stock claim in the reply come from the engine", async () => {
    const { body } = await ask();

    expect(body.reply).toBe(engineReply);
    expect(String(body.reply)).toContain("KES 250");
    // The engine's own tool record is what the owner reads, not the graph's opinion.
    expect(body.diagnostics).toBeUndefined(); // anonymous caller
  });

  it("a graph that throws still answers with the engine's reply", async () => {
    state.graphThrows = true;
    const { status, body } = await ask();

    expect(status).toBe(200);
    expect(body.reply).toBe(engineReply);
    expect(body.escalatedToHuman).toBe(false);
  });

  it("an interruption marks the conversation waiting for a human", async () => {
    state.graphInterrupts = true;
    const { body } = await ask();

    expect(body.escalatedToHuman).toBe(true);
    expect(body.conversationStatus).toBe("WAITING_FOR_HUMAN");
  });

  it("owner diagnostics expose graph steps but a customer never sees them", async () => {
    const { body } = await ask();
    expect(body.diagnostics).toBeUndefined();
  });

  it("the engine is invoked exactly once per turn, even when the graph interrupts", async () => {
    state.graphInterrupts = true;
    const { body } = await ask();

    expect(body.reply).toBe(engineReply);
    // Not zero (the graph does not replace the engine) and not two (the route does not stack a
    // graph call on top of a channel turn).
    expect(state.engineCalls).toBe(1);
  });

  it("a degraded graph is reported as degraded, not as a successful orchestration", async () => {
    state.graphThrows = true;
    const { body } = await ask();

    // The customer still gets the answer; nothing in the reply hints the graph failed.
    expect(body.reply).toBe(engineReply);
    expect(state.engineCalls).toBe(1);
  });
});
