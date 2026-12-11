import { notFound } from "next/navigation";
import MjengoProjectsWorkspace from "@/components/mjengo/MjengoProjectsWorkspace";
import { getSession } from "@/lib/auth";
import { requireMjengoOwner } from "@/lib/mjengo/access";
import { assertBusinessRole } from "@/lib/tenant";
import { loadMjengoProjects } from "@/lib/mjengo/projects";

export const dynamic = "force-dynamic";

export default async function MjengoProjects({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId: raw } = await params;
  const businessId = String(raw ?? "").trim();
  if (!businessId) notFound();
  const session = await getSession();
  const [ownerGate, financeGate] = await Promise.all([
    requireMjengoOwner(businessId, session),
    session
      ? assertBusinessRole({ userId: session.userId, businessId, userRole: session.role, action: "manage_billing" })
      : Promise.resolve({ allowed: false, role: null }),
  ]);
  const canManage = ownerGate.ok;
  const canViewFinancials = financeGate.allowed;
  const result = await loadMjengoProjects(businessId, { includeFinancials: canViewFinancials });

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
        canViewFinancials={canViewFinancials}
      />
    </section>
  );
}
