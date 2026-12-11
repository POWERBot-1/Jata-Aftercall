"use client";
import { useState, type FormEvent } from "react";

type BusinessOption = { id: string; name: string };

export default function MerchantReferralAttributionForm({ referralCode, businesses }: {
  referralCode: string;
  businesses: BusinessOption[];
}) {
  const [businessId, setBusinessId] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !businessId || !consent) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/agents/merchant-attribution", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ businessId, referralCode, referralConsent: true }),
      });
      const data = await response.json();
      if (!response.ok) setMessage(data.error || "Attribution could not be recorded.");
      else setMessage("Your consented referral attribution has been recorded. This does not guarantee agent eligibility or commission.");
    } catch {
      setMessage("Connection interrupted. Check the business attribution status before retrying.");
    } finally {
      setBusy(false);
    }
  }
  return <form onSubmit={submit} className="mk-prose">
    <label htmlFor="merchant-business">Business page</label>
    <select id="merchant-business" value={businessId} onChange={(event) => setBusinessId(event.target.value)} required>
      <option value="">Choose your business</option>
      {businesses.map((business) => <option key={business.id} value={business.id}>{business.name}</option>)}
    </select>
    <label><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} required /> I consent to JATA AFTERCALL recording that this agent referred my business for programme attribution.</label>
    <button type="submit" className="mk-btn" disabled={busy || !businessId || !consent}>{busy ? "Recording…" : "Confirm referral attribution"}</button>
    {message && <p role="status">{message}</p>}
    <p>Only the authenticated owner of the selected business can submit this request. Attribution is not proof of a subscription sale, eligibility, commission or payout.</p>
  </form>;
}
