import { describe, expect, it } from "vitest";
import {
  type Ghostrail,
  entryKey,
  findByKey,
  findForRepo,
  findForRepoResolving,
  parseRegistry,
  renderRegistry,
  replaceEntry,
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

/**
 * TJ-1632. TJ-1584 made a legacy registry *load*, and stopped there. Registering
 * a repo that was already registered looked it up by identity, which a legacy
 * entry can never match, so it appended: one repo, two entries, two units. The
 * bug TJ-1579 removed, arriving by way of the upgrade instead of a second clone.
 */
describe("adopting an entry written before repo identities", () => {
  const legacy = (over: Partial<Ghostrail> = {}): Ghostrail => ({
    name: "ghostrail",
    path: "/home/t/Development/ghostrail",
    added: "2026-08-21",
    watch: true,
    ...over,
  });

  it("finds a legacy entry for the repo, by path, when identity cannot match", () => {
    const entries = [legacy()];
    expect(findByKey(entries, REPO)).toBeUndefined();
    expect(findForRepo(entries, REPO, "/home/t/Development/ghostrail")).toBe(entries[0]);
  });

  it("upgrades it in place rather than appending beside it", () => {
    const before = [legacy()];
    const found = findForRepo(before, REPO, "/home/t/Development/ghostrail");
    if (found === undefined) throw new Error("legacy entry not found");

    const after = replaceEntry(before, entryKey(found), { ...found, repo: REPO });

    expect(after).toHaveLength(1);
    expect(after[0]?.repo).toBe(REPO);
  });

  it("keeps everything the entry already carried, watch included", () => {
    // Re-registering must never switch a ghostrail back on that was turned off.
    const before = [legacy({ watch: false, name: "kept", added: "2026-01-01" })];
    const found = findForRepo(before, REPO, "/home/t/Development/ghostrail");
    if (found === undefined) throw new Error("legacy entry not found");

    const after = replaceEntry(before, entryKey(found), { ...found, repo: REPO });

    expect(after[0]?.watch).toBe(false);
    expect(after[0]?.name).toBe("kept");
    expect(after[0]?.added).toBe("2026-01-01");
  });

  it("cannot match a legacy entry at another checkout without asking git", () => {
    // The pure lookup knows only paths. Recognising that some other directory
    // is the same repo means resolving its origin, which is what the resolving
    // variant below is for.
    const before = [legacy()];
    expect(findForRepo(before, REPO, "/home/t/Development/ghostrail-2")).toBeUndefined();
  });

  it("adopts a legacy entry from a second checkout once origins can be resolved", async () => {
    const before = [legacy()];
    const other = "/home/t/Development/ghostrail-2";
    const origins: Record<string, string> = {
      "/home/t/Development/ghostrail": REPO,
      [other]: REPO,
    };
    const resolve = async (p: string): Promise<string> => origins[p] ?? `local:${p}`;

    const found = await findForRepoResolving(before, REPO, other, resolve);
    if (found === undefined) throw new Error("legacy entry not found");
    const after = replaceEntry(before, entryKey(found), { ...found, repo: REPO, path: other });

    expect(after).toHaveLength(1);
    expect(after[0]?.path).toBe(other);
  });

  it("does not resolve entries that already know their identity", async () => {
    const asked: string[] = [];
    const resolve = async (p: string): Promise<string> => {
      asked.push(p);
      return `local:${p}`;
    };
    await findForRepoResolving([entry()], "github.com/other/repo", "/nowhere", resolve);
    expect(asked).toEqual([]);
  });

  it("does not match a checkout that has since been deleted", async () => {
    // A missing directory resolves to its own `local:` identity, which cannot
    // equal a canonical one, so a stale entry never produces a false hit.
    const before = [legacy({ path: "/gone" })];
    const resolve = async (p: string): Promise<string> => `local:${p}`;
    expect(await findForRepoResolving(before, REPO, "/elsewhere", resolve)).toBeUndefined();
  });

  it("prefers an identity match over a path match", () => {
    // Order is the contract: two checkouts of one repo must resolve to the
    // identity match, not to whichever path is looked at first.
    const byIdentity = entry({ path: "/elsewhere" });
    const byPath = legacy({ name: "wrong-one" });
    expect(findForRepo([byPath, byIdentity], REPO, byPath.path)?.name).toBe("ghostrail");
  });

  it("leaves a legacy entry for a different repo alone", () => {
    const unrelated = legacy({ name: "other", path: "/srv/other" });
    expect(findForRepo([unrelated], REPO, "/home/t/Development/ghostrail")).toBeUndefined();
  });

  it("does not duplicate an entry that already has its identity", () => {
    const before = [entry()];
    const found = findForRepo(before, REPO, before[0]?.path ?? "");
    if (found === undefined) throw new Error("entry not found");
    expect(replaceEntry(before, entryKey(found), { ...found })).toHaveLength(1);
  });
});
