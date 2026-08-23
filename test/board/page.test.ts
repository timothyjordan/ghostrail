import { describe, expect, it } from "vitest";
import { PAGE_HTML } from "../../src/board/index.js";
import { STABILITY_NOTICE } from "../../src/version.js";

/** Contract: specs/stability-notice.spec.md, "The board carries it." */
describe("PAGE_HTML", () => {
  it("renders the stability notice", () => {
    expect(PAGE_HTML).toContain(STABILITY_NOTICE);
  });
});
