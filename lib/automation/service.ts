/**
 * JATA AFTERCALL — Automation Engine service layer.
 *
 * The API routes below are deliberately thin: they authenticate, scope the tenant, and call
 * this module. That keeps the authorization and tenancy rules in one testable place rather
 * than duplicated across five route handlers.
 *
 * Every write path funnels through `guardTenantMutation` (fail-closed in lib/tenant.ts) and
 * through the platform authorization broker, so a workflow authored by one role and a
 * workflow published by another cannot escape the policy in lib/integration/authorization.ts.
 */

import prisma from "../db";
import { authorizeIntegrationAction } from "../integration/authorization";
import { newCorrelationId, requireTenantScope, type TenantScope, type JataActorRole } from "../integration/contracts";
import type { IntegrationAction } from "../integration/authorization";
import { effectiveMaxSteps, validateWorkflowDefinition, summariseWorkflow, type WorkflowDefinition } from "./workflow";
import { workflowTemplateByKey, instantiateTemplate, WORKFLOW_TEMPLATES } from "./templates";
import { NODE_CATALOGUE } from "./nodeCatalogue";
import { platformAudit } from "../integration/audit";
import { executeWorkflow } from "./engine";
import { prismaWorkflowRunPersistence } from "./persistence";
import { createDefaultNodeExecutor } from "./nodes";
import type { SessionPayload } from "../auth";
import { assertBusinessRole } from "../tenant";
import {
  projectTriggers,
  planTriggerProjection,
  describeRefusals,
  archiveWorkflowAtomic,
  inspectTriggerReadiness,
  WORKFLOW_STATUS,
} from "./triggerProjection";

export type ServiceResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; error: string; code?: string };

function fail(status: number, error: string, code?: string): ServiceResult<never> {
  return { ok: false, status, error, ...(code ? { code } : {}) };
}

/** Map the platform's business roles onto integration actor roles. */
/**
 * Turn validation issues into a sentence an owner can act on.
 *
 * `validation.errors` is an array of `{ code, message, nodeId }`. Joining it directly produced
 * "[object Object]" in the message the editor shows verbatim, which told an owner nothing at the
 * exact moment they needed to know which step was wrong. The node id is included when present so
 * the message can be matched to a numbered step.
 */
function describeValidationIssues(issues: Array<{ message?: unknown; nodeId?: string }>): string {
  return issues
    .slice(0, 3)
    .map((issue) => {
      const message = typeof issue.message === "string" && issue.message.trim() ? issue.message.trim() : "This step is not valid.";
      return issue.nodeId ? `${message} (step ${issue.nodeId})` : message;
    })
    .join("; ");
}

export function toIntegrationRole(role: string): JataActorRole {
  switch (role) {
    case "OWNER":
      return "OWNER";
    case "ADMIN":
      return "ADMIN";
    case "MANAGER":
      return "MANAGER";
    case "STAFF":
      return "STAFF";
    default:
      return "VIEWER";
  }
}

/**
 * Build a tenant scope from a session and business id, refusing a business the caller cannot
 * reach. This is the single entry point every automation route uses.
 */
export async function scopeForSession(params: {
  session: SessionPayload;
  businessId: string;
  operation: string;
  action: IntegrationAction;
  permission?: "manage_settings" | "configure" | "read";
  entitlementActive?: boolean;
  highRiskAuthorized?: boolean;
}): Promise<ServiceResult<{ scope: TenantScope; role: string; correlationId: string }>> {
  if (!params.businessId) return fail(400, "businessId is required.");
  let role: string;
  try {
    role = String(await assertBusinessRole(params.businessId, params.session, params.permission ?? "read"));
  } catch (error) {
    const status = (error as { status?: number }).status ?? 403;
    return fail(status, error instanceof Error ? error.message : "You cannot access this business.", "FORBIDDEN");
  }

  const integrationRole = toIntegrationRole(role);
  if (integrationRole === "VIEWER") {
    return fail(403, "Your role cannot use the automation engine.", "FORBIDDEN");
  }

  let scope: TenantScope;
  try {
    scope = requireTenantScope({
      businessId: params.businessId,
      actorRole: integrationRole,
      actorId: params.session.userId,
      operation: params.operation,
    });
  } catch (error) {
    return fail(403, error instanceof Error ? error.message : "Invalid tenant scope.", "FORBIDDEN");
  }

  const correlationId = newCorrelationId("automation");
  const decision = authorizeIntegrationAction({
    scope,
    action: params.action,
    entitlementActive: params.entitlementActive,
    highRiskAuthorized: params.highRiskAuthorized,
    correlationId,
  });
  if (decision.allowed === false) {
    return fail(403, decision.error.message, decision.error.code);
  }
  return { ok: true, data: { scope, role, correlationId } };
}

/**
 * Keep the trigger table in step with the workflow definition.
 *
 * The dispatcher finds work by querying `AutomationWorkflowTrigger`, not by reading every
 * definition, so a trigger row must exist for an event to reach a workflow. Nothing created
 * them: an owner could build, enable and save a perfectly valid event-triggered workflow, and it
 * would never fire, because the dispatcher had no row to find. The engine looked healthy — the
 * list showed "Running", a manual run succeeded — and only the one behaviour that matters was
 * broken.
 *
 * Triggers are derived state: the definition is the truth, and this rebuilds the derived rows to
 * match it. That is deliberately not "create once": editing a workflow from `enquiry.created` to
 * `order.created` must move the trigger, or the old event would keep starting it.
 *
 * Manual triggers get no row, because nothing schedules them; the manual run endpoint calls the
 * engine directly.
 */
/**
 * Trigger projection now lives in `./triggerProjection`, where it is transactional and refuses
 * rather than silently skips. This wrapper is retained only so the three call sites read the same
 * way they did; it delegates entirely and adds nothing.
 *
 * @deprecated call `projectTriggers` directly.
 */
async function syncTriggers(params: {
  businessId: string;
  workflowId: string;
  definition: WorkflowDefinition;
  enabled: boolean;
  /** The workflow version the caller read; the claim refuses if the row has moved on. */
  expectedVersion?: number;
}) {
  return projectTriggers({
    businessId: params.businessId,
    workflowId: params.workflowId,
    definition: params.definition,
    enabled: params.enabled,
    expectedVersion: params.expectedVersion,
  });
}

export async function listWorkflows(scope: TenantScope) {
  const rows = await prisma.automationWorkflow.findMany({
    where: { businessId: scope.tenantId },
    orderBy: { updatedAt: "desc" },
    take: 100,
    select: {
      id: true,
      name: true,
      description: true,
      status: true,
      version: true,
      isEnabled: true,
      maxSteps: true,
      updatedAt: true,
      definitionJson: true,
    },
  });
  return rows.map((row) => {
    let summary: ReturnType<typeof summariseWorkflow> | null = null;
    try {
      summary = summariseWorkflow(JSON.parse(row.definitionJson) as WorkflowDefinition);
    } catch {
      summary = null;
    }
    const { definitionJson: _definitionJson, ...rest } = row;
    return { ...rest, summary };
  });
}

export async function getWorkflow(scope: TenantScope, workflowId: string) {
  const row = await prisma.automationWorkflow.findFirst({
    where: { id: workflowId, businessId: scope.tenantId },
  });
  if (!row) return fail(404, "Workflow not found.", "NOT_FOUND");
  let definition: WorkflowDefinition | null = null;
  try {
    definition = JSON.parse(row.definitionJson) as WorkflowDefinition;
  } catch {
    definition = null;
  }
  const runs = await prisma.automationWorkflowRun.findMany({
    where: { businessId: scope.tenantId, workflowId },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: {
      id: true,
      status: true,
      triggerKind: true,
      attempt: true,
      errorCode: true,
      startedAt: true,
      finishedAt: true,
      durationMs: true,
      correlationId: true,
    },
  });
  return { ok: true as const, data: { ...row, definition, runs } };
}

export async function createWorkflow(params: {
  scope: TenantScope;
  correlationId: string;
  name: string;
  description?: string | null;
  definition: unknown;
  enabled?: boolean;
}) {
  const name = String(params.name ?? "").trim();
  if (name.length < 3 || name.length > 120) return fail(400, "A workflow name must be 3–120 characters.");
  const validation = validateWorkflowDefinition(params.definition);
  if (validation.ok === false) {
    return fail(400, `The workflow is not valid: ${describeValidationIssues(validation.errors)}`, "VALIDATION_FAILED");
  }
  const existing = await prisma.automationWorkflow.findFirst({
    where: { businessId: params.scope.tenantId, name },
    select: { id: true },
  });
  if (existing) return fail(409, "A workflow with that name already exists.", "CONFLICT");

  // Refuse an unprojectable trigger set before creating anything. A workflow that exists but can
  // never fire is worse than a save that says why it cannot be saved.
  const plan = planTriggerProjection(params.definition as WorkflowDefinition, Boolean(params.enabled));
  if (plan.refused.length > 0) {
    return fail(400, describeRefusals(plan.refused), "TRIGGER_NOT_PROJECTABLE");
  }

  const created = await prisma.automationWorkflow.create({
    data: {
      businessId: params.scope.tenantId,
      name,
      description: params.description ?? null,
      definitionJson: JSON.stringify(params.definition),
      validationJson: JSON.stringify(validation),
      status: params.enabled ? WORKFLOW_STATUS.ACTIVE : WORKFLOW_STATUS.DRAFT,
      isEnabled: Boolean(params.enabled),
      maxSteps: effectiveMaxSteps(params.definition as WorkflowDefinition),
      createdById: params.scope.actorId ?? null,
    },
  });
  // Derived trigger rows, written from the definition that was just validated.
  const projection = await syncTriggers({
    businessId: params.scope.tenantId,
    workflowId: created.id,
    definition: params.definition as WorkflowDefinition,
    enabled: Boolean(params.enabled),
  });
  if (projection.ok === false) {
    platformAudit.record({
      source: "automation_engine",
      action: "workflow.created",
      outcome: "FAILURE",
      tenantId: params.scope.tenantId,
      actorRole: params.scope.actorRole,
      actorId: params.scope.actorId,
      correlationId: params.correlationId,
      subjectType: "AutomationWorkflow",
      subjectId: created.id,
      metadata: { blocked: projection.refusals.length },
    });
    return fail(409, projection.message, "TRIGGER_NOT_PROJECTABLE");
  }

  platformAudit.record({
    source: "automation_engine",
    action: "workflow.created",
    outcome: "SUCCESS",
    tenantId: params.scope.tenantId,
    actorRole: params.scope.actorRole,
    actorId: params.scope.actorId,
    correlationId: params.correlationId,
    subjectType: "AutomationWorkflow",
    subjectId: created.id,
    metadata: { nodes: validation.order.length, enabled: Boolean(params.enabled) },
  });
  return { ok: true as const, data: { workflow: { ...created, definitionJson: undefined } } };
}

export async function updateWorkflow(params: {
  scope: TenantScope;
  correlationId: string;
  workflowId: string;
  patch: { name?: string; description?: string | null; definition?: unknown; enabled?: boolean };
}) {
  const existing = await prisma.automationWorkflow.findFirst({
    where: { id: params.workflowId, businessId: params.scope.tenantId },
  });
  if (!existing) return fail(404, "Workflow not found.", "NOT_FOUND");

  const data: Record<string, unknown> = {};
  if (params.patch.name !== undefined) {
    const name = String(params.patch.name).trim();
    if (name.length < 3 || name.length > 120) return fail(400, "A workflow name must be 3–120 characters.");
    const clash = await prisma.automationWorkflow.findFirst({
      where: { businessId: params.scope.tenantId, name, NOT: { id: params.workflowId } },
      select: { id: true },
    });
    if (clash) return fail(409, "A workflow with that name already exists.", "CONFLICT");
    data.name = name;
  }
  if (params.patch.description !== undefined) data.description = params.patch.description;
  if (params.patch.definition !== undefined) {
    const validation = validateWorkflowDefinition(params.patch.definition);
    if (validation.ok === false) {
      return fail(400, `The workflow is not valid: ${describeValidationIssues(validation.errors)}`, "VALIDATION_FAILED");
    }
    data.definitionJson = JSON.stringify(params.patch.definition);
    data.validationJson = JSON.stringify(validation);
    data.maxSteps = effectiveMaxSteps(params.patch.definition as WorkflowDefinition);
    // Bumped by the database, not computed from this read: `existing.version + 1` computed here
    // would hand two concurrent saves the same number, since both read before either writes.
    data.version = { increment: 1 };
  }
  if (params.patch.enabled !== undefined) {
    // Enabling needs a valid definition even if the caller only toggles the flag.
    if (params.patch.enabled === true) {
      let definition: unknown;
      try {
        definition = JSON.parse(existing.definitionJson);
      } catch {
        return fail(400, "The stored definition is unreadable; save a valid workflow first.", "VALIDATION_FAILED");
      }
      const validation = validateWorkflowDefinition(definition);
      if (validation.ok === false) {
        return fail(400, "Fix the workflow before enabling it.", "VALIDATION_FAILED");
      }
    }
    data.isEnabled = params.patch.enabled;
    // Status is NOT decided here. The projection sets it inside the same transaction as the
    // trigger rows, so an enabled workflow cannot be marked ACTIVE before its triggers exist.
    // Until the projection runs, an enable leaves the row in its previous status.
    if (params.patch.enabled === false) data.status = WORKFLOW_STATUS.DRAFT;
  }

  const updated = await prisma.automationWorkflow.update({ where: { id: params.workflowId }, data });

  if (params.patch.definition !== undefined || params.patch.enabled !== undefined) {
    // Re-derive from the definition now stored, so editing the trigger type moves it and
    // disabling a workflow stops its trigger from being eligible.
    const stored = JSON.parse(updated.definitionJson) as WorkflowDefinition;
    const projection = await syncTriggers({
      businessId: params.scope.tenantId,
      workflowId: params.workflowId,
      definition: stored,
      enabled: updated.isEnabled,
      // The version to project at is the one the row ACTUALLY has now — `updated.version`, from
      // the write that just happened — not `existing.version + 1`, which is only right when this
      // patch bumped the definition. A toggle or a name-only save leaves `version` untouched, and
      // computing `+ 1` there made every second toggle fail with a bogus "newer save" conflict.
      // `updated` is the row as committed by the statement above, so this is read-after-write, not
      // an assumption about which branch ran.
      expectedVersion: updated.version,
    });
    if (projection.ok === false) {
      // The projection forced the workflow to BLOCKED and left the previous triggers intact.
      // Report it rather than returning success: the caller asked to enable something that cannot
      // fire, and needs to know.
      platformAudit.record({
        source: "automation_engine",
        action: "workflow.updated",
        outcome: "FAILURE",
        tenantId: params.scope.tenantId,
        actorRole: params.scope.actorRole,
        actorId: params.scope.actorId,
        correlationId: params.correlationId,
        subjectType: "AutomationWorkflow",
        subjectId: params.workflowId,
        metadata: { blocked: projection.refusals.length },
      });
      return fail(409, projection.message, "TRIGGER_NOT_PROJECTABLE");
    }
  }
  platformAudit.record({
    source: "automation_engine",
    action: "workflow.updated",
    outcome: "SUCCESS",
    tenantId: params.scope.tenantId,
    actorRole: params.scope.actorRole,
    actorId: params.scope.actorId,
    correlationId: params.correlationId,
    subjectType: "AutomationWorkflow",
    subjectId: updated.id,
    metadata: { keys: Object.keys(data) },
  });
  return { ok: true as const, data: { workflow: { ...updated, definitionJson: undefined } } };
}

export async function toggleWorkflow(params: {
  scope: TenantScope;
  correlationId: string;
  workflowId: string;
  enabled: boolean;
}) {
  const result = await updateWorkflow({
    scope: params.scope,
    correlationId: params.correlationId,
    workflowId: params.workflowId,
    patch: { enabled: params.enabled },
  });
  if (result.ok === false) return result;
  return { ok: true as const, data: { workflow: result.data.workflow, enabled: params.enabled } };
}

export async function deleteWorkflow(params: { scope: TenantScope; correlationId: string; workflowId: string }) {
  const existing = await prisma.automationWorkflow.findFirst({
    where: { id: params.workflowId, businessId: params.scope.tenantId },
    select: { id: true, name: true },
  });
  if (!existing) return fail(404, "Workflow not found.", "NOT_FOUND");
  // Deleting a workflow keeps its run history: the runs reference it, and an audit trail that
  // disappears with its subject is not an audit trail. Disabling is the reversible operation.
  // Archiving keeps the row, so the trigger rows must be switched off explicitly. Both writes
  // happen in one transaction: an archived workflow with a still-eligible trigger is the kind of
  // stale state that makes a later "why did nothing run?" investigation point at the wrong row.
  await archiveWorkflowAtomic({
    businessId: params.scope.tenantId,
    workflowId: params.workflowId,
  });
  platformAudit.record({
    source: "automation_engine",
    action: "workflow.archived",
    outcome: "SUCCESS",
    tenantId: params.scope.tenantId,
    actorRole: params.scope.actorRole,
    actorId: params.scope.actorId,
    correlationId: params.correlationId,
    subjectType: "AutomationWorkflow",
    subjectId: existing.id,
    metadata: { name: existing.name },
  });
  return { ok: true as const, data: { archived: true, workflowId: existing.id } };
}

export async function runWorkflowManually(params: {
  scope: TenantScope;
  correlationId: string;
  workflowId: string;
  payload: Record<string, unknown>;
}) {
  const row = await prisma.automationWorkflow.findFirst({
    where: { id: params.workflowId, businessId: params.scope.tenantId },
  });
  if (!row) return fail(404, "Workflow not found.", "NOT_FOUND");
  if (!row.isEnabled) return fail(409, "Enable the workflow before running it.", "DISABLED");

  let definition: unknown;
  try {
    definition = JSON.parse(row.definitionJson);
  } catch {
    return fail(400, "The stored definition is unreadable.", "VALIDATION_FAILED");
  }

  const result = await executeWorkflow({
    scope: params.scope,
    workflowId: row.id,
    workflowVersion: row.version,
    definition,
    triggerKind: "MANUAL",
    correlationId: params.correlationId,
    payload: params.payload,
    persistence: prismaWorkflowRunPersistence,
    executor: createDefaultNodeExecutor(),
  });

  const failed = result.ok === false ? result : null;
  platformAudit.record({
    source: "automation_engine",
    action: "workflow.manual_run",
    outcome: failed ? "FAILURE" : "SUCCESS",
    tenantId: params.scope.tenantId,
    actorRole: params.scope.actorRole,
    actorId: params.scope.actorId,
    correlationId: params.correlationId,
    subjectType: "AutomationWorkflow",
    subjectId: row.id,
    metadata: { status: result.status, code: failed?.error.code ?? null },
  });

  if (failed) {
    return fail(422, failed.error.message, failed.error.code);
  }
  // `result` is now the successful arm.
  const succeeded = result.ok === true ? result : null;
  if (!succeeded) return fail(500, "The engine returned an unexpected result.", "INTERNAL");
  return {
    ok: true as const,
    data: {
      runId: succeeded.runId,
      status: succeeded.status,
      steps: succeeded.steps.map((step) => ({ nodeId: step.nodeId, status: step.status })),
      verifiedEffects: succeeded.verifiedEffects,
    },
  };
}

export async function listRuns(scope: TenantScope, workflowId?: string | null) {
  const runs = await prisma.automationWorkflowRun.findMany({
    where: {
      businessId: scope.tenantId,
      ...(workflowId ? { workflowId } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true,
      workflowId: true,
      status: true,
      triggerKind: true,
      attempt: true,
      maxAttempts: true,
      errorCode: true,
      errorMessage: true,
      startedAt: true,
      finishedAt: true,
      durationMs: true,
      availableAt: true,
      correlationId: true,
    },
  });
  return runs;
}

export async function getRun(scope: TenantScope, runId: string) {
  const run = await prisma.automationWorkflowRun.findFirst({
    where: { id: runId, businessId: scope.tenantId },
  });
  if (!run) return fail(404, "Run not found.", "NOT_FOUND");
  const steps = await prisma.automationWorkflowStep.findMany({
    where: { runId, businessId: scope.tenantId },
    orderBy: { sequence: "asc" },
    select: {
      nodeId: true,
      nodeType: true,
      status: true,
      sequence: true,
      attempt: true,
      errorCode: true,
      durationMs: true,
      startedAt: true,
      finishedAt: true,
    },
  });
  return { ok: true as const, data: { run, steps } };
}

export async function listTemplates() {
  return WORKFLOW_TEMPLATES.map((template) => ({
    key: template.key,
    name: template.name,
    description: template.description,
    listensFor: template.listensFor,
    nodeCount: template.definition.nodes.length,
  }));
}

export async function createFromTemplate(params: {
  scope: TenantScope;
  correlationId: string;
  templateKey: string;
  name?: string;
}) {
  const template = workflowTemplateByKey(params.templateKey);
  if (!template) return fail(404, "Template not found.", "NOT_FOUND");
  const name = (params.name ?? template.name).trim();
  const existing = await prisma.automationWorkflow.findFirst({
    where: { businessId: params.scope.tenantId, name },
    select: { id: true },
  });
  if (existing) return fail(409, "A workflow with that name already exists.", "CONFLICT");
  const instantiated = instantiateTemplate(template.key);
  if (!instantiated) return fail(404, "Template not found.", "NOT_FOUND");
  const definition = instantiated.definition;
  const validation = validateWorkflowDefinition(definition);
  if (validation.ok === false) {
    return fail(500, "The template failed validation; this is a platform defect.", "TEMPLATE_INVALID");
  }
  const created = await prisma.automationWorkflow.create({
    data: {
      businessId: params.scope.tenantId,
      name,
      description: template.description,
      definitionJson: JSON.stringify(definition),
      validationJson: JSON.stringify(validation),
      // Templates start disabled: enabling is an explicit owner decision.
      status: "DRAFT",
      isEnabled: false,
      maxSteps: effectiveMaxSteps(definition),
      createdById: params.scope.actorId ?? null,
    },
  });
  // A template starts disabled, so its trigger rows exist but are not eligible yet. Without
  // this, enabling the template later would flip a flag that no dispatcher query consults.
  const projection = await syncTriggers({
    businessId: params.scope.tenantId,
    workflowId: created.id,
    definition,
    enabled: false,
  });
  if (projection.ok === false) {
    // A template is validated before it is stored, so this should be unreachable. If it ever is
    // reached, the template is a platform defect and saying so beats returning a broken workflow.
    return fail(500, projection.message, "TEMPLATE_TRIGGER_NOT_PROJECTABLE");
  }

  return {
    ok: true as const,
    data: { workflow: { ...created, definitionJson: undefined }, requiresEnable: true },
  };
}

export function listCatalogue() {
  return NODE_CATALOGUE.map((entry) => ({
    kind: entry.kind,
    label: entry.label,
    description: entry.description,
    integrationAction: entry.integrationAction,
    mutating: entry.mutating,
  }));
}
