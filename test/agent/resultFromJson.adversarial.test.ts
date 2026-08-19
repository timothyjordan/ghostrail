import { describe, expect, it } from "vitest";
import { resultFromJson } from "../../src/agent/failure.js";

/**
 * Oracle: the spec for TJ-1528.
 *
 *   "Returns the trimmed non-empty `result` string of the whole text parsed as
 *    JSON, else of the last non-empty line parsed as JSON, else `undefined`.
 *    Never throws."
 *
 * and, from `describeSilentRun` rule 1:
 *
 *   "Two shapes count, tried in this order: the whole of `stdout` parsed as one
 *    JSON object (`--output-format json`), then its **last non-empty line**
 *    parsed as one JSON object (`stream-json`)."
 *
 * Everything below is derived from those two sentences only.
 *
 * Note on the precedence pair: the spec orders whole-text before last-line, but
 * the two can only disagree when the whole text fails to parse. Any multi-line
 * text that parses as one JSON object ends on a fragment like `}` or `]}`, which
 * is never a standalone object, so a "both parse, different answers" input is not
 * constructible. Precedence is therefore exercised in the two reachable
 * directions: whole-text wins when the last line is not parseable on its own, and
 * the last line is consulted only when the whole text fails.
 */

describe("resultFromJson: the whole text parsed as JSON (--output-format json)", () => {
  it("reads `result` from a pretty-printed envelope whose last line is just `}`", () => {
    const stdout = ["{", '  "type": "result",', '  "result": "All done."', "}"].join("\n");
    expect(resultFromJson(stdout)).toBe("All done.");
  });

  it("reads `result` from a single-line envelope", () => {
    expect(resultFromJson('{"type":"result","result":"nothing to do"}')).toBe("nothing to do");
  });

  it("tolerates leading and trailing whitespace and newlines around the envelope", () => {
    expect(resultFromJson('\n\n   {"result":"padded envelope"}   \n\n')).toBe("padded envelope");
  });

  it("trims the result value itself", () => {
    expect(resultFromJson('{"result":"   spaced out   "}')).toBe("spaced out");
  });

  it("trims newlines and tabs off the result value", () => {
    expect(resultFromJson('{"result":"\\n\\t closing statement \\n"}')).toBe("closing statement");
  });

  it("keeps newlines that are interior to the result value", () => {
    expect(resultFromJson('{"result":"line one\\nline two"}')).toBe("line one\nline two");
  });

  it("preserves non-ascii content", () => {
    expect(resultFromJson('{"result":"reussi ✅ 完了"}')).toBe("reussi ✅ 完了");
  });

  it("does not truncate a long result (the 500-char bound belongs to the callers)", () => {
    const long = "x".repeat(600);
    const out = resultFromJson(JSON.stringify({ result: long }));
    expect(out).toBe(long);
    expect(out).toHaveLength(600);
  });

  it("takes the last value when JSON.parse resolves duplicate `result` keys", () => {
    expect(resultFromJson('{"result":"first","result":"second"}')).toBe("second");
  });
});

describe("resultFromJson: `result` values that do not count", () => {
  it("returns undefined for an empty-string result rather than the empty string", () => {
    expect(resultFromJson('{"result":""}')).toBeUndefined();
  });

  it("returns undefined for a whitespace-only result rather than the empty string", () => {
    expect(resultFromJson('{"result":"   \\n\\t  "}')).toBeUndefined();
  });

  it("returns undefined for a numeric result", () => {
    expect(resultFromJson('{"result":42}')).toBeUndefined();
  });

  it("returns undefined for a zero result (falsy, but still not a string)", () => {
    expect(resultFromJson('{"result":0}')).toBeUndefined();
  });

  it("returns undefined for a boolean result", () => {
    expect(resultFromJson('{"result":true}')).toBeUndefined();
  });

  it("returns undefined for a null result", () => {
    expect(resultFromJson('{"result":null}')).toBeUndefined();
  });

  it("returns undefined for an object result", () => {
    expect(resultFromJson('{"result":{"text":"nested"}}')).toBeUndefined();
  });

  it("returns undefined for an array result", () => {
    expect(resultFromJson('{"result":["a","b"]}')).toBeUndefined();
  });

  it("returns undefined when the envelope has no `result` key at all", () => {
    expect(
      resultFromJson('{"type":"result","subtype":"success","is_error":false}'),
    ).toBeUndefined();
  });

  it("does not reach into a nested `result`", () => {
    expect(resultFromJson('{"data":{"result":"buried"}}')).toBeUndefined();
  });
});

describe("resultFromJson: top-level JSON that is not an object", () => {
  it("returns undefined for a top-level array", () => {
    expect(resultFromJson('[{"result":"in an array"}]')).toBeUndefined();
  });

  it("returns undefined for a bare JSON string", () => {
    expect(resultFromJson('"just a quoted string"')).toBeUndefined();
  });

  it("returns undefined for a top-level null without throwing", () => {
    expect(() => resultFromJson("null")).not.toThrow();
    expect(resultFromJson("null")).toBeUndefined();
  });

  it("returns undefined for a top-level number", () => {
    expect(resultFromJson("42")).toBeUndefined();
  });

  it("returns undefined for a top-level boolean", () => {
    expect(resultFromJson("false")).toBeUndefined();
  });
});

describe("resultFromJson: the last non-empty line (stream-json / JSONL)", () => {
  it("reads the final envelope of a JSONL stream", () => {
    const stdout = [
      '{"type":"system","subtype":"init"}',
      '{"type":"assistant","message":{"content":"thinking"}}',
      '{"type":"result","result":"wrote nothing, the branch was already green"}',
    ].join("\n");
    expect(resultFromJson(stdout)).toBe("wrote nothing, the branch was already green");
  });

  it("skips blank lines that follow the final envelope", () => {
    const stdout = '{"type":"system"}\n{"type":"result","result":"final word"}\n\n\n';
    expect(resultFromJson(stdout)).toBe("final word");
  });

  it("skips whitespace-only lines that follow the final envelope", () => {
    // The spec says "last non-empty line". Every other rule in this spec treats a
    // whitespace-only string as empty (results, stderr, stdout are all judged on
    // their trimmed form), so a line of spaces is read as empty here too.
    const stdout = '{"type":"system"}\n{"type":"result","result":"final word"}\n   \n\t\n';
    expect(resultFromJson(stdout)).toBe("final word");
  });

  it("handles CRLF line endings", () => {
    const stdout = '{"type":"system"}\r\n{"type":"result","result":"crlf final"}\r\n';
    expect(resultFromJson(stdout)).toBe("crlf final");
  });

  it("trims the result taken from the last line", () => {
    expect(resultFromJson('{"type":"system"}\n{"result":"  trimmed on the last line  "}')).toBe(
      "trimmed on the last line",
    );
  });

  it("returns undefined when only an EARLIER line carries a result", () => {
    const stdout = [
      '{"type":"result","result":"said early, not last"}',
      '{"type":"system","subtype":"teardown"}',
    ].join("\n");
    expect(resultFromJson(stdout)).toBeUndefined();
  });

  it("returns undefined when the last line's result is empty even though an earlier line has one", () => {
    const stdout = '{"result":"said early"}\n{"type":"result","result":""}';
    expect(resultFromJson(stdout)).toBeUndefined();
  });

  it("returns undefined when the last non-empty line is not JSON, ignoring earlier envelopes", () => {
    const stdout = '{"type":"result","result":"said early"}\nnot json at all';
    expect(resultFromJson(stdout)).toBeUndefined();
  });

  it("returns undefined when the last non-empty line is valid JSON but not an object", () => {
    expect(resultFromJson('{"result":"said early"}\nnull')).toBeUndefined();
    expect(resultFromJson('{"result":"said early"}\n["result","x"]')).toBeUndefined();
    expect(resultFromJson('{"result":"said early"}\n"a bare string"')).toBeUndefined();
  });

  it("returns undefined when the last non-empty line is an empty object", () => {
    expect(resultFromJson('{"result":"said early"}\n{}')).toBeUndefined();
  });

  it("reads the last line even when earlier lines are unparseable noise", () => {
    const stdout = 'warning: something\n<<< truncated >>>\n{"result":"still spoke"}';
    expect(resultFromJson(stdout)).toBe("still spoke");
  });
});

describe("resultFromJson: nothing to read", () => {
  it("returns undefined for the empty string", () => {
    expect(resultFromJson("")).toBeUndefined();
  });

  it("returns undefined for whitespace only", () => {
    expect(resultFromJson("   \t  ")).toBeUndefined();
  });

  it("returns undefined for newlines only", () => {
    expect(resultFromJson("\n\n\n")).toBeUndefined();
  });

  it("returns undefined for plain prose", () => {
    expect(resultFromJson("the agent said nothing useful")).toBeUndefined();
  });

  it("returns undefined for truncated JSON", () => {
    expect(resultFromJson('{"type":"result","result":"cut off mid')).toBeUndefined();
  });

  it("returns undefined for a JSON fragment that is only a closing brace", () => {
    expect(resultFromJson("}")).toBeUndefined();
  });
});

describe("resultFromJson: robustness and purity", () => {
  const hostile: string[] = [
    "",
    " ",
    "\n",
    "\r\n\r\n",
    "\t",
    "null",
    "undefined",
    "NaN",
    "[",
    "{",
    "}",
    "{}",
    "[]",
    '{"result"',
    '{"result":}',
    '{"result":"unterminated',
    "not json\nstill not json",
    '{"result":"ok"}\n{',
    "{".repeat(200),
    `{"result":"${"y".repeat(5000)}"}`,
    '{"__proto__":{"result":"polluted"}}',
    '{"result":"tab\\tinside"}',
  ];

  it("never throws, for any input", () => {
    for (const input of hostile) {
      expect(() => resultFromJson(input), `input: ${JSON.stringify(input)}`).not.toThrow();
    }
  });

  it("returns either a non-empty trimmed string or undefined, never an empty string", () => {
    for (const input of hostile) {
      const out = resultFromJson(input);
      if (out !== undefined) {
        expect(typeof out).toBe("string");
        expect(out).toBe(out.trim());
        expect(out.length).toBeGreaterThan(0);
      }
    }
  });

  it("is deterministic: repeated calls on the same input agree", () => {
    const inputs = [
      '{"result":"stable"}',
      '{"a":1}\n{"result":"stable last line"}',
      "garbage",
      "",
      ...hostile,
    ];
    for (const input of inputs) {
      expect(resultFromJson(input)).toEqual(resultFromJson(input));
    }
  });

  it("does not pollute Object.prototype via a `__proto__` key in the envelope", () => {
    resultFromJson('{"__proto__":{"result":"polluted"}}');
    expect(({} as Record<string, unknown>).result).toBeUndefined();
  });
});
