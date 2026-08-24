import { describe, expect, it } from "vitest";

import { parseRegions } from "../../src/init/regions.js";

/**
 * Indexed access with strict-mode `undefined` narrowed away. Throws rather than
 * asserting, so a genuinely missing element fails loudly instead of silently
 * comparing against undefined.
 */
function at<T>(items: readonly T[] | Record<string, T>, index: number | string): T {
  const value = (items as Record<string | number, T | undefined>)[index];
  if (value === undefined) throw new Error(`no element at ${String(index)}`);
  return value;
}

type Parse = ReturnType<typeof parseRegions>;

/** Canonical opening marker for `id`. */
const open = (id: string) => `<!-- ghostrail:managed id="${id}" -->`;
/** Canonical closing marker. */
const close = "<!-- /ghostrail:managed -->";

/**
 * Every result must be one of the two shapes in the contract, and an error must
 * carry a non-empty message.
 */
function expectWellFormedResult(result: Parse): void {
  expect(result).toBeTypeOf("object");
  expect(result).not.toBeNull();
  expect(typeof result.ok).toBe("boolean");
  if (result.ok) {
    expect(Array.isArray(result.regions)).toBe(true);
  } else {
    expect(typeof result.error).toBe("string");
    expect(result.error.length).toBeGreaterThan(0);
  }
}

/** Assert an error result that leaks no partial region list. */
function expectError(result: Parse): void {
  expectWellFormedResult(result);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.trim().length).toBeGreaterThan(0);
  // "Must not return a partial region list alongside an error."
  expect((result as unknown as { regions?: unknown }).regions).toBeUndefined();
}

function expectOk(result: Parse) {
  expectWellFormedResult(result);
  if (!result.ok) {
    throw new Error(`expected ok, got error: ${result.error}`);
  }
  return result;
}

describe("parseRegions: well-formed text", () => {
  it("returns an empty region list for text with no markers at all", () => {
    const text = "# A prompt\n\nScaffolded before regions existed.\n";
    const result = expectOk(parseRegions(text));
    expect(result.regions).toEqual([]);
  });

  it("treats the empty string as well-formed with no regions", () => {
    const result = expectOk(parseRegions(""));
    expect(result.regions).toEqual([]);
  });

  it("finds a single region and reports its id and body", () => {
    const text = `before\n${open("result-contract")}managed body${close}\nafter`;
    const result = expectOk(parseRegions(text));
    expect(result.regions).toHaveLength(1);
    expect(at(result.regions, 0).id).toBe("result-contract");
    expect(at(result.regions, 0).body).toBe("managed body");
  });

  it("reports start at the first character of the opening marker", () => {
    const prefix = "lead in text\n";
    const text = `${prefix}${open("a")}body${close}trailer`;
    const result = expectOk(parseRegions(text));
    expect(at(result.regions, 0).start).toBe(prefix.length);
    expect(text[at(result.regions, 0).start]).toBe("<");
  });

  it("reports end just past the last character of the closing marker", () => {
    const text = `${open("a")}body${close}trailer`;
    const region = at(expectOk(parseRegions(text)).regions, 0);
    expect(region.end).toBe(text.length - "trailer".length);
    expect(text.slice(region.end)).toBe("trailer");
  });

  it("makes text.slice(start, end) the whole block, markers included", () => {
    const block = `${open("block-id")}\ninner\n${close}`;
    const text = `head\n\n${block}\n\ntail\n`;
    const region = at(expectOk(parseRegions(text)).regions, 0);
    expect(text.slice(region.start, region.end)).toBe(block);
    expect(text.slice(region.start, region.end)).toContain(region.body);
  });

  it("excludes both markers from body", () => {
    const text = `${open("a")}BODY${close}`;
    const region = at(expectOk(parseRegions(text)).regions, 0);
    expect(region.body).toBe("BODY");
    expect(region.body).not.toContain("ghostrail:managed");
    expect(region.body).not.toContain("<!--");
    expect(region.body).not.toContain("-->");
  });

  it("returns every region in document order", () => {
    const text = [
      "intro",
      `${open("first")}one${close}`,
      "middle prose",
      `${open("second")}two${close}`,
      "more prose",
      `${open("third")}three${close}`,
      "outro",
    ].join("\n");
    const result = expectOk(parseRegions(text));
    expect(result.regions.map((r) => r.id)).toEqual(["first", "second", "third"]);
    expect(result.regions.map((r) => r.body)).toEqual(["one", "two", "three"]);
    const starts = result.regions.map((r) => r.start);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    for (const region of result.regions) {
      expect(region.start).toBeLessThan(region.end);
      expect(text.slice(region.start, region.end).startsWith("<!--")).toBe(true);
      expect(text.slice(region.start, region.end).endsWith("-->")).toBe(true);
    }
  });

  it("does not report regions in id order when that differs from document order", () => {
    const text = `${open("zulu")}z${close}\n${open("alpha")}a${close}`;
    const result = expectOk(parseRegions(text));
    expect(result.regions.map((r) => r.id)).toEqual(["zulu", "alpha"]);
  });

  it("accepts an empty body", () => {
    const text = `${open("empty")}${close}`;
    const region = at(expectOk(parseRegions(text)).regions, 0);
    expect(region.body).toBe("");
    expect(text.slice(region.start, region.end)).toBe(text);
  });

  it("accepts a body that spans many lines and keeps it verbatim", () => {
    const body = "\nline one\n\n  indented line\n\ttabbed\nline four\n";
    const text = `${open("multi")}${body}${close}`;
    const region = at(expectOk(parseRegions(text)).regions, 0);
    expect(region.body).toBe(body);
  });

  it("accepts a body containing HTML comments that are not markers", () => {
    const body = "text <!-- a plain comment --> more <!--ghostrailish--> end";
    const text = `${open("with-comment")}${body}${close}`;
    const region = at(expectOk(parseRegions(text)).regions, 0);
    expect(region.body).toBe(body);
  });

  it("accepts a body containing marker-like prose in backticks", () => {
    const body = "\nUse `ghostrail:managed` to mark a region.\n";
    const text = `${open("doc")}${body}${close}`;
    const region = at(expectOk(parseRegions(text)).regions, 0);
    expect(region.body).toBe(body);
  });

  it("reads the id exactly as written between the quotes", () => {
    for (const id of ["a", "0", "z9", "result-contract", "a-b-c-d", "a-", "9-0", "x".repeat(64)]) {
      const result = expectOk(parseRegions(`${open(id)}b${close}`));
      expect(result.regions).toHaveLength(1);
      expect(at(result.regions, 0).id).toBe(id);
    }
  });

  it("finds a region that is the entire file with no surrounding text", () => {
    const text = `${open("only")}solo${close}`;
    const region = at(expectOk(parseRegions(text)).regions, 0);
    expect(region.start).toBe(0);
    expect(region.end).toBe(text.length);
  });

  it("finds a region at the very end of the file with no trailing newline", () => {
    const text = `prose\n${open("tail")}b${close}`;
    const region = at(expectOk(parseRegions(text)).regions, 0);
    expect(region.end).toBe(text.length);
  });
});

describe("parseRegions: whitespace tolerance inside markers", () => {
  const variants: Array<[string, string, string]> = [
    ["no spaces", '<!--ghostrail:managed id="a"-->', "<!--/ghostrail:managed-->"],
    ["canonical", '<!-- ghostrail:managed id="a" -->', "<!-- /ghostrail:managed -->"],
    ["double spaces", '<!--  ghostrail:managed  id="a"  -->', "<!--  /ghostrail:managed  -->"],
    ["newlines inside", '<!--\nghostrail:managed\nid="a"\n-->', "<!--\n/ghostrail:managed\n-->"],
    ["tabs inside", '<!--\tghostrail:managed\tid="a"\t-->', "<!--\t/ghostrail:managed\t-->"],
  ];

  for (const [name, openMarker, closeMarker] of variants) {
    it(`treats the ${name} form as the same marker`, () => {
      const text = `lead\n${openMarker}body${closeMarker}\ntrail`;
      const result = expectOk(parseRegions(text));
      expect(result.regions).toHaveLength(1);
      expect(at(result.regions, 0).id).toBe("a");
      expect(at(result.regions, 0).body).toBe("body");
      expect(text.slice(at(result.regions, 0).start, at(result.regions, 0).end)).toBe(
        `${openMarker}body${closeMarker}`,
      );
    });
  }

  it("matches an opening marker in one whitespace form against a closing marker in another", () => {
    const text = '<!--ghostrail:managed id="mixed"-->body<!--  /ghostrail:managed  -->';
    const result = expectOk(parseRegions(text));
    expect(result.regions).toHaveLength(1);
    expect(at(result.regions, 0).id).toBe("mixed");
    expect(at(result.regions, 0).body).toBe("body");
  });
});

describe("parseRegions: unbalanced markers are errors", () => {
  it("rejects an opening marker that never closes", () => {
    expectError(parseRegions(`intro\n${open("a")}body that never ends\n`));
  });

  it("rejects an opening marker that never closes after a valid region", () => {
    expectError(parseRegions(`${open("a")}one${close}\n${open("b")}two never closes`));
  });

  it("rejects a closing marker with no opening marker before it", () => {
    expectError(parseRegions(`prose\n${close}\nmore prose`));
  });

  it("rejects a closing marker that appears before its opening marker", () => {
    expectError(parseRegions(`${close}\n${open("a")}body${close}`));
  });

  it("rejects an extra closing marker after a complete region", () => {
    expectError(parseRegions(`${open("a")}body${close}\n${close}`));
  });

  it("rejects nested regions", () => {
    const text = `${open("outer")}x${open("inner")}y${close}z${close}`;
    expectError(parseRegions(text));
  });

  it("rejects an opening marker that appears before the previous region closed", () => {
    const text = `${open("a")}first${open("b")}second${close}`;
    expectError(parseRegions(text));
  });

  it("rejects a re-opened region even when the ids are identical", () => {
    const text = `${open("a")}x${open("a")}y${close}`;
    expectError(parseRegions(text));
  });
});

describe("parseRegions: duplicate ids are errors", () => {
  it("rejects two complete regions sharing one id", () => {
    const text = `${open("dupe")}one${close}\nprose\n${open("dupe")}two${close}`;
    expectError(parseRegions(text));
  });

  it("rejects a duplicate id even when another valid region sits between them", () => {
    const text = [
      `${open("dupe")}one${close}`,
      `${open("unique")}two${close}`,
      `${open("dupe")}three${close}`,
    ].join("\n");
    expectError(parseRegions(text));
  });

  it("rejects three regions where only two share an id", () => {
    const text = [`${open("a")}1${close}`, `${open("b")}2${close}`, `${open("b")}3${close}`].join(
      "\n",
    );
    expectError(parseRegions(text));
  });

  it("accepts ids that differ only by a trailing hyphen", () => {
    const text = `${open("a")}1${close}\n${open("a-")}2${close}`;
    const result = expectOk(parseRegions(text));
    expect(result.regions.map((r) => r.id)).toEqual(["a", "a-"]);
  });
});

describe("parseRegions: id must match [a-z0-9][a-z0-9-]*", () => {
  const invalidIds: Array<[string, string]> = [
    ["empty", ""],
    ["leading hyphen", "-a"],
    ["only a hyphen", "-"],
    ["uppercase letter", "A"],
    ["mixed case", "resultContract"],
    ["inner space", "result contract"],
    ["leading space", " a"],
    ["trailing space", "a "],
    ["underscore", "result_contract"],
    ["dot", "result.contract"],
    ["slash", "result/contract"],
    ["colon", "result:contract"],
    ["plus", "a+b"],
    ["hash", "a#b"],
    ["non-ascii letter", "idé"],
  ];

  for (const [name, id] of invalidIds) {
    it(`rejects an id with ${name} (${JSON.stringify(id)})`, () => {
      expectError(parseRegions(`${open(id)}body${close}`));
    });
  }

  it("accepts the boundary-valid ids: single letter, single digit, and hyphens after the first char", () => {
    for (const id of ["a", "z", "0", "9", "a-", "a--b", "0-9-a"]) {
      const result = expectOk(parseRegions(`${open(id)}b${close}`));
      expect(at(result.regions, 0).id).toBe(id);
    }
  });

  it("rejects an invalid id even when a valid region precedes it", () => {
    expectError(parseRegions(`${open("good")}one${close}\n${open("Bad_Id")}two${close}`));
  });

  it("rejects an opening marker with no id attribute at all", () => {
    expectError(parseRegions(`<!-- ghostrail:managed -->body${close}`));
  });
});

describe("parseRegions: errors never carry partial results", () => {
  const malformed: Array<[string, string]> = [
    [
      "unclosed after two good regions",
      `${open("a")}1${close}\n${open("b")}2${close}\n${open("c")}3`,
    ],
    [
      "stray close after two good regions",
      `${open("a")}1${close}\n${open("b")}2${close}\n${close}`,
    ],
    [
      "duplicate after two good regions",
      `${open("a")}1${close}\n${open("b")}2${close}\n${open("a")}3${close}`,
    ],
    [
      "nested after a good region",
      `${open("a")}1${close}\n${open("b")}2${open("c")}3${close}${close}`,
    ],
    ["invalid id after a good region", `${open("a")}1${close}\n${open("BAD")}2${close}`],
  ];

  for (const [name, text] of malformed) {
    it(`returns the error alone for ${name}`, () => {
      const result = parseRegions(text);
      expectError(result);
      expect(Object.prototype.hasOwnProperty.call(result, "regions")).toBe(false);
    });
  }
});

describe("parseRegions: never throws on any string input", () => {
  const inputs: string[] = [
    "",
    " ",
    "\n\n\n",
    "<!--",
    "-->",
    "<!-- -->",
    "<!-- ghostrail",
    "<!-- ghostrail:managed",
    "<!-- ghostrail:managed id=",
    '<!-- ghostrail:managed id="',
    '<!-- ghostrail:managed id="a',
    '<!-- ghostrail:managed id="a"',
    '<!-- ghostrail:managed id="a" --',
    "<!-- /ghostrail:managed",
    '<!--/ghostrail:managed--><!--ghostrail:managed id="a"-->',
    open("a").repeat(50),
    close.repeat(50),
    `${open("a")}${close}`.repeat(200),
    `${open("a")}<${"!".repeat(500)}${close}`,
    '<!-- ghostrail:managed id="a" --><!-- ghostrail:managed id="a" -->',
    'id="a" ghostrail:managed',
    "\u{1F642}".repeat(100),
    `${open("a")}\u{1F642} body with emoji and \\ backslashes${close}`,
    `${open("a")}${"\n".repeat(1000)}${close}`,
  ];

  for (const [index, text] of inputs.entries()) {
    it(`does not throw on input #${index}`, () => {
      let result: Parse | undefined;
      expect(() => {
        result = parseRegions(text);
      }).not.toThrow();
      expectWellFormedResult(result as Parse);
    });
  }

  it("does not throw on a long adversarial mix of marker fragments", () => {
    const fragments = [
      "<!--",
      "-->",
      "ghostrail:managed",
      "/ghostrail:managed",
      'id="a"',
      'id="',
      '"',
      " ",
      "\n",
    ];
    let text = "";
    for (let i = 0; i < 2000; i += 1) {
      text += at(fragments, (i * 7) % fragments.length);
    }
    let result: Parse | undefined;
    expect(() => {
      result = parseRegions(text);
    }).not.toThrow();
    expectWellFormedResult(result as Parse);
  });
});

describe("parseRegions: purity", () => {
  it("returns the same result for the same input on repeated calls", () => {
    const text = `${open("a")}one${close}\nprose\n${open("b")}two${close}`;
    const first = expectOk(parseRegions(text));
    const second = expectOk(parseRegions(text));
    expect(second.regions).toEqual(first.regions);
  });

  it("does not depend on prior malformed calls", () => {
    expectError(parseRegions(`${open("a")}never closes`));
    const good = expectOk(parseRegions(`${open("a")}body${close}`));
    expect(good.regions).toHaveLength(1);
    expect(at(good.regions, 0).id).toBe("a");
  });
});
