import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { splitStream } from "../../src/backend/proc.js";

/**
 * Reference oracle derived ONLY from the spec (splitStream.property.json):
 *
 *   combined = pending + chunk
 *   - `lines` are the segments of `combined` terminated by `\n`, in order, with
 *     a single trailing `\r` removed from each (so `\r\n` and `\n` both delimit).
 *   - `pending` is the remaining text after the last `\n` (may be empty).
 *   - Reconstruction: lines re-terminated with `\n`, then pending, equals
 *     `combined` with every `\r` directly before a `\n` dropped.
 *
 * Normalizing `\r\n` -> `\n` first, then splitting on `\n`, is faithful to the
 * spec: it strips exactly one `\r` before each `\n`, and the final split segment
 * is the new pending. A lone `\r` (not before `\n`) survives normalization.
 */
function normalize(s: string): string {
  return s.split("\r\n").join("\n");
}

function reference(
  pending: string,
  chunk: string,
): {
  lines: string[];
  pending: string;
} {
  const normalized = normalize(pending + chunk);
  const parts = normalized.split("\n");
  // split always returns at least one element; the last is the new pending.
  const newPending = parts[parts.length - 1] ?? "";
  const lines = parts.slice(0, parts.length - 1);
  return { lines, pending: newPending };
}

// Alphabet chosen to exercise newline handling: LF, CR, and ordinary chars.
const streamString = fc.string({
  unit: fc.constantFrom("\n", "\r", "a", "b", " ", "\t"),
  maxLength: 40,
});

const RUN_OPTS = { seed: 4242, numRuns: 500 } as const;

describe("splitStream (property-based, spec-only oracle)", () => {
  it("returns string[] lines and string pending, and never throws", () => {
    fc.assert(
      fc.property(streamString, streamString, (pending, chunk) => {
        const result = splitStream(pending, chunk);
        expect(Array.isArray(result.lines)).toBe(true);
        for (const line of result.lines) {
          expect(typeof line).toBe("string");
        }
        expect(typeof result.pending).toBe("string");
      }),
      RUN_OPTS,
    );
  });

  it("reconstructs (pending+chunk) with each `\\r` before a `\\n` dropped", () => {
    fc.assert(
      fc.property(streamString, streamString, (pending, chunk) => {
        const result = splitStream(pending, chunk);
        const reconstructed = result.lines.map((line) => `${line}\n`).join("") + result.pending;
        const expected = normalize(pending + chunk);
        expect(reconstructed).toBe(expected);
      }),
      RUN_OPTS,
    );
  });

  it("never leaves a `\\n` inside pending", () => {
    fc.assert(
      fc.property(streamString, streamString, (pending, chunk) => {
        const result = splitStream(pending, chunk);
        expect(result.pending.includes("\n")).toBe(false);
      }),
      RUN_OPTS,
    );
  });

  it("when combined has no `\\n`, lines is [] and pending is combined unchanged", () => {
    fc.assert(
      fc.property(streamString, streamString, (pending, chunk) => {
        fc.pre(!(pending + chunk).includes("\n"));
        const result = splitStream(pending, chunk);
        expect(result.lines).toEqual([]);
        expect(result.pending).toBe(pending + chunk);
      }),
      RUN_OPTS,
    );
  });

  it("matches the full spec-derived reference oracle for lines and pending", () => {
    fc.assert(
      fc.property(streamString, streamString, (pending, chunk) => {
        const result = splitStream(pending, chunk);
        const expected = reference(pending, chunk);
        expect(result.lines).toEqual(expected.lines);
        expect(result.pending).toBe(expected.pending);
      }),
      RUN_OPTS,
    );
  });
});
