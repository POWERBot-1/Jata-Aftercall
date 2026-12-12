import type { SiteConfig } from "@/vendor/openpage/src/blocks/types";
import { themePresets } from "@/vendor/openpage/src/lib/theme-presets";

const amberTheme = themePresets.find((preset) => preset.id === "amber")?.theme;

/**
 * Static, read-only illustrative SiteConfig rendered through the exact OpenPagePublicSite
 * and vendored OpenPage block registry used by published JATA Website Studio sites.
 * Clearly labelled as illustrative; performs zero database writes or merchant claims.
 */
export const OPENPAGE_SHOWCASE_BASE_PATH = "/products/website-studio/showcase";

export const OPENPAGE_SHOWCASE_NOTICE =
  "Illustrative Website Studio showcase — rendered live by JATA's OpenPage block engine.";

const sharedNavbar = {
  id: "showcase-navbar",
  type: "navbar" as const,
  variant: "centered",
  props: {
    logo: "Savannah Roastery (Demo)",
    links: ["Home", "Menu & Pricing", "Visit & FAQ"],
    ctaText: "Order Sample",
    ctaUrl: "/menu",
  },
};

const sharedFooter = {
  id: "showcase-footer",
  type: "footer" as const,
  variant: "multi-column",
  props: {
    logo: "Savannah Roastery (Demo)",
    copyright: "Illustrative sample built with JATA Website Studio (OpenPage engine).",
    links: ["Home", "Menu & Pricing", "Visit & FAQ"],
    columns: [
      {
        title: "Showcase Pages",
        links: [
          { label: "Home", href: "/" },
          { label: "Menu & Pricing", href: "/menu" },
          { label: "Visit & FAQ", href: "/contact" },
        ],
      },
      {
        title: "Sections",
        links: [
          { label: "Features", href: "/#showcase-features" },
          { label: "Customer Feedback", href: "/#showcase-testimonials" },
          { label: "FAQ", href: "/contact#showcase-faq" },
          { label: "Enquiry Form", href: "/contact#showcase-contact" },
        ],
      },
      {
        title: "JATA Website Studio",
        links: [
          { label: "Website Studio", href: "/products/website-studio" },
          { label: "Pricing", href: "/pricing" },
          { label: "Create Account", href: "/register" },
        ],
      },
    ],
  },
};

export const OPENPAGE_SHOWCASE_CONFIG: SiteConfig = {
  name: "Savannah Roastery & Bakery (Demo)",
  theme: amberTheme,
  blocks: [
    sharedNavbar,
    {
      id: "showcase-hero",
      type: "hero",
      variant: "gradient",
      props: {
        badge: "Illustrative Website Studio Demo",
        headline: "Small-batch Kenyan coffee & fresh sourdough in Westlands.",
        subheadline:
          "This multi-page site is rendered live with JATA Website Studio's 19-block OpenPage engine — customize every section, theme, and page in minutes.",
        primaryCta: "Explore Menu & Pricing",
        primaryCtaUrl: "/menu",
        secondaryCta: "Visit & FAQ",
        secondaryCtaUrl: "/contact",
      },
    },
    {
      id: "showcase-stats",
      type: "stats",
      variant: "counter",
      props: {
        title: "Built for real Kenyan businesses",
        items: [
          { value: "19", label: "Visual OpenPage blocks" },
          { value: "3", label: "Live pages in this demo" },
          { value: "KES 999", label: "Website Studio / 30 days" },
          { value: "1-Click", label: "Draft preview & publish" },
        ],
      },
    },
    {
      id: "showcase-features",
      type: "features",
      variant: "grid",
      props: {
        label: "What you can compose",
        title: "Every section adapts to mobile and desktop",
        subtitle: "Drag, reorder, edit properties, preview draft versions, and roll back cleanly inside JATA Website Studio.",
        items: [
          {
            icon: "Palette",
            title: "Theme & typography presets",
            description: "Switch curated colour palettes, fonts, and corner radii without touching code.",
          },
          {
            icon: "Layers",
            title: "Multi-page architecture",
            description: "Add Home, Menu, Pricing, Services, or Contact subpages automatically under /b/your-business.",
          },
          {
            icon: "Shield",
            title: "Immutable revisions & rollback",
            description: "Every saved draft and published snapshot is versioned on the server with one-click restore.",
          },
        ],
      },
    },
    {
      id: "showcase-testimonials",
      type: "testimonials",
      variant: "cards",
      props: {
        title: "Sample customer feedback block",
        items: [
          {
            name: "Wanjiku M. (Sample)",
            role: "Illustrative Cafe Guest",
            quote: "Ordering morning coffee and pastries from our mobile link takes less than a minute.",
            rating: 5,
          },
          {
            name: "Brian O. (Sample)",
            role: "Illustrative Local Client",
            quote: "Clear opening hours, transparent KES pricing, and instant directions right on one website.",
            rating: 5,
          },
          {
            name: "Amina K. (Sample)",
            role: "Illustrative Team Lead",
            quote: "We previewed our draft across phone and desktop before publishing a single live change.",
            rating: 5,
          },
        ],
      },
    },
    {
      id: "showcase-cta",
      type: "cta",
      variant: "simple",
      props: {
        headline: "Ready to build your own business website?",
        subheadline: "Open Website Studio from your JATA AFTERCALL dashboard to design, preview, and publish to /b/your-business.",
        buttonText: "Start with Website Studio",
        buttonUrl: "/products/website-studio",
      },
    },
    sharedFooter,
  ],
  pages: [
    {
      id: "showcase-page-home",
      name: "Home",
      path: "/",
      blocks: [
        sharedNavbar,
        {
          id: "showcase-hero",
          type: "hero",
          variant: "gradient",
          props: {
            badge: "Illustrative Website Studio Demo",
            headline: "Small-batch Kenyan coffee & fresh sourdough in Westlands.",
            subheadline:
              "This multi-page site is rendered live with JATA Website Studio's 19-block OpenPage engine — customize every section, theme, and page in minutes.",
            primaryCta: "Explore Menu & Pricing",
            primaryCtaUrl: "/menu",
            secondaryCta: "Visit & FAQ",
            secondaryCtaUrl: "/contact",
          },
        },
        {
          id: "showcase-stats",
          type: "stats",
          variant: "counter",
          props: {
            title: "Built for real Kenyan businesses",
            items: [
              { value: "19", label: "Visual OpenPage blocks" },
              { value: "3", label: "Live pages in this demo" },
              { value: "KES 999", label: "Website Studio / 30 days" },
              { value: "1-Click", label: "Draft preview & publish" },
            ],
          },
        },
        {
          id: "showcase-features",
          type: "features",
          variant: "grid",
          props: {
            label: "What you can compose",
            title: "Every section adapts to mobile and desktop",
            subtitle: "Drag, reorder, edit properties, preview draft versions, and roll back cleanly inside JATA Website Studio.",
            items: [
              {
                icon: "Palette",
                title: "Theme & typography presets",
                description: "Switch curated colour palettes, fonts, and corner radii without touching code.",
              },
              {
                icon: "Layers",
                title: "Multi-page architecture",
                description: "Add Home, Menu, Pricing, Services, or Contact subpages automatically under /b/your-business.",
              },
              {
                icon: "Shield",
                title: "Immutable revisions & rollback",
                description: "Every saved draft and published snapshot is versioned on the server with one-click restore.",
              },
            ],
          },
        },
        {
          id: "showcase-testimonials",
          type: "testimonials",
          variant: "cards",
          props: {
            title: "Sample customer feedback block",
            items: [
              {
                name: "Wanjiku M. (Sample)",
                role: "Illustrative Cafe Guest",
                quote: "Ordering morning coffee and pastries from our mobile link takes less than a minute.",
                rating: 5,
              },
              {
                name: "Brian O. (Sample)",
                role: "Illustrative Local Client",
                quote: "Clear opening hours, transparent KES pricing, and instant directions right on one website.",
                rating: 5,
              },
              {
                name: "Amina K. (Sample)",
                role: "Illustrative Team Lead",
                quote: "We previewed our draft across phone and desktop before publishing a single live change.",
                rating: 5,
              },
            ],
          },
        },
        {
          id: "showcase-cta",
          type: "cta",
          variant: "simple",
          props: {
            headline: "Ready to build your own business website?",
            subheadline: "Open Website Studio from your JATA AFTERCALL dashboard to design, preview, and publish to /b/your-business.",
            buttonText: "Start with Website Studio",
            buttonUrl: "/products/website-studio",
          },
        },
        sharedFooter,
      ],
    },
    {
      id: "showcase-page-menu",
      name: "Menu & Pricing",
      path: "/menu",
      blocks: [
        sharedNavbar,
        {
          id: "showcase-pricing",
          type: "pricing",
          variant: "simple",
          props: {
            title: "Sample Kenyan Menu & Package Tiers",
            subtitle: "Illustrative pricing block demonstrating transparent KES offers inside JATA Website Studio.",
            tiers: [
              {
                name: "Morning Espresso Box",
                price: "KES 1,250",
                period: "/box",
                description: "Illustrative cafe sample bundle",
                features: ["250g Nyeri AA whole beans", "2 butter croissants", "Brewing guide card", "Westlands pickup"],
                cta: "Sample Selection",
              },
              {
                name: "Office Coffee Subscription",
                price: "KES 6,500",
                period: "/week",
                description: "Illustrative weekly delivery tier",
                features: ["2kg freshly roasted beans", "Weekly sourdough loaves", "Dedicated account note", "Flexible pause anytime"],
                cta: "Sample Popular Plan",
                featured: true,
              },
              {
                name: "Event Coffee Bar",
                price: "KES 24,000",
                period: "/event",
                description: "Illustrative catering package",
                features: ["Mobile espresso bar", "2 trained baristas", "Up to 80 drinks served", "Custom branded cups"],
                cta: "Request Sample Quote",
              },
            ],
          },
        },
        {
          id: "showcase-menu-cta",
          type: "cta",
          variant: "split",
          props: {
            headline: "Customize prices, services, and packages in seconds",
            subheadline: "Every pricing tier, feature list, and badge is editable directly inside JATA Website Studio.",
            buttonText: "Open Website Studio",
            buttonUrl: "/products/website-studio",
          },
        },
        sharedFooter,
      ],
    },
    {
      id: "showcase-page-contact",
      name: "Visit & FAQ",
      path: "/contact",
      blocks: [
        sharedNavbar,
        {
          id: "showcase-faq",
          type: "faq",
          variant: "accordion",
          props: {
            title: "Frequently Asked Questions (Sample)",
            items: [
              {
                question: "How does JATA Website Studio publish my site?",
                answer: "Save drafts safely inside your authenticated dashboard, preview them privately on your real /b/your-business URL, and publish versioned snapshots with one click.",
              },
              {
                question: "Can my website have multiple pages like Home, Menu, and Contact?",
                answer: "Yes — add pages in the Website Studio top toolbar and JATA automatically serves every subpage under /b/your-business/<page-path>.",
              },
              {
                question: "Does editing a draft overwrite my live customers' page?",
                answer: "Never. Draft edits and published snapshots are stored separately, and you can roll back to any previous published version at any time.",
              },
            ],
          },
        },
        {
          id: "showcase-contact",
          type: "contact",
          variant: "form",
          props: {
            title: "Sample Enquiry Form Block",
            subtitle: "Illustrative form demonstrating OpenPage's built-in contact block (no data is stored on this demo).",
          },
        },
        sharedFooter,
      ],
    },
  ],
};
