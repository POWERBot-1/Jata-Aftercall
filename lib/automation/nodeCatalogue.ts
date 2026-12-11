/**
 * JATA AFTERCALL — Automation Engine node catalogue (pure metadata).
 *
 * Kept separate from lib/automation/nodes.ts so that document validation, the studio UI and
 * the unit suite can describe the catalogue without importing a database client.
 */

import { nonHighRiskToolNames, type AIToolName } from "../ai/toolRegistry";
import type { WorkflowNode } from "./workflow";

export type NodeCatalogueEntry = {
  kind: WorkflowNode["kind"];
  label: string;
  description: string;
  /** Which integration action the engine will authorize before this node runs. */
  integrationAction: string;
  /** Whether the node performs a business write (and therefore needs WRITE authorization). */
  mutating: boolean;
};

export const NODE_CATALOGUE: NodeCatalogueEntry[] = [
  {
    kind: "trigger.event",
    label: "When a JATA event happens",
    description: "Runs when a verified platform event is emitted for this business (e.g. enquiry.created).",
    integrationAction: "automation.execute",
    mutating: false,
  },
  {
    kind: "trigger.manual",
    label: "When the owner runs it",
    description: "Runs on demand from the workflow canvas or the API.",
    integrationAction: "automation.execute",
    mutating: false,
  },
  {
    kind: "trigger.schedule",
    label: "On a schedule",
    description: "Runs every N minutes while the workflow is enabled (minimum 5, maximum 1440).",
    integrationAction: "automation.execute",
    mutating: false,
  },
  {
    kind: "condition.if",
    label: "If / else",
    description: "Branches on a value in the trigger payload or a previous node output.",
    integrationAction: "automation.execute",
    mutating: false,
  },
  {
    kind: "transform.set",
    label: "Set values",
    description: "Builds a payload from expressions. No code execution.",
    integrationAction: "automation.execute",
    mutating: false,
  },
  {
    kind: "action.jata_tool",
    label: "Use a JATA business tool",
    description: "Calls one of the AI Front Desk's authorised business tools with tenant scoping.",
    integrationAction: "frontdesk.tool.read",
    mutating: true,
  },
  {
    kind: "action.notify_owner",
    label: "Notify the owner",
    description: "Creates a durable owner notification through JATA's notification service.",
    integrationAction: "frontdesk.tool.write",
    mutating: true,
  },
  {
    kind: "action.front_desk_task",
    label: "Queue an AI Front Desk task",
    description: "Records a front-desk follow-up task that the AI Front Desk can pick up.",
    integrationAction: "frontdesk.converse",
    mutating: true,
  },
  {
    kind: "action.http_request",
    label: "Call an HTTPS endpoint",
    description: "Outbound HTTPS with a tenant-sealed credential. Response is redacted before it is stored.",
    integrationAction: "events.emit",
    mutating: true,
  },
  {
    kind: "action.wait",
    label: "Wait",
    description: "Pauses the run and resumes it later from the recorded checkpoint (max 300 s).",
    integrationAction: "automation.execute",
    mutating: false,
  },
  {
    kind: "control.stop",
    label: "Stop",
    description: "Ends the run successfully at this point.",
    integrationAction: "automation.execute",
    mutating: false,
  },
];

export function nodeCatalogueEntry(kind: WorkflowNode["kind"]): NodeCatalogueEntry | null {
  return NODE_CATALOGUE.find((entry) => entry.kind === kind) ?? null;
}

/** Tools a workflow may request. High-risk tools are excluded by construction. */
export function automatableToolNames(): AIToolName[] {
  return nonHighRiskToolNames();
}
