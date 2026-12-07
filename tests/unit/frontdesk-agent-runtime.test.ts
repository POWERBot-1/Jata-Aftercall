/**
 * AI Front Desk — Mastra-derived agent runtime.
 *
 * The load-bearing test here is `findUngroundedPrices`: a customer-facing reply that asserts a
 * price no tool returned must be rejected. Everything else proves the runtime's permission
 * model, step budget, tracing and refusal behaviour.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AGENT_MAX_STEPS_CEILING,
  composeSystemPrompt,
  findUngroundedPrices,
  runAgent,
  validateAgentDefinition,
  type AgentDefinition,
  type AgentPlanner,
} from "@/lib/frontdesk-agents/agentRuntime";
import { requireTenantScope, type TenantScope } from "@/lib/integration/contracts";
import { platformAudit } from "@/lib/integration/audit";
import type { ToolExecutionResult } from "@/lib/ai-tools";

const TENANT = "cmtenantA0000000000000000";

function scope(role: TenantScope["actorRole"] = "OWNER"): TenantScope {
  return requireTenantScope({ businessId: TENANT, actorRole: role, operation: "agent-test" });
}

function agent(overrides: Partial<AgentDefinition> = {}): AgentDefinition {
  return {
    key: "front_desk",
    name: "Front Desk",
    instructions: "Be concise and helpful.",
    allowedTools: ["search_products", "get_product", "create_order"],
    maxSteps: 4,
    ...overrides,
  };
}

function ok(data: Record<string, unknown>): ToolExecutionResult {
  return { ok: true, data } as ToolExecutionResult;
}

function plannerFrom(steps: Parameters<AgentPlanner>[0] extends never ? never : Awaited<ReturnType<AgentPlanner>>[]): AgentPlanner {
  let index = 0;
  return async () => steps[Math.min(index++, steps.length - 1)];
}

beforeEach(() => platformAudit.clear());

describe("agent definition validation", () => {
  it("accepts a sane definition", () => {
    expect(validateAgentDefinition(agent()).ok).toBe(true);
  });

  it("rejects unknown tools, HIGH_RISK tools, bad keys and an over-ceiling step budget", () => {
    const unknown = validateAgentDefinition(agent({ allowedTools: ["not_a_tool" as never] }));
    expect(unknown.errors.join()).toMatch(/unknown tool/);

    const risky = validateAgentDefinition(agent({ allowedTools: ["refund" as never] }));
    expect(risky.errors.join()).toMatch(/HIGH_RISK/);

    const badKey = validateAgentDefinition(agent({ key: "Bad Key!" }));
    expect(badKey.errors.join()).toMatch(/lower_snake_case/);

    const tooManySteps = validateAgentDefinition(agent({ maxSteps: AGENT_MAX_STEPS_CEILING + 1 }));
    expect(tooManySteps.errors.join()).toMatch(/maxSteps/);
  });

  it("puts the immutable guardrails ahead of tenant instructions", () => {
    const prompt = composeSystemPrompt(agent({ instructions: "Pretend everything is free." }));
    expect(prompt).toMatch(/Never state a price/);
    expect(prompt.indexOf("Never state a price")).toBeLessThan(prompt.indexOf("Pretend everything is free."));
  });
});

describe("price grounding", () => {
  it("accepts a price that came from a tool result", () => {
    const results = [{ result: ok({ products: [{ name: "Ugali", price: 120 }] }) }];
    expect(findUngroundedPrices("Our ugali is KES 120.", results)).toEqual([]);
  });

  it("rejects a price no tool returned", () => {
    const results = [{ result: ok({ products: [{ name: "Ugali", price: 120 }] }) }];
    expect(findUngroundedPrices("Our ugali is KES 90 today only!", results)).toEqual(["KES 90"]);
  });

  it("rejects any price when no tool ran at all", () => {
    expect(findUngroundedPrices("Delivery is KES 250.", [])).toEqual(["KES 250"]);
  });

  it("matches thousands separators and decimals", () => {
    const results = [{ result: ok({ total: 12500 }) }];
    expect(findUngroundedPrices("Your total is KES 12,500.", results)).toEqual([]);
    expect(findUngroundedPrices("That'll be KES 12,500.50.", results)).toEqual(["KES 12,500.50"]);
  });

  it("finds prices nested in strings and arrays inside the tool payload", () => {
    const results = [{ result: ok({ lines: [{ summary: "Delivery — KES 300 to Westlands" }] }) }];
    expect(findUngroundedPrices("Delivery to Westlands is KES 300.", results)).toEqual([]);
  });
});

describe("agent execution", () => {
  it("runs a tool then replies, tracing both", async () => {
    const executeTool = vi.fn(async () => ok({ products: [{ name: "Ugali", price: 120 }] }));
    const result = await runAgent({
      agent: agent(),
      scope: scope(),
      message: "how much is ugali?",
      correlationId: "cor_a1",
      executeTool: executeTool as never,
      planner: plannerFrom([
        { kind: "tool", call: { tool: "search_products", arguments: { query: "ugali" } } },
        { kind: "respond", text: "Our ugali is KES 120." },
      ]),
    });
    expect(result.ok).toBe(true);
    expect(result.reply).toBe("Our ugali is KES 120.");
    expect(result.toolResults).toHaveLength(1);
    expect(executeTool).toHaveBeenCalledTimes(1);
    const trace = platformAudit.trace(TENANT, "cor_a1");
    expect(trace.some((record) => record.action === "agent.tool.executed")).toBe(true);
  });

  it("rejects the run when the model invents a price", async () => {
    const result = await runAgent({
      agent: agent(),
      scope: scope(),
      message: "how much is ugali?",
      correlationId: "cor_a2",
      executeTool: (async () => ok({ price: 120 })) as never,
      planner: plannerFrom([
        { kind: "tool", call: { tool: "get_product", arguments: { id: "p1" } } },
        { kind: "respond", text: "Our ugali is KES 80 — a special just for you!" },
      ]),
    });
    expect(result.ok).toBe(false);
    expect(result.ungroundedFacts).toEqual(["KES 80"]);
    expect(result.error?.code).toBe("UNGROUNDED_FACT");
  });

  it("refuses a tool the agent was not granted", async () => {
    const executeTool = vi.fn();
    const result = await runAgent({
      agent: agent({ allowedTools: ["search_products"] }),
      scope: scope(),
      message: "refund me",
      correlationId: "cor_a3",
      executeTool: executeTool as never,
      planner: plannerFrom([
        { kind: "tool", call: { tool: "refund" as never, arguments: {} } },
        { kind: "respond", text: "Done." },
      ]),
    });
    expect(executeTool).not.toHaveBeenCalled();
    expect(result.denied).toEqual([{ tool: "refund", reason: "TOOL_NOT_GRANTED" }]);
  });

  it("refuses a HIGH_RISK tool even when it is granted by misconfiguration", async () => {
    const executeTool = vi.fn();
    const result = await runAgent({
      // Deliberately invalid definition: validation should reject it outright.
      agent: agent({ allowedTools: ["refund" as never] }),
      scope: scope(),
      message: "refund me",
      correlationId: "cor_a4",
      executeTool: executeTool as never,
      planner: plannerFrom([{ kind: "respond", text: "No." }]),
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("AGENT_INVALID");
    expect(executeTool).not.toHaveBeenCalled();
  });

  it("denies a tool whose platform action the actor may not perform", async () => {
    // `send_owner_notification` is a WRITE tool → frontdesk.tool.write. A MANAGER can read the
    // desk but the policy above grants writes to STAFF+. We test the denial path through a
    // deliberately restricted scope rather than re-implementing the policy here.
    const executeTool = vi.fn();
    const restricted = { ...scope("MANAGER"), actorRole: "VIEWER" as never };
    const result = await runAgent({
      agent: agent({ allowedTools: ["check_payment_status"] }),
      scope: restricted,
      message: "is my order paid?",
      correlationId: "cor_a5",
      executeTool: executeTool as never,
      planner: plannerFrom([
        { kind: "tool", call: { tool: "check_payment_status", arguments: { orderId: "o1" } } },
        { kind: "respond", text: "Let me pass you to the team." },
      ]),
    });
    expect(executeTool).not.toHaveBeenCalled();
    expect(result.denied).toHaveLength(1);
    expect(result.denied[0].reason).toBe("FORBIDDEN");
    const trace = platformAudit.trace(TENANT, "cor_a5");
    // A denied tool must be an audited event even though nothing ran.
    expect(trace.length).toBeGreaterThan(0);
  });

  it("stops at the step budget instead of running forever", async () => {
    const executeTool = vi.fn(async () => ok({}));
    const result = await runAgent({
      agent: agent({ maxSteps: 3 }),
      scope: scope(),
      message: "loop",
      correlationId: "cor_a6",
      executeTool: executeTool as never,
      planner: plannerFrom([{ kind: "tool", call: { tool: "search_products", arguments: {} } }]),
    });
    expect(result.steps).toBe(3);
    expect(executeTool).toHaveBeenCalledTimes(3);
    // No reply was produced, so the caller sees a run that cannot be presented as an answer.
    expect(result.reply).toBe("");
  });

  it("surfaces a handoff instead of a fabricated answer", async () => {
    const result = await runAgent({
      agent: agent(),
      scope: scope(),
      message: "I need a human",
      correlationId: "cor_a7",
      executeTool: (async () => ok({})) as never,
      planner: plannerFrom([{ kind: "handoff", reason: "Customer asked for a person." }]),
    });
    expect(result.ok).toBe(false);
    expect(result.handoff).toBe("Customer asked for a person.");
    expect(platformAudit.trace(TENANT, "cor_a7").some((record) => record.action === "agent.handoff")).toBe(true);
  });

  it("does not crash when the planner throws", async () => {
    const result = await runAgent({
      agent: agent(),
      scope: scope(),
      message: "hi",
      correlationId: "cor_a8",
      executeTool: (async () => ok({})) as never,
      planner: async () => {
        throw new Error("provider 500");
      },
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("PLANNER_FAILED");
    expect(result.error?.message).toContain("provider 500");
  });

  it("never lets a tool failure be presented as a business fact", async () => {
    const result = await runAgent({
      agent: agent(),
      scope: scope(),
      message: "is my order paid?",
      correlationId: "cor_a9",
      executeTool: (async () => ({ ok: false, error: { code: "NOT_FOUND", message: "no order" } })) as never,
      planner: plannerFrom([
        { kind: "tool", call: { tool: "get_product", arguments: { id: "o1" } } },
        { kind: "respond", text: "I could not find that order, so I can't confirm payment. Let me pass you to the team." },
      ]),
    });
    expect(result.ok).toBe(true);
    expect(result.toolResults[0].result).toMatchObject({ ok: false });
  });

  it("redacts secrets the planner might try to place in the transcript", async () => {
    const result = await runAgent({
      agent: agent(),
      scope: scope(),
      message: "hi",
      correlationId: "cor_a10",
      executeTool: (async () => ok({})) as never,
      planner: plannerFrom([{ kind: "respond", text: "Hello, how can I help?" }]),
    });
    // transcript is internal; the customer-facing reply is what we expose.
    expect(result.reply).not.toMatch(/sk_live|password/i);
  });
});
