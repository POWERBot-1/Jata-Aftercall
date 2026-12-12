"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { StatusPill } from "@/components/ui/StatusPill";
import { WorkspacePanel } from "@/components/workspace/WorkspaceUI";
import { formatDateTime } from "@/lib/format";
import {
  Activity,
  Bot,
  CalendarClock,
  CheckCircle2,
  Globe,
  Loader2,
  MessageSquare,
  Radio,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCheck,
  Users,
  XCircle,
} from "lucide-react";

type OperationsSection = "orchestration" | "handoff" | "agent_channels" | "memory_followups" | "improvements";

function channelBadgeTone(status: string): "success" | "warning" | "neutral" | "danger" {
  if (status === "ACTIVE") return "success";
  if (status === "READY") return "warning";
  if (status === "NOT_ENTITLED") return "danger";
  return "neutral";
}

function channelStatusText(status: string): string {
  switch (status) {
    case "ACTIVE":
      return "Active";
    case "READY":
      return "Ready";
    case "PROVIDER_UNCONFIGURED":
      return "Provider setup required";
    case "TIER_UPGRADE_REQUIRED":
      return "Voice tier (KES 3,999/mo)";
    case "NOT_ENTITLED":
      return "Subscription required";
    default:
      return status;
  }
}

export default function AIFrontDeskOperationsCenter({
  businessId,
  section,
  onMutated,
}: {
  businessId: string;
  section: OperationsSection;
  onMutated?: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Handoff & Conversations state
  const [conversations, setConversations] = useState<any[]>([]);
  const [selectedConvId, setSelectedConvId] = useState<string | null>(null);
  const [humanReply, setHumanReply] = useState("");
  const [convFilter, setConvFilter] = useState("ALL");

  // Agent & Channels state
  const [agentData, setAgentData] = useState<any>(null);
  const [agentName, setAgentName] = useState("");
  const [agentInstructions, setAgentInstructions] = useState("");
  const [agentLanguages, setAgentLanguages] = useState<string[]>(["en", "sw"]);
  const [agentMaxSteps, setAgentMaxSteps] = useState(6);
  const [agentAllowedTools, setAgentAllowedTools] = useState<string[]>([]);

  // Memory & Follow-ups state
  const [memories, setMemories] = useState<any[]>([]);
  const [followUps, setFollowUps] = useState<any[]>([]);
  const [fuPhone, setFuPhone] = useState("");
  const [fuName, setFuName] = useState("");
  const [fuPurpose, setFuPurpose] = useState("");
  const [fuMessage, setFuMessage] = useState("");
  const [fuChannel, setFuChannel] = useState("web_chat");
  const [fuConsent, setFuConsent] = useState(true);

  // Autonomous Improvements state
  const [proposals, setProposals] = useState<any[]>([]);
  const [proposalDrafts, setProposalDrafts] = useState<Record<string, string>>({});
  const [newPropQuestion, setNewPropQuestion] = useState("");
  const [newPropAnswer, setNewPropAnswer] = useState("");

  // Master Orchestration state
  const [orchContext, setOrchContext] = useState<any>(null);

  const loadSection = useCallback(async () => {
    if (!businessId) return;
    setLoading(true);
    setError(null);
    try {
      if (section === "orchestration") {
        const res = await fetch(`/api/orchestration?businessId=${encodeURIComponent(businessId)}`, {
          cache: "no-store",
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Could not load Master Orchestration status.");
        setOrchContext(data.context ?? null);
      } else if (section === "handoff") {
        const res = await fetch(
          `/api/ai/conversations?businessId=${encodeURIComponent(businessId)}&status=${encodeURIComponent(convFilter)}`,
          { cache: "no-store" },
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Could not load conversations.");
        const list = Array.isArray(data.conversations) ? data.conversations : [];
        setConversations(list);
        if (list.length > 0 && !list.some((c: any) => c.id === selectedConvId)) {
          setSelectedConvId(list[0].id);
        }
      } else if (section === "agent_channels") {
        const res = await fetch(`/api/ai/agent?businessId=${encodeURIComponent(businessId)}`, {
          cache: "no-store",
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Could not load agent settings.");
        setAgentData(data);
        if (data.agent) {
          setAgentName(data.agent.name || "");
          setAgentInstructions(data.agent.instructions || "");
          setAgentLanguages(Array.isArray(data.agent.languages) ? data.agent.languages : ["en", "sw"]);
          setAgentMaxSteps(Number(data.agent.maxSteps || 6));
          setAgentAllowedTools(Array.isArray(data.agent.allowedTools) ? data.agent.allowedTools : []);
        }
      } else if (section === "memory_followups") {
        const [memRes, fuRes] = await Promise.all([
          fetch(`/api/ai/memory?businessId=${encodeURIComponent(businessId)}`, { cache: "no-store" }),
          fetch(`/api/ai/followups?businessId=${encodeURIComponent(businessId)}`, { cache: "no-store" }),
        ]);
        const [memData, fuData] = await Promise.all([
          memRes.json().catch(() => ({})),
          fuRes.json().catch(() => ({})),
        ]);
        if (!memRes.ok) throw new Error(memData.error || "Could not load customer memories.");
        if (!fuRes.ok) throw new Error(fuData.error || "Could not load follow-ups.");
        setMemories(Array.isArray(memData.memories) ? memData.memories : []);
        setFollowUps(Array.isArray(fuData.tasks) ? fuData.tasks : []);
      } else if (section === "improvements") {
        const res = await fetch(`/api/ai/improvements?businessId=${encodeURIComponent(businessId)}`, {
          cache: "no-store",
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Could not load improvement proposals.");
        setProposals(Array.isArray(data.proposals) ? data.proposals : []);
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to load data.");
    } finally {
      setLoading(false);
    }
  }, [businessId, section, convFilter, selectedConvId]);

  useEffect(() => {
    void loadSection();
  }, [loadSection]);

  async function handleHandoffAction(
    conversationId: string,
    action: "takeover" | "reply" | "resolve" | "return_to_ai",
  ) {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch(`/api/ai/conversations/${encodeURIComponent(conversationId)}/handoff`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          businessId,
          action,
          ...(action === "reply" ? { message: humanReply } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Handoff action failed.");
      if (action === "reply") setHumanReply("");
      setNotice(
        action === "takeover"
          ? "You took over this conversation. Automated AI replies are paused on this thread."
          : action === "reply"
            ? "Human reply recorded in thread."
            : action === "resolve"
              ? "Conversation marked resolved."
              : "Conversation returned to the AI Front Desk.",
      );
      await loadSection();
      onMutated?.();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Action failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveAgent(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch("/api/ai/agent", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          businessId,
          name: agentName,
          instructions: agentInstructions,
          languages: agentLanguages,
          maxSteps: agentMaxSteps,
          allowedTools: agentAllowedTools,
          isEnabled: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to save agent configuration.");
      setNotice("AI Front Desk employee configuration saved with immutable safety guardrails.");
      await loadSection();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Could not save agent configuration.");
    } finally {
      setBusy(false);
    }
  }

  async function handleConsentChange(customerKey: string, consentStatus: string) {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch("/api/ai/memory", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ businessId, customerKey, consentStatus }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not update consent.");
      setNotice(`Memory consent updated to ${consentStatus}.`);
      await loadSection();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to update consent.");
    } finally {
      setBusy(false);
    }
  }

  async function handleEraseMemory(customerKey: string) {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch(
        `/api/ai/memory?businessId=${encodeURIComponent(businessId)}&customerKey=${encodeURIComponent(customerKey)}`,
        { method: "DELETE" },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not erase customer memory.");
      setNotice("Customer memory and linked conversation history erased.");
      await loadSection();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erase failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleScheduleFollowUp(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch("/api/ai/followups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          businessId,
          customerPhone: fuPhone,
          customerName: fuName,
          purpose: fuPurpose,
          messageDraft: fuMessage,
          channel: fuChannel,
          consentVerified: fuConsent,
          scheduledFor: new Date(Date.now() + 60_000).toISOString(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not schedule follow-up.");
      setFuPhone("");
      setFuName("");
      setFuPurpose("");
      setFuMessage("");
      setNotice(data.idempotent ? "Identical follow-up already scheduled (idempotent)." : "Authorized follow-up task scheduled.");
      await loadSection();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to schedule follow-up.");
    } finally {
      setBusy(false);
    }
  }

  async function handleFollowUpAction(action: "drain" | "cancel", taskId?: string) {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch("/api/ai/followups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ businessId, action, ...(taskId ? { taskId } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Follow-up action failed.");
      setNotice(
        action === "drain"
          ? `Follow-up worker ran: ${data.summary?.completed ?? 0} completed, ${data.summary?.blocked ?? 0} blocked, ${data.summary?.retried ?? 0} retried.`
          : "Follow-up task cancelled.",
      );
      await loadSection();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Follow-up operation failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleImprovementAction(
    action: "scan" | "create" | "approve" | "reject" | "rollback",
    proposalId?: string,
  ) {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const payload: Record<string, unknown> = { businessId, action };
      if (proposalId) payload.proposalId = proposalId;
      if (action === "approve" && proposalId && proposalDrafts[proposalId]) {
        payload.editedAnswer = proposalDrafts[proposalId];
      }
      if (action === "create") {
        payload.question = newPropQuestion;
        payload.proposedAnswer = newPropAnswer;
      }

      const res = await fetch("/api/ai/improvements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Improvement action failed.");

      if (action === "create") {
        setNewPropQuestion("");
        setNewPropAnswer("");
      }
      setNotice(
        action === "scan"
          ? `Scanned operational evidence: ${data.created?.length ?? 0} new proposal(s) generated and evaluated against frozen regression.`
          : action === "create"
            ? `Proposal evaluated against frozen-v1 regression (${data.proposal?.regressionScore ?? 0}/100).`
            : action === "approve"
              ? "Proposal approved and promoted to your Business Brain FAQ with rollback snapshot."
              : action === "rollback"
                ? "Approved knowledge change safely rolled back to its previous snapshot."
                : "Proposal rejected.",
      );
      await loadSection();
      onMutated?.();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Operation failed.");
    } finally {
      setBusy(false);
    }
  }

  const selectedConv = conversations.find((c) => c.id === selectedConvId) || conversations[0] || null;

  return (
    <div className="ws-stack">
      {notice ? (
        <div
          role="status"
          className="rounded-[var(--ws-radius-md)] border px-3.5 py-2.5 text-sm"
          style={{
            borderColor: "rgba(45, 118, 92, 0.35)",
            background: "var(--ws-jade-soft)",
            color: "var(--ws-jade)",
          }}
        >
          {notice}
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="rounded-[var(--ws-radius-md)] border px-3.5 py-2.5 text-sm"
          style={{
            borderColor: "rgba(181, 61, 46, 0.35)",
            background: "var(--ws-red-soft)",
            color: "var(--ws-red)",
          }}
        >
          {error}
        </div>
      ) : null}

      {loading ? (
        <WorkspacePanel>
          <div className="flex items-center gap-2 text-sm" style={{ color: "var(--ws-muted)" }}>
            <Loader2 size={16} className="animate-spin" aria-hidden="true" /> Loading front desk operations…
          </div>
        </WorkspacePanel>
      ) : null}

      {/* ── SECTION 1: LIVE HUMAN HANDOFF & DURABLE CONVERSATION INBOX ── */}
      {!loading && section === "handoff" ? (
        <WorkspacePanel>
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
            <div>
              <h3 className="text-base font-bold" style={{ color: "var(--ws-text)" }}>
                Human handoff &amp; durable conversations
              </h3>
              <p className="ws-tiny ws-muted">
                Take over escalated chats across Website Chat, WhatsApp, SMS, and Voice. While you own a thread, AI auto-replies stay locked off.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {["ALL", "WAITING_FOR_HUMAN", "HUMAN_OWNED", "ACTIVE", "RESOLVED"].map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setConvFilter(st)}
                  className="min-h-9 rounded-full border px-3 text-[11px] font-semibold"
                  style={{
                    borderColor: convFilter === st ? "var(--ws-amber)" : "var(--ws-line)",
                    background: convFilter === st ? "var(--ws-amber-soft)" : "var(--ws-paper)",
                    color: convFilter === st ? "var(--ws-amber-deep)" : "var(--ws-text)",
                  }}
                >
                  {st.replace(/_/g, " ")}
                </button>
              ))}
              <button type="button" onClick={() => void loadSection()} className="jata-btn jata-btn-secondary jata-btn-sm">
                <RefreshCw size={13} aria-hidden="true" />
              </button>
            </div>
          </div>

          {conversations.length === 0 ? (
            <p className="ws-tiny ws-muted py-4">
              No durable conversations recorded for this filter yet. Live customer messages from Web Chat, WhatsApp, SMS, and Voice appear here automatically.
            </p>
          ) : (
            <div className="grid gap-4 lg:grid-cols-3">
              <div className="space-y-2">
                {conversations.map((conv) => (
                  <button
                    key={conv.id}
                    type="button"
                    onClick={() => setSelectedConvId(conv.id)}
                    className="w-full rounded-[var(--ws-radius-md)] border p-3 text-left transition"
                    style={{
                      borderColor: selectedConv?.id === conv.id ? "var(--ws-amber)" : "var(--ws-line)",
                      background: selectedConv?.id === conv.id ? "var(--ws-amber-soft)" : "var(--ws-paper)",
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold" style={{ color: "var(--ws-text)" }}>
                        {conv.customerName || conv.customerPhone || conv.externalThreadId.slice(0, 18)}
                      </span>
                      <StatusPill
                        tone={
                          conv.status === "WAITING_FOR_HUMAN"
                            ? "warning"
                            : conv.status === "HUMAN_OWNED"
                              ? "danger"
                              : conv.status === "RESOLVED"
                                ? "success"
                                : "neutral"
                        }
                      >
                        {conv.status.replace(/_/g, " ")}
                      </StatusPill>
                    </div>
                    <p className="ws-tiny ws-muted mt-1">
                      Channel: {conv.channel} · Lang: {conv.preferredLanguage}
                      {conv.aiPausedForThread ? " · AI paused" : ""}
                    </p>
                    {conv.escalationReason ? (
                      <p className="ws-tiny mt-1 line-clamp-2" style={{ color: "var(--ws-amber-deep)" }}>
                        Escalation: {conv.escalationReason}
                      </p>
                    ) : null}
                  </button>
                ))}
              </div>

              {selectedConv ? (
                <div
                  className="flex flex-col rounded-[var(--ws-radius-md)] border p-3 lg:col-span-2"
                  style={{ borderColor: "var(--ws-line)", background: "var(--ws-paper)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2.5" style={{ borderColor: "var(--ws-line)" }}>
                    <div>
                      <p className="text-sm font-bold" style={{ color: "var(--ws-text)" }}>
                        {selectedConv.customerName || "Customer"} {selectedConv.customerPhone ? `(${selectedConv.customerPhone})` : ""}
                      </p>
                      <p className="ws-tiny ws-muted">
                        Thread {selectedConv.externalThreadId} · {selectedConv.channel}
                        {selectedConv.memory?.channelsSeen?.length
                          ? ` · Seen on: ${selectedConv.memory.channelsSeen.join(", ")}`
                          : ""}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {!selectedConv.aiPausedForThread ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleHandoffAction(selectedConv.id, "takeover")}
                          className="jata-btn jata-btn-primary jata-btn-sm"
                        >
                          <UserCheck size={14} aria-hidden="true" /> Take over
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleHandoffAction(selectedConv.id, "return_to_ai")}
                          className="jata-btn jata-btn-secondary jata-btn-sm"
                        >
                          <Bot size={14} aria-hidden="true" /> Return to AI
                        </button>
                      )}
                      {selectedConv.status !== "RESOLVED" ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleHandoffAction(selectedConv.id, "resolve")}
                          className="jata-btn jata-btn-secondary jata-btn-sm"
                        >
                          <CheckCircle2 size={14} aria-hidden="true" /> Resolve
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {selectedConv.memory ? (
                    <div
                      className="mt-2.5 rounded-lg border px-3 py-2 text-xs"
                      style={{ borderColor: "var(--ws-line)", background: "var(--ws-surface)" }}
                    >
                      <strong>Customer memory:</strong> {selectedConv.memory.summary || "No summary yet"} · Consent:{" "}
                      <code>{selectedConv.memory.consentStatus}</code> · Interactions: {selectedConv.memory.interactionCount}
                    </div>
                  ) : null}

                  <div className="my-3 max-h-72 space-y-2 overflow-y-auto pr-1">
                    {(selectedConv.messages || []).map((m: any) => (
                      <div
                        key={m.id}
                        className={`rounded-xl border px-3 py-2 text-xs ${
                          m.role === "customer"
                            ? "mr-8"
                            : m.role === "human_agent"
                              ? "ml-8"
                              : "ml-4"
                        }`}
                        style={{
                          borderColor: "var(--ws-line)",
                          background:
                            m.role === "human_agent"
                              ? "var(--ws-jade-soft)"
                              : m.role === "customer"
                                ? "var(--ws-surface)"
                                : "var(--ws-amber-soft)",
                        }}
                      >
                        <div className="flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wide" style={{ color: "var(--ws-muted)" }}>
                          <span>{m.role === "human_agent" ? "Human team reply" : m.role}</span>
                          <span>{m.channel}</span>
                        </div>
                        <p className="mt-1 whitespace-pre-wrap" style={{ color: "var(--ws-text)" }}>
                          {m.text}
                        </p>
                      </div>
                    ))}
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (humanReply.trim()) void handleHandoffAction(selectedConv.id, "reply");
                    }}
                    className="flex gap-2 border-t pt-2.5"
                    style={{ borderColor: "var(--ws-line)" }}
                  >
                    <input
                      type="text"
                      value={humanReply}
                      onChange={(e) => setHumanReply(e.target.value)}
                      placeholder="Reply directly as a human team member (pauses AI on this thread)…"
                      className="jata-input min-w-0 flex-1"
                    />
                    <button type="submit" disabled={busy || !humanReply.trim()} className="jata-btn jata-btn-primary jata-btn-sm">
                      <Send size={14} aria-hidden="true" /> Reply
                    </button>
                  </form>
                </div>
              ) : null}
            </div>
          )}
        </WorkspacePanel>
      ) : null}

      {/* ── SECTION 2: AGENT RUNTIME, CHANNELS & COMMERCIAL TIER MATRIX ── */}
      {!loading && section === "agent_channels" && agentData ? (
        <div className="ws-stack">
          <WorkspacePanel>
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
              <div>
                <h3 className="text-base font-bold" style={{ color: "var(--ws-text)" }}>
                  Omnichannel readiness &amp; KES 499 package boundaries
                </h3>
                <p className="ws-tiny ws-muted">
                  Clear separation between what is active on KES 499/month Starter, what needs external provider credentials, and what belongs to higher tiers.
                </p>
              </div>
              <StatusPill tone={agentData.readinessMatrix?.entitled ? "success" : "warning"}>
                {agentData.readinessMatrix?.heldTierKey
                  ? `${agentData.readinessMatrix.heldTierKey} · KES ${agentData.readinessMatrix.heldTierPriceKES}/mo`
                  : "Not subscribed (KES 499/mo Starter)"}
              </StatusPill>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              {(agentData.readinessMatrix?.channels || []).map((ch: any) => (
                <div
                  key={ch.channel}
                  className="rounded-[var(--ws-radius-md)] border p-3"
                  style={{ borderColor: "var(--ws-line)", background: "var(--ws-paper)" }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-sm font-bold" style={{ color: "var(--ws-text)" }}>
                      <Radio size={14} aria-hidden="true" /> {ch.label}
                    </span>
                    <StatusPill tone={channelBadgeTone(ch.providerStatus)}>
                      {channelStatusText(ch.providerStatus)}
                    </StatusPill>
                  </div>
                  <p className="ws-tiny mt-1.5" style={{ color: "var(--ws-text)" }}>
                    {ch.customerVisibleSummary}
                  </p>
                  <p className="ws-tiny ws-muted mt-1">
                    Tier: {ch.minimumTierLabel}
                  </p>
                </div>
              ))}
            </div>
          </WorkspacePanel>

          <WorkspacePanel>
            <h3 className="text-base font-bold" style={{ color: "var(--ws-text)" }}>
              AI Business Employee configuration (Mastra + LangGraph native runtime)
            </h3>
            <p className="ws-tiny ws-muted mt-0.5">
              Immutable platform guardrails always stay enforced first; HIGH_RISK tools (refund, cancel order, price/inventory override, business config mutation) can never be granted to the AI.
            </p>

            <form onSubmit={handleSaveAgent} className="mt-3 space-y-3">
              <div className="grid gap-3 md:grid-cols-2">
                <div>
                  <label className="ws-tiny font-semibold" htmlFor="fd-agent-name">Employee display name</label>
                  <input
                    id="fd-agent-name"
                    type="text"
                    value={agentName}
                    onChange={(e) => setAgentName(e.target.value)}
                    className="jata-input mt-1 w-full"
                    maxLength={80}
                  />
                </div>
                <div>
                  <label className="ws-tiny font-semibold" htmlFor="fd-agent-steps">Step budget (1–10)</label>
                  <input
                    id="fd-agent-steps"
                    type="number"
                    min={1}
                    max={10}
                    value={agentMaxSteps}
                    onChange={(e) => setAgentMaxSteps(Number(e.target.value))}
                    className="jata-input mt-1 w-full"
                  />
                </div>
              </div>

              <div>
                <label className="ws-tiny font-semibold" htmlFor="fd-agent-instructions">
                  Tenant persona &amp; desk instructions (appended after immutable guardrails)
                </label>
                <textarea
                  id="fd-agent-instructions"
                  rows={3}
                  value={agentInstructions}
                  onChange={(e) => setAgentInstructions(e.target.value)}
                  className="jata-input mt-1 w-full"
                />
              </div>

              <div>
                <p className="ws-tiny font-semibold">Languages supported</p>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {[
                    { code: "en", label: "English" },
                    { code: "sw", label: "Kiswahili" },
                    { code: "sheng", label: "Sheng / Kenyan conversational" },
                  ].map((lang) => {
                    const active = agentLanguages.includes(lang.code);
                    return (
                      <button
                        key={lang.code}
                        type="button"
                        onClick={() =>
                          setAgentLanguages((prev) =>
                            prev.includes(lang.code)
                              ? prev.filter((l) => l !== lang.code)
                              : [...prev, lang.code],
                          )
                        }
                        className="min-h-9 rounded-full border px-3 text-xs font-semibold"
                        style={{
                          borderColor: active ? "var(--ws-amber)" : "var(--ws-line)",
                          background: active ? "var(--ws-amber-soft)" : "var(--ws-paper)",
                          color: active ? "var(--ws-amber-deep)" : "var(--ws-text)",
                        }}
                      >
                        {lang.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <p className="ws-tiny font-semibold">
                  Deterministic 22-tool permission boundary ({agentAllowedTools.length} granted · 5 HIGH_RISK permanently locked)
                </p>
                <div className="mt-1.5 grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                  {(agentData.toolCatalogue || []).map((tool: any) => {
                    const checked = agentAllowedTools.includes(tool.name);
                    const locked = !tool.grantableToAgent;
                    return (
                      <label
                        key={tool.name}
                        className="flex items-start gap-2 rounded-lg border px-2.5 py-2 text-xs"
                        style={{
                          borderColor: "var(--ws-line)",
                          background: locked ? "var(--ws-red-soft)" : "var(--ws-paper)",
                          opacity: locked ? 0.8 : 1,
                        }}
                      >
                        <input
                          type="checkbox"
                          disabled={locked}
                          checked={!locked && checked}
                          onChange={(e) => {
                            if (locked) return;
                            setAgentAllowedTools((prev) =>
                              e.target.checked
                                ? Array.from(new Set([...prev, tool.name]))
                                : prev.filter((t) => t !== tool.name),
                            );
                          }}
                          className="mt-0.5"
                        />
                        <span>
                          <strong>{tool.name}</strong>{" "}
                          <span className="ws-tiny ws-muted">({tool.category})</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <button type="submit" disabled={busy} className="jata-btn jata-btn-primary">
                <ShieldCheck size={15} aria-hidden="true" /> Save agent configuration
              </button>
            </form>
          </WorkspacePanel>

          <WorkspacePanel>
            <h3 className="text-sm font-bold" style={{ color: "var(--ws-text)" }}>
              Recent durable graph checkpoints &amp; audit trail
            </h3>
            <div className="mt-2 grid gap-3 md:grid-cols-2">
              <div className="space-y-1.5">
                <p className="ws-tiny font-semibold ws-muted">LangGraph Checkpoints ({agentData.checkpoints?.length ?? 0})</p>
                {(agentData.checkpoints || []).slice(0, 6).map((cp: any, idx: number) => (
                  <div
                    key={`${cp.threadId}-${cp.step}-${idx}`}
                    className="rounded-lg border px-2.5 py-1.5 text-xs"
                    style={{ borderColor: "var(--ws-line)" }}
                  >
                    <strong>{cp.threadId}</strong> · step {cp.step} · node <code>{cp.node}</code> · {cp.status}
                  </div>
                ))}
                {(agentData.checkpoints || []).length === 0 ? (
                  <p className="ws-tiny ws-muted">No graph checkpoints recorded yet.</p>
                ) : null}
              </div>
              <div className="space-y-1.5">
                <p className="ws-tiny font-semibold ws-muted">AI Front Desk Audit Trail ({agentData.auditEvents?.length ?? 0})</p>
                {(agentData.auditEvents || []).slice(0, 6).map((ev: any) => (
                  <div
                    key={ev.id}
                    className="rounded-lg border px-2.5 py-1.5 text-xs"
                    style={{ borderColor: "var(--ws-line)" }}
                  >
                    <strong>{ev.action}</strong> · {ev.outcome} · {ev.actorRole}
                  </div>
                ))}
                {(agentData.auditEvents || []).length === 0 ? (
                  <p className="ws-tiny ws-muted">No audit events recorded yet.</p>
                ) : null}
              </div>
            </div>
          </WorkspacePanel>
        </div>
      ) : null}

      {/* ── SECTION 3: CONSENT-AWARE CUSTOMER MEMORY & DURABLE FOLLOW-UPS ── */}
      {!loading && section === "memory_followups" ? (
        <div className="ws-stack">
          <WorkspacePanel>
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
              <div>
                <h3 className="text-base font-bold" style={{ color: "var(--ws-text)" }}>
                  Persistent cross-channel customer memory
                </h3>
                <p className="ws-tiny ws-muted">
                  Strictly tenant-isolated &amp; consent-aware. Revoking consent immediately wipes stored summaries and blocks automated follow-ups.
                </p>
              </div>
              <span className="ws-tiny ws-muted flex items-center gap-1">
                <Users size={14} aria-hidden="true" /> {memories.length} profile(s)
              </span>
            </div>

            {memories.length === 0 ? (
              <p className="ws-tiny ws-muted py-3">
                No cross-channel customer memory profiles yet. When a customer shares their phone on Web Chat, WhatsApp, SMS, or Voice, their profile appears here.
              </p>
            ) : (
              <div className="space-y-2.5">
                {memories.map((mem) => (
                  <div
                    key={mem.id}
                    className="rounded-[var(--ws-radius-md)] border p-3"
                    style={{ borderColor: "var(--ws-line)", background: "var(--ws-paper)" }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-bold" style={{ color: "var(--ws-text)" }}>
                          {mem.customerName || "Customer"} · {mem.customerPhone || mem.customerKey}
                        </p>
                        <p className="ws-tiny ws-muted">
                          Channels: {(mem.channelsSeen || []).join(", ") || mem.lastChannel} · Preferred lang: {mem.preferredLanguage} · Interactions: {mem.interactionCount}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <StatusPill
                          tone={
                            mem.consentStatus === "OPTED_IN"
                              ? "success"
                              : mem.consentStatus === "REVOKED"
                                ? "danger"
                                : "neutral"
                          }
                        >
                          {mem.consentStatus}
                        </StatusPill>
                        <select
                          aria-label={`Consent for ${mem.customerKey}`}
                          value={mem.consentStatus}
                          disabled={busy}
                          onChange={(e) => void handleConsentChange(mem.customerKey, e.target.value)}
                          className="jata-input text-xs"
                        >
                          <option value="TRANSACTIONAL_ONLY">TRANSACTIONAL_ONLY</option>
                          <option value="OPTED_IN">OPTED_IN</option>
                          <option value="REVOKED">REVOKED</option>
                        </select>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleEraseMemory(mem.customerKey)}
                          className="jata-btn jata-btn-secondary jata-btn-sm"
                          title="Erase customer memory & history"
                        >
                          <Trash2 size={13} aria-hidden="true" /> Erase
                        </button>
                      </div>
                    </div>
                    {mem.summary ? (
                      <p className="ws-tiny mt-1.5" style={{ color: "var(--ws-text)" }}>
                        Summary: {mem.summary}
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </WorkspacePanel>

          <WorkspacePanel>
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
              <div>
                <h3 className="text-base font-bold" style={{ color: "var(--ws-text)" }}>
                  Durable scheduled follow-ups
                </h3>
                <p className="ws-tiny ws-muted">
                  Idempotent, crash-recoverable tasks. Automatically blocked if the front desk is paused, suspended, human-owned, or customer consent is revoked.
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleFollowUpAction("drain")}
                className="jata-btn jata-btn-secondary jata-btn-sm"
              >
                <CalendarClock size={14} aria-hidden="true" /> Process due follow-ups
              </button>
            </div>

            <form onSubmit={handleScheduleFollowUp} className="mt-2 grid gap-2 md:grid-cols-2">
              <input
                type="text"
                value={fuPhone}
                onChange={(e) => setFuPhone(e.target.value)}
                placeholder="Customer phone (e.g. +254712345678)"
                className="jata-input"
                required
              />
              <input
                type="text"
                value={fuName}
                onChange={(e) => setFuName(e.target.value)}
                placeholder="Customer name (optional)"
                className="jata-input"
              />
              <input
                type="text"
                value={fuPurpose}
                onChange={(e) => setFuPurpose(e.target.value)}
                placeholder="Purpose (e.g. Quotation follow-up)"
                className="jata-input"
                required
              />
              <select value={fuChannel} onChange={(e) => setFuChannel(e.target.value)} className="jata-input">
                <option value="web_chat">Website Chat</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="sms">SMS</option>
              </select>
              <input
                type="text"
                value={fuMessage}
                onChange={(e) => setFuMessage(e.target.value)}
                placeholder="Authorized follow-up message draft…"
                className="jata-input md:col-span-2"
                required
              />
              <label className="flex items-center gap-2 text-xs md:col-span-2">
                <input
                  type="checkbox"
                  checked={fuConsent}
                  onChange={(e) => setFuConsent(e.target.checked)}
                />
                Customer explicitly requested or consented to this transactional follow-up
              </label>
              <div>
                <button type="submit" disabled={busy || !fuConsent} className="jata-btn jata-btn-primary jata-btn-sm">
                  Schedule follow-up
                </button>
              </div>
            </form>

            <div className="mt-4 space-y-2">
              {followUps.map((task) => (
                <div
                  key={task.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5 text-xs"
                  style={{ borderColor: "var(--ws-line)", background: "var(--ws-paper)" }}
                >
                  <div>
                    <strong>{task.purpose}</strong> · {task.customerPhone} ({task.channel})
                    <p className="ws-tiny ws-muted">
                      {task.messageDraft} · attempts {task.attempts}/{task.maxAttempts}
                      {task.lastError ? ` · ${task.lastError}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <StatusPill
                      tone={
                        task.status === "COMPLETED"
                          ? "success"
                          : task.status === "PENDING"
                            ? "warning"
                            : "neutral"
                      }
                    >
                      {task.status}
                    </StatusPill>
                    {task.status === "PENDING" ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleFollowUpAction("cancel", task.id)}
                        className="jata-btn jata-btn-secondary jata-btn-sm"
                      >
                        Cancel
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
              {followUps.length === 0 ? (
                <p className="ws-tiny ws-muted">No scheduled follow-up tasks yet.</p>
              ) : null}
            </div>
          </WorkspacePanel>
        </div>
      ) : null}

      {/* ── SECTION 4: EVIDENCE-BASED AUTONOMOUS IMPROVEMENT LOOP ── */}
      {!loading && section === "improvements" ? (
        <div className="ws-stack">
          <WorkspacePanel>
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
              <div>
                <h3 className="text-base font-bold" style={{ color: "var(--ws-text)" }}>
                  Evidence-based improvement loop &amp; frozen regression gate
                </h3>
                <p className="ws-tiny ws-muted">
                  Scans unresolved enquiries and catalogue contradictions, scores every proposed answer against the frozen-v1 8-check safety &amp; pricing regression suite, requires owner approval, and keeps rollback snapshots.
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleImprovementAction("scan")}
                className="jata-btn jata-btn-primary jata-btn-sm"
              >
                <Sparkles size={14} aria-hidden="true" /> Scan gaps &amp; contradictions
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (newPropQuestion.trim() && newPropAnswer.trim()) {
                  void handleImprovementAction("create");
                }
              }}
              className="mb-4 grid gap-2 rounded-[var(--ws-radius-md)] border p-3"
              style={{ borderColor: "var(--ws-line)", background: "var(--ws-paper)" }}
            >
              <p className="ws-tiny font-semibold">Propose &amp; evaluate a new knowledge update</p>
              <input
                type="text"
                value={newPropQuestion}
                onChange={(e) => setNewPropQuestion(e.target.value)}
                placeholder="Customer question (e.g. What is your return policy?)"
                className="jata-input"
              />
              <textarea
                rows={2}
                value={newPropAnswer}
                onChange={(e) => setNewPropAnswer(e.target.value)}
                placeholder="Proposed grounded answer to test against frozen regression…"
                className="jata-input"
              />
              <div>
                <button
                  type="submit"
                  disabled={busy || !newPropQuestion.trim() || !newPropAnswer.trim()}
                  className="jata-btn jata-btn-secondary jata-btn-sm"
                >
                  Evaluate against frozen-v1 regression
                </button>
              </div>
            </form>

            {proposals.length === 0 ? (
              <p className="ws-tiny ws-muted">
                No improvement proposals yet. Click &ldquo;Scan gaps &amp; contradictions&rdquo; to inspect unresolved enquiries and stale document conflicts.
              </p>
            ) : (
              <div className="space-y-3">
                {proposals.map((prop) => (
                  <div
                    key={prop.id}
                    className="rounded-[var(--ws-radius-md)] border p-3"
                    style={{ borderColor: "var(--ws-line)", background: "var(--ws-paper)" }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="ws-tiny font-bold uppercase tracking-wide" style={{ color: "var(--ws-muted)" }}>
                          {prop.proposalType.replace(/_/g, " ")} · v{prop.version}
                        </span>
                        <h4 className="text-sm font-bold" style={{ color: "var(--ws-text)" }}>
                          {prop.question}
                        </h4>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <StatusPill tone={prop.regressionPassed ? "success" : "danger"}>
                          Frozen regression: {prop.regressionScore}/100 ({prop.regressionPassed ? "PASS" : "BLOCKED"})
                        </StatusPill>
                        <StatusPill
                          tone={
                            prop.status === "APPROVED"
                              ? "success"
                              : prop.status === "ROLLED_BACK"
                                ? "warning"
                                : prop.status === "REJECTED"
                                  ? "danger"
                                  : "neutral"
                          }
                        >
                          {prop.status.replace(/_/g, " ")}
                        </StatusPill>
                      </div>
                    </div>

                    {prop.status === "PENDING_REVIEW" ? (
                      <textarea
                        rows={2}
                        value={proposalDrafts[prop.id] ?? prop.proposedAnswer}
                        onChange={(e) =>
                          setProposalDrafts((prev) => ({ ...prev, [prop.id]: e.target.value }))
                        }
                        className="jata-input mt-2 w-full text-xs"
                      />
                    ) : (
                      <p className="mt-2 text-xs" style={{ color: "var(--ws-text)" }}>
                        {prop.proposedAnswer}
                      </p>
                    )}

                    <div className="mt-2 flex flex-wrap gap-1">
                      {(prop.regressionReport?.checks || []).map((chk: any) => (
                        <span
                          key={chk.id}
                          className="rounded-full border px-2 py-0.5 text-[10px] font-medium"
                          style={{
                            borderColor: chk.passed ? "rgba(45,118,92,0.3)" : "rgba(181,61,46,0.4)",
                            color: chk.passed ? "var(--ws-jade)" : "var(--ws-red)",
                          }}
                          title={chk.detail}
                        >
                          {chk.passed ? "✓" : "✕"} {chk.label}
                        </span>
                      ))}
                    </div>

                    <div className="mt-3 flex flex-wrap gap-2">
                      {prop.status === "PENDING_REVIEW" ? (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleImprovementAction("approve", prop.id)}
                            className="jata-btn jata-btn-primary jata-btn-sm"
                          >
                            <CheckCircle2 size={14} aria-hidden="true" /> Approve into Business Brain
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleImprovementAction("reject", prop.id)}
                            className="jata-btn jata-btn-secondary jata-btn-sm"
                          >
                            <XCircle size={14} aria-hidden="true" /> Reject
                          </button>
                        </>
                      ) : null}
                      {prop.status === "APPROVED" ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleImprovementAction("rollback", prop.id)}
                          className="jata-btn jata-btn-secondary jata-btn-sm"
                        >
                          <RotateCcw size={14} aria-hidden="true" /> Safe rollback
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </WorkspacePanel>
        </div>
      ) : null}

      {section === "orchestration" ? (
        <div className="ws-stack" data-master-orchestration-panel="true">
          <div className="grid gap-4 md:grid-cols-3">
            <WorkspacePanel
              title="Website Studio Bridge"
              meta="Website Studio builder & live intake"
              action={
                orchContext?.websiteStudio?.editorUrl ? (
                  <Link href={orchContext.websiteStudio.editorUrl} className="jata-btn jata-btn-secondary jata-btn-sm">
                    <Globe size={13} aria-hidden="true" /> Open Studio
                  </Link>
                ) : null
              }
            >
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="ws-muted">Entitlement</span>
                  <StatusPill tone={orchContext?.entitlements?.websiteStudio?.entitled ? "success" : "warning"}>
                    {orchContext?.entitlements?.websiteStudio?.entitled ? "Website Studio (KES 999)" : "Business Page (KES 149)"}
                  </StatusPill>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="ws-muted">Site status</span>
                  <span className="font-semibold">{orchContext?.websiteStudio?.status || "NONE"}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="ws-muted">Published version</span>
                  <span className="font-semibold">
                    {orchContext?.websiteStudio?.publishedVersion ? `v${orchContext.websiteStudio.publishedVersion}` : "Not published"}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="ws-muted">Shared brain pages</span>
                  <span className="font-semibold">{orchContext?.websiteStudio?.publishedWebsite?.pages?.length ?? 0}</span>
                </div>
              </div>
            </WorkspacePanel>

            <WorkspacePanel title="AI Front Desk Brain" meta="Shared business context & channels">
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="ws-muted">Operational status</span>
                  <StatusPill tone={orchContext?.entitlements?.aiFrontDesk?.publiclyOperational ? "success" : "warning"}>
                    {orchContext?.entitlements?.aiFrontDesk?.state || "NOT_ENTITLED"}
                  </StatusPill>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="ws-muted">Grounded catalogue</span>
                  <span className="font-semibold">
                    {orchContext?.aiFrontDesk?.productsCount ?? 0} products · {orchContext?.aiFrontDesk?.servicesCount ?? 0} services
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="ws-muted">Merchant payments</span>
                  <StatusPill tone={orchContext?.aiFrontDesk?.merchantPaymentConfigured ? "success" : "neutral"}>
                    {orchContext?.aiFrontDesk?.merchantPaymentConfigured ? "Configured (separate from JATA billing)" : "Not configured"}
                  </StatusPill>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="ws-muted">Human handoff queue</span>
                  <span className="font-semibold">{orchContext?.aiFrontDesk?.waitingForHumanCount ?? 0} open</span>
                </div>
              </div>
            </WorkspacePanel>

            <WorkspacePanel title="Orchestrated Intake & Actions" meta="Website → AI Front Desk workflows">
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="ws-muted">Website enquiries</span>
                  <span className="font-semibold">{orchContext?.customerIntake?.totalEnquiries ?? 0}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="ws-muted">Website bookings</span>
                  <span className="font-semibold">{orchContext?.customerIntake?.totalBookings ?? 0}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="ws-muted">Pending follow-ups</span>
                  <span className="font-semibold">{orchContext?.aiFrontDesk?.pendingFollowUpsCount ?? 0}</span>
                </div>
                <div className="pt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError(null);
                      setNotice(null);
                      try {
                        const res = await fetch("/api/orchestration", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            businessId,
                            capability: "frontdesk.run_followups",
                            payload: { limit: 10 },
                          }),
                        });
                        const data = await res.json().catch(() => ({}));
                        if (!res.ok) throw new Error(data.error?.message || data.error || "Could not run follow-ups.");
                        setNotice(`Master Orchestration drained due follow-ups (correlation: ${data.correlationId}).`);
                        await loadSection();
                        onMutated?.();
                      } catch (err) {
                        setError(err instanceof Error ? err.message : "Could not run follow-ups.");
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="jata-btn jata-btn-primary jata-btn-sm"
                  >
                    <Activity size={13} aria-hidden="true" /> Run Due Follow-Ups
                  </button>
                  {orchContext?.websiteStudio?.websiteId && orchContext?.websiteStudio?.publishedVersion > 0 ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        setError(null);
                        setNotice(null);
                        try {
                          const res = await fetch("/api/orchestration", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              businessId,
                              capability: "website.publish_sync",
                              idempotencyKey: `manual_sync_${businessId}_${Date.now()}`,
                              payload: {
                                websiteId: orchContext.websiteStudio.websiteId,
                                publishedVersion: orchContext.websiteStudio.publishedVersion,
                                slug: orchContext.business?.slug || "",
                              },
                            }),
                          });
                          const data = await res.json().catch(() => ({}));
                          if (!res.ok) throw new Error(data.error?.message || data.error || "Could not sync website context.");
                          setNotice(`Shared Business Brain refreshed from Website Studio (${data.correlationId}).`);
                          await loadSection();
                        } catch (err) {
                          setError(err instanceof Error ? err.message : "Could not sync website context.");
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="jata-btn jata-btn-secondary jata-btn-sm"
                    >
                      <RefreshCw size={13} aria-hidden="true" /> Sync Website Context
                    </button>
                  ) : null}
                </div>
              </div>
            </WorkspacePanel>
          </div>

          <WorkspacePanel
            title="Registered Master Orchestration Capabilities"
            meta={`${(orchContext?.capabilities || []).length} authoritative cross-product handlers`}
          >
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {(orchContext?.capabilities || []).map((cap: any) => (
                <div
                  key={cap.name}
                  className="rounded-lg border p-3 text-xs"
                  style={{ borderColor: "var(--ws-line)" }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold">{cap.name}</span>
                    <StatusPill tone="neutral">{cap.sourceProduct} → {cap.targetProduct}</StatusPill>
                  </div>
                  <p className="mt-1.5 ws-muted leading-relaxed">{cap.description}</p>
                </div>
              ))}
            </div>
          </WorkspacePanel>

          <WorkspacePanel
            title="Tenant-Isolated Cross-Product Audit Trail"
            meta="Durable PostgreSQL AuditEvent records correlated across Website Studio & AI Front Desk"
          >
            {(orchContext?.recentTraces || []).length === 0 ? (
              <p className="ws-small ws-muted">
                No Master Orchestration executions recorded for this business yet. Publishing a website, receiving a website enquiry or booking, or running orchestrated actions creates traceable records here.
              </p>
            ) : (
              <div className="space-y-2">
                {(orchContext?.recentTraces || []).map((trace: any) => (
                  <div
                    key={trace.id}
                    data-orchestration-trace={trace.capability}
                    className="rounded-lg border p-3 text-xs"
                    style={{ borderColor: "var(--ws-line)" }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold">{trace.capability}</span>
                        <StatusPill
                          tone={
                            trace.outcome === "COMPLETED"
                              ? "success"
                              : trace.outcome === "DENIED" || trace.outcome === "FAILED"
                                ? "danger"
                                : "warning"
                          }
                        >
                          {trace.outcome}
                        </StatusPill>
                        {trace.escalatedToHuman ? <StatusPill tone="warning">Human escalation</StatusPill> : null}
                      </div>
                      <span className="ws-tiny ws-muted">{formatDateTime(trace.at)}</span>
                    </div>
                    <p className="mt-1 ws-tiny ws-muted">
                      {trace.sourceProduct} → {trace.targetProduct}
                      {trace.correlationId ? ` · corr: ${trace.correlationId}` : ""}
                      {trace.subjectType && trace.subjectId ? ` · ${trace.subjectType}:${trace.subjectId}` : ""}
                      {trace.recoveryAction ? ` · recovery: ${trace.recoveryAction}` : ""}
                    </p>
                    {Array.isArray(trace.effects) && trace.effects.length > 0 ? (
                      <ul className="mt-1.5 flex flex-wrap gap-1.5">
                        {trace.effects.map((ef: any, idx: number) => (
                          <li
                            key={`${trace.id}-${idx}`}
                            className="rounded-full border px-2 py-0.5 text-[10px]"
                            style={{ borderColor: "var(--ws-line)" }}
                          >
                            {ef.resource}: {ef.data?.summary || ef.resourceId}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </WorkspacePanel>
        </div>
      ) : null}
    </div>
  );
}
