"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { CheckCircle2, CreditCard, ExternalLink, Plus, ShieldCheck } from "lucide-react";
import { useConfigStore } from "@/vendor/openpage/src/store/configStore";
import { useEditorStore } from "@/vendor/openpage/src/store/editorStore";
import { useOpenPagePersistence } from "./OpenPagePersistenceContext";

type MerchantPaymentForm = {
  mpesaPaybill: string;
  mpesaAccount: string;
  mpesaTill: string;
  mpesaPochi: string;
  bankName: string;
  bankAccount: string;
  paymentLink: string;
  cashOnDelivery: boolean;
  instructions: string;
};

const EMPTY_FORM: MerchantPaymentForm = {
  mpesaPaybill: "",
  mpesaAccount: "",
  mpesaTill: "",
  mpesaPochi: "",
  bankName: "",
  bankAccount: "",
  paymentLink: "",
  cashOnDelivery: true,
  instructions: "",
};

function parsePublicSummaryToForm(raw: unknown): MerchantPaymentForm {
  if (typeof raw !== "string" || !raw.trim()) return EMPTY_FORM;
  const form: MerchantPaymentForm = { ...EMPTY_FORM, cashOnDelivery: false };
  const parts = raw.split("|").map((p) => p.trim()).filter(Boolean);
  const leftovers: string[] = [];

  for (const part of parts) {
    const paybillMatch = part.match(/^M-Pesa Paybill:\s*([^\s(]+)(?:\s*\(Account:\s*([^)]+)\))?$/i);
    if (paybillMatch) {
      form.mpesaPaybill = paybillMatch[1].trim();
      if (paybillMatch[2]) form.mpesaAccount = paybillMatch[2].trim();
      continue;
    }
    const tillMatch = part.match(/^M-Pesa Buy Goods Till:\s*(.+)$/i);
    if (tillMatch) {
      form.mpesaTill = tillMatch[1].trim();
      continue;
    }
    const pochiMatch = part.match(/^Pochi la Biashara:\s*(.+)$/i);
    if (pochiMatch) {
      form.mpesaPochi = pochiMatch[1].trim();
      continue;
    }
    const bankMatch = part.match(/^Bank:\s*(.+?)\s*\(Acc:\s*([^)]+)\)$/i);
    if (bankMatch) {
      form.bankName = bankMatch[1].trim();
      form.bankAccount = bankMatch[2].trim();
      continue;
    }
    const linkMatch = part.match(/^Payment Link:\s*(.+)$/i);
    if (linkMatch) {
      form.paymentLink = linkMatch[1].trim();
      continue;
    }
    if (/cash on delivery|pay on arrival/i.test(part)) {
      form.cashOnDelivery = true;
      continue;
    }
    if (!/^Payment method:/i.test(part)) {
      leftovers.push(part);
    }
  }
  if (leftovers.length > 0) {
    form.instructions = leftovers.join(" · ");
  }
  return form;
}

function choosePrimaryMethod(form: MerchantPaymentForm): "MPESA_PAYBILL" | "MPESA_TILL" | "MPESA_POCHI" | "BANK" | "PAYMENT_LINK" | "CASH_ON_DELIVERY" {
  if (form.mpesaPaybill.trim()) return "MPESA_PAYBILL";
  if (form.mpesaTill.trim()) return "MPESA_TILL";
  if (form.mpesaPochi.trim()) return "MPESA_POCHI";
  if (form.bankName.trim() && form.bankAccount.trim()) return "BANK";
  if (form.paymentLink.trim()) return "PAYMENT_LINK";
  return "CASH_ON_DELIVERY";
}

export function OpenPagePaymentsPanel() {
  const { businessId } = useOpenPagePersistence();
  const addBlock = useConfigStore((s) => s.addBlock);
  const selectBlock = useEditorStore((s) => s.selectBlock);

  const [form, setForm] = useState<MerchantPaymentForm>(EMPTY_FORM);
  const [summary, setSummary] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedOk, setSavedOk] = useState(false);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/merchant-payment?businessId=${encodeURIComponent(businessId)}`, {
        cache: "no-store",
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data?.config?.publicInfo) {
        const publicInfo = String(data.config.publicInfo);
        setSummary(publicInfo);
        setForm(parsePublicSummaryToForm(publicInfo));
      }
    } catch {
      setError("Could not load customer payment settings right now.");
    } finally {
      setLoading(false);
    }
  }, [businessId]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  async function handleSave(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setSavedOk(false);
    try {
      const instructionParts: string[] = [];
      if (form.cashOnDelivery) instructionParts.push("Cash on Delivery / Pay on Arrival accepted");
      if (form.instructions.trim()) instructionParts.push(form.instructions.trim());

      const publicInfo = {
        method: choosePrimaryMethod(form),
        paybillNumber: form.mpesaPaybill.trim() || null,
        accountNumber: form.mpesaAccount.trim() || null,
        tillNumber: form.mpesaTill.trim() || null,
        pochiNumber: form.mpesaPochi.trim() || null,
        bankName: form.bankName.trim() || null,
        bankAccountNumber: form.bankAccount.trim() || null,
        paymentLink: form.paymentLink.trim() || null,
        instructions: instructionParts.join(" · ") || null,
      };

      const response = await fetch("/api/merchant-payment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ businessId, publicInfo, isActive: true }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(typeof data.error === "string" ? data.error : "Could not save customer payment settings.");
        return;
      }
      const nextSummary = typeof data?.config?.publicInfo === "string" ? data.config.publicInfo : "";
      setSummary(nextSummary);
      setSavedOk(true);
      toast.success("Customer payment settings saved");
    } catch {
      setError("Network error while saving payment settings.");
    } finally {
      setSaving(false);
    }
  }

  function insertPaymentBlockOnPage() {
    const items: Array<{ icon: string; title: string; description: string }> = [];
    if (form.mpesaPaybill.trim()) {
      items.push({
        icon: "Shield",
        title: "M-Pesa Paybill",
        description: `Paybill ${form.mpesaPaybill.trim()}${form.mpesaAccount.trim() ? ` · Account: ${form.mpesaAccount.trim()}` : ""}`,
      });
    }
    if (form.mpesaTill.trim()) {
      items.push({
        icon: "Zap",
        title: "M-Pesa Buy Goods Till",
        description: `Till Number ${form.mpesaTill.trim()} — fast mobile payment in KES.`,
      });
    }
    if (form.mpesaPochi.trim()) {
      items.push({
        icon: "Smartphone",
        title: "Pochi la Biashara",
        description: `Send directly to ${form.mpesaPochi.trim()} via M-Pesa Pochi.`,
      });
    }
    if (form.bankName.trim() && form.bankAccount.trim()) {
      items.push({
        icon: "Globe",
        title: `Bank Transfer (${form.bankName.trim()})`,
        description: `Account ${form.bankAccount.trim()}`,
      });
    }
    if (form.paymentLink.trim()) {
      items.push({
        icon: "Lock",
        title: "Online Card & Mobile Payment",
        description: `Pay securely online via ${form.paymentLink.trim()}`,
      });
    }
    if (form.cashOnDelivery) {
      items.push({
        icon: "Heart",
        title: "Cash on Delivery / Pay on Arrival",
        description: "Confirm your order or booking and settle upon delivery or arrival.",
      });
    }
    if (items.length === 0) {
      items.push({
        icon: "Shield",
        title: "M-Pesa & Direct Payments",
        description: "Add your M-Pesa Paybill, Till, Pochi, or Bank details in the Payments tab to display them here.",
      });
    }

    const id = `block-payments-${Date.now()}`;
    addBlock({
      id,
      type: "features",
      variant: "grid",
      props: {
        title: "How to Pay",
        subtitle: form.instructions.trim() || "Convenient customer payment options in Kenyan Shillings (KES).",
        items,
      },
    });
    selectBlock(id);
    toast.success("Added How to Pay section to this page");
  }

  return (
    <div className="p-3.5 space-y-4 text-text-0">
      <div>
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-text-2">
          Commerce &amp; Customer Payments
        </h3>
        <p className="mt-1 text-[11px] text-text-2 leading-relaxed">
          Configure how <strong className="text-text-0">your customers pay your business</strong> on your website, orders, and booking deposits. Private provider keys are encrypted server-side and never exposed to browsers.
        </p>
      </div>

      {/* Explicit separation: JATA subscription vs Merchant customer payments */}
      <div className="rounded-lg border border-border-default bg-bg-2 p-2.5 space-y-2 text-[11px]">
        <div className="flex items-start gap-2">
          <ShieldCheck size={14} className="text-green shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold text-text-0">Two separate billing relationships</p>
            <ul className="mt-1 space-y-1 text-[10.5px] text-text-2 list-disc pl-3.5">
              <li>
                <strong className="text-text-1">Your JATA AFTERCALL subscription:</strong> paid to JATA on{" "}
                <Link href={`/dashboard/subscription?businessId=${encodeURIComponent(businessId)}`} className="text-green underline">
                  Billing &amp; Plans
                </Link>{" "}
                (Public Business Page KES 149 / 30d or Website Studio KES 999 / 30d).
              </li>
              <li>
                <strong className="text-text-1">Your customers paying YOUR business:</strong> configured below (M-Pesa Paybill/Till/Pochi, Bank Transfer, Payment Link, Cash on Delivery) and via KES Paystack storefront checkout for orders &amp; booking deposits.
              </li>
            </ul>
          </div>
        </div>
      </div>

      {/* Customer Payment Configuration Form */}
      <form onSubmit={handleSave} className="space-y-2.5">
        <div className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-text-3">
          <CreditCard size={12} /> Customer Payment Methods (KES)
        </div>

        {loading ? (
          <p className="text-[11px] text-text-3 py-3">Loading payment settings…</p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-[10.5px] text-text-2">M-Pesa Paybill</label>
                <input
                  type="text"
                  value={form.mpesaPaybill}
                  onChange={(e) => setForm({ ...form, mpesaPaybill: e.target.value })}
                  placeholder="e.g. 400200"
                  className="w-full rounded-sm border border-border-default bg-bg-2 px-2 py-1.5 text-xs text-text-0 outline-hidden focus:border-green"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10.5px] text-text-2">Paybill Account</label>
                <input
                  type="text"
                  value={form.mpesaAccount}
                  onChange={(e) => setForm({ ...form, mpesaAccount: e.target.value })}
                  placeholder="e.g. BUSINESS"
                  className="w-full rounded-sm border border-border-default bg-bg-2 px-2 py-1.5 text-xs text-text-0 outline-hidden focus:border-green"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-[10.5px] text-text-2">M-Pesa Buy Goods Till</label>
                <input
                  type="text"
                  value={form.mpesaTill}
                  onChange={(e) => setForm({ ...form, mpesaTill: e.target.value })}
                  placeholder="e.g. 5123456"
                  className="w-full rounded-sm border border-border-default bg-bg-2 px-2 py-1.5 text-xs text-text-0 outline-hidden focus:border-green"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10.5px] text-text-2">M-Pesa Pochi Phone</label>
                <input
                  type="text"
                  value={form.mpesaPochi}
                  onChange={(e) => setForm({ ...form, mpesaPochi: e.target.value })}
                  placeholder="e.g. 0722 000 000"
                  className="w-full rounded-sm border border-border-default bg-bg-2 px-2 py-1.5 text-xs text-text-0 outline-hidden focus:border-green"
                />
              </div>
            </div>

            <div className="space-y-1.5 rounded-lg border border-border-subtle bg-bg-2/50 p-2">
              <span className="block text-[10px] font-semibold uppercase tracking-wider text-text-3">
                Bank Transfer (optional)
              </span>
              <input
                type="text"
                value={form.bankName}
                onChange={(e) => setForm({ ...form, bankName: e.target.value })}
                placeholder="Bank name (e.g. Equity, KCB, NCBA)"
                className="w-full rounded-sm border border-border-default bg-bg-2 px-2 py-1 text-xs text-text-0 outline-hidden focus:border-green"
              />
              <input
                type="text"
                value={form.bankAccount}
                onChange={(e) => setForm({ ...form, bankAccount: e.target.value })}
                placeholder="Account number"
                className="w-full rounded-sm border border-border-default bg-bg-2 px-2 py-1 text-xs text-text-0 outline-hidden focus:border-green"
              />
            </div>

            <div>
              <label className="mb-1 block text-[10.5px] text-text-2">Online Payment Link (optional HTTPS URL)</label>
              <input
                type="url"
                value={form.paymentLink}
                onChange={(e) => setForm({ ...form, paymentLink: e.target.value })}
                placeholder="https://paystack.shop/..."
                className="w-full rounded-sm border border-border-default bg-bg-2 px-2 py-1.5 text-xs text-text-0 outline-hidden focus:border-green"
              />
            </div>

            <label className="flex items-center gap-2 text-[11px] text-text-1 cursor-pointer">
              <input
                type="checkbox"
                checked={form.cashOnDelivery}
                onChange={(e) => setForm({ ...form, cashOnDelivery: e.target.checked })}
                className="rounded-sm border-border-default accent-green"
              />
              Accept Cash on Delivery / Pay on Arrival
            </label>

            <div>
              <label className="mb-1 block text-[10.5px] text-text-2">Customer Payment Instructions</label>
              <textarea
                rows={2}
                value={form.instructions}
                onChange={(e) => setForm({ ...form, instructions: e.target.value })}
                placeholder="e.g. Send M-Pesa confirmation message on WhatsApp after paying."
                className="w-full rounded-sm border border-border-default bg-bg-2 px-2 py-1.5 text-xs text-text-0 outline-hidden focus:border-green resize-y"
              />
            </div>

            {error ? <p className="text-[11px] text-status-red" role="alert">{error}</p> : null}
            {savedOk ? (
              <p className="flex items-center gap-1.5 text-[11px] text-green" role="status">
                <CheckCircle2 size={12} /> Saved for this business.
              </p>
            ) : null}

            <div className="flex flex-col gap-1.5">
              <button
                type="submit"
                disabled={saving}
                className="w-full rounded-lg bg-green px-3 py-2 text-xs font-semibold text-black hover:bg-green-dim disabled:opacity-50 transition-colors"
              >
                {saving ? "Saving payment settings…" : "Save customer payment settings"}
              </button>
              <button
                type="button"
                onClick={insertPaymentBlockOnPage}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-border-default bg-bg-2 px-3 py-1.5 text-[11px] font-medium text-text-1 hover:border-green hover:text-text-0 transition-colors"
              >
                <Plus size={12} /> Insert payment section on current page
              </button>
            </div>
          </>
        )}
      </form>

      {summary ? (
        <div className="rounded-lg border border-border-subtle bg-bg-2 p-2.5">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-text-3 mb-1">Active Customer Summary</p>
          <p className="text-[11px] text-text-1 whitespace-pre-line leading-relaxed">{summary}</p>
        </div>
      ) : null}

      {/* Authorized provider & commercial workflows transparency */}
      <div className="rounded-lg border border-border-default bg-bg-2 p-2.5 space-y-2 text-[10.5px] text-text-2">
        <p className="font-semibold text-text-1">Supported Commercial &amp; Checkout Capabilities</p>
        <ul className="space-y-1 list-disc pl-3.5 leading-relaxed">
          <li><strong className="text-text-1">Currency:</strong> Kenyan Shillings (KES).</li>
          <li><strong className="text-text-1">Direct M-Pesa / Bank / Payment Link / COD:</strong> Editable above and saved to your tenant record immediately.</li>
          <li><strong className="text-text-1">Online Card &amp; M-Pesa Checkout (Paystack):</strong> Server-verified idempotent order &amp; booking checkout (<code className="text-text-1">/api/storefront/checkout</code>) is built in for catalogue items &amp; booking deposits; live card settlement requires authorized Paystack provider/merchant setup.</li>
          <li><strong className="text-text-1">Airtel Money:</strong> Not yet available (coming soon).</li>
        </ul>
      </div>

      {/* Direct commercial operations links */}
      <div className="space-y-1.5">
        <p className="text-[10px] font-semibold uppercase tracking-wider text-text-3">Catalogue, Bookings &amp; Orders</p>
        <div className="grid grid-cols-1 gap-1.5">
          <Link
            href={`/dashboard/businesses/${businessId}/items`}
            className="flex items-center justify-between rounded-lg border border-border-default bg-bg-2 px-2.5 py-2 text-[11px] font-medium text-text-1 hover:border-border-hover hover:text-text-0"
          >
            <span>Products, Services, Prices &amp; Deposits</span>
            <ExternalLink size={11} />
          </Link>
          <Link
            href={`/dashboard/businesses/${businessId}/orders`}
            className="flex items-center justify-between rounded-lg border border-border-default bg-bg-2 px-2.5 py-2 text-[11px] font-medium text-text-1 hover:border-border-hover hover:text-text-0"
          >
            <span>Customer Orders</span>
            <ExternalLink size={11} />
          </Link>
          <Link
            href={`/dashboard/businesses/${businessId}/bookings`}
            className="flex items-center justify-between rounded-lg border border-border-default bg-bg-2 px-2.5 py-2 text-[11px] font-medium text-text-1 hover:border-border-hover hover:text-text-0"
          >
            <span>Bookings &amp; Reservations</span>
            <ExternalLink size={11} />
          </Link>
          <Link
            href={`/dashboard/businesses/${businessId}/enquiries`}
            className="flex items-center justify-between rounded-lg border border-border-default bg-bg-2 px-2.5 py-2 text-[11px] font-medium text-text-1 hover:border-border-hover hover:text-text-0"
          >
            <span>Customer Enquiries &amp; Leads</span>
            <ExternalLink size={11} />
          </Link>
        </div>
      </div>
    </div>
  );
}
