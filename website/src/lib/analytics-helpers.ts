export const GA_OPT_OUT_STORAGE_KEY = "ghostrail:ga-opt-out";

export const ALLOWED_COPY_SECTIONS = [
  "hero-install",
  "docs-index",
  "docs-setup",
  "docs-config",
  "docs-ticks",
  "docs-backends",
  "docs-board",
  "docs-privacy",
  "other",
] as const;

export const ALLOWED_CTA_TARGETS = [
  "hero-quickstart",
  "header-docs",
  "header-backends",
  "header-roadmap",
  "header-github",
  "header-llms",
  "footer-github",
  "footer-privacy",
  "other",
] as const;

export type PathCategory = "home" | "docs" | "privacy" | "terms" | "other";

const GA4_ID_RE = /^G-[A-Za-z0-9]{4,32}$/;

/** Return true when `value` is a syntactically valid GA4 measurement ID. */
export function isValidGa4Id(value: string | undefined): boolean {
  if (typeof value !== "string") return false;
  return GA4_ID_RE.test(value.trim());
}

/** Map a raw URL pathname into a coarse privacy-safe GA4 section bucket. */
export function categorizePath(pathname: string): PathCategory {
  const withoutHash = pathname.split("#")[0] ?? "";
  const withoutQuery = withoutHash.split("?")[0] ?? "";
  const normalized = withoutQuery.replace(/\/+$/, "") || "/";
  if (normalized === "/") return "home";
  if (normalized === "/docs" || normalized.startsWith("/docs/")) return "docs";
  if (normalized === "/privacy") return "privacy";
  if (normalized === "/terms") return "terms";
  return "other";
}
