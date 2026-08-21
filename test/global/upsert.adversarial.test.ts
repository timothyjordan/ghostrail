/**
 * Adversarial tests for `upsert` (src/global/registry.ts).
 *
 * Oracle: the TJ-1544 spec only. It states four things about upsert:
 *   - it returns a new array with `entry` added, or replacing the existing
 *     entry at the same `path`,
 *   - **replacing keeps position**, so a diff shows a changed block not a move,
 *   - **adding appends**: new entries go last,
 *   - **path comparison is exact string equality**, no normalizing.
 * Plus: neither argument is mutated, and it never throws.
 *
 * The spec also fixes what a real input looks like: "a parsed registry never
 * contains duplicate paths", because parseRegistry rejects a file that does.
 */
import { describe, expect, it } from "vitest";
import {
  type Ghostrail,
  parseRegistry,
  renderRegistry,
  upsert,
} from "../../src/global/registry.js";

const g = (over: Partial<Ghostrail> = {}): Ghostrail => ({
  name: "repo",
  path: "/repos/repo",
  added: "2026-08-21",
  watch: true,
  ...over,
});

const a = g({ name: "alpha", path: "/repos/alpha", added: "2026-01-01", watch: true });
const b = g({ name: "bravo", path: "/repos/bravo", added: "2026-02-02", watch: false });
const c = g({ name: "charlie", path: "/repos/charlie", added: "2026-03-03", watch: true });
const d = g({ name: "delta", path: "/repos/delta", added: "2026-04-04", watch: false });

describe("upsert: replacing keeps position", () => {
  it("replaces the first of three in place", () => {
    const updated = g({ name: "ALPHA-2", path: a.path, added: "2030-12-31", watch: false });
    expect(upsert([a, b, c], updated)).toEqual([updated, b, c]);
  });

  it("replaces the middle of three in place", () => {
    const updated = g({ name: "BRAVO-2", path: b.path, added: "2030-12-31", watch: true });
    expect(upsert([a, b, c], updated)).toEqual([a, updated, c]);
  });

  it("replaces the last of three in place", () => {
    const updated = g({ name: "CHARLIE-2", path: c.path, added: "2030-12-31", watch: false });
    expect(upsert([a, b, c], updated)).toEqual([a, b, updated]);
  });

  it("replaces in the middle of a five-entry registry without moving anything", () => {
    const e = g({ name: "echo", path: "/repos/echo" });
    const entries = [a, b, c, d, e];
    const updated = g({ name: "CHARLIE-2", path: c.path, added: "1999-01-01", watch: false });
    const out = upsert(entries, updated);
    expect(out).toEqual([a, b, updated, d, e]);
    expect(out.map((x) => x.path)).toEqual(entries.map((x) => x.path));
  });

  it("keeps the length the same when replacing", () => {
    const out = upsert([a, b, c], g({ path: b.path, name: "new" }));
    expect(out).toHaveLength(3);
  });

  it("does not move a replaced entry to the end", () => {
    const updated = g({ path: a.path, name: "still-first" });
    const out = upsert([a, b, c], updated);
    expect(out[0]).toEqual(updated);
    expect(out[out.length - 1]).toEqual(c);
  });

  it("replacing the only entry keeps a one-entry registry", () => {
    const updated = g({ path: a.path, name: "solo", watch: false });
    expect(upsert([a], updated)).toEqual([updated]);
  });

  it("replacing with an identical entry still returns an equal registry", () => {
    expect(upsert([a, b, c], { ...b })).toEqual([a, b, c]);
  });
});

describe("upsert: adding appends", () => {
  it("adds the first entry to an empty registry", () => {
    expect(upsert([], a)).toEqual([a]);
  });

  it("appends to a one-entry registry", () => {
    expect(upsert([a], b)).toEqual([a, b]);
  });

  it("appends to the end of a three-entry registry, never the front", () => {
    const out = upsert([a, b, c], d);
    expect(out).toEqual([a, b, c, d]);
    expect(out[out.length - 1]).toEqual(d);
  });

  it("grows the length by exactly one when adding", () => {
    expect(upsert([a, b, c], d)).toHaveLength(4);
  });

  it("does not sort on append: a new entry that sorts first still goes last", () => {
    const aardvark = g({ name: "aardvark", path: "/aaa" });
    expect(upsert([c, b], aardvark)).toEqual([c, b, aardvark]);
  });

  it("appends twice in order", () => {
    expect(upsert(upsert([a], b), c)).toEqual([a, b, c]);
  });
});

describe("upsert: path comparison is exact string equality", () => {
  const distinct = (left: string, right: string) => {
    const existing = g({ name: "existing", path: left });
    const incoming = g({ name: "incoming", path: right });
    const out = upsert([existing], incoming);
    expect(out).toEqual([existing, incoming]);
    expect(out).toHaveLength(2);
  };

  it("treats a trailing slash as a different path", () => {
    distinct("/repos/x", "/repos/x/");
  });

  it("treats a double trailing slash as different again", () => {
    distinct("/repos/x/", "/repos/x//");
  });

  it("is case sensitive", () => {
    distinct("/repos/x", "/repos/X");
  });

  it("is case sensitive on the whole path, not just the basename", () => {
    distinct("/Repos/x", "/repos/x");
  });

  it('treats a "./" prefix as a different path', () => {
    distinct("/repos/x", "./repos/x");
  });

  it("treats a bare relative path as different from an absolute one", () => {
    distinct("/repos/x", "repos/x");
  });

  it('does not collapse an interior "/./"', () => {
    distinct("/repos/x/y", "/repos/x/./y");
  });

  it('does not resolve ".."', () => {
    distinct("/repos/x", "/repos/y/../x");
  });

  it("does not collapse a doubled interior separator", () => {
    distinct("/repos/x/y", "/repos//x/y");
  });

  it("does not trim surrounding whitespace", () => {
    distinct("/repos/x", "/repos/x ");
  });

  it("does not treat a backslash separator as a slash", () => {
    distinct("/repos/x", "\\repos\\x");
  });

  it("does not unicode-normalize (NFC vs NFD)", () => {
    // Same rendered text, different code points: exact string equality says no.
    distinct("/repos/caf\u00e9", "/repos/cafe\u0301");
  });

  it("matches an exact duplicate string, however odd", () => {
    const weird = '/repos/x y\t"z"\n#=';
    const existing = g({ name: "existing", path: weird });
    const incoming = g({ name: "incoming", path: weird, watch: false });
    expect(upsert([existing], incoming)).toEqual([incoming]);
  });

  it("matches on the empty-string path", () => {
    const existing = g({ name: "existing", path: "" });
    const incoming = g({ name: "incoming", path: "", added: "2030-01-01" });
    expect(upsert([existing], incoming)).toEqual([incoming]);
  });

  it("does not match a different entry that merely shares a name", () => {
    const existing = g({ name: "same-name", path: "/one" });
    const incoming = g({ name: "same-name", path: "/two" });
    expect(upsert([existing], incoming)).toEqual([existing, incoming]);
  });
});

describe("upsert: replacement is wholesale, not a field merge", () => {
  it("takes every field from the incoming entry", () => {
    const existing = g({
      name: "old-name",
      path: "/repos/p",
      added: "2020-01-01",
      watch: true,
    });
    const incoming = g({
      name: "new-name",
      path: "/repos/p",
      added: "2026-08-21",
      watch: false,
    });
    const out = upsert([existing], incoming);
    expect(out).toEqual([incoming]);
    expect(out[0]?.name).toBe("new-name");
    expect(out[0]?.added).toBe("2026-08-21");
    expect(out[0]?.watch).toBe(false);
  });

  it("does not keep the old watch flag when the incoming one differs", () => {
    // upsert itself is dumb; the "never change watch on an existing entry"
    // rule in the spec belongs to `init`'s registration, not to upsert.
    const existing = g({ path: "/p", watch: false });
    const out = upsert([existing], g({ path: "/p", watch: true }));
    expect(out[0]?.watch).toBe(true);
  });

  it("does not keep the old added date", () => {
    const existing = g({ path: "/p", added: "2020-01-01" });
    const out = upsert([existing], g({ path: "/p", added: "2026-08-21" }));
    expect(out[0]?.added).toBe("2026-08-21");
  });

  it("accepts empty strings in the incoming entry rather than falling back", () => {
    const existing = g({ name: "old-name", path: "/p", added: "2020-01-01" });
    const incoming = g({ name: "", path: "/p", added: "", watch: false });
    expect(upsert([existing], incoming)).toEqual([incoming]);
    expect(upsert([existing], incoming)[0]?.name).toBe("");
  });

  it("carries no stray keys from the old entry into the result", () => {
    const existing = { ...g({ path: "/p" }), legacy: "x" } as unknown as Ghostrail;
    const incoming = g({ path: "/p", name: "fresh" });
    expect(upsert([existing], incoming)).toEqual([incoming]);
    expect(Object.keys(upsert([existing], incoming)[0] ?? {}).sort()).toEqual([
      "added",
      "name",
      "path",
      "watch",
    ]);
  });
});

describe("upsert: purity", () => {
  it("returns a new array, not the one it was given", () => {
    const entries = [a, b, c];
    expect(upsert(entries, d)).not.toBe(entries);
    expect(upsert(entries, g({ path: b.path, name: "x" }))).not.toBe(entries);
  });

  it("returns a new array even for an empty registry", () => {
    const entries: Ghostrail[] = [];
    const out = upsert(entries, a);
    expect(out).not.toBe(entries);
    expect(entries).toEqual([]);
  });

  it("does not mutate the entries array when appending", () => {
    const entries = [a, b, c];
    const before = structuredClone(entries);
    upsert(entries, d);
    expect(entries).toEqual(before);
    expect(entries).toHaveLength(3);
  });

  it("does not mutate the entries array when replacing", () => {
    const entries = [a, b, c];
    const before = structuredClone(entries);
    upsert(entries, g({ path: b.path, name: "replaced", watch: true }));
    expect(entries).toEqual(before);
  });

  it("does not mutate the entry objects inside the registry", () => {
    const target = g({ path: "/p", name: "old", added: "2020-01-01", watch: true });
    const entries = [target];
    const before = structuredClone(target);
    upsert(entries, g({ path: "/p", name: "new", added: "2026-08-21", watch: false }));
    expect(target).toEqual(before);
  });

  it("does not mutate the incoming entry", () => {
    const entry = g({ path: "/p", name: "incoming" });
    const before = structuredClone(entry);
    upsert([a, b, c], entry);
    upsert([g({ path: "/p", name: "old" })], entry);
    expect(entry).toEqual(before);
  });

  it("leaves both arguments untouched across a chain of calls", () => {
    const entries = [a, b];
    const entry = g({ path: "/repos/new", name: "new" });
    const entriesBefore = structuredClone(entries);
    const entryBefore = structuredClone(entry);
    upsert(upsert(entries, entry), entry);
    expect(entries).toEqual(entriesBefore);
    expect(entry).toEqual(entryBefore);
  });

  it("mutating the returned array does not reach back into the input", () => {
    const entries = [a, b, c];
    const out = upsert(entries, d);
    out.pop();
    out.reverse();
    expect(entries).toEqual([a, b, c]);
  });
});

describe("upsert: the duplicate-path invariant", () => {
  it("never produces a duplicate path from a registry that had none", () => {
    const entries = [a, b, c];
    for (const incoming of [g({ path: a.path }), g({ path: c.path }), d]) {
      const paths = upsert(entries, incoming).map((e) => e.path);
      expect(new Set(paths).size).toBe(paths.length);
    }
  });

  it("produces a registry that still renders and parses cleanly", () => {
    // Because the result has unique paths, the render/parse round trip holds.
    const out = upsert(upsert([a, b], c), g({ path: b.path, name: "b2", watch: true }));
    expect(parseRegistry(renderRegistry(out))).toEqual(out);
  });

  it("cannot be handed a duplicate by a parsed registry: parse rejects the file first", () => {
    const withDupes = [a, g({ path: a.path, name: "copy" })];
    expect(parseRegistry(renderRegistry(withDupes))).toBeUndefined();
  });

  it("for empty strings everywhere", () => {
    expect(() =>
      upsert([g({ name: "", path: "", added: "" })], g({ name: "", path: "", added: "" })),
    ).not.toThrow();
  });

  it("for hostile strings", () => {
    const hostile = g({
      name: '"\\\n\t\r#=[[ghostrail]]🚂',
      path: '/p\n"\\\t',
      added: "# not a date",
      watch: false,
    });
    expect(() => upsert([hostile], hostile)).not.toThrow();
    expect(() => upsert([a], hostile)).not.toThrow();
  });

  it("for a large registry", () => {
    const many = Array.from({ length: 1000 }, (_, i) => g({ name: `n${i}`, path: `/p/${i}` }));
    expect(() => upsert(many, g({ path: "/p/500", name: "mid" }))).not.toThrow();
    expect(upsert(many, g({ path: "/p/500", name: "mid" }))[500]?.name).toBe("mid");
    expect(upsert(many, g({ path: "/p/new" }))).toHaveLength(1001);
  });
});
