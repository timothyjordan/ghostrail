import { describe, expect, it } from "vitest";
import { extractResultFields } from "../../src/init/drift.js";

/**
 * Oracle: the spec for `ghostrail init --update` (TJ-1534).
 *
 * "Every distinct JSON key named on a line that also mentions `"status"`. This
 * scopes the scan to the result-document examples the prompts document, so
 * prose elsewhere in the file cannot contribute a field. A key is `"name":`
 * with `name` one or more ASCII letters, digits, or underscores. `status`
 * itself is excluded... Returned sorted and deduplicated. Never throws.
 * Deterministic. An empty text yields an empty array."
 */

/** The spec's "sorted and deduplicated". */
function expectSortedUnique(values: string[]): void {
  expect(Array.isArray(values)).toBe(true);
  expect(values).toEqual([...values].sort());
  expect(new Set(values).size).toBe(values.length);
}

describe("extractResultFields: nothing to find", () => {
  it("yields an empty array for empty text", () => {
    expect(extractResultFields("")).toEqual([]);
  });

  it("yields an empty array for prose with no JSON at all", () => {
    expect(extractResultFields("Report what you did when you are finished.")).toEqual([]);
  });

  it('ignores a JSON object that never mentions "status"', () => {
    expect(extractResultFields('{ "testPlan": "run the suite", "reason": "why" }')).toEqual([]);
  });

  it("yields nothing for a status line that names no other key", () => {
    expect(extractResultFields('{ "status": "done" }')).toEqual([]);
  });

  it('yields nothing for a prose line that mentions "status" but names no key', () => {
    expect(extractResultFields('The "status" field is required on every result.')).toEqual([]);
  });
});

describe("extractResultFields: the line-scoping rule", () => {
  it('ignores a key on a line of its own when "status" is on another line', () => {
    const text = ["{", '  "status": "done",', '  "testPlan": "run the suite"', "}"].join("\n");
    expect(extractResultFields(text)).toEqual([]);
  });

  it('picks up a key that shares its line with "status"', () => {
    expect(extractResultFields('{ "status": "done", "testPlan": "run the suite" }')).toEqual([
      "testPlan",
    ]);
  });

  it("picks up every key on one status line", () => {
    const result = extractResultFields(
      '{ "status": "done", "summary": "what changed", "testPlan": "how to verify" }',
    );
    expectSortedUnique(result);
    expect(new Set(result)).toEqual(new Set(["summary", "testPlan"]));
  });

  it("merges keys across several status lines", () => {
    const text = [
      '{ "status": "done", "testPlan": "how to verify" }',
      "and when there is nothing to do:",
      '{ "status": "noop", "reason": "why nothing was done" }',
    ].join("\n");
    expect(extractResultFields(text)).toEqual(["reason", "testPlan"]);
  });

  it("takes keys only from the status lines when both kinds are present", () => {
    const text = [
      '{ "issue": "TJ-1", "branch": "main" }',
      '{ "status": "done", "reason": "why" }',
      '{ "notes": "prose about the result document" }',
    ].join("\n");
    expect(extractResultFields(text)).toEqual(["reason"]);
  });

  it("keeps the scoping across CRLF line endings", () => {
    const text = '{ "status": "done", "reason": "why" }\r\n{ "testPlan": "ignored" }\r\n';
    expect(extractResultFields(text)).toEqual(["reason"]);
  });

  it('needs the quoted literal, so "statusCode" alone does not scope a line', () => {
    expect(extractResultFields('{ "statusCode": 200, "reason": "why" }')).toEqual([]);
  });

  it("needs the quotes, so an unquoted status key does not scope a line", () => {
    expect(extractResultFields('{ status: "done", "reason": "why" }')).toEqual([]);
  });

  it('scopes a line where "status" appears as a value rather than a key', () => {
    expect(extractResultFields('{ "note": "status" }')).toEqual(["note"]);
  });
});

describe("extractResultFields: status itself is excluded", () => {
  it("never reports status from a plain example", () => {
    expect(extractResultFields('{ "status": "done", "reason": "why" }')).toEqual(["reason"]);
  });

  it("never reports status even when it is the only key on many lines", () => {
    const text = ['{ "status": "done" }', '{ "status": "noop" }', '{ "status": "blocked" }'].join(
      "\n",
    );
    expect(extractResultFields(text)).toEqual([]);
  });

  it("excludes only the exact name, so statusCode on a status line still counts", () => {
    expect(extractResultFields('{ "status": "done", "statusCode": 2 }')).toEqual(["statusCode"]);
  });
});

describe("extractResultFields: the key shape", () => {
  it("tolerates whitespace between the key and its colon", () => {
    expect(extractResultFields('{ "status" : "done", "reason" : "why" }')).toEqual(["reason"]);
  });

  it("tolerates a tab between the key and its colon", () => {
    expect(extractResultFields('{ "status":\t"done", "reason"\t: "why" }')).toEqual(["reason"]);
  });

  it("accepts digits and underscores in a key name", () => {
    const result = extractResultFields('{ "status": "done", "test_plan": 1, "attempt2": 2 }');
    expectSortedUnique(result);
    expect(new Set(result)).toEqual(new Set(["test_plan", "attempt2"]));
  });

  it("rejects a hyphenated, dotted, or spaced key name", () => {
    const text = '{ "status": "done", "test-plan": 1, "test.plan": 2, "test plan": 3 }';
    expect(extractResultFields(text)).toEqual([]);
  });

  it("rejects an empty key name", () => {
    expect(extractResultFields('{ "status": "done", "": 1 }')).toEqual([]);
  });

  it("rejects a non-ASCII key name", () => {
    expect(extractResultFields('{ "status": "done", "résumé": 1, "計画": 2 }')).toEqual([]);
  });

  it("needs the colon, so a bare quoted word on a status line is not a key", () => {
    expect(extractResultFields('{ "status": "done" } mentions "testPlan" in passing')).toEqual([]);
  });
});

describe("extractResultFields: set semantics and order", () => {
  it("deduplicates a key repeated on one line", () => {
    expect(extractResultFields('{ "status": "done", "reason": 1, "reason": 2 }')).toEqual([
      "reason",
    ]);
  });

  it("deduplicates a key repeated across status lines", () => {
    const text = [
      '{ "status": "done", "reason": "a" }',
      '{ "status": "noop", "reason": "b" }',
    ].join("\n");
    expect(extractResultFields(text)).toEqual(["reason"]);
  });

  it("sorts the result ascending", () => {
    const text = '{ "status": "done", "zeta": 1, "alpha": 2, "mid": 3 }';
    expect(extractResultFields(text)).toEqual(["alpha", "mid", "zeta"]);
  });
});

describe("extractResultFields: a real prompt shape", () => {
  it("collects the fields from the fenced result-document examples", () => {
    const text = [
      "When you finish, write a result document.",
      "",
      "Done looks like this:",
      "",
      "```json",
      '{ "status": "done", "summary": "what changed", "testPlan": "how to verify" }',
      "```",
      "",
      "Nothing to do looks like this:",
      "",
      "```json",
      '{ "status": "noop", "reason": "why nothing was done" }',
      "```",
      "",
      "Keep the summary short.",
    ].join("\n");
    expect(extractResultFields(text)).toEqual(["reason", "summary", "testPlan"]);
  });
});

describe("extractResultFields: never throws, deterministic", () => {
  const hostile: Array<[string, string]> = [
    ["an unbalanced quote", '{ "status": "done", "reason: 1 }'],
    ["a NUL byte", `{ "status": "done",${String.fromCharCode(0)} "reason": 1 }`],
    ["a lone high surrogate", '\uD800{ "status": "done", "reason": 1 }'],
    ["a lone low surrogate", '{ "status": "done", "reason": 1 }\uDFFF'],
    ["a long run of quotes", '"'.repeat(5000)],
    ["a long run of colons", ":".repeat(5000)],
    ["many status lines", '{ "status": "done", "reason": 1 }\n'.repeat(2000)],
    ["a very long key name", `{ "status": "done", "${"a".repeat(10000)}": 1 }`],
    ["no newline at all", '{ "status": "done", "reason": 1 }'.repeat(500)],
  ];

  for (const [label, text] of hostile) {
    it(`returns a sorted, unique array of key names for ${label}`, () => {
      let result: string[] | undefined;
      expect(() => {
        result = extractResultFields(text);
      }).not.toThrow();
      expectSortedUnique(result as string[]);
      for (const field of result as string[]) {
        expect(field).toMatch(/^[A-Za-z0-9_]+$/);
        expect(field).not.toBe("status");
      }
    });
  }

  it("returns the same result when called twice on the same text", () => {
    const text = '{ "status": "done", "testPlan": 1 }\n{ "reason": 2 }';
    expect(extractResultFields(text)).toEqual(extractResultFields(text));
  });

  it("is not sensitive to a previous call on different text", () => {
    const first = extractResultFields('{ "status": "done", "one": 1 }');
    extractResultFields('{ "status": "noop", "two": 2 }');
    expect(extractResultFields('{ "status": "done", "one": 1 }')).toEqual(first);
  });
});

describe("extractResultFields: undetermined by the spec", () => {
  // The spec now pins this: everything is literal and case-sensitive, because
  // the documents these prompts describe are real JSON with a lowercase key.
  it('does not scope a line that mentions "Status" rather than "status"', () => {
    expect(extractResultFields('{ "Status": "done", "testPlan": "run it" }')).toEqual([]);
  });

  it('reports a key literally named "Status", which is not the discriminator', () => {
    expect(extractResultFields('{ "status": "done", "Status": "x" }')).toEqual(["Status"]);
  });

  // The spec now pins this: the scan is line-bounded, so a key and its colon
  // must share the line with the "status" mention.
  it("ignores a key whose colon sits on the next line", () => {
    expect(extractResultFields('{ "status": "done", "reason"\n: "why" }')).toEqual([]);
  });
});
