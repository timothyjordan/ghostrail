import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { collectViews } from "../../src/dashboard/server.js";

/**
 * Oracle: .testbotpro/specs/collectViews.md
 *
 * > Assemble the dashboard's view of every registered ghostrail: the registry
 * > entry, its health, its live unit state, and its most recent runs.
 *
 * Acceptance criteria
 * - Each view's `runs` holds WHOLE run rows, exactly as the store's `listRuns`
 *   returned them, not a narrowed copy carrying only run id, item id, state and
 *   title (TJ-1640).
 * - At most five runs per ghostrail, taken from the front of what `listRuns`
 *   returned (which is newest first).
 * - One view per registry entry, in the order the entries were given, with
 *   every field of the entry preserved on the view.
 *
 * Must
 * - `state` from the live unit state for that ghostrail's path, `unknown` when
 *   the states map has no entry for it.
 * - `health` from the health dep for that entry's path.
 * - `runs` empty for any ghostrail whose health is not `ok`, without consulting
 *   its store at all.
 * - `runs` empty when reading the store throws, and still a view for that
 *   ghostrail and for every other entry.
 * - An empty array when given no entries.
 *
 * Must not
 * - Drop, reorder, or merge entries; N entries yield N views.
 * - Let one ghostrail's failure prevent another's runs from being collected.
 * - Return more than five runs for a ghostrail, however many rows the store
 *   holds.
 */

const SEED = 42;
const NUM_RUNS = 50;
const MAX_RUNS_PER_GHOSTRAIL = 5;

type Deps = Parameters<typeof collectViews>[0];
type Entry = Parameters<typeof collectViews>[1][number];
type View = Awaited<ReturnType<typeof collectViews>>[number];
type Row = View["runs"][number];
type Health = View["health"];

/** How one ghostrail's store behaves for a scenario. */
type StoreMode = "rows" | "store-throws" | "list-throws" | "list-rejects";

interface EntrySpec {
  name: string;
  repo: string;
  added: string;
  watch: boolean;
  health: Health;
  hasState: boolean;
  stateValue: string;
  storeMode: StoreMode;
  rows: Row[];
}

const gateArb = fc.record({
  name: fc.string(),
  exitCode: fc.integer({ min: 0, max: 255 }),
  durationMs: fc.nat({ max: 100000 }),
});

const artifactArb = fc.record({
  name: fc.string(),
  hash: fc.string({ minLength: 4, maxLength: 12 }),
});

/**
 * A run row with every field populated, so that any narrowing of the row on the
 * way to the view is visible as a missing key or a changed value.
 */
const rowArb: fc.Arbitrary<Row> = fc.record({
  schemaVersion: fc.integer({ min: 1, max: 3 }),
  runId: fc.uuid(),
  itemId: fc.string({ minLength: 1, maxLength: 12 }),
  title: fc.string(),
  kind: fc.string(),
  backend: fc.string(),
  branch: fc.string(),
  state: fc.constantFrom("done", "blocked", "failed", "noop", "skipped"),
  costUsd: fc.double({ min: 0, max: 1000, noNaN: true }),
  tokensIn: fc.nat({ max: 1_000_000 }),
  tokensOut: fc.nat({ max: 1_000_000 }),
  gate: fc.array(gateArb, { maxLength: 3 }),
  prNumber: fc.integer({ min: 1, max: 99999 }),
  prUrl: fc.webUrl(),
  error: fc.string(),
  summary: fc.string(),
  artifacts: fc.array(artifactArb, { maxLength: 3 }),
  startedAt: fc.nat({ max: 2_000_000_000 }),
  finishedAt: fc.nat({ max: 2_000_000_000 }),
  events: fc.nat({ max: 500 }),
}) as fc.Arbitrary<Row>;

const healthArb: fc.Arbitrary<Health> = fc.constantFrom(
  "ok",
  "no config",
  "missing",
) as fc.Arbitrary<Health>;

const brokenHealthArb: fc.Arbitrary<Health> = fc.constantFrom(
  "no config",
  "missing",
) as fc.Arbitrary<Health>;

function entrySpecArb(options?: {
  health?: fc.Arbitrary<Health>;
  storeMode?: fc.Arbitrary<StoreMode>;
  maxRows?: number;
}): fc.Arbitrary<EntrySpec> {
  return fc.record({
    name: fc.string({ minLength: 1, maxLength: 16 }),
    repo: fc.string({ minLength: 1, maxLength: 24 }),
    added: fc.constantFrom("2024-01-01", "2025-06-30", "2026-08-23"),
    watch: fc.boolean(),
    health: options?.health ?? healthArb,
    hasState: fc.boolean(),
    stateValue: fc.constantFrom("active", "inactive", "failed", "activating"),
    storeMode:
      options?.storeMode ??
      fc.constantFrom<StoreMode>(
        "rows",
        "rows",
        "rows",
        "store-throws",
        "list-throws",
        "list-rejects",
      ),
    rows: fc.array(rowArb, { maxLength: options?.maxRows ?? 9 }),
  });
}

interface World {
  deps: Deps;
  entries: Entry[];
  specs: EntrySpec[];
  /** Paths whose store factory was asked for. */
  storeCalls: string[];
  /** Paths whose `listRuns` was called. */
  listCalls: string[];
}

function pathFor(index: number): string {
  return `/repos/ghostrail-${index}`;
}

/** Builds injectable deps that answer exactly what the scenario describes. */
function buildWorld(specs: EntrySpec[]): World {
  const entries: Entry[] = specs.map((spec, index) => ({
    name: spec.name,
    repo: spec.repo,
    path: pathFor(index),
    added: spec.added,
    watch: spec.watch,
  }));
  const byPath = new Map<string, EntrySpec>();
  for (const [index, spec] of specs.entries()) {
    byPath.set(pathFor(index), spec);
  }
  const storeCalls: string[] = [];
  const listCalls: string[] = [];

  const deps = {
    async readRegistry() {
      return entries;
    },
    async writeRegistry() {
      /* not exercised by collectViews */
    },
    async health(path: string) {
      const spec = byPath.get(path);
      return (spec?.health ?? "missing") as Health;
    },
    // Not under test here; always off.
    async releaseEnabled() {
      return false;
    },
    async states() {
      const map = new Map<string, string>();
      for (const [index, spec] of specs.entries()) {
        if (spec.hasState) {
          map.set(pathFor(index), spec.stateValue);
        }
      }
      return map;
    },
    store(entry: Entry) {
      storeCalls.push(entry.path);
      const spec = byPath.get(entry.path);
      if (!spec || spec.storeMode === "store-throws") {
        throw new Error(`store unavailable for ${entry.path}`);
      }
      const rows = spec.rows;
      const mode = spec.storeMode;
      const store = {
        async emit() {},
        async append() {},
        async getRun() {
          return undefined;
        },
        listRuns(): Promise<Row[]> {
          listCalls.push(entry.path);
          if (mode === "list-throws") {
            throw new Error(`listRuns exploded for ${entry.path}`);
          }
          if (mode === "list-rejects") {
            return Promise.reject(new Error(`listRuns rejected for ${entry.path}`));
          }
          return Promise.resolve(rows);
        },
        async getEvents() {
          return [];
        },
        async putArtifact() {
          return "0".repeat(64);
        },
        async getArtifact() {
          return undefined;
        },
        async prune() {},
      };
      return store as unknown as ReturnType<NonNullable<Deps["store"]>>;
    },
  } as unknown as Deps;

  return { deps, entries, specs, storeCalls, listCalls };
}

/** The rows the spec says a view must carry, given its scenario. */
function expectedRuns(spec: EntrySpec): Row[] {
  if (spec.health !== "ok") return [];
  if (spec.storeMode !== "rows") return [];
  return spec.rows.slice(0, MAX_RUNS_PER_GHOSTRAIL);
}

/** Index a generated array, failing loudly rather than silently skipping. */
function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`expected an element at index ${index}`);
  }
  return item;
}

const specsArb = fc.array(entrySpecArb(), { minLength: 1, maxLength: 6 });

describe("collectViews (property)", () => {
  it("yields one view per entry, in order, with every entry field preserved", async () => {
    await fc.assert(
      fc.asyncProperty(specsArb, async (specs) => {
        const world = buildWorld(specs);
        const views = await collectViews(world.deps, world.entries);

        expect(views).toHaveLength(world.entries.length);
        for (const [index, entry] of world.entries.entries()) {
          const view = at(views, index);
          expect(view.path).toBe(entry.path);
          expect(view.name).toBe(entry.name);
          expect(view.repo).toBe(entry.repo);
          expect(view.added).toBe(entry.added);
          expect(view.watch).toBe(entry.watch);
        }
        // Order preserved exactly: no drop, no reorder, no merge.
        expect(views.map((v) => v.path)).toEqual(world.entries.map((e) => e.path));
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("returns an empty array when given no entries", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        const world = buildWorld([]);
        const views = await collectViews(world.deps, []);
        expect(views).toEqual([]);
        expect(world.storeCalls).toEqual([]);
      }),
      { seed: SEED, numRuns: 1 },
    );
  });

  it("sets health from the health dep for that entry's path", async () => {
    await fc.assert(
      fc.asyncProperty(specsArb, async (specs) => {
        const world = buildWorld(specs);
        const views = await collectViews(world.deps, world.entries);
        for (const [index, spec] of specs.entries()) {
          expect(at(views, index).health).toBe(spec.health);
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("sets state from the live states map, and `unknown` when it has no entry", async () => {
    await fc.assert(
      fc.asyncProperty(specsArb, async (specs) => {
        const world = buildWorld(specs);
        const views = await collectViews(world.deps, world.entries);
        for (const [index, spec] of specs.entries()) {
          expect(at(views, index).state).toBe(spec.hasState ? spec.stateValue : "unknown");
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("never reports more than five runs, however many rows the store holds", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          entrySpecArb({
            health: fc.constant("ok" as Health),
            storeMode: fc.constant<StoreMode>("rows"),
            maxRows: 40,
          }),
          { minLength: 1, maxLength: 4 },
        ),
        async (specs) => {
          const world = buildWorld(specs);
          const views = await collectViews(world.deps, world.entries);
          for (const view of views) {
            expect(view.runs.length).toBeLessThanOrEqual(MAX_RUNS_PER_GHOSTRAIL);
          }
        },
      ),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("takes runs from the front of what listRuns returned, as whole rows", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          entrySpecArb({
            health: fc.constant("ok" as Health),
            storeMode: fc.constant<StoreMode>("rows"),
            maxRows: 12,
          }),
          { minLength: 1, maxLength: 4 },
        ),
        async (specs) => {
          const world = buildWorld(specs);
          const views = await collectViews(world.deps, world.entries);
          for (const [index, spec] of specs.entries()) {
            const expected = spec.rows.slice(0, MAX_RUNS_PER_GHOSTRAIL);
            expect(at(views, index).runs).toEqual(expected);
          }
        },
      ),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("carries every field of each source row through untouched (no narrowing)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(rowArb, { minLength: 1, maxLength: 8 }), async (rows) => {
        const specs: EntrySpec[] = [
          {
            name: "solo",
            repo: "github.com/acme/solo",
            added: "2026-01-01",
            watch: true,
            health: "ok" as Health,
            hasState: true,
            stateValue: "active",
            storeMode: "rows",
            rows,
          },
        ];
        const world = buildWorld(specs);
        const views = await collectViews(world.deps, world.entries);
        const got = at(views, 0).runs;
        const expected = rows.slice(0, MAX_RUNS_PER_GHOSTRAIL);
        expect(got).toHaveLength(expected.length);
        for (const [index, source] of expected.entries()) {
          const run = at(got, index) as unknown as Record<string, unknown>;
          const src = source as unknown as Record<string, unknown>;
          for (const key of Object.keys(src)) {
            expect(Object.hasOwn(run, key)).toBe(true);
            expect(run[key]).toEqual(src[key]);
          }
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("reports no runs for an unhealthy ghostrail, without consulting its store", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          entrySpecArb({
            health: brokenHealthArb,
            storeMode: fc.constant<StoreMode>("rows"),
            maxRows: 8,
          }),
          { minLength: 1, maxLength: 5 },
        ),
        async (specs) => {
          const world = buildWorld(specs);
          const views = await collectViews(world.deps, world.entries);
          expect(views).toHaveLength(specs.length);
          for (const view of views) {
            expect(view.runs).toEqual([]);
          }
          // Not consulted at all: no store handed out, no listing read.
          expect(world.storeCalls).toEqual([]);
          expect(world.listCalls).toEqual([]);
        },
      ),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("reports no runs when reading the store throws, and still returns that view", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          entrySpecArb({
            health: fc.constant("ok" as Health),
            storeMode: fc.constantFrom<StoreMode>("store-throws", "list-throws", "list-rejects"),
            maxRows: 8,
          }),
          { minLength: 1, maxLength: 5 },
        ),
        async (specs) => {
          const world = buildWorld(specs);
          const views = await collectViews(world.deps, world.entries);
          expect(views).toHaveLength(specs.length);
          for (const [index, entry] of world.entries.entries()) {
            expect(at(views, index).path).toBe(entry.path);
            expect(at(views, index).runs).toEqual([]);
          }
        },
      ),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("lets no ghostrail's failure prevent another's runs from being collected", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          entrySpecArb({
            health: fc.constant("ok" as Health),
            storeMode: fc.constantFrom<StoreMode>(
              "rows",
              "store-throws",
              "list-throws",
              "list-rejects",
            ),
            maxRows: 8,
          }),
          { minLength: 2, maxLength: 6 },
        ),
        async (specs) => {
          const world = buildWorld(specs);
          const views = await collectViews(world.deps, world.entries);
          expect(views).toHaveLength(specs.length);
          for (const [index, spec] of specs.entries()) {
            expect(at(views, index).runs).toEqual(expectedRuns(spec));
          }
        },
      ),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("matches the full spec-derived view for any mix of health, state, and store behaviour", async () => {
    await fc.assert(
      fc.asyncProperty(specsArb, async (specs) => {
        const world = buildWorld(specs);
        const views = await collectViews(world.deps, world.entries);
        expect(views).toHaveLength(specs.length);
        for (const [index, spec] of specs.entries()) {
          const view = at(views, index);
          expect(view.health).toBe(spec.health);
          expect(view.state).toBe(spec.hasState ? spec.stateValue : "unknown");
          expect(view.runs).toEqual(expectedRuns(spec));
          expect(view.runs.length).toBeLessThanOrEqual(MAX_RUNS_PER_GHOSTRAIL);
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("is deterministic: collecting twice over the same deps gives the same views", async () => {
    await fc.assert(
      fc.asyncProperty(specsArb, async (specs) => {
        const world = buildWorld(specs);
        const first = await collectViews(world.deps, world.entries);
        const second = await collectViews(world.deps, world.entries);
        expect(second).toEqual(first);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });
});
