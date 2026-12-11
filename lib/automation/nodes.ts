/**
 * JATA AFTERCALL — Automation Engine node catalogue.
 *
 * n8n's power is its node library: hundreds of integrations behind one execution contract.
 * JATA cannot ship arbitrary integrations (they would bypass authorization and tenant
 * scoping), so the catalogue is deliberately small, closed and *native*. Each node is a
 * typed function with an explicit contract, and each one routes into an existing,
 * authoritative JATA service rather than reaching into a database or another product's
 * internals.
 *
 * Every node returns `verifiedEffect` only when an authoritative JATA service has actually
 * written a record. That is the difference between "the workflow ran a notify node" and "a
 * notification row exists".
 */

import prisma from "../db";
import { createNotification } from "../notification";
import { executeBusinessTool, type AIToolName, AI_TOOL_REGISTRY } from "../ai-tools";
import { assertSameTenant, type TenantScope, type VerifiedEffect } from "../integration/contracts";
import { platformAudit } from "../integration/audit";
import { authorizeIntegrationAction, isIntegrationAction } from "../integration/authorization";
import { openSecret } from "./credentialVault";
import type { NodeExecutionOutcome, NodeExecutor } from "./engine";
import type { WorkflowNode } from "./workflow";

export {
  NODE_CATALOGUE,
  nodeCatalogueEntry,
  automatableToolNames,
  type NodeCatalogueEntry,
} from "./nodeCatalogue";
import { NODE_CATALOGUE, nodeCatalogueEntry } from "./nodeCatalogue";

const HTTP_TIMEOUT_MS = 8000;
const HTTP_MAX_RESPONSE_BYTES = 32 * 1024;

/**
 * Build the default node executor. Every dependency is injectable so tests can run the whole
 * engine with fakes and production uses the real services.
 */
export function createDefaultNodeExecutor(overrides: Partial<{
  createNotification: typeof createNotification;
  executeBusinessTool: typeof executeBusinessTool;
  prisma: typeof prisma;
  fetchImpl: typeof fetch;
  env: NodeJS.ProcessEnv;
  now: () => number;
}> = {}): NodeExecutor {
  const notify = overrides.createNotification ?? createNotification;
  const runTool = overrides.executeBusinessTool ?? executeBusinessTool;
  const db = overrides.prisma ?? prisma;
  const fetchImpl = overrides.fetchImpl ?? globalThis.fetch;
  const env = overrides.env ?? process.env;
  const now = overrides.now ?? (() => Date.now());

  return async ({ node, input, scope, correlationId, runId }): Promise<NodeExecutionOutcome> => {
    switch (node.kind) {
      case "action.notify_owner": {
        const message = String(node.parameters.message ?? "").slice(0, 1000);
        if (!message) return { status: "failed", code: "PARAM_REQUIRED", message: "Notification message is required." };
        const title = String(node.parameters.title ?? "Automation").slice(0, 120);
        const created = await notify({
          businessId: scope.tenantId,
          channel: ((node.parameters.channel as string) || "IN_APP") as never,
          title,
          body: message,
        } as never);
        const notificationId = (created as { id?: string })?.id ?? null;
        const effect: VerifiedEffect | undefined = notificationId
          ? {
              verified: true,
              resource: "Notification",
              resourceId: notificationId,
              tenantId: scope.tenantId,
              occurredAt: new Date(now()).toISOString(),
              data: { channel: node.parameters.channel ?? "IN_APP" },
            }
          : undefined;
        return {
          status: "succeeded",
          output: { notificationId, delivered: Boolean(notificationId) },
          ...(effect ? { verifiedEffect: effect } : {}),
        };
      }

      case "action.jata_tool": {
        const tool = String(node.parameters.tool ?? "") as AIToolName;
        if (!(tool in AI_TOOL_REGISTRY)) {
          return { status: "failed", code: "TOOL_UNKNOWN", message: "Unknown business tool." };
        }
        if (AI_TOOL_REGISTRY[tool].category === "HIGH_RISK") {
          // A workflow may never invoke a high-risk tool, even with an owner session.
          return {
            status: "failed",
            code: "FORBIDDEN",
            message: "High-risk business tools cannot be invoked by a workflow.",
          };
        }
        const args = (node.parameters.arguments ?? {}) as Record<string, unknown>;
        const result = await runTool(tool, args, {
          businessId: scope.tenantId,
          actorRole: scope.actorRole === "SYSTEM" ? "OWNER" : scope.actorRole,
          conversationId: typeof input.conversationId === "string" ? input.conversationId : undefined,
        });
        if (!result.ok) {
          return {
            status: "failed",
            code: "TOOL_FAILED",
            message: String(result.error ?? "The business tool refused the call.").slice(0, 400),
            retryable: false,
          };
        }
        return {
          status: "succeeded",
          output: redactToolOutput(result.data),
        };
      }

      case "action.front_desk_task": {
        const task = String(node.parameters.task ?? "").slice(0, 120);
        if (!task) return { status: "failed", code: "PARAM_REQUIRED", message: "Task name is required." };
        // A front-desk task is a durable owner-visible notification tagged as a task. It does
        // not call the AI itself: an automation must not spend the tenant's AI budget silently.
        const created = await notify({
          businessId: scope.tenantId,
          channel: "IN_APP",
          title: `AI Front Desk task: ${task}`,
          body: String(node.parameters.detail ?? `Queued by workflow run ${runId}`).slice(0, 1000),
        } as never);
        const notificationId = (created as { id?: string })?.id ?? null;
        return {
          status: "succeeded",
          output: { task, notificationId, correlationId },
          ...(notificationId
            ? {
                verifiedEffect: {
                  verified: true as const,
                  resource: "Notification",
                  resourceId: notificationId,
                  tenantId: scope.tenantId,
                  occurredAt: new Date(now()).toISOString(),
                  data: { task },
                },
              }
            : {}),
        };
      }

      case "action.http_request": {
        const url = String(node.parameters.url ?? "");
        const method = String(node.parameters.method ?? "POST").toUpperCase();
        if (!["POST", "PUT", "PATCH", "GET"].includes(method)) {
          return { status: "failed", code: "PARAM_INVALID", message: "Unsupported HTTP method." };
        }
        const credentialName = node.parameters.credentialName ? String(node.parameters.credentialName) : null;
        const headers: Record<string, string> = { "content-type": "application/json" };
        if (credentialName) {
          const credential = await db.automationCredential.findFirst({
            where: { businessId: scope.tenantId, name: credentialName },
          });
          if (!credential) {
            return { status: "failed", code: "CREDENTIAL_MISSING", message: "The named credential does not exist." };
          }
          assertSameTenant(scope, credential.businessId, "automation.http.credential");
          let secret: string;
          try {
            secret = openSecret({
              sealedSecret: credential.sealedSecret,
              businessId: credential.businessId,
              name: credential.name,
              env,
            });
          } catch (error) {
            return {
              status: "failed",
              code: "CREDENTIAL_UNREADABLE",
              message: (error instanceof Error ? error.message : "Credential could not be read.").slice(0, 300),
              retryable: false,
            };
          }
          if (credential.kind === "BEARER") headers.authorization = `Bearer ${secret}`;
          else if (credential.kind === "BASIC") headers.authorization = `Basic ${secret}`;
          else if (credential.kind === "API_KEY") headers["x-api-key"] = secret;
          else headers["x-credential"] = secret;
        }

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
        try {
          const response = await fetchImpl(url, {
            method,
            headers,
            body: method === "GET" ? undefined : JSON.stringify(input),
            signal: controller.signal,
            redirect: "error",
          });
          const text = (await response.text()).slice(0, HTTP_MAX_RESPONSE_BYTES);
          const ok = response.ok;
          platformAudit.record({
            source: "automation_engine",
            action: "workflow.node.http_request",
            outcome: ok ? "SUCCESS" : "FAILURE",
            tenantId: scope.tenantId,
            actorRole: scope.actorRole,
            actorId: scope.actorId,
            correlationId,
            subjectType: "AutomationWorkflowRun",
            subjectId: runId,
            metadata: { status: response.status, credentialUsed: Boolean(credentialName) },
          });
          if (!ok) {
            return {
              status: "failed",
              code: "HTTP_STATUS",
              message: `Endpoint returned ${response.status}.`,
              retryable: response.status >= 500 || response.status === 429,
            };
          }
          return {
            status: "succeeded",
            output: { status: response.status, bodyPreview: text.slice(0, 2000) },
          };
        } catch (error) {
          const aborted = (error as { name?: string })?.name === "AbortError";
          return {
            status: "failed",
            code: aborted ? "HTTP_TIMEOUT" : "HTTP_FAILED",
            message: aborted ? "The endpoint did not answer within 8 seconds." : "The endpoint could not be reached.",
            retryable: true,
          };
        } finally {
          clearTimeout(timeout);
        }
      }

      default:
        return { status: "skipped", reason: `Node kind ${node.kind} is handled by the engine core.` };
    }
  };
}

/** Never return a tool's internal record wholesale: keep small scalars only. */
function redactToolOutput(data: unknown): Record<string, unknown> {
  if (!data || typeof data !== "object") return { value: typeof data === "string" ? data.slice(0, 500) : null };
  const out: Record<string, unknown> = {};
  let keys = 0;
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (keys >= 20) break;
    keys += 1;
    if (value === null || ["string", "number", "boolean"].includes(typeof value)) {
      out[key] = typeof value === "string" ? value.slice(0, 300) : value;
    } else if (Array.isArray(value)) {
      out[key] = value.slice(0, 10).length;
    } else if (typeof value === "object") {
      out[key] = "[object]";
    }
  }
  return out;
}

/**
 * Guard used by every action node before dispatch. Kept exported so tests can assert that
 * the catalogue and the authorization policy cannot drift apart.
 */
export function assertNodeAuthorized(params: {
  node: WorkflowNode;
  scope: TenantScope;
  entitlementActive?: boolean;
  highRiskAuthorized?: boolean;
  correlationId?: string;
}) {
  const action = String(params.node.parameters.integrationAction ?? nodeCatalogueEntry(params.node.kind)?.integrationAction ?? "");
  if (!isIntegrationAction(action)) {
    return { allowed: false as const, reason: "NODE_ACTION_UNKNOWN" };
  }
  const decision = authorizeIntegrationAction({
    scope: params.scope,
    action,
    entitlementActive: params.entitlementActive,
    highRiskAuthorized: params.highRiskAuthorized,
    correlationId: params.correlationId,
  });
  if (decision.allowed === true) return { allowed: true as const, action };
  return { allowed: false as const, reason: decision.error.code };
}
