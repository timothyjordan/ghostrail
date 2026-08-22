import { createHash } from "node:crypto";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isGeneratedUnit, stampUnit } from "../../src/service/unit.js";

function sha256Hex(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

const PREFIX = "# ghostrail:generated ";

// fast-check 4.9.0 has no fc.stringOf; build custom character-restricted
// strings as fc.array(charArb).map(cs => cs.join("")) instead.
const noNewlineCharArb = fc.string({ minLength: 1, maxLength: 1 }).filter((c) => c !== "\n");
const noNewlineStringArb = fc.array(noNewlineCharArb, { maxLength: 40 }).map((cs) => cs.join(""));

const whitespacePadArb = fc
  .array(fc.constantFrom(" ", "\t"), { minLength: 1, maxLength: 6 })
  .map((cs) => cs.join(""));

describe("isGeneratedUnit: property — round trip with stampUnit", () => {
  it("is always true for anything stampUnit produces", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 500 }), (body) => {
        expect(isGeneratedUnit(stampUnit(body))).toBe(true);
      }),
    );
  });
});

describe("isGeneratedUnit: property — no newline is always false", () => {
  it("is false for any string with no newline character at all, regardless of shape", () => {
    fc.assert(
      fc.property(noNewlineStringArb, (s) => {
        expect(s.includes("\n")).toBe(false);
        expect(isGeneratedUnit(s)).toBe(false);
      }),
    );
  });
});

describe("isGeneratedUnit: property — tampering the body invalidates the marker", () => {
  it("is false once anything is appended to a correctly stamped body", () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 200 }),
        fc.string({ minLength: 1, maxLength: 50 }),
        (body, suffix) => {
          const stamped = stampUnit(body);
          const newlineIndex = stamped.indexOf("\n");
          const markerLine = stamped.slice(0, newlineIndex);
          const tampered = `${markerLine}\n${body}${suffix}`;
          expect(isGeneratedUnit(tampered)).toBe(false);
        },
      ),
    );
  });

  it("is false when the recorded hash and the actual body come from different bodies", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), fc.string({ maxLength: 200 }), (bodyA, bodyB) => {
        fc.pre(bodyA !== bodyB);
        const markerLine = `${PREFIX}${sha256Hex(bodyA)}`;
        expect(isGeneratedUnit(`${markerLine}\n${bodyB}`)).toBe(false);
      }),
    );
  });
});

describe("isGeneratedUnit: property — whitespace tolerated around the hash, exact hash required", () => {
  it("stays true when arbitrary space/tab padding is added around the hash", () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 200 }),
        whitespacePadArb,
        whitespacePadArb,
        (body, beforePad, afterPad) => {
          const hash = sha256Hex(body);
          const contents = `# ghostrail:generated ${beforePad}${hash}${afterPad}\n${body}`;
          expect(isGeneratedUnit(contents)).toBe(true);
        },
      ),
    );
  });

  it("stays true when the marker line ends in a carriage return", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (body) => {
        const hash = sha256Hex(body);
        const contents = `${PREFIX}${hash}\r\n${body}`;
        expect(isGeneratedUnit(contents)).toBe(true);
      }),
    );
  });

  it("goes false if the hash's own case is changed, even though padding around it is untouched", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (body) => {
        const hash = sha256Hex(body);
        const upper = hash.toUpperCase();
        fc.pre(upper !== hash); // only meaningful when the hash has a-f letters
        const contents = `${PREFIX}${upper}\n${body}`;
        expect(isGeneratedUnit(contents)).toBe(false);
      }),
    );
  });
});

describe("isGeneratedUnit: property — totality", () => {
  it("never throws and always returns a boolean, for any string", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 500 }), (s) => {
        let result: boolean | undefined;
        expect(() => {
          result = isGeneratedUnit(s);
        }).not.toThrow();
        expect(typeof result).toBe("boolean");
      }),
    );
  });
});
