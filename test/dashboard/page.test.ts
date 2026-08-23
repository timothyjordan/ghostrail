import { describe, expect, it } from "vitest";
import { DASHBOARD_PAGE_HTML } from "../../src/dashboard/index.js";
import { STABILITY_NOTICE } from "../../src/version.js";

/** Contract: specs/stability-notice.spec.md, "The cross-repo dashboard carries it too." */
describe("DASHBOARD_PAGE_HTML", () => {
  it("renders the stability notice", () => {
    expect(DASHBOARD_PAGE_HTML).toContain(STABILITY_NOTICE);
  });
});
