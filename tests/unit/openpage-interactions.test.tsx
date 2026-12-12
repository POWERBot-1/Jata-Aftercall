// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";

vi.mock("@/lib/db", () => ({ default: {} }));
vi.mock("@/components/storefront/Track", () => ({
  PageViewTracker: () => null,
  TrackableAnchor: ({ href, children, ...rest }: Record<string, unknown>) => (
    <a href={String(href ?? "#")} {...rest}>
      {children as never}
    </a>
  ),
  trackEvent: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
  usePathname: () => "/b/biz-exp",
  useSearchParams: () => new URLSearchParams("preview=draft"),
  useParams: () => ({}),
}));

import { OpenPagePublicSite } from "@/components/studio/openpage/OpenPagePublicSite";
import {
  OPENPAGE_SHOWCASE_BASE_PATH,
  OPENPAGE_SHOWCASE_CONFIG,
  OPENPAGE_SHOWCASE_NOTICE,
} from "@/lib/openpage/showcaseConfig";
import { SiteInteractionProvider, safeHref } from "@/vendor/openpage/src/blocks/SiteInteractionContext";
import { NavbarBlock } from "@/vendor/openpage/src/blocks/navbar/NavbarBlock";
import { HeroBlock } from "@/vendor/openpage/src/blocks/hero/HeroBlock";
import { ContactBlock } from "@/vendor/openpage/src/blocks/contact/ContactBlock";
import { NewsletterBlock } from "@/vendor/openpage/src/blocks/newsletter/NewsletterBlock";
import { BannerBlock } from "@/vendor/openpage/src/blocks/banner/BannerBlock";
import type { SiteConfig } from "@/vendor/openpage/src/blocks/types";
import { validateSiteConfig } from "@/lib/openpage/siteConfig";
import { experienceToSiteConfig } from "@/lib/openpage/adapter";
import { createExperienceDocument, themeOf } from "@/lib/experience/document";
import { getExperienceProfile } from "@/lib/experience/categories";
import { StorefrontShell } from "@/components/storefront/StorefrontShell";
import type { StorefrontData } from "@/lib/experience/storefront";

const SAMPLE_BIZ_DRAFT: SiteConfig = {
  name: "Biz Technical Services",
  theme: { accent: "#2563eb" },
  blocks: [
    {
      id: "sec_nav",
      type: "navbar",
      variant: "default",
      props: {
        logo: "Biz Technical Services",
        links: ["Services", "About", "Testimonials", "Location", "Contact"],
        ctaText: "Request a quote",
      },
    },
    {
      id: "sec_hero",
      type: "hero",
      variant: "centered",
      props: {
        headline: "Biz Technical Services",
        subheadline: "Reliable engineering and electrical repairs in Nairobi.",
        primaryCta: "Request a quote",
      },
    },
    {
      id: "sec_services",
      type: "features",
      variant: "grid",
      props: {
        title: "Our services",
        subtitle: "What we offer",
        items: [{ title: "Electrical Audits", description: "Safety inspections." }],
      },
    },
    {
      id: "sec_about",
      type: "content",
      variant: "default",
      props: {
        title: "About us",
        body: "Licensed Nairobi technicians.",
      },
    },
    {
      id: "sec_testimonials",
      type: "testimonials",
      variant: "cards",
      props: {
        title: "What customers say",
        items: [{ quote: "Prompt service.", name: "Amina Ochieng", role: "Facilities Manager" }],
      },
    },
    {
      id: "sec_location",
      type: "contact",
      variant: "split",
      props: {
        title: "Find us",
        subtitle: "Westlands, Nairobi",
      },
    },
    {
      id: "sec_contact",
      type: "contact",
      variant: "centered",
      props: {
        title: "Get in touch",
        subtitle: "Send an enquiry",
        buttonText: "Send Message",
      },
    },
  ],
};

function mount(element: ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe("OpenPage interactive controls, URL safety, and preview regressions", () => {
  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("rejects unsafe URL schemes and accepts safe relative, anchor, https, mailto, and tel URLs", () => {
    expect(safeHref("javascript:alert(1)")).toBe("");
    expect(safeHref("  JavaScript:void(0) ")).toBe("");
    expect(safeHref("data:text/html,<script>alert(1)</script>")).toBe("");
    expect(safeHref("vbscript:msgbox(1)")).toBe("");
    expect(safeHref("//evil.example.test/phish")).toBe("");

    expect(safeHref("https://jataaftercall.co.ke/pricing")).toBe("https://jataaftercall.co.ke/pricing");
    expect(safeHref("/products/website-studio")).toBe("/products/website-studio");
    expect(safeHref("#showcase-contact")).toBe("#showcase-contact");
    expect(safeHref("mailto:hello@example.test")).toBe("mailto:hello@example.test");
    expect(safeHref("tel:+254700000001")).toBe("tel:+254700000001");
  });

  it("renders Showcase navbar, hero CTAs, pricing CTAs, and footer links as real anchors with cross-page targets", () => {
    const homeHtml = renderToStaticMarkup(
      <OpenPagePublicSite
        config={OPENPAGE_SHOWCASE_CONFIG}
        pagePath="/"
        basePath={OPENPAGE_SHOWCASE_BASE_PATH}
        showcaseNotice={OPENPAGE_SHOWCASE_NOTICE}
      />,
    );

    expect(homeHtml).toContain('data-openpage-nav-link="Home"');
    expect(homeHtml).toContain('data-openpage-nav-link="Menu &amp; Pricing"');
    expect(homeHtml).toContain('href="/products/website-studio/showcase/menu"');
    expect(homeHtml).toContain('href="/products/website-studio/showcase/contact"');
    expect(homeHtml).toContain('data-openpage-hero-primary="true"');
    expect(homeHtml).toContain('data-openpage-hero-secondary="true"');
    expect(homeHtml).toContain('data-openpage-cta-button="true"');
    expect(homeHtml).toContain('href="/products/website-studio"');
    expect(homeHtml).toContain('data-openpage-footer-link="Website Studio"');
    // Must not regress to dead cursor-pointer spans in navbar or footer
    expect(homeHtml).not.toMatch(/<span[^>]*cursor-pointer[^>]*>Menu &amp; Pricing<\/span>/);

    // On /menu, pricing tier CTAs must resolve to the Contact block on /contact (not the CTA block on /menu)
    const menuHtml = renderToStaticMarkup(
      <OpenPagePublicSite
        config={OPENPAGE_SHOWCASE_CONFIG}
        pagePath="/menu"
        basePath={OPENPAGE_SHOWCASE_BASE_PATH}
        showcaseNotice={OPENPAGE_SHOWCASE_NOTICE}
      />,
    );
    expect(menuHtml).toContain('data-openpage-pricing-cta="Event Coffee Bar"');
    expect(menuHtml).toContain('href="/products/website-studio/showcase/contact#showcase-contact"');
  });

  it("resolves single-page saved draft navbar links accurately without hero headline hijacking", () => {
    const html = renderToStaticMarkup(
      <OpenPagePublicSite
        config={SAMPLE_BIZ_DRAFT}
        pagePath="/"
        basePath="/b/biz"
        preview={true}
      />,
    );

    // Hero headline is "Biz Technical Services" — "Services" link MUST target #sec_services, NOT #sec_hero!
    expect(html).toContain('href="#sec_services"');
    expect(html).not.toMatch(/href="#sec_hero"[^>]*data-openpage-nav-link="Services"/);
    expect(html).toContain('href="#sec_about"');
    expect(html).toContain('href="#sec_testimonials"');
    expect(html).toContain('href="#sec_location"');
    expect(html).toContain('href="#sec_contact"');
    // Both navbar CTA and hero primary CTA resolve to the contact section
    expect(html).toMatch(/href="#sec_contact"[^>]*data-openpage-hero-primary="true"/);
  });

  it("toggles mobile navbar drawer open and closed via accessible button", () => {
    const { container, unmount } = mount(
      <SiteInteractionProvider
        mode="public"
        siteMode="showcase"
        config={OPENPAGE_SHOWCASE_CONFIG}
        basePath={OPENPAGE_SHOWCASE_BASE_PATH}
        pagePath="/"
      >
        <NavbarBlock block={OPENPAGE_SHOWCASE_CONFIG.blocks[0]} />
      </SiteInteractionProvider>,
    );

    const toggle = container.querySelector<HTMLButtonElement>('[data-openpage-mobile-toggle="true"]');
    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('[data-openpage-mobile-menu="true"]')).toBeNull();

    act(() => {
      toggle?.click();
    });
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    const menu = container.querySelector('[data-openpage-mobile-menu="true"]');
    expect(menu).not.toBeNull();
    expect(menu?.querySelectorAll("a[href]").length).toBeGreaterThanOrEqual(4);

    act(() => {
      toggle?.click();
    });
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('[data-openpage-mobile-menu="true"]')).toBeNull();

    unmount();
  });

  it("validates ContactBlock and gives honest feedback in showcase, draft preview, and live published modes", async () => {
    const contactBlock = SAMPLE_BIZ_DRAFT.blocks[SAMPLE_BIZ_DRAFT.blocks.length - 1];

    const setInputValue = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      setter?.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    };

    // 1. Draft preview: validates empty submit, then shows non-persisting draft status without calling fetch
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const draftMount = mount(
      <SiteInteractionProvider
        mode="public"
        siteMode="business"
        config={SAMPLE_BIZ_DRAFT}
        basePath="/b/biz"
        pagePath="/"
        preview={true}
        businessSlug="biz"
      >
        <ContactBlock block={contactBlock} />
      </SiteInteractionProvider>,
    );

    const submitEmpty = draftMount.container.querySelector<HTMLButtonElement>('button[type="submit"]');
    act(() => {
      submitEmpty?.click();
    });
    expect(draftMount.container.querySelector('[role="alert"]')?.textContent).toContain("Please enter your name");

    act(() => {
      setInputValue(draftMount.container.querySelector('input[name="name"]')!, "Owner Test");
      setInputValue(draftMount.container.querySelector('input[name="email"]')!, "owner@example.test");
      setInputValue(draftMount.container.querySelector('textarea[name="message"]')!, "Draft test enquiry");
    });
    await act(async () => {
      draftMount.container.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
    });
    expect(draftMount.container.querySelector('[role="status"]')?.textContent).toContain("Draft preview");
    expect(fetchSpy).not.toHaveBeenCalled();
    draftMount.unmount();

    // 2. Live published site: submits to POST /api/public/enquiry and displays returned reference
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ received: true, reference: "ENQ-7788", message: "Enquiry received." }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      ),
    );

    const liveMount = mount(
      <SiteInteractionProvider
        mode="public"
        siteMode="business"
        config={SAMPLE_BIZ_DRAFT}
        basePath="/b/biz"
        pagePath="/"
        preview={false}
        businessSlug="biz"
      >
        <ContactBlock block={contactBlock} />
      </SiteInteractionProvider>,
    );

    act(() => {
      setInputValue(liveMount.container.querySelector('input[name="name"]')!, "Visitor Grace");
      setInputValue(liveMount.container.querySelector('input[name="email"]')!, "grace@example.test");
      setInputValue(liveMount.container.querySelector('textarea[name="message"]')!, "Need an inspection");
    });
    await act(async () => {
      liveMount.container.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe("/api/public/enquiry");
    expect(liveMount.container.querySelector('[role="status"]')?.textContent).toContain("ENQ-7788");
    liveMount.unmount();
  });

  it("renders BannerBlock as a real link and validates NewsletterBlock signup feedback", () => {
    const { container, unmount } = mount(
      <SiteInteractionProvider
        mode="public"
        siteMode="showcase"
        config={OPENPAGE_SHOWCASE_CONFIG}
        basePath={OPENPAGE_SHOWCASE_BASE_PATH}
        pagePath="/"
      >
        <div>
          <BannerBlock
            block={{ id: "ban-1", type: "banner", variant: "bar", props: { text: "New launch!", linkText: "Menu & Pricing", linkUrl: "/menu" } }}
          />
          <NewsletterBlock
            block={{ id: "nl-1", type: "newsletter", variant: "inline", props: { title: "Updates", buttonText: "Subscribe" } }}
          />
        </div>
      </SiteInteractionProvider>,
    );

    const bannerLink = container.querySelector<HTMLAnchorElement>('a[href="/products/website-studio/showcase/menu"]');
    expect(bannerLink).not.toBeNull();
    expect(bannerLink?.textContent).toContain("Menu & Pricing");

    const nlBtn = container.querySelector<HTMLButtonElement>('form button[type="submit"]');
    act(() => {
      nlBtn?.click();
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("valid email");

    const emailInput = container.querySelector<HTMLInputElement>('input[type="email"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setter?.call(emailInput, "reader@example.test");
      emailInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      nlBtn?.click();
    });
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Sample subscription recorded");
    unmount();
  });

  it("keeps editor mode clicks inert for navigation while letting block selection bubble to BlockWrapper", () => {
    const onSelect = vi.fn();
    let defaultPrevented = false;
    const { container, unmount } = mount(
      <SiteInteractionProvider mode="editor" siteMode="editor" config={SAMPLE_BIZ_DRAFT} pagePath="/">
        <div
          onClick={(e) => {
            defaultPrevented = e.defaultPrevented;
            onSelect();
          }}
        >
          <HeroBlock block={SAMPLE_BIZ_DRAFT.blocks[1]} />
        </div>
      </SiteInteractionProvider>,
    );

    const heroLink = container.querySelector<HTMLAnchorElement>('a[data-openpage-hero-primary="true"]');
    expect(heroLink).not.toBeNull();
    act(() => {
      heroLink?.click();
    });

    expect(defaultPrevented).toBe(true);
    expect(onSelect).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("preserves explicit CTA URLs in experienceToSiteConfig and allows safe anchors/mailto/tel in validateSiteConfig", () => {
    const doc = createExperienceDocument({
      categoryKey: "services",
      businessName: "Nairobi Plumbing Co",
      description: "Fast repairs",
    });
    const { config } = experienceToSiteConfig(doc, { businessName: "Nairobi Plumbing Co" });
    const navbar = config.blocks.find((b) => b.type === "navbar");
    const hero = config.blocks.find((b) => b.type === "hero");

    expect(navbar?.props.links).not.toContain("Hero");
    expect(hero?.props.primaryCtaUrl).toBeTruthy();

    const { config: sanitized } = validateSiteConfig({
      name: "Sanitizer Check",
      blocks: [
        {
          id: "n1",
          type: "navbar",
          variant: "default",
          props: { logo: "Test", links: ["Menu"], ctaText: "Call", ctaUrl: "tel:+254700000001" },
        },
        {
          id: "h1",
          type: "hero",
          variant: "centered",
          props: {
            headline: "Hi",
            subheadline: "Sub",
            primaryCta: "Go",
            primaryCtaUrl: "#contact",
            secondaryCta: "Bad",
            secondaryCtaUrl: "javascript:alert(1)",
          },
        },
      ],
    });

    expect(sanitized.blocks[0]?.props.ctaUrl).toBe("tel:+254700000001");
    expect(sanitized.blocks[1]?.props.primaryCtaUrl).toBe("#contact");
    expect(sanitized.blocks[1]?.props.secondaryCtaUrl).toBe("");
  });

  it("preserves ?preview=draft on ExperienceSite StorefrontShell section links during draft preview", () => {
    const doc = createExperienceDocument({
      categoryKey: "services",
      businessName: "Draft Exp Co",
      description: "Testing draft nav",
    });
    const profile = getExperienceProfile("services");
    const storefrontData = {
      business: {
        id: "b1",
        slug: "biz-exp",
        name: "Draft Exp Co",
        category: "services",
        description: "Testing",
        phone: "+254700000001",
        whatsapp: "+254700000001",
        location: "Nairobi",
        openingHours: null,
        logoUrl: null,
        coverUrl: null,
        socialLinks: null,
        offer: null,
      },
      document: doc,
      profile,
      theme: themeOf(doc),
      items: [],
      isPreview: true,
      hasPublished: false,
      ai: null,
      referralPath: "/b/biz-exp",
      requestableCatalogue: [],
      promotions: [],
      loyaltyEnabled: false,
      loyaltyRewards: [],
      canonicalOrigin: "https://jataaftercall.co.ke",
    } as unknown as StorefrontData;

    const router = {
      bfcacheId: "test-router",
      push() {},
      replace() {},
      back() {},
      forward() {},
      refresh() {},
      prefetch() {},
    };

    const html = renderToStaticMarkup(
      <AppRouterContext.Provider value={router as never}>
        <StorefrontShell data={storefrontData}>
          <div>Body</div>
        </StorefrontShell>
      </AppRouterContext.Provider>,
    );
    expect(html).toContain('href="/b/biz-exp?preview=draft#');
    expect(html).not.toMatch(/href="\/b\/biz-exp#sec_/);
  });
});
