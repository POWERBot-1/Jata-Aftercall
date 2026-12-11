import Link from "next/link";
import { loadErpWorkspace } from "@/lib/erp/workspace";
import { Badge, EmptyState, Notice, PageHead, humanise } from "@/components/erp/ErpBits";
import { listWorkflows, scopeForSession } from "@/lib/automation/service";
import { describeWorkflowReadiness } from "@/lib/automation/triggerProjection";
import { getSession } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";

export const dynamic = "force-dynamic";

/**
 * Workflow list — the owner's entry point into the automation engine.
 *
 * This page reads through the same `scopeForSession` guard the API uses, so a member who may not
 * see the engine's workflows is told so here rather than being shown an empty list that looks
 * like "you have none". An empty list and "you may not look" are different facts.
 */
export default async function WorkflowsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const workspace = await loadErpWorkspace(businessId);
  const base = workspace.basePath;
  // `loadErpWorkspace` has already required a signed-in session and workspace access, so the
  // session is present here; the null check keeps the types honest rather than asserting.
  const session = await getSession();
  if (!session) return <Notice tone="warn">Please sign in to open your workspace.</Notice>;

  const scoped = await scopeForSession({
    session,
    businessId,
    operation: "automation.workflows.list",
    action: "automation.read",
    permission: "read",
  });
  if (scoped.ok === false) {
    return (
      <>
        <PageHead title="Workflows" description="Automations that run when something happens in your business." />
        <Notice tone="warn">{scoped.error}</Notice>
      </>
    );
  }

  const workflows = await listWorkflows(scoped.data.scope);
  const active = workflows.filter((workflow) => workflow.isEnabled).length;

  return (
    <>
      <PageHead
        title="Workflows"
        description="When this happens, do that. Every run is recorded, and a disabled workflow never runs."
        actions={
          <Link className="erp-btn" href={`${base}/workflows/new`}>
            New workflow
          </Link>
        }
      />

      <div className="erp-kpis">
        <Badge tone="lime">{active} running</Badge>
        <Badge tone="neutral">{workflows.length} total</Badge>
      </div>

      {workflows.length === 0 ? (
        <EmptyState glyph="⚡" title="No workflows yet" action={{ href: `${base}/workflows/new`, label: "Build your first workflow" }}>
          Start from a blank workflow and add the steps you want. Nothing runs until you turn it on.
        </EmptyState>
      ) : (
        <div className="erp-card">
          <table className="erp-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Trigger</th>
                <th>Steps</th>
                <th>State</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {workflows.map((workflow) => (
                <tr key={workflow.id}>
                  <td>
                    <Link href={`${base}/workflows/${workflow.id}`}>{workflow.name}</Link>
                    {workflow.description ? <div className="erp-muted">{workflow.description}</div> : null}
                  </td>
                  <td>{workflow.summary?.triggerKind ? humanise(workflow.summary.triggerKind) : "—"}</td>
                  <td>{workflow.summary?.nodeCount ?? 0}</td>
                  <td>
                    <Badge tone={describeWorkflowReadiness(workflow).tone}>{describeWorkflowReadiness(workflow).label}</Badge>
                  </td>
                  <td>{formatDateTime(workflow.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
