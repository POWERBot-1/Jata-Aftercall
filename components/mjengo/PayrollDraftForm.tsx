"use client";

import { useMemo, useState } from "react";
import { formatKES } from "@/lib/format";

type StaffOption = { id: string; name: string; roleKey: string };
type DraftLine = { staffId: string; grossKES: string; deductionsKES: string };

export default function PayrollDraftForm({ businessId, staff }: { businessId: string; staff: StaffOption[] }) {
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");
  const [lines, setLines] = useState<DraftLine[]>(() => staff.map((member) => ({
    staffId: member.id, grossKES: "", deductionsKES: "0",
  })));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const totalNet = useMemo(() => lines.reduce((sum, line) => {
    const gross = Number(line.grossKES), deductions = Number(line.deductionsKES);
    return sum + (Number.isSafeInteger(gross) && Number.isSafeInteger(deductions) ? Math.max(0, gross - deductions) : 0);
  }, 0), [lines]);

  if (staff.length === 0) return <p className="mt-3 text-sm text-muted-foreground">Add active staff records before preparing payroll.</p>;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/mjengo/payroll", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          businessId,
          periodStart: new Date(periodStart).toISOString(),
          periodEnd: new Date(periodEnd).toISOString(),
          idempotencyKey: `mjengo-payroll:${businessId}:${crypto.randomUUID()}`,
          lines: lines.map((line) => ({
            staffId: line.staffId,
            grossKES: Number(line.grossKES),
            deductionsKES: Number(line.deductionsKES),
          })),
        }),
      });
      const result = await response.json();
      if (!response.ok) {
        setMessage(result.error ?? "Payroll draft could not be saved.");
        return;
      }
      setMessage("Payroll draft saved. No payout or statutory remittance was initiated.");
      window.location.reload();
    } catch {
      setMessage("Payroll draft could not be saved. Check the connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-4 space-y-4 rounded-sm border p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm">Period start
          <input required type="date" value={periodStart} onChange={(event) => setPeriodStart(event.target.value)} className="mt-1 block w-full rounded-sm border px-3 py-2" />
        </label>
        <label className="block text-sm">Period end
          <input required type="date" min={periodStart || undefined} value={periodEnd} onChange={(event) => setPeriodEnd(event.target.value)} className="mt-1 block w-full rounded-sm border px-3 py-2" />
        </label>
      </div>
      <div className="space-y-3">
        {staff.map((member) => {
          const line = lines.find((item) => item.staffId === member.id)!;
          return (
            <div key={member.id} className="grid gap-2 border-t pt-3 sm:grid-cols-[1fr_1fr_1fr]">
              <div className="text-sm font-medium">{member.name}<span className="block text-xs font-normal text-muted-foreground">{member.roleKey}</span></div>
              <label className="text-sm">Gross pay (KES)
                <input required min="0" step="1" inputMode="numeric" type="number" value={line.grossKES} onChange={(event) => setLines((current) => current.map((item) => item.staffId === member.id ? { ...item, grossKES: event.target.value } : item))} className="mt-1 block w-full rounded-sm border px-3 py-2" />
              </label>
              <label className="text-sm">Deductions (KES)
                <input required min="0" step="1" inputMode="numeric" type="number" value={line.deductionsKES} onChange={(event) => setLines((current) => current.map((item) => item.staffId === member.id ? { ...item, deductionsKES: event.target.value } : item))} className="mt-1 block w-full rounded-sm border px-3 py-2" />
              </label>
            </div>
          );
        })}
      </div>
      <p className="text-sm font-medium">Indicative net total: KES {formatKES(totalNet)}</p>
      <p className="text-xs text-muted-foreground">Amounts are owner-entered and must come from verified payroll records. This tool does not calculate PAYE, NSSF, SHIF, housing levy or other statutory obligations.</p>
      <button type="submit" disabled={busy || !periodStart || !periodEnd} className="rounded-sm bg-black px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
        {busy ? "Saving…" : "Save payroll draft"}
      </button>
      {message ? <p role="status" className="text-sm">{message}</p> : null}
    </form>
  );
}
