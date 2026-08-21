/**
 * Adversarial tests for `renderRegistry` (src/global/registry.ts).
 *
 * Oracle: the TJ-1544 spec only. The spec says renderRegistry emits
 *   - a header comment saying what the file is and that it is safe to hand-edit,
 *   - one `[[ghostrail]]` block per entry **in the order given**,
 *   - a trailing newline,
 * that `parseRegistry(renderRegistry(entries))` equals `entries` **for any
 * entries with unique paths**, that render is deliberately dumb (no dedupe, no
 * reorder, no validation) so duplicate paths render happily and then fail to
 * parse, and that it never throws and is deterministic.
 */
import { describe, expect, it } from "vitest";
import { type Ghostrail, parseRegistry, renderRegistry } from "../../src/global/registry.js";

const g = (over: Partial<Ghostrail> = {}): Ghostrail => ({
  name: "testbotpro",
  path: "/home/timothy/Development/testbotpro",
  added: "2026-08-21",
  watch: true,
  ...over,
});

/** Lines that are exactly a `[[ghostrail]]` array-of-tables header. */
const blockLines = (toml: string): number[] =>
  toml
    .split(/\r?\n/)
    .map((line, i) => (line.trim() === "[[ghostrail]]" ? i : -1))
    .filter((i) => i >= 0);

const blockCount = (toml: string): number => blockLines(toml).length;

/** Everything before the first `[[ghostrail]]` block. */
const header = (toml: string): string => {
  const lines = toml.split(/\r?\n/);
  const first = lines.findIndex((line) => line.trim() === "[[ghostrail]]");
  return (first === -1 ? lines : lines.slice(0, first)).join("\n");
};

const roundTrips = (entries: readonly Ghostrail[]): void => {
  expect(parseRegistry(renderRegistry(entries))).toEqual(entries);
};

describe("renderRegistry: shape of the file", () => {
  it("starts with a comment header", () => {
    const toml = renderRegistry([g()]);
    expect(toml.startsWith("#")).toBe(true);
  });

  it("puts only comments and blank lines above the first block", () => {
    const toml = renderRegistry([g()]);
    const above = header(toml)
      .split("\n")
      .filter((line) => line.trim() !== "");
    expect(above.length).toBeGreaterThan(0);
    for (const line of above) expect(line.trimStart().startsWith("#")).toBe(true);
  });

  it("says in the header that the file is safe to hand-edit", () => {
    // The spec fixes the meaning ("safe to hand-edit"), not the wording; any
    // phrasing of it contains the substring "edit".
    expect(header(renderRegistry([g()]))).toMatch(/edit/i);
  });

  it("still writes the header for an empty registry, with no blocks", () => {
    const toml = renderRegistry([]);
    expect(toml.startsWith("#")).toBe(true);
    expect(blockCount(toml)).toBe(0);
    expect(toml.endsWith("\n")).toBe(true);
  });

  it("round-trips the empty registry to []", () => {
    // "A file holding only comments, or nothing at all, parses to []".
    expect(parseRegistry(renderRegistry([]))).toEqual([]);
  });

  it("emits exactly one block per entry", () => {
    for (const n of [1, 2, 3, 7]) {
      const entries = Array.from({ length: n }, (_, i) =>
        g({ name: `repo-${i}`, path: `/repos/${i}` }),
      );
      expect(blockCount(renderRegistry(entries))).toBe(n);
    }
  });

  it("ends with a trailing newline", () => {
    expect(renderRegistry([]).endsWith("\n")).toBe(true);
    expect(renderRegistry([g()]).endsWith("\n")).toBe(true);
    expect(renderRegistry([g({ path: "/a" }), g({ path: "/b" })]).endsWith("\n")).toBe(true);
  });

  it("does not end with a blank line beyond the single trailing newline", () => {
    // "then a trailing newline" is singular: one newline terminates the file.
    const toml = renderRegistry([g()]);
    expect(toml.endsWith("\n")).toBe(true);
    expect(toml.endsWith("\n\n")).toBe(false);
  });
});

describe("renderRegistry: order", () => {
  it("writes blocks in the order given, never sorted", () => {
    const entries = [
      g({ name: "zulu", path: "/z" }),
      g({ name: "alpha", path: "/a" }),
      g({ name: "mike", path: "/m" }),
    ];
    const toml = renderRegistry(entries);
    const zIdx = toml.indexOf("/z");
    const aIdx = toml.indexOf("/a");
    const mIdx = toml.indexOf("/m");
    expect(zIdx).toBeGreaterThanOrEqual(0);
    expect(zIdx).toBeLessThan(aIdx);
    expect(aIdx).toBeLessThan(mIdx);
    roundTrips(entries);
  });

  it("preserves reverse-sorted order through a round trip", () => {
    const entries = [
      g({ name: "c", path: "/c", added: "2020-01-01" }),
      g({ name: "b", path: "/b", added: "2030-01-01" }),
      g({ name: "a", path: "/a", added: "2025-01-01" }),
    ];
    expect(parseRegistry(renderRegistry(entries))?.map((e) => e.path)).toEqual(["/c", "/b", "/a"]);
  });

  it("does not sort by added date either", () => {
    const entries = [
      g({ path: "/late", added: "2099-12-31" }),
      g({ path: "/early", added: "1999-01-01" }),
    ];
    expect(parseRegistry(renderRegistry(entries))?.map((e) => e.path)).toEqual(["/late", "/early"]);
  });
});

describe("renderRegistry: watch is a TOML boolean", () => {
  it("writes `watch = true` bare, not as a quoted string", () => {
    const toml = renderRegistry([g({ watch: true })]);
    expect(toml).toMatch(/^\s*watch\s*=\s*true\s*$/m);
    expect(toml).not.toMatch(/watch\s*=\s*"/);
    expect(toml).not.toMatch(/watch\s*=\s*'/);
  });

  it("writes `watch = false` bare too", () => {
    const toml = renderRegistry([g({ watch: false })]);
    expect(toml).toMatch(/^\s*watch\s*=\s*false\s*$/m);
    expect(toml).not.toMatch(/watch\s*=\s*"/);
  });

  it("round-trips watch as a boolean, not a string", () => {
    const entries = [g({ path: "/on", watch: true }), g({ path: "/off", watch: false })];
    const parsed = parseRegistry(renderRegistry(entries));
    expect(parsed?.map((e) => e.watch)).toEqual([true, false]);
    for (const e of parsed ?? []) expect(typeof e.watch).toBe("boolean");
  });
});

describe("renderRegistry: hostile but valid strings survive a round trip", () => {
  // The precondition (unique paths) holds in every case here.
  it("double quotes", () => {
    roundTrips([g({ name: 'say "hi"', path: '/repos/"quoted"', added: '"2026-08-21"' })]);
  });

  it("single quotes and apostrophes", () => {
    roundTrips([g({ name: "it's mine", path: "/repos/o'brien", added: "'2026'" })]);
  });

  it("backslashes", () => {
    roundTrips([g({ name: "back\\slash", path: "C:\\Users\\timothy\\repo", added: "\\\\" })]);
  });

  it("backslash escape sequences that must not be re-interpreted", () => {
    roundTrips([g({ name: "literal \\n and \\t", path: "/repos/\\u0041", added: '\\"' })]);
  });

  it("real newlines", () => {
    roundTrips([g({ name: "two\nlines", path: "/repos/a\nb", added: "20\n26" })]);
  });

  it("tabs", () => {
    roundTrips([g({ name: "tab\there", path: "/repos/\ttabbed", added: "\t" })]);
  });

  it("CRLF", () => {
    roundTrips([g({ name: "crlf\r\nhere", path: "/repos/\r\n", added: "x\r\ny" })]);
  });

  it("a lone carriage return", () => {
    roundTrips([g({ name: "cr\ronly", path: "/repos/cr\r", added: "\r" })]);
  });

  it("TOML comment markers", () => {
    roundTrips([g({ name: "name # not a comment", path: "/repos/#hash", added: "# 2026-08-21" })]);
  });

  it("equals signs and key-value lookalikes", () => {
    roundTrips([g({ name: "watch = false", path: "/repos/a=b", added: 'added = "nope"' })]);
  });

  it("an injected [[ghostrail]] header inside a value", () => {
    const entries = [
      g({
        name: '[[ghostrail]]\nname = "evil"\npath = "/evil"\nadded = "2000-01-01"\nwatch = false',
        path: "/repos/legit",
        added: "2026-08-21",
      }),
    ];
    const parsed = parseRegistry(renderRegistry(entries));
    // The injected block must stay data: still exactly one entry, unchanged.
    expect(parsed).toEqual(entries);
    expect(parsed).toHaveLength(1);
  });

  it("an injected [[ghostrail]] header in the path", () => {
    roundTrips([g({ path: '/repos/x\n[[ghostrail]]\npath = "/evil"' })]);
  });

  it("triple quotes", () => {
    roundTrips([g({ name: '"""', path: "/repos/'''", added: '""" """' })]);
  });

  it("unicode", () => {
    roundTrips([g({ name: "café ✓ 日本語 Ω", path: "/repos/ünïcødé/日本語", added: "２０２６" })]);
  });

  it("emoji, including surrogate pairs and ZWJ sequences", () => {
    roundTrips([g({ name: "🚂👻 ghostrail", path: "/repos/🇯🇵/👩‍👩‍👧‍👦", added: "📅 2026" })]);
  });

  it("empty strings in every string field", () => {
    roundTrips([g({ name: "", path: "", added: "" })]);
  });

  it("whitespace-only strings", () => {
    roundTrips([g({ name: "   ", path: " ", added: "\t \t" })]);
  });

  it("all of the above together, across several entries with unique paths", () => {
    const entries: Ghostrail[] = [
      g({ name: 'quote "x"', path: '/a\\b"c', added: "#1", watch: false }),
      g({ name: "nl\nhere", path: "/d\re\tf", added: "=", watch: true }),
      g({ name: "", path: "/🚂/日本語", added: "[[ghostrail]]", watch: false }),
      g({ name: "   ", path: "/last", added: "", watch: true }),
    ];
    roundTrips(entries);
    expect(parseRegistry(renderRegistry(entries))?.map((e) => e.path)).toEqual(
      entries.map((e) => e.path),
    );
  });
});

describe("renderRegistry: the render/parse asymmetry", () => {
  it("writes two blocks for two entries sharing a path, without deduplicating", () => {
    const entries = [g({ name: "first", path: "/same" }), g({ name: "second", path: "/same" })];
    const toml = renderRegistry(entries);
    expect(blockCount(toml)).toBe(2);
    expect(toml).toContain("first");
    expect(toml).toContain("second");
  });

  it("produces output that parseRegistry then rejects as malformed", () => {
    // Stated directly in the spec: render is dumb, the invariant lives at parse.
    const entries = [g({ path: "/same", name: "a" }), g({ path: "/same", name: "b" })];
    expect(parseRegistry(renderRegistry(entries))).toBeUndefined();
  });

  it("rejects on a duplicate even when other entries are unique", () => {
    const entries = [
      g({ path: "/one" }),
      g({ path: "/dup", name: "x" }),
      g({ path: "/two" }),
      g({ path: "/dup", name: "y" }),
    ];
    expect(parseRegistry(renderRegistry(entries))).toBeUndefined();
  });

  it("renders two identical entries as two blocks as well", () => {
    const e = g({ path: "/identical" });
    const toml = renderRegistry([e, e]);
    expect(blockCount(toml)).toBe(2);
    expect(parseRegistry(toml)).toBeUndefined();
  });

  it("does not reorder or validate: it just writes what it is given", () => {
    const entries = [g({ path: "/z" }), g({ path: "/a" }), g({ path: "/z" })];
    const toml = renderRegistry(entries);
    expect(blockCount(toml)).toBe(3);
    expect(toml.indexOf("/a")).toBeGreaterThan(toml.indexOf("/z"));
  });
});

describe("renderRegistry: never throws, deterministic, non-mutating", () => {
  it("never throws for an empty array", () => {
    expect(() => renderRegistry([])).not.toThrow();
  });

  it("never throws for hostile values", () => {
    expect(() =>
      renderRegistry([g({ name: '"\\\n\t\r#=[[ghostrail]]', path: "", added: "🚂" })]),
    ).not.toThrow();
  });

  it("never throws for duplicate paths", () => {
    expect(() => renderRegistry([g({ path: "/x" }), g({ path: "/x" })])).not.toThrow();
  });

  it("never throws for a large registry", () => {
    const many = Array.from({ length: 500 }, (_, i) => g({ name: `n${i}`, path: `/p/${i}` }));
    expect(() => renderRegistry(many)).not.toThrow();
    expect(blockCount(renderRegistry(many))).toBe(500);
  });

  it("is deterministic across repeated calls with the same array", () => {
    const entries = [g({ path: "/a" }), g({ path: "/b", watch: false })];
    const first = renderRegistry(entries);
    expect(renderRegistry(entries)).toBe(first);
    expect(renderRegistry(entries)).toBe(first);
  });

  it("is deterministic across structurally equal but distinct arrays", () => {
    const build = (): Ghostrail[] => [
      g({ name: 'a "quoted"', path: "/a\nb", watch: false }),
      g({ name: "🚂", path: "/b", added: "#" }),
    ];
    expect(renderRegistry(build())).toBe(renderRegistry(build()));
  });

  it("does not mutate the array it is given", () => {
    const entries = [g({ path: "/a" }), g({ path: "/b" })];
    const before = structuredClone(entries);
    renderRegistry(entries);
    expect(entries).toEqual(before);
    expect(entries).toHaveLength(2);
  });

  it("does not mutate the entry objects it is given", () => {
    const entry = g({ name: 'x "y"', path: "/a\nb" });
    const before = structuredClone(entry);
    renderRegistry([entry]);
    expect(entry).toEqual(before);
  });

  // The spec's example block aligns the `=` signs (`name  = "..."`), but it is
  // an illustration of the file, not a stated formatting rule. Whether the
  // renderer pads keys, and whether it separates blocks with a blank line, is
  // undetermined by the spec.
  // Both are now stated as contract, not illustration: they exist for the human
  // the header invites to open this file.
  it("aligns the `=` signs within a block", () => {
    const text = renderRegistry([g({ name: "n", path: "/p", added: "a", watch: true })]);
    const columns = text
      .split("\n")
      .filter((line) => /^(name|path|added|watch)\s*=/.test(line))
      .map((line) => line.indexOf("="));
    expect(columns).toHaveLength(4);
    expect(new Set(columns).size).toBe(1);
  });

  it("separates consecutive blocks with a blank line", () => {
    const text = renderRegistry([
      g({ name: "a", path: "/a", added: "x", watch: true }),
      g({ name: "b", path: "/b", added: "y", watch: false }),
    ]);
    expect(text).toContain("watch = true\n\n[[ghostrail]]");
  });
});
