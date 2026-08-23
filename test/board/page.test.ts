import { describe, expect, it } from "vitest";
import { PAGE_HTML } from "../../src/board/page.js";
import { IN_PROGRESS_STATE } from "../../src/store/index.js";

describe("PAGE_HTML", () => {
  it("falls back to the shared in-progress label for a run with no state", () => {
    expect(PAGE_HTML).toContain(`r.state || ${JSON.stringify(IN_PROGRESS_STATE)}`);
  });
});
