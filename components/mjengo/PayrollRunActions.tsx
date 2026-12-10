"use client";

import { useState } from "react";

export default function PayrollRunActions({ businessId, runId, status }: { businessId: string; runId: string; status: string }) {
  const [busy, setBusy] = useState(false);
  const [reference, setReference] = useState("");
  const [message, setMessage] = useState("");

  async function transition(action: "approve" | "attest_payment") {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`/api/mjengo/${encodeURIComponent(businessId)}/payroll/${encodeURIComponent(runId)}/transition`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action,
          confirm: true,
          reason: action === "approve" ? "Business owner reviewed and approved this payroll run." : "Business owner attests that the external transfer was made.",
          ...(action === "attest_payment" ? { payoutReference: reference } : {}),
        }),
      });
      const result = await response.json();
      if (!response.ok) {
        setMessage(result.error ?? "Payroll transition failed.");
        return;
      }
      setMessage(result.notice ?? "Payroll status updated.");
      window.location.reload();
    } catch {
      setMessage("Payroll transition failed. Check the connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (status === "DRAFT") {
    return (
      <div className="space-y-1">
        <button type="button" disabled={busy} onClick={() => transition("approve")} className="rounded-sm border px-2 py-1 text-xs disabled:opacity-50">
          {busy ? "Saving…" : "Approve"}
        </button>
        {message ? <p role="status" className="text-xs">{message}</p> : null}
      </div>
    );
  }
  if (status === "APPROVED") {
    return (
      <div className="min-w-48 space-y-1">
        <input aria-label="External payout reference" value={reference} onChange={(event) => setReference(event.target.value)} placeholder="External transfer reference" className="w-full rounded-sm border px-2 py-1 text-xs" />
        <button type="button" disabled={busy || reference.trim().length < 4} onClick={() => transition("attest_payment")} className="rounded-sm border px-2 py-1 text-xs disabled:opacity-50">
          {busy ? "Saving…" : "Record owner attestation"}
        </button>
        {message ? <p role="status" className="text-xs">{message}</p> : null}
      </div>
    );
  }
  return <span className="text-xs text-muted-foreground">{status === "PAYMENT_ATTESTED" ? "Owner attested; not provider-confirmed" : "No further action"}</span>;
}
