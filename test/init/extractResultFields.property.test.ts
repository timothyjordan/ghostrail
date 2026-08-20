import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { extractResultFields } from "../../src/init/drift.js";

/**
 * Oracle: the spec for `ghostrail init --update` (TJ-1534).
 *
 * "Every distinct JSON key named on a line that also mentions `"status"`...
 * A key is `"name":` with `name` one or more ASCII letters, digits, or
 * underscores. `status` itself is excluded... Returned sorted and
 * deduplicated. Never throws. Deterministic. An empty text yields an empty
 * array."
 */

const NAME_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_".split("");

/** A key name the spec allows: one or more ASCII letters, digits, or underscores. */
const nameArb = fc.string({
  unit: fc.constantFrom(...NAME_CHARS),
  minLength: 1,
  maxLength: 12,
});

/** A key name that is sometimes the discriminator itself. */
const nameOrStatusArb = fc.oneof(nameArb, fc.constant("status"));

/** Text stuffed with the tokens that make result-document scanning hard. */
const jsonSoupArb = fc
  .array(
    fc.oneof(
      fc.constantFrom(
        '"status"',
        '"status":',
        "status:",
        '"statusCode":',
        '"',
        ":",
        ",",
        "{",
        "}",
        " ",
        "\n",
        "\t",
        '"done"',
      ),
      nameArb.map((n) => `"${n}":`),
    ),
    { maxLength: 40 },
  )
  .map((parts) => parts.join(""));

/** Any text at all, including lone surrogates and non-printable code units. */
const anyTextArb = fc.oneof(
  fc.string(),
  fc.string({ unit: "binary" }),
  jsonSoupArb,
  fc.constant(""),
);

/** One line of a fake prompt, and whether it carries the discriminator. */
const lineArb = fc.record({ name: nameOrStatusArb, withStatus: fc.boolean() });

function renderLine(line: { name: string; withStatus: boolean }): string {
  return line.withStatus ? `{ "status": "done", "${line.name}": 1 }` : `{ "${line.name}": 1 }`;
}

describe("extractResultFields: properties", () => {
  it("never throws, and always returns an array of strings", () => {
    fc.assert(
      fc.property(anyTextArb, (text) => {
        const result = extractResultFields(text);
        expect(Array.isArray(result)).toBe(true);
        for (const field of result) {
          expect(typeof field).toBe("string");
        }
      }),
    );
  });

  it("always returns a sorted, duplicate-free list", () => {
    fc.assert(
      fc.property(anyTextArb, (text) => {
        const result = extractResultFields(text);
        expect(result).toEqual([...result].sort());
        expect(new Set(result).size).toBe(result.length);
      }),
    );
  });

  it("only ever returns non-empty names of ASCII letters, digits, and underscores", () => {
    fc.assert(
      fc.property(anyTextArb, (text) => {
        for (const field of extractResultFields(text)) {
          expect(field.length).toBeGreaterThan(0);
          expect(field).toMatch(/^[A-Za-z0-9_]+$/);
        }
      }),
    );
  });

  it("never returns the discriminator", () => {
    fc.assert(
      fc.property(anyTextArb, (text) => {
        expect(extractResultFields(text)).not.toContain("status");
      }),
    );
  });

  it("is deterministic: two calls on the same text agree", () => {
    fc.assert(
      fc.property(anyTextArb, (text) => {
        expect(extractResultFields(text)).toEqual(extractResultFields(text));
      }),
    );
  });

  it('round-trips: a key sharing a line with "status" comes back', () => {
    fc.assert(
      fc.property(
        nameArb.filter((n) => n !== "status"),
        fc.constantFrom("", " ", "  ", "\t"),
        (name, gap) => {
          const text = `prose above\n{ "status": "done", "${name}"${gap}: 1 }\nprose below`;
          expect(extractResultFields(text)).toContain(name);
        },
      ),
    );
  });

  it('never reports a key from a line that does not mention "status"', () => {
    fc.assert(
      fc.property(nameArb, (name) => {
        expect(extractResultFields(`{ "${name}": 1 }`)).toEqual([]);
      }),
    );
  });

  it("reports exactly the keys of the status lines, and nothing from the other lines", () => {
    fc.assert(
      fc.property(fc.array(lineArb, { maxLength: 10 }), (lines) => {
        const expected = [
          ...new Set(lines.filter((l) => l.withStatus && l.name !== "status").map((l) => l.name)),
        ].sort();
        expect(extractResultFields(lines.map(renderLine).join("\n"))).toEqual(expected);
      }),
    );
  });

  it("is a set, not a sequence: the order of the lines does not change the answer", () => {
    fc.assert(
      fc.property(fc.array(lineArb, { maxLength: 10 }), (lines) => {
        const forward = lines.map(renderLine).join("\n");
        const backward = [...lines].reverse().map(renderLine).join("\n");
        expect(extractResultFields(forward)).toEqual(extractResultFields(backward));
      }),
    );
  });

  it("is idempotent under repetition: doubling the text yields the same keys", () => {
    fc.assert(
      fc.property(fc.array(lineArb, { maxLength: 6 }), (lines) => {
        const text = lines.map(renderLine).join("\n");
        expect(extractResultFields(`${text}\n${text}`)).toEqual(extractResultFields(text));
      }),
    );
  });
});
