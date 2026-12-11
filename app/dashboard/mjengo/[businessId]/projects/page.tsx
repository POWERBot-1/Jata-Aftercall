import { notFound } from "next/navigation";
import MjengoProjectsWorkspace from "@/components/mjengo/MjengoProjectsWorkspace";
import { getSession } from "@/lib/auth";
import { requireMjengoOwner } from "@/lib/mjengo/access";
import { loadMjengoProjects } from "@/lib/mjengo/projects";

export const dynamic = "force-dynamic";

export default async function MjengoProjects({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId: raw } = await params;
  const businessId = String(raw ?? "").trim();
  if (!businessId) notFound();
  const [result, session] = await Promise.all([loadMjengoProjects(businessId), getSession()]);
  const ownerGate = await requireMjengoOwner(businessId, session);
  const canManage = ownerGate.ok;

  return (
    <section aria-labelledby="mjengo-projects-heading" className="space-y-4">
      <div>
        <h2 id="mjengo-projects-heading" className="text-lg font-semibold">Projects &amp; delivery</h2>
        <p className="text-sm text-muted-foreground">
          Set up construction projects, plan tasks, track delivery progress and record material,
          labour, equipment and transport costs. Project budgets are estimates; cost records do not
          initiate payments or statutory remittances.
        </p>
      </div>
      <MjengoProjectsWorkspace
        businessId={businessId}
        projects={result.projects}
        unavailable={!result.available}
        canManage={canManage}
      />
    </section>
  );
}
