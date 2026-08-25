import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { isArtifactHash } from "../../src/store/port.js";

const HEX = "0123456789abcdef";
const DIGEST = "a".repeat(64);

function hexOfLength(n: number): string {
  let out = "";
  for (let i = 0; i < n; i += 1) out += HEX[i % HEX.length];
  return out;
}

describe("isArtifactHash: accepts real digests", () => {
  it("returns true for 64 characters drawn from 0-9a-f", () => {
    expect(isArtifactHash(hexOfLength(64))).toBe(true);
  });

  it("returns true for an all-zero and an all-f digest", () => {
    expect(isArtifactHash("0".repeat(64))).toBe(true);
    expect(isArtifactHash("f".repeat(64))).toBe(true);
  });

  it("returns true for every single hex character repeated 64 times", () => {
    for (const ch of HEX) {
      expect(isArtifactHash(ch.repeat(64))).toBe(true);
    }
  });

  it("accepts the lowercase hex rendering of an actual sha256 digest", () => {
    for (const content of ["", "hello", "gate log\nline two\n", "\u0000\u00ff"]) {
      const digest = createHash("sha256").update(content).digest("hex");
      expect(digest).toHaveLength(64);
      expect(isArtifactHash(digest)).toBe(true);
    }
  });

  it("accepts a digest of binary content, the way putArtifact renders it", () => {
    const digest = createHash("sha256")
      .update(Buffer.from([0, 1, 2, 255]))
      .digest("hex");
    expect(isArtifactHash(digest)).toBe(true);
  });
});

describe("isArtifactHash: rejects traversal", () => {
  it("returns false for filesystem traversal spellings", () => {
    const traversals = [
      "../secrets.env",
      "../../secrets.env",
      "../../../etc/passwd",
      "/etc/passwd",
      "..",
      "../",
      "./",
      ".",
      "..\\..\\windows\\system32",
      "artifacts/../../secrets.env",
      "%2e%2e%2fsecrets.env",
      "%2F%2E%2E%2Fetc%2Fpasswd",
      "..%2f..%2fsecrets.env",
      "\u0000../secrets.env",
    ];
    for (const value of traversals) {
      expect(isArtifactHash(value)).toBe(false);
    }
  });

  it("returns false for a traversal padded out to exactly 64 characters", () => {
    const padded = "../secrets.env".padEnd(64, "a");
    expect(padded).toHaveLength(64);
    expect(isArtifactHash(padded)).toBe(false);
  });

  it("returns false for a 64-character percent-encoded traversal", () => {
    // 7 repeats is 63 characters, one short of a digest; 8 gives room to trim.
    const encoded = "%2e%2e%2f".repeat(8).slice(0, 64);
    expect(encoded).toHaveLength(64);
    expect(isArtifactHash(encoded)).toBe(false);
  });

  it("returns false for an absolute path made of hex characters", () => {
    const value = `/${"a".repeat(63)}`;
    expect(value).toHaveLength(64);
    expect(isArtifactHash(value)).toBe(false);
  });
});

describe("isArtifactHash: rejects the empty string", () => {
  it("returns false for ''", () => {
    expect(isArtifactHash("")).toBe(false);
  });
});

describe("isArtifactHash: length boundaries", () => {
  it("returns false for every hex string shorter than 64 characters", () => {
    for (let n = 0; n < 64; n += 1) {
      expect(isArtifactHash(hexOfLength(n))).toBe(false);
    }
  });

  it("returns false for a short hex string like deadbeef", () => {
    expect(isArtifactHash("deadbeef")).toBe(false);
  });

  it("returns false at 63 characters and true at exactly 64", () => {
    expect(isArtifactHash(hexOfLength(63))).toBe(false);
    expect(isArtifactHash(hexOfLength(64))).toBe(true);
  });

  it("returns false for hex strings longer than 64 characters", () => {
    for (const n of [65, 66, 96, 128, 129, 1024]) {
      expect(isArtifactHash(hexOfLength(n))).toBe(false);
    }
  });

  it("returns false for a valid digest with anything appended", () => {
    for (const suffix of ["a", "0", "/", ".", "x", " ", "\n", "/../secrets.env", DIGEST]) {
      expect(isArtifactHash(DIGEST + suffix)).toBe(false);
    }
  });

  it("returns false for a valid digest with anything prepended", () => {
    for (const prefix of ["a", "0", "/", "../", "%2f", " ", "\n", DIGEST]) {
      expect(isArtifactHash(prefix + DIGEST)).toBe(false);
    }
  });
});

describe("isArtifactHash: case sensitivity", () => {
  it("returns false for an upper-cased 64-character digest", () => {
    const digest = createHash("sha256").update("case").digest("hex");
    expect(isArtifactHash(digest.toUpperCase())).toBe(false);
  });

  it("returns false for all-uppercase hex of length 64", () => {
    expect(isArtifactHash("A".repeat(64))).toBe(false);
    expect(isArtifactHash("ABCDEF0123456789".repeat(4))).toBe(false);
  });

  it("returns false for mixed-case hex of length 64", () => {
    const mixed = `${"a".repeat(63)}A`;
    expect(mixed).toHaveLength(64);
    expect(isArtifactHash(mixed)).toBe(false);
    expect(isArtifactHash(`A${"a".repeat(63)}`)).toBe(false);
    expect(isArtifactHash("aBcDeF0123456789".repeat(4))).toBe(false);
  });

  it("returns false for every uppercase hex letter substituted into a digest", () => {
    for (const ch of "ABCDEF") {
      expect(isArtifactHash(`${ch}${"0".repeat(63)}`)).toBe(false);
      expect(isArtifactHash(`${"0".repeat(63)}${ch}`)).toBe(false);
      expect(isArtifactHash(`${"0".repeat(31)}${ch}${"0".repeat(32)}`)).toBe(false);
    }
  });
});

describe("isArtifactHash: characters outside 0-9a-f", () => {
  const illegal = [
    "/",
    "\\",
    ".",
    "%",
    "-",
    "_",
    ":",
    "*",
    "?",
    "~",
    "g",
    "z",
    "G",
    "Z",
    " ",
    "\t",
    "\n",
    "\r",
    "\v",
    "\f",
    "\u0000",
    "\u00e9",
    "\u00ff",
    "\u00a0",
    "\u3042",
    "\uff41",
    "\ufeff",
    "\u2028",
    "\u2029",
  ];

  it("returns false when one illegal character replaces the first hex character", () => {
    for (const ch of illegal) {
      const value = ch + "a".repeat(63);
      expect(isArtifactHash(value), JSON.stringify(value)).toBe(false);
    }
  });

  it("returns false when one illegal character replaces the last hex character", () => {
    for (const ch of illegal) {
      const value = "a".repeat(63) + ch;
      expect(isArtifactHash(value), JSON.stringify(value)).toBe(false);
    }
  });

  it("returns false when one illegal character sits in the middle", () => {
    for (const ch of illegal) {
      const value = "a".repeat(32) + ch + "a".repeat(31);
      expect(isArtifactHash(value), JSON.stringify(value)).toBe(false);
    }
  });

  it("returns false for a 64-character emoji-bearing string", () => {
    const value = `${"a".repeat(62)}\u{1f600}`;
    expect([...value].length).toBeLessThan(64);
    expect(value).toHaveLength(64);
    expect(isArtifactHash(value)).toBe(false);
  });
});

describe("isArtifactHash: newlines", () => {
  it("returns false for a digest followed by a newline", () => {
    expect(isArtifactHash(`${DIGEST}\n`)).toBe(false);
    expect(isArtifactHash(`${DIGEST}\r\n`)).toBe(false);
  });

  it("returns false for a digest preceded by a newline", () => {
    expect(isArtifactHash(`\n${DIGEST}`)).toBe(false);
  });

  it("returns false for a multiline value where one line is 64 hex characters", () => {
    expect(isArtifactHash(`${DIGEST}\n../secrets.env`)).toBe(false);
    expect(isArtifactHash(`../secrets.env\n${DIGEST}`)).toBe(false);
    expect(isArtifactHash(`not a hash\n${DIGEST}\ntrailing`)).toBe(false);
    expect(isArtifactHash(`${DIGEST}\n${DIGEST}`)).toBe(false);
  });

  it("returns false for a multiline value using CR or U+2028 as the break", () => {
    expect(isArtifactHash(`${DIGEST}\r../secrets.env`)).toBe(false);
    expect(isArtifactHash(`${DIGEST}\u2028../secrets.env`)).toBe(false);
  });
});

describe("isArtifactHash: totality and purity", () => {
  const inputs = [
    "",
    DIGEST,
    hexOfLength(64),
    "deadbeef",
    "../secrets.env",
    `${DIGEST}\n../secrets.env`,
    DIGEST.toUpperCase(),
    "\u0000",
    "a".repeat(100000),
    `${"a".repeat(63)}\u{1f600}`,
    " ".repeat(64),
  ];

  it("returns a boolean for every string input and never throws", () => {
    for (const value of inputs) {
      expect(() => isArtifactHash(value)).not.toThrow();
      expect(typeof isArtifactHash(value)).toBe("boolean");
    }
  });

  it("gives the same answer on repeated calls with the same input", () => {
    for (const value of inputs) {
      const first = isArtifactHash(value);
      expect(isArtifactHash(value)).toBe(first);
      expect(isArtifactHash(value)).toBe(first);
    }
  });

  it("does not mutate or depend on call order across inputs", () => {
    const forward = inputs.map((value) => isArtifactHash(value));
    const backward = [...inputs].reverse().map((value) => isArtifactHash(value));
    expect(backward.reverse()).toEqual(forward);
  });

  it("does not modify the string it is given", () => {
    const value = `${DIGEST}\n../secrets.env`;
    const copy = `${DIGEST}\n../secrets.env`;
    isArtifactHash(value);
    expect(value).toBe(copy);
  });
});
