import { describe, expect, it } from "vitest";
import { FONT_FACE_CSS } from "../../src/ui/fonts.js";
import { FAVICON_DATA_URI, SHARED_THEME_CSS, renderGhostMarkSvg } from "../../src/ui/theme.js";

/**
 * Contract: specs/dashboard-ghostrail-style.spec.md, Part 1 ("Shared
 * ghostrail.dev visual theme").
 */
describe("offline bundled fonts (src/ui/fonts.ts)", () => {
  it("embeds Bricolage Grotesque, Onest, and JetBrains Mono as base64 woff2 data URIs", () => {
    for (const family of ["Bricolage Grotesque", "Onest", "JetBrains Mono"]) {
      expect(FONT_FACE_CSS).toContain(`font-family: "${family}"`);
    }
    const dataUris = FONT_FACE_CSS.match(/data:font\/woff2;base64,[A-Za-z0-9+/=]{100,}/g) ?? [];
    expect(dataUris).toHaveLength(3);
  });

  it("contains zero remote http or https font URLs", () => {
    expect(FONT_FACE_CSS).not.toMatch(/https?:\/\//i);
  });
});

describe("shared ghostrail.dev theme (src/ui/theme.ts)", () => {
  it("defines the core DESIGN.md Lantern Signal Station color tokens", () => {
    expect(SHARED_THEME_CSS).toContain("--bg-void: #070b19;");
    expect(SHARED_THEME_CSS).toContain("--bg-sky: #0b1026;");
    expect(SHARED_THEME_CSS).toContain("--bg-timber: #1b1512;");
    expect(SHARED_THEME_CSS).toContain("--border-timber: #3e2f26;");
    expect(SHARED_THEME_CSS).toContain("--border-brass: #8a6632;");
    expect(SHARED_THEME_CSS).toContain("--lantern: #f5b841;");
    expect(SHARED_THEME_CSS).toContain("--lantern-bright: #ffd470;");
    expect(SHARED_THEME_CSS).toContain("--ink-primary: #f4f1ea;");
    expect(SHARED_THEME_CSS).toContain("--signal-green: #4ade80;");
    expect(SHARED_THEME_CSS).toContain("--signal-rose: #f87171;");
    expect(SHARED_THEME_CSS).toContain("color-scheme: dark;");
  });

  it("includes bundled @font-face rules with zero external network references", () => {
    expect(SHARED_THEME_CSS).toContain("data:font/woff2;base64,");
    expect(SHARED_THEME_CSS).not.toMatch(/url\(\s*["']?https?:\/\//i);
  });

  it("exports an inline SVG favicon data URI", () => {
    expect(FAVICON_DATA_URI).toMatch(/^data:image\/svg\+xml,/);
    expect(decodeURIComponent(FAVICON_DATA_URI)).toContain("<svg");
    expect(decodeURIComponent(FAVICON_DATA_URI)).toContain("#0B1026");
  });

  it("renders the GhostMark inline SVG with aria-hidden and requested size", () => {
    const svg = renderGhostMarkSvg(32);
    expect(svg).toContain('width="32"');
    expect(svg).toContain('height="32"');
    expect(svg).toContain('aria-hidden="true"');
    expect(svg).toContain('class="ghost-mark"');
    expect(svg).toContain("#F5B841");
  });
});
