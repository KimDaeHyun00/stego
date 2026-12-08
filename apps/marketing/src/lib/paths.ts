/**
 * Prefixes an internal path with Astro's configured base. With the GitHub Pages project-site
 * deployment this turns `/ko/` into `/stego/ko/`; with a future root domain it stays `/ko/`.
 */
export function withBase(path = "/"): string {
  const base = import.meta.env.BASE_URL || "/";
  const normalizedBase = base.endsWith("/") ? base : `${base}/`;
  if (!path || path === "/") return normalizedBase;
  return `${normalizedBase}${path.replace(/^\/+/, "")}`;
}
