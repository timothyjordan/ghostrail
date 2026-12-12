export declare const GA_OPT_OUT_STORAGE_KEY: "ghostrail:ga-opt-out";

export declare const ALLOWED_COPY_SECTIONS: readonly [
  "hero-install",
  "docs-index",
  "docs-setup",
  "docs-config",
  "docs-ticks",
  "docs-backends",
  "docs-board",
  "docs-privacy",
  "other",
];

export declare const ALLOWED_CTA_TARGETS: readonly [
  "hero-quickstart",
  "header-docs",
  "header-backends",
  "header-roadmap",
  "header-github",
  "header-llms",
  "footer-github",
  "footer-privacy",
  "other",
];

export type PathCategory = "home" | "docs" | "privacy" | "terms" | "other";

export function isValidGa4Id(value: string | undefined): boolean;
export function categorizePath(pathname: string): PathCategory;
