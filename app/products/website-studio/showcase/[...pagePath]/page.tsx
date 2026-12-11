import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { OpenPagePublicSite } from "@/components/studio/openpage/OpenPagePublicSite";
import {
  OPENPAGE_SHOWCASE_BASE_PATH,
  OPENPAGE_SHOWCASE_CONFIG,
  OPENPAGE_SHOWCASE_NOTICE,
} from "@/lib/openpage/showcaseConfig";

type Props = { params: Promise<{ pagePath: string[] }> };

function resolveShowcasePage(segments: string[]) {
  const normalized = `/${segments.filter(Boolean).join("/")}`;
  return (OPENPAGE_SHOWCASE_CONFIG.pages ?? []).find(
    (page) => `/${page.path.split("/").filter(Boolean).join("/")}` === normalized,
  );
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { pagePath } = await params;
  const page = resolveShowcasePage(pagePath);
  if (!page) return { title: "Showcase page not found", robots: { index: false, follow: false } };
  return {
    title: `${page.name} — Website Studio Live Showcase`,
    description: `Illustrative ${page.name} page rendered live by JATA Website Studio (OpenPage engine).`,
    alternates: { canonical: `${OPENPAGE_SHOWCASE_BASE_PATH}${page.path}` },
  };
}

export default async function WebsiteStudioShowcaseSubPage({ params }: Props) {
  const { pagePath } = await params;
  const page = resolveShowcasePage(pagePath);
  if (!page) notFound();
  return (
    <OpenPagePublicSite
      config={OPENPAGE_SHOWCASE_CONFIG}
      pagePath={page.path}
      basePath={OPENPAGE_SHOWCASE_BASE_PATH}
      showcaseNotice={OPENPAGE_SHOWCASE_NOTICE}
    />
  );
}
