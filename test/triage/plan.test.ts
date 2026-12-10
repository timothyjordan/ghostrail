import { describe, expect, it } from "vitest";
import {
  MAX_TRIAGE_SUB_ISSUES,
  type ParsedPlan,
  type SubIssuePlan,
  type TriagePlan,
  parseTriagePlan,
} from "../../src/triage/plan.js";

function assertInvalid(result: ParsedPlan): asserts result is {
  status: "invalid";
  error: string;
} {
  expect(result.status).toBe("invalid");
  // narrow for TS + assert error is a non-empty string
  if (result.status !== "invalid") {
    throw new Error("expected invalid result");
  }
  expect(typeof result.error).toBe("string");
  expect(result.error.length).toBeGreaterThan(0);
}

describe("parseTriagePlan — valid noop", () => {
  it("parses a bare noop without a reason", () => {
    const result = parseTriagePlan(JSON.stringify({ status: "noop" }));
    expect(result).toEqual({ status: "noop" });
  });

  it("preserves a string reason on noop", () => {
    const result = parseTriagePlan(JSON.stringify({ status: "noop", reason: "already scoped" }));
    expect(result).toEqual({ status: "noop", reason: "already scoped" });
  });
});

describe("parseTriagePlan — valid split", () => {
  it("parses a single sub-issue with only a title", () => {
    const result = parseTriagePlan(
      JSON.stringify({
        status: "split",
        subIssues: [{ title: "Do the thing" }],
      }),
    );
    expect(result).toEqual({
      status: "split",
      subIssues: [{ title: "Do the thing" }],
    });
  });

  it("preserves reason on a split", () => {
    const result = parseTriagePlan(
      JSON.stringify({
        status: "split",
        reason: "too big",
        subIssues: [{ title: "Part A" }],
      }),
    );
    expect(result).toEqual({
      status: "split",
      reason: "too big",
      subIssues: [{ title: "Part A" }],
    });
  });

  it("parses multiple sub-issues preserving order", () => {
    const result = parseTriagePlan(
      JSON.stringify({
        status: "split",
        subIssues: [{ title: "First" }, { title: "Second" }, { title: "Third" }],
      }),
    );
    expect(result).toEqual({
      status: "split",
      subIssues: [{ title: "First" }, { title: "Second" }, { title: "Third" }],
    });
  });

  it("includes description only when provided", () => {
    const result = parseTriagePlan(
      JSON.stringify({
        status: "split",
        subIssues: [{ title: "Has desc", description: "details here" }, { title: "No desc" }],
      }),
    );
    expect(result).toEqual({
      status: "split",
      subIssues: [{ title: "Has desc", description: "details here" }, { title: "No desc" }],
    });
  });

  it("accepts a valid backward dependsOn (index 2 depends on [0,1])", () => {
    const result = parseTriagePlan(
      JSON.stringify({
        status: "split",
        subIssues: [
          { title: "Zero" },
          { title: "One", dependsOn: [0] },
          { title: "Two", dependsOn: [0, 1] },
        ],
      }),
    );
    expect(result).toEqual({
      status: "split",
      subIssues: [
        { title: "Zero" },
        { title: "One", dependsOn: [0] },
        { title: "Two", dependsOn: [0, 1] },
      ],
    });
  });

  it("does not add dependsOn when it was not provided", () => {
    const result = parseTriagePlan(
      JSON.stringify({
        status: "split",
        subIssues: [{ title: "Solo" }],
      }),
    );
    if (result.status !== "split") throw new Error("expected split");
    const sub = result.subIssues[0] as SubIssuePlan;
    expect(Object.prototype.hasOwnProperty.call(sub, "dependsOn")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(sub, "description")).toBe(false);
  });

  it("allows an empty dependsOn array (nothing to depend on)", () => {
    const result = parseTriagePlan(
      JSON.stringify({
        status: "split",
        subIssues: [{ title: "Zero", dependsOn: [] }],
      }),
    );
    expect(result).toEqual({
      status: "split",
      subIssues: [{ title: "Zero", dependsOn: [] }],
    });
  });

  it("deduplicates dependsOn indices while preserving order", () => {
    const result = parseTriagePlan(
      JSON.stringify({
        status: "split",
        subIssues: [{ title: "Zero" }, { title: "One" }, { title: "Two", dependsOn: [1, 0, 1, 0] }],
      }),
    );
    expect(result).toEqual({
      status: "split",
      subIssues: [{ title: "Zero" }, { title: "One" }, { title: "Two", dependsOn: [1, 0] }],
    });
  });

  it("accepts exactly MAX_TRIAGE_SUB_ISSUES sub-issues", () => {
    const subIssues = Array.from({ length: MAX_TRIAGE_SUB_ISSUES }, (_, i) => ({
      title: `Sub ${i + 1}`,
    }));
    const result = parseTriagePlan(JSON.stringify({ status: "split", subIssues }));
    expect(result.status).toBe("split");
    if (result.status === "split") {
      expect(result.subIssues).toHaveLength(MAX_TRIAGE_SUB_ISSUES);
    }
  });
});

describe("parseTriagePlan — invalid: parsing / shape", () => {
  it("rejects non-JSON input", () => {
    assertInvalid(parseTriagePlan("not json at all {{{"));
  });

  it("rejects empty string", () => {
    assertInvalid(parseTriagePlan(""));
  });

  it("rejects a JSON array", () => {
    assertInvalid(parseTriagePlan(JSON.stringify([{ status: "noop" }])));
  });

  it("rejects a JSON number", () => {
    assertInvalid(parseTriagePlan("42"));
  });

  it("rejects a JSON string", () => {
    assertInvalid(parseTriagePlan(JSON.stringify("noop")));
  });

  it("rejects a JSON null", () => {
    assertInvalid(parseTriagePlan("null"));
  });
});

describe("parseTriagePlan — invalid: status", () => {
  it("rejects a missing status", () => {
    assertInvalid(parseTriagePlan(JSON.stringify({ reason: "x" })));
  });

  it("rejects an unknown status", () => {
    assertInvalid(parseTriagePlan(JSON.stringify({ status: "merge", subIssues: [] })));
  });

  it("rejects a non-string reason on noop", () => {
    assertInvalid(parseTriagePlan(JSON.stringify({ status: "noop", reason: 5 })));
  });
});

describe("parseTriagePlan — invalid: subIssues container", () => {
  it("rejects a split with no subIssues", () => {
    assertInvalid(parseTriagePlan(JSON.stringify({ status: "split" })));
  });

  it("rejects a split with an empty subIssues array", () => {
    assertInvalid(parseTriagePlan(JSON.stringify({ status: "split", subIssues: [] })));
  });

  it("rejects a split with more than MAX_TRIAGE_SUB_ISSUES sub-issues", () => {
    const subIssues = Array.from({ length: MAX_TRIAGE_SUB_ISSUES + 1 }, (_, i) => ({
      title: `Sub ${i + 1}`,
    }));
    const result = parseTriagePlan(JSON.stringify({ status: "split", subIssues }));
    assertInvalid(result);
    expect(result.error).toContain(String(MAX_TRIAGE_SUB_ISSUES));
  });

  it("rejects subIssues that is not an array", () => {
    assertInvalid(parseTriagePlan(JSON.stringify({ status: "split", subIssues: { title: "x" } })));
  });

  it("rejects a sub-issue that is not an object", () => {
    assertInvalid(
      parseTriagePlan(JSON.stringify({ status: "split", subIssues: ["just a string"] })),
    );
  });
});

describe("parseTriagePlan — invalid: title", () => {
  it("rejects a missing title", () => {
    assertInvalid(
      parseTriagePlan(JSON.stringify({ status: "split", subIssues: [{ description: "d" }] })),
    );
  });

  it("rejects an empty title", () => {
    assertInvalid(parseTriagePlan(JSON.stringify({ status: "split", subIssues: [{ title: "" }] })));
  });

  it("rejects a whitespace-only title", () => {
    assertInvalid(
      parseTriagePlan(JSON.stringify({ status: "split", subIssues: [{ title: "   " }] })),
    );
  });

  it("rejects a non-string title", () => {
    assertInvalid(parseTriagePlan(JSON.stringify({ status: "split", subIssues: [{ title: 7 }] })));
  });
});

describe("parseTriagePlan — invalid: description", () => {
  it("rejects a non-string description", () => {
    assertInvalid(
      parseTriagePlan(
        JSON.stringify({
          status: "split",
          subIssues: [{ title: "ok", description: 123 }],
        }),
      ),
    );
  });
});

describe("parseTriagePlan — invalid: dependsOn", () => {
  it("rejects dependsOn that is not an array", () => {
    assertInvalid(
      parseTriagePlan(
        JSON.stringify({
          status: "split",
          subIssues: [{ title: "Zero" }, { title: "One", dependsOn: 0 }],
        }),
      ),
    );
  });

  it("rejects a forward reference (depends on its own index)", () => {
    assertInvalid(
      parseTriagePlan(
        JSON.stringify({
          status: "split",
          subIssues: [{ title: "Zero" }, { title: "One", dependsOn: [1] }],
        }),
      ),
    );
  });

  it("rejects a forward reference to a later index", () => {
    assertInvalid(
      parseTriagePlan(
        JSON.stringify({
          status: "split",
          subIssues: [{ title: "Zero", dependsOn: [1] }, { title: "One" }],
        }),
      ),
    );
  });

  it("rejects index 0 depending on anything", () => {
    assertInvalid(
      parseTriagePlan(
        JSON.stringify({
          status: "split",
          subIssues: [{ title: "Zero", dependsOn: [0] }],
        }),
      ),
    );
  });

  it("rejects a negative dependency", () => {
    assertInvalid(
      parseTriagePlan(
        JSON.stringify({
          status: "split",
          subIssues: [{ title: "Zero" }, { title: "One", dependsOn: [-1] }],
        }),
      ),
    );
  });

  it("rejects a non-integer dependency", () => {
    assertInvalid(
      parseTriagePlan(
        JSON.stringify({
          status: "split",
          subIssues: [{ title: "Zero" }, { title: "One" }, { title: "Two", dependsOn: [0.5] }],
        }),
      ),
    );
  });

  it("rejects a dependency equal to the current index within a larger list", () => {
    assertInvalid(
      parseTriagePlan(
        JSON.stringify({
          status: "split",
          subIssues: [{ title: "Zero" }, { title: "One" }, { title: "Two", dependsOn: [2] }],
        }),
      ),
    );
  });
});

// Type-level sanity: the exported types are usable as annotations.
const _typeCheck: TriagePlan = { status: "noop" };
void _typeCheck;
