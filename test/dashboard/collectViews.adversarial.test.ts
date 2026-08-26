import { describe, expect, it } from "vitest";
import type { DashboardDeps, GhostrailView } from "../../src/dashboard/server.js";
import { collectViews } from "../../src/dashboard/server.js";
import type { RunRow } from "../../src/store/events.js";

/**
 * Oracle: .testbotpro/specs/collectViews.md (the request's `specText`) plus the
 * facade declarations for `DashboardDeps`, `GhostrailView`, `Ghostrail`, and
 * `RunRow`. Nothing here is derived from the implementation.
 *
 * What the spec pins:
 *
 *  - "Each view's `runs` holds WHOLE run rows, exactly as the store's
 *    `listRuns` returned them, not a narrowed copy carrying only run id, item
 *    id, state, and title." (TJ-1640: the detail panel needs the gate steps,
 *    error text, completion comment, PR number and URL, artifacts, branch,
 *    backend, cost, token counts, and timestamps.)
 *  - "At most five runs per ghostrail, taken from the front of what `listRuns`
 *    returned (which is newest first)."
 *  - "One view per registry entry, in the order the entries were given, with
 *    every field of the entry preserved on the view."
 *  - Must: `state` from the live unit state for that ghostrail's path, and
 *    `unknown` when the states map has no entry for it.
 *  - Must: `health` from the health dep for that entry's path.
 *  - Must: `runs` is an empty array for any ghostrail whose health is not
 *    `ok`, "without consulting its store at all".
 *  - Must: `runs` is an empty array when reading the store throws, "and still
 *    return a view for that ghostrail and for every other entry".
 *  - Must: empty array when given no entries.
 *  - Must not: drop, reorder, or merge entries; let one ghostrail's failure
 *    prevent another's runs from being collected; return more than five runs.
 */

type Health = "ok" | "no config" | "missing";

interface Entry {
  name: string;
  repo?: string;
  path: string;
  added: string;
  watch: boolean;
}

function entry(path: string, over: Partial<Entry> = {}): Entry {
  return {
    name: `name-${path}`,
    repo: `github.com/acme/${path.replace(/\W+/g, "")}`,
    path,
    added: "2026-01-02",
    watch: true,
    ...over,
  };
}

/** A fully-populated run row: every optional field set, so narrowing shows up. */
function row(runId: string, over: Record<string, unknown> = {}): RunRow {
  return {
    schemaVersion: 1,
    runId,
    itemId: `item-${runId}`,
    title: `title-${runId}`,
    kind: "issue",
    backend: "worktree",
    branch: `ghostrail/${runId}`,
    state: "done",
    costUsd: 1.25,
    tokensIn: 1000,
    tokensOut: 2000,
    gate: [{ name: "test", exitCode: 0, durationMs: 42 }],
    prNumber: 7,
    prUrl: "https://example.invalid/pr/7",
    error: "boom",
    summary: "did the thing",
    artifacts: [{ name: "log.txt", hash: "a".repeat(64) }],
    startedAt: 1_700_000_000_000,
    finishedAt: 1_700_000_060_000,
    events: 9,
    ...over,
  };
}

interface Recorder {
  storeCalls: string[];
  listCalls: string[];
}

/**
 * Build deps from a per-path description. `runs` may be an array of rows, the
 * string "throw-list" (listRuns rejects), or "throw-store" (the store factory
 * itself throws).
 */
function makeDeps(
  spec: Record<
    string,
    { health: Health; runs?: RunRow[] | "throw-list" | "throw-store" | "throw-sync-list" }
  >,
  states: Map<string, string>,
  rec: Recorder,
): DashboardDeps {
  return {
    readRegistry: async () => undefined,
    writeRegistry: async () => {},
    // Required since TJ-1639, but never reached here: every one of these stubs
    // injects `store`, and the file store over this path is only built when it
    // does not. Throwing says so, rather than hiding a fallback behind a path.
    stateDir: async () => {
      throw new Error("stateDir must not be consulted when store is injected");
    },
    health: async (path: string) => spec[path]?.health ?? "missing",
    // Not under test here (see test/dashboard/release.test.ts); always off so
    // the existing runs/health assertions in this file are unaffected by it.
    releaseEnabled: async () => false,
    states: async () => states,
    store: (e: Entry) => {
      rec.storeCalls.push(e.path);
      const want = spec[e.path]?.runs;
      if (want === "throw-store") throw new Error(`store factory failed for ${e.path}`);
      return {
        async emit() {},
        async append() {},
        async getRun() {
          return undefined;
        },
        listRuns: (..._args: unknown[]) => {
          rec.listCalls.push(e.path);
          if (want === "throw-list")
            return Promise.reject(new Error(`listRuns failed for ${e.path}`));
          if (want === "throw-sync-list") throw new Error(`listRuns threw for ${e.path}`);
          return Promise.resolve(Array.isArray(want) ? want : []);
        },
        async getEvents() {
          return [];
        },
        async putArtifact() {
          return "";
        },
        async getArtifact() {
          return undefined;
        },
        async prune() {},
      };
    },
  };
}

function recorder(): Recorder {
  return { storeCalls: [], listCalls: [] };
}

describe("collectViews", () => {
  it("returns an empty array when given no entries", async () => {
    const rec = recorder();
    const deps = makeDeps({}, new Map(), rec);

    const views = await collectViews(deps, []);

    expect(views).toEqual([]);
    expect(rec.storeCalls).toEqual([]);
  });

  it("yields one view per entry, in the given order, with every entry field preserved", async () => {
    const rec = recorder();
    const entries = [
      entry("/a", {
        name: "alpha",
        repo: "github.com/acme/alpha",
        added: "2025-01-01",
        watch: true,
      }),
      entry("/b", { name: "beta", repo: undefined, added: "2025-06-30", watch: false }),
      entry("/c", { name: "gamma", repo: "local:/c", added: "2026-02-02", watch: true }),
    ];
    const deps = makeDeps(
      { "/a": { health: "ok" }, "/b": { health: "ok" }, "/c": { health: "ok" } },
      new Map([
        ["/a", "active"],
        ["/b", "failed"],
        ["/c", "inactive"],
      ]),
      rec,
    );

    const views = await collectViews(deps, entries);

    expect(views).toHaveLength(3);
    expect(views.map((v: GhostrailView) => v.path)).toEqual(["/a", "/b", "/c"]);
    for (const [i, e] of entries.entries()) {
      expect(views[i]).toMatchObject({
        name: e.name,
        path: e.path,
        added: e.added,
        watch: e.watch,
      });
      if (e.repo === undefined) {
        expect(views[i]?.repo).toBeUndefined();
      } else {
        expect(views[i]?.repo).toBe(e.repo);
      }
    }
  });

  it("does not merge entries that share a path: N entries yield N views", async () => {
    const rec = recorder();
    const entries = [
      entry("/same", { name: "first", watch: true }),
      entry("/same", { name: "second", watch: false }),
    ];
    const deps = makeDeps(
      { "/same": { health: "ok", runs: [row("r1")] } },
      new Map([["/same", "active"]]),
      rec,
    );

    const views = await collectViews(deps, entries);

    expect(views).toHaveLength(2);
    expect(views.map((v: GhostrailView) => v.name)).toEqual(["first", "second"]);
    expect(views.map((v: GhostrailView) => v.watch)).toEqual([true, false]);
  });

  it("sets state from the live unit state keyed on the entry's path", async () => {
    const rec = recorder();
    const deps = makeDeps(
      { "/a": { health: "ok" }, "/b": { health: "ok" } },
      new Map([
        ["/a", "active"],
        ["/b", "activating"],
      ]),
      rec,
    );

    const views = await collectViews(deps, [entry("/a"), entry("/b")]);

    expect(views.map((v: GhostrailView) => v.state)).toEqual(["active", "activating"]);
  });

  it('sets state to "unknown" when the states map has no entry for that path', async () => {
    const rec = recorder();
    const deps = makeDeps(
      { "/a": { health: "ok" }, "/b": { health: "ok" } },
      new Map([["/b", "active"]]),
      rec,
    );

    const views = await collectViews(deps, [entry("/a"), entry("/b")]);

    expect(views[0]?.state).toBe("unknown");
    expect(views[1]?.state).toBe("active");
  });

  it("keys the states lookup on path, not on repo or name", async () => {
    const rec = recorder();
    const e = entry("/only-path", { name: "some-name", repo: "github.com/acme/some-name" });
    const deps = makeDeps(
      { "/only-path": { health: "ok" } },
      new Map([
        ["some-name", "active"],
        ["github.com/acme/some-name", "active"],
      ]),
      rec,
    );

    const views = await collectViews(deps, [e]);

    expect(views[0]?.state).toBe("unknown");
  });

  it("sets health from the health dep for that entry's path", async () => {
    const rec = recorder();
    const seen: string[] = [];
    const deps = makeDeps(
      { "/ok": { health: "ok" }, "/none": { health: "no config" }, "/gone": { health: "missing" } },
      new Map(),
      rec,
    );
    const inner = deps.health;
    deps.health = async (p: string) => {
      seen.push(p);
      return inner(p);
    };

    const views = await collectViews(deps, [entry("/ok"), entry("/none"), entry("/gone")]);

    expect(views.map((v: GhostrailView) => v.health)).toEqual(["ok", "no config", "missing"]);
    expect(new Set(seen)).toEqual(new Set(["/ok", "/none", "/gone"]));
  });

  it("keeps whole run rows, exactly as listRuns returned them", async () => {
    const rec = recorder();
    const rows = [
      row("r1"),
      row("r2", { state: "blocked", prNumber: undefined, prUrl: undefined }),
    ];
    const deps = makeDeps({ "/a": { health: "ok", runs: rows } }, new Map([["/a", "active"]]), rec);

    const views = await collectViews(deps, [entry("/a")]);

    expect(views[0]?.runs).toEqual(rows);
  });

  it("does not narrow rows to runId/itemId/state/title", async () => {
    const rec = recorder();
    const rows = [row("r1")];
    const deps = makeDeps({ "/a": { health: "ok", runs: rows } }, new Map([["/a", "active"]]), rec);

    const views = await collectViews(deps, [entry("/a")]);
    const got = views[0]?.runs[0];
    const first = rows[0];
    expect(got).toBeDefined();
    expect(first).toBeDefined();
    if (got === undefined || first === undefined) throw new Error("unreachable");

    // Every field the detail panel needs, named one by one so a regression
    // points at the field it dropped.
    expect(got.gate).toEqual(first.gate);
    expect(got.error).toBe(first.error);
    expect(got.summary).toBe(first.summary);
    expect(got.prNumber).toBe(first.prNumber);
    expect(got.prUrl).toBe(first.prUrl);
    expect(got.artifacts).toEqual(first.artifacts);
    expect(got.branch).toBe(first.branch);
    expect(got.backend).toBe(first.backend);
    expect(got.costUsd).toBe(first.costUsd);
    expect(got.tokensIn).toBe(first.tokensIn);
    expect(got.tokensOut).toBe(first.tokensOut);
    expect(got.startedAt).toBe(first.startedAt);
    expect(got.finishedAt).toBe(first.finishedAt);
    expect(got.schemaVersion).toBe(first.schemaVersion);
    expect(got.kind).toBe(first.kind);
    expect(got.events).toBe(first.events);
    expect(Object.keys(got).sort()).toEqual(Object.keys(first).sort());
  });

  it("takes at most five runs, from the front of what listRuns returned", async () => {
    const rec = recorder();
    const rows = Array.from({ length: 9 }, (_, i) => row(`r${i}`));
    const deps = makeDeps({ "/a": { health: "ok", runs: rows } }, new Map([["/a", "active"]]), rec);

    const views = await collectViews(deps, [entry("/a")]);
    const got = views[0]?.runs ?? [];

    expect(got).toHaveLength(5);
    expect(got.map((r: RunRow) => r.runId)).toEqual(["r0", "r1", "r2", "r3", "r4"]);
    expect(got).toEqual(rows.slice(0, 5));
  });

  it("keeps all five when the store holds exactly five (boundary)", async () => {
    const rec = recorder();
    const rows = Array.from({ length: 5 }, (_, i) => row(`r${i}`));
    const deps = makeDeps({ "/a": { health: "ok", runs: rows } }, new Map([["/a", "active"]]), rec);

    const views = await collectViews(deps, [entry("/a")]);

    expect(views[0]?.runs).toEqual(rows);
  });

  it("keeps the first five when the store holds six (boundary)", async () => {
    const rec = recorder();
    const rows = Array.from({ length: 6 }, (_, i) => row(`r${i}`));
    const deps = makeDeps({ "/a": { health: "ok", runs: rows } }, new Map([["/a", "active"]]), rec);

    const views = await collectViews(deps, [entry("/a")]);

    expect(views[0]?.runs).toHaveLength(5);
    expect(views[0]?.runs.map((r: RunRow) => r.runId)).not.toContain("r5");
  });

  it("reports an empty runs array when the store holds nothing", async () => {
    const rec = recorder();
    const deps = makeDeps({ "/a": { health: "ok", runs: [] } }, new Map([["/a", "active"]]), rec);

    const views = await collectViews(deps, [entry("/a")]);

    expect(views[0]?.runs).toEqual([]);
  });

  it('reports empty runs and never consults the store when health is "no config"', async () => {
    const rec = recorder();
    const deps = makeDeps(
      { "/a": { health: "no config", runs: [row("r1")] } },
      new Map([["/a", "inactive"]]),
      rec,
    );

    const views = await collectViews(deps, [entry("/a")]);

    expect(views[0]?.runs).toEqual([]);
    expect(views[0]?.health).toBe("no config");
    expect(rec.storeCalls).toEqual([]);
    expect(rec.listCalls).toEqual([]);
  });

  it('reports empty runs and never consults the store when health is "missing"', async () => {
    const rec = recorder();
    const deps = makeDeps({ "/a": { health: "missing", runs: [row("r1")] } }, new Map(), rec);

    const views = await collectViews(deps, [entry("/a")]);

    expect(views[0]?.runs).toEqual([]);
    expect(views[0]?.health).toBe("missing");
    expect(rec.storeCalls).toEqual([]);
    expect(rec.listCalls).toEqual([]);
  });

  it("consults only the healthy ghostrails' stores in a mixed registry", async () => {
    const rec = recorder();
    const deps = makeDeps(
      {
        "/ok": { health: "ok", runs: [row("r1")] },
        "/none": { health: "no config", runs: [row("x")] },
        "/gone": { health: "missing", runs: [row("y")] },
      },
      new Map([["/ok", "active"]]),
      rec,
    );

    const views = await collectViews(deps, [entry("/ok"), entry("/none"), entry("/gone")]);

    expect(rec.storeCalls).toEqual(["/ok"]);
    expect(rec.listCalls).toEqual(["/ok"]);
    expect(views[0]?.runs.map((r: RunRow) => r.runId)).toEqual(["r1"]);
    expect(views[1]?.runs).toEqual([]);
    expect(views[2]?.runs).toEqual([]);
  });

  it("reports empty runs when listRuns rejects, and still returns that view", async () => {
    const rec = recorder();
    const deps = makeDeps(
      { "/a": { health: "ok", runs: "throw-list" } },
      new Map([["/a", "active"]]),
      rec,
    );

    const views = await collectViews(deps, [entry("/a")]);

    expect(views).toHaveLength(1);
    expect(views[0]?.path).toBe("/a");
    expect(views[0]?.health).toBe("ok");
    expect(views[0]?.state).toBe("active");
    expect(views[0]?.runs).toEqual([]);
  });

  it("reports empty runs when listRuns throws synchronously", async () => {
    const rec = recorder();
    const deps = makeDeps(
      { "/a": { health: "ok", runs: "throw-sync-list" } },
      new Map([["/a", "active"]]),
      rec,
    );

    const views = await collectViews(deps, [entry("/a")]);

    expect(views).toHaveLength(1);
    expect(views[0]?.runs).toEqual([]);
  });

  it("reports empty runs when the store factory itself throws", async () => {
    const rec = recorder();
    const deps = makeDeps(
      { "/a": { health: "ok", runs: "throw-store" } },
      new Map([["/a", "active"]]),
      rec,
    );

    const views = await collectViews(deps, [entry("/a")]);

    expect(views).toHaveLength(1);
    expect(views[0]?.runs).toEqual([]);
  });

  it("lets one unreadable store not stop another ghostrail's runs from being collected", async () => {
    const rec = recorder();
    const good = [row("g1"), row("g2")];
    const deps = makeDeps(
      {
        "/bad": { health: "ok", runs: "throw-list" },
        "/good": { health: "ok", runs: good },
        "/worse": { health: "ok", runs: "throw-store" },
      },
      new Map([
        ["/bad", "failed"],
        ["/good", "active"],
      ]),
      rec,
    );

    const views = await collectViews(deps, [entry("/bad"), entry("/good"), entry("/worse")]);

    expect(views).toHaveLength(3);
    expect(views.map((v: GhostrailView) => v.path)).toEqual(["/bad", "/good", "/worse"]);
    expect(views[0]?.runs).toEqual([]);
    expect(views[1]?.runs).toEqual(good);
    expect(views[2]?.runs).toEqual([]);
    expect(views[1]?.state).toBe("active");
    expect(views[2]?.state).toBe("unknown");
  });

  it("does not reject when every store is unreadable", async () => {
    const rec = recorder();
    const deps = makeDeps(
      { "/a": { health: "ok", runs: "throw-list" }, "/b": { health: "ok", runs: "throw-store" } },
      new Map(),
      rec,
    );

    await expect(collectViews(deps, [entry("/a"), entry("/b")])).resolves.toEqual([
      expect.objectContaining({ path: "/a", runs: [] }),
      expect.objectContaining({ path: "/b", runs: [] }),
    ]);
  });

  it("preserves order across a large registry with mixed health and failures", async () => {
    const rec = recorder();
    const paths = Array.from({ length: 12 }, (_, i) => `/p${i}`);
    const spec: Parameters<typeof makeDeps>[0] = {};
    for (const [i, p] of paths.entries()) {
      if (i % 4 === 0) spec[p] = { health: "no config", runs: [row(`${p}-hidden`)] };
      else if (i % 4 === 1) spec[p] = { health: "ok", runs: "throw-list" };
      else if (i % 4 === 2) spec[p] = { health: "missing" };
      else spec[p] = { health: "ok", runs: [row(`${p}-a`), row(`${p}-b`)] };
    }
    const deps = makeDeps(
      spec,
      new Map(paths.map((p, i) => [p, i % 2 === 0 ? "active" : "inactive"])),
      rec,
    );

    const views = await collectViews(
      deps,
      paths.map((p) => entry(p)),
    );

    expect(views).toHaveLength(12);
    expect(views.map((v: GhostrailView) => v.path)).toEqual(paths);
    for (const [i, v] of views.entries()) {
      if (i % 4 === 3) {
        expect(v.runs.map((r: RunRow) => r.runId)).toEqual([`${paths[i]}-a`, `${paths[i]}-b`]);
      } else {
        expect(v.runs).toEqual([]);
      }
    }
  });

  it("does not mutate the entries it was given", async () => {
    const rec = recorder();
    const entries = [entry("/a"), entry("/b")];
    const before = JSON.parse(JSON.stringify(entries));
    const deps = makeDeps(
      { "/a": { health: "ok", runs: [row("r1")] }, "/b": { health: "missing" } },
      new Map([["/a", "active"]]),
      rec,
    );

    await collectViews(deps, entries);

    expect(entries).toEqual(before);
  });
});
