import { withBase } from "./paths";
import { GITHUB_RELEASES_URL, GITHUB_REPOSITORY_URL } from "./site";

export const SITE_ORIGIN = "https://kimdaehyun00.github.io";
export const SITE_NAME = "Stego";
export const SITE_TAGLINE =
  "One workspace for many coding agents, led yourself or by a team of bots, that goes on when an account is used up";

export const OFFICIAL_PROFILES = [GITHUB_REPOSITORY_URL, GITHUB_RELEASES_URL] as const;

export type JsonLd = Record<string, unknown>;

const ORGANIZATION_ID = `${SITE_ORIGIN}/stego/#organization`;
const WEBSITE_ID = `${SITE_ORIGIN}/stego/#website`;
const SOFTWARE_ID = `${SITE_ORIGIN}/stego/#software`;

export const absoluteUrl = (pathname = "/"): string =>
  new URL(withBase(pathname), SITE_ORIGIN).href;

export const organizationJsonLd = (): JsonLd => ({
  "@type": "Organization",
  "@id": ORGANIZATION_ID,
  name: "Stego contributors",
  url: absoluteUrl("/"),
  logo: absoluteUrl("/brand/logo-icon.svg"),
  sameAs: [GITHUB_REPOSITORY_URL],
});

export const websiteJsonLd = (): JsonLd => ({
  "@type": "WebSite",
  "@id": WEBSITE_ID,
  name: SITE_NAME,
  url: absoluteUrl("/"),
  inLanguage: ["en", "ko", "ja", "zh"],
  publisher: { "@id": ORGANIZATION_ID },
});

export const softwareJsonLd = (description: string): JsonLd => ({
  "@type": "SoftwareApplication",
  "@id": SOFTWARE_ID,
  name: SITE_NAME,
  description,
  url: absoluteUrl("/"),
  downloadUrl: GITHUB_RELEASES_URL,
  applicationCategory: "DeveloperApplication",
  operatingSystem: "Windows, Linux, Web",
  license: "https://opensource.org/license/mit",
  isAccessibleForFree: true,
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  publisher: { "@id": ORGANIZATION_ID },
  sameAs: [...OFFICIAL_PROFILES],
});

export const jsonLdGraph = (nodes: ReadonlyArray<JsonLd>): string =>
  // `<` is escaped so page text inside the graph can never close the script tag.
  JSON.stringify({ "@context": "https://schema.org", "@graph": nodes }).replace(/</g, "\\u003c");

// Indexable static pages. The 404 (noindex) stays out of the sitemap.
export const STATIC_PAGES = [{ path: "/", priority: "1.0" }] as const;
