import type { Metadata } from "next";
import { OpenPagePublicSite } from "@/components/studio/openpage/OpenPagePublicSite";
import {
  OPENPAGE_SHOWCASE_BASE_PATH,
  OPENPAGE_SHOWCASE_CONFIG,
  OPENPAGE_SHOWCASE_NOTICE,
} from "@/lib/openpage/showcaseConfig";

export const metadata: Metadata = {
  title: "Website Studio Live Showcase — JATA AFTERCALL",
  description:
    "Explore a live multi-page illustrative website rendered by JATA AFTERCALL's Website Studio (OpenPage visual block engine).",
  alternates: { canonical: OPENPAGE_SHOWCASE_BASE_PATH },
};

export default function WebsiteStudioShowcasePage() {
  return (
    <OpenPagePublicSite
      config={OPENPAGE_SHOWCASE_CONFIG}
      pagePath="/"
      basePath={OPENPAGE_SHOWCASE_BASE_PATH}
      showcaseNotice={OPENPAGE_SHOWCASE_NOTICE}
    />
  );
}
