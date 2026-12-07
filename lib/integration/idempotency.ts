/**
 * JATA AFTERCALL — idempotency and replay protection.
 *
 * Three different products now perform retryable work: Website Studio publishes, the
 * automation engine consumes events, and the graph runtime resumes interrupted turns. In
 * all three, the failure mode that loses money is the same: a retry produces a second
 * business effect.
 *
 * This module provides one in-process, TTL/LRU-bounded deduplication primitive plus a
 * string-level guard for externally supplied keys. Durable deduplication lives in the
 * database (unique constraints); this layer exists to stop the cheap duplicate before it
 * reaches one.
 */

export type IdempotencyRecord = {
  key: string;
  /** Logical result of the first attempt, replayed to later attempts. */
  result: unknown;
  createdAtMs: number;
  expiresAtMs: number;
};

export type IdempotencyClaim =
  | { state: "claimed"; key: string }
  | { state: "duplicate"; key: string; result: unknown; ageMs: number }
  | { state: "invalid"; key: string; reason: string };

const KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,160}$/;

export function isValidIdempotencyKey(value: unknown): value is string {
  return typeof value === "string" && KEY_PATTERN.test(value);
}

export class IdempotencyLedger {
  private readonly entries = new Map<string, IdempotencyRecord>();
  private readonly inFlight = new Set<string>();
  private readonly maxEntries: number;
  private readonly defaultTtlMs: number;
  private readonly now: () => number;

  constructor(options: { maxEntries?: number; defaultTtlMs?: number; now?: () => number } = {}) {
    this.maxEntries = Math.max(16, options.maxEntries ?? 2000);
    this.defaultTtlMs = Math.max(1000, options.defaultTtlMs ?? 15 * 60 * 1000);
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Claim a key for exclusive execution. Returns `duplicate` with the first attempt's result
   * when the key was already completed inside its TTL, and `duplicate` without a result when
   * the first attempt is still running.
   */
  claim(key: unknown, ttlMs?: number): IdempotencyClaim {
    if (!isValidIdempotencyKey(key)) {
      return { state: "invalid", key: String(key), reason: "Idempotency key must be 8–160 URL-safe characters." };
    }
    this.evictExpired();
    const existing = this.entries.get(key);
    if (existing) {
      return { state: "duplicate", key, result: existing.result, ageMs: this.now() - existing.createdAtMs };
    }
    if (this.inFlight.has(key)) {
      return { state: "duplicate", key, result: undefined, ageMs: 0 };
    }
    this.inFlight.add(key);
    return { state: "claimed", key };
  }

  /** Record a completed attempt. A null/undefined result is stored as `null` on purpose. */
  complete(key: string, result: unknown, ttlMs?: number): void {
    this.inFlight.delete(key);
    if (!isValidIdempotencyKey(key)) return;
    const createdAtMs = this.now();
    this.entries.set(key, {
      key,
      result: result ?? null,
      createdAtMs,
      expiresAtMs: createdAtMs + Math.max(1000, ttlMs ?? this.defaultTtlMs),
    });
    this.enforceCapacity();
  }

  /** Release a claim without recording a result, so a retry can genuinely re-run. */
  release(key: string): void {
    this.inFlight.delete(key);
  }

  has(key: string): boolean {
    this.evictExpired();
    return this.entries.has(key) || this.inFlight.has(key);
  }

  peek(key: string): IdempotencyRecord | null {
    this.evictExpired();
    return this.entries.get(key) ?? null;
  }

  get size(): number {
    this.evictExpired();
    return this.entries.size;
  }

  reset(): void {
    this.entries.clear();
    this.inFlight.clear();
  }

  private evictExpired(): void {
    const now = this.now();
    for (const [key, record] of this.entries) {
      if (record.expiresAtMs <= now) this.entries.delete(key);
    }
  }

  private enforceCapacity(): void {
    if (this.entries.size <= this.maxEntries) return;
    const sorted = [...this.entries.values()].sort((a, b) => a.createdAtMs - b.createdAtMs);
    const excess = this.entries.size - this.maxEntries;
    for (let index = 0; index < excess; index += 1) this.entries.delete(sorted[index].key);
  }
}

/** Processor-wide ledger for automation and graph execution. */
export const platformIdempotencyLedger = new IdempotencyLedger({
  maxEntries: 5000,
  defaultTtlMs: 30 * 60 * 1000,
});

export const websiteStudioIdempotencyLedger = new IdempotencyLedger({
  maxEntries: 1000,
  defaultTtlMs: 10 * 60 * 1000,
});
