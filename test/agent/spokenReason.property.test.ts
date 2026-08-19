import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { spokenReason } from "../../src/agent/failure.js";

/**
 * Oracle: the TJ-1533 spec plus the declared public surface. Nothing here is
 * derived from the implementation.
 *
 * Invariants taken straight from the spec's bullets:
 *
 * - never throws, for any input;
 * - the answer is `undefined` or a non-empty string that carries no surrounding
 *   whitespace (a blank reason is indistinguishable from no reason);
 * - a found value is bounded: at most 500 characters, plus a trailing ellipsis
 *   when it was cut;
 * - the value is the envelope's `result` field, found from the whole text or
 *   from the last non-empty line;
 * - it never falls back to raw stdout, so prose alone yields `undefined`;
 * - deterministic; no I/O.
 */

const ELLIPSIS = "…";
const MAX_REASON = 500;

/** A reason the spec calls usable: a string with non-whitespace in it. */
const usableReason = fc
  .string({ minLength: 1, maxLength: 300 })
  .filter((text) => text.trim().length > 0 && text.trim().length <= MAX_REASON);

/**
 * A reason made only of characters JSON writes verbatim, of any length, so a
 * bounded answer can be compared back against the text the agent wrote.
 */
const plainReason = fc
  .array(fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789 .,:()".split("")), {
    minLength: 1,
    maxLength: 1_200,
  })
  .map((chars) => chars.join(""))
  .filter((text) => text.trim().length > 0);

/** Values the spec calls unusable as a reason. */
const unusableResult = fc.oneof(
  fc.constant(""),
  fc.constant("   "),
  fc.constant("\n\t "),
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
  fc.record({ text: fc.string() }),
  fc.array(fc.string(), { maxLength: 3 }),
);

/** A single-line envelope, sometimes with a usable reason and sometimes not. */
const singleLineEnvelope = fc
  .oneof(
    usableReason.map((result) => ({ type: "result", subtype: "success", result })),
    unusableResult.map((result) => ({ type: "result", subtype: "success", result })),
    fc.constant({ type: "result", subtype: "success", is_error: false }),
  )
  .map((envelope) => JSON.stringify(envelope));

/** Words that never parse as JSON on their own, in any combination. */
const proseWord = fc.constantFrom(
  "the",
  "agent",
  "reviewed",
  "every",
  "open",
  "issue",
  "and",
  "found",
  "nothing",
  "worth",
  "changing",
  "so",
  "it",
  "stopped",
  "here",
  "again",
  "today",
);

const prose = fc
  .array(fc.array(proseWord, { minLength: 1, maxLength: 12 }), { minLength: 1, maxLength: 6 })
  .map((lines) => lines.map((words) => words.join(" ")).join("\n"));

/** Whitespace that a "blank line" can be made of. */
const blankSuffix = fc
  .array(fc.constantFrom("", " ", "  ", "\t"), { minLength: 1, maxLength: 5 })
  .map((parts) => parts.map((part) => `\n${part}`).join(""));

/** A broad spread of things that can land on stdout. */
const anyStdout = fc.oneof(
  fc.string(),
  prose,
  singleLineEnvelope,
  fc.string({ maxLength: 1_200 }).map((result) => JSON.stringify({ type: "result", result })),
  fc.array(singleLineEnvelope, { minLength: 1, maxLength: 4 }).map((lines) => lines.join("\n")),
  fc.tuple(prose, singleLineEnvelope).map(([noise, envelope]) => `${noise}\n${envelope}`),
);

describe("spokenReason: total and pure", () => {
  it("never throws, for any string at all", () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), anyStdout), (stdout) => {
        expect(() => spokenReason(stdout)).not.toThrow();
      }),
    );
  });

  it("is deterministic: the same stdout gives the same answer", () => {
    fc.assert(
      fc.property(anyStdout, (stdout) => {
        expect(spokenReason(stdout)).toBe(spokenReason(stdout));
      }),
    );
  });
});

describe("spokenReason: the shape of every answer", () => {
  it("answers with undefined or a non-empty, already-trimmed string", () => {
    fc.assert(
      fc.property(anyStdout, (stdout) => {
        const spoken = spokenReason(stdout);

        if (spoken === undefined) return;

        expect(typeof spoken).toBe("string");
        expect(spoken.length).toBeGreaterThan(0);
        expect(spoken.trim()).toBe(spoken);
      }),
    );
  });

  it("never answers with more than 500 characters plus one trailing ellipsis", () => {
    fc.assert(
      fc.property(anyStdout, (stdout) => {
        const spoken = spokenReason(stdout);

        if (spoken === undefined) return;

        expect(spoken.length).toBeLessThanOrEqual(MAX_REASON + 1);

        if (spoken.length > MAX_REASON) {
          expect(spoken.endsWith(ELLIPSIS)).toBe(true);
        }
      }),
    );
  });
});

describe("spokenReason: it finds what the agent said", () => {
  it("returns the trimmed result of any envelope holding a usable, in-bounds reason", () => {
    fc.assert(
      fc.property(usableReason, (reason) => {
        const stdout = JSON.stringify({ type: "result", subtype: "success", result: reason });

        expect(spokenReason(stdout)).toBe(reason.trim());
      }),
    );
  });

  it("finds the same reason wherever the result key sits among the envelope fields", () => {
    fc.assert(
      fc.property(usableReason, fc.integer({ min: 0, max: 500_000 }), (reason, duration) => {
        const stdout = JSON.stringify({
          type: "result",
          duration_ms: duration,
          result: reason,
          is_error: false,
        });

        expect(spokenReason(stdout)).toBe(reason.trim());
      }),
    );
  });

  it("reads the final envelope of a JSONL stream that starts with noise", () => {
    fc.assert(
      fc.property(prose, usableReason, (noise, reason) => {
        const stdout = [noise, JSON.stringify({ type: "result", result: reason })].join("\n");

        expect(spokenReason(stdout)).toBe(reason.trim());
      }),
    );
  });
});

describe("spokenReason: what does not change the answer", () => {
  it("is unmoved by blank lines appended to a single-line envelope", () => {
    fc.assert(
      fc.property(singleLineEnvelope, blankSuffix, (envelope, suffix) => {
        expect(spokenReason(envelope + suffix)).toBe(spokenReason(envelope));
      }),
    );
  });

  it("is unmoved by whitespace wrapped around a single-line envelope", () => {
    fc.assert(
      fc.property(singleLineEnvelope, blankSuffix, (envelope, suffix) => {
        expect(spokenReason(`  ${envelope}${suffix}`)).toBe(spokenReason(envelope));
      }),
    );
  });
});

describe("spokenReason: it never falls back to raw stdout", () => {
  it("answers undefined for any non-JSON prose, however long", () => {
    fc.assert(
      fc.property(prose, (stdout) => {
        expect(spokenReason(stdout)).toBeUndefined();
      }),
    );
  });

  it("answers undefined for prose even when an envelope appears earlier in the stream", () => {
    fc.assert(
      fc.property(usableReason, prose, (reason, trailing) => {
        const stdout = [JSON.stringify({ type: "result", result: reason }), trailing].join("\n");

        expect(spokenReason(stdout)).toBeUndefined();
      }),
    );
  });

  it("answers undefined whenever the final envelope has an unusable result", () => {
    fc.assert(
      fc.property(unusableResult, (result) => {
        const stdout = JSON.stringify({ type: "result", subtype: "success", result });

        expect(spokenReason(stdout)).toBeUndefined();
      }),
    );
  });

  it("never invents text: the answer is always a prefix of what the agent wrote", () => {
    fc.assert(
      fc.property(plainReason, (reason) => {
        const stdout = JSON.stringify({ type: "result", result: reason });
        const spoken = spokenReason(stdout);

        expect(spoken).toBeDefined();

        const written = (spoken as string).endsWith(ELLIPSIS)
          ? (spoken as string).slice(0, -1)
          : (spoken as string);

        expect(reason.trim().startsWith(written)).toBe(true);
      }),
    );
  });
});

describe("spokenReason: cases the spec leaves open", () => {
  // Undetermined: the spec says the whole text is parsed "first, then the last
  // non-empty line", without saying whether the second attempt runs when the
  // first parses to an object that simply has no usable `result`. Both readings
  // satisfy every stated bullet, so there is no oracle for a multi-line input
  // whose whole-text parse succeeds without a usable result.
  // The spec now fixes this: the attempts chain rather than branch on parseability.
  it("multi-line JSON that parses whole but has no result falls back to the last line", () => {
    fc.assert(
      fc.property(usableReason, (reason) => {
        const stdout = `{\n "note": ${JSON.stringify(reason)}\n}`;

        expect(spokenReason(stdout)).toBeUndefined();
      }),
    );
  });

  // Undetermined: "longer than 500 characters" does not fix what a character is
  // (UTF-16 code unit, code point, or grapheme), so the exact cut for
  // astral-plane or combining text is unspecified.
  // The spec now fixes this: the bound counts UTF-16 code units.
  it("the 500 bound over astral-plane text", () => {
    fc.assert(
      fc.property(fc.integer({ min: 300, max: 600 }), (count) => {
        const stdout = JSON.stringify({ type: "result", result: "\u{1F600}".repeat(count) });

        expect(spokenReason(stdout)).toBeDefined();
      }),
    );
  });
});
