import { NextResponse } from "next/server";
import prisma from "@/lib/db";
import { getSession } from "@/lib/auth";
import { guardTenantMutation } from "@/lib/tenant";
import { validateExperienceJson } from "@/lib/experience/schema";
import { validateEnquiryInput, saveProfessionalEnquiry, listProfessionalEnquiries, EnquiryReplayConflict, usesServiceEnquiries } from "@/lib/experience/enquiries";
import { recordEvent, hashSession, hashIp } from "@/lib/analytics";
import { rateLimit, trustedClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
const noStore = { "cache-control": "private, no-store" };
function reply(body: unknown, status: number) { return NextResponse.json(body, { status, headers: noStore }); }

/** Public request-only intake. The stored slug/service/published document determines the tenant. */
export async function POST(req: Request) {
  const limit = rateLimit(req, { key: "storefront-enquiry", max: 20, windowMs: 60_000 });
  if (!limit.allowed) return reply({ error: "Too many requests. Please wait a minute before trying again." }, 429);
  const ip = trustedClientIp(req.headers) ?? "unknown";
  const origin = req.headers.get("origin");
  if (origin) {
    // Same-website CSRF check by host (host:port). Never compare serialized origins:
    // a server bound to 0.0.0.0 and a browser on localhost are the same website, while
    // foreign sites, sandboxed "null" origins and malformed values must refuse.
    // Reconciled from PR #41 (4e8099d): allowlist the forwarded protocol, require a
    // well-formed Host header, and only accept http(s) origin schemes. Protocol binding
    // itself stays host-based on purpose — a TLS-terminating proxy without x-forwarded-proto
    // must not turn a same-site request into a false 403.
    const forwardedProto = req.headers.get("x-forwarded-proto");
    const hostHeader = req.headers.get("host");
    if ((forwardedProto && !["http", "https"].includes(forwardedProto)) || (hostHeader && !/^[a-zA-Z0-9.:[\]-]+$/.test(hostHeader))) {
      console.warn("Enquiry origin refused: malformed host or forwarded protocol");
      return reply({ error: "Send your enquiry from this business's website." }, 403);
    }
    const requestHost = (hostHeader || new URL(req.url).host).toLowerCase();
    let originHost = ""; let originProtocol = "";
    try { const parsed = new URL(origin); originHost = parsed.host.toLowerCase(); originProtocol = parsed.protocol; } catch { originHost = ""; }
    if (!originHost || !["http:", "https:"].includes(originProtocol) || originHost !== requestHost) {
      console.warn(`Enquiry origin refused: origin-host=${originHost || "invalid"} request-host=${requestHost}`);
      return reply({ error: "Send your enquiry from this business's website." }, 403);
    }
  }
  if (!req.headers.get("content-type")?.startsWith("application/json")) return reply({ error: "We couldn't read that request." }, 400);
  let raw: unknown;
  try {
    if (Number(req.headers.get("content-length") || 0) > 4096) return reply({ error: "Keep the enquiry within the form limits." }, 413);
    const text = await req.text(); if (Buffer.byteLength(text, "utf8") > 4096) return reply({ error: "Keep the enquiry within the form limits." }, 413);
    raw = JSON.parse(text);
  } catch { return reply({ error: "We couldn't read that request. Your details have not been saved." }, 400); }
  const parsed = validateEnquiryInput(raw);
  if (parsed.kind === "error") return reply({ error: parsed.error }, 400);
  // Never acknowledge an offline/in-memory fallback as a durable customer request.
  if (!process.env.DATABASE_URL) return reply({ error: "We couldn't save your enquiry. Please retry or contact the business directly." }, 503);
  const { input } = parsed;
  try {
    const business = await prisma.business.findUnique({ where: { slug: input.slug }, select: { id: true, isPublished: true, status: true, category: true } });
    if (!business || !business.isPublished || business.status === "SUSPENDED") return reply({ error: "This business is not accepting enquiries right now." }, 404);
    // Support both canonical published OpenPage StudioWebsite sites and published legacy BusinessExperience sites.
    const [studioSite, experience] = await Promise.all([
      prisma.studioWebsite?.findFirst
        ? prisma.studioWebsite
            .findFirst({
              where: { businessId: business.id, isDefault: true, status: "PUBLISHED" },
              select: { status: true, openPageDocument: { select: { publishedVersion: true } } },
            })
            .catch(() => null)
        : Promise.resolve(null),
      prisma.businessExperience.findUnique({ where: { businessId: business.id }, select: { status: true, publishedJson: true, categoryKey: true } }),
    ]);
    const hasPublishedOpenPage =
      studioSite?.status === "PUBLISHED" && (studioSite.openPageDocument?.publishedVersion ?? 0) > 0;
    const hasPublishedLegacy = Boolean(experience && experience.status === "PUBLISHED");
    if (!hasPublishedOpenPage && !hasPublishedLegacy) {
      return reply({ error: "This business is not accepting enquiries right now." }, 404);
    }
    if (!hasPublishedOpenPage && experience) {
      const validated = validateExperienceJson(experience.publishedJson || "", experience.categoryKey);
      if (!validated.ok || !usesServiceEnquiries(validated.document.categoryKey)) {
        return reply({ error: "This business is not accepting enquiries right now." }, 404);
      }
    }
    const service = await prisma.service.findFirst({ where: { id: input.serviceId, businessId: business.id, isActive: true }, select: { id: true, title: true } });
    if (!service) return reply({ error: "Choose an available service from this business." }, 404);
    const saved = await saveProfessionalEnquiry({ businessId: business.id, service, input });
    if (!saved.idempotent) {
      // Analytics contain no contact fields. A failed measurement cannot undo the already durable request.
      await recordEvent({ businessId: business.id, eventType: "ENQUIRY_SUBMITTED", subjectId: service.id, ip,
        userAgent: req.headers.get("user-agent"), sessionHash: hashSession({ ip, userAgent: req.headers.get("user-agent") }) })
        .catch(() => console.warn("Enquiry measurement unavailable"));
    }
    return reply({ received: true, idempotent: saved.idempotent, enquiry: { id: saved.record.id, serviceName: saved.record.serviceName, status: "RECEIVED" },
      message: "Enquiry received. The business will reply directly. No appointment or payment has been confirmed." }, saved.idempotent ? 200 : 201);
  } catch (error) {
    if (error instanceof EnquiryReplayConflict) return reply({ error: error.message }, 409);
    console.error("Professional enquiry persistence unavailable");
    return reply({ error: "We couldn't save your enquiry. Please retry with the same details or contact the business directly." }, 503);
  }
}

/** Owner-only ledger read; no public receipt lookup or customer contact leakage. */
export async function GET(req: Request) {
  const session = await getSession();
  const businessId = new URL(req.url).searchParams.get("businessId")?.trim() || "";
  const guard = await guardTenantMutation(session, businessId, "read");
  if (!guard.ok) return reply({ error: guard.error }, guard.status);
  if (!process.env.DATABASE_URL) return reply({ error: "Enquiries are temporarily unavailable." }, 503);
  try { return reply({ enquiries: await listProfessionalEnquiries(businessId) }, 200); }
  catch { return reply({ error: "We couldn't load your enquiries. Please try again." }, 503); }
}
