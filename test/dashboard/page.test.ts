import { describe, expect, it } from "vitest";
import { DASHBOARD_PAGE_HTML } from "../../src/dashboard/page.js";
import { IN_PROGRESS_STATE } from "../../src/store/index.js";

describe("DASHBOARD_PAGE_HTML", () => {
  it("falls back to the shared in-progress label for a run with no state", () => {
    expect(DASHBOARD_PAGE_HTML).toContain(`r.state || ${JSON.stringify(IN_PROGRESS_STATE)}`);
  });

  it("never falls back to a bare '?' for a run's state", () => {
    expect(DASHBOARD_PAGE_HTML).not.toContain('r.state || "?"');
  });
});
