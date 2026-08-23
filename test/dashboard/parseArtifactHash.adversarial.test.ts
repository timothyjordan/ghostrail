import { describe, expect, it } from "vitest";
import { parseArtifactHash } from "../../src/dashboard/routes.js";

/**
 * Oracle: .testbotpro/specs/parseArtifactHash.md (and, for the agreement
 * clause, .testbotpro/specs/isArtifactHash.md).
 *
 * The spec pins:
 *   - "Returns the hash string when `hash` is exactly 64 lowercase hex
 *     characters."
 *   - "Returns undefined when `hash` is absent, empty, or anything other than
 *     64 lowercase hex characters."
 *   - "Returns undefined for a `hash` that would traverse the filesystem, such
 *     as `../../../etc/passwd` or a percent-decoded equivalent." (TJ-1641)
 *   - Must: "Read the first value for a repeated `hash` parameter."
 *   - Must: "Be total: return a string or undefined for any `URLSearchParams`,
 *     never throw."
 *   - Must: "Be pure: it must not mutate the params it is given."
 *   - Must: "Agree exactly with `isArtifactHash` about which strings are
 *     hashes; the two must never disagree on any input." `isArtifactHash`'s own
 *     spec defines a hash as "a sha256 digest as 64 lowercase hex characters",
 *     which is the shared oracle encoded as `isDigest` below.
 *   - Must not: uppercase or mixed-case hex; any length other than 64; and no
 *     "normalize, trim, lowercase, or otherwise repair" before deciding.
 */

/** The shared oracle both `parseArtifactHash` and `isArtifactHash` must obey. */
function isDigest(value: string): boolean {
  if (value.length !== 64) return false;
  for (const ch of value) {
    const ok = (ch >= "0" && ch <= "9") || (ch >= "a" && ch <= "f");
    if (!ok) return false;
  }
  return true;
}

/**
 * Build params from literal key/value pairs so nothing is percent-decoded on
 * the way in: the value the test names is exactly the value the unit sees.
 */
function params(...pairs: Array<[string, string]>): URLSearchParams {
  return new URLSearchParams(pairs);
}

const DIGEST = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const ZEROS = "0".repeat(64);
const EFFS = "f".repeat(64);
const ALL_HEX_CHARS = "0123456789abcdef".repeat(4); // 64 chars, every hex digit

describe("parseArtifactHash: accepts a real digest", () => {
  it("returns the hash when it is exactly 64 lowercase hex characters", () => {
    expect(parseArtifactHash(params(["hash", DIGEST]))).toBe(DIGEST);
  });

  it("accepts the all-zero and all-f boundary digests", () => {
    expect(parseArtifactHash(params(["hash", ZEROS]))).toBe(ZEROS);
    expect(parseArtifactHash(params(["hash", EFFS]))).toBe(EFFS);
  });

  it("accepts a digest that uses every hex character", () => {
    expect(parseArtifactHash(params(["hash", ALL_HEX_CHARS]))).toBe(ALL_HEX_CHARS);
  });

  it("returns the value unchanged, character for character", () => {
    const value = ALL_HEX_CHARS;
    const got = parseArtifactHash(params(["hash", value]));
    expect(got).toBe(value);
    expect(got?.length).toBe(64);
  });

  it("ignores other query parameters sitting alongside the hash", () => {
    const p = params(
      ["path", "github.com/owner/name"],
      ["run", "2026-08-23T00-00-00"],
      ["hash", DIGEST],
    );
    expect(parseArtifactHash(p)).toBe(DIGEST);
  });
});

describe("parseArtifactHash: missing or empty", () => {
  it("returns undefined for empty params", () => {
    expect(parseArtifactHash(new URLSearchParams())).toBeUndefined();
  });

  it("returns undefined when no `hash` parameter is present", () => {
    expect(parseArtifactHash(params(["path", "/tmp/gr"], ["run", "r1"]))).toBeUndefined();
  });

  it("returns undefined for an empty `hash` value", () => {
    expect(parseArtifactHash(params(["hash", ""]))).toBeUndefined();
    expect(parseArtifactHash(new URLSearchParams("hash="))).toBeUndefined();
    expect(parseArtifactHash(new URLSearchParams("hash"))).toBeUndefined();
  });

  it("does not read a digest out of a differently named parameter", () => {
    expect(parseArtifactHash(params(["run", DIGEST]))).toBeUndefined();
    expect(parseArtifactHash(params(["path", DIGEST]))).toBeUndefined();
    expect(parseArtifactHash(params(["HASH", DIGEST]))).toBeUndefined();
    expect(parseArtifactHash(params(["Hash", DIGEST]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash2", DIGEST]))).toBeUndefined();
    expect(parseArtifactHash(params([" hash", DIGEST]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash ", DIGEST]))).toBeUndefined();
  });
});

describe("parseArtifactHash: case must not be repaired", () => {
  it("returns undefined for an upper-cased digest", () => {
    expect(parseArtifactHash(params(["hash", DIGEST.toUpperCase()]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash", EFFS.toUpperCase()]))).toBeUndefined();
  });

  it("returns undefined for mixed-case hex, including a single upper-case character", () => {
    const oneUpper = `${DIGEST.slice(0, 10)}${DIGEST.slice(10, 11).toUpperCase()}${DIGEST.slice(11)}`;
    expect(oneUpper).toHaveLength(64);
    expect(parseArtifactHash(params(["hash", oneUpper]))).toBeUndefined();

    const lastUpper = `${EFFS.slice(0, 63)}F`;
    expect(parseArtifactHash(params(["hash", lastUpper]))).toBeUndefined();

    const firstUpper = `F${EFFS.slice(1)}`;
    expect(parseArtifactHash(params(["hash", firstUpper]))).toBeUndefined();
  });
});

describe("parseArtifactHash: length boundaries", () => {
  it("returns undefined for 63 hex characters", () => {
    expect(parseArtifactHash(params(["hash", "a".repeat(63)]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash", DIGEST.slice(0, 63)]))).toBeUndefined();
  });

  it("returns undefined for 65 hex characters", () => {
    expect(parseArtifactHash(params(["hash", "a".repeat(65)]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash", `${DIGEST}a`]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash", `a${DIGEST}`]))).toBeUndefined();
  });

  it("returns undefined for a short hex string like `deadbeef`", () => {
    expect(parseArtifactHash(params(["hash", "deadbeef"]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash", "0"]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash", "abc"]))).toBeUndefined();
  });

  it("returns undefined for a very long hex string", () => {
    expect(parseArtifactHash(params(["hash", "a".repeat(128)]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash", DIGEST.repeat(2)]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash", "b".repeat(10_000)]))).toBeUndefined();
  });
});

describe("parseArtifactHash: non-hex characters", () => {
  it("returns undefined for a 64-character string containing a non-hex letter", () => {
    for (const bad of ["g", "z", "G", "x"]) {
      const value = `${bad}${DIGEST.slice(1)}`;
      expect(value).toHaveLength(64);
      expect(parseArtifactHash(params(["hash", value]))).toBeUndefined();
    }
  });

  it("returns undefined when a single character is swapped for punctuation, whitespace, or a null byte", () => {
    for (const bad of ["/", ".", "%", "-", "_", " ", "\t", "\n", "\r", "\0", "+", "?", "#", "\\"]) {
      const value = `${DIGEST.slice(0, 32)}${bad}${DIGEST.slice(33)}`;
      expect(value).toHaveLength(64);
      expect(parseArtifactHash(params(["hash", value]))).toBeUndefined();
    }
  });

  it("returns undefined for a 64-character string with a non-ASCII character", () => {
    const value = `${DIGEST.slice(0, 63)}é`;
    expect(value).toHaveLength(64);
    expect(parseArtifactHash(params(["hash", value]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash", "é".repeat(64)]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash", "ﬀ".repeat(64)]))).toBeUndefined();
  });

  it("returns undefined for a `0x`-prefixed digest", () => {
    expect(parseArtifactHash(params(["hash", `0x${DIGEST}`]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash", `0x${DIGEST.slice(2)}`]))).toBeUndefined();
  });
});

describe("parseArtifactHash: must not normalize, trim, or repair", () => {
  it("returns undefined for a digest with surrounding whitespace", () => {
    for (const value of [
      ` ${DIGEST}`,
      `${DIGEST} `,
      ` ${DIGEST} `,
      `\t${DIGEST}`,
      `${DIGEST}\n`,
      `\n${DIGEST}`,
      `${DIGEST}\r\n`,
    ]) {
      expect(parseArtifactHash(params(["hash", value]))).toBeUndefined();
    }
  });

  it("returns undefined for a multiline value even when one line is a digest", () => {
    expect(parseArtifactHash(params(["hash", `notahash\n${DIGEST}`]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash", `${DIGEST}\n${EFFS}`]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash", `${DIGEST}\n../../etc/passwd`]))).toBeUndefined();
  });

  it("returns undefined for a digest carrying a file extension or a path segment", () => {
    expect(parseArtifactHash(params(["hash", `${DIGEST}.json`]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash", `artifacts/${DIGEST}`]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash", `${DIGEST}/`]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash", `./${DIGEST}`]))).toBeUndefined();
  });
});

describe("parseArtifactHash: filesystem traversal (TJ-1641)", () => {
  const traversals = [
    "../../../etc/passwd",
    "../secrets.env",
    "/etc/passwd",
    "..",
    "../",
    "./..",
    "....//....//etc/passwd",
    "..\\..\\windows\\system32",
    "/",
    "~/.ssh/id_rsa",
    "/home/timothy/.config/ghostrail/config.toml",
    `../${DIGEST}`,
    `${DIGEST}/../../etc/passwd`,
  ];

  it("returns undefined for a literal traversal value", () => {
    for (const value of traversals) {
      expect(parseArtifactHash(params(["hash", value]))).toBeUndefined();
    }
  });

  it("returns undefined for a traversal that arrives percent-encoded in the query string", () => {
    const encoded = [
      "hash=..%2F..%2F..%2Fetc%2Fpasswd",
      "hash=%2E%2E%2F%2E%2E%2Fsecrets.env",
      "hash=%2Fetc%2Fpasswd",
      "hash=..%252F..%252Fetc%252Fpasswd",
      "hash=%2e%2e/%2e%2e/etc/passwd",
    ];
    for (const query of encoded) {
      expect(parseArtifactHash(new URLSearchParams(query))).toBeUndefined();
    }
  });

  it("returns undefined for a traversal padded to exactly 64 characters", () => {
    const padded = `${"../".repeat(19)}etc/pw`; // 57 + 6 = 63
    const value = `${padded}/`;
    expect(value).toHaveLength(64);
    expect(parseArtifactHash(params(["hash", value]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash", ".".repeat(64)]))).toBeUndefined();
    expect(parseArtifactHash(params(["hash", "/".repeat(64)]))).toBeUndefined();
  });
});

describe("parseArtifactHash: repeated parameters", () => {
  it("reads the first value when `hash` is repeated", () => {
    const p = params(["hash", DIGEST], ["hash", EFFS]);
    expect(parseArtifactHash(p)).toBe(DIGEST);
  });

  it("returns undefined when the first `hash` is not a digest, even if a later one is", () => {
    expect(
      parseArtifactHash(params(["hash", "../../../etc/passwd"], ["hash", DIGEST])),
    ).toBeUndefined();
    expect(parseArtifactHash(params(["hash", ""], ["hash", DIGEST]))).toBeUndefined();
    expect(
      parseArtifactHash(params(["hash", DIGEST.toUpperCase()], ["hash", DIGEST])),
    ).toBeUndefined();
    expect(parseArtifactHash(new URLSearchParams(`hash=&hash=${DIGEST}`))).toBeUndefined();
  });

  it("still returns the first value when the repeats are identical", () => {
    expect(parseArtifactHash(params(["hash", DIGEST], ["hash", DIGEST]))).toBe(DIGEST);
  });
});

describe("parseArtifactHash: purity", () => {
  it("does not mutate the params it is given", () => {
    const p = new URLSearchParams([
      ["path", "github.com/owner/name"],
      ["hash", DIGEST],
      ["hash", EFFS],
      ["run", "r1"],
    ]);
    const before = p.toString();
    const keysBefore = [...p.keys()];
    const hashesBefore = p.getAll("hash");

    parseArtifactHash(p);

    expect(p.toString()).toBe(before);
    expect([...p.keys()]).toEqual(keysBefore);
    expect(p.getAll("hash")).toEqual(hashesBefore);
  });

  it("does not mutate params that carry a rejected value", () => {
    const p = new URLSearchParams([["hash", "  ../../etc/passwd  "]]);
    const before = p.toString();
    parseArtifactHash(p);
    expect(p.toString()).toBe(before);
    expect(p.getAll("hash")).toEqual(["  ../../etc/passwd  "]);
  });

  it("returns the same answer when called repeatedly on the same params", () => {
    const p = params(["hash", DIGEST]);
    expect(parseArtifactHash(p)).toBe(DIGEST);
    expect(parseArtifactHash(p)).toBe(DIGEST);
    expect(parseArtifactHash(p)).toBe(DIGEST);
  });
});

describe("parseArtifactHash: totality", () => {
  const hostile = [
    "",
    " ",
    "\0",
    "\n\n\n",
    "%",
    "%zz",
    "%2",
    "__proto__",
    "constructor",
    "toString",
    "null",
    "undefined",
    "[object Object]",
    "\uD800", // lone surrogate
    "𝟘".repeat(64), // 64 code points, non-ASCII digits
    "a".repeat(100_000),
    DIGEST,
  ];

  it("never throws and always returns a string or undefined", () => {
    for (const value of hostile) {
      let got: string | undefined;
      expect(() => {
        got = parseArtifactHash(params(["hash", value]));
      }).not.toThrow();
      expect(got === undefined || typeof got === "string").toBe(true);
    }
  });

  it("never throws for params built from odd raw query strings", () => {
    const queries = [
      "",
      "?",
      "&&&",
      "hash",
      "hash=&hash=&hash=",
      "=nokey",
      "hash=%E0%A4%A",
      "hash=a+b",
      `hash=${DIGEST}&hash=${DIGEST}`,
      `${"x=1&".repeat(1000)}hash=${DIGEST}`,
    ];
    for (const query of queries) {
      expect(() => parseArtifactHash(new URLSearchParams(query))).not.toThrow();
    }
  });

  it("treats `+` as the space it decodes to rather than repairing it", () => {
    // `hash=a+b...` decodes to a value containing a space, which is not hex.
    expect(
      parseArtifactHash(new URLSearchParams(`hash=${DIGEST.slice(0, 32)}+${DIGEST.slice(33)}`)),
    ).toBeUndefined();
  });
});

describe("parseArtifactHash: agrees with the shared digest definition", () => {
  const table = [
    DIGEST,
    ZEROS,
    EFFS,
    ALL_HEX_CHARS,
    DIGEST.toUpperCase(),
    DIGEST.slice(0, 63),
    `${DIGEST}0`,
    "deadbeef",
    "",
    " ",
    "../../../etc/passwd",
    "/etc/passwd",
    `${DIGEST}\n`,
    `\n${DIGEST}`,
    `g${DIGEST.slice(1)}`,
    ".".repeat(64),
    "z".repeat(64),
    `${DIGEST.slice(0, 63)}é`,
  ];

  it("returns the value exactly when the shared oracle calls it a digest, and undefined otherwise", () => {
    for (const value of table) {
      const got = parseArtifactHash(params(["hash", value]));
      if (isDigest(value)) {
        expect(got, `expected ${JSON.stringify(value)} to be accepted`).toBe(value);
      } else {
        expect(got, `expected ${JSON.stringify(value)} to be refused`).toBeUndefined();
      }
    }
  });

  it("accepts every single-character mutation only when it stays lowercase hex", () => {
    const hexChars = "0123456789abcdef";
    for (const ch of `${hexChars}ABCDEFghz./%- \t\n\0é`) {
      const value = `${DIGEST.slice(0, 20)}${ch}${DIGEST.slice(21)}`;
      const got = parseArtifactHash(params(["hash", value]));
      if (isDigest(value)) {
        expect(got, `expected ${JSON.stringify(ch)} to be accepted`).toBe(value);
      } else {
        expect(got, `expected ${JSON.stringify(ch)} to be refused`).toBeUndefined();
      }
    }
  });
});
