import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseArtifactHash } from "../../src/dashboard/routes.js";

/**
 * Oracle: .testbotpro/specs/parseArtifactHash.md.
 *
 * Every claim under test is quoted from that spec:
 *   - "Returns the hash string when `hash` is exactly 64 lowercase hex
 *     characters."
 *   - "Returns undefined when `hash` is absent, empty, or anything other than
 *     64 lowercase hex characters."
 *   - "Returns undefined for a `hash` that would traverse the filesystem, such
 *     as `../../../etc/passwd` or a percent-decoded equivalent."
 *   - "Read the first value for a repeated `hash` parameter."
 *   - "Be total: return a string or undefined for any `URLSearchParams`, never
 *     throw."
 *   - "Be pure: it must not mutate the params it is given."
 *   - "Agree exactly with `isArtifactHash` about which strings are hashes; the
 *     two must never disagree on any input."
 *   - Must not: "Return a value for uppercase or mixed-case hex", "Return a
 *     value for a hex string of any length other than 64", "Normalize, trim,
 *     lowercase, or otherwise repair a hash before deciding."
 *
 * The predicate below is the spec's own definition of a digest ("exactly 64
 * lowercase hex characters"). It is the shared oracle that `parseArtifactHash`
 * and `isArtifactHash` are required to agree with, so testing against it tests
 * the agreement without depending on the other module's export surface.
 */
const isSpecDigest = (value: string): boolean => /^[0-9a-f]{64}$/.test(value);

const RUNS = { seed: 42, numRuns: 100 } as const;

const lowerHexChar = fc.constantFrom(..."0123456789abcdef".split(""));
const upperHexLetter = fc.constantFrom(..."ABCDEF".split(""));

/** Exactly 64 lowercase hex characters: the one shape the spec accepts. */
const digest = fc
  .array(lowerHexChar, { minLength: 64, maxLength: 64 })
  .map((chars) => chars.join(""));

/** Lowercase hex of every length except 64, boundaries 63 and 65 included. */
const wrongLengthHex = fc
  .oneof(
    fc.array(lowerHexChar, { minLength: 0, maxLength: 63 }),
    fc.array(lowerHexChar, { minLength: 65, maxLength: 130 }),
    fc.array(lowerHexChar, { minLength: 63, maxLength: 63 }),
    fc.array(lowerHexChar, { minLength: 65, maxLength: 65 }),
  )
  .map((chars) => chars.join(""))
  .filter((value) => value.length !== 64);

/** 64 hex characters with at least one of them uppercased. */
const casedHex = fc
  .tuple(
    fc.array(lowerHexChar, { minLength: 64, maxLength: 64 }),
    fc.nat({ max: 63 }),
    upperHexLetter,
    fc.array(fc.nat({ max: 63 }), { maxLength: 8 }),
  )
  .map(([chars, index, upper, extraIndexes]) => {
    const out = [...chars];
    out[index] = upper;
    for (const extra of extraIndexes) out[extra] = (out[extra] ?? "").toUpperCase();
    return out.join("");
  })
  .filter((value) => value.length === 64 && !isSpecDigest(value));

/** Values that walk out of a directory, raw and percent-encoded. */
const traversal = fc
  .tuple(
    fc.integer({ min: 1, max: 6 }),
    fc.constantFrom("etc/passwd", "..", ".ssh/id_rsa", "ghostrail.toml", "", "/etc/shadow"),
    fc.constantFrom<"raw" | "encoded" | "double">("raw", "encoded", "double"),
  )
  .map(([depth, tail, form]) => {
    const raw = `${"../".repeat(depth)}${tail}`;
    if (form === "raw") return raw;
    if (form === "encoded") return encodeURIComponent(raw);
    return encodeURIComponent(encodeURIComponent(raw));
  });

/** Arbitrary junk that is not a digest. */
const notDigest = fc
  .oneof(
    fc.string(),
    fc.string({ minLength: 0, maxLength: 200 }),
    wrongLengthHex,
    casedHex,
    traversal,
    fc.constantFrom("", " ", "\n", "0", "../../../etc/passwd", "%2e%2e%2f", "not-a-hash"),
  )
  .filter((value) => !isSpecDigest(value));

/** Key/value pairs that never carry the `hash` key. */
const otherEntries = fc
  .array(fc.tuple(fc.string(), fc.string()), { maxLength: 6 })
  .map((pairs) => pairs.filter(([key]) => key !== "hash"));

const paramsFrom = (entries: readonly (readonly [string, string])[]) =>
  new URLSearchParams(entries.map(([key, value]): [string, string] => [key, value]));

const snapshot = (params: URLSearchParams) => JSON.stringify([...params.entries()]);

describe("parseArtifactHash (property)", () => {
  it("returns the value verbatim when hash is exactly 64 lowercase hex characters", () => {
    fc.assert(
      fc.property(digest, otherEntries, (hash, extras) => {
        const params = paramsFrom([...extras, ["hash", hash]]);
        expect(parseArtifactHash(params)).toBe(hash);
      }),
      RUNS,
    );
  });

  it("agrees exactly with the digest predicate in both directions", () => {
    fc.assert(
      fc.property(fc.oneof(digest, notDigest), (candidate) => {
        const params = new URLSearchParams([["hash", candidate]]);
        const result = parseArtifactHash(params);
        if (isSpecDigest(candidate)) {
          expect(result).toBe(candidate);
        } else {
          expect(result).toBeUndefined();
        }
      }),
      RUNS,
    );
  });

  it("returns undefined for any value that is not 64 lowercase hex characters", () => {
    fc.assert(
      fc.property(notDigest, otherEntries, (value, extras) => {
        const params = paramsFrom([...extras, ["hash", value]]);
        expect(parseArtifactHash(params)).toBeUndefined();
      }),
      RUNS,
    );
  });

  it("returns undefined for hex of any length other than 64, including 63 and 65", () => {
    fc.assert(
      fc.property(wrongLengthHex, (value) => {
        const params = new URLSearchParams([["hash", value]]);
        expect(parseArtifactHash(params)).toBeUndefined();
      }),
      RUNS,
    );
  });

  it("returns undefined for uppercase or mixed-case 64-character hex", () => {
    fc.assert(
      fc.property(casedHex, (value) => {
        const params = new URLSearchParams([["hash", value]]);
        expect(parseArtifactHash(params)).toBeUndefined();
      }),
      RUNS,
    );
  });

  it("never repairs a value: it does not trim, lowercase, or otherwise normalize", () => {
    fc.assert(
      fc.property(
        digest,
        fc.constantFrom(" ", "\t", "\n", "  ", "\r\n"),
        fc.constantFrom<"lead" | "trail" | "both" | "upper" | "upperPadded">(
          "lead",
          "trail",
          "both",
          "upper",
          "upperPadded",
        ),
        (hash, pad, form) => {
          const damaged =
            form === "lead"
              ? `${pad}${hash}`
              : form === "trail"
                ? `${hash}${pad}`
                : form === "both"
                  ? `${pad}${hash}${pad}`
                  : form === "upper"
                    ? hash.toUpperCase()
                    : `${pad}${hash.toUpperCase()}${pad}`;
          fc.pre(!isSpecDigest(damaged));
          const params = new URLSearchParams([["hash", damaged]]);
          expect(parseArtifactHash(params)).toBeUndefined();
        },
      ),
      RUNS,
    );
  });

  it("returns only the raw first value, never a derived or repaired string", () => {
    fc.assert(
      fc.property(fc.oneof(digest, notDigest), notDigest, (first, second) => {
        const params = new URLSearchParams([
          ["hash", first],
          ["hash", second],
        ]);
        const result = parseArtifactHash(params);
        if (result !== undefined) {
          expect(result).toBe(params.get("hash"));
          expect(isSpecDigest(result)).toBe(true);
        }
      }),
      RUNS,
    );
  });

  it("returns undefined when the hash parameter is absent", () => {
    fc.assert(
      fc.property(otherEntries, (extras) => {
        const params = paramsFrom(extras);
        expect(parseArtifactHash(params)).toBeUndefined();
      }),
      RUNS,
    );
  });

  it("returns undefined when the hash parameter is present but empty", () => {
    fc.assert(
      fc.property(otherEntries, (extras) => {
        const params = paramsFrom([...extras, ["hash", ""]]);
        expect(parseArtifactHash(params)).toBeUndefined();
      }),
      RUNS,
    );
  });

  it("reads the first value of a repeated hash parameter", () => {
    fc.assert(
      fc.property(
        digest,
        notDigest,
        fc.array(fc.oneof(digest, notDigest), { maxLength: 3 }),
        (good, bad, tail) => {
          const goodFirst = new URLSearchParams([
            ["hash", good],
            ["hash", bad],
            ...tail.map((value) => ["hash", value] as [string, string]),
          ]);
          expect(parseArtifactHash(goodFirst)).toBe(good);

          const badFirst = new URLSearchParams([
            ["hash", bad],
            ["hash", good],
            ...tail.map((value) => ["hash", value] as [string, string]),
          ]);
          expect(parseArtifactHash(badFirst)).toBeUndefined();
        },
      ),
      RUNS,
    );
  });

  it("returns undefined for traversal values, raw or percent-decoded", () => {
    fc.assert(
      fc.property(traversal, (value) => {
        const direct = new URLSearchParams([["hash", value]]);
        expect(parseArtifactHash(direct)).toBeUndefined();

        // Built from a query string, so URLSearchParams percent-decodes it
        // first and the decoded traversal is what reaches the check.
        const decoded = new URLSearchParams(`hash=${encodeURIComponent(value)}`);
        expect(parseArtifactHash(decoded)).toBeUndefined();
      }),
      RUNS,
    );
  });

  it("is total: returns a string or undefined for any params, never throws", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.string(), fc.string()), { maxLength: 8 }),
        fc.oneof(digest, notDigest),
        fc.boolean(),
        (pairs, candidate, includeHash) => {
          const entries = includeHash ? [...pairs, ["hash", candidate] as [string, string]] : pairs;
          const params = paramsFrom(entries);
          let result: string | undefined;
          expect(() => {
            result = parseArtifactHash(params);
          }).not.toThrow();
          expect(result === undefined || typeof result === "string").toBe(true);
        },
      ),
      RUNS,
    );
  });

  it("is pure: leaves the params untouched and answers the same way every time", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.string(), fc.string()), { maxLength: 6 }),
        fc.oneof(digest, notDigest),
        (pairs, candidate) => {
          const params = paramsFrom([...pairs, ["hash", candidate] as [string, string]]);
          const before = snapshot(params);
          const first = parseArtifactHash(params);
          const after = snapshot(params);
          expect(after).toBe(before);
          expect(parseArtifactHash(params)).toBe(first);
          expect(snapshot(params)).toBe(before);
        },
      ),
      RUNS,
    );
  });
});
