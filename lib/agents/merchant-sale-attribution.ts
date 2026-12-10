import { randomUUID } from "node:crypto";
import { referralTokenHash } from "@/lib/agents/referral-registration";
import type { Prisma } from "@prisma/client";

/**
 * Records one consented agent-to-merchant attribution inside the caller's transaction.
 * The business owner is authenticated by the API caller; this function independently checks
 * ownership, active agent status, link validity, self-referral and first-attribution uniqueness.
 * It never creates or authorizes a commission.
 */
export async function recordMerchantSaleAttribution(
  tx: Prisma.TransactionClient,
  args: { input: unknown; businessId: string; merchantUserId: string },
): Promise<boolean> {
  if (process.env.AGENT_MERCHANT_ATTRIBUTION_ENABLED !== "true") return false;
  if (!args || typeof args.businessId !== "string" || !args.businessId.trim() ||
      typeof args.merchantUserId !== "string" || !args.merchantUserId.trim() ||
      !args.input || typeof args.input !== "object" || Array.isArray(args.input)) return false;
  const body = args.input as Record<string, unknown>;
  if (body.referralConsent !== true) return false;
  const tokenHash = referralTokenHash(body.referralCode);
  if (!tokenHash) return false;

  const link = await tx.agentReferralLink.findUnique({
    where: { tokenHash },
    select: { id: true, referrerApplicationId: true },
  });
  if (!link) return false;

  // Keep the lock order consistent with registration attribution: application, link, then business.
  const agents = await tx.$queryRaw<Array<{ id: string; userId: string }>>`
    SELECT "id", "userId" FROM "AgentApplication"
    WHERE "id" = ${link.referrerApplicationId}
      AND "status" = 'PENDING' AND "agentStatus" = 'ACTIVE'
    FOR UPDATE`;
  if (agents.length !== 1 || agents[0].userId === args.merchantUserId) return false;

  const validLinks = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "AgentReferralLink"
    WHERE "id" = ${link.id} AND "referrerApplicationId" = ${agents[0].id}
      AND "tokenHash" = ${tokenHash} AND "revokedAt" IS NULL
      AND "expiresAt" > clock_timestamp()
    FOR UPDATE`;
  if (validLinks.length !== 1) return false;

  const businesses = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Business"
    WHERE "id" = ${args.businessId} AND "ownerId" = ${args.merchantUserId}
    FOR UPDATE`;
  if (businesses.length !== 1) return false;

  const now = new Date();
  await tx.agentMerchantSaleAttribution.create({
    data: {
      id: `amsa_${randomUUID()}`,
      agentApplicationId: agents[0].id,
      businessId: businesses[0].id,
      linkId: validLinks[0].id,
      consentedAt: now,
      validFrom: now,
      source: "MERCHANT_SIGNUP",
    },
  });
  await tx.auditEvent.create({
    data: {
      actorId: args.merchantUserId,
      action: "AGENT_MERCHANT_SALE_ATTRIBUTION_RECORDED",
      targetType: "BUSINESS",
      targetId: businesses[0].id,
      metadata: JSON.stringify({ agentApplicationId: agents[0].id, linkId: validLinks[0].id }),
    },
  });
  return true;
}
