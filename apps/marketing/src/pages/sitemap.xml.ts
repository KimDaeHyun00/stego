import type { APIRoute } from "astro";

import { DEFAULT_LOCALE, LOCALES, localizedHref } from "../i18n/locales";
import { absoluteUrl } from "../lib/seo";

// Each localized URL lists every translation plus x-default, as Google's sitemap hreflang format asks.
const alternateLinks = [
  ...LOCALES.map((entry) => ({
    hreflang: entry.code,
    href: localizedHref(entry.code, "/"),
  })),
  { hreflang: "x-default", href: localizedHref(DEFAULT_LOCALE, "/") },
]
  .map(
    (entry) =>
      `    <xhtml:link rel="alternate" hreflang="${entry.hreflang}" href="${absoluteUrl(entry.href)}"/>`,
  )
  .join("\n");

export const GET: APIRoute = () => {
  const urls = LOCALES.map(
    (entry) => `  <url>
    <loc>${absoluteUrl(localizedHref(entry.code, "/"))}</loc>
    <priority>1.0</priority>
${alternateLinks}
  </url>`,
  );
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${urls.join("\n")}
</urlset>
`;
  return new Response(body, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
};
