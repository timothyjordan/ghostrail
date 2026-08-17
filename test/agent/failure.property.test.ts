import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NO_OUTPUT_REASON, describeAgentFailure } from "../../src/agent/failure.js";
import { at } from "../support/at.js";

/**
 * Oracle: specs/agent-failure-reason.spec.md ONLY. The invariants quantified
 * here are the ones the spec states unconditionally:
 *   - never throws, for any input;
 *   - the exit code is always named;
 *   - there is never a dangling colon with nothing after it;
 *   - non-empty trimmed stderr is the reason;
 *   - otherwise a JSON envelope's non-empty string `result` is the reason;
 *   - the reason is bounded at 500 characters plus an ellipsis;
 *   - same inputs, same output.
 */

const RUN_CONFIG = { numRuns: 500, seed: 20260815 } as const;
const ELLIPSIS = "…";
const MAX_REASON = 500;

/** Strings that stress quoting, JSON punctuation, newlines and unicode. */
const NASTY = [
  "",
  " ",
  "\n",
  "\t\r\n ",
  "\v\f",
  '"',
  '""',
  "{",
  "}",
  "{}",
  "[]",
  "[1,2]",
  "null",
  "true",
  "42",
  "-0",
  '"a string"',
  '{"result":',
  '{"result":"Not logged in · Please run /login"}',
  '{"is_error":true,"result":"Not logged in · Please run /login","terminal_reason":"api_error"}',
  '{"result":null}',
  '{"result":42}',
  '{"result":""}',
  '{"result":"   "}',
  '{"result":{"nested":"x"}}',
  '{"result":["x"]}',
  "Not logged in",
  "NOT LOGGED IN",
  "not logged in",
  "trailing colon:",
  "colon and space: ",
  "line one\nline two",
  "ünïcødé ☃ 🙈",
  "emoji only 🙈🙈🙈",
  'quote " brace } newline \n backslash \\',
  "· separator ·",
  "a".repeat(499),
  "a".repeat(500),
  "a".repeat(501),
  "b".repeat(5000),
] as const;

const textArb: fc.Arbitrary<string> = fc.oneof(
  { weight: 3, arbitrary: fc.string() },
  { weight: 2, arbitrary: fc.constantFrom(...NASTY) },
  { weight: 2, arbitrary: fc.string({ unit: "grapheme" }) },
  { weight: 1, arbitrary: fc.string({ minLength: 400, maxLength: 1200 }) },
);

/** Short, so truncation never interferes with containment checks. */
const shortTextArb: fc.Arbitrary<string> = fc.oneof(
  fc.string({ maxLength: 60 }),
  fc.string({ unit: "grapheme", maxLength: 20 }),
  fc.constantFrom(
    '"',
    "{",
    "}",
    "line one\nline two",
    "ünïcødé ☃ 🙈",
    "trailing colon:",
    'quote " brace } newline \n',
  ),
);

const exitCodeArb: fc.Arbitrary<number> = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: -256, max: 256 }) },
  { weight: 1, arbitrary: fc.integer() },
);

const whitespaceOnlyArb: fc.Arbitrary<string> = fc.string({
  unit: fc.constantFrom(" ", "\t", "\n", "\r", "\v", "\f"),
  maxLength: 12,
});

/** A realistic `--output-format json` envelope with a controllable `result`. */
const envelopeArb: fc.Arbitrary<{ stdout: string; result: unknown }> = fc
  .record({
    result: fc.oneof(
      shortTextArb,
      fc.constant(undefined),
      fc.constant(null),
      fc.integer(),
      fc.boolean(),
      fc.record({ message: fc.string() }),
      fc.array(fc.string()),
      whitespaceOnlyArb,
    ),
    isError: fc.boolean(),
    terminalReason: fc.constantFrom("api_error", "max_turns", "success", "refusal"),
  })
  .map(({ result, isError, terminalReason }) => ({
    result,
    stdout: JSON.stringify({
      type: "result",
      is_error: isError,
      result,
      terminal_reason: terminalReason,
    }),
  }));

const usableEnvelopeArb: fc.Arbitrary<{ stdout: string; result: string }> = fc
  .record({
    result: shortTextArb.filter(
      (s) => s.trim().length > 0 && !s.includes("is_error") && !s.includes("terminal_reason"),
    ),
    isError: fc.boolean(),
  })
  .map(({ result, isError }) => ({
    result,
    stdout: JSON.stringify({
      type: "result",
      is_error: isError,
      result,
      terminal_reason: "api_error",
    }),
  }));

describe("describeAgentFailure (property-based)", () => {
  it("totality: never throws and always returns a non-empty string", () => {
    fc.assert(
      fc.property(exitCodeArb, textArb, textArb, (code, stdout, stderr) => {
        const output = describeAgentFailure(code, stdout, stderr);
        expect(typeof output).toBe("string");
        expect(output.length).toBeGreaterThan(0);
      }),
      RUN_CONFIG,
    );
  });

  it("always names the exit code", () => {
    fc.assert(
      fc.property(exitCodeArb, textArb, textArb, (code, stdout, stderr) => {
        expect(describeAgentFailure(code, stdout, stderr)).toContain(String(code));
      }),
      RUN_CONFIG,
    );
  });

  it("never ends in a dangling colon", () => {
    fc.assert(
      fc.property(exitCodeArb, textArb, textArb, (code, stdout, stderr) => {
        const output = describeAgentFailure(code, stdout, stderr);
        expect(output.endsWith(": ")).toBe(false);
        // A colon followed only by whitespace is the same bug with the space eaten.
        expect(/:\s+$/.test(output)).toBe(false);
      }),
      RUN_CONFIG,
    );
  });

  it("never ends in a bare colon either, when neither stream contains a colon", () => {
    // No colon anywhere means no chosen reason can legitimately end in one, so
    // any trailing colon here is the original dangling-colon bug.
    const colonFree = textArb.filter((s) => !s.includes(":"));
    fc.assert(
      fc.property(exitCodeArb, colonFree, colonFree, (code, stdout, stderr) => {
        expect(describeAgentFailure(code, stdout, stderr)).not.toMatch(/:\s*$/);
      }),
      RUN_CONFIG,
    );
  });

  it("uses trimmed stderr whenever stderr has non-whitespace content", () => {
    const nonBlank = shortTextArb.filter((s) => s.trim().length > 0);
    fc.assert(
      fc.property(exitCodeArb, textArb, nonBlank, (code, stdout, stderr) => {
        const output = describeAgentFailure(code, stdout, stderr);
        expect(output).toContain(stderr.trim());
      }),
      RUN_CONFIG,
    );
  });

  it("uses the envelope's result, not the raw JSON, when stderr is blank", () => {
    fc.assert(
      fc.property(exitCodeArb, usableEnvelopeArb, whitespaceOnlyArb, (code, envelope, stderr) => {
        const output = describeAgentFailure(code, envelope.stdout, stderr);
        expect(output).toContain(envelope.result.trim());
        expect(output).not.toContain("is_error");
        expect(output).not.toContain("terminal_reason");
      }),
      RUN_CONFIG,
    );
  });

  it("never throws on arbitrary envelopes with arbitrary result types", () => {
    fc.assert(
      fc.property(exitCodeArb, envelopeArb, whitespaceOnlyArb, (code, envelope, stderr) => {
        const output = describeAgentFailure(code, envelope.stdout, stderr);
        expect(output).toContain(String(code));
        expect(output.endsWith(": ")).toBe(false);
      }),
      RUN_CONFIG,
    );
  });

  it("falls back to NO_OUTPUT_REASON whenever both streams are blank", () => {
    fc.assert(
      fc.property(exitCodeArb, whitespaceOnlyArb, whitespaceOnlyArb, (code, stdout, stderr) => {
        const output = describeAgentFailure(code, stdout, stderr);
        expect(output).toContain(NO_OUTPUT_REASON);
        expect(output).toContain(String(code));
        expect(output).not.toMatch(/:\s*$/);
      }),
      RUN_CONFIG,
    );
  });

  it("bounds the whole message, however large the streams are", () => {
    fc.assert(
      fc.property(exitCodeArb, textArb, textArb, (code, stdout, stderr) => {
        // 500 chars of reason plus an ellipsis, plus a fixed prefix and an
        // optional fixed hint. A generous ceiling still catches unbounded output.
        expect(describeAgentFailure(code, stdout, stderr).length).toBeLessThanOrEqual(2000);
      }),
      RUN_CONFIG,
    );
  });

  it("bounds a message with no hint to the reason plus a short prefix", () => {
    const noHint = textArb.filter((s) => !s.toLowerCase().includes("not logged in"));
    fc.assert(
      fc.property(exitCodeArb, noHint, noHint, (code, stdout, stderr) => {
        const output = describeAgentFailure(code, stdout, stderr);
        expect(output.length).toBeLessThanOrEqual(MAX_REASON + 1 + 200);
      }),
      RUN_CONFIG,
    );
  });

  it("truncates exactly at the 500-character boundary, on both reason paths", () => {
    fc.assert(
      fc.property(
        exitCodeArb,
        fc.integer({ min: 480, max: 520 }),
        fc.constantFrom("stderr", "json", "stdout"),
        (code, length, path) => {
          const reason = "a".repeat(length);
          const stdout =
            path === "json"
              ? JSON.stringify({ is_error: true, result: reason, terminal_reason: "api_error" })
              : path === "stdout"
                ? reason
                : "";
          const stderr = path === "stderr" ? reason : "";
          const output = describeAgentFailure(code, stdout, stderr);
          if (length <= MAX_REASON) {
            expect(output).toContain(reason);
            expect(output).not.toContain(ELLIPSIS);
          } else {
            expect(output).toContain("a".repeat(MAX_REASON) + ELLIPSIS);
            expect(output).not.toContain("a".repeat(MAX_REASON + 1));
          }
        },
      ),
      RUN_CONFIG,
    );
  });

  it("hints at env-var auth exactly when the chosen reason mentions not being logged in", () => {
    const phrase = fc.constantFrom(
      "Not logged in",
      "NOT LOGGED IN",
      "not logged in",
      "nOt LoGgEd In",
    );
    fc.assert(
      fc.property(exitCodeArb, phrase, fc.boolean(), (code, mention, viaStderr) => {
        const reason = `${mention} · please run /login`;
        const stdout = viaStderr
          ? ""
          : JSON.stringify({ is_error: true, result: reason, terminal_reason: "api_error" });
        const stderr = viaStderr ? reason : "";
        const output = describeAgentFailure(code, stdout, stderr);
        expect(output).toContain("CLAUDE_CODE_OAUTH_TOKEN");
        expect(output).toContain("HOME");
        expect(output).toContain(reason);
      }),
      RUN_CONFIG,
    );
  });

  it("does not hint when no stream mentions being logged out", () => {
    const clean = textArb.filter((s) => !s.toLowerCase().includes("logged"));
    fc.assert(
      fc.property(exitCodeArb, clean, clean, (code, stdout, stderr) => {
        expect(describeAgentFailure(code, stdout, stderr)).not.toContain("CLAUDE_CODE_OAUTH_TOKEN");
      }),
      RUN_CONFIG,
    );
  });

  it("is deterministic across repeated calls", () => {
    fc.assert(
      fc.property(exitCodeArb, textArb, textArb, (code, stdout, stderr) => {
        const runs = [
          describeAgentFailure(code, stdout, stderr),
          describeAgentFailure(code, stdout, stderr),
          describeAgentFailure(code, stdout, stderr),
        ];
        expect(at(runs, 1)).toBe(at(runs, 0));
        expect(at(runs, 2)).toBe(at(runs, 0));
      }),
      RUN_CONFIG,
    );
  });
});
