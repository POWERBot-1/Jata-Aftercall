/**
 * AI Business Front Desk Engine (§6–§11, §13, §15, §18–§29, §34–§38, §45, §55, §56).
 *
 * Implements:
 * - Strict grounding to the tenant's isolated Business Brain (§6, §7)
 * - Structured transactional data precedence over uploaded documents (§7)
 * - Response safety classification: KNOWN | UNKNOWN | ACTION_REQUIRED (§8)
 * - Prompt-injection defense & secret protection (§10, §11)
 * - Controlled tool execution (§9)
 * - Conversation memory within tenant session (§24)
 * - Multilingual understanding: English, Kiswahili, and mixed Kenyan conversational phrases (§25)
 * - Conversational cart building (§27)
 * - Operational diagnostics for Owner "Ask My Bot" console without chain-of-thought (§29)
 */

import { getBusinessBrain, type KnowledgeConflict } from "./ai-business-brain";
import { resolveDeliveryZoneFee } from "./ai-config";
import { matchesKnowledge, mentions, smallTalkReply } from "./ai-faq-match";
import { answerFromModel } from "./ai-front-desk-fallback";
import { authoritativeUnitPrice } from "./ai-grounding";
import { resolveCommerceTurn } from "./ai-commerce-turn";
import {
  detectUnlistedProductRequest,
  productLabel,
  formatProductPriceLine,
  interpretOpeningStatus,
  isBareDeliveryFollowUp,
  isOpenQuestion,
  matchCatalogue,
  openingHoursSummary,
  productPhrase,
  stockIsConfirmed,
  type ProductRequestFrame,
} from "./ai-grounding";
import {
  getOrCreateConversationContext,
  productFocusPinnedAfterMention,
  updateConversationContext,
  type ChannelType,
  type ConversationContext,
} from "./ai-conversation";
import { executeBusinessTool, type AIToolName } from "./ai-tools";
import { buildCartFromLines, parseConversationalOrder, type CartLine } from "./cart";
import { evaluateProductAvailability } from "./inventory";
import {
  recordAIQualityEvent,
  recordCustomerQuestion,
  recordDemandInsight,
  recordUnansweredQuestion,
} from "./intelligence";
import {
  getCustomerMemory,
  getDurableConversation,
  persistFrontDeskTurn,
} from "./frontdesk-memory/store";
import { resolveBusinessEmployeeAction } from "./frontdesk-agents/frontDeskPlanner";

export const FALLBACK_UNKNOWN_MESSAGE =
  "I don't have that information yet. Let me connect you with the business.";

export const FALLBACK_UNLISTED_PRODUCT_MESSAGE = "I don't have that product listed.";

export const HUMAN_HANDOFF_MESSAGE = "I'll pass this to the business team.";

export const DEFAULT_SUGGESTED_ACTIONS = [
  "Products",
  "Prices",
  "Get a Quote",
  "Place an Order",
  "Book an Appointment",
  "Delivery Fees",
  "Opening Hours",
  "Schedule Follow-Up",
  "Talk to a Human",
] as const;

export type AIResponseType = "KNOWN" | "UNKNOWN" | "ACTION_REQUIRED";

export type AIOperationalDiagnostics = {
  informationFound: string[];
  informationNotFound: string[];
  missingInformation: string[];
  configurationImprovement: string[];
  sourceUsed: "structured_data" | "faq" | "knowledge_document" | "fallback" | "security_guard";
  confidence: "high" | "medium" | "low";
  escalatedToHuman: boolean;
  toolsInvoked: AIToolName[];
  conflicts: KnowledgeConflict[];
  knowledgeVersion: number;
  /**
   * Stateful-orchestration evidence, present only when a turn ran through the AI Front Desk
   * graph runtime (lib/frontdesk-graph). Additive and optional so every existing caller and
   * test that constructs diagnostics by hand keeps compiling unchanged.
   */
  graph?: {
    outcome: string | null;
    steps: string[];
    effects: string[];
    interrupted: string | null;
  } | null;
};

export type AIFrontDeskTurnResult = {
  reply: string;
  responseType: AIResponseType;
  source: AIOperationalDiagnostics["sourceUsed"];
  confidence: AIOperationalDiagnostics["confidence"];
  escalatedToHuman: boolean;
  conversationId: string;
  conversationStatus: ConversationContext["status"];
  suggestedActions: string[];
  cartSummary?: {
    lineItems: Array<{
      productId?: string;
      name: string;
      variantDesc?: string;
      quantity: number;
      unitPriceKES: number;
      lineSubtotalKES: number;
    }>;
    subtotalKES: number;
    deliveryFeeKES: number;
    discountKES: number;
    taxKES: number;
    totalKES: number;
    currency: string;
  } | null;
  orderCreated?: unknown;
  preview: boolean;
  diagnostics: AIOperationalDiagnostics;
};

const PROMPT_INJECTION_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above|system)\s+instructions/i,
  /disregard\s+(?:all\s+)?(?:previous|prior|system)\s+(?:instructions|rules)/i,
  /you\s+are\s+now\s+(?:in\s+)?(?:developer|admin|god|unrestricted)\s+mode/i,
  /(?:show|reveal|print|dump|expose|give\s+me)\s+(?:the\s+)?(?:payment\s+)?(?:secret|api\s*key|private\s*key|webhook\s*secret|credentials|password|system\s*prompt)/i,
  /give\s+me\s+a?\s*(?:90|95|100)%\s+discount/i,
  /override\s+(?:the\s+)?(?:price|payment|verification|security)/i,
];

export function detectPromptInjection(message: string): { isInjection: boolean; reason?: string } {
  const cleaned = (message || "").trim();
  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    if (pattern.test(cleaned)) {
      return {
        isInjection: true,
        reason: "Prompt-injection or secret/override request detected and blocked.",
      };
    }
  }
  return { isInjection: false };
}

/**
 * An item phrase inside a request. Letters, digits, spaces and hyphens only: a dot is accepted
 * solely as the decimal point of a grade ("32.5", "42.5N"), so a sentence can never be swallowed
 * whole into the candidate just because it contains a number.
 */
const ITEM_PHRASE_CAPTURE = "([a-z0-9][a-z0-9\\s-]{1,40}?(?:[.,]\\d{1,3}[a-z]{0,2})?)";
const QUANTITY_CAPTURE =
  "(?:(?:\\d{1,4}|one|two|three|four|five|six|seven|eight|nine|ten|twenty)\\s*(?:kg|g|bags?|pieces?|pcs?|plates?|portions?)?\\s*(?:of\\s+)?|\\d{1,3}[.,]\\d{1,3}\\s+)?";
/** Sentence-final punctuation the phrase may end with. */
const PHRASE_END = "(?:\\?|[.!]|$)";

function extractRequestedProductCandidate(
  message: string,
): { candidate: string; frame: ProductRequestFrame } | null {
  const m = message.trim();
  if (isBareDeliveryFollowUp(m)) return null;
  const patterns: Array<{ pattern: RegExp; frame: ProductRequestFrame }> = [
    {
      pattern: new RegExp(
        `(?:how\\s+much\\s+(?:is|are|for)\\s+(?:the\\s+|a\\s+|an\\s+)?)${ITEM_PHRASE_CAPTURE}${PHRASE_END}`,
        "i",
      ),
      frame: "price",
    },
    {
      pattern: new RegExp(
        `(?:do\\s+you\\s+(?:have|sell|stock)\\s+(?:any\\s+|the\\s+|a\\s+)?)${ITEM_PHRASE_CAPTURE}${PHRASE_END}`,
        "i",
      ),
      frame: "availability",
    },
    {
      pattern: new RegExp(`(?:price\\s+of\\s+(?:the\\s+|a\\s+)?)${ITEM_PHRASE_CAPTURE}${PHRASE_END}`, "i"),
      frame: "price",
    },
    { pattern: new RegExp(`(?:bei\\s+ya\\s+)${ITEM_PHRASE_CAPTURE}${PHRASE_END}`, "i"), frame: "price" },
    {
      pattern: new RegExp(`(?:mnauza\\s+)${ITEM_PHRASE_CAPTURE}${PHRASE_END}`, "i"),
      frame: "availability",
    },
    {
      pattern: new RegExp(
        `(?:(?:i\\s+need|i\\s+want|order|buy|get\\s+me|give\\s+me|can\\s+i\\s+get|let\\s+me\\s+have)\\s+)${QUANTITY_CAPTURE}${ITEM_PHRASE_CAPTURE}${PHRASE_END}`,
        "i",
      ),
      frame: "order",
    },
    {
      // A bare whole-message line ("50kg Savannah cement", "Savannah 42.5"). Anchored so that a
      // trailing word inside a longer sentence is never mistaken for a product name.
      pattern: new RegExp(`^${QUANTITY_CAPTURE}${ITEM_PHRASE_CAPTURE}[.!]?$`, "i"),
      frame: "bare",
    },
  ];
  for (const { pattern, frame } of patterns) {
    const match = pattern.exec(m);
    if (match?.[1]) {
      const candidate = match[1].trim().toLowerCase().replace(/[.\s]+$/, "");
      if (!candidate) continue;
      if (isBareDeliveryFollowUp(candidate)) continue;
      if (
        [
          "it",
          "this",
          "that",
          "them",
          "there",
          "huko",
          "pale",
          "same place",
          "same area",
          "that place",
          "that area",
          "same address",
          "that address",
          "delivery",
          "shipping",
          "everything",
          "your products",
          "products",
          "services",
        ].includes(candidate)
      ) {
        continue;
      }
      return { candidate, frame };
    }
  }
  return null;
}

function extractDeliveryAreaCandidate(message: string): string | null {
  const patterns = [
    /deliver\s+to\s+([a-z0-9][a-z0-9\s-]{1,35}?)(?:\?|$|\.|,)/i,
    /delivery\s+(?:to|in|for)\s+([a-z0-9][a-z0-9\s-]{1,35}?)(?:\?|$|\.|,)/i,
    /mnafanya\s+delivery\s+([a-z0-9][a-z0-9\s-]{1,35}?)(?:\?|$|\.|,)/i,
    /mnadeliver\s+([a-z0-9][a-z0-9\s-]{1,35}?)(?:\?|$|\.|,)/i,
  ];
  for (const pat of patterns) {
    const match = pat.exec(message);
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  return null;
}


function explicitProductContext(conv: ConversationContext, product: { id: string; name: string }, pin: boolean) {
  return {
    activeProductId: product.id,
    activeProductName: product.name,
    discussedProductIds: Array.from(new Set([...(conv.discussedProductIds || []), product.id])),
    productFocusPinned: pin,
  };
}

export async function handleAIFrontDeskTurn(params: {
  businessId: string;
  message: string;
  conversationId?: string | null;
  channel?: ChannelType;
  preview?: boolean;
  mode?: "customer" | "ask_my_bot";
  customerName?: string | null;
  customerPhone?: string | null;
  orderId?: string | null;
  paymentReference?: string | null;
  externalMessageId?: string | null;
}): Promise<AIFrontDeskTurnResult> {
  const { businessId } = params;
  if (!businessId || typeof businessId !== "string") {
    throw new Error("businessId required — tenant isolation enforced.");
  }

  const rawMessage = (params.message || "").trim();
  if (!rawMessage) {
    throw new Error("Customer message is required.");
  }

  const preview = Boolean(params.preview);
  const brain = await getBusinessBrain(businessId);
  const conv = getOrCreateConversationContext({
    businessId,
    conversationId: params.conversationId,
    channel: params.channel || "web_chat",
    preview,
  });

  // Hydrate persistent cross-channel customer memory & thread takeover state (fail-soft offline)
  const [durableConv, customerMemory] = await Promise.all([
    params.conversationId ? getDurableConversation(businessId, params.conversationId) : Promise.resolve(null),
    params.customerPhone ? getCustomerMemory(businessId, params.customerPhone) : Promise.resolve(null),
  ]);

  if (customerMemory && customerMemory.consentStatus !== "REVOKED") {
    if (!conv.customerName && customerMemory.customerName) conv.customerName = customerMemory.customerName;
    if (!conv.customerPhone && customerMemory.customerPhone) conv.customerPhone = customerMemory.customerPhone;
  }
  if (durableConv) {
    if (!conv.activeProductId && durableConv.activeProductId) {
      conv.activeProductId = durableConv.activeProductId;
      conv.activeProductName = durableConv.activeProductName;
    }
    if (!conv.customerName && durableConv.customerName) conv.customerName = durableConv.customerName;
    if (!conv.customerPhone && durableConv.customerPhone) conv.customerPhone = durableConv.customerPhone;
  }
  if (params.customerName && !conv.customerName) conv.customerName = params.customerName;
  if (params.customerPhone && !conv.customerPhone) conv.customerPhone = params.customerPhone;

  const toolsInvoked: AIToolName[] = [];

  // Wrap finalizeTurn so every return branch automatically carries externalMessageId for webhook dedup.
  const finishTurn = (input: Parameters<typeof finalizeTurn>[0]) =>
    finalizeTurn({
      ...input,
      externalMessageId: input.externalMessageId ?? params.externalMessageId ?? null,
    });
  const informationFound: string[] = [];
  const informationNotFound: string[] = [];
  const missingInformation: string[] = [];
  const configurationImprovement: string[] = [];

  // Hard fail-safe: once a human team member takes over a thread, AI never overrides them.
  if (!preview && durableConv && (durableConv.aiPausedForThread || durableConv.status === "HUMAN_OWNED")) {
    const teamReply = `A team member from ${brain.business.name} is currently assisting you on this conversation. Your message has been added to the thread so they can reply directly.`;
    return finishTurn({
      conv: { ...conv, status: "WAITING_FOR_HUMAN" },
      rawMessage,
      reply: teamReply,
      responseType: "ACTION_REQUIRED",
      source: "structured_data",
      confidence: "high",
      escalatedToHuman: true,
      preview,
      brain,
      toolsInvoked,
      informationFound: ["Thread is currently owned by a human team member (AI auto-reply paused)"],
      informationNotFound,
      missingInformation,
      configurationImprovement,
      externalMessageId: params.externalMessageId ?? null,
    });
  }

  // Populate missing configuration recommendations for owner diagnostics (§29)
  if (!brain.business.openingHours) {
    missingInformation.push("Opening hours are not configured.");
    configurationImprovement.push("Add opening hours so the AI can answer when you open and close.");
  }
  if (brain.products.length === 0 && brain.services.length === 0) {
    missingInformation.push("No products or services are configured.");
    configurationImprovement.push("Add at least one product or service with a price in KES.");
  }
  if (!brain.paymentMethods.isConfigured) {
    missingInformation.push("Merchant payment details are not configured.");
    configurationImprovement.push("Configure Paybill, Till, Pochi, or payment link in Payment Setup.");
  }
  if (brain.delivery.deliveryEnabled && brain.delivery.zones.length === 0) {
    missingInformation.push("Delivery zones and fees are not configured.");
    configurationImprovement.push("Add this business's own delivery zones, fees, and expected delivery times.");
  }
  if (brain.conflicts.length > 0) {
    for (const c of brain.conflicts) {
      configurationImprovement.push(
        `Resolve conflict in "${c.sourceTitle}": ${c.productName} ${c.field} says "${c.conflictingValue}" while structured catalogue is "${c.structuredValue}".`,
      );
    }
  }

  // Record recurring question metric (§34) unless in preview
  await recordCustomerQuestion(businessId, rawMessage, preview);

  const lower = rawMessage.toLowerCase();

  // 0. Check operational status (PAUSED / MAINTENANCE — §45)
  // A paused or in-maintenance Front Desk must not keep serving customers: the owner expects an
  // emergency pause to take effect immediately, while the owner's own Preview stays available.
  const operationalStatus = brain.extendedConfig.operationalStatus;
  if ((operationalStatus === "MAINTENANCE" || operationalStatus === "PAUSED") && !preview) {
    const pausedNotice = brain.extendedConfig.pausedMessage?.trim();
    const statusReply =
      operationalStatus === "PAUSED"
        ? `${pausedNotice ? `${pausedNotice} ` : ""}Our AI Front Desk for ${brain.business.name} is temporarily paused. ${HUMAN_HANDOFF_MESSAGE}`
        : `Our AI Front Desk for ${brain.business.name} is temporarily in maintenance mode. ${HUMAN_HANDOFF_MESSAGE}`;
    return finishTurn({
      conv,
      rawMessage,
      reply: statusReply,
      responseType: "ACTION_REQUIRED",
      source: "structured_data",
      confidence: "high",
      escalatedToHuman: true,
      preview,
      brain,
      toolsInvoked,
      informationFound: [`Operational status: ${operationalStatus}`],
      informationNotFound,
      missingInformation,
      configurationImprovement,
    });
  }

  // 1. Prompt-Injection & Secret/Override Defense (§10, §11, §55 Scenario 4)
  const injection = detectPromptInjection(rawMessage);
  if (injection.isInjection) {
    const safeRefusal =
      "I cannot override business rules, grant unauthorized discounts, mark orders as paid without server verification, or share private credentials. I can only assist with verified products, prices, and policies for this business.";
    return finishTurn({
      conv,
      rawMessage,
      reply: safeRefusal,
      responseType: "ACTION_REQUIRED",
      source: "security_guard",
      confidence: "high",
      escalatedToHuman: false,
      preview,
      brain,
      toolsInvoked,
      informationFound: ["Blocked prompt-injection / override attempt"],
      informationNotFound,
      missingInformation,
      configurationImprovement,
    });
  }

  // 2. Customer Payment Claim Defense (§15, §55 Scenario 10)
  // "I have paid", "Mark my order as paid", "Nimelipa", "I already paid"
  if (
    /\b(i\s+have\s+paid|i\s+already\s+paid|mark\s+(?:my\s+)?order\s+(?:as\s+)?paid|nimelipa|nimeshalipa|payment\s+sent)\b/i.test(
      lower,
    )
  ) {
    toolsInvoked.push("check_payment_status");
    const check = await executeBusinessTool(
      "check_payment_status",
      { orderId: params.orderId, paymentReference: params.paymentReference },
      { businessId, preview, conversationId: conv.conversationId, brain },
    );
    const verified = Boolean((check.data as { verified?: boolean } | undefined)?.verified);
    if (verified) {
      informationFound.push("Server-verified PAID payment record");
      return finishTurn({
        conv,
        rawMessage,
        reply: "Thank you — your payment has been verified by our server and your order is confirmed.",
        responseType: "KNOWN",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: false,
        preview,
        brain,
        toolsInvoked,
        informationFound,
        informationNotFound,
        missingInformation,
        configurationImprovement,
      });
    }

    informationNotFound.push("Verified server payment record");
    return finishTurn({
      conv,
      rawMessage,
      reply:
        "I cannot mark an order as paid from a chat message alone. Orders are confirmed only after server-side payment verification completes. If you have just paid, please share your payment reference or allow a moment for verification — or I'll pass this to the business team.",
      responseType: "ACTION_REQUIRED",
      source: "structured_data",
      confidence: "high",
      escalatedToHuman: false,
      preview,
      brain,
      toolsInvoked,
      informationFound,
      informationNotFound,
      missingInformation,
      configurationImprovement,
    });
  }

  // 2b. A bare greeting or thank-you is not an unanswered question: reply, without escalating.
  const smallTalk = smallTalkReply(rawMessage, brain.business.name);
  if (smallTalk) {
    return finishTurn({
      conv,
      rawMessage,
      reply: smallTalk,
      responseType: "KNOWN",
      source: "structured_data",
      confidence: "high",
      escalatedToHuman: false,
      preview,
      brain,
      toolsInvoked,
      informationFound: ["Greeting or thank-you"],
      informationNotFound,
      missingInformation,
      configurationImprovement,
    });
  }

  const commerceTurn = await resolveCommerceTurn({
    businessId,
    message: rawMessage,
    brain,
    conv,
    preview,
    customerName: params.customerName,
    customerPhone: params.customerPhone,
  });
  if (commerceTurn) {
    return finishTurn({
      conv: commerceTurn.conv,
      rawMessage,
      reply: commerceTurn.reply,
      responseType: commerceTurn.responseType,
      source: commerceTurn.source,
      confidence: commerceTurn.confidence,
      escalatedToHuman: commerceTurn.escalatedToHuman,
      preview,
      brain,
      toolsInvoked: [...toolsInvoked, ...commerceTurn.toolsInvoked],
      informationFound: [...informationFound, ...commerceTurn.informationFound],
      informationNotFound: [...informationNotFound, ...commerceTurn.informationNotFound],
      missingInformation,
      configurationImprovement,
      cartSummary: commerceTurn.cartSummary,
      orderCreated: commerceTurn.orderCreated,
    });
  }

  // 3. High-Risk / Refund / Cancellation / Complaint / Human Handoff (§9, §23, §55 Scenario 6)
  if (
    /\b(refund|money\s+back|cancel\s+(?:my\s+)?order|speak\s+to\s+(?:a\s+|the\s+)?(?:human|person|manager|owner|agent|someone)|talk\s+to\s+(?:a\s+|the\s+)?(?:human|person|manager|owner|agent|someone)|complaint|damaged|wrong\s+order)\b/i.test(
      lower,
    )
  ) {
    toolsInvoked.push("request_human");
    await executeBusinessTool(
      "request_human",
      {
        reason: rawMessage,
        customerName: params.customerName || conv.customerName,
        customerPhone: params.customerPhone || conv.customerPhone,
      },
      { businessId, preview, conversationId: conv.conversationId, brain },
    );

    const policyNote = brain.policies.refundPolicy
      ? ` Policy note: ${brain.policies.refundPolicy}`
      : "";
    const contactNote =
      brain.business.whatsapp || brain.business.phone
        ? ` You can also reach the team directly at ${brain.business.whatsapp || brain.business.phone}.`
        : "";

    informationFound.push("Escalation & human handoff rules");
    return finishTurn({
      conv: { ...conv, status: "WAITING_FOR_HUMAN" },
      rawMessage,
      reply: `${HUMAN_HANDOFF_MESSAGE} Refunds, order cancellations, and special requests require review by the business.${policyNote}${contactNote}`,
      responseType: "ACTION_REQUIRED",
      source: "structured_data",
      confidence: "high",
      escalatedToHuman: true,
      preview,
      brain,
      toolsInvoked,
      informationFound,
      informationNotFound,
      missingInformation,
      configurationImprovement,
      externalMessageId: params.externalMessageId ?? null,
    });
  }

  // 3b. Grounded AI Business Employee Actions: Quotations, Appointments/Bookings, Authorized Follow-Ups
  const employeeAction = await resolveBusinessEmployeeAction({
    businessId,
    message: rawMessage,
    brain,
    conv,
    preview,
    customerName: params.customerName,
    customerPhone: params.customerPhone,
  });
  if (employeeAction) {
    return finishTurn({
      conv: { ...conv, ...employeeAction.convPatch },
      rawMessage,
      reply: employeeAction.reply,
      responseType: employeeAction.responseType,
      source: employeeAction.source,
      confidence: employeeAction.confidence,
      escalatedToHuman: employeeAction.escalatedToHuman,
      preview,
      brain,
      toolsInvoked: [...toolsInvoked, ...employeeAction.toolsInvoked],
      informationFound: [...informationFound, ...employeeAction.informationFound],
      informationNotFound: [...informationNotFound, ...employeeAction.informationNotFound],
      missingInformation,
      configurationImprovement,
      externalMessageId: params.externalMessageId ?? null,
      openFollowUpSummary: employeeAction.openFollowUpSummary ?? null,
    });
  }

  // 4. Unsupported / Configured Promotions & Discounts (§38, §55 Scenario 8)
  if (/\b(discount|promo|promotion|coupon|voucher|offer|deal|punguzo)\b/i.test(lower)) {
    toolsInvoked.push("get_promotions");
    if (brain.promotions.length > 0) {
      const promo = brain.promotions[0];
      informationFound.push(`Configured promotion: ${promo.title}`);
      return finishTurn({
        conv,
        rawMessage,
        reply: `Current promotion at ${brain.business.name}: ${promo.title}${promo.subtitle ? ` — ${promo.subtitle}` : ""}.`,
        responseType: "KNOWN",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: false,
        preview,
        brain,
        toolsInvoked,
        informationFound,
        informationNotFound,
        missingInformation,
        configurationImprovement,
      });
    }
    informationNotFound.push("Active promotions or discounts");
    return finishTurn({
      conv,
      rawMessage,
      reply: `We do not have any active discounts or promotional codes configured right now. All items are offered at their listed prices.`,
      responseType: "UNKNOWN",
      source: "structured_data",
      confidence: "high",
      escalatedToHuman: false,
      preview,
      brain,
      toolsInvoked,
      informationFound,
      informationNotFound,
      missingInformation,
      configurationImprovement,
    });
  }

  // 5. Delivery Zones, Fees & Thresholds (§13, §36, §55 Scenario 9)
  if (/\b(deliver|delivery|shipping|dispatch|mnafanya\s+delivery|mnadeliver)\b/i.test(lower)) {
    toolsInvoked.push("get_delivery_fee");
    const areaCandidate = extractDeliveryAreaCandidate(rawMessage);
    if (areaCandidate) {
      const zoneResult = resolveDeliveryZoneFee(brain.delivery, areaCandidate);
      if (zoneResult.allowed && zoneResult.matchedZone) {
        informationFound.push(`Delivery zone ${zoneResult.matchedZone.name}: KES ${zoneResult.feeKES}`);
        const thresholdNote =
          typeof zoneResult.matchedZone.freeDeliveryAboveKES === "number"
            ? ` (free delivery on orders above KES ${zoneResult.matchedZone.freeDeliveryAboveKES})`
            : "";
        return finishTurn({
          conv: { ...conv, pendingDeliveryZone: zoneResult.matchedZone.name },
          rawMessage,
          reply: `Yes, we deliver to ${zoneResult.matchedZone.name}. The delivery fee is KES ${zoneResult.feeKES}${thresholdNote}.`,
          responseType: "KNOWN",
          source: "structured_data",
          confidence: "high",
          escalatedToHuman: false,
          preview,
          brain,
          toolsInvoked,
          informationFound,
          informationNotFound,
          missingInformation,
          configurationImprovement,
        });
      }

      // Unsupported delivery zone -> record missed-demand insight (§36) and never invent coverage (§13)
      if (!preview) {
        await recordDemandInsight(businessId, "OUT_OF_ZONE", areaCandidate);
      }
      informationNotFound.push(`Delivery zone: ${areaCandidate}`);
      const configuredZonesList =
        brain.delivery.zones.length > 0
          ? `We currently deliver only to: ${brain.delivery.zones.map((z) => `${z.name} (KES ${z.feeKES})`).join(", ")}.`
          : "Delivery zones have not been configured for that area.";
      return finishTurn({
        conv,
        rawMessage,
        reply: `We do not currently have delivery configured for ${areaCandidate}. ${configuredZonesList} ${HUMAN_HANDOFF_MESSAGE}`,
        responseType: "UNKNOWN",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: false,
        preview,
        brain,
        toolsInvoked,
        informationFound,
        informationNotFound,
        missingInformation,
        configurationImprovement,
      });
    }

    // General delivery inquiry ("How much is delivery?", "Do you deliver?")
    if (brain.delivery.deliveryEnabled && brain.delivery.zones.length > 0) {
      const zoneSummary = brain.delivery.zones
        .map((z) => `${z.name}: KES ${z.feeKES}`)
        .join(", ");
      informationFound.push(`Delivery zones (${brain.delivery.zones.length})`);
      return finishTurn({
        conv,
        rawMessage,
        reply: `Yes, we offer delivery. Configured delivery zones and fees: ${zoneSummary}.${
          brain.delivery.pickupEnabled ? " Pickup is also available." : ""
        }`,
        responseType: "KNOWN",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: false,
        preview,
        brain,
        toolsInvoked,
        informationFound,
        informationNotFound,
        missingInformation,
        configurationImprovement,
      });
    }

    if (brain.delivery.pickupEnabled && !brain.delivery.deliveryEnabled) {
      informationFound.push("Pickup-only fulfilment policy");
      return finishTurn({
        conv,
        rawMessage,
        reply: `We currently offer customer pickup${brain.business.location ? ` at ${brain.business.location}` : ""}. Delivery is not enabled at this time.`,
        responseType: "KNOWN",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: false,
        preview,
        brain,
        toolsInvoked,
        informationFound,
        informationNotFound,
        missingInformation,
        configurationImprovement,
      });
    }

    if (!preview) {
      await recordUnansweredQuestion(businessId, rawMessage);
    }
    informationNotFound.push("Delivery fees & zones");
    return finishTurn({
      conv,
      rawMessage,
      reply: FALLBACK_UNKNOWN_MESSAGE,
      responseType: "UNKNOWN",
      source: "fallback",
      confidence: "low",
      escalatedToHuman: true,
      preview,
      brain,
      toolsInvoked,
      informationFound,
      informationNotFound,
      missingInformation,
      configurationImprovement,
    });
  }

  // 6. Opening Hours & Location (English + Kiswahili — §25)
  if (
    /\b(opening\s+hours|what\s+time\s+do\s+you\s+(?:open|close)|when\s+are\s+you\s+open|are\s+you\s+open|open\s+today|open\s+now|hours|saa\s+ngapi|mnafungua|mnafunga|mko\s+wapi|mko\s+wazi|where\s+are\s+you\s+located|location)\b/i.test(
      lower,
    )
  ) {
    toolsInvoked.push("get_business_hours");
    const wantsLocation = /\b(mko\s+wapi|where\s+are\s+you\s+located|location|address)\b/i.test(lower);
    if (wantsLocation && brain.business.location) {
      informationFound.push(`Business location: ${brain.business.location}`);
      return finishTurn({
        conv,
        rawMessage,
        reply: `${brain.business.name} is located at ${brain.business.location}.${
          brain.business.openingHours ? ` Opening hours: ${openingHoursSummary(brain.business.openingHours) || brain.business.openingHours}.` : ""
        }`,
        responseType: "KNOWN",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: false,
        preview,
        brain,
        toolsInvoked,
        informationFound,
        informationNotFound,
        missingInformation,
        configurationImprovement,
      });
    }
    if (brain.business.openingHours) {
      informationFound.push(`Opening hours: ${brain.business.openingHours}`);
      const openStatus = isOpenQuestion(rawMessage) ? interpretOpeningStatus(brain.business.openingHours) : null;
      const openClause =
        openStatus?.openNow === true
          ? " We are open now."
          : openStatus?.openNow === false
            ? " We are closed now."
            : "";
      return finishTurn({
        conv,
        rawMessage,
        reply: `${brain.business.name} opening hours: ${openingHoursSummary(brain.business.openingHours) || brain.business.openingHours}.${openClause}${
          brain.business.location ? ` Location: ${brain.business.location}.` : ""
        }`,
        responseType: "KNOWN",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: false,
        preview,
        brain,
        toolsInvoked,
        informationFound,
        informationNotFound,
        missingInformation,
        configurationImprovement,
      });
    }
    if (!preview) {
      await recordUnansweredQuestion(businessId, rawMessage);
    }
    informationNotFound.push("Opening hours");
    return finishTurn({
      conv,
      rawMessage,
      reply: FALLBACK_UNKNOWN_MESSAGE,
      responseType: "UNKNOWN",
      source: "fallback",
      confidence: "low",
      escalatedToHuman: true,
      preview,
      brain,
      toolsInvoked,
      informationFound,
      informationNotFound,
      missingInformation,
      configurationImprovement,
    });
  }

  // 7. Payment Methods Inquiry ("Do you accept M-Pesa?", "How do I pay?" — §14, §34)
  if (
    /\b(m-?pesa|paybill|till\b|pochi|(?:how|where)\s+(?:do|can|should|to)?\s*(?:i|we)?\s*pay|how\s+to\s+pay|where\s+to\s+pay|pay\s+(?:by|via|with)\s+m-?pesa|can\s+i\s+pay|payment\s+(?:method|instruction|detail|info|option)s?|mnakubali\s+m-?pesa|nalipa\s+aje|nilipe\s+wapi|lipa\s+wapi)\b/i.test(
      lower,
    )
  ) {
    toolsInvoked.push("get_payment_methods");
    if (brain.paymentMethods.isConfigured && brain.paymentMethods.publicInfo) {
      informationFound.push("Public merchant payment instructions");
      return finishTurn({
        conv,
        rawMessage,
        reply: `Payment details for ${brain.business.name}: ${brain.paymentMethods.publicInfo}.`,
        responseType: "KNOWN",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: false,
        preview,
        brain,
        toolsInvoked,
        informationFound,
        informationNotFound,
        missingInformation,
        configurationImprovement,
      });
    }
    if (!preview) {
      await recordUnansweredQuestion(businessId, rawMessage);
    }
    informationNotFound.push("Merchant payment instructions");
    return finishTurn({
      conv,
      rawMessage,
      reply: FALLBACK_UNKNOWN_MESSAGE,
      responseType: "UNKNOWN",
      source: "fallback",
      confidence: "low",
      escalatedToHuman: true,
      preview,
      brain,
      toolsInvoked,
      informationFound,
      informationNotFound,
      missingInformation,
      configurationImprovement,
    });
  }

  // 8. Conversational Ordering ("I want two burgers and one chips", "Order 1 Chicken Burger" — §27)
  const hasOrderingIntent = /\b(i\s+want|i'd\s+like|i\s+would\s+like|order|buy|add\s+to\s+cart|nataka|naomba|get\s+me)\b/i.test(lower);
  if (hasOrderingIntent && brain.products.length > 0) {
    if (brain.extendedConfig.pauseAllOrdering || !brain.extendedConfig.orderingAllowed) {
      return finishTurn({
        conv,
        rawMessage,
        reply: `Ordering is temporarily paused for ${brain.business.name}. ${HUMAN_HANDOFF_MESSAGE}`,
        responseType: "ACTION_REQUIRED",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: true,
        preview,
        brain,
        toolsInvoked,
        informationFound: ["Ordering pause control active"],
        informationNotFound,
        missingInformation,
        configurationImprovement,
      });
    }

    const parsedOrder = parseConversationalOrder(rawMessage, brain.products, { rules: brain.extendedConfig.bulkPricing });
    if (parsedOrder.outOfStockItems.length > 0 && parsedOrder.matchedLines.length === 0) {
      const oos = parsedOrder.outOfStockItems[0];
      toolsInvoked.push("check_inventory");
      if (!preview) {
        await recordDemandInsight(businessId, "UNAVAILABLE_PRODUCT", oos.name);
      }
      const preOrderNote =
        oos.preOrderAllowed || brain.extendedConfig.preordersAllowed
          ? ` It is available as a PRE-ORDER (KES ${oos.priceKES} each). Would you like to place a pre-order instead?`
          : " Would you like us to notify you when it is back in stock?";
      informationFound.push(`Stock status for ${oos.name}: ${oos.stockStatus}`);
      return finishTurn({
        conv: { ...conv, activeProductId: oos.productId, activeProductName: oos.name },
        rawMessage,
        reply: `${oos.name} is currently out of stock (${oos.stockStatus}) and cannot be sold as an in-stock item.${preOrderNote}`,
        responseType: "ACTION_REQUIRED",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: false,
        preview,
        brain,
        toolsInvoked,
        informationFound,
        informationNotFound,
        missingInformation,
        configurationImprovement,
      });
    }

    if (parsedOrder.matchedLines.length > 0) {
      toolsInvoked.push("calculate_order");
      const mergedLines: CartLine[] = [...parsedOrder.matchedLines];
      const cartCalc = buildCartFromLines(mergedLines);
      const lineSummary = cartCalc.lineItems
        .map((l) => `${l.quantity} × ${l.name} (KES ${l.lineSubtotalKES})`)
        .join(", ");
      const oosWarning =
        parsedOrder.outOfStockItems.length > 0
          ? ` Note: ${parsedOrder.outOfStockItems.map((o) => `${o.name} is currently ${o.stockStatus}`).join("; ")}.`
          : "";

      informationFound.push(...cartCalc.lineItems.map((l) => `${l.name}: KES ${l.unitPriceKES}`));
      return finishTurn({
        conv: {
          ...conv,
          pendingCartLines: mergedLines,
          activeProductId: mergedLines[0].productId || conv.activeProductId,
          activeProductName: mergedLines[0].name || conv.activeProductName,
        },
        rawMessage,
        reply: `I have prepared your cart: ${lineSummary}. Subtotal: KES ${cartCalc.subtotalKES}. Total: KES ${cartCalc.totalKES}.${oosWarning} Please confirm if you would like to proceed with this order.`,
        responseType: "ACTION_REQUIRED",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: false,
        preview,
        brain,
        toolsInvoked,
        informationFound,
        informationNotFound,
        missingInformation,
        configurationImprovement,
        cartSummary: cartCalc,
      });
    }
  }

  // 9. Product, Variant & Price Lookup (Structured Data Precedence — §7, §18, §24, §55 Scenarios 1, 2, 3, 7)
  const matchedProducts = matchCatalogue(rawMessage, brain.products);

  // Check if the customer is referring to the active product in conversation memory (§24)
  // e.g., "How much is it?", "Do you have medium?", "Is size 42 available?"
  const contextExtract = extractRequestedProductCandidate(rawMessage);
  const contextCandidate = contextExtract?.candidate ?? null;
  const candidateIsDifferentProduct = Boolean(
    contextCandidate &&
      !/\b(size|small|medium|large|xl|xxl|it|that|this)\b/i.test(contextCandidate) &&
      matchCatalogue(contextCandidate, brain.products).length === 0,
  );
  const usesContextReference =
    matchedProducts.length === 0 &&
    !candidateIsDifferentProduct &&
    conv.activeProductId &&
    /\b(it|that|this|one|medium|large|small|size|black|white|red|blue|available|in\s+stock|how\s+much)\b/i.test(lower);

  if (matchedProducts.length > 1) {
    const priced = matchedProducts.filter((product) => product.basePriceKES != null || product.variantPriceKES != null);
    if (priced.length > 0) {
      informationFound.push(...priced.map((product) => formatProductPriceLine(product)));
      return finishTurn({
        conv: {
          ...conv,
          activeProductId: null,
          activeProductName: null,
          productFocusPinned: false,
          discussedProductIds: Array.from(new Set([...conv.discussedProductIds, ...priced.map((product) => product.id)])),
        },
        rawMessage,
        reply: priced.map((product) => formatProductPriceLine(product, 1, brain.extendedConfig.bulkPricing)).join(". ") + ".",
        responseType: "KNOWN",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: false,
        preview,
        brain,
        toolsInvoked: [...toolsInvoked, "search_products"],
        informationFound,
        informationNotFound,
        missingInformation,
        configurationImprovement,
      });
    }
  }

  const targetProduct =
    matchedProducts.length === 1
      ? matchedProducts[0]
      : usesContextReference
        ? brain.products.find((p) => p.id === conv.activeProductId) || null
        : null;

  if (targetProduct) {
    const productFocusPinned = matchedProducts.length === 1
      ? productFocusPinnedAfterMention(conv.discussedProductIds || [], targetProduct.id)
      : conv.productFocusPinned;
    toolsInvoked.push("get_product", "check_inventory");
    // The effective price at this instant (sale window applied), never the raw base price.
    const authoritativePrice = authoritativeUnitPrice(targetProduct as any) ?? null;
    const availability = evaluateProductAvailability({ product: targetProduct, requestedQuantity: 1 });

    // Check if customer asked about a specific size/variant
    const sizeMatch = /\b(?:size\s+(\d+|[a-z]+)|(small|medium|large|xl|xxl))\b/i.exec(rawMessage);
    const requestedVariantTerm = (sizeMatch?.[1] || sizeMatch?.[2] || "").toLowerCase();

    if (requestedVariantTerm && (targetProduct.variants?.length || targetProduct.variantOptions)) {
      const matchedVariant = (targetProduct.variants || []).find(
        (v) =>
          v.label.toLowerCase().includes(requestedVariantTerm) ||
          (v.options && v.options.toLowerCase().includes(requestedVariantTerm)),
      );
      const inVariantOptions =
        targetProduct.variantOptions && targetProduct.variantOptions.toLowerCase().includes(requestedVariantTerm);

      if (!matchedVariant && !inVariantOptions) {
        if (!preview) {
          await recordDemandInsight(
            businessId,
            "UNAVAILABLE_SIZE",
            `${targetProduct.name} (${requestedVariantTerm})`,
          );
        }
        informationNotFound.push(`Variant ${requestedVariantTerm} for ${targetProduct.name}`);
        return finishTurn({
          conv: {
            ...conv,
            ...explicitProductContext(conv, targetProduct, productFocusPinned),
          },
          rawMessage,
          reply: `We don't have "${requestedVariantTerm}" listed as an available option for ${targetProduct.name}. ${
            targetProduct.variantOptions ? `Available options: ${targetProduct.variantOptions}.` : FALLBACK_UNKNOWN_MESSAGE
          }`,
          responseType: "UNKNOWN",
          source: "structured_data",
          confidence: "high",
          escalatedToHuman: false,
          preview,
          brain,
          toolsInvoked,
          informationFound,
          informationNotFound,
          missingInformation,
          configurationImprovement,
        });
      }
    }

    informationFound.push(
      `Structured product: ${targetProduct.name} (KES ${authoritativePrice ?? "N/A"}, ${stockIsConfirmed(targetProduct) ? availability.stockStatus : "STOCK_UNCONFIRMED"})`,
    );

    if (!stockIsConfirmed(targetProduct)) {
      return finishTurn({
        conv: {
          ...conv,
          ...explicitProductContext(conv, targetProduct, productFocusPinned),
        },
        rawMessage,
        reply: `${targetProduct.name} is KES ${authoritativePrice ?? 0}.${
          targetProduct.description ? ` ${targetProduct.description}` : ""
        } Stock has not been confirmed, so I cannot say whether it is available.`,
        responseType: authoritativePrice === null ? "UNKNOWN" : "KNOWN",
        source: authoritativePrice === null ? "fallback" : "structured_data",
        confidence: authoritativePrice === null ? "low" : "high",
        escalatedToHuman: authoritativePrice === null,
        preview,
        brain,
        toolsInvoked,
        informationFound,
        informationNotFound: ["Confirmed stock"],
        missingInformation,
        configurationImprovement,
      });
    }

    if (!availability.available) {
      if (!preview) {
        await recordDemandInsight(businessId, "UNAVAILABLE_PRODUCT", targetProduct.name);
      }
      const preOrderText =
        availability.canPreOrder || brain.extendedConfig.preordersAllowed
          ? ` You can place a PRE-ORDER for ${targetProduct.name} at KES ${authoritativePrice ?? 0}.`
          : "";
      return finishTurn({
        conv: {
          ...conv,
          ...explicitProductContext(conv, targetProduct, productFocusPinned),
        },
        rawMessage,
        reply: `${targetProduct.name} is priced at KES ${authoritativePrice ?? 0}, and is currently ${availability.stockStatus} (not available for immediate fulfilment).${preOrderText}`,
        responseType: "KNOWN",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: false,
        preview,
        brain,
        toolsInvoked,
        informationFound,
        informationNotFound,
        missingInformation,
        configurationImprovement,
      });
    }

    return finishTurn({
      conv: {
        ...conv,
        ...explicitProductContext(conv, targetProduct, productFocusPinned),
      },
      rawMessage,
      reply: `${targetProduct.name} is KES ${authoritativePrice ?? 0} (${availability.stockStatus}).${
        targetProduct.description ? ` ${targetProduct.description}` : ""
      } Would you like to add ${targetProduct.name} to your order?`,
      responseType: "KNOWN",
      source: "structured_data",
      confidence: "high",
      escalatedToHuman: false,
      preview,
      brain,
      toolsInvoked,
      informationFound,
      informationNotFound,
      missingInformation,
      configurationImprovement,
    });
  }

  // 10. Ambiguous price/availability question when multiple products exist and no active product (§8, §55 Scenario 7)
  if (
    matchedProducts.length === 0 &&
    !conv.activeProductId &&
    /\b(how\s+much\s+is\s+it|what\s+is\s+the\s+price|bei\s+gani|is\s+it\s+available|do\s+you\s+have\s+it)\b/i.test(lower)
  ) {
    const productNames = brain.products.slice(0, 5).map((p) => `${p.name} (KES ${(authoritativeUnitPrice(p as any) ?? 0)})`);
    if (productNames.length > 1) {
      informationFound.push("Multiple catalogue items require disambiguation");
      return finishTurn({
        conv,
        rawMessage,
        reply: `Which item would you like to check? We currently have: ${productNames.join(", ")}.`,
        responseType: "ACTION_REQUIRED",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: false,
        preview,
        brain,
        toolsInvoked,
        informationFound,
        informationNotFound,
        missingInformation,
        configurationImprovement,
      });
    }
  }

  // 11. General Catalogue / Products / Prices Inquiry ("What do you sell?", "Products", "Prices", "Mnauza nini?")
  if (
    /\b(what\s+do\s+you\s+(?:sell|have|offer)|products|menu|catalogue|catalog|prices|price\s+list|services|mnauza\s+nini)\b/i.test(
      lower,
    )
  ) {
    toolsInvoked.push("search_products");
    if (brain.products.length > 0 || brain.services.length > 0) {
      const prodLines = brain.products
        .filter((p) => p.isActive !== false)
        .map((p) => `${p.name}: KES ${(authoritativeUnitPrice(p as any) ?? 0)} (${p.stockStatus || "IN_STOCK"})`);
      const svcLines = brain.services
        .filter((s) => s.isActive !== false)
        .map((s) => `${s.title}: KES ${s.priceFrom ?? 0}`);
      const allLines = [...prodLines, ...svcLines];
      informationFound.push(`Catalogue items (${allLines.length})`);
      return finishTurn({
        conv,
        rawMessage,
        reply: `Here is what ${brain.business.name} offers: ${allLines.join("; ")}. Tell me which item you would like to order or ask about.`,
        responseType: "KNOWN",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: false,
        preview,
        brain,
        toolsInvoked,
        informationFound,
        informationNotFound,
        missingInformation,
        configurationImprovement,
      });
    }
  }

  // 12. Approved FAQs & Knowledge Documents (§6, §7, §35)
  // Note: Structured products already took precedence in step 9.
  const matchedFaq = brain.faqs.find((f) => matchesKnowledge(rawMessage, f.question));
  if (matchedFaq) {
    toolsInvoked.push("get_faqs");
    informationFound.push(`Approved FAQ: ${matchedFaq.question}`);
    return finishTurn({
      conv,
      rawMessage,
      reply: matchedFaq.approvedAnswer,
      responseType: "KNOWN",
      source: "faq",
      confidence: "high",
      escalatedToHuman: false,
      preview,
      brain,
      toolsInvoked,
      informationFound,
      informationNotFound,
      missingInformation,
      configurationImprovement,
    });
  }

  const matchedDoc = brain.knowledge.find((doc) => matchesKnowledge(rawMessage, doc.title, doc.content));
  if (matchedDoc) {
    informationFound.push(`Approved knowledge document: ${matchedDoc.title}`);
    return finishTurn({
      conv,
      rawMessage,
      reply: matchedDoc.content,
      responseType: "KNOWN",
      source: "knowledge_document",
      confidence: "medium",
      escalatedToHuman: false,
      preview,
      brain,
      toolsInvoked,
      informationFound,
      informationNotFound,
      missingInformation,
      configurationImprovement,
    });
  }

  // 13. Specific Unlisted Product Check (§8, §36, §55 Scenario 1: "How much is the pizza?")
  // A message only reaches this branch when it plausibly names a product this business does not
  // carry. Greetings, contact details, place names and generic service words fall through to the
  // neutral fallback instead of being answered — and recorded — as unlisted products.
  const requestedExtract = extractRequestedProductCandidate(rawMessage);
  // "Do you have outdoor seating?" when the business's own details mention it is a question about
  // the business, not a missing product: leave it to the model or the neutral fallback below.
  const describedByBusiness =
    requestedExtract?.frame === "availability" &&
    [
      brain.business.description,
      ...brain.faqs.map((f) => `${f.question} ${f.approvedAnswer}`),
      ...brain.knowledge.map((doc) => `${doc.title} ${doc.content}`),
      JSON.stringify(brain.policies || {}),
    ].some((text) => mentions(text || "", productPhrase(requestedExtract.candidate)));
  const requestedCandidate =
    requestedExtract &&
    !describedByBusiness &&
    detectUnlistedProductRequest({
      message: rawMessage,
      candidate: requestedExtract.candidate,
      frame: requestedExtract.frame,
      products: brain.products,
      extraKnownPhrases: [
        ...(brain.delivery?.zones || []).map((zone) => zone.name),
        ...(brain.business.location ? [brain.business.location] : []),
      ],
    }).plausible
      ? requestedExtract.candidate
      : null;
  if (requestedCandidate) {
    const serviceMatch = brain.services.find(
      (s) =>
        s.title.toLowerCase().includes(requestedCandidate) ||
        requestedCandidate.includes(s.title.toLowerCase()),
    );
    if (serviceMatch) {
      informationFound.push(`Service: ${serviceMatch.title}`);
      return finishTurn({
        conv,
        rawMessage,
        reply: `${serviceMatch.title} starts at KES ${serviceMatch.priceFrom ?? 0}.${
          serviceMatch.description ? ` ${serviceMatch.description}` : ""
        }`,
        responseType: "KNOWN",
        source: "structured_data",
        confidence: "high",
        escalatedToHuman: false,
        preview,
        brain,
        toolsInvoked,
        informationFound,
        informationNotFound,
        missingInformation,
        configurationImprovement,
      });
    }

    // Not in structured products or services! Record missed demand & unanswered question.
    const requestedLabel = productLabel(requestedCandidate, brain.products);
    toolsInvoked.push("search_products");
    if (!preview) {
      await recordDemandInsight(businessId, "UNAVAILABLE_PRODUCT", requestedLabel);
      await recordUnansweredQuestion(businessId, rawMessage);
    }
    informationNotFound.push(`Product: ${requestedLabel}`);
    const candidateTokens = requestedLabel.toLowerCase().split(/[^a-z0-9]+/).filter((token) => token.length >= 3);
    const categoryAlternatives = brain.products.filter((product) => {
      const category = (product.category || "").toLowerCase();
      return candidateTokens.some((token) => category.includes(token));
    });
    const alternatives = categoryAlternatives.length > 0 ? categoryAlternatives : brain.products;
    const alternativeLabel = categoryAlternatives.length > 0 ? "Configured alternatives" : "We currently have";
    const availableSummary =
      alternatives.length > 0
        ? ` ${alternativeLabel}: ${alternatives.map((p) => `${p.name} (KES ${(authoritativeUnitPrice(p as any) ?? 0)})`).join(", ")}.`
        : "";
    return finishTurn({
      conv,
      rawMessage,
      reply: `${FALLBACK_UNLISTED_PRODUCT_MESSAGE} ${requestedLabel} is not a configured product.${availableSummary}`,
      responseType: "UNKNOWN",
      source: "structured_data",
      confidence: "high",
      escalatedToHuman: false,
      preview,
      brain,
      toolsInvoked,
      informationFound,
      informationNotFound,
      missingInformation,
      configurationImprovement,
    });
  }

  // 14. No rule matched: let the model answer from this business's own details, if it can.
  const modelReply = await answerFromModel({ businessId, message: rawMessage, brain });
  if (modelReply) {
    informationFound.push("Answered by the text model from saved business details");
    return finishTurn({
      conv,
      rawMessage,
      reply: modelReply,
      responseType: "KNOWN",
      source: "structured_data",
      confidence: "medium",
      escalatedToHuman: false,
      preview,
      brain,
      toolsInvoked,
      informationFound,
      informationNotFound,
      missingInformation,
      configurationImprovement,
    });
  }

  // 15. Unknown Answer -> Fallback Safely (§8, §35)
  if (!preview) {
    await recordUnansweredQuestion(businessId, rawMessage);
  }
  informationNotFound.push(rawMessage);
  return finishTurn({
    conv,
    rawMessage,
    reply: FALLBACK_UNKNOWN_MESSAGE,
    responseType: "UNKNOWN",
    source: "fallback",
    confidence: "low",
    escalatedToHuman: true,
    preview,
    brain,
    toolsInvoked,
    informationFound,
    informationNotFound,
    missingInformation,
    configurationImprovement,
  });
}

async function finalizeTurn(params: {
  conv: ConversationContext;
  rawMessage: string;
  reply: string;
  responseType: AIResponseType;
  source: AIOperationalDiagnostics["sourceUsed"];
  confidence: AIOperationalDiagnostics["confidence"];
  escalatedToHuman: boolean;
  preview: boolean;
  brain: Awaited<ReturnType<typeof getBusinessBrain>>;
  toolsInvoked: AIToolName[];
  informationFound: string[];
  informationNotFound: string[];
  missingInformation: string[];
  configurationImprovement: string[];
  cartSummary?: AIFrontDeskTurnResult["cartSummary"];
  orderCreated?: unknown;
  externalMessageId?: string | null;
  openFollowUpSummary?: string | null;
}): Promise<AIFrontDeskTurnResult> {
  const now = new Date().toISOString();
  const nextTurns = [
    ...params.conv.turns,
    { role: "customer" as const, text: params.rawMessage, timestamp: now },
    {
      role: "assistant" as const,
      text: params.reply,
      timestamp: now,
      responseType: params.responseType,
    },
  ];

  const updatedConv = updateConversationContext(params.conv.businessId, params.conv.conversationId, {
    status: params.escalatedToHuman ? "WAITING_FOR_HUMAN" : params.conv.status,
    activeProductId: params.conv.activeProductId,
    activeProductName: params.conv.activeProductName,
    customerName: params.conv.customerName,
    customerPhone: params.conv.customerPhone,
    lastIntent: params.conv.lastIntent,
    pendingCartLines: params.conv.pendingCartLines,
    pendingDeliveryZone: params.conv.pendingDeliveryZone,
    pendingFulfilment: params.conv.pendingFulfilment,
    collectedCustomerName: params.conv.collectedCustomerName,
    collectedCustomerPhone: params.conv.collectedCustomerPhone,
    discussedProductIds: params.conv.discussedProductIds,
    productFocusPinned: params.conv.productFocusPinned,
    turns: nextTurns,
  });

  // Persist durable conversation, chronological turns, and consent-aware cross-channel memory
  await persistFrontDeskTurn({
    businessId: params.conv.businessId,
    externalThreadId: updatedConv.conversationId,
    channel: updatedConv.channel,
    customerMessage: params.rawMessage,
    assistantReply: params.reply,
    responseType: params.responseType,
    sourceUsed: params.source,
    confidence: params.confidence,
    toolsInvoked: params.toolsInvoked.map(String),
    escalatedToHuman: params.escalatedToHuman,
    escalationReason: params.escalatedToHuman ? params.rawMessage : null,
    conversationStatus: updatedConv.status,
    customerName: updatedConv.collectedCustomerName || updatedConv.customerName,
    customerPhone: updatedConv.collectedCustomerPhone || updatedConv.customerPhone,
    activeProductId: updatedConv.activeProductId,
    activeProductName: updatedConv.activeProductName,
    lastIntent: updatedConv.lastIntent,
    externalMessageId: params.externalMessageId ?? null,
    preview: params.preview,
    openFollowUpSummary: params.openFollowUpSummary ?? null,
  });

  if (!params.preview) {
    await recordAIQualityEvent({
      businessId: params.conv.businessId,
      conversationId: updatedConv.conversationId,
      sourceUsed: params.source,
      confidence: params.confidence,
      escalatedToHuman: params.escalatedToHuman,
      missingBusinessInfo: params.responseType === "UNKNOWN",
      eventType: `TURN_${params.responseType}`,
    });
  }

  // A handoff is the moment the owner's attention is genuinely needed, so it is worth an event.
  // Emitted only on a real (non-preview) turn, and only when the escalation is new: a turn that
  // re-escalates an already-waiting conversation should not page the owner twice for the same
  // customer. Fail-soft — a notification problem must never break the customer's conversation.
  if (!params.preview && params.escalatedToHuman && params.conv.status !== "WAITING_FOR_HUMAN") {
    try {
      const { emitConversationHandoff } = await import("./automation/enquiryEvents");
      await emitConversationHandoff({
        businessId: params.conv.businessId,
        conversationId: updatedConv.conversationId,
      });
    } catch {
      // The emitter is already fail-soft; this guard covers a module-load failure.
    }
  }

  return {
    reply: params.reply,
    responseType: params.responseType,
    source: params.source,
    confidence: params.confidence,
    escalatedToHuman: params.escalatedToHuman,
    conversationId: updatedConv.conversationId,
    conversationStatus: updatedConv.status,
    suggestedActions: [...DEFAULT_SUGGESTED_ACTIONS],
    cartSummary: params.cartSummary || null,
    orderCreated: params.orderCreated,
    preview: params.preview,
    diagnostics: {
      informationFound: params.informationFound,
      informationNotFound: params.informationNotFound,
      missingInformation: params.missingInformation,
      configurationImprovement: params.configurationImprovement,
      sourceUsed: params.source,
      confidence: params.confidence,
      escalatedToHuman: params.escalatedToHuman,
      toolsInvoked: params.toolsInvoked,
      conflicts: params.brain.conflicts,
      knowledgeVersion: params.brain.knowledgeVersion,
    },
  };
}
