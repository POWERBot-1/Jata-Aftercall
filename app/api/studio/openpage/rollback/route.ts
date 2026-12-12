import { NextResponse } from "next/server";
import prisma from "@/lib/db";
import { getSession } from "@/lib/auth";
import { assertStudioWebsiteAccess } from "@/lib/experience/tenant";
import { getInteractiveEntitlement } from "@/lib/experience/entitlement";
import { assertStudioPublicationAccess, StudioPublicationRefused } from "@/lib/experience/publication-access";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const websiteId = typeof body?.websiteId === "string" ? body.websiteId.trim() : "";
  const targetPublishedVersionRaw = body?.targetVersion ?? body?.targetPublishedVersion;
  const targetDraftVersionRaw = body?.targetDraftVersion;
  const expectedPublishedVersion =
    typeof body?.expectedPublishedVersion === "number" && Number.isSafeInteger(body.expectedPublishedVersion)
      ? body.expectedPublishedVersion
      : null;
  const expectedDraftVersion =
    typeof body?.expectedDraftVersion === "number" && Number.isSafeInteger(body.expectedDraftVersion)
      ? body.expectedDraftVersion
      : null;

  const isPublishedRollback = typeof targetPublishedVersionRaw === "number" && Number.isSafeInteger(targetPublishedVersionRaw) && targetPublishedVersionRaw >= 1;
  const isDraftRestore =
    !isPublishedRollback &&
    typeof targetDraftVersionRaw === "number" &&
    Number.isSafeInteger(targetDraftVersionRaw) &&
    targetDraftVersionRaw >= 1;

  if (!websiteId || (!isPublishedRollback && !isDraftRestore)) {
    return NextResponse.json(
      { error: "websiteId and either targetVersion (published) or targetDraftVersion (draft) >= 1 are required" },
      { status: 400 },
    );
  }

  try {
    if (isDraftRestore) {
      // Restoring an earlier private draft snapshot only updates draftJson (never publishes).
      // Available to authenticated, authorized editors before payment.
      const access = await assertStudioWebsiteAccess(websiteId, session, "edit");
      const targetDraftVersion = targetDraftVersionRaw as number;

      const doc = await prisma.openPageSiteDocument.findUnique({ where: { websiteId: access.websiteId } });
      if (!doc) return NextResponse.json({ error: "Document not found." }, { status: 404 });
      if (expectedDraftVersion !== null && doc.draftVersion !== expectedDraftVersion) {
        return NextResponse.json(
          { error: "Draft changed while restoring.", draftVersion: doc.draftVersion },
          { status: 409 },
        );
      }
      const revision = await prisma.openPageSiteRevision.findUnique({
        where: { websiteId_draftVersion: { websiteId: access.websiteId, draftVersion: targetDraftVersion } },
      });
      if (!revision) {
        return NextResponse.json({ error: `Draft revision v${targetDraftVersion} not found.` }, { status: 404 });
      }

      const nextDraftVersion = doc.draftVersion + 1;
      const result = await prisma.$transaction(async (tx) => {
        const cas = await tx.openPageSiteDocument.updateMany({
          where: { websiteId: access.websiteId, draftVersion: doc.draftVersion },
          data: { draftJson: revision.snapshotJson, draftVersion: nextDraftVersion },
        });
        if (cas.count !== 1) {
          return { status: 409 as const, error: "Concurrent draft update detected." };
        }
        await tx.openPageSiteRevision.create({
          data: {
            websiteId: access.websiteId,
            draftVersion: nextDraftVersion,
            snapshotJson: revision.snapshotJson,
            source: "RESTORE",
            createdById: session.userId,
          },
        });
        return {
          status: 200 as const,
          restoredDraftVersion: targetDraftVersion,
          draftVersion: nextDraftVersion,
          publishedVersion: doc.publishedVersion,
          config: JSON.parse(revision.snapshotJson),
        };
      });

      if (result.status !== 200) {
        return NextResponse.json(result, { status: result.status });
      }
      await logAudit({
        actorId: session.userId,
        action: "OPENPAGE_DRAFT_RESTORED",
        targetType: "STUDIO_WEBSITE",
        targetId: access.websiteId,
        metadata: {
          businessId: access.businessId,
          websiteId: access.websiteId,
          restoredDraftVersion: result.restoredDraftVersion,
          draftVersion: result.draftVersion,
        },
      });
      return NextResponse.json({
        ok: true,
        restored: true,
        mode: "draft",
        websiteId: access.websiteId,
        restoredDraftVersion: result.restoredDraftVersion,
        draftVersion: result.draftVersion,
        publishedVersion: result.publishedVersion,
        config: result.config,
      });
    }

    // Live publication rollback publishes a previous live snapshot — strictly payment-gated.
    const access = await assertStudioPublicationAccess(websiteId, session);
    const [website, entitlement, doc] = await Promise.all([
      prisma.studioWebsite.findUnique({ where: { id: access.websiteId }, select: { id: true, status: true } }),
      getInteractiveEntitlement(access.businessId),
      prisma.openPageSiteDocument.findUnique({ where: { websiteId: access.websiteId } }),
    ]);
    if (!website || !doc) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    if (!entitlement.entitled) {
      return NextResponse.json(
        {
          error: entitlement.reason || "Activate Website Studio to roll back a live publication.",
          code: "website_studio_entitlement_required",
          requires: "PAYMENT",
          upgradeUrl: `/dashboard/subscription?businessId=${encodeURIComponent(access.businessId)}`,
        },
        { status: 403 },
      );
    }
    if (
      (expectedDraftVersion !== null && doc.draftVersion !== expectedDraftVersion) ||
      (expectedPublishedVersion !== null && doc.publishedVersion !== expectedPublishedVersion)
    ) {
      return NextResponse.json(
        {
          error: "Draft or published version changed. Reload before rolling back.",
          code: "openpage_rollback_conflict",
          draftVersion: doc.draftVersion,
          publishedVersion: doc.publishedVersion,
        },
        { status: 409 },
      );
    }

    const targetVersion = targetPublishedVersionRaw as number;
    const target = await prisma.openPageSitePublication.findUnique({
      where: { websiteId_version: { websiteId: access.websiteId, version: targetVersion } },
    });
    if (!target) {
      return NextResponse.json({ error: `Published version v${targetVersion} not found.` }, { status: 404 });
    }

    const nextPublishedVersion = doc.publishedVersion + 1;
    const nextDraftVersion = doc.draftVersion + 1;
    const now = new Date();

    const result = await prisma.$transaction(async (tx) => {
      const cas = await tx.openPageSiteDocument.updateMany({
        where: {
          websiteId: access.websiteId,
          draftVersion: doc.draftVersion,
          publishedVersion: doc.publishedVersion,
        },
        data: {
          draftJson: target.snapshotJson,
          draftVersion: nextDraftVersion,
          publishedJson: target.snapshotJson,
          publishedVersion: nextPublishedVersion,
          publishedAt: now,
          publishedById: session.userId,
        },
      });
      if (cas.count !== 1) {
        return { status: 409 as const, error: "Concurrent change detected during rollback." };
      }

      await tx.openPageSiteRevision.create({
        data: {
          websiteId: access.websiteId,
          draftVersion: nextDraftVersion,
          snapshotJson: target.snapshotJson,
          source: "ROLLBACK",
          createdById: session.userId,
        },
      });
      await tx.openPageSitePublication.create({
        data: {
          websiteId: access.websiteId,
          version: nextPublishedVersion,
          draftVersion: nextDraftVersion,
          snapshotJson: target.snapshotJson,
          note: `Rollback to v${targetVersion}`,
          publishedById: session.userId,
          publishedAt: now,
        },
      });
      if (tx.studioWebsite?.updateMany) {
        await tx.studioWebsite.updateMany({ where: { id: access.websiteId }, data: { status: "PUBLISHED" } });
      }
      return {
        status: 200 as const,
        publishedVersion: nextPublishedVersion,
        draftVersion: nextDraftVersion,
        rolledBackTo: targetVersion,
        config: JSON.parse(target.snapshotJson),
      };
    });

    if (result.status !== 200) {
      return NextResponse.json(result, { status: result.status });
    }
    await logAudit({
      actorId: session.userId,
      action: "OPENPAGE_ROLLED_BACK",
      targetType: "STUDIO_WEBSITE",
      targetId: access.websiteId,
      metadata: {
        businessId: access.businessId,
        websiteId: access.websiteId,
        rolledBackTo: result.rolledBackTo,
        publishedVersion: result.publishedVersion,
      },
    });
    return NextResponse.json({
      ok: true,
      restored: true,
      mode: "published",
      websiteId: access.websiteId,
      publishedVersion: result.publishedVersion,
      draftVersion: result.draftVersion,
      rolledBackTo: result.rolledBackTo,
      config: result.config,
    });
  } catch (error) {
    if (error instanceof StudioPublicationRefused) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    const status = (error as { status?: number })?.status ?? 500;
    const message = error instanceof Error ? error.message : "Failed to roll back website";
    return NextResponse.json({ error: message }, { status });
  }
}
