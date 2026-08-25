import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";

import { createDashboardServer } from "../../src/dashboard/server.js";

/**
 * Property tests for the dashboard server's two detail read routes, driven
 * against a real socket with stub deps. Every assertion below comes from the
 * spec for `createDashboardServer` (the PR status and artifact routes), never
 * from the implementation.
 */

const SEED = 42;

// ---------------------------------------------------------------------------
// Stub deps
// ---------------------------------------------------------------------------

interface Entry {
  name: string;
  repo?: string;
  path: string;
  added: string;
  watch: boolean;
}

interface Row {
  schemaVersion: number;
  runId: string;
  gate: unknown[];
  artifacts: unknown[];
  events: number;
  prNumber?: number;
  [key: string]: unknown;
}

interface HarnessState {
  registry: Entry[] | undefined;
  runs: Map<string, Map<string, Row>>;
  artifacts: Map<string, Map<string, Buffer>>;
  prStatus: (entry: Entry, prNumber: number) => Promise<unknown>;
}

interface Calls {
  readRegistry: number;
  writeRegistry: number;
  storePaths: string[];
  getRun: Array<{ path: string; runId: string }>;
  getArtifact: Array<{ path: string; hash: string }>;
  prStatus: Array<{ entry: Entry; prNumber: number }>;
}

function makeState(): HarnessState {
  return {
    registry: [],
    runs: new Map(),
    artifacts: new Map(),
    prStatus: async () => ({
      state: "open",
      url: "https://example.test/pr/1",
      checks: [],
    }),
  };
}

function makeCalls(): Calls {
  return {
    readRegistry: 0,
    writeRegistry: 0,
    storePaths: [],
    getRun: [],
    getArtifact: [],
    prStatus: [],
  };
}

function reset(calls: Calls): void {
  calls.readRegistry = 0;
  calls.writeRegistry = 0;
  calls.storePaths.length = 0;
  calls.getRun.length = 0;
  calls.getArtifact.length = 0;
  calls.prStatus.length = 0;
}

function makeStore(path: string, state: HarnessState, calls: Calls): unknown {
  return {
    emit: async () => {},
    append: async () => {},
    getRun: async (runId: string) => {
      calls.getRun.push({ path, runId });
      return state.runs.get(path)?.get(runId);
    },
    listRuns: async () => [...(state.runs.get(path)?.values() ?? [])],
    getEvents: async () => [],
    putArtifact: async () => "0".repeat(64),
    getArtifact: async (hash: string) => {
      calls.getArtifact.push({ path, hash });
      return state.artifacts.get(path)?.get(hash);
    },
    prune: async () => {},
  };
}

function makeDeps(
  state: HarnessState,
  calls: Calls,
  withPrStatus: boolean,
  // biome-ignore lint/suspicious/noExplicitAny: stub deps are structural
): any {
  // biome-ignore lint/suspicious/noExplicitAny: stub deps are structural
  const deps: any = {
    readRegistry: async () => {
      calls.readRegistry += 1;
      return state.registry;
    },
    writeRegistry: async () => {
      calls.writeRegistry += 1;
    },
    // Required since TJ-1639, but never reached here: every one of these stubs
    // injects `store`, and the file store over this path is only built when it
    // does not. Throwing says so, rather than hiding a fallback behind a path.
    stateDir: async () => {
      throw new Error("stateDir must not be consulted when store is injected");
    },
    health: async () => "ok",
    releaseEnabled: async () => false,
    states: async (entries: readonly Entry[]) => new Map(entries.map((e) => [e.path, "active"])),
    store: (entry: Entry) => {
      calls.storePaths.push(entry.path);
      return makeStore(entry.path, state, calls);
    },
  };
  if (withPrStatus) {
    deps.prStatus = async (entry: Entry, prNumber: number) => {
      calls.prStatus.push({ entry, prNumber });
      return state.prStatus(entry, prNumber);
    };
  }
  return deps;
}

// ---------------------------------------------------------------------------
// Server lifecycle
// ---------------------------------------------------------------------------

const started: Server[] = [];

async function startServer(
  // biome-ignore lint/suspicious/noExplicitAny: stub deps are structural
  deps: any,
  // biome-ignore lint/suspicious/noExplicitAny: options are structural
  options?: any,
): Promise<string> {
  const server = createDashboardServer(deps, options) as unknown as Server;
  started.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  const servers = started.splice(0);
  await Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolve) => {
          // Undici keeps connections alive; without this close() never settles.
          (server as Server & { closeAllConnections?: () => void }).closeAllConnections?.();
          server.close(() => resolve());
        }),
    ),
  );
});

interface Harness {
  state: HarnessState;
  calls: Calls;
  base: string;
}

async function harness(options: { prStatus?: boolean; token?: string } = {}): Promise<Harness> {
  const state = makeState();
  const calls = makeCalls();
  const deps = makeDeps(state, calls, options.prStatus !== false);
  const base = await startServer(
    deps,
    options.token === undefined ? undefined : { token: options.token },
  );
  return { state, calls, base };
}

// ---------------------------------------------------------------------------
// Request helpers
// ---------------------------------------------------------------------------

function query(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.append(key, value);
  }
  const rendered = search.toString();
  return rendered === "" ? "" : `?${rendered}`;
}

function authHeaders(token: string | undefined): Record<string, string> {
  if (token === undefined) return {};
  return {
    authorization: `Bearer ${token}`,
    "x-ghostrail-token": token,
  };
}

// biome-ignore lint/suspicious/noExplicitAny: response bodies are untyped JSON
async function body(res: Response): Promise<any> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { __notJson: text };
  }
}

// ---------------------------------------------------------------------------
// Fixtures and arbitraries
// ---------------------------------------------------------------------------

const REG_A: Entry = {
  name: "alpha",
  repo: "github.com/acme/alpha",
  path: "/registered/alpha",
  added: "2026-01-01",
  watch: true,
};
const REG_B: Entry = {
  name: "beta",
  path: "/registered/beta",
  added: "2026-01-02",
  watch: false,
};
const REGISTRY: Entry[] = [REG_A, REG_B];

const SAFE_CHARS =
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_./ &=%#+:@".split("");

function safeText(min = 1, max = 20): fc.Arbitrary<string> {
  return fc
    .array(fc.constantFrom(...SAFE_CHARS), { minLength: min, maxLength: max })
    .map((chars) => chars.join(""));
}

const HEX_CHARS = "0123456789abcdef".split("");
const hexChar = fc.constantFrom(...HEX_CHARS);

const validHash: fc.Arbitrary<string> = fc
  .array(hexChar, { minLength: 64, maxLength: 64 })
  .map((chars) => chars.join(""));

/** Present, non-empty, and not a sha256 digest. */
const invalidHash: fc.Arbitrary<string> = fc.oneof(
  // Hex of every wrong length, including the 63/65 boundaries.
  fc
    .array(hexChar, { minLength: 1, maxLength: 63 })
    .map((chars) => chars.join("")),
  fc.array(hexChar, { minLength: 65, maxLength: 90 }).map((chars) => chars.join("")),
  fc.constantFrom(
    "a".repeat(63),
    "a".repeat(65),
    "0".repeat(63),
    "f".repeat(65),
    "A".repeat(64),
    `${"a".repeat(63)}A`,
    `${"a".repeat(63)}g`,
  ),
  // 64 characters, one of them not lowercase hex.
  fc
    .tuple(
      validHash,
      fc.integer({ min: 0, max: 63 }),
      fc.constantFrom("A", "F", "G", "z", "-", "/", ".", "%", " ", "é"),
    )
    .map(([hash, index, ch]) => hash.slice(0, index) + ch + hash.slice(index + 1)),
  // Traversal attempts must never be treated as a digest.
  fc.constantFrom(
    "../../../etc/passwd",
    "..",
    "../secret",
    "%2e%2e%2f%2e%2e%2fetc%2fpasswd",
    `${"a".repeat(30)}/../${"b".repeat(30)}`,
  ),
);

const unregisteredPath: fc.Arbitrary<string> = fc
  .oneof(
    safeText(1, 20),
    fc.constantFrom(
      "/registered/alpha/",
      "/registered/alpha ",
      " /registered/alpha",
      "/Registered/alpha",
      "/registered/alph",
      "/registered/alphabet",
      "registered/alpha",
      "/registered/alpha/../beta",
      "/",
      "/etc/passwd",
      "../registered/alpha",
      "/registered/gamma",
    ),
  )
  .filter((path) => path !== REG_A.path && path !== REG_B.path);

const runId: fc.Arbitrary<string> = safeText(1, 18);
const prNumberArb: fc.Arbitrary<number> = fc.integer({ min: 1, max: 999_999 });

function row(id: string, extra: Record<string, unknown> = {}): Row {
  return {
    schemaVersion: 1,
    runId: id,
    gate: [],
    artifacts: [],
    events: 3,
    ...extra,
  };
}

function setRun(state: HarnessState, path: string, value: Row): void {
  let runs = state.runs.get(path);
  if (runs === undefined) {
    runs = new Map();
    state.runs.set(path, runs);
  }
  runs.set(value.runId, value);
}

function setArtifact(state: HarnessState, path: string, hash: string, content: Buffer): void {
  let held = state.artifacts.get(path);
  if (held === undefined) {
    held = new Map();
    state.artifacts.set(path, held);
  }
  held.set(hash, content);
}

const KNOWN_RUN = "known-run-id";

// ---------------------------------------------------------------------------
// GET /api/pr-status
// ---------------------------------------------------------------------------

describe("createDashboardServer: GET /api/pr-status", () => {
  it("answers 400 with an error whenever path or run is missing or empty", async () => {
    const h = await harness();
    h.state.registry = [...REGISTRY];
    setRun(h.state, REG_A.path, row(KNOWN_RUN, { prNumber: 7 }));

    const absentOrEmpty = fc.constantFrom<string | undefined>(undefined, "");

    await fc.assert(
      fc.asyncProperty(
        fc.oneof(absentOrEmpty, fc.constant(REG_A.path), safeText(1, 12)),
        fc.oneof(absentOrEmpty, fc.constant(KNOWN_RUN), runId),
        async (path, run) => {
          fc.pre(path === undefined || path === "" || run === undefined || run === "");
          reset(h.calls);

          const res = await fetch(`${h.base}/api/pr-status${query({ path, run })}`);
          const parsed = await body(res);

          expect(res.status).toBe(400);
          expect(typeof parsed.error).toBe("string");
          expect(parsed.error.length).toBeGreaterThan(0);
          expect(h.calls.storePaths).toEqual([]);
          expect(h.calls.getRun).toEqual([]);
          expect(h.calls.prStatus).toEqual([]);
        },
      ),
      { seed: SEED, numRuns: 40 },
    );
  }, 30_000);

  it("answers 404 'no registered ghostrail at that path' for any unregistered path, without touching a store", async () => {
    const h = await harness();
    h.state.registry = [...REGISTRY];

    await fc.assert(
      fc.asyncProperty(unregisteredPath, runId, async (path, run) => {
        reset(h.calls);

        const res = await fetch(`${h.base}/api/pr-status${query({ path, run })}`);
        const parsed = await body(res);

        expect(res.status).toBe(404);
        expect(parsed.error).toBe("no registered ghostrail at that path");
        expect(h.calls.storePaths).toEqual([]);
        expect(h.calls.getRun).toEqual([]);
        expect(h.calls.prStatus).toEqual([]);
      }),
      { seed: SEED, numRuns: 40 },
    );
  }, 30_000);

  it("answers 404 'not found' for any run id the store does not hold", async () => {
    const h = await harness();
    h.state.registry = [...REGISTRY];
    setRun(h.state, REG_A.path, row(KNOWN_RUN, { prNumber: 12 }));

    await fc.assert(
      fc.asyncProperty(
        runId.filter((id) => id !== KNOWN_RUN),
        async (run) => {
          reset(h.calls);

          const res = await fetch(`${h.base}/api/pr-status${query({ path: REG_A.path, run })}`);
          const parsed = await body(res);

          expect(res.status).toBe(404);
          expect(parsed.error).toBe("not found");
          expect(h.calls.prStatus).toEqual([]);
        },
      ),
      { seed: SEED, numRuns: 30 },
    );
  }, 30_000);

  it("answers 404 'no pull request for this run' and never asks for PR status when the row carries no prNumber", async () => {
    const h = await harness();
    h.state.registry = [...REGISTRY];

    await fc.assert(
      fc.asyncProperty(
        runId,
        fc.record(
          {
            title: fc.option(safeText(1, 10), { nil: undefined }),
            state: fc.option(fc.constantFrom("done", "blocked", "failed", "noop", "skipped"), {
              nil: undefined,
            }),
            prUrl: fc.option(fc.constant("https://example.test/pr/9"), {
              nil: undefined,
            }),
          },
          { requiredKeys: [] },
        ),
        fc.boolean(),
        async (run, extra, explicitUndefined) => {
          reset(h.calls);
          const fields: Record<string, unknown> = { ...extra };
          if (explicitUndefined) fields.prNumber = undefined;
          setRun(h.state, REG_A.path, row(run, fields));

          const res = await fetch(`${h.base}/api/pr-status${query({ path: REG_A.path, run })}`);
          const parsed = await body(res);

          expect(res.status).toBe(404);
          expect(parsed.error).toBe("no pull request for this run");
          expect(h.calls.prStatus).toEqual([]);
        },
      ),
      { seed: SEED, numRuns: 30 },
    );
  }, 30_000);

  it("answers 200 { available: false } for every run with a PR when no PR status dep was supplied", async () => {
    const h = await harness({ prStatus: false });
    h.state.registry = [...REGISTRY];

    await fc.assert(
      fc.asyncProperty(runId, prNumberArb, async (run, prNumber) => {
        reset(h.calls);
        setRun(h.state, REG_A.path, row(run, { prNumber }));

        const res = await fetch(`${h.base}/api/pr-status${query({ path: REG_A.path, run })}`);
        const parsed = await body(res);

        expect(res.status).toBe(200);
        expect(parsed.available).toBe(false);
        expect(parsed.error).toBeUndefined();
      }),
      { seed: SEED, numRuns: 30 },
    );
  }, 30_000);

  it("answers 200 { available: false, error } and never a 5xx when the PR status dep rejects", async () => {
    const h = await harness();
    h.state.registry = [...REGISTRY];

    await fc.assert(
      fc.asyncProperty(runId, prNumberArb, safeText(1, 24), async (run, prNumber, message) => {
        reset(h.calls);
        setRun(h.state, REG_A.path, row(run, { prNumber }));
        h.state.prStatus = async () => {
          throw new Error(message);
        };

        const res = await fetch(`${h.base}/api/pr-status${query({ path: REG_A.path, run })}`);
        const parsed = await body(res);

        expect(res.status).toBe(200);
        expect(parsed.available).toBe(false);
        expect(typeof parsed.error).toBe("string");
        expect(parsed.error).toContain(message);
      }),
      { seed: SEED, numRuns: 30 },
    );
  }, 30_000);

  it("answers 200 { available: true, ...status } carrying every field the dep resolved with", async () => {
    const h = await harness();
    h.state.registry = [...REGISTRY];

    const statusArb = fc.record(
      {
        state: fc.constantFrom("open", "closed", "merged"),
        mergedAt: fc.option(fc.constant("2026-02-03T04:05:06Z"), {
          nil: undefined,
        }),
        url: safeText(1, 10).map((s) => `https://example.test/pr/${s}`),
        checks: fc.array(
          fc.record(
            {
              name: safeText(1, 10),
              status: fc.constantFrom("queued", "in_progress", "completed"),
              conclusion: fc.option(fc.constantFrom("success", "failure", "cancelled"), {
                nil: undefined,
              }),
              url: fc.option(fc.constant("https://example.test/check"), {
                nil: undefined,
              }),
            },
            { requiredKeys: ["name", "status"] },
          ),
          { maxLength: 3 },
        ),
      },
      { requiredKeys: ["state", "url", "checks"] },
    );

    await fc.assert(
      fc.asyncProperty(runId, prNumberArb, statusArb, async (run, prNumber, status) => {
        reset(h.calls);
        setRun(h.state, REG_A.path, row(run, { prNumber }));
        h.state.prStatus = async () => status;

        const res = await fetch(`${h.base}/api/pr-status${query({ path: REG_A.path, run })}`);
        const parsed = await body(res);

        expect(res.status).toBe(200);
        expect(parsed.available).toBe(true);
        expect(parsed.state).toBe(status.state);
        expect(parsed.url).toBe(status.url);
        expect(parsed.checks).toEqual(JSON.parse(JSON.stringify(status.checks)));
        if (status.mergedAt !== undefined) {
          expect(parsed.mergedAt).toBe(status.mergedAt);
        }
      }),
      { seed: SEED, numRuns: 30 },
    );
  }, 30_000);

  it("asks the PR status dep exactly once, with that ghostrail's registry entry and the row's prNumber", async () => {
    const h = await harness();

    const entryArb = fc.record(
      {
        name: safeText(1, 10),
        repo: fc.option(
          safeText(1, 8).map((s) => `github.com/acme/${s}`),
          {
            nil: undefined,
          },
        ),
        path: safeText(1, 12).map((s) => `/registered/${s}`),
        added: fc.constant("2026-03-04"),
        watch: fc.boolean(),
      },
      { requiredKeys: ["name", "path", "added", "watch"] },
    );

    await fc.assert(
      fc.asyncProperty(entryArb, runId, prNumberArb, async (entry, run, prNumber) => {
        reset(h.calls);
        h.state.registry = [entry as Entry];
        h.state.runs = new Map();
        setRun(h.state, entry.path, row(run, { prNumber }));
        h.state.prStatus = async () => ({
          state: "open",
          url: "https://example.test/pr/1",
          checks: [],
        });

        const res = await fetch(`${h.base}/api/pr-status${query({ path: entry.path, run })}`);
        await res.text();

        expect(res.status).toBe(200);
        expect(h.calls.prStatus).toHaveLength(1);
        expect(h.calls.prStatus[0]?.prNumber).toBe(prNumber);
        expect(h.calls.prStatus[0]?.entry).toMatchObject({
          name: entry.name,
          path: entry.path,
          added: entry.added,
          watch: entry.watch,
        });
        if (entry.repo !== undefined) {
          expect(h.calls.prStatus[0]?.entry.repo).toBe(entry.repo);
        }
      }),
      { seed: SEED, numRuns: 25 },
    );
  }, 30_000);
});

// ---------------------------------------------------------------------------
// GET /api/artifact
// ---------------------------------------------------------------------------

describe("createDashboardServer: GET /api/artifact", () => {
  it("answers 400 whenever path is missing or empty, whatever the hash", async () => {
    const h = await harness();
    h.state.registry = [...REGISTRY];

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<string | undefined>(undefined, ""),
        fc.oneof(validHash, invalidHash, fc.constant(undefined)),
        async (path, hash) => {
          reset(h.calls);

          const res = await fetch(`${h.base}/api/artifact${query({ path, hash })}`);
          const parsed = await body(res);

          expect(res.status).toBe(400);
          expect(typeof parsed.error).toBe("string");
          expect(h.calls.storePaths).toEqual([]);
          expect(h.calls.getArtifact).toEqual([]);
        },
      ),
      { seed: SEED, numRuns: 40 },
    );
  }, 30_000);

  it("answers 404 for any hash that is not 64 lowercase hex, before any store is consulted", async () => {
    const h = await harness();
    h.state.registry = [...REGISTRY];
    setArtifact(h.state, REG_A.path, "a".repeat(64), Buffer.from("held"));

    await fc.assert(
      fc.asyncProperty(invalidHash, async (hash) => {
        reset(h.calls);

        const res = await fetch(`${h.base}/api/artifact${query({ path: REG_A.path, hash })}`);
        await res.arrayBuffer();

        expect(res.status).toBe(404);
        expect(h.calls.getArtifact).toEqual([]);
        expect(h.calls.storePaths).toEqual([]);
      }),
      { seed: SEED, numRuns: 60 },
    );
  }, 30_000);

  it("answers 404 for a well-formed hash under any unregistered path, without opening a store there", async () => {
    const h = await harness();
    h.state.registry = [...REGISTRY];

    await fc.assert(
      fc.asyncProperty(unregisteredPath, validHash, async (path, hash) => {
        reset(h.calls);
        setArtifact(h.state, path, hash, Buffer.from("unreachable"));

        const res = await fetch(`${h.base}/api/artifact${query({ path, hash })}`);
        await res.arrayBuffer();

        expect(res.status).toBe(404);
        expect(h.calls.storePaths).toEqual([]);
        expect(h.calls.getArtifact).toEqual([]);
      }),
      { seed: SEED, numRuns: 30 },
    );
  }, 30_000);

  it("answers 404 for a well-formed hash the store does not hold", async () => {
    const h = await harness();
    h.state.registry = [...REGISTRY];
    setArtifact(h.state, REG_A.path, "b".repeat(64), Buffer.from("something else"));

    await fc.assert(
      fc.asyncProperty(
        validHash.filter((hash) => hash !== "b".repeat(64)),
        async (hash) => {
          reset(h.calls);

          const res = await fetch(`${h.base}/api/artifact${query({ path: REG_A.path, hash })}`);
          await res.arrayBuffer();

          expect(res.status).toBe(404);
        },
      ),
      { seed: SEED, numRuns: 30 },
    );
  }, 30_000);

  it("round-trips the artifact's exact bytes as application/octet-stream", async () => {
    const h = await harness();
    h.state.registry = [...REGISTRY];

    await fc.assert(
      fc.asyncProperty(
        validHash,
        fc.uint8Array({ minLength: 0, maxLength: 96 }),
        async (hash, bytes) => {
          reset(h.calls);
          h.state.artifacts = new Map();
          const content = Buffer.from(bytes);
          setArtifact(h.state, REG_A.path, hash, content);

          const res = await fetch(`${h.base}/api/artifact${query({ path: REG_A.path, hash })}`);
          const received = Buffer.from(await res.arrayBuffer());

          expect(res.status).toBe(200);
          expect((res.headers.get("content-type") ?? "").split(";")[0]?.trim()).toBe(
            "application/octet-stream",
          );
          expect([...received]).toEqual([...content]);
          expect(h.calls.getArtifact).toEqual([{ path: REG_A.path, hash }]);
        },
      ),
      { seed: SEED, numRuns: 30 },
    );
  }, 30_000);

  it("is idempotent: repeating the same read returns the same status and bytes and writes nothing", async () => {
    const h = await harness();
    h.state.registry = [...REGISTRY];
    const before = JSON.stringify(h.state.registry);

    await fc.assert(
      fc.asyncProperty(
        validHash,
        fc.uint8Array({ minLength: 0, maxLength: 48 }),
        async (hash, bytes) => {
          reset(h.calls);
          h.state.artifacts = new Map();
          setArtifact(h.state, REG_A.path, hash, Buffer.from(bytes));
          const url = `${h.base}/api/artifact${query({ path: REG_A.path, hash })}`;

          const first = await fetch(url);
          const firstBytes = Buffer.from(await first.arrayBuffer());
          const second = await fetch(url);
          const secondBytes = Buffer.from(await second.arrayBuffer());

          expect(second.status).toBe(first.status);
          expect([...secondBytes]).toEqual([...firstBytes]);
          expect(h.calls.writeRegistry).toBe(0);
          expect(JSON.stringify(h.state.registry)).toBe(before);
        },
      ),
      { seed: SEED, numRuns: 20 },
    );
  }, 30_000);
});

// ---------------------------------------------------------------------------
// Cross-cutting rules
// ---------------------------------------------------------------------------

describe("createDashboardServer: detail routes, cross-cutting rules", () => {
  it("answers 401 with no store or PR lookup when a configured token is absent or wrong", async () => {
    const TOKEN = "correct-horse-battery";
    const h = await harness({ token: TOKEN });
    h.state.registry = [...REGISTRY];
    setRun(h.state, REG_A.path, row(KNOWN_RUN, { prNumber: 5 }));
    setArtifact(h.state, REG_A.path, "c".repeat(64), Buffer.from("secret"));

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("prStatus", "artifact"),
        fc.oneof(
          fc.constant(undefined),
          safeText(1, 16).filter((t) => t !== TOKEN),
        ),
        async (route, wrongToken) => {
          reset(h.calls);

          const target =
            route === "prStatus"
              ? `${h.base}/api/pr-status${query({
                  path: REG_A.path,
                  run: KNOWN_RUN,
                  token: wrongToken,
                })}`
              : `${h.base}/api/artifact${query({
                  path: REG_A.path,
                  hash: "c".repeat(64),
                  token: wrongToken,
                })}`;

          const res = await fetch(target, {
            headers: authHeaders(wrongToken),
          });
          await res.arrayBuffer();

          expect(res.status).toBe(401);
          expect(h.calls.storePaths).toEqual([]);
          expect(h.calls.getRun).toEqual([]);
          expect(h.calls.getArtifact).toEqual([]);
          expect(h.calls.prStatus).toEqual([]);
        },
      ),
      { seed: SEED, numRuns: 40 },
    );
  }, 30_000);

  it("never lets POST, PUT, or DELETE reach either route's effects", async () => {
    const h = await harness();
    h.state.registry = [...REGISTRY];
    setRun(h.state, REG_A.path, row(KNOWN_RUN, { prNumber: 3 }));
    setArtifact(h.state, REG_A.path, "d".repeat(64), Buffer.from("bytes"));

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("POST", "PUT", "DELETE"),
        fc.constantFrom("prStatus", "artifact"),
        async (method, route) => {
          reset(h.calls);

          const target =
            route === "prStatus"
              ? `${h.base}/api/pr-status${query({
                  path: REG_A.path,
                  run: KNOWN_RUN,
                })}`
              : `${h.base}/api/artifact${query({
                  path: REG_A.path,
                  hash: "d".repeat(64),
                })}`;

          const res = await fetch(target, { method });
          await res.arrayBuffer();

          expect(res.status).not.toBe(200);
          expect(h.calls.getRun).toEqual([]);
          expect(h.calls.getArtifact).toEqual([]);
          expect(h.calls.prStatus).toEqual([]);
          expect(h.calls.writeRegistry).toBe(0);
        },
      ),
      { seed: SEED, numRuns: 24 },
    );
  }, 30_000);

  it("answers 500 with an error on either route when the registry cannot be parsed", async () => {
    const h = await harness();
    h.state.registry = undefined;

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("prStatus", "artifact"),
        safeText(1, 14),
        runId,
        validHash,
        async (route, path, run, hash) => {
          reset(h.calls);

          const target =
            route === "prStatus"
              ? `${h.base}/api/pr-status${query({ path, run })}`
              : `${h.base}/api/artifact${query({ path, hash })}`;

          const res = await fetch(target);
          const parsed = await body(res);

          expect(res.status).toBe(500);
          expect(typeof parsed.error).toBe("string");
          expect(parsed.error.length).toBeGreaterThan(0);
        },
      ),
      { seed: SEED, numRuns: 30 },
    );
  }, 30_000);

  it("leaves the registry untouched across any sequence of detail requests", async () => {
    const h = await harness();

    const requestArb = fc.oneof(
      fc.record({
        route: fc.constant("prStatus" as const),
        path: fc.oneof(fc.constant(REG_A.path), unregisteredPath),
        value: fc.oneof(fc.constant(KNOWN_RUN), runId, fc.constant("")),
      }),
      fc.record({
        route: fc.constant("artifact" as const),
        path: fc.oneof(fc.constant(REG_A.path), unregisteredPath),
        value: fc.oneof(validHash, invalidHash),
      }),
    );

    await fc.assert(
      fc.asyncProperty(fc.array(requestArb, { minLength: 1, maxLength: 5 }), async (requests) => {
        reset(h.calls);
        h.state.registry = [{ ...REG_A }, { ...REG_B }];
        h.state.runs = new Map();
        setRun(h.state, REG_A.path, row(KNOWN_RUN, { prNumber: 2 }));
        const snapshot = JSON.stringify(h.state.registry);

        for (const request of requests) {
          const target =
            request.route === "prStatus"
              ? `${h.base}/api/pr-status${query({
                  path: request.path,
                  run: request.value,
                })}`
              : `${h.base}/api/artifact${query({
                  path: request.path,
                  hash: request.value,
                })}`;
          const res = await fetch(target);
          await res.arrayBuffer();
          expect(res.status).toBeLessThan(500);
        }

        expect(h.calls.writeRegistry).toBe(0);
        expect(JSON.stringify(h.state.registry)).toBe(snapshot);
      }),
      { seed: SEED, numRuns: 15 },
    );
  }, 60_000);

  it("serves the rest of the dashboard identically whether or not a PR status dep was supplied", async () => {
    const state = makeState();
    const withCalls = makeCalls();
    const withoutCalls = makeCalls();
    const withBase = await startServer(makeDeps(state, withCalls, true));
    const withoutBase = await startServer(makeDeps(state, withoutCalls, false));

    const entryArb = fc.record(
      {
        name: safeText(1, 10),
        repo: fc.option(
          safeText(1, 8).map((s) => `github.com/acme/${s}`),
          {
            nil: undefined,
          },
        ),
        path: safeText(1, 10).map((s) => `/registered/${s}`),
        added: fc.constant("2026-04-05"),
        watch: fc.boolean(),
      },
      { requiredKeys: ["name", "path", "added", "watch"] },
    );

    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(entryArb, {
          minLength: 0,
          maxLength: 3,
          selector: (entry) => entry.path,
        }),
        async (entries) => {
          state.registry = entries as Entry[];

          const pageA = await fetch(`${withBase}/`);
          const pageTextA = await pageA.text();
          const pageB = await fetch(`${withoutBase}/`);
          const pageTextB = await pageB.text();

          expect(pageB.status).toBe(pageA.status);
          expect(pageA.status).toBe(200);
          expect(pageTextB.length).toBeGreaterThan(0);
          expect(pageTextA.length).toBeGreaterThan(0);

          const listA = await fetch(`${withBase}/api/ghostrails`);
          const jsonA = await body(listA);
          const listB = await fetch(`${withoutBase}/api/ghostrails`);
          const jsonB = await body(listB);

          expect(listB.status).toBe(listA.status);
          expect(listA.status).toBe(200);
          expect(jsonB).toEqual(jsonA);
        },
      ),
      { seed: SEED, numRuns: 12 },
    );
  }, 60_000);
});
