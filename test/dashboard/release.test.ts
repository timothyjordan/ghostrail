import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createDashboardServer } from "../../src/dashboard/server.js";

/**
 * Oracle: specs/release-pass.spec.md, "The dashboard release button".
 *
 * Covers `POST /api/release?path=<path>` and the `releaseEnabled` field
 * `GET /api/ghostrails` carries, in the precedence order the spec lists: 405
 * wrong method, 403 cross-origin, 400 missing path, 404 unregistered
 * ghostrail, 404 release not configured, 503 no dep configured, 502 when the
 * dep rejects, 200 `{ queued: true, runId }` otherwise.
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

const ENTRY: Entry = {
  name: "one",
  repo: "github.com/acme/one",
  path: "/repos/one",
  added: "2026-01-01",
  watch: true,
};

interface Calls {
  releaseTrigger: unknown[];
}

interface Harness {
  base: string;
  calls: Calls;
}

interface Fixture {
  entries?: Entry[];
  releaseEnabled?: boolean;
  releaseTrigger?: ((entry: unknown) => Promise<{ runId: string }>) | null;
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
  const calls: Calls = { releaseTrigger: [] };
  const entries = fixture.entries ?? [ENTRY];

  const deps: Record<string, unknown> = {
    async readRegistry() {
      return entries;
    },
    async writeRegistry() {},
    async health() {
      return "ok";
    },
    async releaseEnabled() {
      return fixture.releaseEnabled ?? true;
    },
    async states() {
      return new Map<string, string>();
    },
    store: () => ({
      async emit() {},
      async append() {},
      async getRun() {
        return undefined;
      },
      async listRuns() {
        return [];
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
    }),
  };

  if (fixture.releaseTrigger !== null) {
    const impl = fixture.releaseTrigger ?? (async () => ({ runId: "run-123" }));
    deps.releaseTrigger = async (entry: unknown) => {
      calls.releaseTrigger.push(entry);
      return impl(entry);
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

describe("createDashboardServer: GET /api/ghostrails releaseEnabled", () => {
  it("carries releaseEnabled true for a ghostrail with [release] configured", async () => {
    const h = await start({ releaseEnabled: true });
    const res = await fetch(`${h.base}/api/ghostrails`);
    const body = await json(res);
    const ghostrails = body.ghostrails as Array<Record<string, unknown>>;
    expect(ghostrails[0]?.releaseEnabled).toBe(true);
  });

  it("carries releaseEnabled false for a ghostrail without [release]", async () => {
    const h = await start({ releaseEnabled: false });
    const res = await fetch(`${h.base}/api/ghostrails`);
    const body = await json(res);
    const ghostrails = body.ghostrails as Array<Record<string, unknown>>;
    expect(ghostrails[0]?.releaseEnabled).toBe(false);
  });
});

describe("createDashboardServer: POST /api/release", () => {
  it("refuses non-POST methods without triggering a release", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/api/release?path=${encodeURIComponent(ENTRY.path)}`);
    await res.text();
    expect(res.status).toBe(405);
    expect(h.calls.releaseTrigger).toEqual([]);
  });

  it("refuses a cross-origin write via Sec-Fetch-Site", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/api/release?path=${encodeURIComponent(ENTRY.path)}`, {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect(res.status).toBe(403);
    expect(h.calls.releaseTrigger).toEqual([]);
  });

  it("answers 400 when path is missing", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/api/release`, { method: "POST" });
    expect(res.status).toBe(400);
    expect(h.calls.releaseTrigger).toEqual([]);
  });

  it("answers 404 for an unregistered ghostrail path", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/api/release?path=%2Fnope`, { method: "POST" });
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: "no registered ghostrail at that path" });
    expect(h.calls.releaseTrigger).toEqual([]);
  });

  it("answers 404 when [release] is not configured for that ghostrail", async () => {
    const h = await start({ releaseEnabled: false });
    const res = await fetch(`${h.base}/api/release?path=${encodeURIComponent(ENTRY.path)}`, {
      method: "POST",
    });
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({
      error: "no [release] section configured for this ghostrail",
    });
    expect(h.calls.releaseTrigger).toEqual([]);
  });

  it("answers 503 when no releaseTrigger dep is configured", async () => {
    const h = await start({ releaseTrigger: null });
    const res = await fetch(`${h.base}/api/release?path=${encodeURIComponent(ENTRY.path)}`, {
      method: "POST",
    });
    expect(res.status).toBe(503);
    expect(typeof (await json(res)).error).toBe("string");
  });

  it("answers 502 with the error when the dep rejects, never a 500", async () => {
    const h = await start({
      releaseTrigger: async () => {
        throw new Error("disk full");
      },
    });
    const res = await fetch(`${h.base}/api/release?path=${encodeURIComponent(ENTRY.path)}`, {
      method: "POST",
    });
    expect(res.status).toBe(502);
    const body = await json(res);
    expect(body.queued).toBe(false);
    expect(body.error).toContain("disk full");
  });

  it("answers 200 { queued: true, runId } and calls releaseTrigger with the entry", async () => {
    const h = await start();
    const res = await fetch(`${h.base}/api/release?path=${encodeURIComponent(ENTRY.path)}`, {
      method: "POST",
    });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ queued: true, runId: "run-123" });
    expect(h.calls.releaseTrigger).toHaveLength(1);
    expect(h.calls.releaseTrigger[0]).toMatchObject({ path: ENTRY.path });
  });

  it("requires the configured token", async () => {
    const h = await start({ options: { token: "s3cret" } });
    const res = await fetch(`${h.base}/api/release?path=${encodeURIComponent(ENTRY.path)}`, {
      method: "POST",
    });
    await res.text();
    expect(res.status).toBe(401);
    expect(h.calls.releaseTrigger).toEqual([]);
  });
});
