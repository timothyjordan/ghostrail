import { describe, expect, it } from "vitest";
import { NO_OUTPUT_REASON, describeAgentFailure } from "../../src/agent/failure.js";
import { at } from "../support/at.js";

/**
 * Oracle: specs/agent-failure-reason.spec.md ONLY.
 *
 * The spec fixes four things and deliberately leaves the surrounding prose free:
 *  1. the reason ladder (stderr -> JSON `result` -> raw stdout -> NO_OUTPUT_REASON),
 *  2. the exit code always appears,
 *  3. a reason longer than 500 chars is cut to 500 plus a trailing ellipsis,
 *  4. a not-logged-in reason gets an appended env-var-auth hint.
 *
 * So these tests assert containment and absence, never the exact sentence.
 */

/** The `--output-format json` envelope from the spec's problem statement. */
const ENVELOPE =
  '{"is_error":true,"result":"Not logged in · Please run /login","terminal_reason":"api_error"}';
const ENVELOPE_REASON = "Not logged in · Please run /login";

/** The bug this spec exists to prevent: a message that stops at the colon. */
function expectNoDanglingColon(output: string): void {
  expect(output.endsWith(": ")).toBe(false);
  expect(/:\s+$/.test(output)).toBe(false);
}

const ELLIPSIS = "…";

describe("NO_OUTPUT_REASON", () => {
  it("is the string named in the spec's public surface", () => {
    expect(NO_OUTPUT_REASON).toBe("the agent produced no output");
  });
});

describe("describeAgentFailure: rule 1, non-empty stderr wins", () => {
  it("beats a perfectly good JSON result on stdout", () => {
    const output = describeAgentFailure(1, ENVELOPE, "boom: permission denied");
    expect(output).toContain("boom: permission denied");
    expect(output).not.toContain(ENVELOPE_REASON);
    expect(output).not.toContain("is_error");
    expect(output).not.toContain("terminal_reason");
    expectNoDanglingColon(output);
  });

  it("beats raw text on stdout", () => {
    const output = describeAgentFailure(2, "thinking out loud on stdout", "fatal: bad revision");
    expect(output).toContain("fatal: bad revision");
    expect(output).not.toContain("thinking out loud on stdout");
  });

  it("is trimmed before it is used", () => {
    const output = describeAgentFailure(1, "", "\n\n   disk full   \n\t");
    expect(output).toContain("disk full");
    expect(output).not.toContain("   disk full");
    expect(output).not.toContain("disk full   ");
    expectNoDanglingColon(output);
  });

  it("wins even when stdout is also non-empty and unparseable", () => {
    const output = describeAgentFailure(9, '{"result":', "stderr rules");
    expect(output).toContain("stderr rules");
    expect(output).not.toContain('{"result":');
  });
});

describe("describeAgentFailure: rule 2, the JSON envelope's result field", () => {
  it("uses result when stderr is empty", () => {
    const output = describeAgentFailure(1, ENVELOPE, "");
    expect(output).toContain(ENVELOPE_REASON);
    expect(output).not.toContain("is_error");
    expect(output).not.toContain("terminal_reason");
    expect(output).not.toContain('{"');
    expectNoDanglingColon(output);
  });

  it("uses result when the envelope is surrounded by whitespace", () => {
    const output = describeAgentFailure(1, `\n  ${ENVELOPE}\n`, "");
    expect(output).toContain(ENVELOPE_REASON);
    expect(output).not.toContain("is_error");
  });

  it("trims the result field", () => {
    const output = describeAgentFailure(1, '{"result":"  spaced reason  "}', "");
    expect(output).toContain("spaced reason");
    expect(output).not.toContain("  spaced reason");
    expect(output).not.toContain("spaced reason  ");
  });

  const whitespaceOnlyStderr: Array<[string, string]> = [
    ["spaces", "   "],
    ["single newline", "\n"],
    ["mixed tabs and newlines", "\t\n  \n"],
    ["carriage return and newline", "\r\n"],
    ["form feed and vertical tab", "\f\v "],
  ];

  for (const [label, stderr] of whitespaceOnlyStderr) {
    it(`treats ${label} stderr as empty and falls through to the JSON result`, () => {
      const output = describeAgentFailure(1, ENVELOPE, stderr);
      expect(output).toContain(ENVELOPE_REASON);
      expect(output).not.toContain("is_error");
      expectNoDanglingColon(output);
    });
  }
});

describe("describeAgentFailure: rule 3, raw stdout", () => {
  it("uses stdout verbatim when it is not JSON", () => {
    const output = describeAgentFailure(127, "claude: command not found", "");
    expect(output).toContain("claude: command not found");
    expectNoDanglingColon(output);
  });

  it("trims raw stdout", () => {
    const output = describeAgentFailure(1, "\n   segfault   \n", "");
    expect(output).toContain("segfault");
    expect(output).not.toContain("   segfault");
  });

  const noUsableResult: Array<[string, string]> = [
    ["result missing entirely", '{"is_error":true,"terminal_reason":"api_error"}'],
    ["empty object", "{}"],
    ["result is a number", '{"result":42}'],
    ["result is an object", '{"result":{"message":"nested"}}'],
    ["result is an array", '{"result":["a","b"]}'],
    ["result is null", '{"result":null}'],
    ["result is a boolean", '{"result":false}'],
    ["result is an empty string", '{"result":""}'],
    ["result is whitespace only", '{"result":"   "}'],
    ["result is a newline only", '{"result":"\\n"}'],
  ];

  for (const [label, stdout] of noUsableResult) {
    it(`falls through to the raw JSON text when ${label}`, () => {
      const output = describeAgentFailure(1, stdout, "");
      expect(output).toContain(stdout);
      expectNoDanglingColon(output);
    });
  }

  const notAnObject: Array<[string, string]> = [
    ["a JSON string", '"a string"'],
    ["a JSON number", "42"],
    ["JSON null", "null"],
    ["a JSON array", "[1,2]"],
    ["a JSON boolean", "true"],
  ];

  for (const [label, stdout] of notAnObject) {
    it(`falls through to raw stdout when stdout is ${label}`, () => {
      const output = describeAgentFailure(1, stdout, "");
      expect(output).toContain(stdout);
      expectNoDanglingColon(output);
    });
  }

  const brokenJson: Array<[string, string]> = [
    ["truncated object", '{"result":'],
    ["truncated string value", '{"result":"Not '],
    ["unbalanced braces", '{{"result":"x"}'],
    ["single quotes", "{'result':'x'}"],
    ["trailing comma", '{"result":"x",}'],
    ["bare word", "undefined"],
    // NOTE: JSON lines used to belong here, on the reading that multi-line
    // stdout is simply not JSON. The spec was since extended: `stream-json`
    // emits JSONL with the final envelope last, so its `result` is now
    // extracted. Covered in the stream-json suite at the bottom of this file.
  ];

  for (const [label, stdout] of brokenJson) {
    it(`does not throw and uses raw stdout for ${label}`, () => {
      let output = "";
      expect(() => {
        output = describeAgentFailure(1, stdout, "");
      }).not.toThrow();
      expect(output).toContain(stdout.trim());
      expect(output.endsWith(": ")).toBe(false);
    });
  }
});

describe("describeAgentFailure: rule 4, no dangling colon", () => {
  const emptyish: Array<[string, string, string]> = [
    ["both empty", "", ""],
    ["both spaces", "   ", "   "],
    ["both newlines", "\n\n", "\n"],
    ["stdout whitespace, stderr empty", " \t ", ""],
    ["stderr whitespace, stdout empty", "", " \n "],
    ["mixed whitespace on both", "\r\n\t ", "\v\f "],
  ];

  for (const [label, stdout, stderr] of emptyish) {
    it(`reports NO_OUTPUT_REASON when ${label}`, () => {
      const output = describeAgentFailure(1, stdout, stderr);
      expect(output).toContain(NO_OUTPUT_REASON);
      expectNoDanglingColon(output);
      expect(output).not.toMatch(/:\s*$/);
    });
  }
});

describe("describeAgentFailure: the exit code is always named", () => {
  const codes = [0, 1, 2, 127, 130, 255, -1, -9, 1000000];

  for (let index = 0; index < codes.length; index += 1) {
    const code = at(codes, index);
    it(`names exit code ${code}`, () => {
      expect(describeAgentFailure(code, "", "")).toContain(String(code));
      expect(describeAgentFailure(code, "raw stdout", "")).toContain(String(code));
      expect(describeAgentFailure(code, ENVELOPE, "")).toContain(String(code));
      expect(describeAgentFailure(code, "", "stderr text")).toContain(String(code));
    });
  }
});

describe("describeAgentFailure: truncation at 500 characters", () => {
  const long = (length: number): string => "a".repeat(length);

  describe("via the stderr path", () => {
    it("leaves a 499-character reason alone", () => {
      const reason = long(499);
      const output = describeAgentFailure(1, "", reason);
      expect(output).toContain(reason);
      expect(output).not.toContain(ELLIPSIS);
    });

    it("leaves a 500-character reason alone", () => {
      const reason = long(500);
      const output = describeAgentFailure(1, "", reason);
      expect(output).toContain(reason);
      expect(output).not.toContain(ELLIPSIS);
    });

    it("cuts a 501-character reason to 500 plus an ellipsis", () => {
      const reason = long(501);
      const output = describeAgentFailure(1, "", reason);
      expect(output).toContain(long(500) + ELLIPSIS);
      expect(output).not.toContain(long(501));
    });

    it("cuts a very long reason to 500 plus an ellipsis", () => {
      const output = describeAgentFailure(1, "", long(50_000));
      expect(output).toContain(long(500) + ELLIPSIS);
      expect(output).not.toContain(long(501));
      expect(output.length).toBeLessThan(700);
    });

    it("measures the reason after trimming, not before", () => {
      const reason = long(500);
      const output = describeAgentFailure(1, "", `\n\n   ${reason}   \n\n`);
      expect(output).toContain(reason);
      expect(output).not.toContain(ELLIPSIS);
    });
  });

  describe("via the JSON result path", () => {
    const envelopeWith = (reason: string): string =>
      JSON.stringify({ is_error: true, result: reason, terminal_reason: "api_error" });

    it("leaves a 499-character result alone", () => {
      const reason = long(499);
      const output = describeAgentFailure(1, envelopeWith(reason), "");
      expect(output).toContain(reason);
      expect(output).not.toContain(ELLIPSIS);
    });

    it("leaves a 500-character result alone", () => {
      const reason = long(500);
      const output = describeAgentFailure(1, envelopeWith(reason), "");
      expect(output).toContain(reason);
      expect(output).not.toContain(ELLIPSIS);
    });

    it("cuts a 501-character result to 500 plus an ellipsis", () => {
      const reason = long(501);
      const output = describeAgentFailure(1, envelopeWith(reason), "");
      expect(output).toContain(long(500) + ELLIPSIS);
      expect(output).not.toContain(long(501));
    });
  });

  describe("via the raw stdout path", () => {
    it("cuts a 501-character raw stdout to 500 plus an ellipsis", () => {
      const reason = long(501);
      const output = describeAgentFailure(1, reason, "");
      expect(output).toContain(long(500) + ELLIPSIS);
      expect(output).not.toContain(long(501));
    });
  });
});

describe("describeAgentFailure: the not-logged-in hint", () => {
  const notLoggedIn: Array<[string, string]> = [
    ["exact casing", "Not logged in"],
    ["upper case", "NOT LOGGED IN"],
    ["lower case", "not logged in"],
    ["mixed casing", "nOt LoGgEd In"],
    ["the envelope reason", ENVELOPE_REASON],
    ["embedded in a longer line", "error: the user is Not Logged In, aborting run"],
  ];

  for (const [label, reason] of notLoggedIn) {
    it(`appends the env-var-auth hint for ${label} on stderr`, () => {
      const output = describeAgentFailure(1, "", reason);
      expect(output).toContain("CLAUDE_CODE_OAUTH_TOKEN");
      expect(output).toContain("HOME");
      // Appended, never a replacement.
      expect(output).toContain(reason);
      expect(output).toContain("1");
      expectNoDanglingColon(output);
    });

    it(`appends the env-var-auth hint for ${label} in the JSON result`, () => {
      const stdout = JSON.stringify({ is_error: true, result: reason });
      const output = describeAgentFailure(1, stdout, "");
      expect(output).toContain("CLAUDE_CODE_OAUTH_TOKEN");
      expect(output).toContain("HOME");
      expect(output).toContain(reason);
    });
  }

  it("appends the hint when the reason came from raw stdout", () => {
    const output = describeAgentFailure(1, "Invalid API key · Not logged in", "");
    expect(output).toContain("CLAUDE_CODE_OAUTH_TOKEN");
    expect(output).toContain("HOME");
    expect(output).toContain("Invalid API key · Not logged in");
  });

  it("still hints when a long not-logged-in reason is truncated", () => {
    const reason = `Not logged in ${"b".repeat(600)}`;
    const output = describeAgentFailure(1, "", reason);
    expect(output).toContain("Not logged in");
    expect(output).toContain(ELLIPSIS);
    expect(output).toContain("CLAUDE_CODE_OAUTH_TOKEN");
    expect(output).toContain("HOME");
  });

  const unrelated: Array<[string, string]> = [
    ["a permission error", "EACCES: permission denied, open '/repo/.git/index'"],
    ["a rate limit", "rate limit exceeded, retry in 30s"],
    ["a near miss on the phrase", "logged in as someone else"],
    ["another near miss", "not logged"],
    ["the no-output case", ""],
  ];

  for (const [label, reason] of unrelated) {
    it(`does not hint for ${label}`, () => {
      const output = describeAgentFailure(1, "", reason);
      expect(output).not.toContain("CLAUDE_CODE_OAUTH_TOKEN");
      expectNoDanglingColon(output);
    });
  }

  it("does not hint when only the losing stream mentions not being logged in", () => {
    const output = describeAgentFailure(1, ENVELOPE, "EACCES: permission denied");
    expect(output).toContain("EACCES: permission denied");
    expect(output).not.toContain("CLAUDE_CODE_OAUTH_TOKEN");
  });
});

describe("describeAgentFailure: determinism and purity", () => {
  const inputs: Array<[number, string, string]> = [
    [1, ENVELOPE, ""],
    [0, "", ""],
    [127, "claude: command not found", ""],
    [2, '{"result":', "  "],
    [1, "", "Not logged in"],
  ];

  for (const [code, stdout, stderr] of inputs) {
    it(`is stable across repeated calls for exit ${code}`, () => {
      const first = describeAgentFailure(code, stdout, stderr);
      const second = describeAgentFailure(code, stdout, stderr);
      const third = describeAgentFailure(code, stdout, stderr);
      expect(second).toBe(first);
      expect(third).toBe(first);
    });
  }
});

/**
 * Added after the spec gained its stream-json rule. `--output-format stream-json`
 * emits JSONL and puts the final envelope on the last line, so the reason has to
 * survive that shape rather than being buried in a raw multi-line dump.
 */
describe("describeAgentFailure: stream-json (JSONL) stdout", () => {
  const REASON = "Exceeded max budget of $3.00";

  const jsonl = [
    JSON.stringify({ type: "system", subtype: "init", session_id: "abc" }),
    JSON.stringify({ type: "assistant", message: { content: "working" } }),
    JSON.stringify({ type: "result", is_error: true, result: REASON }),
  ].join("\n");

  it("takes the reason from the final envelope line", () => {
    expect(describeAgentFailure(1, jsonl, "")).toContain(REASON);
  });

  it("does not dump the earlier lines as the reason", () => {
    const described = describeAgentFailure(1, jsonl, "");
    expect(described).not.toContain('"type":"system"');
    expect(described).not.toContain('"subtype":"init"');
  });

  it("tolerates a trailing newline after the final envelope", () => {
    expect(describeAgentFailure(1, `${jsonl}\n`, "")).toContain(REASON);
  });

  it("still prefers stderr over the final envelope", () => {
    expect(describeAgentFailure(1, jsonl, "stderr wins")).toContain("stderr wins");
    expect(describeAgentFailure(1, jsonl, "stderr wins")).not.toContain(REASON);
  });

  it("falls through to raw stdout when no line carries a usable result", () => {
    const noResult = [
      JSON.stringify({ type: "system" }),
      JSON.stringify({ type: "assistant" }),
    ].join("\n");
    expect(describeAgentFailure(1, noResult, "")).toContain('"type":"assistant"');
  });
});
