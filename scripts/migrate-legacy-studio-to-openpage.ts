/**
 * Idempotent, non-destructive migration script: Legacy Website Studio (`BusinessExperience`
 * and `StudioWebsiteContent`) -> canonical `OpenPageSiteDocument`.
 *
 * Usage:
 *   npx tsx scripts/migrate-legacy-studio-to-openpage.ts --dry-run
 *   npx tsx scripts/migrate-legacy-studio-to-openpage.ts --execute
 *
 * Never deletes or mutates legacy BusinessExperience, StudioWebsiteContent, MediaAsset,
 * Product, Service, Booking, Order, Payment, or Subscription rows.
 */
import prisma from "@/lib/db";
import { ensureMigratedOpenPageDocument } from "@/lib/openpage/migrate-legacy";
import { createHash } from "node:crypto";

function hash(value: string): string {
  return createHash("md5").update(value).digest("hex");
}

async function ensureWebsiteForBusiness(businessId: string, ownerId: string, name: string) {
  const existing = await prisma.studioWebsite.findFirst({
    where: { businessId, isDefault: true },
    select: { id: true },
  });
  if (existing) return existing.id;

  const existingLink = await prisma.studioWorkspaceBusiness.findUnique({
    where: { businessId },
    select: { workspaceId: true },
  });
  const workspaceId = existingLink?.workspaceId ?? `ws_${hash(businessId)}`;
  if (!existingLink) {
    await prisma.studioWorkspace.upsert({
      where: { id: workspaceId },
      create: { id: workspaceId, name: `${name} Workspace`, ownerUserId: ownerId, status: "ACTIVE" },
      update: {},
    });
    await prisma.studioWorkspaceBusiness.upsert({
      where: { businessId },
      create: { id: `wsb_${hash(businessId)}`, workspaceId, businessId },
      update: {},
    });
  }
  const site = await prisma.studioWebsite.upsert({
    where: { businessId_slug: { businessId, slug: "default" } },
    create: {
      id: `site_${hash(businessId)}`,
      workspaceId,
      businessId,
      slug: "default",
      name: `${name} Website`,
      status: "DRAFT",
      isDefault: true,
    },
    update: {},
    select: { id: true },
  });
  return site.id;
}

async function main() {
  const execute = process.argv.includes("--execute");
  const dryRun = !execute;

  const legacyRows = await prisma.businessExperience.findMany({
    select: {
      businessId: true,
      status: true,
      draftVersion: true,
      publishedVersion: true,
      business: { select: { id: true, name: true, slug: true, ownerId: true } },
    },
  });

  const summary = {
    mode: dryRun ? "dry-run" : "execute",
    totalLegacyExperiences: legacyRows.length,
    alreadyMigrated: 0,
    migrated: 0,
    skipped: 0,
    details: [] as Array<Record<string, unknown>>,
  };

  for (const row of legacyRows) {
    const existingSite = await prisma.studioWebsite.findFirst({
      where: { businessId: row.businessId, isDefault: true },
      select: { id: true, openPageDocument: { select: { id: true, draftVersion: true, publishedVersion: true } } },
    });

    if (existingSite?.openPageDocument) {
      summary.alreadyMigrated += 1;
      summary.details.push({
        businessId: row.businessId,
        slug: row.business.slug,
        action: "already_migrated",
        websiteId: existingSite.id,
      });
      continue;
    }

    if (dryRun) {
      summary.migrated += 1;
      summary.details.push({
        businessId: row.businessId,
        slug: row.business.slug,
        legacyStatus: row.status,
        action: "would_migrate",
      });
      continue;
    }

    const websiteId = existingSite?.id ?? (await ensureWebsiteForBusiness(row.businessId, row.business.ownerId, row.business.name));
    const result = await ensureMigratedOpenPageDocument(websiteId, row.businessId, row.business.ownerId);
    if (result.migrated) {
      summary.migrated += 1;
      summary.details.push({
        businessId: row.businessId,
        slug: row.business.slug,
        websiteId,
        action: "migrated",
        draftVersion: result.document?.draftVersion ?? 0,
        publishedVersion: result.document?.publishedVersion ?? 0,
      });
    } else {
      summary.skipped += 1;
      summary.details.push({
        businessId: row.businessId,
        slug: row.business.slug,
        websiteId,
        action: "skipped",
      });
    }
  }

  console.log(JSON.stringify(summary, null, 2));
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
