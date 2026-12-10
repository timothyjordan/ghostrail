import { describe, expect, it } from "vitest";
import {
  ALLOWED_COPY_SECTIONS,
  ALLOWED_CTA_TARGETS,
  GA_OPT_OUT_STORAGE_KEY,
  categorizePath,
  isValidGa4Id,
} from "../../website/src/lib/analytics-helpers.mjs";

describe("website analytics helpers", () => {
  it("validates GA4 measurement IDs strictly and rejects XSS or malformed strings", () => {
    expect(isValidGa4Id("G-ABCDEF1234")).toBe(true);
    expect(isValidGa4Id("G-1234")).toBe(true);
    expect(isValidGa4Id("G-1234567890ABCDEF1234567890ABCD")).toBe(true);

    expect(isValidGa4Id(undefined)).toBe(false);
    expect(isValidGa4Id("")).toBe(false);
    expect(isValidGa4Id("   ")).toBe(false);
    expect(isValidGa4Id("UA-12345-1")).toBe(false);
    expect(isValidGa4Id("G-123")).toBe(false);
    expect(isValidGa4Id(`G-${"A".repeat(33)}`)).toBe(false);
    expect(isValidGa4Id('G-1234"><script>alert(1)</script>')).toBe(false);
    expect(isValidGa4Id("G-1234 5678")).toBe(false);
    expect(isValidGa4Id("G-1234'")).toBe(false);
  });

  it("categorizes site paths into coarse privacy-safe buckets", () => {
    expect(categorizePath("/")).toBe("home");
    expect(categorizePath("")).toBe("home");
    expect(categorizePath("/?token=secret#top")).toBe("home");
    expect(categorizePath("/docs")).toBe("docs");
    expect(categorizePath("/docs/")).toBe("docs");
    expect(categorizePath("/docs/setup?ref=gh#step-1")).toBe("docs");
    expect(categorizePath("/privacy")).toBe("privacy");
    expect(categorizePath("/privacy/")).toBe("privacy");
    expect(categorizePath("/terms")).toBe("terms");
    expect(categorizePath("/terms/")).toBe("terms");
    expect(categorizePath("/unknown-page")).toBe("other");
  });

  it("exports static allowlists and the expected localStorage opt-out key", () => {
    expect(GA_OPT_OUT_STORAGE_KEY).toBe("ghostrail:ga-opt-out");
    expect(ALLOWED_COPY_SECTIONS).toContain("hero-install");
    expect(ALLOWED_COPY_SECTIONS).toContain("docs-setup");
    expect(ALLOWED_CTA_TARGETS).toContain("hero-quickstart");
    expect(ALLOWED_CTA_TARGETS).toContain("header-github");
  });
});
