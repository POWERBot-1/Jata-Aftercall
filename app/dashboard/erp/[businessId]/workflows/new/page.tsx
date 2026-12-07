import Link from "next/link";
import { loadErpWorkspace } from "@/lib/erp/workspace";
import { Notice, PageHead } from "@/components/erp/ErpBits";
import { getSession } from "@/lib/auth";
import { scopeForSession, listCatalogue } from "@/lib/automation/service";
import { automatableToolNames } from "@/lib/automation/nodeCatalogue";
import { JATA_EVENT_TYPES } from "@/lib/integration/events";
import WorkflowEditor from "@/components/automation/WorkflowEditor";

export const dynamic = "force-dynamic";

/**
 * New workflow.
 *
 * The authoring surface is gated on `automation.author`, not merely on being able to read: a
 * STAFF member who can see the list must not be handed an editor whose save will be refused.
 * The gate is checked here so the refusal is a sentence, not a 403 after ten minutes of work.
 */
export default async function NewWorkflowPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const workspace = await loadErpWorkspace(businessId);
  const base = workspace.basePath;
  const session = await getSession();
  if (!session) return <Notice tone="warn">Please sign in to open your workspace.</Notice>;

  const scoped = await scopeForSession({
    session,
    businessId,
    operation: "automation.workflows.create",
    action: "automation.author",
    permission: "configure",
  });
  if (scoped.ok === false) {
    return (
      <>
        <PageHead title="New workflow" />
        <Notice tone="warn">{scoped.error}</Notice>
        <Link href={`${base}/workflows`}>Back to workflows</Link>
      </>
    );
  }

  return (
    <>
      <PageHead
        title="New workflow"
        description="Add the steps in order. Nothing runs until you turn it on."
        actions={<Link className="erp-btn" href={`${base}/workflows`}>Back</Link>}
      />
      <WorkflowEditor
        businessId={businessId}
        catalogue={listCatalogue()}
        eventTypes={Object.values(JATA_EVENT_TYPES)}
        toolNames={automatableToolNames()}
      />
    </>
  );
}
