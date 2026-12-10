import { formatDate } from "@/lib/dateFormat";
import { formatKES } from "@/lib/format";
import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth";
import { requireMjengoOwner } from "@/lib/mjengo/access";
import { loadWorkforceOverview } from "@/lib/mjengo/workspace";
import PayrollDraftForm from "@/components/mjengo/PayrollDraftForm";
import PayrollRunActions from "@/components/mjengo/PayrollRunActions";

export const dynamic = "force-dynamic";

export default async function MjengoWorkforce({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId: raw } = await params;
  const businessId = String(raw ?? "").trim();
  if (!businessId) notFound();
  const session = await getSession();
  const ownerGate = await requireMjengoOwner(businessId, session);
  const { staff, payroll } = await loadWorkforceOverview(businessId, { includePayroll: ownerGate.ok });

  return (
    <section aria-labelledby="mjengo-workforce-heading">
      <h2 id="mjengo-workforce-heading" className="text-lg font-semibold">Workforce</h2>
      <p className="text-sm text-muted-foreground">
        Staff identity, role and location are stored and enforced by the POS access layer: a
        branch-bound cashier can only write to their own location.
      </p>

      <table className="mt-4 w-full text-sm">
        <caption className="sr-only">Staff</caption>
        <thead><tr className="text-left text-muted-foreground"><th scope="col">Name</th><th scope="col">Role</th><th scope="col">Location</th><th scope="col">Active</th></tr></thead>
        <tbody>
          {staff.map((member: any) => (
            <tr key={member.id} className="border-t">
              <td className="py-1">{member.name}</td>
              <td>{member.roleKey}</td>
              <td>{member.branchId || "All locations"}</td>
              <td>{member.isActive ? "Yes" : "No"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {staff.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">No staff recorded.</p> : null}

      <div className="mt-6 space-y-3">
        <h3 className="font-medium">Payroll drafts</h3>
        {!ownerGate.ok ? (
          <p role="status" className="text-sm text-muted-foreground">
            Payroll records are restricted to the verified business owner.
          </p>
        ) : payroll.available ? (
          <PayrollDraftForm businessId={businessId} staff={staff.filter((member: any) => member.isActive)} />
        ) : (
          <p role="status" className="text-sm text-amber-700">
            Payroll records are temporarily unavailable. Existing payroll history is not assumed to be empty.
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          Tenant-scoped draft payroll records and payslip line snapshots. Gross and deductions are
          owner-entered; statutory rates are not inferred and no bank or provider payout is initiated.
        </p>
        {!ownerGate.ok || !payroll.available ? null : payroll.runs.length === 0 ? (
          <p className="text-sm text-muted-foreground">No payroll drafts recorded.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Payroll draft runs</caption>
              <thead><tr className="text-left text-muted-foreground"><th scope="col">Period</th><th scope="col">Staff</th><th scope="col">Gross (KES)</th><th scope="col">Deductions (KES)</th><th scope="col">Net (KES)</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead>
              <tbody>
                {payroll.runs.map((run: any) => (
                  <tr key={run.id} className="border-t">
                    <td className="py-2">{formatDate(run.periodStart)} – {formatDate(run.periodEnd)}</td>
                    <td>{run.lines.length}</td>
                    <td>{formatKES(Number(run.grossKES))}</td>
                    <td>{formatKES(Number(run.deductionsKES))}</td>
                    <td>{formatKES(Number(run.netKES))}</td>
                    <td>{run.status}</td>
                    <td><PayrollRunActions businessId={businessId} runId={run.id} status={run.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
