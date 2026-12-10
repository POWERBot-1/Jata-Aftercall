import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const schema = readFileSync("prisma/schema.prisma", "utf8");
const payrollMigration = readFileSync("prisma/migrations/20261209100000_mjengo_payroll_ledger/migration.sql", "utf8");
const payrollRoute = readFileSync("app/api/mjengo/payroll/route.ts", "utf8");
const refundRoute = readFileSync("app/api/mjengo/[businessId]/payments/[transactionId]/refund/route.ts", "utf8");
const payrollForm = readFileSync("components/mjengo/PayrollDraftForm.tsx", "utf8");
const payrollTransition = readFileSync("app/api/mjengo/[businessId]/payroll/[runId]/transition/route.ts", "utf8");
const workforceLoader = readFileSync("lib/mjengo/workspace.ts", "utf8");
const workforcePage = readFileSync("app/dashboard/mjengo/[businessId]/workforce/page.tsx", "utf8");
const mjengoAccess = readFileSync("lib/mjengo/access.ts", "utf8");
const payrollEventsMigration = readFileSync("prisma/migrations/20261209110000_mjengo_payroll_transitions/migration.sql", "utf8");

describe("MJENGO financial workflow boundaries", () => {
  it("stores payroll runs and staff snapshots under the owning business", () => {
    expect(schema).toContain("model MjengoPayrollRun {");
    expect(schema).toContain("model MjengoPayrollLine {");
    expect(schema).toContain("staff             PosStaff @relation(fields: [staffId, businessId], references: [id, businessId], onDelete: Restrict)");
    expect(schema).toContain("mjengoPayrollRuns       MjengoPayrollRun[]");
    expect(schema).toContain("@@unique([businessId, idempotencyKey])");
    expect(schema).toContain("@@unique([runId, staffId])");
    expect(schema).toContain("model MjengoPayrollEvent {");
    expect(schema).toContain("paymentAttestedById String?");
    expect(payrollMigration).toContain("MjengoPayrollRun_amounts_check");
    expect(payrollMigration).toContain("MjengoPayrollLine_amounts_check");
    expect(payrollMigration).toContain("MjengoPayrollLine_staffId_businessId_fkey");
    expect(payrollMigration).toContain('REFERENCES "Business"("id")');
    expect(payrollEventsMigration).toContain("BEFORE UPDATE OR DELETE");
  });

  it("requires verified owner access and same-business active staff before creating payroll drafts", () => {
    expect(payrollRoute).toContain("requireMjengoOwner(businessId, session)");
    expect(payrollRoute).toContain("verifyMjengoOrigin(req)");
    expect(payrollRoute).toContain("businessId, isActive: true");
    expect(payrollRoute).toContain("staff.length !== requested.length");
    expect(payrollRoute).toContain("business: { connect: { id: businessId } }");
    expect(payrollRoute).toContain("staff: { connect: { id_businessId: { id: line.staffId, businessId } } }");
    expect(payrollRoute).toContain("idempotencyKey");
    expect(payrollRoute).toContain('status: "DRAFT"');
    expect(payrollRoute).toContain("No payment or statutory remittance was initiated.");
    expect(payrollTransition).toContain("requireMjengoOwner");
    expect(payrollTransition).toContain("confirmHighRiskAction");
    expect(payrollTransition).toContain("PAYMENT_ATTESTED");
    expect(payrollTransition).toContain("PAYMENT_OWNER_ATTESTED");
    expect(payrollTransition).toContain("not bank or provider confirmation");
  });

  it("requires verified business ownership for payroll and refunds", () => {
    expect(mjengoAccess).toContain("export async function requireMjengoOwner");
    expect(mjengoAccess).toContain("ownerId: gate.session.userId");
    expect(payrollRoute.match(/requireMjengoOwner\(businessId, session\)/g)).toHaveLength(2);
    expect(payrollRoute).not.toContain("requireMjengoAccess");
    expect(payrollTransition).toContain("requireMjengoOwner");
    expect(refundRoute).toContain("requireMjengoOwner");
  });

  it("uses the existing reserved-refund provider lifecycle with explicit owner confirmation", () => {
    expect(refundRoute).toContain("requireMjengoOwner");
    expect(refundRoute).toContain("confirmHighRiskAction");
    expect(refundRoute).toContain("requestRefund");
    expect(refundRoute).toContain("refundSummary");
    expect(refundRoute).not.toContain("payment.update");
  });

  it("does not report a failed payroll read as an empty payroll history", () => {
    expect(workforceLoader).toContain("payroll: { available: includePayroll && Array.isArray(payrollRuns)");
    expect(workforcePage).toContain("requireMjengoOwner");
    expect(workforcePage).toContain("includePayroll: ownerGate.ok");
    expect(workforcePage).toContain("Payroll records are restricted to the verified business owner");
    expect(workforceLoader).toContain("const payrollRuns = includePayroll ? await safe(");
    expect(workforcePage).toContain("Payroll records are temporarily unavailable");
    expect(workforcePage).toContain("Existing payroll history is not assumed to be empty");
    expect(workforcePage).toContain("!payroll.available ? null");
  });

  it("does not invent statutory deductions or payout confirmation", () => {
    expect(payrollForm).toContain("owner-entered");
    expect(payrollForm).toContain("does not calculate PAYE");
    expect(payrollForm).toContain("No payout or statutory remittance was initiated.");
    expect(payrollForm).not.toContain("PAYE_RATE");
    expect(payrollForm).not.toContain("NSSF_RATE");
  });
});
