import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createDashboardServer } from "../../src/dashboard/server.js";

/**
 * Oracle: specs/dashboard-review-mode.spec.md.
 *
 * Covers the three additions the spec makes to the dashboard server:
 *
 *   - `GET /review` serves the review page, unauthenticated request aside,
 *     without touching the registry or a store.
 *   - `GET /api/runs?path=<path>` returns `{ name, path, runs }` with every
 *     run `listRuns({})` returns, not the five-row cap `/api/ghostrails` uses.
 *   - `POST /api/merge?path=<path>&run=<runId>` posts the merge-trigger
 *     comment through `DashboardDeps.mergeTrigger` and answers per the
 *     precedence the spec lists: 405 wrong method, 403 cross-origin, 400
 *     missing query, 404 unregistered ghostrail, 404 unknown run, 404 no
 *     `prNumber`, 503 no dep configured, 502 when the dep rejects, 200
 *     `{ posted: true }` otherwise.
 */

type Deps = Parameters<typeof createDashboardServer>[0];
type Options = NonNullable<Parameters<typeof createDashboardServer>[1]>;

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
  getRun: string[];
  listRuns: number;
  mergeTrigger: Array<{ entry: unknown; prNumber: unknown }>;
  writeRegistry: number;
  readRegistry: number;
}

interface Harness {
  base: string;
  calls: Calls;
}

interface Fixture {
  entries?: Entry[] | undefined;
  registryUnparseable?: boolean;
  rows?: Record<string, Record<string, unknown>>;
  mergeTrigger?: ((entry: unknown, prNumber: unknown) => Promise<void>) | null;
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
    getRun: [],
    listRuns: 0,
    mergeTrigger: [],
    writeRegistry: 0,
    readRegistry: 0,
  };
  const entries = fixture.entries ?? [ENTRY_ONE, ENTRY_TWO];
  const rows = fixture.rows ?? {};

  const store = (entry: { path: string }) => {
    calls.storeFor.push(entry.path);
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
        return "hash";
      },
      async getArtifact() {
        return undefined;
      },
      async prune() {},
    };
  };

  const deps: Record<string, unknown> = {
    async readRegistry() {
      calls.readRegistry += 1;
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

  if (fixture.mergeTrigger !== null) {
    const impl = fixture.mergeTrigger ?? (async () => {});
    deps.mergeTrigger = async (entry: unknown, prNumber: unknown) => {
      calls.mergeTrigger.push({ entry, prNumber });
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

describe("createDashboardServer: GET /review", () => {
  it("serves the review page without touching the registry", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/review?path=%2Frepos%2Fone`);
    const body = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(body.length).toBeGreaterThan(0);
    expect(h.calls.readRegistry).toBe(0);
    expect(h.calls.storeFor).toEqual([]);
  });

  it("still serves the review page when the registry cannot be parsed", async () => {
    const h = await start({ registryUnparseable: true });
    const res = await fetch(`${h.base}/review`);
    await res.text();
    expect(res.status).toBe(200);
  });

  it("requires the configured token like every other route", async () => {
    const h = await start({ options: { token: "s3cret" } });
    const unauthed = await fetch(`${h.base}/review`);
    await unauthed.text();
    expect(unauthed.status).toBe(401);
    const authed = await fetch(`${h.base}/review?token=s3cret`);
    await authed.text();
    expect(authed.status).toBe(200);
  });
});

describe("createDashboardServer: GET /api/runs", () => {
  it("answers 400 when path is missing", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/api/runs`);
    expect(res.status).toBe(400);
    expect(typeof (await json(res)).error).toBe("string");
    expect(h.calls.storeFor).toEqual([]);
  });

  it("answers 400 when path is present but empty", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/api/runs?path=`);
    await res.text();
    expect(res.status).toBe(400);
  });

  it("answers 404 for an unregistered path", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/api/runs?path=%2Fnot%2Fregistered`);
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: "no registered ghostrail at that path" });
    expect(h.calls.storeFor).toEqual([]);
  });

  it("returns every run the store holds, not a five-row cap", async () => {
    const rows: Record<string, Record<string, unknown>> = {};
    for (let i = 0; i < 8; i++) rows[`run-${i}`] = row({ runId: `run-${i}` });
    const h = await start({ rows });
    const res = await fetch(`${h.base}/api/runs?path=${encodeURIComponent(ENTRY_ONE.path)}`);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.name).toBe(ENTRY_ONE.name);
    expect(body.path).toBe(ENTRY_ONE.path);
    expect(body.runs).toHaveLength(8);
  });

  it("reads the store of the ghostrail the request named", async () => {
    const h = await start({ rows: { "run-1": row() } });
    const res = await fetch(`${h.base}/api/runs?path=${encodeURIComponent(ENTRY_TWO.path)}`);
    await res.text();
    expect(h.calls.storeFor).toEqual([ENTRY_TWO.path]);
  });

  it("refuses non-GET methods", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/api/runs?path=${encodeURIComponent(ENTRY_ONE.path)}`, {
      method: "POST",
    });
    await res.text();
    expect(res.status).toBe(405);
    expect(h.calls.storeFor).toEqual([]);
  });

  it("answers 500 when the registry cannot be parsed", async () => {
    const h = await start({ registryUnparseable: true });
    const res = await fetch(`${h.base}/api/runs?path=${encodeURIComponent(ENTRY_ONE.path)}`);
    expect(res.status).toBe(500);
  });

  it("requires the configured token", async () => {
    const h = await start({ options: { token: "s3cret" } });
    const res = await fetch(`${h.base}/api/runs?path=${encodeURIComponent(ENTRY_ONE.path)}`);
    await res.text();
    expect(res.status).toBe(401);
    expect(h.calls.storeFor).toEqual([]);
  });
});

describe("createDashboardServer: POST /api/merge", () => {
  it("refuses non-POST methods without posting a comment", async () => {
    const h = await start({ rows: { "run-1": row({ prNumber: 7 }) } });
    const res = await fetch(
      `${h.base}/api/merge?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
    );
    await res.text();
    expect(res.status).toBe(405);
    expect(h.calls.mergeTrigger).toEqual([]);
  });

  it("refuses a cross-origin write via Sec-Fetch-Site", async () => {
    const h = await start({ rows: { "run-1": row({ prNumber: 7 }) } });
    const res = await fetch(
      `${h.base}/api/merge?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
      { method: "POST", headers: { "sec-fetch-site": "cross-site" } },
    );
    expect(res.status).toBe(403);
    expect(h.calls.mergeTrigger).toEqual([]);
  });

  it("refuses a form-content-type write (a form can send it without a preflight)", async () => {
    const h = await start({ rows: { "run-1": row({ prNumber: 7 }) } });
    const res = await fetch(
      `${h.base}/api/merge?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "",
      },
    );
    expect(res.status).toBe(403);
    expect(h.calls.mergeTrigger).toEqual([]);
  });

  it("answers 400 when path is missing", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/api/merge?run=run-1`, { method: "POST" });
    expect(res.status).toBe(400);
    expect(h.calls.mergeTrigger).toEqual([]);
  });

  it("answers 400 when run is missing", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/api/merge?path=${encodeURIComponent(ENTRY_ONE.path)}`, {
      method: "POST",
    });
    expect(res.status).toBe(400);
    expect(h.calls.mergeTrigger).toEqual([]);
  });

  it("answers 404 for an unregistered ghostrail path", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/api/merge?path=%2Fnope&run=run-1`, { method: "POST" });
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: "no registered ghostrail at that path" });
    expect(h.calls.mergeTrigger).toEqual([]);
  });

  it("answers 404 'not found' for an unknown run", async () => {
    const h = await start({ rows: {} });
    const res = await fetch(
      `${h.base}/api/merge?path=${encodeURIComponent(ENTRY_ONE.path)}&run=nope`,
      { method: "POST" },
    );
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: "not found" });
    expect(h.calls.mergeTrigger).toEqual([]);
  });

  it("answers 404 'no pull request for this run' when the row has no prNumber", async () => {
    const h = await start({ rows: { "run-1": row({ state: "done" }) } });
    const res = await fetch(
      `${h.base}/api/merge?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
      { method: "POST" },
    );
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: "no pull request for this run" });
    expect(h.calls.mergeTrigger).toEqual([]);
  });

  it("answers 503 when no mergeTrigger dep is configured", async () => {
    const h = await start({ mergeTrigger: null, rows: { "run-1": row({ prNumber: 7 }) } });
    const res = await fetch(
      `${h.base}/api/merge?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
      { method: "POST" },
    );
    expect(res.status).toBe(503);
    expect(typeof (await json(res)).error).toBe("string");
  });

  it("answers 502 with the error when the dep rejects, never a 500", async () => {
    const h = await start({
      rows: { "run-1": row({ prNumber: 7 }) },
      mergeTrigger: async () => {
        throw new Error("gh exploded");
      },
    });
    const res = await fetch(
      `${h.base}/api/merge?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
      { method: "POST" },
    );
    expect(res.status).toBe(502);
    const body = await json(res);
    expect(body.posted).toBe(false);
    expect(body.error).toContain("gh exploded");
  });

  it("answers 200 { posted: true } and calls mergeTrigger with the entry and PR number", async () => {
    const h = await start({ rows: { "run-1": row({ prNumber: 42 }) } });
    const res = await fetch(
      `${h.base}/api/merge?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
      { method: "POST" },
    );
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ posted: true });
    expect(h.calls.mergeTrigger).toHaveLength(1);
    expect(h.calls.mergeTrigger[0]?.prNumber).toBe(42);
    expect(h.calls.mergeTrigger[0]?.entry).toMatchObject({ path: ENTRY_ONE.path });
  });

  it("never writes the registry", async () => {
    const h = await start({ rows: { "run-1": row({ prNumber: 42 }) } });
    for (const url of [
      `${h.base}/api/merge?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
      `${h.base}/api/merge?path=%2Fnope&run=run-1`,
    ]) {
      await (await fetch(url, { method: "POST" })).text();
    }
    expect(h.calls.writeRegistry).toBe(0);
  });

  it("requires the configured token", async () => {
    const h = await start({
      options: { token: "s3cret" },
      rows: { "run-1": row({ prNumber: 42 }) },
    });
    const res = await fetch(
      `${h.base}/api/merge?path=${encodeURIComponent(ENTRY_ONE.path)}&run=run-1`,
      { method: "POST" },
    );
    await res.text();
    expect(res.status).toBe(401);
    expect(h.calls.mergeTrigger).toEqual([]);
  });
});
