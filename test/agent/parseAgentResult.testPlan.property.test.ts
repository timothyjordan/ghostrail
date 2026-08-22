import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseAgentResult } from "../../src/agent/result.js";

/**
 * Oracle: the TJ-1537 spec and the declared `AgentOutcome` surface. These
 * properties cover the invariants the spec states in general terms:
 * "a malformed result never crashes the loop", the closed set of statuses, and
 * the `done` test plan being trimmed when it has content and omitted entirely
 * when it does not.
 */

type Outcome = ReturnType<typeof parseAgentResult>;
type DoneOutcome = Extract<Outcome, { status: "done" }>;

const STATUSES = ["done", "blocked", "failed", "noop"] as const;

const doc = (value: unknown): string => JSON.stringify(value);

/** Arbitrary raw agent output: free text, JSON-ish text, and real JSON documents. */
const anyRaw = fc.oneof(
  fc.string(),
  fc.json(),
  fc.record({ status: fc.constantFrom(...STATUSES, "weird"), summary: fc.string() }).map(doc),
);

const nonBlank = fc.string().filter((s) => s.trim().length > 0);

const blank = fc
  .array(fc.constantFrom(" ", "\t", "\n", "\r", "\f", "\v"))
  .map((chars) => chars.join(""));

/** Documents that are valid under the facade's per-status requirements. */
const validNonDoneDoc = fc.oneof(
  fc.record({ status: fc.constant("blocked" as const), questions: nonBlank }),
  fc.record({ status: fc.constant("failed" as const), error: nonBlank }),
  fc.record({ status: fc.constant("noop" as const) }),
  fc.record({ status: fc.constant("noop" as const), reason: nonBlank }),
);

describe("parseAgentResult: total and closed", () => {
  it("never throws, whatever the agent wrote", () => {
    fc.assert(
      fc.property(anyRaw, (raw) => {
        expect(() => parseAgentResult(raw)).not.toThrow();
      }),
    );
  });

  it("always reports one of the four statuses", () => {
    fc.assert(
      fc.property(anyRaw, (raw) => {
        expect(STATUSES).toContain(parseAgentResult(raw).status);
      }),
    );
  });

  it("is deterministic: the same document always parses the same way", () => {
    fc.assert(
      fc.property(anyRaw, (raw) => {
        expect(parseAgentResult(raw)).toStrictEqual(parseAgentResult(raw));
      }),
    );
  });
});

describe("parseAgentResult: the done test plan", () => {
  it("carries any test plan with content, trimmed", () => {
    fc.assert(
      fc.property(nonBlank, (testPlan) => {
        const outcome = parseAgentResult(doc({ status: "done", summary: "S", testPlan }));

        expect(outcome.status).toBe("done");
        expect((outcome as DoneOutcome).testPlan).toBe(testPlan.trim());
      }),
    );
  });

  it("omits the property entirely for any test plan that trims to nothing", () => {
    fc.assert(
      fc.property(blank, (testPlan) => {
        const outcome = parseAgentResult(doc({ status: "done", summary: "S", testPlan }));

        expect(outcome.status).toBe("done");
        expect("testPlan" in outcome).toBe(false);
      }),
    );
  });

  it("never carries a test plan that is empty or untrimmed when it carries one at all", () => {
    fc.assert(
      fc.property(fc.string(), (testPlan) => {
        const outcome = parseAgentResult(doc({ status: "done", summary: "S", testPlan }));

        expect(outcome.status).toBe("done");
        if ("testPlan" in outcome) {
          const carried = (outcome as DoneOutcome).testPlan as string;
          expect(typeof carried).toBe("string");
          expect(carried).toBe(carried.trim());
          expect(carried.length).toBeGreaterThan(0);
        }
      }),
    );
  });

  it("leaves the summary alone whether or not a test plan rides along", () => {
    fc.assert(
      fc.property(nonBlank, fc.string(), (summary, testPlan) => {
        const withPlan = parseAgentResult(doc({ status: "done", summary, testPlan }));
        const without = parseAgentResult(doc({ status: "done", summary }));

        expect(withPlan.status).toBe("done");
        expect((withPlan as DoneOutcome).summary).toBe((without as DoneOutcome).summary);
      }),
    );
  });
});

describe("parseAgentResult: other statuses are untouched", () => {
  it("adding a test plan to a valid blocked/failed/noop document changes nothing", () => {
    fc.assert(
      fc.property(validNonDoneDoc, fc.string(), (base, testPlan) => {
        expect(parseAgentResult(doc({ ...base, testPlan }))).toStrictEqual(
          parseAgentResult(doc(base)),
        );
      }),
    );
  });

  it("never puts a test plan on a non-done outcome", () => {
    fc.assert(
      fc.property(validNonDoneDoc, nonBlank, (base, testPlan) => {
        const outcome = parseAgentResult(doc({ ...base, testPlan }));

        expect(outcome.status).not.toBe("done");
        expect("testPlan" in outcome).toBe(false);
      }),
    );
  });
});
