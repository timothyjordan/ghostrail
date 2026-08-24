import { createHash } from "node:crypto";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isArtifactHash } from "../../src/store/port.js";

const RUN = { seed: 42, numRuns: 100 } as const;

const HEX_CHARS = "0123456789abcdef".split("");

const hexCharArb = fc.constantFrom(...HEX_CHARS);

/** Exactly `n` characters drawn from 0-9a-f. */
function hexOfLength(n: number) {
  return fc.array(hexCharArb, { minLength: n, maxLength: n }).map((cs) => cs.join(""));
}

const hex64Arb = hexOfLength(64);

/**
 * Single UTF-16 code units that are NOT in 0-9a-f, so substituting one into a
 * 64-character digest keeps the length at exactly 64.
 */
const nonHexCharArb = fc.constantFrom(
  "/",
  "\\",
  ".",
  "%",
  " ",
  "\t",
  "\n",
  "\r",
  "\0",
  "g",
  "z",
  "A",
  "F",
  "Z",
  "-",
  "_",
  "+",
  "=",
  ":",
  "~",
  "é",
  "ß",
  "中",
  "\u00a0",
  "\ufeff",
);

const arbitraryStringArb = fc.oneof(
  fc.string({ maxLength: 100 }),
  fc.string({ unit: "binary", maxLength: 100 }),
  hex64Arb,
  hexOfLength(63),
  hexOfLength(65),
);

function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

describe("isArtifactHash: property — accepts every real digest", () => {
  it("is true for any string of exactly 64 characters drawn from 0-9 and a-f", () => {
    fc.assert(
      fc.property(hex64Arb, (hash) => {
        expect(hash).toHaveLength(64);
        expect(isArtifactHash(hash)).toBe(true);
      }),
      RUN,
    );
  });

  it("is true for the lowercase hex rendering of a sha256 digest of any content", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (content) => {
        expect(isArtifactHash(sha256Hex(content))).toBe(true);
      }),
      RUN,
    );
  });

  it("is true for a digest built only from the digit half of the alphabet and only from the letter half", () => {
    const digitsOnly = fc
      .array(fc.constantFrom(..."0123456789".split("")), {
        minLength: 64,
        maxLength: 64,
      })
      .map((cs) => cs.join(""));
    const lettersOnly = fc
      .array(fc.constantFrom(..."abcdef".split("")), {
        minLength: 64,
        maxLength: 64,
      })
      .map((cs) => cs.join(""));
    fc.assert(
      fc.property(digitsOnly, lettersOnly, (digits, letters) => {
        expect(isArtifactHash(digits)).toBe(true);
        expect(isArtifactHash(letters)).toBe(true);
      }),
      RUN,
    );
  });
});

describe("isArtifactHash: property — length boundaries", () => {
  it("is false for any hex string shorter than 64 characters, including the empty string and 63", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 63 }), (n) =>
        fc.assert(
          fc.property(hexOfLength(n), (short) => {
            expect(short.length).toBeLessThan(64);
            expect(isArtifactHash(short)).toBe(false);
          }),
          { seed: 42, numRuns: 5 },
        ),
      ),
      RUN,
    );
  });

  it("is false for any hex string longer than 64 characters", () => {
    fc.assert(
      fc.property(
        hex64Arb,
        fc.array(hexCharArb, { minLength: 1, maxLength: 40 }).map((cs) => cs.join("")),
        (hash, extra) => {
          expect(isArtifactHash(hash + extra)).toBe(false);
        },
      ),
      RUN,
    );
  });

  it("is false for a valid digest with anything non-empty appended", () => {
    fc.assert(
      fc.property(hex64Arb, fc.string({ minLength: 1, maxLength: 20 }), (hash, suffix) => {
        expect(isArtifactHash(hash + suffix)).toBe(false);
      }),
      RUN,
    );
  });

  it("is false for a valid digest with anything non-empty prepended", () => {
    fc.assert(
      fc.property(hex64Arb, fc.string({ minLength: 1, maxLength: 20 }), (hash, prefix) => {
        expect(isArtifactHash(prefix + hash)).toBe(false);
      }),
      RUN,
    );
  });

  it("is false for any strict prefix of a real digest, including the short hex string deadbeef", () => {
    fc.assert(
      fc.property(hex64Arb, fc.integer({ min: 0, max: 63 }), (hash, cut) => {
        expect(isArtifactHash(hash.slice(0, cut))).toBe(false);
        expect(isArtifactHash("deadbeef")).toBe(false);
        expect(isArtifactHash("")).toBe(false);
      }),
      RUN,
    );
  });
});

describe("isArtifactHash: property — case sensitivity", () => {
  it("is false for the fully upper-cased spelling of any digest that contains a letter", () => {
    fc.assert(
      fc.property(
        hex64Arb.filter((h) => /[a-f]/.test(h)),
        (hash) => {
          const upper = hash.toUpperCase();
          expect(upper).toHaveLength(64);
          expect(upper).not.toBe(hash);
          expect(isArtifactHash(upper)).toBe(false);
        },
      ),
      RUN,
    );
  });

  it("is false for any mixed-case spelling of a digest", () => {
    fc.assert(
      fc.property(
        hex64Arb,
        fc.array(fc.boolean(), { minLength: 64, maxLength: 64 }),
        (hash, flags) => {
          const mixed = Array.from(hash)
            .map((c, i) => (flags[i] ? c.toUpperCase() : c))
            .join("");
          fc.pre(mixed !== hash);
          expect(mixed).toHaveLength(64);
          expect(isArtifactHash(mixed)).toBe(false);
        },
      ),
      RUN,
    );
  });

  it("is false for the upper-cased hex rendering of a sha256 digest of any content", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (content) => {
        const digest = sha256Hex(content);
        fc.pre(/[a-f]/.test(digest));
        expect(isArtifactHash(digest.toUpperCase())).toBe(false);
      }),
      RUN,
    );
  });
});

describe("isArtifactHash: property — alphabet", () => {
  it("is false for a 64-character string with any single character outside 0-9a-f", () => {
    fc.assert(
      fc.property(hex64Arb, fc.integer({ min: 0, max: 63 }), nonHexCharArb, (hash, index, bad) => {
        const tampered = hash.slice(0, index) + bad + hash.slice(index + 1);
        expect(tampered).toHaveLength(64);
        expect(isArtifactHash(tampered)).toBe(false);
      }),
      RUN,
    );
  });

  it("is false for a 64-character string built entirely out of non-hex characters", () => {
    fc.assert(
      fc.property(
        fc.array(nonHexCharArb, { minLength: 64, maxLength: 64 }).map((cs) => cs.join("")),
        (junk) => {
          expect(junk).toHaveLength(64);
          expect(isArtifactHash(junk)).toBe(false);
        },
      ),
      RUN,
    );
  });

  it("is false for a 64-character digest whose characters were rotated in from a path separator or percent sign", () => {
    fc.assert(
      fc.property(hex64Arb, fc.constantFrom("/", "%", ".", " ", "\0"), (hash, bad) => {
        expect(isArtifactHash(bad + hash.slice(1))).toBe(false);
        expect(isArtifactHash(hash.slice(0, 63) + bad)).toBe(false);
      }),
      RUN,
    );
  });
});

describe("isArtifactHash: property — newlines", () => {
  it("is false for any multiline string, even when one of its lines is a real digest", () => {
    fc.assert(
      fc.property(
        hex64Arb,
        fc.array(
          fc.string({ maxLength: 20 }).map((s) => s.replace(/\n/g, "")),
          {
            minLength: 1,
            maxLength: 4,
          },
        ),
        fc.integer({ min: 0, max: 4 }),
        (hash, others, position) => {
          const lines = [...others];
          lines.splice(Math.min(position, lines.length), 0, hash);
          const multiline = lines.join("\n");
          expect(multiline).toContain("\n");
          expect(isArtifactHash(multiline)).toBe(false);
        },
      ),
      RUN,
    );
  });

  it("is false for a real digest with a leading or trailing newline or carriage return", () => {
    fc.assert(
      fc.property(hex64Arb, fc.constantFrom("\n", "\r\n", "\r"), (hash, br) => {
        expect(isArtifactHash(hash + br)).toBe(false);
        expect(isArtifactHash(br + hash)).toBe(false);
        expect(isArtifactHash(br + hash + br)).toBe(false);
      }),
      RUN,
    );
  });
});

describe("isArtifactHash: property — traversal is always refused", () => {
  it("is false for any relative traversal path, however deep", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 8 }),
        fc.constantFrom("secrets.env", "etc/passwd", "package.json", ".env", "id_rsa"),
        (depth, target) => {
          const path = "../".repeat(depth) + target;
          expect(isArtifactHash(path)).toBe(false);
        },
      ),
      RUN,
    );
  });

  it("is false for absolute paths and for the dot segments themselves", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          "/etc/passwd",
          "../secrets.env",
          "../../../etc/passwd",
          ".",
          "..",
          "./",
          "../",
          "/",
          "//etc/passwd",
          "C:\\Windows\\win.ini",
          "..\\..\\secrets.env",
        ),
        (path) => {
          expect(isArtifactHash(path)).toBe(false);
        },
      ),
      RUN,
    );
  });

  it("is false for percent-encoded traversals that only become slashes at decodeURIComponent", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          "..%2Fsecrets.env",
          "..%2f..%2fsecrets.env",
          "%2e%2e%2fetc%2fpasswd",
          "%2E%2E%2F%2E%2E%2Fsecrets.env",
          "%252e%252e%252fsecrets.env",
          "..%252Fsecrets.env",
        ),
        (encoded) => {
          expect(isArtifactHash(encoded)).toBe(false);
          expect(isArtifactHash(decodeURIComponent(encoded))).toBe(false);
        },
      ),
      RUN,
    );
  });

  it("is false for a traversal that is padded out to exactly 64 characters", () => {
    fc.assert(
      fc.property(hex64Arb, (hash) => {
        const traversal = "../secrets.env";
        const padded = (traversal + hash).slice(0, 64);
        expect(padded).toHaveLength(64);
        expect(isArtifactHash(padded)).toBe(false);
        const suffixed = `${hash}/../secrets.env`.slice(-64);
        expect(suffixed).toHaveLength(64);
        expect(isArtifactHash(suffixed)).toBe(false);
      }),
      RUN,
    );
  });

  it("is false for a real digest carrying a traversal segment alongside it", () => {
    fc.assert(
      fc.property(hex64Arb, (hash) => {
        expect(isArtifactHash(`../${hash}`)).toBe(false);
        expect(isArtifactHash(`${hash}/../secrets.env`)).toBe(false);
        expect(isArtifactHash(`${hash}/..`)).toBe(false);
        expect(isArtifactHash(`/${hash}`)).toBe(false);
      }),
      RUN,
    );
  });
});

describe("isArtifactHash: property — total and pure", () => {
  it("returns a boolean for every string input and never throws", () => {
    fc.assert(
      fc.property(arbitraryStringArb, (value) => {
        let result: unknown;
        expect(() => {
          result = isArtifactHash(value);
        }).not.toThrow();
        expect(typeof result).toBe("boolean");
      }),
      RUN,
    );
  });

  it("gives the same answer every time it is called with the same input", () => {
    fc.assert(
      fc.property(arbitraryStringArb, (value) => {
        const first = isArtifactHash(value);
        const second = isArtifactHash(value);
        const third = isArtifactHash(value);
        expect(second).toBe(first);
        expect(third).toBe(first);
      }),
      RUN,
    );
  });

  it("does not mutate or depend on the string instance it is handed", () => {
    fc.assert(
      fc.property(hex64Arb, arbitraryStringArb, (hash, other) => {
        const copy = `${hash}`;
        isArtifactHash(other);
        expect(isArtifactHash(copy)).toBe(true);
        expect(copy).toBe(hash);
      }),
      RUN,
    );
  });

  it("answers true for exactly the strings that are 64 lowercase hex characters", () => {
    fc.assert(
      fc.property(arbitraryStringArb, (value) => {
        const isDigest =
          value.length === 64 && Array.from(value).every((c) => HEX_CHARS.includes(c));
        expect(isArtifactHash(value)).toBe(isDigest);
      }),
      RUN,
    );
  });
});
