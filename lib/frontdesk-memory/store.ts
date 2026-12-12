/**
 * JATA AFTERCALL — Durable Omnichannel Conversation & Consent-Aware Customer Memory Store.
 *
 * Bridges the in-memory session cache (`lib/ai-conversation.ts`) with PostgreSQL persistence
 * (`FrontDeskConversation`, `FrontDeskMessage`, `FrontDeskCustomerMemory`).
 *
 * Invariants:
 *  - Every read and write is strictly scoped to `businessId` (zero cross-tenant leakage).
 *  - Customer memory respects explicit consent (`TRANSACTIONAL_ONLY | OPTED_IN | REVOKED`).
 *    When consent is `REVOKED`, preferences and rolling summaries are cleared and never updated.
 *  - `aiPausedForThread === true` or `status === "HUMAN_OWNED"` is a hard fail-safe: the AI
 *    model may never override a human takeover on that thread.
 *  - External provider webhook message IDs are unique per `(businessId, externalMessageId)` for
 *    idempotent replay protection across WhatsApp, SMS, and voice callbacks.
 */

import prisma from "@/lib/db";
import type { ChannelType, ConversationStatus } from "@/lib/ai-conversation";
import { platformAudit } from "@/lib/integration/audit";

export const MEMORY_CONSENT_STATUSES = ["TRANSACTIONAL_ONLY", "OPTED_IN", "REVOKED"] as const;
export type MemoryConsentStatus = (typeof MEMORY_CONSENT_STATUSES)[number];

export const DURABLE_CONVERSATION_STATUSES = [
  "ACTIVE",
  "WAITING_FOR_HUMAN",
  "HUMAN_OWNED",
  "RESOLVED",
  "CONVERTED",
  "ABANDONED",
] as const;
export type DurableConversationStatus = (typeof DURABLE_CONVERSATION_STATUSES)[number];

export type CustomerMemoryRecord = {
  id: string;
  businessId: string;
  customerKey: string;
  customerName: string | null;
  customerPhone: string | null;
  preferredLanguage: string;
  consentStatus: MemoryConsentStatus;
  consentUpdatedAt: string;
  summary: string | null;
  preferences: Record<string, unknown>;
  lastChannel: string;
  channelsSeen: string[];
  lastTopic: string | null;
  openFollowUpSummary: string | null;
  interactionCount: number;
  lastInteractionAt: string;
};

export type DurableConversationRecord = {
  id: string;
  businessId: string;
  externalThreadId: string;
  channel: string;
  status: DurableConversationStatus;
  customerKey: string | null;
  customerName: string | null;
  customerPhone: string | null;
  preferredLanguage: string;
  summary: string | null;
  escalationReason: string | null;
  assignedHumanId: string | null;
  handedOffAt: string | null;
  takenOverAt: string | null;
  resolvedAt: string | null;
  aiPausedForThread: boolean;
  activeProductId: string | null;
  activeProductName: string | null;
  lastIntent: string | null;
  preview: boolean;
  lastMessageAt: string;
  createdAt: string;
  updatedAt: string;
  messages?: Array<{
    id: string;
    role: string;
    channel: string;
    text: string;
    responseType: string | null;
    sourceUsed: string | null;
    confidence: string | null;
    toolsInvoked: string[];
    externalMessageId: string | null;
    actorId: string | null;
    createdAt: string;
  }>;
  memory?: CustomerMemoryRecord | null;
};

function hasConversationDelegate(): boolean {
  return Boolean((prisma as unknown as Record<string, unknown>)?.frontDeskConversation);
}

function hasMemoryDelegate(): boolean {
  return Boolean((prisma as unknown as Record<string, unknown>)?.frontDeskCustomerMemory);
}

function hasMessageDelegate(): boolean {
  return Boolean((prisma as unknown as Record<string, unknown>)?.frontDeskMessage);
}

/**
 * Normalize a Kenyan or international phone number into a canonical customer identity key so
 * WhatsApp (`+254712345678`), SMS (`0712345678`), and Website Chat (`254712345678`) resolve
 * to the exact same tenant-scoped customer memory.
 */
export function normalizeCustomerKey(phoneOrId?: string | null): string | null {
  if (!phoneOrId || typeof phoneOrId !== "string") return null;
  const trimmed = phoneOrId.trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length >= 9 && digits.length <= 15) {
    if (digits.startsWith("0") && digits.length === 10 && (digits[1] === "7" || digits[1] === "1")) {
      return `phone:+254${digits.slice(1)}`;
    }
    if (digits.startsWith("254") && digits.length === 12) {
      return `phone:+${digits}`;
    }
    if (digits.startsWith("7") && digits.length === 9) {
      return `phone:+254${digits}`;
    }
    return `phone:+${digits}`;
  }
  return `id:${trimmed.toLowerCase().slice(0, 80)}`;
}

export function detectPreferredLanguage(text: string, fallback = "en"): "en" | "sw" | "sheng" {
  const lower = (text || "").toLowerCase();
  if (/\b(niaje|sasa|mambo|rada|poa|fiti|form\s+ni|uko\s+aje|sema\s+boss)\b/i.test(lower)) {
    return "sheng";
  }
  if (
    /\b(habari|shikamoo|hujambo|bei\s+gani|bei\s+ya|mnauza|nataka|naomba|tafadhali|asante|mnafanya|mnadeliver|fungua|saa\s+ngapi|nimelipa|nikumbushe|nipigie|kesho|weka\s+booking|mtu\s+wa\s+kawaida)\b/i.test(
      lower,
    )
  ) {
    return "sw";
  }
  return fallback === "sw" || fallback === "sheng" ? fallback : "en";
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapMemoryRow(row: any): CustomerMemoryRecord {
  return {
    id: row.id,
    businessId: row.businessId,
    customerKey: row.customerKey,
    customerName: row.customerName ?? null,
    customerPhone: row.customerPhone ?? null,
    preferredLanguage: row.preferredLanguage || "en",
    consentStatus: (MEMORY_CONSENT_STATUSES as readonly string[]).includes(row.consentStatus)
      ? (row.consentStatus as MemoryConsentStatus)
      : "TRANSACTIONAL_ONLY",
    consentUpdatedAt: new Date(row.consentUpdatedAt).toISOString(),
    summary: row.summary ?? null,
    preferences: parseJsonSafe<Record<string, unknown>>(row.preferencesJson, {}),
    lastChannel: row.lastChannel || "web_chat",
    channelsSeen: parseJsonSafe<string[]>(row.channelsSeenJson, []),
    lastTopic: row.lastTopic ?? null,
    openFollowUpSummary: row.openFollowUpSummary ?? null,
    interactionCount: Number(row.interactionCount ?? 1),
    lastInteractionAt: new Date(row.lastInteractionAt).toISOString(),
  };
}

function mapConversationRow(row: any, memory?: CustomerMemoryRecord | null): DurableConversationRecord {
  return {
    id: row.id,
    businessId: row.businessId,
    externalThreadId: row.externalThreadId,
    channel: row.channel,
    status: (DURABLE_CONVERSATION_STATUSES as readonly string[]).includes(row.status)
      ? (row.status as DurableConversationStatus)
      : "ACTIVE",
    customerKey: row.customerKey ?? null,
    customerName: row.customerName ?? null,
    customerPhone: row.customerPhone ?? null,
    preferredLanguage: row.preferredLanguage || "en",
    summary: row.summary ?? null,
    escalationReason: row.escalationReason ?? null,
    assignedHumanId: row.assignedHumanId ?? null,
    handedOffAt: row.handedOffAt ? new Date(row.handedOffAt).toISOString() : null,
    takenOverAt: row.takenOverAt ? new Date(row.takenOverAt).toISOString() : null,
    resolvedAt: row.resolvedAt ? new Date(row.resolvedAt).toISOString() : null,
    aiPausedForThread: Boolean(row.aiPausedForThread),
    activeProductId: row.activeProductId ?? null,
    activeProductName: row.activeProductName ?? null,
    lastIntent: row.lastIntent ?? null,
    preview: Boolean(row.preview),
    lastMessageAt: new Date(row.lastMessageAt).toISOString(),
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
    messages: Array.isArray(row.messages)
      ? row.messages.map((m: any) => ({
          id: m.id,
          role: m.role,
          channel: m.channel,
          text: m.text,
          responseType: m.responseType ?? null,
          sourceUsed: m.sourceUsed ?? null,
          confidence: m.confidence ?? null,
          toolsInvoked: parseJsonSafe<string[]>(m.toolsInvokedJson, []),
          externalMessageId: m.externalMessageId ?? null,
          actorId: m.actorId ?? null,
          createdAt: new Date(m.createdAt).toISOString(),
        }))
      : undefined,
    memory: memory ?? null,
  };
}

/** Check whether an inbound provider webhook message was already processed for this tenant. */
export async function findDuplicateExternalMessage(
  businessId: string,
  externalMessageId?: string | null,
): Promise<{ duplicate: boolean; conversationId?: string }> {
  if (!businessId || !externalMessageId || !hasMessageDelegate()) {
    return { duplicate: false };
  }
  try {
    const existing = await prisma.frontDeskMessage.findUnique({
      where: {
        businessId_externalMessageId: {
          businessId,
          externalMessageId: externalMessageId.trim(),
        },
      },
      select: { id: true, conversation: { select: { externalThreadId: true } } },
    });
    if (existing) {
      return { duplicate: true, conversationId: existing.conversation?.externalThreadId };
    }
  } catch {
    // Graceful degradation when table/mock unavailable
  }
  return { duplicate: false };
}

/** Load a tenant's persisted conversation by externalThreadId (or internal id). */
export async function getDurableConversation(
  businessId: string,
  threadOrId: string,
): Promise<DurableConversationRecord | null> {
  if (!businessId || !threadOrId || !hasConversationDelegate()) return null;
  try {
    const row = await prisma.frontDeskConversation.findFirst({
      where: {
        businessId,
        OR: [{ externalThreadId: threadOrId }, { id: threadOrId }],
      },
      include: {
        messages: { orderBy: { createdAt: "asc" }, take: 50 },
      },
    });
    if (!row) return null;
    const memory = row.customerKey ? await getCustomerMemory(businessId, row.customerKey) : null;
    return mapConversationRow(row, memory);
  } catch {
    return null;
  }
}

/** Load persistent cross-channel customer memory strictly scoped to `businessId`. */
export async function getCustomerMemory(
  businessId: string,
  phoneOrKey?: string | null,
): Promise<CustomerMemoryRecord | null> {
  if (!businessId || !phoneOrKey || !hasMemoryDelegate()) return null;
  const key = phoneOrKey.startsWith("phone:") || phoneOrKey.startsWith("id:")
    ? phoneOrKey
    : normalizeCustomerKey(phoneOrKey);
  if (!key) return null;
  try {
    const row = await prisma.frontDeskCustomerMemory.findUnique({
      where: { businessId_customerKey: { businessId, customerKey: key } },
    });
    return row ? mapMemoryRow(row) : null;
  } catch {
    return null;
  }
}

/** Persist a completed customer/assistant turn and update consent-aware customer memory. */
export async function persistFrontDeskTurn(params: {
  businessId: string;
  externalThreadId: string;
  channel: ChannelType | string;
  customerMessage: string;
  assistantReply: string;
  responseType: string;
  sourceUsed: string;
  confidence: string;
  toolsInvoked: string[];
  escalatedToHuman: boolean;
  escalationReason?: string | null;
  conversationStatus: ConversationStatus | DurableConversationStatus;
  customerName?: string | null;
  customerPhone?: string | null;
  activeProductId?: string | null;
  activeProductName?: string | null;
  lastIntent?: string | null;
  externalMessageId?: string | null;
  preview?: boolean;
  openFollowUpSummary?: string | null;
}): Promise<DurableConversationRecord | null> {
  if (!params.businessId || !hasConversationDelegate()) return null;
  const customerKey = normalizeCustomerKey(params.customerPhone);
  const detectedLang = detectPreferredLanguage(params.customerMessage);
  const now = new Date();
  const status: DurableConversationStatus = params.escalatedToHuman
    ? "WAITING_FOR_HUMAN"
    : ((DURABLE_CONVERSATION_STATUSES as readonly string[]).includes(params.conversationStatus)
        ? (params.conversationStatus as DurableConversationStatus)
        : "ACTIVE");

  const topicSnippet = params.activeProductName
    ? `Discussed ${params.activeProductName}`
    : params.lastIntent || params.customerMessage.trim().slice(0, 100);

  try {
    const existing = await prisma.frontDeskConversation.findUnique({
      where: {
        businessId_externalThreadId: {
          businessId: params.businessId,
          externalThreadId: params.externalThreadId,
        },
      },
    });

    const summary = existing?.summary
      ? `${existing.summary} | ${topicSnippet}`.slice(-500)
      : topicSnippet.slice(0, 500);

    let conv;
    if (existing) {
      conv = await prisma.frontDeskConversation.update({
        where: { id: existing.id },
        data: {
          channel: params.channel || existing.channel,
          status: existing.aiPausedForThread ? "HUMAN_OWNED" : status,
          customerKey: customerKey ?? existing.customerKey,
          customerName: params.customerName ?? existing.customerName,
          customerPhone: params.customerPhone ?? existing.customerPhone,
          preferredLanguage: detectedLang || existing.preferredLanguage,
          summary,
          escalationReason: params.escalatedToHuman
            ? (params.escalationReason || params.customerMessage).slice(0, 400)
            : existing.escalationReason,
          handedOffAt: params.escalatedToHuman && !existing.handedOffAt ? now : existing.handedOffAt,
          activeProductId: params.activeProductId ?? existing.activeProductId,
          activeProductName: params.activeProductName ?? existing.activeProductName,
          lastIntent: params.lastIntent ?? existing.lastIntent,
          lastMessageAt: now,
        },
      });
    } else {
      try {
        conv = await prisma.frontDeskConversation.create({
          data: {
            businessId: params.businessId,
            externalThreadId: params.externalThreadId,
            channel: params.channel || "web_chat",
            status,
            customerKey,
            customerName: params.customerName ?? null,
            customerPhone: params.customerPhone ?? null,
            preferredLanguage: detectedLang,
            summary,
            escalationReason: params.escalatedToHuman
              ? (params.escalationReason || params.customerMessage).slice(0, 400)
              : null,
            handedOffAt: params.escalatedToHuman ? now : null,
            activeProductId: params.activeProductId ?? null,
            activeProductName: params.activeProductName ?? null,
            lastIntent: params.lastIntent ?? null,
            preview: Boolean(params.preview),
            lastMessageAt: now,
          },
        });
      } catch (createErr) {
        if ((createErr as { code?: string })?.code !== "P2002") throw createErr;
        // Concurrent first-turn race: re-fetch the winning conversation row and update safely.
        const raced = await prisma.frontDeskConversation.findUnique({
          where: {
            businessId_externalThreadId: {
              businessId: params.businessId,
              externalThreadId: params.externalThreadId,
            },
          },
        });
        if (!raced) throw createErr;
        conv = await prisma.frontDeskConversation.update({
          where: { id: raced.id },
          data: {
            status: raced.aiPausedForThread ? "HUMAN_OWNED" : status,
            lastMessageAt: now,
          },
        });
      }
    }

    let customerMessageDuplicate = false;
    if (hasMessageDelegate()) {
      try {
        await prisma.frontDeskMessage.create({
          data: {
            businessId: params.businessId,
            conversationId: conv.id,
            role: "customer",
            channel: params.channel || "web_chat",
            text: params.customerMessage,
            externalMessageId: params.externalMessageId ? params.externalMessageId.trim() : null,
          },
        });
      } catch (err) {
        if ((err as { code?: string })?.code === "P2002") {
          customerMessageDuplicate = true;
        } else {
          throw err;
        }
      }

      if (!customerMessageDuplicate && params.assistantReply && !conv.aiPausedForThread) {
        await prisma.frontDeskMessage.create({
          data: {
            businessId: params.businessId,
            conversationId: conv.id,
            role: "assistant",
            channel: params.channel || "web_chat",
            text: params.assistantReply,
            responseType: params.responseType,
            sourceUsed: params.sourceUsed,
            confidence: params.confidence,
            toolsInvokedJson: JSON.stringify(params.toolsInvoked || []),
          },
        });
      }
    }

    // Update persistent cross-channel customer memory when not preview, not duplicate, and customerKey is known
    if (!customerMessageDuplicate && !params.preview && customerKey && hasMemoryDelegate()) {
      await upsertConsentAwareMemory({
        businessId: params.businessId,
        customerKey,
        customerName: params.customerName ?? null,
        customerPhone: params.customerPhone ?? null,
        preferredLanguage: detectedLang,
        channel: String(params.channel || "web_chat"),
        topic: topicSnippet,
        openFollowUpSummary: params.openFollowUpSummary ?? null,
      });
    }

    return mapConversationRow(conv);
  } catch {
    return null;
  }
}

export async function upsertConsentAwareMemory(params: {
  businessId: string;
  customerKey: string;
  customerName?: string | null;
  customerPhone?: string | null;
  preferredLanguage?: string;
  channel: string;
  topic?: string | null;
  preferences?: Record<string, unknown>;
  openFollowUpSummary?: string | null;
}): Promise<CustomerMemoryRecord | null> {
  if (!params.businessId || !params.customerKey || !hasMemoryDelegate()) return null;
  try {
    const existing = await prisma.frontDeskCustomerMemory.findUnique({
      where: {
        businessId_customerKey: {
          businessId: params.businessId,
          customerKey: params.customerKey,
        },
      },
    });

    // Respect explicit REVOKED consent: never record new profile/preference memory.
    if (existing && existing.consentStatus === "REVOKED") {
      return mapMemoryRow(existing);
    }

    const prevChannels = parseJsonSafe<string[]>(existing?.channelsSeenJson, []);
    const nextChannels = Array.from(new Set([...prevChannels, params.channel])).slice(0, 10);
    const prevPrefs = parseJsonSafe<Record<string, unknown>>(existing?.preferencesJson, {});
    const mergedPrefs = params.preferences ? { ...prevPrefs, ...params.preferences } : prevPrefs;
    const nextSummary = params.topic
      ? existing?.summary
        ? `${existing.summary} | ${params.topic}`.slice(-600)
        : params.topic.slice(0, 600)
      : existing?.summary ?? null;

    const saved = existing
      ? await prisma.frontDeskCustomerMemory.update({
          where: { id: existing.id },
          data: {
            customerName: params.customerName ?? existing.customerName,
            customerPhone: params.customerPhone ?? existing.customerPhone,
            preferredLanguage: params.preferredLanguage || existing.preferredLanguage,
            summary: nextSummary,
            preferencesJson: JSON.stringify(mergedPrefs),
            lastChannel: params.channel,
            channelsSeenJson: JSON.stringify(nextChannels),
            lastTopic: params.topic ? params.topic.slice(0, 160) : existing.lastTopic,
            openFollowUpSummary: params.openFollowUpSummary ?? existing.openFollowUpSummary,
            interactionCount: { increment: 1 },
            lastInteractionAt: new Date(),
          },
        })
      : await prisma.frontDeskCustomerMemory.create({
          data: {
            businessId: params.businessId,
            customerKey: params.customerKey,
            customerName: params.customerName ?? null,
            customerPhone: params.customerPhone ?? null,
            preferredLanguage: params.preferredLanguage || "en",
            consentStatus: "TRANSACTIONAL_ONLY",
            summary: nextSummary,
            preferencesJson: JSON.stringify(mergedPrefs),
            lastChannel: params.channel,
            channelsSeenJson: JSON.stringify(nextChannels),
            lastTopic: params.topic ? params.topic.slice(0, 160) : null,
            openFollowUpSummary: params.openFollowUpSummary ?? null,
            interactionCount: 1,
            lastInteractionAt: new Date(),
          },
        });

    return mapMemoryRow(saved);
  } catch {
    return null;
  }
}

export async function listDurableConversations(
  businessId: string,
  options: { status?: string; includePreview?: boolean; limit?: number } = {},
): Promise<DurableConversationRecord[]> {
  if (!businessId) throw new Error("businessId required — tenant isolation enforced.");
  if (!hasConversationDelegate()) return [];
  const limit = Math.max(1, Math.min(options.limit ?? 40, 100));
  const statusFilter =
    options.status && options.status !== "ALL" && (DURABLE_CONVERSATION_STATUSES as readonly string[]).includes(options.status)
      ? options.status
      : undefined;

  try {
    const rows = await prisma.frontDeskConversation.findMany({
      where: {
        businessId,
        ...(options.includePreview ? {} : { preview: false }),
        ...(statusFilter ? { status: statusFilter } : {}),
      },
      include: {
        messages: { orderBy: { createdAt: "asc" }, take: 25 },
      },
      orderBy: { lastMessageAt: "desc" },
      take: limit,
    });
    const keys = Array.from(new Set(rows.map((r) => r.customerKey).filter(Boolean) as string[]));
    const memories =
      keys.length > 0 && hasMemoryDelegate()
        ? await prisma.frontDeskCustomerMemory.findMany({
            where: { businessId, customerKey: { in: keys } },
          })
        : [];
    const memoryByKey = new Map<string, CustomerMemoryRecord>(
      memories.map((m) => [m.customerKey, mapMemoryRow(m)]),
    );
    return rows.map((row) =>
      mapConversationRow(row, row.customerKey ? memoryByKey.get(row.customerKey) ?? null : null),
    );
  } catch {
    return [];
  }
}

/** Explicit human handoff actions: takeover, reply, resolve, return_to_ai. */
export async function applyHumanHandoffAction(params: {
  businessId: string;
  conversationId: string;
  actorId: string;
  actorRole: "OWNER" | "ADMIN" | "MANAGER" | "STAFF";
  action: "takeover" | "reply" | "resolve" | "return_to_ai";
  message?: string;
  note?: string;
}): Promise<{ ok: boolean; conversation?: DurableConversationRecord; error?: string }> {
  if (!params.businessId || !params.conversationId) {
    return { ok: false, error: "businessId and conversationId are required." };
  }
  if (!hasConversationDelegate()) {
    return { ok: false, error: "Conversation storage is unavailable." };
  }

  const existing = await prisma.frontDeskConversation.findFirst({
    where: {
      businessId: params.businessId,
      OR: [{ id: params.conversationId }, { externalThreadId: params.conversationId }],
    },
  });
  if (!existing) {
    return { ok: false, error: "Conversation not found for this business." };
  }

  const now = new Date();
  let updatedRow = existing;

  if (params.action === "takeover") {
    updatedRow = await prisma.frontDeskConversation.update({
      where: { id: existing.id },
      data: {
        status: "HUMAN_OWNED",
        assignedHumanId: params.actorId,
        takenOverAt: now,
        aiPausedForThread: true,
        escalationReason: params.note ? params.note.slice(0, 400) : existing.escalationReason,
        lastMessageAt: now,
      },
    });
    if (hasMessageDelegate()) {
      await prisma.frontDeskMessage.create({
        data: {
          businessId: params.businessId,
          conversationId: existing.id,
          role: "system",
          channel: existing.channel,
          text: `Human team member took over this conversation${params.note ? ` (${params.note.slice(0, 120)})` : ""}. Automated AI replies are paused for this thread.`,
          actorId: params.actorId,
        },
      });
    }
  } else if (params.action === "reply") {
    const cleanText = String(params.message || "").trim();
    if (!cleanText) {
      return { ok: false, error: "A reply message is required." };
    }
    updatedRow = await prisma.frontDeskConversation.update({
      where: { id: existing.id },
      data: {
        status: "HUMAN_OWNED",
        assignedHumanId: existing.assignedHumanId || params.actorId,
        takenOverAt: existing.takenOverAt || now,
        aiPausedForThread: true,
        lastMessageAt: now,
      },
    });
    if (hasMessageDelegate()) {
      await prisma.frontDeskMessage.create({
        data: {
          businessId: params.businessId,
          conversationId: existing.id,
          role: "human_agent",
          channel: existing.channel,
          text: cleanText.slice(0, 2000),
          actorId: params.actorId,
        },
      });
    }
  } else if (params.action === "resolve") {
    updatedRow = await prisma.frontDeskConversation.update({
      where: { id: existing.id },
      data: {
        status: "RESOLVED",
        resolvedAt: now,
        aiPausedForThread: false,
        lastMessageAt: now,
      },
    });
    if (hasMessageDelegate()) {
      await prisma.frontDeskMessage.create({
        data: {
          businessId: params.businessId,
          conversationId: existing.id,
          role: "system",
          channel: existing.channel,
          text: `Conversation marked resolved by team${params.note ? `: ${params.note.slice(0, 140)}` : ""}.`,
          actorId: params.actorId,
        },
      });
    }
  } else if (params.action === "return_to_ai") {
    updatedRow = await prisma.frontDeskConversation.update({
      where: { id: existing.id },
      data: {
        status: "ACTIVE",
        aiPausedForThread: false,
        lastMessageAt: now,
      },
    });
    if (hasMessageDelegate()) {
      await prisma.frontDeskMessage.create({
        data: {
          businessId: params.businessId,
          conversationId: existing.id,
          role: "system",
          channel: existing.channel,
          text: "Conversation returned to the AI Front Desk by the business team.",
          actorId: params.actorId,
        },
      });
    }
  }

  platformAudit.record({
    source: "ai_front_desk",
    action: `handoff.${params.action}`,
    outcome: "SUCCESS",
    tenantId: params.businessId,
    actorRole: params.actorRole,
    actorId: params.actorId,
    correlationId: `handoff_${existing.id}_${Date.now()}`,
    subjectType: "FrontDeskConversation",
    subjectId: existing.id,
    metadata: {
      externalThreadId: existing.externalThreadId,
      previousStatus: existing.status,
      newStatus: updatedRow.status,
      aiPausedForThread: updatedRow.aiPausedForThread,
    },
  });

  const hydrated = await getDurableConversation(params.businessId, existing.id);
  return { ok: true, conversation: hydrated ?? mapConversationRow(updatedRow) };
}

export async function listCustomerMemories(businessId: string, limit = 40): Promise<CustomerMemoryRecord[]> {
  if (!businessId) throw new Error("businessId required — tenant isolation enforced.");
  if (!hasMemoryDelegate()) return [];
  try {
    const rows = await prisma.frontDeskCustomerMemory.findMany({
      where: { businessId },
      orderBy: { lastInteractionAt: "desc" },
      take: Math.max(1, Math.min(limit, 100)),
    });
    return rows.map(mapMemoryRow);
  } catch {
    return [];
  }
}

export async function updateCustomerMemoryConsent(params: {
  businessId: string;
  customerKey: string;
  consentStatus: MemoryConsentStatus;
  actorId: string;
  actorRole: "OWNER" | "ADMIN" | "MANAGER";
}): Promise<CustomerMemoryRecord | null> {
  if (!hasMemoryDelegate()) return null;
  const key = params.customerKey.startsWith("phone:") || params.customerKey.startsWith("id:")
    ? params.customerKey
    : normalizeCustomerKey(params.customerKey);
  if (!key) return null;

  const existing = await prisma.frontDeskCustomerMemory.findUnique({
    where: { businessId_customerKey: { businessId: params.businessId, customerKey: key } },
  });
  if (!existing) return null;

  const updated = await prisma.frontDeskCustomerMemory.update({
    where: { id: existing.id },
    data: {
      consentStatus: params.consentStatus,
      consentUpdatedAt: new Date(),
      ...(params.consentStatus === "REVOKED"
        ? { summary: null, preferencesJson: "{}", lastTopic: null, openFollowUpSummary: null }
        : {}),
    },
  });

  platformAudit.record({
    source: "ai_front_desk",
    action: "memory.consent.updated",
    outcome: "SUCCESS",
    tenantId: params.businessId,
    actorRole: params.actorRole,
    actorId: params.actorId,
    correlationId: `mem_${existing.id}_${Date.now()}`,
    subjectType: "FrontDeskCustomerMemory",
    subjectId: existing.id,
    metadata: { consentStatus: params.consentStatus },
  });

  return mapMemoryRow(updated);
}

export async function eraseCustomerMemoryAndHistory(params: {
  businessId: string;
  customerKeyOrPhone: string;
  actorId?: string | null;
}): Promise<{ deletedMemories: number; deletedConversations: number }> {
  const key = params.customerKeyOrPhone.startsWith("phone:") || params.customerKeyOrPhone.startsWith("id:")
    ? params.customerKeyOrPhone
    : normalizeCustomerKey(params.customerKeyOrPhone);
  if (!key) return { deletedMemories: 0, deletedConversations: 0 };

  let deletedMemories = 0;
  let deletedConversations = 0;

  if (hasMemoryDelegate()) {
    const res = await prisma.frontDeskCustomerMemory.deleteMany({
      where: { businessId: params.businessId, customerKey: key },
    }).catch(() => ({ count: 0 }));
    deletedMemories = res.count;
  }
  if (hasConversationDelegate()) {
    const res = await prisma.frontDeskConversation.deleteMany({
      where: { businessId: params.businessId, customerKey: key },
    }).catch(() => ({ count: 0 }));
    deletedConversations = res.count;
  }

  platformAudit.record({
    source: "ai_front_desk",
    action: "memory.erased",
    outcome: "SUCCESS",
    tenantId: params.businessId,
    actorRole: params.actorId ? "OWNER" : "SYSTEM",
    actorId: params.actorId ?? null,
    correlationId: `erase_${Date.now()}`,
    subjectType: "FrontDeskCustomerMemory",
    subjectId: key,
    metadata: { deletedMemories, deletedConversations },
  });

  return { deletedMemories, deletedConversations };
}
