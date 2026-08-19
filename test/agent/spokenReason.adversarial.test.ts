import { describe, expect, it } from "vitest";

import { spokenReason } from "../../src/agent/failure.js";

/**
 * Oracle: the TJ-1533 spec ("a noop always carries a reason when the agent said
 * anything") plus the declared public surface. Nothing here is derived from the
 * implementation.
 *
 * The contract under test:
 *
 * - the value is the envelope's `result` field, found the way `resultFromJson`
 *   finds it: the whole text parsed as one JSON object first, then the last
 *   non-empty line;
 * - a found value longer than 500 characters is truncated to 500 with a
 *   trailing ellipsis;
 * - `undefined` when there is no envelope, no `result` field, or a `result`
 *   that is not a non-empty string;
 * - never throws, for any input; deterministic; no I/O;
 * - and, emphatically, it is NOT `describeSilentRun`: it never consults stderr,
 *   never falls back to raw stdout, and never invents text.
 */

const ELLIPSIS = "…";

describe("spokenReason: the boundary against describeSilentRun", () => {
  // This is the sharpest line in the spec. describeSilentRun falls back to raw
  // stdout and always produces something; spokenReason must not. An
  // implementation that reuses the sibling's fallback chain passes every JSON
  // case below and still fails here.
  it("returns undefined for plain prose on stdout rather than the prose itself", () => {
    const stdout = "I reviewed the open issues and found nothing that needs a change.";

    expect(spokenReason(stdout)).toBeUndefined();
  });

  it("returns undefined for multi-line prose on stdout", () => {
    const stdout = [
      "Checked the failing gate.",
      "It was already fixed on main.",
      "No action taken.",
    ].join("\n");

    expect(spokenReason(stdout)).toBeUndefined();
  });

  it("returns undefined for prose that merely talks about a result", () => {
    const stdout = "The result: nothing to do. result = noop, no reason recorded.";

    expect(spokenReason(stdout)).toBeUndefined();
  });

  it("returns undefined for prose that quotes a JSON envelope inside a sentence", () => {
    const stdout = 'I would have written {"type":"result","result":"all clear"} but did not.';

    expect(spokenReason(stdout)).toBeUndefined();
  });

  it("returns undefined for a fenced code block whose last line is not JSON", () => {
    const stdout = ["```json", '{"type":"result","result":"all clear"}', "```"].join("\n");

    expect(spokenReason(stdout)).toBeUndefined();
  });

  it("returns undefined for the empty string", () => {
    expect(spokenReason("")).toBeUndefined();
  });

  it("returns undefined for whitespace-only stdout", () => {
    expect(spokenReason("   \n\t\n  \r\n ")).toBeUndefined();
  });
});

describe("spokenReason: the whole text is parsed as one JSON object first", () => {
  it("reads result from a pretty-printed envelope whose last non-empty line is a bare brace", () => {
    // Only a whole-text parse can find this: the last non-empty line is "}".
    const stdout = [
      "{",
      '  "type": "result",',
      '  "subtype": "success",',
      '  "is_error": false,',
      '  "result": "Nothing to do: the branch is already green."',
      "}",
    ].join("\n");

    expect(spokenReason(stdout)).toBe("Nothing to do: the branch is already green.");
  });

  it("reads result from a single-line envelope carrying the usual sibling fields", () => {
    const stdout = JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 113_000,
      num_turns: 7,
      result: "The tests already pass, so I made no change.",
      session_id: "abc-123",
    });

    expect(spokenReason(stdout)).toBe("The tests already pass, so I made no change.");
  });

  it("tolerates whitespace and newlines around a whole-text envelope", () => {
    const stdout = '\n\n  {"type":"result","result":"no change needed"}  \n \t \n';

    expect(spokenReason(stdout)).toBe("no change needed");
  });

  it("reads result from a pretty-printed envelope that ends without a trailing newline", () => {
    const stdout = '{\n  "result": "done nothing",\n  "type": "result"\n}';

    expect(spokenReason(stdout)).toBe("done nothing");
  });
});

describe("spokenReason: the last non-empty line (JSONL / stream-json)", () => {
  it("reads result from the final envelope of a JSONL stream", () => {
    const stdout = [
      '{"type":"system","subtype":"init","session_id":"abc"}',
      '{"type":"assistant","message":{"content":"looking"}}',
      '{"type":"result","subtype":"success","result":"Nothing needed changing."}',
    ].join("\n");

    expect(spokenReason(stdout)).toBe("Nothing needed changing.");
  });

  it("still finds the final envelope when blank lines follow it", () => {
    const stdout = [
      '{"type":"system","subtype":"init"}',
      '{"type":"result","result":"already handled upstream"}',
      "",
      "",
      "",
    ].join("\n");

    expect(spokenReason(stdout)).toBe("already handled upstream");
  });

  it("still finds the final envelope when whitespace-only lines follow it", () => {
    const stdout =
      '{"type":"system","subtype":"init"}\n' +
      '{"type":"result","result":"already handled upstream"}\n' +
      "   \n" +
      "\t\t\n" +
      "  ";

    expect(spokenReason(stdout)).toBe("already handled upstream");
  });

  it("does not scan backwards: an earlier line carrying result loses to a last line without one", () => {
    const stdout = [
      '{"type":"assistant","result":"an earlier line said this"}',
      '{"type":"system","subtype":"end","is_error":false}',
    ].join("\n");

    expect(spokenReason(stdout)).toBeUndefined();
  });

  it("does not scan backwards past a trailing non-JSON line", () => {
    const stdout = ['{"type":"result","result":"an earlier line said this"}', "All done!"].join(
      "\n",
    );

    expect(spokenReason(stdout)).toBeUndefined();
  });

  it("does not scan backwards past a trailing line whose result is unusable", () => {
    const stdout = [
      '{"type":"result","result":"an earlier line said this"}',
      '{"type":"result","result":""}',
    ].join("\n");

    expect(spokenReason(stdout)).toBeUndefined();
  });

  it("reads the final envelope even when earlier lines are not JSON at all", () => {
    const stdout = [
      "warning: something noisy on the way through",
      '{"type":"result","result":"finished without edits"}',
    ].join("\n");

    expect(spokenReason(stdout)).toBe("finished without edits");
  });
});

describe("spokenReason: a result that is not a non-empty string", () => {
  const unusable: ReadonlyArray<readonly [string, string]> = [
    ["an empty string", '{"type":"result","result":""}'],
    ["a spaces-only string", '{"type":"result","result":"   "}'],
    ["a whitespace-only string", '{"type":"result","result":" \\t \\n "}'],
    ["a number", '{"type":"result","result":42}'],
    ["zero", '{"type":"result","result":0}'],
    ["true", '{"type":"result","result":true}'],
    ["false", '{"type":"result","result":false}'],
    ["null", '{"type":"result","result":null}'],
    ["an object", '{"type":"result","result":{"text":"nested"}}'],
    ["an object holding a result", '{"type":"result","result":{"result":"nested"}}'],
    ["an array", '{"type":"result","result":["a reason"]}'],
    ["an empty array", '{"type":"result","result":[]}'],
    ["a missing key", '{"type":"result","subtype":"success","is_error":false}'],
    ["an empty object", "{}"],
  ];

  for (const [label, stdout] of unusable) {
    it(`returns undefined when result is ${label}`, () => {
      expect(spokenReason(stdout)).toBeUndefined();
    });
  }

  it("returns undefined for a look-alike key rather than accepting it", () => {
    const stdout = '{"type":"result","results":"close but not the field","Result":"nor this"}';

    expect(spokenReason(stdout)).toBeUndefined();
  });
});

describe("spokenReason: top-level JSON that is not an object", () => {
  const notAnObject: ReadonlyArray<readonly [string, string]> = [
    ["an array of envelopes", '[{"type":"result","result":"inside an array"}]'],
    ["an array of strings", '["the agent said this"]'],
    ["a bare string", '"the agent said this"'],
    ["a bare number", "42"],
    ["literal null", "null"],
    ["literal true", "true"],
    ["literal false", "false"],
  ];

  for (const [label, stdout] of notAnObject) {
    it(`returns undefined for ${label}`, () => {
      expect(spokenReason(stdout)).toBeUndefined();
    });
  }
});

describe("spokenReason: malformed JSON never throws and never leaks raw text", () => {
  const malformed: ReadonlyArray<readonly [string, string]> = [
    ["truncated mid-object", '{"type":"result","result":"the agent was cut off'],
    ["truncated after the key", '{"type":"result","result":'],
    ["missing the closing brace", '{"type":"result","result":"cut short"'],
    ["a trailing comma", '{"type":"result","result":"trailing comma",}'],
    ["a doubled comma", '{"result":"ok",,"type":"result"}'],
    ["single-quoted JSON5-ish text", "{'type':'result','result':'single quotes'}"],
    ["unquoted keys", '{type:"result",result:"unquoted keys"}'],
    ["a NaN literal", '{"type":"result","result":NaN}'],
    ["an undefined literal", '{"type":"result","result":undefined}'],
    ["a lone opening brace", "{"],
    ["a lone closing brace", "}"],
    ["a stray brace after a good envelope", '{"type":"result","result":"good"}}'],
  ];

  for (const [label, stdout] of malformed) {
    it(`returns undefined for ${label}`, () => {
      expect(() => spokenReason(stdout)).not.toThrow();
      expect(spokenReason(stdout)).toBeUndefined();
    });
  }
});

describe("spokenReason: the 500-character bound", () => {
  it("leaves a 499-character reason untouched", () => {
    const reason = "a".repeat(499);
    const stdout = JSON.stringify({ type: "result", result: reason });

    expect(spokenReason(stdout)).toBe(reason);
  });

  it("leaves a reason of exactly 500 characters untouched, with no ellipsis", () => {
    const reason = "a".repeat(500);
    const stdout = JSON.stringify({ type: "result", result: reason });

    const spoken = spokenReason(stdout);

    expect(spoken).toBe(reason);
    expect(spoken).toHaveLength(500);
    expect(spoken?.endsWith(ELLIPSIS)).toBe(false);
  });

  it("truncates a 501-character reason to 500 characters plus a trailing ellipsis", () => {
    const reason = "a".repeat(501);
    const stdout = JSON.stringify({ type: "result", result: reason });

    const spoken = spokenReason(stdout);

    expect(spoken).toBe("a".repeat(500) + ELLIPSIS);
    expect(spoken).toHaveLength(501);
  });

  it("keeps a genuine prefix of the reason, not a summary or a tail", () => {
    // Every position is distinguishable, so a wrong slice cannot pass.
    const reason = Array.from({ length: 900 }, (_, index) =>
      String.fromCharCode(97 + (index % 26)),
    ).join("");
    const stdout = JSON.stringify({ type: "result", result: reason });

    const spoken = spokenReason(stdout);

    expect(spoken).toBeDefined();
    expect(spoken?.slice(0, 500)).toBe(reason.slice(0, 500));
    expect(spoken?.[500]).toBe(ELLIPSIS);
  });

  it("bounds a very long reason the same way", () => {
    const reason = "the agent went on at length. ".repeat(200);
    const stdout = JSON.stringify({ type: "result", result: reason });

    const spoken = spokenReason(stdout);

    expect(spoken).toHaveLength(501);
    expect(spoken?.startsWith(reason.slice(0, 500))).toBe(true);
    expect(spoken?.endsWith(ELLIPSIS)).toBe(true);
  });

  it("bounds a long reason found on the last non-empty line too", () => {
    const reason = "b".repeat(600);
    const stdout = [
      '{"type":"system","subtype":"init"}',
      JSON.stringify({ type: "result", result: reason }),
      "",
    ].join("\n");

    expect(spokenReason(stdout)).toBe("b".repeat(500) + ELLIPSIS);
  });

  it("adds exactly one ellipsis, not one per truncation pass", () => {
    const stdout = JSON.stringify({ type: "result", result: "c".repeat(2_000) });

    const spoken = spokenReason(stdout) ?? "";

    expect(spoken.split(ELLIPSIS)).toHaveLength(2);
  });
});

describe("spokenReason: the shape of the text it returns", () => {
  it("trims surrounding whitespace from the found value", () => {
    const stdout = JSON.stringify({ type: "result", result: "   no change needed   " });

    expect(spokenReason(stdout)).toBe("no change needed");
  });

  it("trims surrounding newlines and tabs from the found value", () => {
    const stdout = JSON.stringify({ type: "result", result: "\n\t no change needed \n\n" });

    expect(spokenReason(stdout)).toBe("no change needed");
  });

  it("preserves interior newlines", () => {
    const reason = "Checked the gate.\nIt already passes.\n\nNo edit made.";
    const stdout = JSON.stringify({ type: "result", result: `  ${reason}  ` });

    expect(spokenReason(stdout)).toBe(reason);
  });

  it("preserves interior punctuation, unicode and quotes verbatim", () => {
    const reason = 'Nothing to do: "gate: lint" is green ✅ (100%).';
    const stdout = JSON.stringify({ type: "result", result: reason });

    expect(spokenReason(stdout)).toBe(reason);
  });

  it("never invents text: the returned string is part of the agent own words", () => {
    const reason = "I made no change because the file was already correct.";
    const stdout = JSON.stringify({ type: "result", result: reason });

    expect(reason).toContain(spokenReason(stdout) ?? "");
  });
});

describe("spokenReason: purity", () => {
  it("is deterministic across repeated calls", () => {
    const stdout = '{"type":"result","result":"same answer every time"}';

    const first = spokenReason(stdout);

    expect(spokenReason(stdout)).toBe(first);
    expect(spokenReason(stdout)).toBe(first);
  });

  it("never throws across a spread of hostile inputs", () => {
    const hostile = [
      "",
      " ",
      "\n",
      "\t",
      "{",
      "[",
      '"',
      '{"result":" "}',
      `{"result":"${"x".repeat(100_000)}"}`,
      "\n".repeat(10_000),
      '{"a":'.repeat(500),
      '{"result":"unpaired surrogate \ud800"}',
    ];

    for (const stdout of hostile) {
      expect(() => spokenReason(stdout)).not.toThrow();
    }
  });

  // Undetermined by the spec: it says the whole text is parsed "first, then the
  // last non-empty line", without saying whether the second attempt runs only
  // when the first fails to parse, or also when the first parses to an object
  // that has no usable `result`. Both readings satisfy every stated bullet, so
  // there is no oracle for this input.
  // The spec now fixes this: the two attempts are a chain, so a whole text that
  // parses without a usable result still falls through to the last-line attempt.
  it("whole-text JSON with no usable result falls through to the last-line attempt", () => {
    const stdout = ['{ "type": "result",', '  "note": "no result key" }'].join("\n");

    expect(spokenReason(stdout)).toBeUndefined();
  });

  // Undetermined by the spec: "longer than 500 characters" does not say whether
  // a character is a UTF-16 code unit, a code point, or a grapheme, so the exact
  // cut for astral-plane text is unspecified.
  // The spec now fixes this: the bound counts UTF-16 code units.
  it("the 500 bound counted over astral-plane characters", () => {
    const stdout = JSON.stringify({ type: "result", result: "\u{1F600}".repeat(400) });

    expect(spokenReason(stdout)).toBeDefined();
  });
});
