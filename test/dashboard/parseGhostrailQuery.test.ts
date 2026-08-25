import { describe, expect, it } from "vitest";
import { parseGhostrailQuery } from "../../src/dashboard/routes.js";

/**
 * Oracle: specs/dashboard-review-mode.spec.md, "Listing one ghostrail's whole
 * run history" — `GET /api/runs?path=<ghostrail path>` answers 400 when `path`
 * is missing or empty. `parseGhostrailQuery` is the pure parse behind that
 * check, following `parseDetailQuery`'s existing contract for the same
 * parameter.
 */

describe("parseGhostrailQuery", () => {
  it("returns { path } when path is present and non-empty", () => {
    expect(parseGhostrailQuery(new URLSearchParams("path=/repos/one"))).toEqual({
      path: "/repos/one",
    });
  });

  it("returns undefined when path is missing", () => {
    expect(parseGhostrailQuery(new URLSearchParams())).toBeUndefined();
  });

  it("returns undefined when path is present but empty", () => {
    expect(parseGhostrailQuery(new URLSearchParams("path="))).toBeUndefined();
  });

  it("reads the FIRST value for a repeated path parameter", () => {
    expect(parseGhostrailQuery(new URLSearchParams("path=first&path=second"))).toEqual({
      path: "first",
    });
  });

  it("ignores unrelated parameters such as token or run", () => {
    expect(
      parseGhostrailQuery(new URLSearchParams("path=/repos/one&token=s3cret&run=abc")),
    ).toEqual({ path: "/repos/one" });
  });

  it("passes the value through byte for byte, including spaces and slashes", () => {
    const params = new URLSearchParams();
    params.set("path", "github.com/owner/name with spaces");
    expect(parseGhostrailQuery(params)).toEqual({
      path: "github.com/owner/name with spaces",
    });
  });

  it("does not mutate the params it is given", () => {
    const params = new URLSearchParams("path=/repos/one");
    const before = [...params.entries()];
    parseGhostrailQuery(params);
    expect([...params.entries()]).toEqual(before);
  });

  it("never throws", () => {
    expect(() => parseGhostrailQuery(new URLSearchParams())).not.toThrow();
  });
});
