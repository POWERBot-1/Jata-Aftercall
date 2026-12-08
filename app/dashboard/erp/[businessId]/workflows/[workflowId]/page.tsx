import Link from "next/link";
import { notFound } from "next/navigation";
import { loadErpWorkspace } from "@/lib/erp/workspace";
import { Badge, Notice, PageHead } from "@/components/erp/ErpBits";
import { getSession } from "@/lib/auth";
import { getWorkflow, listCatalogue, scopeForSession } from "@/lib/automation/service";
import { automatableToolNames } from "@/lib/automation/nodeCatalogue";
import { JATA_EVENT_TYPES } from "@/lib/integration/events";
import WorkflowEditor, { type EditorDefinition } from "@/components/automation/WorkflowEditor";
import { describeWorkflowReadiness } from "@/lib/automation/triggerProjection";
import { formatDateTime } from "@/lib/format";

export const dynamic = "force-dynamic";

/**
 * One workflow: edit it, test-run it, read what it did.
 *
 * The run history sits on the same page as the editor on purpose. An owner who cannot see their
 * automation's recent runs cannot tell the difference between "it is running fine" and "it has
 * silently never fired", and those two states look identical from a list of workflows.
 */
export default async function WorkflowDetailPage({
  params,
}: {
  params: Promise<{ businessId: string; workflowId: string }>;
}) {
  const { businessId, workflowId } = await params;
  const workspace = await loadErpWorkspace(businessId);
  const base = workspace.basePath;
  const session = await getSession();
  if (!session) return <Notice tone="warn">Please sign in to open your workspace.</Notice>;

  const scoped = await scopeForSession({
    session,
    businessId,
    operation: "automation.workflows.get",
    action: "automation.read",
    permission: "read",
  });
  if (scoped.ok === false) {
    return (
      <>
        <PageHead title="Workflow" />
        <Notice tone="warn">{scoped.error}</Notice>
      </>
    );
  }

  const result = await getWorkflow(scoped.data.scope, workflowId);
  if (result.ok === false) notFound();
  const workflow = result.data;
  // Readiness comes from status, not from isEnabled alone: a workflow whose triggers could not be
  // applied reads "Blocked" here and carries an explanation, rather than claiming to be running.
  const readiness = describeWorkflowReadiness(workflow);

  // Whether this person may edit is decided here, not discovered on save.
  const mayAuthor = await scopeForSession({
    session,
    businessId,
    operation: "automation.workflows.update",
    action: "automation.author",
    permission: "configure",
  });

  const definition = (workflow.definition ?? { schemaVersion: 1, nodes: [], connections: [] }) as EditorDefinition;

  return (
    <>
      <PageHead
        title={workflow.name}
        description={workflow.description ?? undefined}
        actions={<Link className="erp-btn" href={`${base}/workflows`}>All workflows</Link>}
      />

      <div className="erp-kpis">
        <Badge tone={readiness.tone}>{readiness.label}</Badge>
        <Badge tone="neutral">version {workflow.version}</Badge>
        <Badge tone="neutral">max {workflow.maxSteps} steps</Badge>
      </div>

      {readiness.detail ? <Notice tone="warn">{readiness.detail}</Notice> : null}

      {mayAuthor.ok === false ? (
        <Notice tone="warn">You can read this workflow but not change it. {mayAuthor.error}</Notice>
      ) : (
        <WorkflowEditor
          businessId={businessId}
          catalogue={listCatalogue()}
          eventTypes={Object.values(JATA_EVENT_TYPES)}
          toolNames={automatableToolNames()}
          initial={{
            id: workflow.id,
            name: workflow.name,
            description: workflow.description,
            definition,
            isEnabled: workflow.isEnabled,
            version: workflow.version,
          }}
        />
      )}

      <section className="erp-card">
        <h2>Recent runs</h2>
        {workflow.runs.length === 0 ? (
          <p className="erp-muted">
            Nothing has run yet. A workflow with no runs is either waiting for its trigger or
            switched off — check the state above before assuming it is broken.
          </p>
        ) : (
          <table className="erp-table">
            <thead>
              <tr>
                <th>Started</th>
                <th>Status</th>
                <th>Trigger</th>
                <th>Attempt</th>
                <th>Took</th>
                <th>Error</th>
              </tr>
            </thead>
            <tbody>
              {workflow.runs.map((run) => (
                <tr key={run.id}>
                  <td>{formatDateTime(run.startedAt)}</td>
                  <td>
                    <Badge tone={run.status === "SUCCEEDED" ? "good" : run.status === "FAILED" ? "bad" : "neutral"}>
                      {run.status}
                    </Badge>
                  </td>
                  <td>{run.triggerKind}</td>
                  <td>{run.attempt}</td>
                  <td>{run.durationMs === null ? "—" : `${run.durationMs} ms`}</td>
                  <td>{run.errorCode ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
