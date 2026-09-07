import { describe, expect, it } from "vitest";
import { STABILITY_NOTICE } from "../src/version.js";

/**
 * Contract: specs/stability-notice.spec.md, "Behavior". `STABILITY_NOTICE` is
 * the single source of the pre-alpha wording every surface (install, init,
 * the board, the dashboard) reuses verbatim.
 */
describe("STABILITY_NOTICE", () => {
  it("is a single line with no embedded newline", () => {
    expect(STABILITY_NOTICE).not.toContain("\n");
  });

  it("names the software as pre-alpha", () => {
    expect(STABILITY_NOTICE.toLowerCase()).toContain("pre-alpha");
  });

  it("is non-empty", () => {
    expect(STABILITY_NOTICE.length).toBeGreaterThan(0);
  });
});
