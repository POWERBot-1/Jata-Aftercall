/**
 * JATA AFTERCALL — integration authorization broker.
 *
 * A workflow node, an agent tool call and a Website Studio mutation all ask the same
 * question: "may this actor, in this tenant, perform this action, right now?" Answering it
 * in three places is how a bypass appears. It is answered here once.
 *
 * Design rules:
 *   - Fail closed. An unknown action is denied, not allowed by default. A missing scope
 *     throws before any decision is made.
 *   - The broker owns *authorization*, not business logic. It never reads product prices or
 *     stock; it decides whether a call may proceed, and the called service still enforces
 *     its own rules.
 *   - High-risk actions require an explicit owner/admin role AND a verified server-side
 *     authorization flag. A workflow author cannot grant themselves either.
 */

import {
  canAuthorizeHighRisk,
  integrationError,
  type IntegrationError,
  type IntegrationResult,
  type JataActorRole,
  type TenantScope,
} from "./contracts";

/** Actions a workflow node, agent or studio mutation may request. */
export const INTEGRATION_ACTIONS = [
  // Website Studio
  "studio.read",
  "studio.write",
  "studio.publish",
  "studio.revert",
  // Automation Engine
  "automation.read",
  "automation.author",
  "automation.enable",
  "automation.execute",
  "automation.credential.manage",
  // AI Front Desk
  "frontdesk.converse",
  "frontdesk.tool.read",
  "frontdesk.tool.write",
  "frontdesk.tool.high_risk",
  "frontdesk.handoff",
  // Cross-platform
  "events.consume",
  "events.emit",
] as const;

export type IntegrationAction = (typeof INTEGRATION_ACTIONS)[number];

type Requirement = {
  /** Roles allowed to perform the action. */
  roles: ReadonlyArray<JataActorRole>;
  /** High-risk actions additionally need `highRiskAuthorized` on the request. */
  highRisk?: boolean;
  /** Actions that require a paid entitlement flag supplied by an authoritative check. */
  entitlement?: boolean;
};

const OWNER_LEVEL: ReadonlyArray<JataActorRole> = ["OWNER", "ADMIN"];
const OPERATOR_LEVEL: ReadonlyArray<JataActorRole> = ["OWNER", "ADMIN", "MANAGER"];
const STAFF_LEVEL: ReadonlyArray<JataActorRole> = ["OWNER", "ADMIN", "MANAGER", "STAFF"];

/**
 * Default policy. `CUSTOMER` is intentionally absent from every mutable action: a customer
 * conversation can create a lead or an order through the front-desk tools (which enforce
 * their own write rules) but can never publish a site, author a workflow or read another
 * customer's data.
 */
export const ACTION_POLICY: Record<IntegrationAction, Requirement> = {
  "studio.read": { roles: STAFF_LEVEL },
  "studio.write": { roles: OPERATOR_LEVEL },
  "studio.publish": { roles: OPERATOR_LEVEL, entitlement: true },
  "studio.revert": { roles: OPERATOR_LEVEL },

  "automation.read": { roles: STAFF_LEVEL },
  "automation.author": { roles: OPERATOR_LEVEL },
  "automation.enable": { roles: OWNER_LEVEL },
  "automation.execute": { roles: [...OWNER_LEVEL, "SYSTEM"] },
  "automation.credential.manage": { roles: OWNER_LEVEL, highRisk: true },

  "frontdesk.converse": { roles: [...STAFF_LEVEL, "CUSTOMER", "SYSTEM"] },
  "frontdesk.tool.read": { roles: [...STAFF_LEVEL, "CUSTOMER", "SYSTEM"] },
  "frontdesk.tool.write": { roles: [...STAFF_LEVEL, "CUSTOMER", "SYSTEM"] },
  "frontdesk.tool.high_risk": { roles: OWNER_LEVEL, highRisk: true },
  "frontdesk.handoff": { roles: [...STAFF_LEVEL, "CUSTOMER", "SYSTEM"] },

  "events.consume": { roles: [...OWNER_LEVEL, "SYSTEM"] },
  "events.emit": { roles: [...OWNER_LEVEL, "SYSTEM"] },
};

export type AuthorizationRequest = {
  scope: TenantScope;
  action: IntegrationAction;
  /** Set only by the server after it has verified the tenant's entitlement itself. */
  entitlementActive?: boolean;
  /** Set only by the server after an explicit owner/admin authorization check. */
  highRiskAuthorized?: boolean;
  correlationId?: string;
};

export type AuthorizationDecision =
  | { allowed: true; action: IntegrationAction; scope: TenantScope }
  | { allowed: false; action: IntegrationAction; error: IntegrationError };

export function isIntegrationAction(value: unknown): value is IntegrationAction {
  return typeof value === "string" && (INTEGRATION_ACTIONS as readonly string[]).includes(value);
}

/**
 * Authorize one integration action. Never throws: callers get a decision, and every refusal
 * carries a stable code so the API layer can map it to a status without guessing.
 */
export function authorizeIntegrationAction(request: AuthorizationRequest): AuthorizationDecision {
  const { scope, action } = request;
  if (!isIntegrationAction(action)) {
    return {
      allowed: false,
      action: action as IntegrationAction,
      error: integrationError("FORBIDDEN", "Unknown integration action.", {
        detail: "The action is not in the platform policy; refusing by default.",
        correlationId: request.correlationId,
      }),
    };
  }
  const requirement = ACTION_POLICY[action];

  if (!requirement.roles.includes(scope.actorRole)) {
    return {
      allowed: false,
      action,
      error: integrationError("FORBIDDEN", "This role may not perform that action.", {
        detail: `role=${scope.actorRole} action=${action}`,
        correlationId: request.correlationId,
      }),
    };
  }

  if (requirement.highRisk) {
    if (request.highRiskAuthorized !== true || !canAuthorizeHighRisk(scope)) {
      return {
        allowed: false,
        action,
        error: integrationError("FORBIDDEN", "This action requires explicit owner authorization.", {
          detail: "High-risk integration actions are never granted by a workflow or agent.",
          correlationId: request.correlationId,
        }),
      };
    }
  }

  if (requirement.entitlement && request.entitlementActive !== true) {
    return {
      allowed: false,
      action,
      error: integrationError("ENTITLEMENT_REQUIRED", "An active plan is required for this action.", {
        correlationId: request.correlationId,
      }),
    };
  }

  return { allowed: true, action, scope };
}

/** Throwing helper for call sites that are clearer with an exception boundary. */
export class IntegrationAuthorizationError extends Error {
  readonly decision: Extract<AuthorizationDecision, { allowed: false }>;
  constructor(decision: Extract<AuthorizationDecision, { allowed: false }>) {
    super(decision.error.message);
    this.name = "IntegrationAuthorizationError";
    this.decision = decision;
  }
}

export function assertIntegrationAction(request: AuthorizationRequest): TenantScope {
  const decision = authorizeIntegrationAction(request);
  if (decision.allowed === false) throw new IntegrationAuthorizationError(decision);
  return decision.scope;
}

/**
 * Map an authorization/contract failure to an HTTP status. Used by route handlers so that a
 * refusal is a 403/402/409, never a 500 or an accidental 200.
 */
export function statusForIntegrationError(error: IntegrationError): number {
  switch (error.code) {
    case "MISSING_TENANT_SCOPE":
    case "UNAUTHORIZED":
      return 401;
    case "FORBIDDEN":
    case "CROSS_TENANT_FORBIDDEN":
      return 403;
    case "ENTITLEMENT_REQUIRED":
      return 402;
    case "NOT_FOUND":
      return 404;
    case "CONFLICT":
    case "REPLAY_DETECTED":
      return 409;
    case "VALIDATION_FAILED":
      return 422;
    case "RATE_LIMITED":
      return 429;
    case "LIMIT_EXCEEDED":
      return 413;
    case "SIGNATURE_INVALID":
      return 401;
    case "DEPENDENCY_UNAVAILABLE":
      return 503;
    default:
      return 500;
  }
}

export type { IntegrationResult };
