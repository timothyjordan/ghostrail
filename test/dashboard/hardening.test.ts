import { type Server, request as httpRequest } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createDashboardServer } from "../../src/dashboard/server.js";
import type { DashboardDeps, DashboardOptions } from "../../src/dashboard/server.js";
import type { Ghostrail } from "../../src/global/registry.js";
import { MemoryCiFixQueueStore } from "../../src/respond/index.js";

function rawRequest(
  port: number,
  options: { method?: string; path: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        method: options.method ?? "GET",
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

describe("dashboard HTTP hardening (TJ-2215)", () => {
  const servers: Server[] = [];

  afterEach(async () => {
    for (const s of servers.splice(0)) await new Promise((r) => s.close(r));
  });

  async function start(
    deps: DashboardDeps,
    options: DashboardOptions = {},
  ): Promise<{ port: number; base: string }> {
    const server = createDashboardServer(deps, options);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const port = typeof addr === "object" && addr !== null ? addr.port : 0;
    return { port, base: `http://127.0.0.1:${port}` };
  }

  function makeDeps(initial: Ghostrail[]): {
    deps: DashboardDeps;
    getEntries: () => Ghostrail[];
  } {
    let entries = initial.map((e) => ({ ...e }));
    const deps: DashboardDeps = {
      async readRegistry() {
        return entries.map((e) => ({ ...e }));
      },
      async writeRegistry(next) {
        entries = next.map((e) => ({ ...e }));
      },
      async health() {
        return "ok";
      },
      async releaseEnabled() {
        return false;
      },
      async states() {
        return new Map();
      },
      async stateDir() {
        return "/tmp/nonexistent";
      },
    };
    return { deps, getEntries: () => entries };
  }

  it("rejects non-loopback Host headers with 403 on a loopback dashboard server", async () => {
    const { deps } = makeDeps([]);
    const { port } = await start(deps, { bind: "127.0.0.1" });

    for (const badHost of ["evil.example", `evil.example:${port}`, "localhost.evil.example"]) {
      const res = await rawRequest(port, {
        path: "/api/ghostrails",
        headers: { host: badHost },
      });
      expect(res.status).toBe(403);
      expect(JSON.parse(res.body)).toEqual({ error: "forbidden host" });
    }

    for (const okHost of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) {
      const res = await rawRequest(port, {
        path: "/api/ghostrails",
        headers: { host: okHost },
      });
      expect(res.status).toBe(200);
    }
  });

  it("allows custom Host headers on a non-loopback dashboard server when token is valid", async () => {
    const { deps } = makeDeps([]);
    const { port } = await start(deps, { bind: "0.0.0.0", token: "s3cr3t" });

    const res = await rawRequest(port, {
      path: "/api/ghostrails",
      headers: { host: "dashboard.internal:5051", "x-ghostrail-token": "s3cr3t" },
    });
    expect(res.status).toBe(200);
  });

  it("rejects POST /api/watch bodies larger than 64 KB with 413", async () => {
    const { deps } = makeDeps([
      { name: "alpha", path: "/repos/alpha", watch: false, added: "2026-01-01" },
    ]);
    const { base } = await start(deps);

    const oversized = JSON.stringify({
      path: "/repos/alpha",
      watch: true,
      padding: "x".repeat(65 * 1024),
    });
    const res = await fetch(`${base}/api/watch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: oversized,
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "request body too large" });
  });

  it("serializes concurrent POST /api/watch updates so neither overwrites the other", async () => {
    let entries: Ghostrail[] = [
      { name: "alpha", path: "/repos/alpha", watch: false, added: "2026-01-01" },
      { name: "beta", path: "/repos/beta", watch: false, added: "2026-01-01" },
    ];
    let writeCalls = 0;
    let releaseFirstWrite: (() => void) | undefined;
    const firstWriteStarted = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve;
    });
    let allowFirstWriteFinish: (() => void) | undefined;
    const firstWriteGate = new Promise<void>((resolve) => {
      allowFirstWriteFinish = resolve;
    });

    const deps: DashboardDeps = {
      async readRegistry() {
        return entries.map((e) => ({ ...e }));
      },
      async writeRegistry(next) {
        writeCalls += 1;
        if (writeCalls === 1) {
          releaseFirstWrite?.();
          await firstWriteGate;
        }
        entries = next.map((e) => ({ ...e }));
      },
      async health() {
        return "ok";
      },
      async releaseEnabled() {
        return false;
      },
      async states() {
        return new Map();
      },
      async stateDir() {
        return "/tmp/nonexistent";
      },
    };

    const { base } = await start(deps);

    const reqA = fetch(`${base}/api/watch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "/repos/alpha", watch: true }),
    });
    await firstWriteStarted;

    const reqB = fetch(`${base}/api/watch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "/repos/beta", watch: true }),
    });

    // Give reqB a tick to reach the queue before letting reqA finish writing.
    await new Promise((r) => setTimeout(r, 20));
    allowFirstWriteFinish?.();

    const [resA, resB] = await Promise.all([reqA, reqB]);
    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);

    // Both toggles must be preserved in the final registry.
    expect(entries.find((e) => e.path === "/repos/alpha")?.watch).toBe(true);
    expect(entries.find((e) => e.path === "/repos/beta")?.watch).toBe(true);
  });

  function makeWritableDeps() {
    let entries: Ghostrail[] = [
      { name: "alpha", path: "/repos/alpha", watch: false, added: "2026-01-01" },
    ];
    const ciFixQueue = new MemoryCiFixQueueStore();
    const mergeCalls: number[] = [];
    const releaseCalls: string[] = [];

    const deps: DashboardDeps = {
      async readRegistry() {
        return entries.map((e) => ({ ...e }));
      },
      async writeRegistry(next) {
        entries = next.map((e) => ({ ...e }));
      },
      async health() {
        return "ok";
      },
      async releaseEnabled() {
        return true;
      },
      async states() {
        return new Map();
      },
      async stateDir() {
        return "/tmp/nonexistent";
      },
      store() {
        return {
          async emit() {},
          async append() {},
          async listRuns() {
            return [];
          },
          async getRun(id: string) {
            return id === "r1"
              ? {
                  schemaVersion: 1,
                  runId: "r1",
                  itemId: "TJ-1",
                  title: "Fix",
                  prNumber: 42,
                  state: "done" as const,
                  gate: [],
                  artifacts: [],
                  events: 1,
                }
              : undefined;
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
      async ciFixQueue() {
        return ciFixQueue;
      },
      async mergeTrigger(_entry, prNumber) {
        mergeCalls.push(prNumber);
      },
      async releaseTrigger(entry) {
        releaseCalls.push(entry.path);
        return { runId: "rel-1" };
      },
    };

    return { deps, getEntries: () => entries, ciFixQueue, mergeCalls, releaseCalls };
  }

  it("refuses all 4 dashboard POST write routes with 403 off loopback under --no-token while keeping GET routes working", async () => {
    const { deps, getEntries, ciFixQueue, mergeCalls, releaseCalls } = makeWritableDeps();
    const { base } = await start(deps, { bind: "0.0.0.0", allowNoToken: true });

    expect((await fetch(`${base}/`)).status).toBe(200);
    expect((await fetch(`${base}/review`)).status).toBe(200);
    expect((await fetch(`${base}/api/ghostrails`)).status).toBe(200);

    const expectedError = {
      error: "write routes require a token when serving off loopback without authentication",
    };

    const watchRes = await fetch(`${base}/api/watch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "/repos/alpha", watch: true }),
    });
    expect(watchRes.status).toBe(403);
    expect(await watchRes.json()).toEqual(expectedError);

    const queueRes = await fetch(`${base}/api/queue-ci-fix?path=%2Frepos%2Falpha&run=r1`, {
      method: "POST",
      headers: { "content-type": "application/json" },
    });
    expect(queueRes.status).toBe(403);
    expect(await queueRes.json()).toEqual(expectedError);

    const mergeRes = await fetch(`${base}/api/merge?path=%2Frepos%2Falpha&run=r1`, {
      method: "POST",
      headers: { "content-type": "application/json" },
    });
    expect(mergeRes.status).toBe(403);
    expect(await mergeRes.json()).toEqual(expectedError);

    const releaseRes = await fetch(`${base}/api/release?path=%2Frepos%2Falpha`, {
      method: "POST",
      headers: { "content-type": "application/json" },
    });
    expect(releaseRes.status).toBe(403);
    expect(await releaseRes.json()).toEqual(expectedError);

    expect(getEntries()[0]?.watch).toBe(false);
    expect(await ciFixQueue.has(42)).toBe(false);
    expect(mergeCalls).toEqual([]);
    expect(releaseCalls).toEqual([]);
  });

  it("allows all 4 dashboard POST write routes off loopback when a valid token is presented", async () => {
    const { deps, getEntries, ciFixQueue, mergeCalls, releaseCalls } = makeWritableDeps();
    const { base } = await start(deps, { bind: "0.0.0.0", token: "secret" });
    const headers = {
      "content-type": "application/json",
      "x-ghostrail-token": "secret",
    };

    const watchRes = await fetch(`${base}/api/watch`, {
      method: "POST",
      headers,
      body: JSON.stringify({ path: "/repos/alpha", watch: true }),
    });
    expect(watchRes.status).toBe(200);
    expect(getEntries()[0]?.watch).toBe(true);

    const queueRes = await fetch(`${base}/api/queue-ci-fix?path=%2Frepos%2Falpha&run=r1`, {
      method: "POST",
      headers,
    });
    expect(queueRes.status).toBe(200);
    expect(await ciFixQueue.has(42)).toBe(true);

    const mergeRes = await fetch(`${base}/api/merge?path=%2Frepos%2Falpha&run=r1`, {
      method: "POST",
      headers,
    });
    expect(mergeRes.status).toBe(200);
    expect(mergeCalls).toEqual([42]);

    const releaseRes = await fetch(`${base}/api/release?path=%2Frepos%2Falpha`, {
      method: "POST",
      headers,
    });
    expect(releaseRes.status).toBe(200);
    expect(releaseCalls).toEqual(["/repos/alpha"]);
  });
});
