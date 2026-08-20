import { describe, expect, it } from "vitest";
import { extractPlaceholders } from "../../src/init/drift.js";

/**
 * Oracle: the spec for `ghostrail init --update` (TJ-1534).
 *
 * "Every distinct `{{name}}` in the text, where `name` is one or more ASCII
 * letters, digits, or underscores with no surrounding spaces. Returned sorted
 * and deduplicated... Never throws. Deterministic. An empty text yields an
 * empty array."
 */

/** The spec's "sorted and deduplicated, so the result is a set with a stable order". */
function expectSortedUnique(values: string[]): void {
  expect(Array.isArray(values)).toBe(true);
  expect(values).toEqual([...values].sort());
  expect(new Set(values).size).toBe(values.length);
}

describe("extractPlaceholders: nothing to find", () => {
  it("yields an empty array for empty text", () => {
    expect(extractPlaceholders("")).toEqual([]);
  });

  it("yields an empty array for prose with no braces at all", () => {
    expect(extractPlaceholders("Resolve the issue and report the result.")).toEqual([]);
  });

  it("ignores a single brace", () => {
    expect(extractPlaceholders("a { b } c")).toEqual([]);
  });

  it("ignores single-brace interpolation like {id}", () => {
    expect(extractPlaceholders("the value is {id} today")).toEqual([]);
  });

  it("ignores a lone opening run of braces", () => {
    expect(extractPlaceholders("trailing {{")).toEqual([]);
  });

  it("ignores an unterminated placeholder", () => {
    expect(extractPlaceholders("the issue {{id and nothing else")).toEqual([]);
  });

  it("ignores a half-closed placeholder ({{id})", () => {
    expect(extractPlaceholders("{{id}")).toEqual([]);
  });

  it("ignores a half-opened placeholder ({id}})", () => {
    expect(extractPlaceholders("{id}}")).toEqual([]);
  });

  it("ignores JSON-ish braces that never double up", () => {
    expect(extractPlaceholders('{ "status": "done", "reason": "x" }')).toEqual([]);
  });
});

describe("extractPlaceholders: the space rule", () => {
  it("does not count {{ name }}, which the renderer never substitutes", () => {
    expect(extractPlaceholders("Title: {{ name }}")).toEqual([]);
  });

  it("does not count a leading inner space", () => {
    expect(extractPlaceholders("Title: {{ name}}")).toEqual([]);
  });

  it("does not count a trailing inner space", () => {
    expect(extractPlaceholders("Title: {{name }}")).toEqual([]);
  });

  it("does not count a placeholder broken across a newline", () => {
    expect(extractPlaceholders("{{na\nme}}")).toEqual([]);
  });

  it("does not count an inner tab", () => {
    expect(extractPlaceholders("{{\tname\t}}")).toEqual([]);
  });

  it("still finds the tight one when a spaced one sits beside it", () => {
    expect(extractPlaceholders("{{ description }} and {{description}}")).toEqual(["description"]);
  });
});

describe("extractPlaceholders: the name rule", () => {
  it("does not count an empty name", () => {
    expect(extractPlaceholders("{{}}")).toEqual([]);
  });

  it("does not count a name that is only spaces", () => {
    expect(extractPlaceholders("{{  }}")).toEqual([]);
  });

  it("does not count a hyphenated name", () => {
    expect(extractPlaceholders("{{my-name}}")).toEqual([]);
  });

  it("does not count a dotted name", () => {
    expect(extractPlaceholders("{{a.b}}")).toEqual([]);
  });

  it("does not count a name with a colon or a slash", () => {
    expect(extractPlaceholders("{{a:b}} {{a/b}}")).toEqual([]);
  });

  it("does not count a non-ASCII name", () => {
    expect(extractPlaceholders("{{café}} {{名前}}")).toEqual([]);
  });

  it("counts digits, underscores, and mixed-case runs", () => {
    const result = extractPlaceholders("{{_}} {{123}} {{test_Plan2}} {{_leading}}");
    expectSortedUnique(result);
    expect(new Set(result)).toEqual(new Set(["_", "123", "test_Plan2", "_leading"]));
  });

  it("counts a single-character name", () => {
    expect(extractPlaceholders("{{a}}")).toEqual(["a"]);
  });
});

describe("extractPlaceholders: nested and adjacent runs", () => {
  it("reads {{{id}}} as {{id}}", () => {
    expect(extractPlaceholders("{{{id}}}")).toEqual(["id"]);
  });

  it("reads {{{{id}}}} as {{id}}", () => {
    expect(extractPlaceholders("{{{{id}}}}")).toEqual(["id"]);
  });

  it("reads {{{}}} as nothing, because the only inner pair is empty", () => {
    expect(extractPlaceholders("{{{}}}")).toEqual([]);
  });

  it("reads a trailing extra brace as the plain placeholder", () => {
    expect(extractPlaceholders("{{a}}}")).toEqual(["a"]);
  });

  it("finds a placeholder that follows an unterminated open run", () => {
    expect(extractPlaceholders("{{a{{b}}")).toEqual(["b"]);
  });

  it("finds adjacent placeholders with no separator", () => {
    expect(extractPlaceholders("{{a}}{{b}}{{c}}")).toEqual(["a", "b", "c"]);
  });
});

describe("extractPlaceholders: case is significant", () => {
  it("treats {{ID}} and {{id}} as different entries", () => {
    const result = extractPlaceholders("{{ID}} {{id}} {{Id}}");
    expectSortedUnique(result);
    expect(new Set(result)).toEqual(new Set(["ID", "Id", "id"]));
  });

  it("preserves the exact casing of a camelCase name", () => {
    expect(extractPlaceholders("{{testPlan}}")).toEqual(["testPlan"]);
  });
});

describe("extractPlaceholders: set semantics and order", () => {
  it("deduplicates a repeated placeholder", () => {
    expect(extractPlaceholders("{{id}} then {{id}} then {{id}}")).toEqual(["id"]);
  });

  it("deduplicates across lines", () => {
    expect(extractPlaceholders("{{id}}\nline two {{id}}\nline three {{id}}")).toEqual(["id"]);
  });

  it("sorts the result ascending", () => {
    expect(extractPlaceholders("{{zeta}} {{alpha}} {{mid}}")).toEqual(["alpha", "mid", "zeta"]);
  });

  it("sorts names that mix underscores, digits, and letters", () => {
    const result = extractPlaceholders("{{a1}} {{_x}} {{A1}} {{z0}}");
    expectSortedUnique(result);
    expect(new Set(result)).toEqual(new Set(["a1", "_x", "A1", "z0"]));
  });
});

describe("extractPlaceholders: real prompt shapes", () => {
  it("finds placeholders inside a fenced code block (the spec exempts nothing)", () => {
    const text = [
      "Write the result document:",
      "",
      "```json",
      '{ "status": "done", "issue": "{{id}}" }',
      "```",
      "",
      "The title is {{title}}.",
    ].join("\n");
    expect(extractPlaceholders(text)).toEqual(["id", "title"]);
  });

  it("finds placeholders inside inline code spans", () => {
    expect(extractPlaceholders("Use `{{description}}` in your prompt.")).toEqual(["description"]);
  });

  it("collects the whole set from a multi-line prompt", () => {
    const text = [
      "# Resolve {{id}}",
      "",
      "Title: {{title}}",
      "Description: {{description}}",
      "",
      "Repeat: {{id}} once more, and {{ id }} which does not fire.",
    ].join("\n");
    expect(extractPlaceholders(text)).toEqual(["description", "id", "title"]);
  });
});

describe("extractPlaceholders: never throws, deterministic", () => {
  const hostile: Array<[string, string]> = [
    ["a NUL byte", `a${String.fromCharCode(0)}{{id}} b`],
    ["a lone high surrogate", "\uD800{{id}}"],
    ["a lone low surrogate", "{{id}}\uDFFF"],
    ["a long run of open braces", "{".repeat(5000)],
    ["a long run of closing braces", "}".repeat(5000)],
    ["many empty placeholders", "{{}}".repeat(2000)],
    ["deeply nested braces", `${"{".repeat(500)}id${"}".repeat(500)}`],
    ["ANSI escape sequences", `${String.fromCharCode(27)}[31m{{a}}${String.fromCharCode(27)}[0m`],
    ["a very long name", `{{${"a".repeat(10000)}}}`],
  ];

  for (const [label, text] of hostile) {
    it(`returns a sorted, unique array of names for ${label}`, () => {
      let result: string[] | undefined;
      expect(() => {
        result = extractPlaceholders(text);
      }).not.toThrow();
      expectSortedUnique(result as string[]);
      for (const name of result as string[]) {
        expect(name).toMatch(/^[A-Za-z0-9_]+$/);
      }
    });
  }

  it("returns the same result when called twice on the same text", () => {
    const text = "x {{b}} y {{a}} z {{ c }} {{a}}";
    expect(extractPlaceholders(text)).toEqual(extractPlaceholders(text));
  });

  it("is not sensitive to a previous call on different text", () => {
    const first = extractPlaceholders("{{one}} {{two}}");
    extractPlaceholders("{{three}}");
    expect(extractPlaceholders("{{one}} {{two}}")).toEqual(first);
  });
});

describe("extractPlaceholders: undetermined by the spec", () => {
  // The spec now pins this: the array is fresh on every call and owned by the
  // caller, so nothing is cached or shared between calls.
  it("returns a fresh, caller-owned array on every call", () => {
    const text = "{{beta}} {{alpha}}";
    const first = extractPlaceholders(text);
    const second = extractPlaceholders(text);

    expect(first).not.toBe(second);
    expect(first).toEqual(second);

    first.push("mutated");
    expect(extractPlaceholders(text)).toEqual(["alpha", "beta"]);
  });
});
