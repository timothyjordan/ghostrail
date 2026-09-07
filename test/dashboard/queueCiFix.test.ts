import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseDashboardRoute } from "../../src/dashboard/routes.js";
import {
  type DashboardDeps,
  type DashboardOptions,
  createDashboardServer,
} from "../../src/dashboard/server.js";
import type { Ghostrail } from "../../src/global/registry.js";
import { MemoryCiFixQueueStore } from "../../src/respond/index.js";
import { FileStore } from "../../src/store/file-store.js";

describe("parseDashboardRoute", () => {
  it("maps '/api/queue-ci-fix' to the queueCiFix route", () => {
    expect(parseDashboardRoute("/api/queue-ci-fix")).toEqual({ kind: "queueCiFix" });
  });
});

/**
 * `POST /api/queue-ci-fix?path=&run=`, the dashboard's counterpart to the
 * board's `POST /api/runs/:id/queue-ci-fix` (TJ-1670).
 *
 * Claims come from `specs/ci-failure-status-and-fix.spec.md`: same
 * missing-parameter/unregistered-path/unknown-run/no-PR precedence
 * `/api/pr-status` already uses, refused by the same `isCrossOriginWrite`
 * guard `/api/watch` already applies to every write, and 503 rather than a
 * silent no-op when no queue dep is configured.
 */

const ENTRY: Ghostrail = { name: "one", path: "/repos/one", added: "2026-01-01", watch: true };

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return `http://127.0.0.1:${port}`;
}

describe("dashboard queue-ci-fix", () => {
  let dir: string;
  let store: FileStore;
  const servers: Server[] = [];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ghostrail-dash-cifix-"));
    store = new FileStore(dir);
    await store.append({ type: "claimed", runId: "r1", ts: 1000, itemId: "TJ-1", title: "Bug" });
    await store.append({ type: "outcome", runId: "r1", ts: 1200, state: "done" });
  });

  afterEach(async () => {
    for (const server of servers.splice(0)) await new Promise((r) => server.close(r));
    await rm(dir, { recursive: true, force: true });
  });

  function baseDeps(overrides: Partial<DashboardDeps> = {}): DashboardDeps {
    return {
      readRegistry: async () => [ENTRY],
      writeRegistry: async () => {},
      health: async () => "ok",
      states: async () => new Map(),
      stateDir: async () => dir,
      store: () => store,
      releaseEnabled: async () => false,
      ...overrides,
    };
  }

  function start(deps: DashboardDeps, options: DashboardOptions = {}): Promise<string> {
    const server = createDashboardServer(deps, options);
    servers.push(server);
    return listen(server);
  }

  it("400s when path or run is missing", async () => {
    const base = await start(baseDeps());
    expect((await fetch(`${base}/api/queue-ci-fix?run=r1`, { method: "POST" })).status).toBe(400);
    expect(
      (await fetch(`${base}/api/queue-ci-fix?path=%2Frepos%2Fone`, { method: "POST" })).status,
    ).toBe(400);
  });

  it("404s an unregistered path", async () => {
    const base = await start(baseDeps());
    const res = await fetch(`${base}/api/queue-ci-fix?path=%2Fnope&run=r1`, { method: "POST" });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "no registered ghostrail at that path" });
  });

  it("404s an unknown run id", async () => {
    const base = await start(baseDeps());
    const res = await fetch(`${base}/api/queue-ci-fix?path=%2Frepos%2Fone&run=missing`, {
      method: "POST",
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not found" });
  });

  it("404s a run with no PR", async () => {
    const base = await start(baseDeps());
    const res = await fetch(`${base}/api/queue-ci-fix?path=%2Frepos%2Fone&run=r1`, {
      method: "POST",
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "no pull request for this run" });
  });

  it("503s when no ciFixQueue dep is configured", async () => {
    await store.append({ type: "pr_opened", runId: "r1", ts: 1100, prNumber: 9, prUrl: "u" });
    const base = await start(baseDeps());
    const res = await fetch(`${base}/api/queue-ci-fix?path=%2Frepos%2Fone&run=r1`, {
      method: "POST",
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "this dashboard cannot queue a CI fix" });
  });

  it("queues the run's PR number through the entry-scoped queue", async () => {
    await store.append({ type: "pr_opened", runId: "r1", ts: 1100, prNumber: 9, prUrl: "u" });
    const queue = new MemoryCiFixQueueStore();
    const base = await start(baseDeps({ ciFixQueue: async () => queue }));
    const res = await fetch(`${base}/api/queue-ci-fix?path=%2Frepos%2Fone&run=r1`, {
      method: "POST",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ queued: true });
    expect(await queue.has(9)).toBe(true);
  });

  it("405s a GET", async () => {
    await store.append({ type: "pr_opened", runId: "r1", ts: 1100, prNumber: 9, prUrl: "u" });
    const base = await start(baseDeps({ ciFixQueue: async () => new MemoryCiFixQueueStore() }));
    const res = await fetch(`${base}/api/queue-ci-fix?path=%2Frepos%2Fone&run=r1`);
    expect(res.status).toBe(405);
  });

  it("refuses a cross-origin write", async () => {
    await store.append({ type: "pr_opened", runId: "r1", ts: 1100, prNumber: 9, prUrl: "u" });
    const base = await start(baseDeps({ ciFixQueue: async () => new MemoryCiFixQueueStore() }));
    const res = await fetch(`${base}/api/queue-ci-fix?path=%2Frepos%2Fone&run=r1`, {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect(res.status).toBe(403);
  });

  it("requires the token like every other route", async () => {
    await store.append({ type: "pr_opened", runId: "r1", ts: 1100, prNumber: 9, prUrl: "u" });
    const base = await start(baseDeps({ ciFixQueue: async () => new MemoryCiFixQueueStore() }), {
      token: "s3cr3t",
    });
    const res = await fetch(`${base}/api/queue-ci-fix?path=%2Frepos%2Fone&run=r1`, {
      method: "POST",
    });
    expect(res.status).toBe(401);
  });
});
