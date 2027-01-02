/**
 * MJENGO OS workspace shell.
 *
 * The gate runs once, here, for every child route: a child page cannot render without an
 * authenticated session, tenant access and a live MJENGO OS entitlement. That is deliberate —
 * `requireMjengoAccess` is the only place that decides, and the shell does not trust a query
 * string, a cookie flag or a client-supplied business id.
 */
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth";
import { requireMjengoAccess } from "@/lib/mjengo/access";
import { MJENGO_MODULES, mjengoPath } from "@/lib/mjengo/navigation";
import { mjengoSafeText } from "@/lib/mjengo/sanitize";
import { formatKES } from "@/lib/format";
import { getMjengoOsPlan } from "@/lib/pricing";
import { mjengoCheckoutRefusal } from "@/lib/mjengo/settlement";
import prisma from "@/lib/db";
import { MjengoPlanContents } from "@/components/MjengoPlanContents";

export const dynamic = "force-dynamic";

export default async function MjengoLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ businessId: string }>;
}) {
  const { businessId: rawBusinessId } = await params;
  const businessId = String(rawBusinessId ?? "").trim();
  if (!businessId) notFound();

  const session = await getSession();
  const gate = await requireMjengoAccess(businessId, session);

  if (!gate.ok) {
    // A 402 is an authenticated, tenant-authorized business without a paid MJENGO entitlement.
    // Resolve the real stored plan here: the previous link pointed back into this gated layout,
    // making the purchase/settings screen unreachable for precisely the owners who needed it.
    // `entitlement` is only present once sign-in and tenant access have passed. A business that
    // never subscribed is refused with 403, not 402, so the offer follows the entitlement's next
    // action; a paid-but-activating or suspended workspace is never offered a second payment.
    const entitlement = "entitlement" in gate ? gate.entitlement : undefined;
    const canBuy = Boolean(entitlement && entitlement.nextAction !== "none");
    const checkoutPlan = canBuy ? await getMjengoOsPlan().catch(() => null) : null;
    const checkoutRefusal = canBuy ? mjengoCheckoutRefusal(checkoutPlan) : null;
    const message =
      entitlement?.status === "NONE" ? "MJENGO OS is not active for this business yet." : gate.error;
    return (
      <main className="mx-auto max-w-3xl p-8">
        <h1 className="text-2xl font-bold">MJENGO OS</h1>
        <p className="mt-2">{message}</p>
        {checkoutPlan && !checkoutRefusal ? (
          <Link
            className="mt-4 inline-block rounded-sm bg-black px-4 py-2 text-white"
            href={`/checkout?businessId=${encodeURIComponent(businessId)}&planId=${encodeURIComponent(checkoutPlan.id)}`}
          >
            Add MJENGO OS — {formatKES(Number(checkoutPlan.priceKES))} / {checkoutPlan.durationDays} days
          </Link>
        ) : null}
        {checkoutRefusal ? (
          <p className="mt-3 text-sm text-muted-foreground">{checkoutRefusal}</p>
        ) : null}
        <p className="mt-4 text-sm text-muted-foreground">
          BUSINESS POS (KES 499) and MJENGO OS (KES 2,000) are separate products. Buying one never
          switches the other on, and existing POS access is unchanged.
        </p>
        {entitlement ? (
          <section aria-labelledby="mjengo-contents-heading" className="mt-8">
            <h2 id="mjengo-contents-heading" className="text-lg font-semibold">What the plan includes</h2>
            <MjengoPlanContents />
          </section>
        ) : null}
      </main>
    );
  }

  const business = await prisma.business
    .findUnique({ where: { id: businessId }, select: { name: true, slug: true } })
    .catch(() => null);
  // Branding is operator-editable text: it is escaped here and rendered as text, never as HTML.
  const safeName = mjengoSafeText(business?.name ?? businessId);

  const entitlement = gate.entitlement;
  const modules = MJENGO_MODULES.filter((module) => module.key !== "overview");

  return (
    <div className="mx-auto max-w-6xl p-6">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b pb-4">
        <div>
          <p className="text-xs uppercase tracking-wide text-muted-foreground">MJENGO OS</p>
          <h1 className="text-2xl font-bold tracking-tight">{safeName}</h1>
          <p className="text-sm text-muted-foreground">
            {entitlement.planKey} · {formatKES(entitlement.priceKES)} / 30 days ·{" "}
            {entitlement.status}
            {entitlement.expiresAt ? ` · renews/ends ${new Date(entitlement.expiresAt).toISOString().slice(0, 10)}` : ""}
          </p>
        </div>
        <nav aria-label="MJENGO OS modules" className="flex flex-wrap gap-2">
          <Link className="rounded-sm border px-3 py-1 text-sm" href={mjengoPath(businessId)}>
            Overview
          </Link>
          {modules.map((module) => (
            <Link
              key={module.key}
              className="rounded-sm border px-3 py-1 text-sm"
              href={mjengoPath(businessId, module.path)}
              title={module.description}
            >
              {module.label}
            </Link>
          ))}
        </nav>
      </header>
      <div className="mt-6 space-y-6">{children}</div>
      <footer className="mt-8 border-t pt-4 text-xs text-muted-foreground">
        Ledger entries are append-only; a posted journal is corrected by a reversal, not an edit.
        Money movement only happens after provider verification — this workspace never marks a
        payment paid on its own.
      </footer>
    </div>
  );
}
