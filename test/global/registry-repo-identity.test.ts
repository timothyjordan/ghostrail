import { describe, expect, it } from "vitest";
import {
  type Ghostrail,
  entryKey,
  findByKey,
  parseRegistry,
  renderRegistry,
  upsert,
} from "../../src/global/registry.js";

const REPO = "github.com/timothyjordan/ghostrail";

function entry(over: Partial<Ghostrail> = {}): Ghostrail {
  return {
    name: "ghostrail",
    repo: REPO,
    path: "/home/t/Development/ghostrail",
    added: "2026-08-22",
    watch: true,
    ...over,
  };
}

/**
 * The bug TJ-1579 was filed from: `init --update` in a second checkout of a repo
 * that already had a ghostrail produced a second ghostrail, a second unit, and a
 * second watcher polling the same tracker query.
 */
describe("the registry is keyed on the repo, not the checkout", () => {
  it("treats two checkouts of one repo as one ghostrail", () => {
    const first = entry();
    const second = entry({ path: "/home/t/Development/ghostrail-2" });

    const after = upsert([first], second);

    expect(after).toHaveLength(1);
    // The newer checkout wins as the hint; the ghostrail itself is unchanged.
    expect(after[0]?.path).toBe("/home/t/Development/ghostrail-2");
    expect(after[0]?.repo).toBe(REPO);
  });

  it("keeps two genuinely different repos apart", () => {
    const mine = entry();
    const theirs = entry({ repo: "github.com/someone/ghostrail", path: "/home/t/fork" });

    expect(upsert([mine], theirs)).toHaveLength(2);
  });

  it("finds a ghostrail by its repo, from any checkout", () => {
    const entries = [entry({ path: "/anywhere/at/all" })];
    expect(findByKey(entries, REPO)?.name).toBe("ghostrail");
  });

  it("falls back to the path for an entry with no repo identity", () => {
    const legacy = entry({ repo: undefined });
    expect(entryKey(legacy)).toBe("/home/t/Development/ghostrail");
    expect(findByKey([legacy], "/home/t/Development/ghostrail")).toBe(legacy);
  });
});

describe("a registry written before repo identities existed", () => {
  // The file is advertised as hand-editable. Refusing to read yesterday's one
  // would be the worst possible reading of that promise.
  const legacy = `
[[ghostrail]]
name  = "ghostrail"
path  = "/home/t/Development/ghostrail"
added = "2026-08-21"
watch = true
`;

  it("still loads, keyed on its path", () => {
    const parsed = parseRegistry(legacy);
    expect(parsed).toHaveLength(1);
    const only = parsed?.[0];
    expect(only?.repo).toBeUndefined();
    expect(only === undefined ? undefined : entryKey(only)).toBe("/home/t/Development/ghostrail");
  });

  it("round-trips without inventing an identity it does not have", () => {
    const parsed = parseRegistry(legacy);
    if (parsed === undefined) throw new Error("legacy registry did not parse");
    const rendered = renderRegistry(parsed);
    // The key, not the word: the file's own header mentions "repos".
    expect(rendered).not.toMatch(/^\s*repo\s*=/m);
    expect(parseRegistry(rendered)).toEqual(parsed);
  });
});

describe("a registry that contradicts itself", () => {
  it("refuses two entries claiming one repo", () => {
    const rendered = renderRegistry([entry(), entry({ path: "/elsewhere" })]);
    // `upsert` cannot produce this, but a hand-edit can: copying a block and
    // changing only the path leaves two blocks claiming one ghostrail.
    expect(parseRegistry(rendered)).toBeUndefined();
  });

  it("round-trips an entry that has one", () => {
    const parsed = parseRegistry(renderRegistry([entry()]));
    expect(parsed?.[0]?.repo).toBe(REPO);
  });
});
