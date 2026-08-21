import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isGeneratedUnit, stampUnit } from "../../src/service/unit.js";

/**
 * Oracle for the hash `isGeneratedUnit` checks: sha256 of the body's UTF-8
 * bytes, lowercase hex, 64 characters. Computed independently with node's
 * own crypto module, per the spec text, never by calling `stampUnit` and
 * trusting it.
 */
function sha256Hex(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

const PREFIX = "# ghostrail:generated ";

describe("isGeneratedUnit: valid markers stamped by stampUnit", () => {
  it("is true for an empty body", () => {
    expect(isGeneratedUnit(stampUnit(""))).toBe(true);
  });

  it("is true for a simple single-line body", () => {
    expect(isGeneratedUnit(stampUnit("[Unit]\nDescription=x\n"))).toBe(true);
  });

  it("is true for a multi-line unit body", () => {
    const body =
      "[Unit]\nDescription=ghostrail\n\n[Service]\nExecStart=/bin/x\n\n[Install]\nWantedBy=default.target\n";
    expect(isGeneratedUnit(stampUnit(body))).toBe(true);
  });

  it("is true for a body containing unicode characters", () => {
    const body = "Description=ghöstrail 幽霊 🚂\n";
    expect(isGeneratedUnit(stampUnit(body))).toBe(true);
  });

  it("is true for a body that itself contains a marker-shaped first line", () => {
    // Nothing about isGeneratedUnit should care what's inside the body; only
    // the outermost first line, matched against the whole body's hash.
    const body = "# ghostrail:generated deadbeef\nreal content\n";
    expect(isGeneratedUnit(stampUnit(body))).toBe(true);
  });

  it("is true for a body containing embedded CR and CRLF sequences", () => {
    const body = "line one\r\nline two\rline three\n";
    expect(isGeneratedUnit(stampUnit(body))).toBe(true);
  });

  it("is true when the body itself is empty after the marker's newline", () => {
    // Distinguish this from the no-newline case below: an empty body still
    // has a newline separating it from the marker, so it has a body (the
    // empty string), which is what stampUnit always produces for body "".
    const hash = sha256Hex("");
    const contents = `${PREFIX}${hash}\n`;
    expect(isGeneratedUnit(contents)).toBe(true);
  });
});

describe("isGeneratedUnit: no marker at all", () => {
  it("is false for an empty string", () => {
    expect(isGeneratedUnit("")).toBe(false);
  });

  it("is false for plain unit text with no marker", () => {
    expect(isGeneratedUnit("[Unit]\nDescription=hand written\n")).toBe(false);
  });

  it("is false for a completely unrelated first line", () => {
    expect(isGeneratedUnit("# just a comment\nDescription=x\n")).toBe(false);
  });

  it("is false when the first line is a different ghostrail-ish comment", () => {
    expect(isGeneratedUnit("# ghostrail:template abc123\nbody\n")).toBe(false);
  });

  it("is false when the prefix is present but has no leading space before the hash", () => {
    const hash = sha256Hex("body\n");
    // "# ghostrail:generated" immediately followed by the hash, no space.
    expect(isGeneratedUnit(`# ghostrail:generated${hash}\nbody\n`)).toBe(false);
  });

  it("is false when the line does not begin with the prefix (leading space before '#')", () => {
    const body = "body\n";
    const hash = sha256Hex(body);
    expect(isGeneratedUnit(` ${PREFIX}${hash}\n${body}`)).toBe(false);
  });
});

describe("isGeneratedUnit: no newline at all", () => {
  it("is false for a single line with no trailing newline, regardless of content", () => {
    expect(isGeneratedUnit("no newline anywhere in this string")).toBe(false);
  });

  it("is false even when the (newline-free) content looks exactly like a valid marker", () => {
    // The marker for an empty body, correctly hashed, but with the newline
    // stamped after it stripped off. Whatever the first line says, there is
    // no body here to have been stamped, so this must be false.
    const hash = sha256Hex("");
    const contents = `${PREFIX}${hash}`;
    expect(isGeneratedUnit(contents)).toBe(false);
  });

  it("is false for just the marker line of a real stamped unit, with no newline after it", () => {
    const stamped = stampUnit("[Service]\nExecStart=/bin/x\n");
    // The marker line alone, correctly hashed for the real body, but with no
    // newline: there is no body present, so this cannot be a valid marker.
    const firstLineOnly = stamped.split("\n")[0] ?? "";
    expect(firstLineOnly.length).toBeGreaterThan(0);
    expect(isGeneratedUnit(firstLineOnly)).toBe(false);
  });
});

describe("isGeneratedUnit: hash does not match the body", () => {
  it("is false when the body was edited after stamping", () => {
    const stamped = stampUnit("[Unit]\nDescription=original\n");
    const newlineIndex = stamped.indexOf("\n");
    expect(newlineIndex).toBeGreaterThan(-1);
    const markerLine = stamped.slice(0, newlineIndex);
    const tampered = `${markerLine}\n[Unit]\nDescription=edited by a human\n`;
    expect(isGeneratedUnit(tampered)).toBe(false);
  });

  it("is false when a single character is appended to the body", () => {
    const body = "[Service]\nExecStart=/bin/x\n";
    const stamped = stampUnit(body);
    const newlineIndex = stamped.indexOf("\n");
    const markerLine = stamped.slice(0, newlineIndex);
    expect(isGeneratedUnit(`${markerLine}\n${body}x`)).toBe(false);
  });

  it("is false when the recorded hash is empty", () => {
    const body = "content\n";
    expect(isGeneratedUnit(`${PREFIX}\n${body}`)).toBe(false);
  });

  it("is false when the recorded hash is garbage of the right length", () => {
    const body = "content\n";
    const garbage = "z".repeat(64);
    expect(isGeneratedUnit(`${PREFIX}${garbage}\n${body}`)).toBe(false);
  });

  it("is false when the recorded hash is one character short", () => {
    const body = "content\n";
    const hash = sha256Hex(body).slice(0, 63);
    expect(isGeneratedUnit(`${PREFIX}${hash}\n${body}`)).toBe(false);
  });

  it("is false when the recorded hash has one extra character", () => {
    const body = "content\n";
    const hash = `${sha256Hex(body)}a`;
    expect(isGeneratedUnit(`${PREFIX}${hash}\n${body}`)).toBe(false);
  });

  it("is false when the hash case does not match exactly, even though the value is equal", () => {
    const body = "a body whose hash should contain a hex letter\n";
    const hash = sha256Hex(body);
    // sha256 hex digests are effectively guaranteed to contain at least one
    // a-f letter for arbitrary input; uppercasing then changes the string.
    const upper = hash.toUpperCase();
    expect(upper).not.toBe(hash);
    expect(isGeneratedUnit(`${PREFIX}${upper}\n${body}`)).toBe(false);
  });

  it("is false when body and marker are swapped between two different stamped units", () => {
    const stampedA = stampUnit("unit A body\n");
    const stampedB = stampUnit("unit B body, a different length\n");
    const markerA = stampedA.slice(0, stampedA.indexOf("\n"));
    const bodyB = stampedB.slice(stampedB.indexOf("\n") + 1);
    expect(isGeneratedUnit(`${markerA}\n${bodyB}`)).toBe(false);
  });
});

describe("isGeneratedUnit: whitespace tolerated around the hash, hash itself exact", () => {
  it("is true when the marker line ends in a carriage return before the newline", () => {
    const body = "[Unit]\nDescription=crlf marker\n";
    const hash = sha256Hex(body);
    const contents = `${PREFIX}${hash}\r\n${body}`;
    expect(isGeneratedUnit(contents)).toBe(true);
  });

  it("is true with trailing spaces after the hash on the marker line", () => {
    const body = "content\n";
    const hash = sha256Hex(body);
    const contents = `${PREFIX}${hash}   \n${body}`;
    expect(isGeneratedUnit(contents)).toBe(true);
  });

  it("is true with a trailing tab after the hash on the marker line", () => {
    const body = "content\n";
    const hash = sha256Hex(body);
    const contents = `${PREFIX}${hash}\t\n${body}`;
    expect(isGeneratedUnit(contents)).toBe(true);
  });

  it("is true with extra spaces between the prefix and the hash", () => {
    const body = "content\n";
    const hash = sha256Hex(body);
    const contents = `# ghostrail:generated    ${hash}\n${body}`;
    expect(isGeneratedUnit(contents)).toBe(true);
  });

  it("is false when whitespace is embedded inside the hash itself, splitting it in two", () => {
    const body = "content\n";
    const hash = sha256Hex(body);
    const mid = Math.floor(hash.length / 2);
    const splitHash = `${hash.slice(0, mid)} ${hash.slice(mid)}`;
    const contents = `${PREFIX}${splitHash}\n${body}`;
    expect(isGeneratedUnit(contents)).toBe(false);
  });
});

describe("isGeneratedUnit: totality, never throws", () => {
  const inputs: Array<[string, string]> = [
    ["empty string", ""],
    ["only a newline", "\n"],
    ["only whitespace", "   \t  "],
    ["null byte embedded", "abc def\nrest"],
    ["lone surrogate", "abc\ud800def\nrest"],
    ["very long single line, no newline", "x".repeat(5000)],
    ["prefix with no hash and no newline", PREFIX],
    ["just the prefix and a newline", `${PREFIX}\n`],
    ["many blank lines", "\n\n\n\n\n"],
  ];

  it.each(inputs)("does not throw and returns a boolean for: %s", (_label, input) => {
    let result: boolean | undefined;
    expect(() => {
      result = isGeneratedUnit(input);
    }).not.toThrow();
    expect(typeof result).toBe("boolean");
  });
});
