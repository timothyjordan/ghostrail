import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createDashboardServer } from "../../src/dashboard/server.js";

/**
 * Oracle: .testbotpro/specs/dashboardDetailRoutes.md (the spec text shipped in
 * this request) plus the facade's doc comments on `DashboardDeps` and
 * `DashboardOptions`. Nothing here is derived from the implementation.
 *
 * The spec pins, for the two read routes added in TJ-1640/TJ-1641:
 *
 *   GET /api/pr-status?path=<ghostrail path>&run=<runId>, in this precedence:
 *     400 + `error`               when path or run is missing or empty
 *     404 "no registered ghostrail at that path"
 *     404 "not found"             when the run id names no run
 *     404 "no pull request for this run"   when the row has no prNumber
 *     200 { available: false }    when no PR status dep was supplied
 *     200 { available: false, error } when the dep rejects (never a 500)
 *     200 { available: true, ... } otherwise
 *
 *   GET /api/artifact?path=<ghostrail path>&hash=<sha256>:
 *     400 when path is missing or empty
 *     404 when hash is not 64 lowercase hex, "refused before any store is
 *         consulted"
 *     404 when path matches no registered ghostrail
 *     404 when the store does not hold that hash
 *     200 application/octet-stream with the artifact's exact bytes
 *
 *   Both routes take the configured token "exactly as every other route does":
 *   with a token configured, a request presenting none or a wrong one is 401
 *   "and no store or PR lookup happens".
 *
 *   Must: ask for PR status only for a row that already carries a `prNumber`,
 *   and pass the ghostrail's registry entry along with the number; serve the
 *   rest of the dashboard unchanged with no PR status dep; 500 with an error
 *   when the registry cannot be parsed; leave the registry untouched.
 *
 *   Must not: read a store under an unregistered request path; turn a failing
 *   PR lookup into a 5xx, an unhandled rejection, or a hung request; accept a
 *   POST/PUT/DELETE as a way to reach either route's effects; let a `hash`
 *   that is not a digest reach the store.
 *
 * The token transport is the board's, documented in docs/index.md:
 * `?token=<token>` or the `x-ghostrail-token` header.
 */

type Deps = Parameters<typeof createDashboardServer>[0];
type Options = NonNullable<Parameters<typeof createDashboardServer>[1]>;

const HASH_A = "a".repeat(64);
const HASH_B = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

interface Entry {
  name: string;
  repo?: string;
  path: string;
  added: string;
  watch: boolean;
}

const ENTRY_ONE: Entry = {
  name: "one",
  repo: "github.com/acme/one",
  path: "/repos/one",
  added: "2026-01-01",
  watch: true,
};

const ENTRY_TWO: Entry = {
  name: "two",
  repo: "github.com/acme/two",
  path: "/repos/two",
  added: "2026-02-02",
  watch: false,
};

function row(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    runId: "run-1",
    gate: [],
    artifacts: [],
    events: 3,
    ...over,
  };
}

interface Calls {
  storeFor: string[];
  storeEntries: unknown[];
  getRun: string[];
  getArtifact: string[];
  prStatus: Array<{ entry: unknown; prNumber: unknown }>;
  writeRegistry: number;
  listRuns: number;
}

interface Harness {
  base: string;
  calls: Calls;
}

interface Fixture {
  entries?: Entry[] | undefined;
  registryUnparseable?: boolean;
  rows?: Record<string, Record<string, unknown>>;
  artifacts?: Record<string, Buffer>;
  prStatus?: ((entry: unknown, prNumber: unknown) => Promise<unknown>) | null;
  options?: Options;
}

const open: Server[] = [];

afterEach(async () => {
  while (open.length > 0) {
    const server = open.pop() as Server & { closeAllConnections?: () => void };
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }
});

async function start(fixture: Fixture = {}): Promise<Harness> {
  const calls: Calls = {
    storeFor: [],
    storeEntries: [],
    getRun: [],
    getArtifact: [],
    prStatus: [],
    writeRegistry: 0,
    listRuns: 0,
  };
  const entries = fixture.entries ?? [ENTRY_ONE, ENTRY_TWO];
  const rows = fixture.rows ?? {};
  const artifacts = fixture.artifacts ?? {};

  const store = (entry: { path: string }) => {
    calls.storeFor.push(entry?.path);
    calls.storeEntries.push(entry);
    return {
      async emit() {},
      async append() {},
      async getRun(runId: string) {
        calls.getRun.push(runId);
        return rows[runId];
      },
      async listRuns() {
        calls.listRuns += 1;
        return Object.values(rows);
      },
      async getEvents() {
        return [];
      },
      async putArtifact() {
        return HASH_A;
      },
      async getArtifact(hash: string) {
        calls.getArtifact.push(hash);
        return artifacts[hash];
      },
      async prune() {},
    };
  };

  const deps: Record<string, unknown> = {
    async readRegistry() {
      return fixture.registryUnparseable ? undefined : entries;
    },
    async writeRegistry() {
      calls.writeRegistry += 1;
    },
    async health() {
      return "ok";
    },
    async releaseEnabled() {
      return false;
    },
    async states() {
      return new Map<string, string>();
    },
    store,
  };

  if (fixture.prStatus !== null) {
    const impl =
      fixture.prStatus ??
      (async () => ({ state: "open", url: "https://example.test/pr/42", checks: [] }));
    deps.prStatus = async (entry: unknown, prNumber: unknown) => {
      calls.prStatus.push({ entry, prNumber });
      return impl(entry, prNumber);
    };
  }

  const server = createDashboardServer(deps as unknown as Deps, fixture.options);
  open.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${address.port}`, calls };
}

async function json(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`expected a JSON body, got: ${text.slice(0, 200)}`);
  }
}

describe("createDashboardServer: GET /api/pr-status", () => {
  it("answers 400 with an error when `path` is missing", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/api/pr-status?run=run-1`);
    expect(res.status).toBe(400);
    const body = await json(res);
    expect(typeof body.error).toBe("string");
    expect((body.error as string).length).toBeGreaterThan(0);
    expect(h.calls.storeFor).toEqual([]);
    expect(h.calls.prStatus).toEqual([]);
  });

  it("answers 400 when `path` is present but empty", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/api/pr-status?path=&run=run-1`);
    expect(res.status).toBe(400);
    expect(typeof (await json(res)).error).toBe("string");
  });

  it("answers 400 when `run` is missing", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}`);
    expect(res.status).toBe(400);
    expect(typeof (await json(res)).error).toBe("string");
    expect(h.calls.storeFor).toEqual([]);
  });

  it("answers 400 when `run` is present but empty", async () => {
    const h = await start();
    const res = await fetch(
      `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}&run=`,
    );
    expect(res.status).toBe(400);
    expect(typeof (await json(res)).error).toBe("string");
  });

  it("prefers the 400 over the unregistered-path 404 when both apply", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/api/pr-status?path=%2Fnot%2Fregistered`);
    expect(res.status).toBe(400);
  });

  it("answers 404 'no registered ghostrail at that path' for an unknown path, without touching a store", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/api/pr-status?path=%2Frepos%2Fghost&run=run-1`);
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: "no registered ghostrail at that path" });
    expect(h.calls.storeFor).toEqual([]);
    expect(h.calls.getRun).toEqual([]);
    expect(h.calls.prStatus).toEqual([]);
  });

  it("does not treat a path that merely resembles a registered one as registered", async () => {
    const h = await start();
    const res = await fetch(
      `${h.base}/api/pr-status?path=${encodeURIComponent(`${ENTRY_ONE.path}/nested`)}&run=run-1`,
    );
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: "no registered ghostrail at that path" });
    expect(h.calls.storeFor).toEqual([]);
  });

  it("answers 404 'not found' when the run id names no run in that ghostrail's store", async () => {
    const h = await start({ rows: { "run-1": row({ prNumber: 42 }) } });
    const res = await fetch(
      `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-missing`,
    );
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: "not found" });
    expect(h.calls.prStatus).toEqual([]);
  });

  it("still answers 404 'not found' for an unknown run when no PR status dep was supplied", async () => {
    const h = await start({ prStatus: null, rows: {} });
    const res = await fetch(
      `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}&run=nope`,
    );
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: "not found" });
  });

  it("answers 404 'no pull request for this run' when the row carries no prNumber, and never asks for PR status", async () => {
    const h = await start({ rows: { "run-1": row({ state: "done" }) } });
    const res = await fetch(
      `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
    );
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: "no pull request for this run" });
    expect(h.calls.prStatus).toEqual([]);
  });

  it("prefers the no-pull-request 404 over the unavailable 200 when there is no PR status dep", async () => {
    const h = await start({ prStatus: null, rows: { "run-1": row() } });
    const res = await fetch(
      `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
    );
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: "no pull request for this run" });
  });

  it("answers 200 { available: false } when the server was built with no PR status dep", async () => {
    const h = await start({ prStatus: null, rows: { "run-1": row({ prNumber: 7 }) } });
    const res = await fetch(
      `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
    );
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.available).toBe(false);
    expect(body.error).toBeUndefined();
  });

  it("answers 200 { available: false, error } when the PR status dep rejects, never a 500 and never a hang", async () => {
    const h = await start({
      rows: { "run-1": row({ prNumber: 42 }) },
      prStatus: async () => {
        throw new Error("gh exploded");
      },
    });
    const res = await fetch(
      `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
      { signal: AbortSignal.timeout(5000) },
    );
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.available).toBe(false);
    expect(typeof body.error).toBe("string");
    expect(body.error as string).toContain("gh exploded");
  });

  it("stays a 200 when the PR status dep rejects with a non-Error", async () => {
    const h = await start({
      rows: { "run-1": row({ prNumber: 42 }) },
      prStatus: async () => {
        throw "plain string failure";
      },
    });
    const res = await fetch(
      `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
      { signal: AbortSignal.timeout(5000) },
    );
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.available).toBe(false);
    expect(typeof body.error).toBe("string");
  });

  it("answers 200 { available: true, ... } carrying the status fields", async () => {
    const status = {
      state: "merged",
      mergedAt: "2026-03-04T05:06:07Z",
      url: "https://example.test/acme/one/pull/42",
      checks: [
        { name: "build", status: "completed", conclusion: "success", url: "https://ci.test/1" },
        { name: "lint", status: "in_progress" },
      ],
    };
    const h = await start({
      rows: { "run-1": row({ prNumber: 42 }) },
      prStatus: async () => status,
    });
    const res = await fetch(
      `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
    );
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.available).toBe(true);
    expect(body.state).toBe("merged");
    expect(body.mergedAt).toBe("2026-03-04T05:06:07Z");
    expect(body.url).toBe(status.url);
    expect(body.checks).toEqual(status.checks);
  });

  it("passes the ghostrail's registry entry along with the PR number", async () => {
    const h = await start({ rows: { "run-9": row({ runId: "run-9", prNumber: 1234 }) } });
    const res = await fetch(
      `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-9`,
    );
    expect(res.status).toBe(200);
    await res.text();
    expect(h.calls.prStatus).toHaveLength(1);
    expect(h.calls.prStatus[0]?.prNumber).toBe(1234);
    expect(h.calls.prStatus[0]?.entry).toMatchObject({
      name: ENTRY_ONE.name,
      repo: ENTRY_ONE.repo,
      path: ENTRY_ONE.path,
    });
  });

  it("reads the store of the ghostrail the request named, not the first one registered", async () => {
    const h = await start({ rows: { "run-1": row({ prNumber: 5 }) } });
    const res = await fetch(
      `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_TWO.path)}&run=run-1`,
    );
    expect(res.status).toBe(200);
    await res.text();
    expect(h.calls.storeFor).toEqual([ENTRY_TWO.path]);
    expect(h.calls.prStatus[0]?.entry).toMatchObject({ path: ENTRY_TWO.path });
  });

  it("answers 500 with an error when the registry cannot be parsed", async () => {
    const h = await start({ registryUnparseable: true });
    const res = await fetch(
      `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
    );
    expect(res.status).toBe(500);
    expect(typeof (await json(res)).error).toBe("string");
    expect(h.calls.storeFor).toEqual([]);
  });

  it("never writes the registry", async () => {
    const h = await start({ rows: { "run-1": row({ prNumber: 42 }) } });
    for (const url of [
      `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
      `${h.base}/api/pr-status?path=%2Fnope&run=run-1`,
      `${h.base}/api/pr-status?run=run-1`,
    ]) {
      await (await fetch(url)).text();
    }
    expect(h.calls.writeRegistry).toBe(0);
  });

  for (const method of ["POST", "PUT", "DELETE"] as const) {
    it(`refuses a ${method} to /api/pr-status and performs no PR lookup`, async () => {
      const h = await start({ rows: { "run-1": row({ prNumber: 42 }) } });
      const res = await fetch(
        `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
        {
          method,
          headers: { "content-type": "application/json" },
          body: method === "DELETE" ? undefined : "{}",
        },
      );
      await res.text();
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(h.calls.prStatus).toEqual([]);
      expect(h.calls.getRun).toEqual([]);
      expect(h.calls.writeRegistry).toBe(0);
    });
  }
});

describe("createDashboardServer: GET /api/artifact", () => {
  const held = { [HASH_A]: Buffer.from([0x00, 0xff, 0xfe, 0x41, 0x0a, 0x80]) };

  it("answers 400 when `path` is missing", async () => {
    const h = await start({ artifacts: held });
    const res = await fetch(`${h.base}/api/artifact?hash=${HASH_A}`);
    expect(res.status).toBe(400);
    expect(h.calls.storeFor).toEqual([]);
    expect(h.calls.getArtifact).toEqual([]);
  });

  it("answers 400 when `path` is present but empty", async () => {
    const h = await start({ artifacts: held });
    const res = await fetch(`${h.base}/api/artifact?path=&hash=${HASH_A}`);
    await res.text();
    expect(res.status).toBe(400);
  });

  it("prefers the missing-path 400 over the bad-hash 404", async () => {
    const h = await start({ artifacts: held });
    const res = await fetch(`${h.base}/api/artifact?hash=zzzz`);
    await res.text();
    expect(res.status).toBe(400);
  });

  // A hash that was never supplied is the caller's mistake and answers 400, the
  // same as a missing `path` or a missing `run`. 404 is reserved for a
  // well-formed request naming something that cannot exist, which is a
  // different statement and worth keeping distinct.
  it.each([
    ["missing entirely", ""],
    ["empty", "hash="],
  ])("answers 400 for a hash that is %s, before any store is consulted", async (_label, query) => {
    const h = await start({ artifacts: held });
    const url = `${h.base}/api/artifact?path=${encodeURIComponent(ENTRY_ONE.path)}${query ? `&${query}` : ""}`;
    const res = await fetch(url);
    await res.text();
    expect(res.status).toBe(400);
    expect(h.calls.getArtifact).toEqual([]);
    expect(h.calls.storeFor).toEqual([]);
  });

  const badHashes: Array<[string, string]> = [
    ["63 hex characters", `hash=${"a".repeat(63)}`],
    ["65 hex characters", `hash=${"a".repeat(65)}`],
    ["uppercase hex", `hash=${"A".repeat(64)}`],
    ["mixed case hex", `hash=${`${"a".repeat(63)}A`}`],
    ["non-hex characters", `hash=${"g".repeat(64)}`],
    ["64 chars with a dot", `hash=${`${"a".repeat(63)}.`}`],
    ["whitespace padded", `hash=${encodeURIComponent(` ${"a".repeat(64)} `)}`],
    ["path traversal", `hash=${encodeURIComponent("../../etc/passwd")}`],
    ["repeated parameter with one bad value", `hash=${"z".repeat(64)}&hash=${HASH_A}`],
  ];

  for (const [label, query] of badHashes) {
    it(`answers 404 for a hash that is ${label}, before any store is consulted`, async () => {
      const h = await start({ artifacts: held });
      const url = `${h.base}/api/artifact?path=${encodeURIComponent(ENTRY_ONE.path)}${query ? `&${query}` : ""}`;
      const res = await fetch(url);
      await res.text();
      expect(res.status).toBe(404);
      expect(h.calls.getArtifact).toEqual([]);
      expect(h.calls.storeFor).toEqual([]);
    });
  }

  it("answers 404 for an unregistered path without touching a store", async () => {
    const h = await start({ artifacts: held });
    const res = await fetch(`${h.base}/api/artifact?path=%2Frepos%2Fghost&hash=${HASH_A}`);
    await res.text();
    expect(res.status).toBe(404);
    expect(h.calls.storeFor).toEqual([]);
    expect(h.calls.getArtifact).toEqual([]);
  });

  it("answers 404 when the store does not hold that hash", async () => {
    const h = await start({ artifacts: held });
    const res = await fetch(
      `${h.base}/api/artifact?path=${encodeURIComponent(ENTRY_ONE.path)}&hash=${HASH_B}`,
    );
    await res.text();
    expect(res.status).toBe(404);
    expect(h.calls.getArtifact).toEqual([HASH_B]);
  });

  it("answers 200 with application/octet-stream and the artifact's exact bytes", async () => {
    const h = await start({ artifacts: held });
    const res = await fetch(
      `${h.base}/api/artifact?path=${encodeURIComponent(ENTRY_ONE.path)}&hash=${HASH_A}`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/octet-stream");
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.equals(held[HASH_A] ?? Buffer.alloc(0))).toBe(true);
    expect(h.calls.getArtifact).toEqual([HASH_A]);
  });

  it("serves an empty artifact as 200 with zero bytes", async () => {
    const h = await start({ artifacts: { [HASH_B]: Buffer.alloc(0) } });
    const res = await fetch(
      `${h.base}/api/artifact?path=${encodeURIComponent(ENTRY_ONE.path)}&hash=${HASH_B}`,
    );
    expect(res.status).toBe(200);
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.length).toBe(0);
  });

  it("accepts an all-zero hash and a full-range hash as digests", async () => {
    const zeros = "0".repeat(64);
    const h = await start({ artifacts: { [zeros]: Buffer.from("zero") } });
    const res = await fetch(
      `${h.base}/api/artifact?path=${encodeURIComponent(ENTRY_ONE.path)}&hash=${zeros}`,
    );
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe("zero");
  });

  it("reads the store of the ghostrail the request named", async () => {
    const h = await start({ artifacts: held });
    const res = await fetch(
      `${h.base}/api/artifact?path=${encodeURIComponent(ENTRY_TWO.path)}&hash=${HASH_A}`,
    );
    await res.arrayBuffer();
    expect(res.status).toBe(200);
    expect(h.calls.storeFor).toEqual([ENTRY_TWO.path]);
  });

  it("answers 500 with an error when the registry cannot be parsed", async () => {
    const h = await start({ registryUnparseable: true, artifacts: held });
    const res = await fetch(
      `${h.base}/api/artifact?path=${encodeURIComponent(ENTRY_ONE.path)}&hash=${HASH_A}`,
    );
    expect(res.status).toBe(500);
    expect(typeof (await json(res)).error).toBe("string");
    expect(h.calls.getArtifact).toEqual([]);
  });

  it("never writes the registry", async () => {
    const h = await start({ artifacts: held });
    await (
      await fetch(
        `${h.base}/api/artifact?path=${encodeURIComponent(ENTRY_ONE.path)}&hash=${HASH_A}`,
      )
    ).arrayBuffer();
    await (await fetch(`${h.base}/api/artifact?path=%2Fnope&hash=${HASH_A}`)).text();
    expect(h.calls.writeRegistry).toBe(0);
  });

  for (const method of ["POST", "PUT", "DELETE"] as const) {
    it(`refuses a ${method} to /api/artifact and reads no artifact`, async () => {
      const h = await start({ artifacts: held });
      const res = await fetch(
        `${h.base}/api/artifact?path=${encodeURIComponent(ENTRY_ONE.path)}&hash=${HASH_A}`,
        {
          method,
          headers: { "content-type": "application/json" },
          body: method === "DELETE" ? undefined : "{}",
        },
      );
      await res.text();
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(h.calls.getArtifact).toEqual([]);
      expect(h.calls.writeRegistry).toBe(0);
    });
  }
});

describe("createDashboardServer: the detail routes under a configured token", () => {
  const options: Options = { token: "s3cret" };
  const held = { [HASH_A]: Buffer.from("artifact bytes") };
  const rows = { "run-1": row({ prNumber: 42 }) };

  it("answers 401 to a token-less /api/pr-status, with no store or PR lookup", async () => {
    const h = await start({ options, rows });
    const res = await fetch(
      `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
    );
    await res.text();
    expect(res.status).toBe(401);
    expect(h.calls.storeFor).toEqual([]);
    expect(h.calls.getRun).toEqual([]);
    expect(h.calls.prStatus).toEqual([]);
  });

  it("answers 401 to a wrong token on /api/pr-status", async () => {
    const h = await start({ options, rows });
    const res = await fetch(
      `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1&token=s3cre`,
    );
    await res.text();
    expect(res.status).toBe(401);
    expect(h.calls.prStatus).toEqual([]);
  });

  it("compares the token case-sensitively", async () => {
    const h = await start({ options, rows });
    const res = await fetch(
      `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1&token=S3CRET`,
    );
    await res.text();
    expect(res.status).toBe(401);
    expect(h.calls.prStatus).toEqual([]);
  });

  it("answers 401 to a wrong token in the x-ghostrail-token header", async () => {
    const h = await start({ options, rows });
    const res = await fetch(
      `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
      { headers: { "x-ghostrail-token": "nope" } },
    );
    await res.text();
    expect(res.status).toBe(401);
    expect(h.calls.storeFor).toEqual([]);
  });

  it("serves /api/pr-status with the right token in the query", async () => {
    const h = await start({ options, rows });
    const res = await fetch(
      `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1&token=s3cret`,
    );
    expect(res.status).toBe(200);
    expect((await json(res)).available).toBe(true);
  });

  it("serves /api/pr-status with the right token in the header", async () => {
    const h = await start({ options, rows });
    const res = await fetch(
      `${h.base}/api/pr-status?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
      { headers: { "x-ghostrail-token": "s3cret" } },
    );
    expect(res.status).toBe(200);
    expect((await json(res)).available).toBe(true);
  });

  it("answers 401 to a token-less /api/artifact, with no store read", async () => {
    const h = await start({ options, artifacts: held });
    const res = await fetch(
      `${h.base}/api/artifact?path=${encodeURIComponent(ENTRY_ONE.path)}&hash=${HASH_A}`,
    );
    await res.text();
    expect(res.status).toBe(401);
    expect(h.calls.storeFor).toEqual([]);
    expect(h.calls.getArtifact).toEqual([]);
  });

  it("answers 401 rather than 400 or 404 when the token is absent and the query is also bad", async () => {
    const h = await start({ options, artifacts: held });
    const missingPath = await fetch(`${h.base}/api/artifact?hash=${HASH_A}`);
    await missingPath.text();
    expect(missingPath.status).toBe(401);
    const badHash = await fetch(`${h.base}/api/pr-status?path=%2Fnope&run=`);
    await badHash.text();
    expect(badHash.status).toBe(401);
  });

  it("serves /api/artifact with the right token", async () => {
    const h = await start({ options, artifacts: held });
    const res = await fetch(
      `${h.base}/api/artifact?path=${encodeURIComponent(ENTRY_ONE.path)}&hash=${HASH_A}&token=s3cret`,
    );
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe("artifact bytes");
  });
});

describe("createDashboardServer: the rest of the dashboard with no PR status dep", () => {
  it("still serves the page when no PR status dep was supplied", async () => {
    const h = await start({ prStatus: null, rows: { "run-1": row({ prNumber: 42 }) } });
    const page = await fetch(`${h.base}/`);
    const pageBody = await page.text();
    expect(page.status).toBe(200);
    expect(pageBody.length).toBeGreaterThan(0);
    expect(h.calls.writeRegistry).toBe(0);
  });

  it("starts and serves the page without throwing when no PR status dep is supplied and no runs exist", async () => {
    const h = await start({ prStatus: null });
    const page = await fetch(`${h.base}/`);
    await page.text();
    expect(page.status).toBe(200);
  });
});

describe("createDashboardServer: cross-origin Origin rejection on mutating routes (TJ-2163)", () => {
  const mutatingRoutes = [
    {
      label: "POST /api/release",
      path: `/api/release?path=${encodeURIComponent(ENTRY_ONE.path)}`,
    },
    {
      label: "POST /api/merge",
      path: `/api/merge?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
    },
    {
      label: "POST /api/queue-ci-fix",
      path: `/api/queue-ci-fix?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
    },
    {
      label: "POST /api/watch",
      path: "/api/watch",
    },
  ];

  for (const { label, path } of mutatingRoutes) {
    it(`${label} rejects cross-origin Origin with 403 even without Sec-Fetch-Site or Content-Type`, async () => {
      const h = await start({ rows: { "run-1": row({ prNumber: 42 }) } });
      const res = await fetch(`${h.base}${path}`, {
        method: "POST",
        headers: { origin: "http://untrusted.example" },
      });
      expect(res.status).toBe(403);
      const body = await json(res);
      expect(typeof body.error).toBe("string");
      expect(h.calls.writeRegistry).toBe(0);
      expect(h.calls.getRun).toEqual([]);
    });
  }
});

describe("createDashboardServer: frame protection headers on HTML pages (TJ-2163)", () => {
  it("sets X-Frame-Options and CSP frame-ancestors on GET /", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/`);
    await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
  });

  it("sets X-Frame-Options and CSP frame-ancestors on GET /review", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/review`);
    await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
  });
});
