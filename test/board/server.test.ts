import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBoardServer } from "../../src/board/server.js";
import { fileControl } from "../../src/loop/control.js";
import { MemoryCiFixQueueStore } from "../../src/respond/index.js";
import { FileStore } from "../../src/store/file-store.js";

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return `http://127.0.0.1:${port}`;
}

describe("board server", () => {
  let dir: string;
  let store: FileStore;
  const servers: Server[] = [];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ghostrail-board-"));
    store = new FileStore(dir);
    await store.append({ type: "claimed", runId: "r1", ts: 1000, itemId: "TJ-1", title: "Bug" });
    await store.append({ type: "outcome", runId: "r1", ts: 1200, state: "done" });
  });

  afterEach(async () => {
    for (const server of servers.splice(0)) await new Promise((r) => server.close(r));
    await rm(dir, { recursive: true, force: true });
  });

  function start(options = {}): Promise<string> {
    // A real board is given one; the port exists so a store that is not a
    // directory can still be paused. Without it `/api/control` reports the
    // ghostrail running and refuses to change it, which is its own test below.
    const server = createBoardServer(store, { control: fileControl(dir), ...options });
    servers.push(server);
    return listen(server);
  }

  it("serves the page, runs, run detail, stats, artifacts, and 404s", async () => {
    const base = await start();
    const hash = await store.putArtifact("transcript");

    const page = await fetch(`${base}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");

    const runs = (await (await fetch(`${base}/api/runs`)).json()) as { runId: string }[];
    expect(runs.map((r) => r.runId)).toEqual(["r1"]);

    const detail = (await (await fetch(`${base}/api/runs/r1`)).json()) as {
      row: { state: string };
      events: unknown[];
    };
    expect(detail.row.state).toBe("done");
    expect(detail.events).toHaveLength(2);

    const stats = (await (await fetch(`${base}/api/stats`)).json()) as { total: number };
    expect(stats.total).toBe(1);

    const artifact = await fetch(`${base}/api/artifacts/${hash}`);
    expect(await artifact.text()).toBe("transcript");

    expect((await fetch(`${base}/api/runs/missing`)).status).toBe(404);
    expect((await fetch(`${base}/api/nope`)).status).toBe(404);
  });

  it("requires the token when one is configured", async () => {
    const base = await start({ token: "s3cr3t" });
    expect((await fetch(`${base}/api/runs`)).status).toBe(401);
    const ok = await fetch(`${base}/api/runs`, { headers: { "x-ghostrail-token": "s3cr3t" } });
    expect(ok.status).toBe(200);
    const viaQuery = await fetch(`${base}/api/runs?token=s3cr3t`);
    expect(viaQuery.status).toBe(200);
  });

  it("refuses to bind a non-loopback address without a token", () => {
    expect(() => createBoardServer(store, { bind: "0.0.0.0" })).toThrow(/token/);
  });

  it("reports pr-status unavailable when no gitHost is configured", async () => {
    await store.append({ type: "pr_opened", runId: "r1", ts: 1100, prNumber: 9, prUrl: "u" });
    const base = await start();
    const res = await fetch(`${base}/api/runs/r1/pr-status`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ available: false });
  });

  it("404s pr-status for a run with no PR", async () => {
    const base = await start();
    const res = await fetch(`${base}/api/runs/r1/pr-status`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "no pull request for this run" });
  });

  it("404s pr-status for an unknown run id", async () => {
    const base = await start();
    const res = await fetch(`${base}/api/runs/missing/pr-status`);
    expect(res.status).toBe(404);
  });

  it("returns the gitHost's status when one is configured", async () => {
    await store.append({ type: "pr_opened", runId: "r1", ts: 1100, prNumber: 9, prUrl: "u" });
    const gitHost = {
      getPrStatus: async (prNumber: number) => ({
        state: "merged" as const,
        mergedAt: "2026-01-01T00:00:00Z",
        url: `https://github.com/o/r/pull/${prNumber}`,
        checks: [{ name: "build", status: "completed", conclusion: "success" }],
      }),
    };
    const base = await start({ gitHost });
    const res = await fetch(`${base}/api/runs/r1/pr-status`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      available: true,
      state: "merged",
      mergedAt: "2026-01-01T00:00:00Z",
      url: "https://github.com/o/r/pull/9",
      checks: [{ name: "build", status: "completed", conclusion: "success" }],
    });
  });

  it("reports unavailable with the error message when the gitHost call rejects", async () => {
    await store.append({ type: "pr_opened", runId: "r1", ts: 1100, prNumber: 9, prUrl: "u" });
    const gitHost = {
      getPrStatus: async () => {
        throw new Error("gh: command not found");
      },
    };
    const base = await start({ gitHost });
    const res = await fetch(`${base}/api/runs/r1/pr-status`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ available: false, error: "gh: command not found" });
  });

  it("requires the token on the pr-status route when one is configured", async () => {
    await store.append({ type: "pr_opened", runId: "r1", ts: 1100, prNumber: 9, prUrl: "u" });
    const base = await start({ token: "s3cr3t" });
    expect((await fetch(`${base}/api/runs/r1/pr-status`)).status).toBe(401);
  });

  it("503s queue-ci-fix when no ciFixQueue is configured", async () => {
    await store.append({ type: "pr_opened", runId: "r1", ts: 1100, prNumber: 9, prUrl: "u" });
    const base = await start();
    const res = await fetch(`${base}/api/runs/r1/queue-ci-fix`, { method: "POST" });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "this board cannot queue a CI fix" });
  });

  it("404s queue-ci-fix for a run with no PR", async () => {
    const base = await start({ ciFixQueue: new MemoryCiFixQueueStore() });
    const res = await fetch(`${base}/api/runs/r1/queue-ci-fix`, { method: "POST" });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "no pull request for this run" });
  });

  it("404s queue-ci-fix for an unknown run id", async () => {
    const base = await start({ ciFixQueue: new MemoryCiFixQueueStore() });
    const res = await fetch(`${base}/api/runs/missing/queue-ci-fix`, { method: "POST" });
    expect(res.status).toBe(404);
  });

  it("405s a GET on queue-ci-fix", async () => {
    await store.append({ type: "pr_opened", runId: "r1", ts: 1100, prNumber: 9, prUrl: "u" });
    const base = await start({ ciFixQueue: new MemoryCiFixQueueStore() });
    const res = await fetch(`${base}/api/runs/r1/queue-ci-fix`);
    expect(res.status).toBe(405);
  });

  it("queues a run's PR number and can be queried back through the store", async () => {
    await store.append({ type: "pr_opened", runId: "r1", ts: 1100, prNumber: 9, prUrl: "u" });
    const ciFixQueue = new MemoryCiFixQueueStore();
    const base = await start({ ciFixQueue });
    const res = await fetch(`${base}/api/runs/r1/queue-ci-fix`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ queued: true });
    expect(await ciFixQueue.has(9)).toBe(true);
  });

  it("requires the token on queue-ci-fix like every other route", async () => {
    await store.append({ type: "pr_opened", runId: "r1", ts: 1100, prNumber: 9, prUrl: "u" });
    const base = await start({ ciFixQueue: new MemoryCiFixQueueStore(), token: "s3cr3t" });
    expect((await fetch(`${base}/api/runs/r1/queue-ci-fix`, { method: "POST" })).status).toBe(401);
  });

  it("defaults /api/control to enabled and lets a POST toggle it", async () => {
    const base = await start();

    const initial = (await (await fetch(`${base}/api/control`)).json()) as { enabled: boolean };
    expect(initial).toEqual({ enabled: true });

    const off = await fetch(`${base}/api/control`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ enabled: false });

    const persisted = (await (await fetch(`${base}/api/control`)).json()) as { enabled: boolean };
    expect(persisted).toEqual({ enabled: false });

    const on = await fetch(`${base}/api/control`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    expect(await on.json()).toEqual({ enabled: true });
  });

  it("rejects a control POST with a non-boolean enabled and writes nothing", async () => {
    const base = await start();

    const res = await fetch(`${base}/api/control`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: "yes" }),
    });
    expect(res.status).toBe(400);

    const state = (await (await fetch(`${base}/api/control`)).json()) as { enabled: boolean };
    expect(state).toEqual({ enabled: true });
  });

  it("rejects a control POST with invalid JSON", async () => {
    const base = await start();
    const res = await fetch(`${base}/api/control`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "not json",
    });
    expect(res.status).toBe(400);
  });

  it("requires the token on /api/control like every other route", async () => {
    const base = await start({ token: "s3cr3t" });
    expect((await fetch(`${base}/api/control`)).status).toBe(401);
    const ok = await fetch(`${base}/api/control`, {
      headers: { "x-ghostrail-token": "s3cr3t" },
    });
    expect(ok.status).toBe(200);
  });
});

/**
 * The port TJ-1589 extracted exists so a store that is not a directory on this
 * machine can still back a board. A board with no way to reach the run flag
 * must say so rather than claim a pause it did not perform.
 */
describe("a board with no control port", () => {
  let dir: string;
  let store: FileStore;
  const servers: Server[] = [];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ghostrail-board-nc-"));
    store = new FileStore(dir);
  });

  afterEach(async () => {
    for (const server of servers.splice(0)) await new Promise((r) => server.close(r));
    await rm(dir, { recursive: true, force: true });
  });

  async function startBare(): Promise<string> {
    const server = createBoardServer(store, {});
    servers.push(server);
    return listen(server);
  }

  it("reports the ghostrail as running", async () => {
    const base = await startBare();
    const res = await fetch(`${base}/api/control`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ enabled: true });
  });

  it("refuses to change it, rather than pretending", async () => {
    const base = await startBare();
    const res = await fetch(`${base}/api/control`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    expect(res.status).toBe(503);
    // And still reports running afterwards: nothing was written anywhere.
    expect(await (await fetch(`${base}/api/control`)).json()).toEqual({ enabled: true });
  });
});
