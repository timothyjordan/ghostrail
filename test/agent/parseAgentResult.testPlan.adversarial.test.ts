import { describe, expect, it } from "vitest";
import { parseAgentResult } from "../../src/agent/result.js";

/**
 * Oracle: the TJ-1537 spec ("a PR body a human can read") and the declared
 * `AgentOutcome` surface. Scope is deliberately narrow: the new optional
 * `testPlan` on a `done` outcome, and the spec's promise that no other status
 * gains one. The rest of the parser is covered elsewhere.
 *
 * Spec clauses under test:
 * - "A `done` document keeps working exactly as before when it carries no
 *   `testPlan`."
 * - "a non-empty string `testPlan` is trimmed and carried on the outcome"
 * - "a `testPlan` that is absent, not a string, empty, or only whitespace is
 *   omitted entirely rather than carried as an empty string, so a consumer can
 *   test presence and get a truthful answer"
 * - "No other status gains a `testPlan`, and adding one to a
 *   `blocked`/`failed`/`noop` document changes nothing about how that document
 *   parses."
 */

type Outcome = ReturnType<typeof parseAgentResult>;
type DoneOutcome = Extract<Outcome, { status: "done" }>;

const doc = (value: unknown): string => JSON.stringify(value);

/** Assert the outcome is `done` and hand back the narrowed shape. */
function asDone(outcome: Outcome): DoneOutcome {
  expect(outcome.status).toBe("done");
  return outcome as DoneOutcome;
}

describe("parseAgentResult: a done document with no test plan", () => {
  it("parses as done and leaves `testPlan` genuinely absent, not undefined", () => {
    const outcome = asDone(
      parseAgentResult(doc({ status: "done", summary: "Wired the new field through." })),
    );

    expect(outcome.summary).toBe("Wired the new field through.");
    // "omitted entirely ... so a consumer can test presence and get a truthful
    // answer": an own property holding `undefined` would answer `in` with true.
    expect("testPlan" in outcome).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(outcome, "testPlan")).toBe(false);
  });
});

describe("parseAgentResult: a done document carrying a test plan", () => {
  it("carries a real test plan through on the outcome", () => {
    const outcome = asDone(
      parseAgentResult(
        doc({
          status: "done",
          summary: "Added the How to test section.",
          testPlan: "pnpm test -- prBody",
        }),
      ),
    );

    expect(outcome.testPlan).toBe("pnpm test -- prBody");
    expect("testPlan" in outcome).toBe(true);
  });

  it("trims both ends and leaves interior newlines and markdown byte for byte", () => {
    const body = [
      "Run:",
      "",
      "```bash",
      "pnpm test -- parseAgentResult",
      "```",
      "",
      "- then check `ghostrail run --help`",
      "- and open the PR body",
    ].join("\n");

    const outcome = asDone(
      parseAgentResult(
        doc({
          status: "done",
          summary: "S",
          testPlan: `\n \t  ${body}  \n\t \n`,
        }),
      ),
    );

    expect(outcome.testPlan).toBe(body);
    // Guard against a well-meaning reflow of the interior.
    expect(outcome.testPlan).toContain("\n\n```bash\n");
  });

  it("does not truncate a very long test plan", () => {
    const long = Array.from({ length: 400 }, (_, i) => `step ${i}: run the thing`).join("\n");

    const outcome = asDone(parseAgentResult(doc({ status: "done", summary: "S", testPlan: long })));

    expect(outcome.testPlan).toBe(long);
    expect(outcome.testPlan).toHaveLength(long.length);
  });

  it("keeps summary, type and testPlan together on one done outcome", () => {
    const outcome = asDone(
      parseAgentResult(
        doc({
          status: "done",
          summary: "Reworked the PR body.",
          type: "feat",
          testPlan: "pnpm build && ghostrail run --once",
        }),
      ),
    );

    expect(outcome.summary).toBe("Reworked the PR body.");
    expect(outcome.type).toBe("feat");
    expect(outcome.testPlan).toBe("pnpm build && ghostrail run --once");
  });

  it('still carries the test plan when the summary is missing (summary becomes "")', () => {
    const outcome = asDone(parseAgentResult(doc({ status: "done", testPlan: "  pnpm test  " })));

    expect(outcome.summary).toBe("");
    expect(outcome.testPlan).toBe("pnpm test");
  });
});

describe("parseAgentResult: blank and non-string test plans are omitted entirely", () => {
  const blank: Array<[string, unknown]> = [
    ["empty string", ""],
    ["a single space", " "],
    ["spaces and tabs", "  \t\t  "],
    ["newlines only", "\n\n"],
    ["mixed whitespace", " \n\t \r\n "],
  ];

  const nonString: Array<[string, unknown]> = [
    ["a number", 42],
    ["zero", 0],
    ["true", true],
    ["false", false],
    ["null", null],
    ["an object", { steps: ["pnpm test"] }],
    ["an empty object", {}],
    ["an array", ["pnpm test", "pnpm lint"]],
    ["an empty array", []],
  ];

  it.each([...blank, ...nonString])(
    "omits a testPlan that is %s, and still parses a valid done outcome",
    (_label, value) => {
      const outcome = asDone(
        parseAgentResult(doc({ status: "done", summary: "Shipped it.", testPlan: value })),
      );

      expect(outcome.summary).toBe("Shipped it.");
      expect("testPlan" in outcome).toBe(false);
      expect(outcome.testPlan).toBeUndefined();
    },
  );

  it("parses identically to the same document with no testPlan key at all", () => {
    const withoutKey = parseAgentResult(doc({ status: "done", summary: "Shipped it." }));

    for (const [, value] of [...blank, ...nonString]) {
      expect(
        parseAgentResult(doc({ status: "done", summary: "Shipped it.", testPlan: value })),
      ).toStrictEqual(withoutKey);
    }
  });
});

describe("parseAgentResult: no other status gains a test plan", () => {
  const others: Array<[string, Record<string, unknown>]> = [
    ["blocked", { status: "blocked", questions: "Which package should own this?" }],
    ["failed", { status: "failed", error: "The gate failed on typecheck." }],
    ["noop", { status: "noop" }],
    ["noop with a reason", { status: "noop", reason: "Nothing left to do." }],
    ["an unrecognized status", { status: "finished", summary: "S" }],
    ["a missing status", { summary: "S" }],
  ];

  it.each(others)("adding a testPlan changes nothing for %s", (_label, base) => {
    const plain = parseAgentResult(doc(base));
    const withPlan = parseAgentResult(doc({ ...base, testPlan: "pnpm test -- prBody" }));

    expect(withPlan).toStrictEqual(plain);
    expect("testPlan" in withPlan).toBe(false);
  });

  it.each(others)("a blank testPlan also changes nothing for %s", (_label, base) => {
    expect(parseAgentResult(doc({ ...base, testPlan: "   " }))).toStrictEqual(
      parseAgentResult(doc(base)),
    );
  });

  it("keeps the noop reason intact when a testPlan rides along", () => {
    const outcome = parseAgentResult(
      doc({ status: "noop", reason: "Already fixed upstream.", testPlan: "pnpm test" }),
    );

    expect(outcome).toStrictEqual(
      parseAgentResult(doc({ status: "noop", reason: "Already fixed upstream." })),
    );
    expect(outcome.status).toBe("noop");
  });
});
