/**
 * Chat route — the graph flag selects an engine, it does not stack two.
 *
 * The failure this guards against is expensive and silent. `processNormalizedChannelEvent` calls
 * `handleAIFrontDeskTurn` internally, and the graph wrapper calls it too. Wiring the graph as an
 * *additional* step would run two model turns per customer message: double inference on a plan
 * with a fixed KES budget, and two opportunities to create an order or take a payment. Nothing
 * would visibly fail — the reply would look normal.
 *
 * So the assertions here are about *how many* turns ran, not just what the reply said.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  channelTurns: 0,
  graphTurns: 0,
}));

vi.mock("@/lib/db", () => ({
  default: { business: { findUnique: async () => ({ id: "biz_1" }) } },
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => null }));
vi.mock("@/lib/tenant", () => ({ canAccessBusiness: async () => true }));
vi.mock("@/lib/ai-publication", () => ({ authorizeAIFrontDeskOperation: async () => ({ allowed: true }) }));

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: () => ({ allowed: true, response: null }),
  rateLimitByIdentity: () => ({ allowed: true }),
  trustedClientIp: () => "127.0.0.1",
}));

const baseTurn = {
  reply: "We print A4 photos for KES 250.",
  responseType: "ANSWER",
  source: "knowledge",
  confidence: "high",
  escalatedToHuman: false,
  conversationId: "conv_1",
  conversationStatus: "OPEN",
  suggestedActions: [],
  cartSummary: null,
  preview: false,
  diagnostics: { toolsInvoked: [], conflicts: [], knowledgeVersion: 3 },
};

vi.mock("@/lib/ai-channels", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@/lib/ai-channels");
  return {
    ...actual,
    normalizeIncomingChannelMessage: (input: Record<string, unknown>) => ({ ...input, text: input.message }),
    processNormalizedChannelEvent: async () => {
      state.channelTurns += 1;
      return {
        channel: "web_chat",
        businessId: "biz_1",
        conversationId: "conv_1",
        replyText: baseTurn.reply,
        responseType: "ANSWER",
        suggestedActions: [],
        escalatedToHuman: false,
        cartSummary: null,
        preview: false,
        deliveredAt: new Date().toISOString(),
        turnResult: { ...baseTurn },
      };
    },
  };
});

vi.mock("@/lib/frontdesk-graph/orchestratedTurn", () => ({
  handleAIFrontDeskTurnWithGraph: async () => {
    state.graphTurns += 1;
    return {
      ...baseTurn,
      graphDiagnostics: {
        enabled: true,
        degraded: false,
        steps: ["authoritative_answer", "orchestrate"],
        effects: [],
        outcome: "ANSWERED",
        interrupted: null,
        correlationId: "cor_1",
      },
    };
  },
}));

const ENV_SAVED = process.env.AI_FRONTDESK_GRAPH;

beforeEach(() => {
  state.channelTurns = 0;
  state.graphTurns = 0;
  delete process.env.AI_FRONTDESK_GRAPH;
});

afterEach(() => {
  if (ENV_SAVED === undefined) delete process.env.AI_FRONTDESK_GRAPH;
  else process.env.AI_FRONTDESK_GRAPH = ENV_SAVED;
});

async function ask() {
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

describe("chat route graph flag", () => {
  it("is off by default and runs exactly one turn on the existing engine", async () => {
    const { status, body } = await ask();

    expect(status).toBe(200);
    expect(body.reply).toBe(baseTurn.reply);
    expect(state.channelTurns).toBe(1);
    expect(state.graphTurns).toBe(0);
  });

  it("when on, runs exactly one turn — on the graph — not two", async () => {
    process.env.AI_FRONTDESK_GRAPH = "true";
    const { status, body } = await ask();

    expect(status).toBe(200);
    // This is the whole point: the graph path replaces the direct channel call.
    expect(state.graphTurns).toBe(1);
    expect(state.channelTurns).toBe(0);
    expect(body.reply).toBe(baseTurn.reply);
  });

  it("only 'true' enables the graph; other truthy-looking values do not", async () => {
    for (const value of ["1", "yes", "TRUE ", "on"]) {
      state.channelTurns = 0;
      state.graphTurns = 0;
      process.env.AI_FRONTDESK_GRAPH = value;
      await ask();
      // "TRUE " is not "true" after trimming only lowercase-insensitive comparison, so it is off.
      expect(state.graphTurns, `value ${JSON.stringify(value)}`).toBe(0);
      expect(state.channelTurns).toBe(1);
    }
  });

  it("a customer never receives graph diagnostics", async () => {
    process.env.AI_FRONTDESK_GRAPH = "true";
    const { body } = await ask();

    // No session was mocked in, so this is an anonymous customer.
    expect(body.diagnostics).toBeUndefined();
  });
});
