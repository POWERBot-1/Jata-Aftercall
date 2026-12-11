import { getSession } from "../auth";
import prisma from "../db";
import { assertBusinessOwnership, canAccessBusiness } from "../tenant";
import { getMjengoEntitlement, mjengoFeatureEnabled } from "./entitlement";

export async function requireMjengoAccess(businessId: string, session?: any) {
  if (!businessId) return { ok: false as const, status: 400, error: "Missing business context." };
  if (!mjengoFeatureEnabled()) return { ok: false as const, status: 404, error: "MJENGO OS is not enabled in this deployment." };
  const sess = session ?? (await getSession());
  if (!sess) return { ok: false as const, status: 401, error: "Sign in to continue." };
  const canAccess = await canAccessBusiness(sess.userId, businessId, sess.role);
  if (!canAccess) return { ok: false as const, status: 403, error: "You do not have access to this business." };
  try {
    await assertBusinessOwnership(businessId, sess);
  } catch (e: any) {
    return { ok: false as const, status: e.status ?? 403, error: e.message };
  }
  const ent = await getMjengoEntitlement(businessId);
  if (!ent.entitled) {
    const status = ent.status === "PENDING" ? 402 : ent.status === "EXPIRED" ? 402 : 403;
    return { ok: false as const, status, error: ent.reason, entitlement: ent };
  }
  return { ok: true as const, session: sess, entitlement: ent };
}

/**
 * Sensitive MJENGO financial and operational mutations are owner-controlled. Ordinary business
 * membership (including MANAGER/ADMIN/STAFF/VIEWER) is not sufficient to create or change
 * payroll, refunds, project budgets, project progress or project costs. This intentionally does
 * not trust the session's global role.
 */
export async function requireMjengoOwner(businessId: string, session?: any) {
  const gate = await requireMjengoAccess(businessId, session);
  if (!gate.ok) return gate;
  try {
    const owner = await prisma.business.findFirst({
      where: { id: businessId, ownerId: gate.session.userId },
      select: { id: true },
    });
    if (!owner) {
      return { ok: false as const, status: 403, error: "Only the verified business owner may access MJENGO payroll and refunds." };
    }
    return gate;
  } catch {
    return { ok: false as const, status: 503, error: "Business ownership could not be verified." };
  }
}
