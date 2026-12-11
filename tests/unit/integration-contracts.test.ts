/**
 * Cross-platform integration contracts: tenant scope, authorization policy, envelopes,
 * idempotency and audit redaction.
 *
 * These are the rules every workstream depends on, so they are tested in isolation before
 * anything that consumes them.
 */
import { describe, expect, it, beforeEach } from "vitest";
import {
  assertSameTenant,
  canAuthorizeHighRisk,
  CrossTenantAccessError,
  deriveIdempotencyKey,
  integrationError,
  isCorrelationId,
  isTenantId,
  isVerifiedEffect,
  MissingTenantScopeError,
  normalizeCorrelationId,
  newCorrelationId,
  requireTenantScope,
  type TenantScope,
} from "@/lib/integration/contracts";
import {
  ACTION_POLICY,
  assertIntegrationAction,
  authorizeIntegrationAction,
  IntegrationAuthorizationError,
  INTEGRATION_ACTIONS,
  isIntegrationAction,
  statusForIntegrationError,
} from "@/lib/integration/authorization";
import { validateEventEnvelope, JATA_EVENT_TYPES } from "@/lib/integration/events";
import { IdempotencyLedger, isValidIdempotencyKey } from "@/lib/integration/idempotency";
import { platformAudit, redactIntegrationMetadata, startTimer } from "@/lib/integration/audit";

const TENANT_A = "cmtenantA0000000000000000";
const TENANT_B = "cmtenantB0000000000000000";

function scope(overrides: Partial<{ tenantId: string; actorRole: TenantScope["actorRole"] }> = {}): TenantScope {
  return requireTenantScope({
    businessId: overrides.tenantId ?? TENANT_A,
    actorRole: overrides.actorRole ?? "OWNER",
    actorId: "user_1",
    operation: "test",
  });
}

describe("tenant scope contract", () => {
  it("requires a tenant and refuses to build a scope without one", () => {
    expect(() => requireTenantScope({ businessId: undefined, operation: "read" })).toThrow(MissingTenantScopeError);
    expect(() => requireTenantScope({ businessId: "", operation: "read" })).toThrow(MissingTenantScopeError);
    expect(() => requireTenantScope({ businessId: "short", operation: "read" })).toThrow(MissingTenantScopeError);
    expect(() => requireTenantScope({ businessId: "../etc/passwd", operation: "read" })).toThrow(MissingTenantScopeError);
  });

  it("refuses a scope whose tenantId disagrees with its businessId", () => {
    expect(() =>
      requireTenantScope({ businessId: TENANT_A, tenantId: TENANT_B, operation: "read" }),
    ).toThrow(CrossTenantAccessError);
  });

  it("returns a frozen scope and defaults unknown roles to SYSTEM (never OWNER)", () => {
    const built = requireTenantScope({ businessId: TENANT_A, actorRole: "wizard", operation: "read" });
    expect(Object.isFrozen(built)).toBe(true);
    expect(built.actorRole).toBe("SYSTEM");
    expect(canAuthorizeHighRisk(built)).toBe(false);
  });

  it("assertSameTenant rejects a record from another tenant and a missing tenant id", () => {
    const a = scope();
    expect(() => assertSameTenant(a, TENANT_B, "write")).toThrow(CrossTenantAccessError);
    expect(() => assertSameTenant(a, null, "write")).toThrow(CrossTenantAccessError);
    expect(() => assertSameTenant(a, TENANT_A, "write")).not.toThrow();
  });

  it("validates tenant ids strictly", () => {
    expect(isTenantId(TENANT_A)).toBe(true);
    expect(isTenantId("a")).toBe(false);
    expect(isTenantId(123)).toBe(false);
  });

  it("derives stable idempotency keys and changes them when identity changes", () => {
    const key1 = deriveIdempotencyKey(["a", "b", "c"]);
    const key2 = deriveIdempotencyKey(["a", "b", "c"]);
    const key3 = deriveIdempotencyKey(["a", "b", "d"]);
    expect(key1).toBe(key2);
    expect(key1).not.toBe(key3);
    expect(key1.startsWith("idem_")).toBe(true);
  });

  it("creates and recognises correlation ids", () => {
    const id = newCorrelationId("cor");
    expect(isCorrelationId(id)).toBe(true);
    expect(normalizeCorrelationId("not a correlation")).toMatch(/^cor_/);
    expect(normalizeCorrelationId(id)).toBe(id);
  });

  it("marks only transient failures retryable", () => {
    expect(integrationError("DEPENDENCY_UNAVAILABLE", "x").retryable).toBe(true);
    expect(integrationError("RATE_LIMITED", "x").retryable).toBe(true);
    expect(integrationError("FORBIDDEN", "x").retryable).toBe(false);
    expect(integrationError("VALIDATION_FAILED", "x").retryable).toBe(false);
  });

  it("never accepts an unverified effect as verified", () => {
    expect(isVerifiedEffect({ verified: true, resource: "Order", resourceId: "o1", tenantId: TENANT_A })).toBe(true);
    expect(isVerifiedEffect({ verified: false, resource: "Order", resourceId: "o1", tenantId: TENANT_A })).toBe(false);
    expect(isVerifiedEffect({ resource: "Order", resourceId: "o1", tenantId: TENANT_A })).toBe(false);
    expect(isVerifiedEffect(null)).toBe(false);
  });
});

describe("integration authorization policy", () => {
  it("has a policy entry for every declared action", () => {
    for (const action of INTEGRATION_ACTIONS) {
      expect(ACTION_POLICY[action], action).toBeDefined();
      expect(ACTION_POLICY[action].roles.length, action).toBeGreaterThan(0);
    }
  });

  it("denies unknown actions by default", () => {
    const decision = authorizeIntegrationAction({ scope: scope(), action: "root.everything" as never });
    expect(decision.allowed).toBe(false);
  });

  it("prevents a customer from publishing a site or authoring a workflow", () => {
    const customer = scope({ actorRole: "CUSTOMER" });
    expect(authorizeIntegrationAction({ scope: customer, action: "studio.publish", entitlementActive: true }).allowed).toBe(false);
    expect(authorizeIntegrationAction({ scope: customer, action: "automation.author" }).allowed).toBe(false);
    expect(authorizeIntegrationAction({ scope: customer, action: "automation.enable" }).allowed).toBe(false);
  });

  it("allows a customer to converse but not to touch high-risk tools", () => {
    const customer = scope({ actorRole: "CUSTOMER" });
    expect(authorizeIntegrationAction({ scope: customer, action: "frontdesk.converse" }).allowed).toBe(true);
    expect(authorizeIntegrationAction({ scope: customer, action: "frontdesk.tool.read" }).allowed).toBe(true);
    expect(
      authorizeIntegrationAction({ scope: customer, action: "frontdesk.tool.high_risk", highRiskAuthorized: true }).allowed,
    ).toBe(false);
  });

  it("requires an entitlement for publish and refuses without one", () => {
    const owner = scope();
    const denied = authorizeIntegrationAction({ scope: owner, action: "studio.publish" });
    expect(denied.allowed).toBe(false);
    if (denied.allowed === false) expect(denied.error.code).toBe("ENTITLEMENT_REQUIRED");
    expect(authorizeIntegrationAction({ scope: owner, action: "studio.publish", entitlementActive: true }).allowed).toBe(true);
  });

  it("requires BOTH the role and the explicit flag for a high-risk action", () => {
    const owner = scope();
    const manager = scope({ actorRole: "MANAGER" });
    expect(authorizeIntegrationAction({ scope: owner, action: "automation.credential.manage" }).allowed).toBe(false);
    expect(
      authorizeIntegrationAction({ scope: owner, action: "automation.credential.manage", highRiskAuthorized: true }).allowed,
    ).toBe(true);
    expect(
      authorizeIntegrationAction({ scope: manager, action: "automation.credential.manage", highRiskAuthorized: true }).allowed,
    ).toBe(false);
  });

  it("throws a typed error from the asserting helper", () => {
    expect(() => assertIntegrationAction({ scope: scope({ actorRole: "VIEWER" }), action: "studio.write" })).toThrow(
      IntegrationAuthorizationError,
    );
    expect(assertIntegrationAction({ scope: scope(), action: "studio.write" }).tenantId).toBe(TENANT_A);
  });

  it("maps every error code to a non-200 status", () => {
    expect(statusForIntegrationError(integrationError("FORBIDDEN", "x"))).toBe(403);
    expect(statusForIntegrationError(integrationError("CROSS_TENANT_FORBIDDEN", "x"))).toBe(403);
    expect(statusForIntegrationError(integrationError("MISSING_TENANT_SCOPE", "x"))).toBe(401);
    expect(statusForIntegrationError(integrationError("ENTITLEMENT_REQUIRED", "x"))).toBe(402);
    expect(statusForIntegrationError(integrationError("CONFLICT", "x"))).toBe(409);
    expect(statusForIntegrationError(integrationError("INTERNAL", "x"))).toBe(500);
  });

  it("recognises only declared actions", () => {
    expect(isIntegrationAction("studio.read")).toBe(true);
    expect(isIntegrationAction("studio.delete_everything")).toBe(false);
  });
});

describe("event envelope", () => {
  const base = {
    id: "evt_0123456789abcdef",
    type: JATA_EVENT_TYPES.enquiryCreated,
    version: "1.0.0",
    tenantId: TENANT_A,
    source: "business_page",
    occurredAt: new Date().toISOString(),
    correlationId: "cor_abcdef12",
    causationId: null,
    data: { subjectId: "enq_1" },
  };

  it("accepts a well-formed envelope", () => {
    const result = validateEventEnvelope(base);
    expect(result.ok).toBe(true);
  });

  it("rejects an envelope with no tenant", () => {
    const result = validateEventEnvelope({ ...base, tenantId: "" });
    expect(result.ok).toBe(false);
    if (result.ok === false) expect(result.code).toBe("MISSING_TENANT_SCOPE");
  });

  it("rejects unknown sources and unsupported versions", () => {
    expect(validateEventEnvelope({ ...base, source: "not_a_product" }).ok).toBe(false);
    expect(validateEventEnvelope({ ...base, version: "2.0.0" }).ok).toBe(false);
  });

  it("rejects a non-dotted event type and an oversized payload", () => {
    expect(validateEventEnvelope({ ...base, type: "enquiryCreated" }).ok).toBe(false);
    expect(validateEventEnvelope({ ...base, data: { blob: "x".repeat(9000) } }).ok).toBe(false);
  });

  it("rejects arrays masquerading as data", () => {
    expect(validateEventEnvelope({ ...base, data: [1, 2, 3] }).ok).toBe(false);
  });
});

describe("idempotency ledger", () => {
  let clock = 1_000;
  const now = () => clock;

  beforeEach(() => {
    clock = 1_000;
  });

  it("claims once and replays the recorded result", () => {
    const ledger = new IdempotencyLedger({ now });
    expect(ledger.claim("idem_key_0001").state).toBe("claimed");
    ledger.complete("idem_key_0001", { runId: "run_1" });
    const second = ledger.claim("idem_key_0001");
    expect(second.state).toBe("duplicate");
    if (second.state === "duplicate") expect(second.result).toEqual({ runId: "run_1" });
  });

  it("reports an in-flight duplicate without a result", () => {
    const ledger = new IdempotencyLedger({ now });
    ledger.claim("idem_key_0002");
    const second = ledger.claim("idem_key_0002");
    expect(second.state).toBe("duplicate");
    if (second.state === "duplicate") expect(second.result).toBeUndefined();
  });

  it("releases a claim so a genuine retry can run", () => {
    const ledger = new IdempotencyLedger({ now });
    ledger.claim("idem_key_0003");
    ledger.release("idem_key_0003");
    expect(ledger.claim("idem_key_0003").state).toBe("claimed");
  });

  it("expires a completed claim after its TTL", () => {
    const ledger = new IdempotencyLedger({ now, defaultTtlMs: 1000 });
    ledger.claim("idem_key_0004");
    ledger.complete("idem_key_0004", 1);
    clock += 500;
    expect(ledger.claim("idem_key_0004").state).toBe("duplicate");
    clock += 1000;
    expect(ledger.claim("idem_key_0004").state).toBe("claimed");
  });

  it("refuses malformed keys instead of silently accepting them", () => {
    const ledger = new IdempotencyLedger({ now });
    expect(ledger.claim("short").state).toBe("invalid");
    expect(ledger.claim("has spaces in it").state).toBe("invalid");
    expect(isValidIdempotencyKey("idem_ok_00000001")).toBe(true);
  });

  it("bounds memory with LRU eviction", () => {
    const ledger = new IdempotencyLedger({ now, maxEntries: 16 });
    for (let index = 0; index < 40; index += 1) {
      const key = `idem_key_${String(index).padStart(4, "0")}`;
      ledger.claim(key);
      ledger.complete(key, index);
      clock += 1;
    }
    expect(ledger.size).toBeLessThanOrEqual(16);
  });
});

describe("audit trail", () => {
  beforeEach(() => platformAudit.clear());

  it("redacts forbidden keys and credential-shaped values at any depth", () => {
    const redacted = redactIntegrationMetadata({
      password: "hunter2",
      nested: { apiKey: "abc", authorization: "Bearer xyz", safe: "visible" },
      dsn: "postgresql://user:pass@host/db",
      tokenish: "sk_live_abcdef123456",
      list: [{ secret: "s" }, { ok: "y" }],
    }) as Record<string, unknown>;
    expect(redacted.password).toBe("[REDACTED]");
    expect((redacted.nested as Record<string, unknown>).apiKey).toBe("[REDACTED]");
    expect((redacted.nested as Record<string, unknown>).authorization).toBe("[REDACTED]");
    expect((redacted.nested as Record<string, unknown>).safe).toBe("visible");
    expect(redacted.dsn).toBe("[REDACTED]");
    expect(redacted.tokenish).toBe("[REDACTED]");
    expect((redacted.list as Array<Record<string, unknown>>)[0].secret).toBe("[REDACTED]");
    expect((redacted.list as Array<Record<string, unknown>>)[1].ok).toBe("y");
  });

  it("scopes reads to one tenant and can trace a correlation id across products", () => {
    platformAudit.record({ source: "website_studio", action: "publish", outcome: "SUCCESS", tenantId: TENANT_A, correlationId: "cor_trace0001" });
    platformAudit.record({ source: "automation_engine", action: "run", outcome: "SUCCESS", tenantId: TENANT_A, correlationId: "cor_trace0001" });
    platformAudit.record({ source: "website_studio", action: "publish", outcome: "SUCCESS", tenantId: TENANT_B, correlationId: "cor_trace0001" });

    const trail = platformAudit.trace(TENANT_A, "cor_trace0001");
    expect(trail).toHaveLength(2);
    expect(trail.map((record) => record.source).sort()).toEqual(["automation_engine", "website_studio"]);
    expect(platformAudit.forTenant(TENANT_B)).toHaveLength(1);
    expect(platformAudit.forTenant("cmtenantC0000000000000000")).toHaveLength(0);
  });

  it("never breaks the caller when a sink throws", () => {
    const unsubscribe = platformAudit.addSink(() => {
      throw new Error("sink exploded");
    });
    expect(() =>
      platformAudit.record({ source: "automation_engine", action: "x", outcome: "SUCCESS", tenantId: TENANT_A }),
    ).not.toThrow();
    unsubscribe();
  });

  it("measures elapsed time", async () => {
    const stop = startTimer();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(stop()).toBeGreaterThanOrEqual(0);
  });
});
