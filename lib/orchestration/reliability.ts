/**
 * JATA AFTERCALL — Multi-Channel Reliability, Fairness, Circuit Breaker & Durable Queue Engine.
 *
 * Provides production-grade execution resilience across all channels without adding
 * parallel databases or breaking the existing Prisma schema:
 *  1. Bounded exponential backoff + bounded jitter (`computeRetryBackoffMs`)
 *  2. Deterministic retryability classification (`classifyExecutionError`)
 *  3. Per-provider circuit breaker & timeout wrapper (`ProviderCircuitBreakerRegistry`)
 *  4. Per-tenant sliding-window rate limits, concurrency caps & provider quota isolation
 *     (`TenantChannelQuotaController`) — noisy Tenant A cannot starve Tenant B
 *  5. Durable queue, crash-recoverable atomic leasing (`IntegrationEventRecord`),
 *     horizontal-worker contention safety, dead-lettering (`DEAD`), and operator requeue
 *  6. Tenant-scoped retention & queue observability summaries
 */

import { createHash } from "node:crypto";
import prisma from "@/lib/db";
import { AUDIT_ACTIONS, writeAuditEvent } from "@/lib/audit";
import { platformAudit } from "@/lib/integration/audit";
import { isTenantId, newCorrelationId } from "@/lib/integration/contracts";
import type { SupportedChannel } from "./channelEnvelope";

// ============================================================================
// 1. BOUNDED EXPONENTIAL BACKOFF WITH JITTER & RETRY CLASSIFICATION
// ============================================================================

export type RetryPolicyConfig = {
  baseMs?: number;
  maxMs?: number;
  /** Fraction of computed delay applied as bounded +/- jitter (0..0.5). Default 0.2. */
  jitterRatio?: number;
  /** Optional deterministic seed for reproducible unit/integration tests. */
  seed?: string;
};

/**
 * Compute bounded exponential backoff delay with bounded jitter.
 * Never exceeds `maxMs` and never returns less than `Math.min(baseMs, maxMs) * 0.5`.
 */
export function computeRetryBackoffMs(attempt: number, config: RetryPolicyConfig = {}): number {
  const safeAttempt = Math.max(1, Math.min(20, Math.floor(attempt)));
  const baseMs = Math.max(50, Math.floor(config.baseMs ?? 1_000));
  const maxMs = Math.max(baseMs, Math.floor(config.maxMs ?? 300_000));
  const jitterRatio = Math.max(0, Math.min(0.5, config.jitterRatio ?? 0.2));

  const exponential = Math.min(maxMs, baseMs * Math.pow(2, safeAttempt - 1));
  if (jitterRatio === 0) return Math.round(exponential);

  let unitRandom: number;
  if (config.seed) {
    const digest = createHash("sha256").update(`${config.seed}:${safeAttempt}`).digest();
    unitRandom = digest.readUInt32BE(0) / 0xffffffff;
  } else {
    unitRandom = Math.random();
  }

  // Map [0, 1] -> [-jitterRatio, +jitterRatio]
  const factor = 1 + (unitRandom * 2 - 1) * jitterRatio;
  return Math.max(Math.round(baseMs * 0.5), Math.min(maxMs, Math.round(exponential * factor)));
}

export type ErrorClassification = {
  retryable: boolean;
  category:
    | "TRANSIENT_NETWORK"
    | "TIMEOUT"
    | "RATE_LIMITED"
    | "PROVIDER_5XX"
    | "CIRCUIT_OPEN"
    | "AUTH_FAILURE"
    | "POLICY_REJECTED"
    | "VALIDATION"
    | "TENANT_VIOLATION"
    | "UNCONFIGURED"
    | "UNKNOWN";
  code: string;
};

export function classifyExecutionError(input: {
  statusCode?: number | null;
  code?: string | null;
  message?: string | null;
  error?: unknown;
}): ErrorClassification {
  const errObj = input.error instanceof Error ? input.error : null;
  const code = String(
    input.code ||
      (input.error && typeof input.error === "object" && "code" in input.error
        ? (input.error as { code?: unknown }).code
        : "") ||
      "",
  )
    .trim()
    .toUpperCase();
  const status = typeof input.statusCode === "number" ? input.statusCode : null;
  const msg = String(input.message || errObj?.message || "").toLowerCase();

  if (code === "CIRCUIT_OPEN") {
    return { retryable: true, category: "CIRCUIT_OPEN", code };
  }
  if (
    code === "PROVIDER_TIMEOUT" ||
    code === "ETIMEDOUT" ||
    code === "ABORT_ERR" ||
    errObj?.name === "AbortError" ||
    msg.includes("timeout") ||
    msg.includes("timed out")
  ) {
    return { retryable: true, category: "TIMEOUT", code: code || "PROVIDER_TIMEOUT" };
  }
  if (status === 429 || code === "RATE_LIMITED" || code === "TENANT_RATE_LIMITED" || code === "PROVIDER_QUOTA_EXCEEDED") {
    return { retryable: true, category: "RATE_LIMITED", code: code || "RATE_LIMITED" };
  }
  if (
    code === "PROVIDER_UNCONFIGURED" ||
    code === "CHANNEL_PROVIDER_UNIMPLEMENTED" ||
    code === "OUTBOUND_DISABLED"
  ) {
    return { retryable: false, category: "UNCONFIGURED", code };
  }
  if (
    code === "CROSS_TENANT_FORBIDDEN" ||
    code === "CHANNEL_TENANT_MISMATCH" ||
    code === "AMBIGUOUS_CHANNEL_TENANT_MAPPING" ||
    code === "CHANNEL_TENANT_UNBOUND"
  ) {
    return { retryable: false, category: "TENANT_VIOLATION", code };
  }
  if (
    status === 401 ||
    status === 403 ||
    code === "AUTH_FAILED" ||
    code === "UNAUTHORIZED" ||
    code === "FORBIDDEN" ||
    code === "SIGNATURE_INVALID"
  ) {
    return { retryable: false, category: "AUTH_FAILURE", code: code || "AUTH_FAILURE" };
  }
  if (
    status === 402 ||
    code === "SUBSCRIPTION_REQUIRED" ||
    code === "VOICE_TIER_REQUIRED" ||
    code === "CONSENT_REVOKED" ||
    code === "HUMAN_OWNED_LOCK" ||
    code === "TEMPLATE_REQUIRED" ||
    code === "META_REJECTED" ||
    code === "POLICY_REJECTED"
  ) {
    return { retryable: false, category: "POLICY_REJECTED", code: code || "POLICY_REJECTED" };
  }
  if (status === 400 || status === 422 || code === "VALIDATION_FAILED" || code === "INVALID_REQUEST") {
    return { retryable: false, category: "VALIDATION", code: code || "VALIDATION_FAILED" };
  }
  if ((status !== null && status >= 500) || code === "PROVIDER_UNAVAILABLE" || code === "DEPENDENCY_UNAVAILABLE") {
    return { retryable: true, category: "PROVIDER_5XX", code: code || "PROVIDER_UNAVAILABLE" };
  }
  if (
    code === "ECONNRESET" ||
    code === "ECONNREFUSED" ||
    code === "ENOTFOUND" ||
    code === "NETWORK_OR_TIMEOUT" ||
    msg.includes("network") ||
    msg.includes("fetch failed") ||
    msg.includes("socket hang up")
  ) {
    return { retryable: true, category: "TRANSIENT_NETWORK", code: code || "TRANSIENT_NETWORK" };
  }
  return { retryable: false, category: "UNKNOWN", code: code || "UNKNOWN_ERROR" };
}

// ============================================================================
// 2. PROVIDER CIRCUIT BREAKER & BOUNDED TIMEOUT GUARD
// ============================================================================

export type CircuitBreakerState = "CLOSED" | "OPEN" | "HALF_OPEN";

export type CircuitBreakerConfig = {
  failureThreshold?: number;
  cooldownMs?: number;
  defaultTimeoutMs?: number;
};

type CircuitBreakerEntry = {
  key: string;
  state: CircuitBreakerState;
  consecutiveFailures: number;
  totalFailures: number;
  totalSuccesses: number;
  openedAtMs: number | null;
  lastFailureCode: string | null;
  lastTransitionAtMs: number;
};

export type CircuitBreakerSnapshot = {
  key: string;
  state: CircuitBreakerState;
  consecutiveFailures: number;
  totalFailures: number;
  totalSuccesses: number;
  lastFailureCode: string | null;
  cooldownRemainingMs: number;
};

export class CircuitOpenError extends Error {
  readonly code = "CIRCUIT_OPEN" as const;
  readonly retryAfterMs: number;
  constructor(key: string, retryAfterMs: number) {
    super(`Provider circuit breaker "${key}" is OPEN; degraded fail-fast active.`);
    this.name = "CircuitOpenError";
    this.retryAfterMs = retryAfterMs;
  }
}

export class ProviderTimeoutError extends Error {
  readonly code = "PROVIDER_TIMEOUT" as const;
  constructor(key: string, timeoutMs: number) {
    super(`Provider call "${key}" exceeded timeout (${timeoutMs}ms).`);
    this.name = "ProviderTimeoutError";
  }
}

export class ProviderCircuitBreakerRegistry {
  private readonly entries = new Map<string, CircuitBreakerEntry>();
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly defaultTimeoutMs: number;
  private readonly now: () => number;

  constructor(options: CircuitBreakerConfig & { now?: () => number } = {}) {
    this.failureThreshold = Math.max(1, options.failureThreshold ?? 3);
    this.cooldownMs = Math.max(500, options.cooldownMs ?? 30_000);
    this.defaultTimeoutMs = Math.max(100, options.defaultTimeoutMs ?? 8_000);
    this.now = options.now ?? (() => Date.now());
  }

  private getOrCreate(key: string): CircuitBreakerEntry {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        key,
        state: "CLOSED",
        consecutiveFailures: 0,
        totalFailures: 0,
        totalSuccesses: 0,
        openedAtMs: null,
        lastFailureCode: null,
        lastTransitionAtMs: this.now(),
      };
      this.entries.set(key, entry);
    }
    return entry;
  }

  canExecute(key: string): { allowed: true; state: CircuitBreakerState } | { allowed: false; retryAfterMs: number } {
    const entry = this.getOrCreate(key);
    if (entry.state === "CLOSED" || entry.state === "HALF_OPEN") {
      return { allowed: true, state: entry.state };
    }
    const elapsed = this.now() - (entry.openedAtMs ?? this.now());
    if (elapsed >= this.cooldownMs) {
      entry.state = "HALF_OPEN";
      entry.lastTransitionAtMs = this.now();
      return { allowed: true, state: "HALF_OPEN" };
    }
    return { allowed: false, retryAfterMs: Math.max(1, this.cooldownMs - elapsed) };
  }

  recordSuccess(key: string): void {
    const entry = this.getOrCreate(key);
    entry.consecutiveFailures = 0;
    entry.totalSuccesses += 1;
    entry.openedAtMs = null;
    entry.lastFailureCode = null;
    if (entry.state !== "CLOSED") {
      entry.state = "CLOSED";
      entry.lastTransitionAtMs = this.now();
    }
  }

  recordFailure(key: string, failureCode = "PROVIDER_UNAVAILABLE"): void {
    const entry = this.getOrCreate(key);
    entry.consecutiveFailures += 1;
    entry.totalFailures += 1;
    entry.lastFailureCode = failureCode;
    if (entry.state === "HALF_OPEN" || entry.consecutiveFailures >= this.failureThreshold) {
      entry.state = "OPEN";
      entry.openedAtMs = this.now();
      entry.lastTransitionAtMs = this.now();
    }
  }

  async execute<T>(
    key: string,
    fn: () => Promise<T>,
    options: { timeoutMs?: number; countFailure?: (err: unknown) => boolean } = {},
  ): Promise<T> {
    const check = this.canExecute(key);
    if (check.allowed === false) {
      throw new CircuitOpenError(key, check.retryAfterMs);
    }

    const timeoutMs = Math.max(50, options.timeoutMs ?? this.defaultTimeoutMs);
    let timer: ReturnType<typeof setTimeout> | null = null;

    try {
      const result = await Promise.race<T>([
        fn(),
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => reject(new ProviderTimeoutError(key, timeoutMs)), timeoutMs);
        }),
      ]);
      this.recordSuccess(key);
      return result;
    } catch (err) {
      const shouldCount = options.countFailure ? options.countFailure(err) : classifyExecutionError({ error: err }).retryable;
      if (shouldCount) {
        const cls = classifyExecutionError({ error: err });
        this.recordFailure(key, cls.code);
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  getSnapshot(): CircuitBreakerSnapshot[] {
    const now = this.now();
    return Array.from(this.entries.values()).map((entry) => ({
      key: entry.key,
      state: entry.state,
      consecutiveFailures: entry.consecutiveFailures,
      totalFailures: entry.totalFailures,
      totalSuccesses: entry.totalSuccesses,
      lastFailureCode: entry.lastFailureCode,
      cooldownRemainingMs:
        entry.state === "OPEN" && entry.openedAtMs !== null
          ? Math.max(0, this.cooldownMs - (now - entry.openedAtMs))
          : 0,
    }));
  }

  reset(): void {
    this.entries.clear();
  }
}

export const channelCircuitBreakers = new ProviderCircuitBreakerRegistry({
  failureThreshold: 3,
  cooldownMs: 30_000,
  defaultTimeoutMs: 8_000,
});

// ============================================================================
// 3. PER-TENANT FAIRNESS, RATE CONTROLS & PROVIDER QUOTA ISOLATION
// ============================================================================

export type QuotaDecision =
  | {
      allowed: true;
      remainingRpm: number;
      inFlight: number;
      release: () => void;
    }
  | {
      allowed: false;
      code: "TENANT_RATE_LIMITED" | "TENANT_CONCURRENCY_LIMITED" | "PROVIDER_QUOTA_EXCEEDED";
      retryAfterMs: number;
      message: string;
    };

export type TenantQuotaPolicy = {
  tenantRpmLimit: number;
  tenantConcurrencyLimit: number;
  providerRpmLimit: number;
  windowMs: number;
};

const DEFAULT_CHANNEL_QUOTA: Record<SupportedChannel, TenantQuotaPolicy> = {
  web_chat: { tenantRpmLimit: 60, tenantConcurrencyLimit: 12, providerRpmLimit: 2_000, windowMs: 60_000 },
  whatsapp: { tenantRpmLimit: 60, tenantConcurrencyLimit: 10, providerRpmLimit: 1_200, windowMs: 60_000 },
  sms: { tenantRpmLimit: 40, tenantConcurrencyLimit: 8, providerRpmLimit: 800, windowMs: 60_000 },
  voice: { tenantRpmLimit: 30, tenantConcurrencyLimit: 4, providerRpmLimit: 300, windowMs: 60_000 },
  email: { tenantRpmLimit: 20, tenantConcurrencyLimit: 4, providerRpmLimit: 500, windowMs: 60_000 },
};

export class TenantChannelQuotaController {
  private readonly tenantTimestamps = new Map<string, number[]>();
  private readonly tenantInFlight = new Map<string, number>();
  private readonly providerTimestamps = new Map<string, number[]>();
  private readonly overrides = new Map<string, Partial<TenantQuotaPolicy>>();
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? (() => Date.now());
  }

  setPolicyOverride(channel: SupportedChannel, policy: Partial<TenantQuotaPolicy>): void {
    this.overrides.set(channel, policy);
  }

  private resolvePolicy(channel: SupportedChannel): TenantQuotaPolicy {
    const base = DEFAULT_CHANNEL_QUOTA[channel] ?? DEFAULT_CHANNEL_QUOTA.web_chat;
    const override = this.overrides.get(channel);
    return override ? { ...base, ...override } : base;
  }

  private pruneWindow(list: number[], cutoff: number): number[] {
    let idx = 0;
    while (idx < list.length && list[idx] <= cutoff) idx += 1;
    return idx > 0 ? list.slice(idx) : list;
  }

  acquire(tenantId: string, channel: SupportedChannel, providerKey: string = channel): QuotaDecision {
    const policy = this.resolvePolicy(channel);
    const now = this.now();
    const cutoff = now - policy.windowMs;
    const tenantKey = `${tenantId}:${channel}`;
    const provKey = `${providerKey}:${channel}`;

    // 1. Per-tenant concurrency cap (fairness isolation)
    const active = this.tenantInFlight.get(tenantKey) ?? 0;
    if (active >= policy.tenantConcurrencyLimit) {
      return {
        allowed: false,
        code: "TENANT_CONCURRENCY_LIMITED",
        retryAfterMs: 1_000,
        message: `Tenant concurrency limit (${policy.tenantConcurrencyLimit}) reached on ${channel}.`,
      };
    }

    // 2. Per-tenant sliding-window RPM cap
    const tList = this.pruneWindow(this.tenantTimestamps.get(tenantKey) ?? [], cutoff);
    if (tList.length >= policy.tenantRpmLimit) {
      this.tenantTimestamps.set(tenantKey, tList);
      const retryAfterMs = Math.max(250, tList[0] + policy.windowMs - now);
      return {
        allowed: false,
        code: "TENANT_RATE_LIMITED",
        retryAfterMs,
        message: `Per-tenant rate limit (${policy.tenantRpmLimit}/min) exceeded on ${channel}.`,
      };
    }

    // 3. Global provider quota cap
    const pList = this.pruneWindow(this.providerTimestamps.get(provKey) ?? [], cutoff);
    if (pList.length >= policy.providerRpmLimit) {
      this.providerTimestamps.set(provKey, pList);
      const retryAfterMs = Math.max(250, pList[0] + policy.windowMs - now);
      return {
        allowed: false,
        code: "PROVIDER_QUOTA_EXCEEDED",
        retryAfterMs,
        message: `Provider quota (${policy.providerRpmLimit}/min) reached on ${channel}.`,
      };
    }

    tList.push(now);
    pList.push(now);
    this.tenantTimestamps.set(tenantKey, tList);
    this.providerTimestamps.set(provKey, pList);
    this.tenantInFlight.set(tenantKey, active + 1);

    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const cur = this.tenantInFlight.get(tenantKey) ?? 1;
      if (cur <= 1) {
        this.tenantInFlight.delete(tenantKey);
      } else {
        this.tenantInFlight.set(tenantKey, cur - 1);
      }
    };

    return {
      allowed: true,
      remainingRpm: Math.max(0, policy.tenantRpmLimit - tList.length),
      inFlight: active + 1,
      release,
    };
  }

  getTenantSnapshot(tenantId: string): Record<
    SupportedChannel,
    { usedInWindow: number; limitPerWindow: number; inFlight: number; concurrencyLimit: number }
  > {
    const now = this.now();
    const out = {} as Record<
      SupportedChannel,
      { usedInWindow: number; limitPerWindow: number; inFlight: number; concurrencyLimit: number }
    >;
    const channels: SupportedChannel[] = ["web_chat", "whatsapp", "sms", "voice", "email"];
    for (const ch of channels) {
      const policy = this.resolvePolicy(ch);
      const tenantKey = `${tenantId}:${ch}`;
      const activeList = this.pruneWindow(this.tenantTimestamps.get(tenantKey) ?? [], now - policy.windowMs);
      this.tenantTimestamps.set(tenantKey, activeList);
      out[ch] = {
        usedInWindow: activeList.length,
        limitPerWindow: policy.tenantRpmLimit,
        inFlight: this.tenantInFlight.get(tenantKey) ?? 0,
        concurrencyLimit: policy.tenantConcurrencyLimit,
      };
    }
    return out;
  }

  reset(): void {
    this.tenantTimestamps.clear();
    this.tenantInFlight.clear();
    this.providerTimestamps.clear();
    this.overrides.clear();
  }
}

export const tenantChannelQuotas = new TenantChannelQuotaController();

// ============================================================================
// 4. DURABLE CHANNEL EXECUTION QUEUE, ATOMIC LEASING & DEAD-LETTER RECOVERY
// ============================================================================

export const CHANNEL_QUEUE_EVENT_PREFIX = "channel.task.";

export type ChannelQueueTaskPayload = {
  kind: "inbound_turn" | "outbound_dispatch" | "delivery_receipt";
  channel: SupportedChannel;
  provider: string;
  tenantId: string;
  correlationId: string;
  maxAttempts: number;
  data: Record<string, unknown>;
};

export type EnqueueChannelWorkResult =
  | { ok: true; eventId: string; duplicate: boolean; status: "PENDING" | "EXISTING" }
  | { ok: false; code: string; message: string };

function hasIntegrationEventDelegate(): boolean {
  return Boolean((prisma as unknown as Record<string, unknown>)?.integrationEventRecord);
}

/**
 * Durably enqueue a tenant-scoped channel task in `IntegrationEventRecord`.
 * Concurrency-safe: duplicate `(eventId, direction)` hits unique constraint `P2002` and
 * resolves cleanly as `{ ok: true, duplicate: true }` without producing a second task.
 */
export async function enqueueChannelWorkItem(params: {
  tenantId: string;
  eventId: string;
  direction: "INBOUND" | "OUTBOUND";
  kind: ChannelQueueTaskPayload["kind"];
  channel: SupportedChannel;
  provider: string;
  correlationId?: string;
  maxAttempts?: number;
  availableAt?: Date;
  data: Record<string, unknown>;
}): Promise<EnqueueChannelWorkResult> {
  if (!isTenantId(params.tenantId)) {
    return { ok: false, code: "MISSING_TENANT_SCOPE", message: "Valid tenantId is required to enqueue channel work." };
  }
  if (!params.eventId?.trim()) {
    return { ok: false, code: "VALIDATION_FAILED", message: "eventId is required." };
  }
  if (!hasIntegrationEventDelegate()) {
    return { ok: false, code: "DEPENDENCY_UNAVAILABLE", message: "Durable queue storage is unavailable." };
  }

  const correlationId = params.correlationId?.trim() || newCorrelationId("chq");
  const payload: ChannelQueueTaskPayload = {
    kind: params.kind,
    channel: params.channel,
    provider: params.provider,
    tenantId: params.tenantId,
    correlationId,
    maxAttempts: Math.max(1, Math.min(params.maxAttempts ?? 4, 8)),
    data: params.data,
  };

  try {
    await prisma.integrationEventRecord.create({
      data: {
        businessId: params.tenantId,
        eventId: params.eventId.trim(),
        eventType: `${CHANNEL_QUEUE_EVENT_PREFIX}${params.kind}`,
        direction: params.direction,
        status: "PENDING",
        correlationId,
        payloadJson: JSON.stringify(payload),
        availableAt: params.availableAt ?? new Date(),
      },
    });
    return { ok: true, eventId: params.eventId.trim(), duplicate: false, status: "PENDING" };
  } catch (err) {
    if ((err as { code?: string })?.code === "P2002") {
      return { ok: true, eventId: params.eventId.trim(), duplicate: true, status: "EXISTING" };
    }
    return { ok: false, code: "DEPENDENCY_UNAVAILABLE", message: "Unable to persist channel work item." };
  }
}

export type ChannelQueueItemExecutionResult =
  | { ok: true; summary?: string }
  | { ok: false; code: string; message: string; retryable?: boolean; statusCode?: number };

export type DrainChannelQueueReport = {
  workerId: string;
  reclaimedStaleLeases: number;
  claimed: number;
  delivered: number;
  retried: number;
  deadLettered: number;
  skippedContention: number;
  results: Array<{
    eventId: string;
    businessId: string;
    outcome: "DELIVERED" | "RETRIED" | "DEAD";
    attempts: number;
    nextAttemptAt?: string | null;
    errorCode?: string | null;
  }>;
};

/**
 * Horizontally scalable, crash-recoverable worker drain for `IntegrationEventRecord` channel tasks.
 *
 * Concurrency guarantees:
 *  - Step 1: Reclaims any expired `PROCESSING` leases (`leaseExpiresAt < now`) back to `FAILED`.
 *  - Step 2: Selects due `PENDING` / `FAILED` items ordered by `availableAt ASC`.
 *  - Step 3: Atomically claims each row with `updateMany({ where: { id, status: { in: ["PENDING", "FAILED"] } }, data: { status: "PROCESSING", leaseOwner, leaseExpiresAt } })`.
 *    Only the single worker observing `count === 1` executes the item; racing workers count it
 *    as `skippedContention` without double execution.
 *  - Step 4: Classifies errors -> bounded exponential backoff + jitter -> `FAILED` or `DEAD` DLQ.
 */
export async function drainChannelWorkQueue(params: {
  businessId?: string;
  workerId?: string;
  limit?: number;
  leaseMs?: number;
  defaultMaxAttempts?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  now?: Date;
  executor: (
    item: {
      id: string;
      eventId: string;
      businessId: string;
      direction: string;
      correlationId: string;
      attempts: number;
      payload: ChannelQueueTaskPayload;
    },
  ) => Promise<ChannelQueueItemExecutionResult>;
}): Promise<DrainChannelQueueReport> {
  const workerId = params.workerId?.trim() || `worker_${newCorrelationId("ch")}`;
  const now = params.now ?? new Date();
  const limit = Math.max(1, Math.min(params.limit ?? 20, 100));
  const leaseMs = Math.max(5_000, Math.min(params.leaseMs ?? 60_000, 300_000));
  const report: DrainChannelQueueReport = {
    workerId,
    reclaimedStaleLeases: 0,
    claimed: 0,
    delivered: 0,
    retried: 0,
    deadLettered: 0,
    skippedContention: 0,
    results: [],
  };

  if (!hasIntegrationEventDelegate()) return report;

  const tenantFilter = params.businessId ? { businessId: params.businessId } : {};

  // 1. Reclaim stale leases left behind by crashed workers
  const reclaimed = await prisma.integrationEventRecord
    .updateMany({
      where: {
        ...tenantFilter,
        eventType: { startsWith: CHANNEL_QUEUE_EVENT_PREFIX },
        status: "PROCESSING",
        leaseExpiresAt: { lt: now },
      },
      data: {
        status: "FAILED",
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: "STALE_LEASE_RECLAIMED",
        availableAt: now,
      },
    })
    .catch(() => ({ count: 0 }));
  report.reclaimedStaleLeases = reclaimed.count;

  // 2. Fetch due candidates
  const candidates = await prisma.integrationEventRecord
    .findMany({
      where: {
        ...tenantFilter,
        eventType: { startsWith: CHANNEL_QUEUE_EVENT_PREFIX },
        status: { in: ["PENDING", "FAILED"] },
        availableAt: { lte: now },
      },
      orderBy: [{ availableAt: "asc" }, { createdAt: "asc" }],
      take: limit,
    })
    .catch(() => []);

  const leaseExpiresAt = new Date(now.getTime() + leaseMs);

  for (const row of candidates) {
    // 3. Atomic optimistic claim — guarantees single execution across concurrent workers
    const claim = await prisma.integrationEventRecord
      .updateMany({
        where: {
          id: row.id,
          businessId: row.businessId,
          status: { in: ["PENDING", "FAILED"] },
        },
        data: {
          status: "PROCESSING",
          leaseOwner: workerId,
          leaseExpiresAt,
          attempts: { increment: 1 },
        },
      })
      .catch(() => ({ count: 0 }));

    if (claim.count !== 1) {
      report.skippedContention += 1;
      continue;
    }

    report.claimed += 1;
    const attemptNumber = row.attempts + 1;

    let parsed: ChannelQueueTaskPayload;
    try {
      parsed = JSON.parse(row.payloadJson) as ChannelQueueTaskPayload;
    } catch {
      await prisma.integrationEventRecord.update({
        where: { id: row.id },
        data: {
          status: "DEAD",
          leaseOwner: null,
          leaseExpiresAt: null,
          lastError: "MALFORMED_PAYLOAD_JSON",
        },
      });
      report.deadLettered += 1;
      report.results.push({
        eventId: row.eventId,
        businessId: row.businessId,
        outcome: "DEAD",
        attempts: attemptNumber,
        errorCode: "MALFORMED_PAYLOAD_JSON",
      });
      continue;
    }

    const maxAttempts = Math.max(1, parsed.maxAttempts || params.defaultMaxAttempts || 4);

    let outcome: ChannelQueueItemExecutionResult;
    try {
      outcome = await params.executor({
        id: row.id,
        eventId: row.eventId,
        businessId: row.businessId,
        direction: row.direction,
        correlationId: row.correlationId,
        attempts: attemptNumber,
        payload: parsed,
      });
    } catch (err) {
      const cls = classifyExecutionError({ error: err });
      outcome = {
        ok: false,
        code: cls.code,
        message: err instanceof Error ? err.message : "Worker execution exception.",
        retryable: cls.retryable,
      };
    }

    if (outcome.ok) {
      await prisma.integrationEventRecord.update({
        where: { id: row.id },
        data: {
          status: "DELIVERED",
          deliveredAt: now,
          leaseOwner: null,
          leaseExpiresAt: null,
          lastError: null,
        },
      });
      report.delivered += 1;
      report.results.push({
        eventId: row.eventId,
        businessId: row.businessId,
        outcome: "DELIVERED",
        attempts: attemptNumber,
      });
      continue;
    }

    const failed = outcome as Extract<ChannelQueueItemExecutionResult, { ok: false }>;
    const classified = classifyExecutionError({
      code: failed.code,
      statusCode: failed.statusCode,
      message: failed.message,
    });
    const isRetryable = failed.retryable ?? classified.retryable;

    if (isRetryable && attemptNumber < maxAttempts) {
      const delayMs = computeRetryBackoffMs(attemptNumber, {
        baseMs: params.baseBackoffMs ?? 1_000,
        maxMs: params.maxBackoffMs ?? 120_000,
        jitterRatio: 0.2,
        seed: row.eventId,
      });
      const nextAttemptAt = new Date(now.getTime() + delayMs);
      await prisma.integrationEventRecord.update({
        where: { id: row.id },
        data: {
          status: "FAILED",
          leaseOwner: null,
          leaseExpiresAt: null,
          lastError: `${failed.code}: ${failed.message}`.slice(0, 240),
          availableAt: nextAttemptAt,
        },
      });
      report.retried += 1;
      report.results.push({
        eventId: row.eventId,
        businessId: row.businessId,
        outcome: "RETRIED",
        attempts: attemptNumber,
        nextAttemptAt: nextAttemptAt.toISOString(),
        errorCode: failed.code,
      });
    } else {
      await prisma.integrationEventRecord.update({
        where: { id: row.id },
        data: {
          status: "DEAD",
          leaseOwner: null,
          leaseExpiresAt: null,
          lastError: `${failed.code}: ${failed.message}`.slice(0, 240),
        },
      });
      report.deadLettered += 1;
      report.results.push({
        eventId: row.eventId,
        businessId: row.businessId,
        outcome: "DEAD",
        attempts: attemptNumber,
        errorCode: failed.code,
      });
    }
  }

  return report;
}

/**
 * Tenant-scoped dead-letter recovery: moves a `DEAD` channel task back to `PENDING` with
 * reset attempts so an operator can replay after fixing the root cause.
 */
export async function requeueDeadLetterItem(params: {
  businessId: string;
  eventId: string;
  actorId: string | null;
  actorRole: string;
  correlationId?: string;
}): Promise<{ ok: boolean; statusCode: number; eventId?: string; error?: string }> {
  if (!isTenantId(params.businessId) || !params.eventId?.trim()) {
    return { ok: false, statusCode: 400, error: "businessId and eventId are required." };
  }
  if (!hasIntegrationEventDelegate()) {
    return { ok: false, statusCode: 503, error: "Queue storage is unavailable." };
  }

  const existing = await prisma.integrationEventRecord
    .findFirst({
      where: {
        businessId: params.businessId,
        eventId: params.eventId.trim(),
        eventType: { startsWith: CHANNEL_QUEUE_EVENT_PREFIX },
      },
    })
    .catch(() => null);

  if (!existing) {
    return { ok: false, statusCode: 404, error: "Dead-letter item not found for this business." };
  }
  if (existing.status !== "DEAD") {
    return {
      ok: false,
      statusCode: 409,
      error: `Channel task is in state ${existing.status}; only DEAD items may be requeued.`,
    };
  }

  await prisma.integrationEventRecord.update({
    where: { id: existing.id },
    data: {
      status: "PENDING",
      attempts: 0,
      lastError: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      availableAt: new Date(),
    },
  });

  const corr = params.correlationId || newCorrelationId("dlq");
  platformAudit.record({
    source: "automation_engine",
    action: "channel.dlq.requeued",
    outcome: "SUCCESS",
    tenantId: params.businessId,
    actorRole: params.actorRole as never,
    actorId: params.actorId,
    correlationId: corr,
    subjectType: "IntegrationEventRecord",
    subjectId: existing.eventId,
    metadata: { eventType: existing.eventType },
  });

  if (typeof writeAuditEvent === "function") {
    await writeAuditEvent({
      actorId: params.actorId,
      action: AUDIT_ACTIONS?.CHANNEL_DLQ_REQUEUED ?? "CHANNEL_DLQ_REQUEUED",
      targetType: "IntegrationEventRecord",
      targetId: existing.eventId,
      metadata: {
        businessId: params.businessId,
        tenantId: params.businessId,
        correlationId: corr,
        eventType: existing.eventType,
      },
    }).catch(() => false);
  }

  return { ok: true, statusCode: 200, eventId: existing.eventId };
}

/** Return tenant-scoped durable queue counts for operational observability. */
export async function getChannelQueueStats(businessId: string): Promise<{
  pending: number;
  processing: number;
  delivered: number;
  failed: number;
  dead: number;
}> {
  if (!isTenantId(businessId) || !hasIntegrationEventDelegate()) {
    return { pending: 0, processing: 0, delivered: 0, failed: 0, dead: 0 };
  }
  try {
    const rows = await prisma.integrationEventRecord.findMany({
      where: {
        businessId,
        eventType: { startsWith: CHANNEL_QUEUE_EVENT_PREFIX },
      },
      select: { status: true },
      take: 1_000,
    });
    const counts = { pending: 0, processing: 0, delivered: 0, failed: 0, dead: 0 };
    for (const r of rows) {
      if (r.status === "PENDING") counts.pending += 1;
      else if (r.status === "PROCESSING") counts.processing += 1;
      else if (r.status === "DELIVERED") counts.delivered += 1;
      else if (r.status === "FAILED") counts.failed += 1;
      else if (r.status === "DEAD") counts.dead += 1;
    }
    return counts;
  } catch {
    return { pending: 0, processing: 0, delivered: 0, failed: 0, dead: 0 };
  }
}

/** Non-destructive retention visibility summary (counts aged delivered/receipt rows per tenant). */
export async function getChannelRetentionSummary(
  businessId: string,
  retentionDays = 90,
): Promise<{
  retentionDays: number;
  cutoffIso: string;
  eligibleDeliveredQueueRows: number;
  eligibleMessageReceiptRows: number;
}> {
  const safeDays = Math.max(7, Math.min(365, Math.floor(retentionDays)));
  const cutoff = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000);
  const cutoffIso = cutoff.toISOString();

  const [queueCount, receiptCount] = await Promise.all([
    hasIntegrationEventDelegate()
      ? prisma.integrationEventRecord
          .count({
            where: {
              businessId,
              eventType: { startsWith: CHANNEL_QUEUE_EVENT_PREFIX },
              status: "DELIVERED",
              createdAt: { lt: cutoff },
            },
          })
          .catch(() => 0)
      : 0,
    (prisma as unknown as Record<string, unknown>)?.msgMessageEvent
      ? prisma.msgMessageEvent
          .count({
            where: {
              businessId,
              receivedAt: { lt: cutoff },
            },
          })
          .catch(() => 0)
      : 0,
  ]);

  return {
    retentionDays: safeDays,
    cutoffIso,
    eligibleDeliveredQueueRows: queueCount,
    eligibleMessageReceiptRows: receiptCount,
  };
}
