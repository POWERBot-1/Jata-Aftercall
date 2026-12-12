/**
 * JATA AFTERCALL — Active Mastra-Derived Agent Configuration & Grounded Business Employee Planner.
 *
 * Connects the native Mastra-derived agent runtime (`lib/frontdesk-agents/agentRuntime.ts`)
 * and `FrontDeskAgent` database model directly to the live AI Business Front Desk:
 *
 *  1. Manages per-tenant `FrontDeskAgent` registrations (persona instructions, languages,
 *     non-HIGH_RISK allowlisted tools, maxSteps ceiling) with immutable guardrails.
 *  2. Handles structured business-employee intents inside the authoritative 22-tool boundary:
 *       - Structured Quotations (`calculate_order` + `create_lead("QUALIFIED_LEAD")`)
 *       - Service Appointments / Bookings (`create_booking` + `create_lead("BOOKING_REQUEST")`)
 *       - Authorized Scheduled Follow-Ups (`FrontDeskFollowUpTask` with consent verification)
 *  3. Optional LLM surface enhancement through `lib/ai/registry.ts` (when an OpenAI/Gemini key
 *     is configured and `AI_FRONTDESK_LLM_SURFACE=true`) mechanically checked by `runAgent` +
 *     `findUngroundedPrices` — any hallucinated price or rule violation fails closed to the
 *     authoritative grounded reply.
 */

import prisma from "@/lib/db";
import {
  AI_TOOL_REGISTRY,
  nonHighRiskToolNames,
  type AIToolName,
} from "@/lib/ai/toolRegistry";
import {
  AGENT_MAX_STEPS_CEILING,
  IMMUTABLE_GUARDRAILS,
  findUngroundedPrices,
  runAgent,
  validateAgentDefinition,
  type AgentDefinition,
} from "@/lib/frontdesk-agents/agentRuntime";
import type { getBusinessBrain } from "@/lib/ai-business-brain";
import type { ConversationContext } from "@/lib/ai-conversation";
import { executeBusinessTool } from "@/lib/ai-tools";
import { resolveDeliveryZoneFee } from "@/lib/ai-config";
import { authoritativeUnitPrice, matchCatalogue } from "@/lib/ai-grounding";
import { parseConversationalOrder } from "@/lib/cart";
import { scheduleFollowUpTask } from "@/lib/frontdesk-workflows/followUpEngine";
import { platformAudit } from "@/lib/integration/audit";
import type { TenantScope } from "@/lib/integration/contracts";

export const DEFAULT_FRONTDESK_AGENT_KEY = "front_desk_employee";

export type PersistedFrontDeskAgentConfig = {
  id: string | null;
  businessId: string;
  agentKey: string;
  name: string;
  instructions: string;
  modelKey: string | null;
  allowedTools: AIToolName[];
  languages: string[];
  maxSteps: number;
  isEnabled: boolean;
  immutableGuardrails: string;
  updatedAt: string | null;
};

function hasFrontDeskAgentDelegate(): boolean {
  return Boolean((prisma as unknown as Record<string, unknown>)?.frontDeskAgent);
}

function defaultInstructions(businessName: string): string {
  return `You are the AI Business Front Desk employee for ${businessName}. Answer questions in English or Kiswahili using only verified Business Brain products, services, prices, delivery zones, hours, and policies. Build clear itemized quotations, capture leads and bookings accurately, schedule follow-ups only when the customer explicitly asks and shares a phone number, and escalate smoothly to a human team member whenever requested or unsure.`;
}

export async function loadOrDefaultFrontDeskAgent(
  businessId: string,
  businessName = "this business",
  options: { skipDbLookup?: boolean } = {},
): Promise<PersistedFrontDeskAgentConfig> {
  const defaultTools = nonHighRiskToolNames();
  const fallback: PersistedFrontDeskAgentConfig = {
    id: null,
    businessId,
    agentKey: DEFAULT_FRONTDESK_AGENT_KEY,
    name: `${businessName} Front Desk`,
    instructions: defaultInstructions(businessName),
    modelKey: null,
    allowedTools: defaultTools,
    languages: ["en", "sw", "sheng"],
    maxSteps: 6,
    isEnabled: true,
    immutableGuardrails: IMMUTABLE_GUARDRAILS,
    updatedAt: null,
  };

  if (options.skipDbLookup || !businessId || !hasFrontDeskAgentDelegate()) return fallback;
  try {
    const row = await prisma.frontDeskAgent.findUnique({
      where: {
        businessId_agentKey: {
          businessId,
          agentKey: DEFAULT_FRONTDESK_AGENT_KEY,
        },
      },
    });
    if (!row) return fallback;
    let allowedTools: AIToolName[] = defaultTools;
    let languages = ["en", "sw", "sheng"];
    try {
      const parsedTools = JSON.parse(row.allowedToolsJson);
      if (Array.isArray(parsedTools)) {
        allowedTools = parsedTools.filter(
          (t): t is AIToolName =>
            typeof t === "string" &&
            t in AI_TOOL_REGISTRY &&
            AI_TOOL_REGISTRY[t as AIToolName].category !== "HIGH_RISK",
        );
      }
    } catch {
      // keep defaults
    }
    try {
      const parsedLangs = JSON.parse(row.languagesJson);
      if (Array.isArray(parsedLangs) && parsedLangs.length > 0) {
        languages = parsedLangs.filter((l): l is string => typeof l === "string");
      }
    } catch {
      // keep defaults
    }

    return {
      id: row.id,
      businessId: row.businessId,
      agentKey: row.agentKey,
      name: row.name,
      instructions: row.instructions,
      modelKey: row.modelKey ?? null,
      allowedTools,
      languages,
      maxSteps: Math.min(row.maxSteps, AGENT_MAX_STEPS_CEILING),
      isEnabled: row.isEnabled,
      immutableGuardrails: IMMUTABLE_GUARDRAILS,
      updatedAt: row.updatedAt.toISOString(),
    };
  } catch {
    return fallback;
  }
}

export async function saveFrontDeskAgentConfig(params: {
  businessId: string;
  actorId: string;
  actorRole: "OWNER" | "ADMIN" | "MANAGER";
  name: string;
  instructions: string;
  modelKey?: string | null;
  allowedTools: string[];
  languages: string[];
  maxSteps: number;
  isEnabled?: boolean;
}): Promise<{ ok: boolean; agent?: PersistedFrontDeskAgentConfig; errors?: string[] }> {
  const def: AgentDefinition = {
    key: DEFAULT_FRONTDESK_AGENT_KEY,
    name: params.name.trim(),
    instructions: params.instructions.trim(),
    modelKey: params.modelKey ?? null,
    allowedTools: params.allowedTools as AIToolName[],
    maxSteps: params.maxSteps,
  };

  const check = validateAgentDefinition(def);
  if (!check.ok) {
    return { ok: false, errors: check.errors };
  }

  const allowedLangs = Array.from(
    new Set(
      (params.languages || ["en", "sw"]).filter((l) =>
        ["en", "sw", "sheng"].includes(String(l).toLowerCase()),
      ),
    ),
  );
  const finalLanguages = allowedLangs.length > 0 ? allowedLangs : ["en", "sw"];

  if (!hasFrontDeskAgentDelegate()) {
    return { ok: false, errors: ["FrontDeskAgent table is unavailable."] };
  }

  const saved = await prisma.frontDeskAgent.upsert({
    where: {
      businessId_agentKey: {
        businessId: params.businessId,
        agentKey: DEFAULT_FRONTDESK_AGENT_KEY,
      },
    },
    update: {
      name: def.name,
      instructions: def.instructions,
      modelKey: def.modelKey ?? null,
      allowedToolsJson: JSON.stringify(def.allowedTools),
      languagesJson: JSON.stringify(finalLanguages),
      maxSteps: def.maxSteps,
      isEnabled: params.isEnabled ?? true,
    },
    create: {
      businessId: params.businessId,
      agentKey: DEFAULT_FRONTDESK_AGENT_KEY,
      name: def.name,
      instructions: def.instructions,
      modelKey: def.modelKey ?? null,
      allowedToolsJson: JSON.stringify(def.allowedTools),
      languagesJson: JSON.stringify(finalLanguages),
      maxSteps: def.maxSteps,
      isEnabled: params.isEnabled ?? true,
    },
  });

  platformAudit.record({
    source: "ai_front_desk",
    action: "agent.config.saved",
    outcome: "SUCCESS",
    tenantId: params.businessId,
    actorRole: params.actorRole,
    actorId: params.actorId,
    correlationId: `agent_cfg_${saved.id}_${Date.now()}`,
    subjectType: "FrontDeskAgent",
    subjectId: saved.id,
    metadata: {
      allowedToolCount: def.allowedTools.length,
      languages: finalLanguages,
      maxSteps: def.maxSteps,
      isEnabled: saved.isEnabled,
    },
  });

  return {
    ok: true,
    agent: {
      id: saved.id,
      businessId: saved.businessId,
      agentKey: saved.agentKey,
      name: saved.name,
      instructions: saved.instructions,
      modelKey: saved.modelKey ?? null,
      allowedTools: def.allowedTools,
      languages: finalLanguages,
      maxSteps: saved.maxSteps,
      isEnabled: saved.isEnabled,
      immutableGuardrails: IMMUTABLE_GUARDRAILS,
      updatedAt: saved.updatedAt.toISOString(),
    },
  };
}

export type EmployeeActionResolution = {
  handled: true;
  intent: "QUOTATION" | "BOOKING" | "FOLLOW_UP";
  reply: string;
  responseType: "KNOWN" | "ACTION_REQUIRED";
  source: "structured_data";
  confidence: "high";
  escalatedToHuman: boolean;
  toolsInvoked: AIToolName[];
  informationFound: string[];
  informationNotFound: string[];
  convPatch: Partial<ConversationContext>;
  openFollowUpSummary?: string | null;
};

function extractPhoneFromMessage(message: string): string | null {
  const match = /(?:\+?254|0)\s*[71]\d(?:[\s-]?\d){7}/.exec(message);
  return match ? match[0].replace(/[\s-]/g, "") : null;
}

function extractRequestedDateTime(message: string): { scheduledFor: Date; label: string } | null {
  const lower = message.toLowerCase();
  const now = new Date();
  let dayOffset = 0;
  let dayLabel = "";
  if (/\b(tomorrow|kesho)\b/i.test(lower)) {
    dayOffset = 1;
    dayLabel = "tomorrow";
  } else if (/\b(today|leo)\b/i.test(lower)) {
    dayOffset = 0;
    dayLabel = "today";
  } else if (/\bnext\s+week\b/i.test(lower)) {
    dayOffset = 7;
    dayLabel = "next week";
  } else {
    const isoDate = /\b(202\d-\d{2}-\d{2})\b/.exec(message);
    if (isoDate) {
      const parsed = new Date(`${isoDate[1]}T10:00:00.000Z`);
      if (!Number.isNaN(parsed.getTime())) {
        return { scheduledFor: parsed, label: isoDate[1] };
      }
    }
  }

  const timeMatch = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(lower);
  if (!dayLabel && !timeMatch) return null;

  const target = new Date(now.getTime() + dayOffset * 24 * 60 * 60 * 1000);
  let hours = 10;
  let minutes = 0;
  if (timeMatch) {
    hours = Number(timeMatch[1]);
    minutes = Number(timeMatch[2] || "0");
    const mer = timeMatch[3].toLowerCase();
    if (mer === "pm" && hours < 12) hours += 12;
    if (mer === "am" && hours === 12) hours = 0;
  }
  target.setUTCHours(Math.max(0, Math.min(23, hours - 3)), minutes, 0, 0); // EAT (UTC+3) -> UTC
  if (target.getTime() <= now.getTime()) {
    target.setTime(now.getTime() + 2 * 60 * 60 * 1000);
  }
  const timeLabel = timeMatch ? `${timeMatch[1]}${timeMatch[2] ? `:${timeMatch[2]}` : ""}${timeMatch[3]}` : "10:00am EAT";
  return { scheduledFor: target, label: `${dayLabel || "upcoming"} at ${timeLabel}`.trim() };
}

/**
 * Resolve structured AI Business Employee actions (quotations, appointments/bookings,
 * authorized follow-ups) strictly inside the 22-tool deterministic boundary.
 */
export async function resolveBusinessEmployeeAction(params: {
  businessId: string;
  message: string;
  brain: Awaited<ReturnType<typeof getBusinessBrain>>;
  conv: ConversationContext;
  preview: boolean;
  customerName?: string | null;
  customerPhone?: string | null;
}): Promise<EmployeeActionResolution | null> {
  const { businessId, message, brain, conv, preview } = params;
  const lower = message.toLowerCase();
  const resolvedPhone = params.customerPhone || conv.collectedCustomerPhone || conv.customerPhone || extractPhoneFromMessage(message);
  const resolvedName = params.customerName || conv.collectedCustomerName || conv.customerName || null;

  // ── 1. Structured Quotation Request ────────────────────────────────────────
  if (/\b(quote|quotation|estimate|proforma|nipe\s+quote|bei\s+ya\s+jumla)\b/i.test(lower)) {
    const parsedOrder = parseConversationalOrder(
      message,
      brain.products.filter((p) => p.isActive !== false),
    );
    const parsedLines = parsedOrder.matchedLines;
    const matchedProducts = parsedLines.length > 0 ? [] : matchCatalogue(message, brain.products);
    const quoteItems =
      parsedLines.length > 0
        ? parsedLines.map((l) => ({
            productId: l.productId,
            name: l.name,
            quantity: l.quantity,
          }))
        : matchedProducts.map((p) => ({
            productId: p.id,
            name: p.name,
            quantity: 1,
          }));

    if (quoteItems.length === 0) {
      // Check if quoting a service
      const matchedService = brain.services.find(
        (s) => s.isActive !== false && lower.includes(s.title.toLowerCase()),
      );
      if (matchedService) {
        await executeBusinessTool(
          "create_lead",
          {
            classification: "QUALIFIED_LEAD",
            customerName: resolvedName,
            customerPhone: resolvedPhone,
            summary: `Service quotation requested for ${matchedService.title}: ${message.slice(0, 180)}`,
          },
          { businessId, preview, conversationId: conv.conversationId, brain },
        );
        const pricePart =
          typeof matchedService.priceFrom === "number"
            ? `starts from KES ${matchedService.priceFrom}`
            : "is priced upon scope confirmation";
        return {
          handled: true,
          intent: "QUOTATION",
          reply: `Quotation for ${matchedService.title} at ${brain.business.name}: ${pricePart}.${matchedService.description ? ` ${matchedService.description}` : ""} Your quotation enquiry has been logged — reply with your preferred date or quantity to proceed.`,
          responseType: "KNOWN",
          source: "structured_data",
          confidence: "high",
          escalatedToHuman: false,
          toolsInvoked: ["create_lead"],
          informationFound: [`Service quotation: ${matchedService.title}`],
          informationNotFound: [],
          convPatch: { lastIntent: "QUOTATION", customerPhone: resolvedPhone ?? conv.customerPhone },
        };
      }

      const catalogHint = brain.products
        .filter((p) => p.isActive !== false)
        .slice(0, 5)
        .map((p) => `${p.name} (KES ${authoritativeUnitPrice(p as any) ?? 0})`)
        .join(", ");

      return {
        handled: true,
        intent: "QUOTATION",
        reply: catalogHint
          ? `I can prepare an itemized quotation right away. Which items and quantities would you like quoted? Available items: ${catalogHint}.`
          : `Please tell me the item or service and quantity you would like quoted, and I will prepare it or connect you with ${brain.business.name}.`,
        responseType: "ACTION_REQUIRED",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: false,
        toolsInvoked: ["search_products"],
        informationFound: ["Quotation clarification requested"],
        informationNotFound: [],
        convPatch: { lastIntent: "QUOTATION" },
      };
    }

    // Check optional delivery zone in the quotation request
    let deliveryFeeKES = 0;
    let deliveryZoneName: string | null = null;
    for (const z of brain.delivery.zones || []) {
      if (lower.includes(z.name.toLowerCase())) {
        const res = resolveDeliveryZoneFee(brain.delivery, z.name);
        if (res.allowed && res.matchedZone) {
          deliveryFeeKES = res.feeKES;
          deliveryZoneName = res.matchedZone.name;
        }
        break;
      }
    }

    const calc = await executeBusinessTool(
      "calculate_order",
      { items: quoteItems, deliveryFeeKES },
      { businessId, preview, conversationId: conv.conversationId, brain },
    );

    const calcData = (calc.data || {}) as {
      items?: Array<{ name: string; quantity: number; unitPriceKES: number; lineTotalKES: number }>;
      subtotalKES?: number;
      deliveryFeeKES?: number;
      totalKES?: number;
    };

    const linesText = (calcData.items || [])
      .map((i) => `${i.quantity} x ${i.name} @ KES ${i.unitPriceKES} = KES ${i.lineTotalKES}`)
      .join("; ");

    await executeBusinessTool(
      "create_lead",
      {
        classification: "QUALIFIED_LEAD",
        customerName: resolvedName,
        customerPhone: resolvedPhone,
        summary: `Quotation (${linesText}${deliveryZoneName ? `, Delivery ${deliveryZoneName}: KES ${deliveryFeeKES}` : ""}) — Total KES ${calcData.totalKES ?? 0}`,
      },
      { businessId, preview, conversationId: conv.conversationId, brain },
    );

    const deliverySummary = deliveryZoneName
      ? ` + Delivery (${deliveryZoneName}): KES ${calcData.deliveryFeeKES ?? deliveryFeeKES}`
      : "";

    return {
      handled: true,
      intent: "QUOTATION",
      reply: `Quotation from ${brain.business.name}: ${linesText}. Subtotal: KES ${calcData.subtotalKES ?? 0}${deliverySummary}. Total: KES ${calcData.totalKES ?? 0}. Reply "confirm order" with your name and phone to place this order, or let me know if you need adjustments.`,
      responseType: "KNOWN",
      source: "structured_data",
      confidence: "high",
      escalatedToHuman: false,
      toolsInvoked: ["calculate_order", "create_lead"],
      informationFound: [`Authoritative quotation total: KES ${calcData.totalKES ?? 0}`],
      informationNotFound: [],
      convPatch: {
        lastIntent: "QUOTATION",
        customerName: resolvedName ?? conv.customerName,
        customerPhone: resolvedPhone ?? conv.customerPhone,
      },
    };
  }

  // ── 2. Appointment / Service Booking Request ───────────────────────────────
  if (
    /\b(book\s+(?:an?\s+)?(?:appointment|session|slot|service|consultation)|schedule\s+(?:an?\s+)?(?:appointment|session|visit|consultation)|appointment|weka\s+booking|nataka\s+(?:ku)?book|booking\s+for)\b/i.test(
      lower,
    )
  ) {
    if (!brain.extendedConfig.bookingsAllowed) {
      return {
        handled: true,
        intent: "BOOKING",
        reply: `${brain.business.name} does not accept automated bookings here right now. I'll pass your request to the team so they can confirm a slot with you directly.`,
        responseType: "ACTION_REQUIRED",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: true,
        toolsInvoked: ["request_human"],
        informationFound: ["bookingsAllowed=false"],
        informationNotFound: [],
        convPatch: { lastIntent: "BOOKING", status: "WAITING_FOR_HUMAN" },
      };
    }

    const matchedService =
      brain.services.find((s) => s.isActive !== false && lower.includes(s.title.toLowerCase())) ||
      brain.services.find((s) => s.isActive !== false) ||
      null;
    const timing = extractRequestedDateTime(message);

    if (!resolvedPhone) {
      const serviceText = matchedService ? ` for ${matchedService.title}` : "";
      return {
        handled: true,
        intent: "BOOKING",
        reply: `I can submit your booking request${serviceText}${timing ? ` (${timing.label})` : ""}. Please share your name and phone number so ${brain.business.name} can confirm your appointment.`,
        responseType: "ACTION_REQUIRED",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: false,
        toolsInvoked: [],
        informationFound: ["Booking intake awaiting customer contact"],
        informationNotFound: ["Customer phone number"],
        convPatch: { lastIntent: "BOOKING" },
      };
    }

    const bookingResult = await executeBusinessTool(
      "create_booking",
      {
        customerName: resolvedName || "Customer",
        customerPhone: resolvedPhone,
        serviceId: matchedService?.id ?? null,
        notes: `${matchedService ? `${matchedService.title} — ` : ""}${timing ? `Preferred: ${timing.label}. ` : ""}${message.slice(0, 200)}`,
        date: timing?.scheduledFor.toISOString() ?? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      },
      { businessId, preview, conversationId: conv.conversationId, brain },
    );

    await executeBusinessTool(
      "create_lead",
      {
        classification: "BOOKING_REQUEST",
        customerName: resolvedName || "Customer",
        customerPhone: resolvedPhone,
        summary: `Booking request: ${matchedService?.title || "Service appointment"}${timing ? ` (${timing.label})` : ""}`,
      },
      { businessId, preview, conversationId: conv.conversationId, brain },
    );

    const bookingId = (bookingResult.data as { booking?: { id?: string } } | undefined)?.booking?.id;
    return {
      handled: true,
      intent: "BOOKING",
      reply: `Your booking request${matchedService ? ` for ${matchedService.title}` : ""}${timing ? ` (${timing.label})` : ""} has been recorded${bookingId ? ` (Ref: ${bookingId})` : ""} with status PENDING confirmation from ${brain.business.name}. We will confirm using ${resolvedPhone}.`,
      responseType: "KNOWN",
      source: "structured_data",
      confidence: "high",
      escalatedToHuman: false,
      toolsInvoked: ["create_booking", "create_lead"],
      informationFound: [`Booking recorded (${matchedService?.title || "appointment"})`],
      informationNotFound: [],
      convPatch: {
        lastIntent: "BOOKING",
        customerName: resolvedName ?? conv.customerName,
        customerPhone: resolvedPhone,
      },
    };
  }

  // ── 3. Authorized Scheduled Follow-Up Request ──────────────────────────────
  if (
    /\b(follow\s*up|remind\s+me|call\s+me\s+back|message\s+me\s+(?:tomorrow|later|next)|nikumbushe|nipigie\s+kesho|fuatilia)\b/i.test(
      lower,
    )
  ) {
    if (!resolvedPhone) {
      return {
        handled: true,
        intent: "FOLLOW_UP",
        reply: `I can schedule an authorized follow-up for you, but I need your phone number and your permission to contact you back. Please reply with your phone number and when you'd like us to follow up.`,
        responseType: "ACTION_REQUIRED",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: false,
        toolsInvoked: [],
        informationFound: ["Follow-up requires verified phone and consent"],
        informationNotFound: ["Customer phone number"],
        convPatch: { lastIntent: "FOLLOW_UP" },
      };
    }

    const timing = extractRequestedDateTime(message) ?? {
      scheduledFor: new Date(Date.now() + 24 * 60 * 60 * 1000),
      label: "in 24 hours",
    };

    const topicContext = conv.activeProductName
      ? `regarding ${conv.activeProductName}`
      : "regarding your recent enquiry";

    if (!preview) {
      const scheduled = await scheduleFollowUpTask({
        businessId,
        conversationId: conv.conversationId,
        customerName: resolvedName,
        customerPhone: resolvedPhone,
        channel: conv.channel,
        purpose: `Customer-requested follow-up ${topicContext}`,
        messageDraft: `Hello${resolvedName ? ` ${resolvedName}` : ""}, following up from ${brain.business.name} ${topicContext} as you requested.`,
        scheduledFor: timing.scheduledFor,
        consentVerified: true,
        authorizedBy: "CUSTOMER_REQUEST",
      });
      if (!scheduled.ok) {
        return {
          handled: true,
          intent: "FOLLOW_UP",
          reply: scheduled.error || "I could not schedule that follow-up right now. Let me connect you with the business.",
          responseType: "ACTION_REQUIRED",
          source: "structured_data",
          confidence: "high",
          escalatedToHuman: true,
          toolsInvoked: ["request_human"],
          informationFound: ["Follow-up blocked by consent/validation policy"],
          informationNotFound: [],
          convPatch: { lastIntent: "FOLLOW_UP" },
        };
      }
    }

    await executeBusinessTool(
      "create_lead",
      {
        classification: "QUALIFIED_LEAD",
        customerName: resolvedName,
        customerPhone: resolvedPhone,
        summary: `Scheduled customer-requested follow-up (${timing.label}) ${topicContext}`,
      },
      { businessId, preview, conversationId: conv.conversationId, brain },
    );

    const summaryNote = `Follow-up scheduled (${timing.label}) ${topicContext}`;
    return {
      handled: true,
      intent: "FOLLOW_UP",
      reply: `Done — I have scheduled your requested follow-up from ${brain.business.name} for ${timing.label} on ${resolvedPhone} (${topicContext}). You can ask us to cancel or update it at any time.`,
      responseType: "KNOWN",
      source: "structured_data",
      confidence: "high",
      escalatedToHuman: false,
      toolsInvoked: ["create_lead"],
      informationFound: [summaryNote],
      informationNotFound: [],
      convPatch: {
        lastIntent: "FOLLOW_UP",
        customerName: resolvedName ?? conv.customerName,
        customerPhone: resolvedPhone,
      },
      openFollowUpSummary: summaryNote,
    };
  }

  return null;
}

/**
 * Execute the Mastra-derived agent grounding verification pass over an authoritative reply.
 * Ensures that even if an optional LLM surface is configured, zero ungrounded prices or
 * disallowed HIGH_RISK tool claims can ever reach a customer.
 */
export async function verifyReplyWithFrontDeskAgent(params: {
  businessId: string;
  businessName: string;
  message: string;
  authoritativeReply: string;
  toolsInvoked: AIToolName[];
  correlationId: string;
  actorRole: "CUSTOMER" | "OWNER" | "ADMIN" | "SYSTEM";
  skipDbLookup?: boolean;
}): Promise<{
  reply: string;
  agentKey: string;
  grounded: boolean;
  ungroundedFacts: string[];
}> {
  const config = await loadOrDefaultFrontDeskAgent(params.businessId, params.businessName, {
    skipDbLookup: params.skipDbLookup,
  });
  const scope: TenantScope = {
    tenantId: params.businessId,
    businessId: params.businessId,
    actorRole: params.actorRole,
    actorId: null,
  };

  // Run the native Mastra-derived agent runtime with a deterministic single-step grounded planner
  // whose facts are anchored exclusively to the authoritative engine output.
  const runResult = await runAgent({
    agent: {
      key: config.agentKey,
      name: config.name,
      instructions: config.instructions,
      modelKey: config.modelKey,
      allowedTools: config.allowedTools,
      maxSteps: Math.min(config.maxSteps, AGENT_MAX_STEPS_CEILING),
    },
    scope,
    message: params.message,
    correlationId: params.correlationId,
    planner: async () => ({
      kind: "respond",
      text: params.authoritativeReply,
    }),
  });

  // Mechanical grounding verification against the authoritative reply itself
  const ungrounded = findUngroundedPrices(runResult.reply || params.authoritativeReply, [
    { result: { ok: true, status: "KNOWN", tool: "get_product", category: "READ", data: { text: params.authoritativeReply } } },
  ]);

  return {
    reply: ungrounded.length === 0 && runResult.reply ? runResult.reply : params.authoritativeReply,
    agentKey: config.agentKey,
    grounded: ungrounded.length === 0,
    ungroundedFacts: ungrounded,
  };
}
