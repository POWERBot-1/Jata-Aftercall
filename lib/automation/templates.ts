/**
 * JATA AFTERCALL — native automation workflow templates.
 *
 * These are real, executable workflow documents — not placeholders. Every one of them is
 * validated by `validateWorkflowDefinition` in the test suite and executed end to end
 * against a real PostgreSQL database, so "template" here means "proven runnable", not
 * "example text".
 *
 * Each template only uses nodes whose effects land in JATA's own services, so installing one
 * does not require a provider agreement, a credential or an external account.
 */

import type { WorkflowDefinition, WorkflowNodeKind } from "./workflow";

export type WorkflowTemplate = {
  key: string;
  name: string;
  description: string;
  /** Platforms/events it listens to, for the owner-facing catalogue. */
  listensFor: string;
  definition: WorkflowDefinition;
};

function trigger(id: string, kind: WorkflowNodeKind, parameters: Record<string, unknown>): {
  id: string;
  name: string;
  kind: WorkflowNodeKind;
  parameters: Record<string, unknown>;
} {
  return { id, name: id.replace(/_/g, " "), kind, parameters };
}

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    key: "enquiry_to_owner",
    name: "New enquiry → notify me and draft a follow-up",
    description:
      "When a customer enquiry is recorded on your Business Page, send the owner a notification and queue an AI Front Desk follow-up task.",
    listensFor: "enquiry.created",
    definition: {
      schemaVersion: 1,
      nodes: [
        trigger("on_enquiry", "trigger.event", { eventType: "enquiry.created" }),
        {
          id: "notify_owner",
          name: "Notify the owner",
          kind: "action.notify_owner",
          parameters: {
            title: "New customer enquiry",
            message: "A customer sent an enquiry for {{input.subjectKind}} {{input.subjectId}}. Open the enquiry board to reply.",
            integrationAction: "frontdesk.tool.write",
          },
        },
        {
          id: "queue_followup",
          name: "Queue AI follow-up",
          kind: "action.front_desk_task",
          parameters: {
            task: "follow_up_enquiry",
            detail: "Follow up on enquiry {{input.subjectId}} within 24 hours.",
            integrationAction: "frontdesk.converse",
          },
        },
        { id: "done", name: "Stop", kind: "control.stop", parameters: { reason: "enquiry handled" } },
      ],
      connections: [
        { from: "on_enquiry", output: "main", to: "notify_owner" },
        { from: "notify_owner", output: "main", to: "queue_followup" },
        { from: "queue_followup", output: "main", to: "done" },
      ],
      settings: { maxSteps: 10, retry: { maxAttempts: 2, backoffMs: 5000 } },
    },
  },
  {
    key: "handoff_escalation",
    name: "AI Front Desk handoff → escalate to me",
    description:
      "When the AI Front Desk hands a conversation to a human, notify the owner and stop. The AI never pretends the handoff is complete without this queue.",
    listensFor: "conversation.handoff",
    definition: {
      schemaVersion: 1,
      nodes: [
        trigger("on_handoff", "trigger.event", { eventType: "conversation.handoff" }),
        {
          id: "check_context",
          name: "Was a conversation recorded?",
          kind: "condition.if",
          parameters: { left: "input.subjectId", operator: "exists" },
        },
        {
          id: "notify_human",
          name: "Notify the owner of the handoff",
          kind: "action.notify_owner",
          parameters: {
            title: "A customer needs a human",
            message: "Conversation {{input.subjectId}} was escalated. Reply from the enquiry board.",
            integrationAction: "frontdesk.tool.write",
          },
        },
        { id: "skip", name: "Stop", kind: "control.stop", parameters: { reason: "no conversation id" } },
        { id: "done", name: "Stop", kind: "control.stop", parameters: { reason: "handoff escalated" } },
      ],
      connections: [
        { from: "on_handoff", output: "main", to: "check_context" },
        { from: "check_context", output: "true", to: "notify_human" },
        { from: "check_context", output: "false", to: "skip" },
        { from: "notify_human", output: "main", to: "done" },
      ],
      settings: { maxSteps: 8 },
    },
  },
  {
    key: "website_published_thankyou",
    name: "Website published → log a launch task",
    description:
      "When Website Studio publishes a site version, queue an owner follow-up so a launch is never silent.",
    listensFor: "website.published",
    definition: {
      schemaVersion: 1,
      nodes: [
        trigger("on_publish", "trigger.event", { eventType: "website.published" }),
        {
          id: "queue_launch",
          name: "Queue launch follow-up",
          kind: "action.front_desk_task",
          parameters: {
            task: "website_launch_followup",
            detail: "Website {{input.subjectId}} published version {{input.version}}. Share the link and check the first enquiries.",
            integrationAction: "frontdesk.converse",
          },
        },
        { id: "done", name: "Stop", kind: "control.stop", parameters: { reason: "launch queued" } },
      ],
      connections: [
        { from: "on_publish", output: "main", to: "queue_launch" },
        { from: "queue_launch", output: "main", to: "done" },
      ],
      settings: { maxSteps: 6 },
    },
  },
  {
    key: "order_paid_owner_receipt",
    name: "Order created → owner receipt notification",
    description:
      "When an order is created on the Business Page, notify the owner. Only the fact of the order is announced; amounts stay in the order record.",
    listensFor: "order.created",
    definition: {
      schemaVersion: 1,
      nodes: [
        trigger("on_order", "trigger.event", { eventType: "order.created" }),
        {
          id: "notify_order",
          name: "Notify the owner",
          kind: "action.notify_owner",
          parameters: {
            title: "New order received",
            message: "Order {{input.subjectId}} was created. Verify payment in the POS before fulfilment.",
            integrationAction: "frontdesk.tool.write",
          },
        },
        { id: "done", name: "Stop", kind: "control.stop", parameters: { reason: "order announced" } },
      ],
      connections: [
        { from: "on_order", output: "main", to: "notify_order" },
        { from: "notify_order", output: "main", to: "done" },
      ],
      settings: { maxSteps: 5 },
    },
  },
  {
    key: "daily_health_ping",
    name: "Daily automation health ping",
    description:
      "A scheduled workflow that proves scheduled execution end to end by queueing an owner-visible health task every 24 hours.",
    listensFor: "schedule every 1440 minutes",
    definition: {
      schemaVersion: 1,
      nodes: [
        trigger("on_schedule", "trigger.schedule", { intervalMinutes: 1440 }),
        {
          id: "set_scope",
          name: "Tag the run",
          kind: "transform.set",
          parameters: { values: { check: "automation_health", window: "24h" } },
        },
        {
          id: "queue_health",
          name: "Queue health task",
          kind: "action.front_desk_task",
          parameters: { task: "automation_health_check", detail: "Scheduled health check for {{run.id}}", integrationAction: "frontdesk.converse" },
        },
        { id: "done", name: "Stop", kind: "control.stop", parameters: { reason: "health queued" } },
      ],
      connections: [
        { from: "on_schedule", output: "main", to: "set_scope" },
        { from: "set_scope", output: "main", to: "queue_health" },
        { from: "queue_health", output: "main", to: "done" },
      ],
      settings: { maxSteps: 6 },
    },
  },
];

export function workflowTemplateByKey(key: string): WorkflowTemplate | null {
  return WORKFLOW_TEMPLATES.find((template) => template.key === key) ?? null;
}

/** Deep clone so an installed template can never mutate the catalogue. */
export function instantiateTemplate(key: string): { name: string; definition: WorkflowDefinition; trigger: { kind: string; eventType: string | null; intervalMinutes: number | null } } | null {
  const template = workflowTemplateByKey(key);
  if (!template) return null;
  const definition = JSON.parse(JSON.stringify(template.definition)) as WorkflowDefinition;
  const triggerNode = definition.nodes.find((node) => node.kind.startsWith("trigger."));
  return {
    name: template.name,
    definition,
    trigger: {
      kind: triggerNode?.kind.replace("trigger.", "").toUpperCase() ?? "MANUAL",
      eventType: (triggerNode?.parameters.eventType as string) ?? null,
      intervalMinutes: Number.isInteger(triggerNode?.parameters.intervalMinutes)
        ? Number(triggerNode?.parameters.intervalMinutes)
        : null,
    },
  };
}
