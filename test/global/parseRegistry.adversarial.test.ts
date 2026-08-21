import { describe, expect, it } from "vitest";
import { parseRegistry } from "../../src/global/registry.js";

/**
 * Adversarial tests for `parseRegistry`, written from the TJ-1544 spec only.
 *
 * The four rules the spec is explicit about, and that these tests pin down:
 *  1. All or nothing. One bad entry rejects the whole file. The result is
 *     never a filtered subset of the good entries.
 *  2. Two entries sharing a `path` make the file malformed, because `path` is
 *     the identity and a parsed registry never contains a duplicate path.
 *  3. An explicitly empty `ghostrail = []` is the same empty registry as an
 *     absent array: both are `[]`, neither is malformed.
 *  4. Unknown keys on an otherwise valid entry are ignored, the entry still
 *     parses, and the unknown key does not survive into the result.
 */

const FIELD_NAMES = ["name", "path", "added", "watch"] as const;
type Field = (typeof FIELD_NAMES)[number];

/** A `[[ghostrail]]` block described as raw TOML literals, keyed by field. */
type Literals = Record<string, string>;

/** Valid TOML literals for the nth entry. Paths are distinct per n. */
const valid = (n = 1): Literals => ({
  name: `"repo${n}"`,
  path: `"/repos/repo${n}"`,
  added: '"2026-08-21"',
  watch: "true",
});

/** The parsed `Ghostrail` that `valid(n)` should produce. */
const expected = (n = 1) => ({
  name: `repo${n}`,
  path: `/repos/repo${n}`,
  added: "2026-08-21",
  watch: true,
});

function block(fields: Literals): string {
  return ["[[ghostrail]]", ...Object.entries(fields).map(([k, v]) => `${k} = ${v}`)].join("\n");
}

function file(...blocks: string[]): string {
  return `${blocks.join("\n\n")}\n`;
}

function without(fields: Literals, field: Field): Literals {
  return Object.fromEntries(Object.entries(fields).filter(([k]) => k !== field));
}

describe("parseRegistry: an empty registry is a real state, not a broken file", () => {
  it("parses an entirely empty file to an empty registry", () => {
    expect(parseRegistry("")).toEqual([]);
  });

  it("parses a whitespace-only file to an empty registry", () => {
    expect(parseRegistry("\n\n   \n\t\n")).toEqual([]);
  });

  it("parses a comments-only file to an empty registry", () => {
    const toml = "# ghostrails.toml\n# safe to hand-edit\n\n# nothing registered yet\n";
    expect(parseRegistry(toml)).toEqual([]);
  });

  it("parses an explicitly empty array to the same empty registry, not a malformed file", () => {
    // "ghostrail = [] is an array of tables that happens to hold none, so it
    // parses to [] exactly as an absent array does."
    expect(parseRegistry("ghostrail = []\n")).toEqual([]);
  });

  it("parses an explicitly empty array surrounded by comments to an empty registry", () => {
    const toml = "# ghostrails.toml\n\nghostrail = []\n\n# add one with `ghostrail init`\n";
    expect(parseRegistry(toml)).toEqual([]);
  });

  it("parses an explicitly empty array written across lines to an empty registry", () => {
    expect(parseRegistry("ghostrail = [\n\n]\n")).toEqual([]);
  });

  it("treats an absent ghostrail array as empty even when other top-level keys exist", () => {
    // The rule is about the absence of the `[[ghostrail]]` array, not about the
    // file being otherwise bare.
    expect(parseRegistry('version = 1\n\n[meta]\nnote = "hand-edited"\n')).toEqual([]);
  });

  it("returns an array (never undefined) for the empty cases", () => {
    for (const toml of ["", "# only a comment\n", "ghostrail = []\n"]) {
      expect(Array.isArray(parseRegistry(toml))).toBe(true);
    }
  });
});

describe("parseRegistry: well-formed files", () => {
  it("parses a single entry into exactly the four known fields", () => {
    expect(parseRegistry(file(block(valid(1))))).toEqual([expected(1)]);
  });

  it("preserves watch = false", () => {
    const out = parseRegistry(file(block({ ...valid(1), watch: "false" })));
    expect(out).toEqual([{ ...expected(1), watch: false }]);
  });

  it("accepts empty strings for name, path, and added", () => {
    // The spec rejects a field that is missing or of the wrong type. An empty
    // string is a string, so the entry is well-formed.
    const out = parseRegistry(file(block({ name: '""', path: '""', added: '""', watch: "false" })));
    expect(out).toEqual([{ name: "", path: "", added: "", watch: false }]);
  });

  it("does not validate the shape of added beyond it being a string", () => {
    // "`added` is an ISO date, for the operator's benefit. Nothing reads it."
    // Only the type is a parse-time requirement.
    const out = parseRegistry(file(block({ ...valid(1), added: '"not a date at all"' })));
    expect(out).toEqual([{ ...expected(1), added: "not a date at all" }]);
  });

  it("accepts the inline array-of-tables form", () => {
    // `ghostrail = []` is stated to be an array of tables, so the inline form
    // of a non-empty array of tables is the same structure as [[ghostrail]].
    const toml =
      'ghostrail = [ { name = "repo1", path = "/repos/repo1", added = "2026-08-21", watch = true } ]\n';
    expect(parseRegistry(toml)).toEqual([expected(1)]);
  });

  it("accepts duplicate names as long as the paths differ", () => {
    // "Names collide, paths do not."
    const out = parseRegistry(
      file(block({ ...valid(1), name: '"same"' }), block({ ...valid(2), name: '"same"' })),
    );
    expect(out).toEqual([
      { ...expected(1), name: "same" },
      { ...expected(2), name: "same" },
    ]);
  });

  it("treats paths differing only by a trailing separator as different identities", () => {
    // Path comparison is exact string equality; nothing normalizes.
    const out = parseRegistry(
      file(block({ ...valid(1), path: '"/repos/a"' }), block({ ...valid(2), path: '"/repos/a/"' })),
    );
    expect(out).toHaveLength(2);
  });

  it("treats paths differing only by case as different identities", () => {
    const out = parseRegistry(
      file(block({ ...valid(1), path: '"/repos/a"' }), block({ ...valid(2), path: '"/repos/A"' })),
    );
    expect(out).toHaveLength(2);
  });

  it("parses an entry whose field lines are written in an unusual order", () => {
    const toml = file(
      [
        "[[ghostrail]]",
        "watch = true",
        'added = "2026-08-21"',
        'path = "/repos/repo1"',
        'name = "repo1"',
      ].join("\n"),
    );
    expect(parseRegistry(toml)).toEqual([expected(1)]);
  });

  it("parses entries separated by comments and blank lines", () => {
    const toml = `# header\n\n${block(valid(1))}\n\n# a note from the operator\n\n${block(valid(2))}\n`;
    expect(parseRegistry(toml)).toEqual([expected(1), expected(2)]);
  });
});

describe("parseRegistry: order is preserved exactly and nothing sorts", () => {
  it("keeps entries in file order when that order is reverse alphabetical by name", () => {
    const zulu = { name: '"zulu"', path: '"/repos/zulu"', added: '"2026-08-21"', watch: "true" };
    const mike = { name: '"mike"', path: '"/repos/mike"', added: '"2026-08-20"', watch: "false" };
    const alfa = { name: '"alfa"', path: '"/repos/alfa"', added: '"2026-08-19"', watch: "true" };
    const out = parseRegistry(file(block(zulu), block(mike), block(alfa)));
    expect(out?.map((e) => e.name)).toEqual(["zulu", "mike", "alfa"]);
  });

  it("keeps entries in file order when that order is reverse alphabetical by path", () => {
    const out = parseRegistry(
      file(
        block({ ...valid(1), path: '"/z"' }),
        block({ ...valid(2), path: '"/m"' }),
        block({ ...valid(3), path: '"/a"' }),
      ),
    );
    expect(out?.map((e) => e.path)).toEqual(["/z", "/m", "/a"]);
  });

  it("does not group or reorder by the watch flag", () => {
    const out = parseRegistry(
      file(
        block({ ...valid(1), watch: "false" }),
        block({ ...valid(2), watch: "true" }),
        block({ ...valid(3), watch: "false" }),
      ),
    );
    expect(out?.map((e) => e.watch)).toEqual([false, true, false]);
  });

  it("preserves order across a longer file", () => {
    const ns = [7, 3, 9, 1, 8, 2];
    const out = parseRegistry(file(...ns.map((n) => block(valid(n)))));
    expect(out).toEqual(ns.map((n) => expected(n)));
  });
});

describe("parseRegistry: unknown keys are ignored and do not survive", () => {
  it("still parses an entry that carries an unknown key", () => {
    expect(parseRegistry(file(block({ ...valid(1), colour: '"blue"' })))).toEqual([expected(1)]);
  });

  it("drops the unknown key from the result entirely", () => {
    const out = parseRegistry(file(block({ ...valid(1), colour: '"blue"', priority: "3" })));
    expect(out).toHaveLength(1);
    expect(Object.keys(out?.[0] ?? {}).sort()).toEqual(["added", "name", "path", "watch"]);
  });

  it("ignores unknown keys of every scalar and compound type", () => {
    const out = parseRegistry(
      file(
        block({
          ...valid(1),
          count: "12",
          ratio: "1.5",
          enabled: "false",
          when: "2026-08-21",
          tags: '["a", "b"]',
          nested: "{ deep = true }",
        }),
      ),
    );
    expect(out).toEqual([expected(1)]);
  });

  it("ignores an unknown sub-table attached to an entry", () => {
    const toml = `${block(valid(1))}\n\n[ghostrail.extra]\nnote = "future field"\n`;
    expect(parseRegistry(toml)).toEqual([expected(1)]);
  });

  it("ignores an unknown key on one entry without affecting the others", () => {
    const out = parseRegistry(
      file(block(valid(1)), block({ ...valid(2), futureField: '"v2"' }), block(valid(3))),
    );
    expect(out).toEqual([expected(1), expected(2), expected(3)]);
  });

  it("does not treat a differently cased key as the known field it resembles", () => {
    // `Path` is an unknown key (ignored), which leaves the entry with no
    // string `path`, so the file is malformed.
    const entry = { ...without(valid(1), "path"), Path: '"/repos/repo1"' };
    expect(parseRegistry(file(block(entry)))).toBeUndefined();
  });

  it("rejects a file whose entry has an unknown key and a wrong-typed known field", () => {
    // Forward compatibility covers the unfamiliar key, never the wrong one.
    const entry = { ...valid(1), watch: '"true"', futureField: '"v2"' };
    expect(parseRegistry(file(block(entry)))).toBeUndefined();
  });
});

describe("parseRegistry: the file itself is malformed", () => {
  const unparseable: Array<[string, string]> = [
    ["an unterminated table header", "[[ghostrail\n"],
    ["a key with no value", "[[ghostrail]]\nname =\n"],
    ["a value with no key", '[[ghostrail]]\n= "repo1"\n'],
    ["an unterminated basic string", '[[ghostrail]]\nname = "repo1\n'],
    ["a bare (unquoted) string value", "[[ghostrail]]\nname = repo1\n"],
    ["a duplicated key inside one entry", '[[ghostrail]]\nname = "a"\nname = "b"\n'],
    ["stray closing brackets", "]]\n"],
    ["a truncated inline table", 'ghostrail = [ { name = "a"\n'],
    ["random prose", "this is not toml at all, it is a sentence.\n"],
  ];

  for (const [label, toml] of unparseable) {
    it(`returns undefined for unparseable TOML: ${label}`, () => {
      expect(parseRegistry(toml)).toBeUndefined();
    });
  }

  const wrongGhostrailKey: Array<[string, string]> = [
    ["a string", 'ghostrail = "not an array"\n'],
    ["an integer", "ghostrail = 3\n"],
    ["a float", "ghostrail = 3.5\n"],
    ["a boolean", "ghostrail = true\n"],
    ["a date", "ghostrail = 2026-08-21\n"],
    [
      "a single table (one bracket, not two)",
      '[ghostrail]\nname = "repo1"\npath = "/repos/repo1"\nadded = "2026-08-21"\nwatch = true\n',
    ],
    ["an array of integers", "ghostrail = [1, 2, 3]\n"],
    ["an array of strings", 'ghostrail = ["/repos/repo1", "/repos/repo2"]\n'],
    ["an array of booleans", "ghostrail = [true, false]\n"],
    ["an array of arrays", 'ghostrail = [["/repos/repo1"]]\n'],
    [
      "an array holding a table and then a scalar",
      'ghostrail = [ { name = "repo1", path = "/repos/repo1", added = "2026-08-21", watch = true }, 7 ]\n',
    ],
    [
      "an array holding a scalar and then a table",
      'ghostrail = [ 7, { name = "repo1", path = "/repos/repo1", added = "2026-08-21", watch = true } ]\n',
    ],
  ];

  for (const [label, toml] of wrongGhostrailKey) {
    it(`returns undefined when the ghostrail key is ${label}`, () => {
      expect(parseRegistry(toml)).toBeUndefined();
    });
  }
});

describe("parseRegistry: all or nothing, one bad entry rejects the whole file", () => {
  const WRONG_TYPES: Record<Field, string[]> = {
    name: ["42", "true", '["repo1"]', '{ first = "repo1" }'],
    path: ["0", "false", '["/repos/repo1"]'],
    // A bare date is a TOML date value, not a string.
    added: ["2026-08-21", "20260821", "true"],
    watch: ['"true"', "1", '"yes"', "[true]"],
  };

  for (const field of FIELD_NAMES) {
    const variants: Array<[string, Literals]> = [["missing", without(valid(1), field)]];
    for (const literal of WRONG_TYPES[field]) {
      variants.push([`set to ${literal}`, { ...valid(1), [field]: literal }]);
    }

    for (const [label, bad] of variants) {
      for (const position of ["first", "last"] as const) {
        it(`rejects the file when an entry has ${field} ${label} (${position} of three)`, () => {
          const good = [block(valid(2)), block(valid(3))];
          const blocks = position === "first" ? [block(bad), ...good] : [...good, block(bad)];
          expect(parseRegistry(file(...blocks))).toBeUndefined();
        });
      }
    }
  }

  it("never returns a filtered subset of the good entries", () => {
    const out = parseRegistry(
      file(block(valid(1)), block(without(valid(2), "watch")), block(valid(3))),
    );
    expect(out).toBeUndefined();
    expect(Array.isArray(out)).toBe(false);
    // The subset it must never return would have had length 2.
    expect((out as unknown[] | undefined)?.length).not.toBe(2);
  });

  it("rejects the file when the only entry is bad, rather than returning an empty registry", () => {
    const out = parseRegistry(file(block(without(valid(1), "name"))));
    expect(out).toBeUndefined();
    expect(out).not.toEqual([]);
  });

  it("rejects the file when every entry is bad", () => {
    const out = parseRegistry(
      file(block(without(valid(1), "name")), block(without(valid(2), "path"))),
    );
    expect(out).toBeUndefined();
  });

  it("rejects the file when one entry is an empty block", () => {
    expect(parseRegistry(file(block(valid(1)), "[[ghostrail]]", block(valid(2))))).toBeUndefined();
  });

  it("rejects the file when the bad entry sits in the middle", () => {
    const bad = { ...valid(2), watch: "0" };
    expect(parseRegistry(file(block(valid(1)), block(bad), block(valid(3))))).toBeUndefined();
  });

  it("rejects the file when one entry is missing two fields at once", () => {
    const bad = without(without(valid(2), "added"), "watch");
    expect(parseRegistry(file(block(valid(1)), block(bad)))).toBeUndefined();
  });

  it("rejects a bad entry written in the inline array form too", () => {
    const toml =
      'ghostrail = [ { name = "repo1", path = "/repos/repo1", added = "2026-08-21", watch = true }, { name = "repo2", path = "/repos/repo2", added = "2026-08-21" } ]\n';
    expect(parseRegistry(toml)).toBeUndefined();
  });
});

describe("parseRegistry: two entries at the same path make the file malformed", () => {
  const duplicated = () =>
    file(block({ ...valid(1), name: '"first"' }), block({ ...valid(1), name: '"second"' }));

  it("rejects two adjacent entries sharing a path", () => {
    expect(parseRegistry(duplicated())).toBeUndefined();
  });

  it("does not resolve the contradiction by keeping the first entry", () => {
    expect(parseRegistry(duplicated())).not.toEqual([{ ...expected(1), name: "first" }]);
  });

  it("does not resolve the contradiction by keeping the last entry", () => {
    expect(parseRegistry(duplicated())).not.toEqual([{ ...expected(1), name: "second" }]);
  });

  it("rejects duplicate paths that are not adjacent", () => {
    const out = parseRegistry(
      file(
        block(valid(1)),
        block(valid(2)),
        block(valid(3)),
        block({ ...valid(1), name: '"copy of repo1"' }),
      ),
    );
    expect(out).toBeUndefined();
  });

  it("rejects two identical entries, since the file still claims two entries at one identity", () => {
    expect(parseRegistry(file(block(valid(1)), block(valid(1))))).toBeUndefined();
  });

  it("rejects a three-way duplicate", () => {
    const out = parseRegistry(
      file(
        block({ ...valid(1), name: '"a"' }),
        block({ ...valid(1), name: '"b"' }),
        block({ ...valid(1), name: '"c"' }),
      ),
    );
    expect(out).toBeUndefined();
  });

  it("rejects duplicates that differ in watch, rather than picking one desired state", () => {
    const out = parseRegistry(
      file(block({ ...valid(1), watch: "true" }), block({ ...valid(1), watch: "false" })),
    );
    expect(out).toBeUndefined();
  });

  it("rejects duplicates written in the inline array form", () => {
    const toml =
      'ghostrail = [ { name = "a", path = "/repos/repo1", added = "2026-08-21", watch = true }, { name = "b", path = "/repos/repo1", added = "2026-08-21", watch = true } ]\n';
    expect(parseRegistry(toml)).toBeUndefined();
  });

  it("rejects duplicated empty-string paths", () => {
    const empty = { name: '"x"', path: '""', added: '"2026-08-21"', watch: "true" };
    expect(parseRegistry(file(block(empty), block({ ...empty, name: '"y"' })))).toBeUndefined();
  });

  it("never returns a deduplicated registry", () => {
    const out = parseRegistry(
      file(block(valid(1)), block({ ...valid(1), name: '"copy"' }), block(valid(2))),
    );
    expect(out).toBeUndefined();
    // A deduplicated registry would have had length 2.
    expect((out as unknown[] | undefined)?.length).not.toBe(2);
  });
});

describe("parseRegistry: never throws, for any input", () => {
  const nasty: Array<[string, string]> = [
    ["an empty string", ""],
    ["a lone newline", "\n"],
    ["a NUL byte", "\u0000"],
    ["a lone high surrogate", "\uD800"],
    ["a noncharacter", "\uFFFF"],
    ["emoji", "\u{1F680}\u{1F680}"],
    ["an unterminated array", "ghostrail = [[[["],
    ["an unterminated multiline string", '[[ghostrail]]\nname = """oops'],
    ["a dotted key that collides with the array", 'ghostrail.path = "/repos/repo1"'],
    ["an empty table header", "[]"],
    ["only an equals sign", "="],
    ["a very long bare line", "a".repeat(50_000)],
    ["deeply nested arrays", `ghostrail = ${"[".repeat(200)}${"]".repeat(200)}`],
    ["control bytes", "\u0001\u0002\u0003\u0007"],
    ["a byte order mark before a valid file", "\uFEFF[[ghostrail]]\n"],
    [
      "CRLF line endings on an otherwise valid file",
      '[[ghostrail]]\r\nname = "repo1"\r\npath = "/repos/repo1"\r\nadded = "2026-08-21"\r\nwatch = true\r\n',
    ],
    ["a top-level __proto__ key", "__proto__ = 1"],
    [
      "a __proto__ key inside an entry",
      '[[ghostrail]]\n__proto__ = "x"\nname = "repo1"\npath = "/repos/repo1"\nadded = "2026-08-21"\nwatch = true\n',
    ],
    ["a constructor key inside an entry", '[[ghostrail]]\nconstructor = "x"\n'],
  ];

  for (const [label, input] of nasty) {
    it(`does not throw on ${label}`, () => {
      expect(() => parseRegistry(input)).not.toThrow();
      const out = parseRegistry(input);
      expect(out === undefined || Array.isArray(out)).toBe(true);
    });
  }
});
