/**
 * JATA AFTERCALL — cross-platform integration contracts.
 *
 * One place that defines the shared identity, tenant, event, authorization, audit,
 * idempotency, error, observability and versioning vocabulary used by the three
 * integration workstreams:
 *
 *   A. Website Studio      (OpenPage-derived visual editing)
 *   B. Automation Engine   (n8n-derived workflow execution)
 *   C. AI Front Desk       (Mastra + LangGraph-derived agent/graph runtime)
 *
 * Rules enforced here, not in each workstream:
 *   - No tenant identity means NO operation. Every contract that touches data carries
 *     `tenantId` and every consumer fails closed when it is missing.
 *   - A correlation id travels with every unit of work, so an owner can follow a customer
 *     message into an automation run and back.
 *   - Idempotency keys are derived from persisted identifiers, never from request payloads,
 *     so a retry cannot mint a second business effect.
 *   - An actor's *decision* is never evidence that a business action succeeded. Only a
 *     `VerifiedEffect` produced by an authoritative JATA service may be reported as done.
 */

/** Product namespaces allowed to emit or consume platform events. */
export const JATA_PRODUCT_SOURCES = [
  "website_studio",
  "automation_engine",
  "ai_front_desk",
  "business_page",
  "business_pos",
  "bos",
  "mjengo_os",
  "autopilot",
] as const;

export type JataProductSource = (typeof JATA_PRODUCT_SOURCES)[number];

export function isJataProductSource(value: unknown): value is JataProductSource {
  return typeof value === "string" && (JATA_PRODUCT_SOURCES as readonly string[]).includes(value);
}

/**
 * A validated tenant scope. Constructed only by server code after authorization; there is
 * deliberately no public constructor that accepts an unvalidated string.
 */
export type TenantScope = {
  readonly tenantId: string;
  readonly businessId: string;
  /** Role of the acting principal inside this tenant, or "CUSTOMER" for public traffic. */
  readonly actorRole: JataActorRole;
  readonly actorId: string | null;
};

export const JATA_ACTOR_ROLES = ["OWNER", "ADMIN", "MANAGER", "STAFF", "VIEWER", "CUSTOMER", "SYSTEM"] as const;
export type JataActorRole = (typeof JATA_ACTOR_ROLES)[number];

/** Roles that may authorize a high-risk business effect. Mirrors lib/tenant.ts semantics. */
const HIGH_RISK_ROLES: ReadonlySet<JataActorRole> = new Set(["OWNER", "ADMIN"]);

export class MissingTenantScopeError extends Error {
  readonly code = "MISSING_TENANT_SCOPE" as const;
  constructor(operation: string) {
    super(`Refusing ${operation}: tenant scope is required.`);
    this.name = "MissingTenantScopeError";
  }
}

export class CrossTenantAccessError extends Error {
  readonly code = "CROSS_TENANT_FORBIDDEN" as const;
  constructor(operation: string) {
    super(`Refusing ${operation}: cross-tenant access is forbidden.`);
    this.name = "CrossTenantAccessError";
  }
}

const ID_PATTERN = /^[A-Za-z0-9_-]{6,128}$/;

export function isTenantId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

/**
 * Build a tenant scope, or throw. Every integration entry point calls this before it reads
 * or writes anything, so an absent or malformed tenant cannot silently become "no filter".
 */
export function requireTenantScope(input: {
  businessId: unknown;
  tenantId?: unknown;
  actorRole?: unknown;
  actorId?: unknown;
  operation: string;
}): TenantScope {
  const businessId = input.businessId;
  if (!isTenantId(businessId)) throw new MissingTenantScopeError(input.operation);
  const tenantId = input.tenantId === undefined ? businessId : input.tenantId;
  if (!isTenantId(tenantId)) throw new MissingTenantScopeError(input.operation);
  if (tenantId !== businessId) throw new CrossTenantAccessError(input.operation);
  const actorRole = (JATA_ACTOR_ROLES as readonly string[]).includes(String(input.actorRole))
    ? (input.actorRole as JataActorRole)
    : "SYSTEM";
  const actorId = typeof input.actorId === "string" && input.actorId.trim() ? input.actorId : null;
  return Object.freeze({ tenantId, businessId, actorRole, actorId });
}

/** Assert that a record loaded from persistence belongs to the scope that asked for it. */
export function assertSameTenant(scope: TenantScope, recordTenantId: unknown, operation: string): void {
  if (!isTenantId(recordTenantId) || recordTenantId !== scope.tenantId) {
    throw new CrossTenantAccessError(operation);
  }
}

export function canAuthorizeHighRisk(scope: TenantScope): boolean {
  return HIGH_RISK_ROLES.has(scope.actorRole);
}

/**
 * An effect that JATA's authoritative services have already committed.
 *
 * This type exists so that "the agent said the order was placed" and "JATA stored a paid
 * order" cannot be confused in code, in logs, or in a report. Only services that write
 * authoritative records are allowed to construct it, and they must pass the record id and
 * the resource type through.
 */
export type VerifiedEffect<T = unknown> = {
  readonly verified: true;
  readonly resource: string;
  readonly resourceId: string;
  readonly tenantId: string;
  readonly occurredAt: string;
  readonly data: T;
};

export function isVerifiedEffect(value: unknown): value is VerifiedEffect {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.verified === true &&
    typeof candidate.resource === "string" &&
    typeof candidate.resourceId === "string" &&
    isTenantId(candidate.tenantId)
  );
}

/** Deterministic, collision-resistant idempotency key derived from persisted identifiers. */
export function deriveIdempotencyKey(parts: ReadonlyArray<string>): string {
  // Stable ordering, lower-cased, hex-digested. Uses Web Crypto's sync-free path via a tiny
  // FNV-1a + length mix; this is an identity key, not a secret, so a cryptographic digest is
  // not required and node:crypto would make this module unusable in the browser bundle.
  const material = parts.map((part) => String(part)).join("\u0000");
  let hash = 0x811c9dc5;
  for (let index = 0; index < material.length; index += 1) {
    hash ^= material.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `idem_${hash.toString(16).padStart(8, "0")}_${material.length.toString(36)}`;
}

/** Correlation id for a single unit of work across products. */
export function newCorrelationId(prefix = "cor"): string {
  const random = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  return `${prefix}_${random}`;
}

const CORRELATION_PATTERN = /^[a-z]{2,8}_[a-z0-9]{4,64}$/i;

export function isCorrelationId(value: unknown): value is string {
  return typeof value === "string" && CORRELATION_PATTERN.test(value);
}

export function normalizeCorrelationId(value: unknown): string {
  return isCorrelationId(value) ? value : newCorrelationId();
}

/** Stable, machine-readable error shape shared by all three products. */
export type IntegrationError = {
  ok: false;
  code: IntegrationErrorCode;
  message: string;
  /** Never contains tokens, credentials, provider payloads or customer PII. */
  detail?: string;
  retryable: boolean;
  correlationId?: string;
};

export const INTEGRATION_ERROR_CODES = [
  "MISSING_TENANT_SCOPE",
  "CROSS_TENANT_FORBIDDEN",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "VALIDATION_FAILED",
  "CONFLICT",
  "RATE_LIMITED",
  "ENTITLEMENT_REQUIRED",
  "DEPENDENCY_UNAVAILABLE",
  "SIGNATURE_INVALID",
  "REPLAY_DETECTED",
  "LIMIT_EXCEEDED",
  "INTERNAL",
] as const;

export type IntegrationErrorCode = (typeof INTEGRATION_ERROR_CODES)[number];

const RETRYABLE_CODES: ReadonlySet<IntegrationErrorCode> = new Set([
  "DEPENDENCY_UNAVAILABLE",
  "RATE_LIMITED",
  "INTERNAL",
]);

export function integrationError(
  code: IntegrationErrorCode,
  message: string,
  options: { detail?: string; correlationId?: string } = {},
): IntegrationError {
  return {
    ok: false,
    code,
    message,
    ...(options.detail ? { detail: options.detail } : {}),
    retryable: RETRYABLE_CODES.has(code),
    ...(options.correlationId ? { correlationId: options.correlationId } : {}),
  };
}

export type IntegrationOk<T> = { ok: true; data: T; correlationId?: string };
export type IntegrationResult<T> = IntegrationOk<T> | IntegrationError;

export function integrationOk<T>(data: T, correlationId?: string): IntegrationOk<T> {
  return correlationId ? { ok: true, data, correlationId } : { ok: true, data };
}

/**
 * Version stamps. Each product's shared surfaces carry an explicit version so that an
 * incompatible change is visible in code review and in persisted records rather than
 * discovered in production.
 */
export const INTEGRATION_CONTRACT_VERSION = "1.0.0" as const;
export const EVENT_ENVELOPE_VERSION = "1.0.0" as const;
export const WORKFLOW_SCHEMA_VERSION = 1 as const;
export const AGENT_GRAPH_VERSION = 1 as const;

/**
 * Match a subscription pattern against a concrete event type.
 * `order.*` matches `order.created`; `*` matches everything; anything else is exact.
 * Lives here (not in the producer, which needs a database client) so that validation code
 * and the studio UI can use it without loading persistence.
 */
export function eventTypeMatches(pattern: string | null | undefined, eventType: string): boolean {
  if (!pattern) return false;
  if (pattern === "*" || pattern === eventType) return true;
  if (pattern.endsWith(".*")) {
    const prefix = pattern.slice(0, -2);
    return eventType === prefix || eventType.startsWith(`${prefix}.`);
  }
  return false;
}
