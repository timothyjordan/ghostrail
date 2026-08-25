import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseDashboardRoute, parseLogLimit } from "../../src/dashboard/routes.js";
import { createDashboardServer } from "../../src/dashboard/server.js";
import { markTickStarted, writeNextTickAt } from "../../src/loop/next-tick.js";
import { appendLog } from "../../src/loop/tick-log.js";

/**
 * Oracle: specs/dashboard-log.spec.md.
 *
 * Covers `GET /api/log?path=<path>&limit=<n>`:
 *   - `{ nextTickAt?, tickStartedAt?, lines, total }`, read via the same `deps.stateDir` the
 *     other detail routes already resolve.
 *   - `limit` absent/malformed means `0`; a supplied value is clamped to 2000.
 *   - 405 wrong method, 400 missing/empty path, 404 unregistered ghostrail,
 *     behind the same token check every other route has.
 */

type Deps = Parameters<typeof createDashboardServer>[0];

interface Entry {
  name: string;
  repo?: string;
  path: string;
  added: string;
  watch: boolean;
}

const open: Server[] = [];
const tmpDirs: string[] = [];

afterEach(async () => {
  while (open.length > 0) {
    const server = open.pop() as Server & { closeAllConnections?: () => void };
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

async function tmpDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ghostrail-log-route-"));
  tmpDirs.push(dir);
  return dir;
}

interface Fixture {
  entries: Entry[];
  dirs: Map<string, string>;
  options?: NonNullable<Parameters<typeof createDashboardServer>[1]>;
}

async function start(fixture: Fixture): Promise<{ base: string; stateDirCalls: string[] }> {
  const stateDirCalls: string[] = [];
  const deps: Record<string, unknown> = {
    async readRegistry() {
      return fixture.entries;
    },
    async writeRegistry() {},
    async health() {
      return "ok";
    },
    async states() {
      return new Map<string, string>();
    },
    async stateDir(entry: Entry) {
      stateDirCalls.push(entry.path);
      const dir = fixture.dirs.get(entry.path);
      if (dir === undefined) throw new Error(`no dir fixture for ${entry.path}`);
      return dir;
    },
  };

  const server = createDashboardServer(deps as unknown as Deps, fixture.options);
  open.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${address.port}`, stateDirCalls };
}

async function json(res: Response): Promise<Record<string, unknown>> {
  return JSON.parse(await res.text()) as Record<string, unknown>;
}

describe("parseDashboardRoute: /api/log", () => {
  it("maps /api/log to { kind: 'log' }", () => {
    expect(parseDashboardRoute("/api/log")).toEqual({ kind: "log" });
  });
});

describe("parseLogLimit", () => {
  it("is 0 when limit is absent", () => {
    expect(parseLogLimit(new URLSearchParams())).toBe(0);
  });

  it.each(["", "abc", "-1", "1.5", "NaN", "Infinity"])("is 0 for a malformed limit %o", (raw) => {
    expect(parseLogLimit(new URLSearchParams({ limit: raw }))).toBe(0);
  });

  it("passes through a valid small limit", () => {
    expect(parseLogLimit(new URLSearchParams({ limit: "100" }))).toBe(100);
  });

  it("clamps a limit above the max", () => {
    expect(parseLogLimit(new URLSearchParams({ limit: "999999" }))).toBe(2000);
  });

  it("allows 0 explicitly", () => {
    expect(parseLogLimit(new URLSearchParams({ limit: "0" }))).toBe(0);
  });
});

describe("createDashboardServer: GET /api/log", () => {
  let entryOne: Entry;
  let dirOne: string;

  beforeEach(async () => {
    dirOne = await tmpDir();
    entryOne = { name: "one", path: "/repos/one", added: "2026-01-01", watch: true };
  });

  it("returns nextTickAt, lines, and total for a registered ghostrail", async () => {
    await writeNextTickAt(dirOne, 1_800_000_000_000);
    await appendLog(dirOne, "first", 1);
    await appendLog(dirOne, "second", 2);
    await appendLog(dirOne, "third", 3);

    const dirs = new Map([[entryOne.path, dirOne]]);
    const h = await start({ entries: [entryOne], dirs });
    const res = await fetch(`${h.base}/api/log?path=${encodeURIComponent(entryOne.path)}&limit=2`);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.nextTickAt).toBe(1_800_000_000_000);
    expect(body.total).toBe(3);
    expect(body.lines).toHaveLength(2);
    expect((body.lines as string[])[1]).toContain("third");
  });

  it("a collapsed request (limit 0) still reports nextTickAt and total, but no lines", async () => {
    await writeNextTickAt(dirOne, 1_800_000_000_000);
    await appendLog(dirOne, "hello", 1);
    const dirs = new Map([[entryOne.path, dirOne]]);
    const h = await start({ entries: [entryOne], dirs });
    const res = await fetch(`${h.base}/api/log?path=${encodeURIComponent(entryOne.path)}`);
    const body = await json(res);
    expect(body.nextTickAt).toBe(1_800_000_000_000);
    expect(body.total).toBe(1);
    expect(body.lines).toEqual([]);
  });

  it("omits nextTickAt when the ghostrail has never ticked under watch", async () => {
    const dirs = new Map([[entryOne.path, dirOne]]);
    const h = await start({ entries: [entryOne], dirs });
    const res = await fetch(`${h.base}/api/log?path=${encodeURIComponent(entryOne.path)}`);
    const body = await json(res);
    expect(body.nextTickAt).toBeUndefined();
    expect(body.total).toBe(0);
    expect(body.lines).toEqual([]);
  });

  /**
   * TJ-1683. The route carries the in-flight marker through so the page can
   * say "ticking now" instead of a countdown that cannot advance.
   */
  it("reports tickStartedAt while a tick is running", async () => {
    await writeNextTickAt(dirOne, 1_800_000_000_000);
    await markTickStarted(dirOne, 1_800_000_123_000);
    const dirs = new Map([[entryOne.path, dirOne]]);
    const h = await start({ entries: [entryOne], dirs });
    const res = await fetch(`${h.base}/api/log?path=${encodeURIComponent(entryOne.path)}`);
    const body = await json(res);
    expect(body.tickStartedAt).toBe(1_800_000_123_000);
    // The marker never replaces the schedule; both are facts about the loop.
    expect(body.nextTickAt).toBe(1_800_000_000_000);
  });

  it("omits tickStartedAt once the tick that set it has finished", async () => {
    await markTickStarted(dirOne, 1_800_000_123_000);
    // Ending a tick and clearing the marker are one write, not two.
    await writeNextTickAt(dirOne, 1_800_000_300_000);
    const dirs = new Map([[entryOne.path, dirOne]]);
    const h = await start({ entries: [entryOne], dirs });
    const res = await fetch(`${h.base}/api/log?path=${encodeURIComponent(entryOne.path)}`);
    const body = await json(res);
    expect(body.tickStartedAt).toBeUndefined();
    expect(Object.hasOwn(body, "tickStartedAt")).toBe(false);
    expect(body.nextTickAt).toBe(1_800_000_300_000);
  });

  it("answers 400 when path is missing", async () => {
    const h = await start({ entries: [entryOne], dirs: new Map() });
    const res = await fetch(`${h.base}/api/log`);
    expect(res.status).toBe(400);
    expect(typeof (await json(res)).error).toBe("string");
  });

  it("answers 400 when path is present but empty", async () => {
    const h = await start({ entries: [entryOne], dirs: new Map() });
    const res = await fetch(`${h.base}/api/log?path=`);
    await res.text();
    expect(res.status).toBe(400);
  });

  it("answers 404 for an unregistered path", async () => {
    const h = await start({ entries: [entryOne], dirs: new Map() });
    const res = await fetch(`${h.base}/api/log?path=%2Fnot%2Fregistered`);
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: "no registered ghostrail at that path" });
  });

  it("refuses non-GET methods", async () => {
    const dirs = new Map([[entryOne.path, dirOne]]);
    const h = await start({ entries: [entryOne], dirs });
    const res = await fetch(`${h.base}/api/log?path=${encodeURIComponent(entryOne.path)}`, {
      method: "POST",
    });
    await res.text();
    expect(res.status).toBe(405);
  });

  it("requires the configured token like every other route", async () => {
    const dirs = new Map([[entryOne.path, dirOne]]);
    const h = await start({ entries: [entryOne], dirs, options: { token: "s3cret" } });
    const unauthed = await fetch(`${h.base}/api/log?path=${encodeURIComponent(entryOne.path)}`);
    await unauthed.text();
    expect(unauthed.status).toBe(401);
    const authed = await fetch(
      `${h.base}/api/log?path=${encodeURIComponent(entryOne.path)}&token=s3cret`,
    );
    await authed.text();
    expect(authed.status).toBe(200);
  });

  it("clamps a hostile limit to the max instead of reading everything", async () => {
    for (let i = 0; i < 10; i++) await appendLog(dirOne, `line-${i}`, i + 1);
    const dirs = new Map([[entryOne.path, dirOne]]);
    const h = await start({ entries: [entryOne], dirs });
    const res = await fetch(
      `${h.base}/api/log?path=${encodeURIComponent(entryOne.path)}&limit=999999999`,
    );
    const body = await json(res);
    expect(body.total).toBe(10);
    expect(body.lines).toHaveLength(10);
  });
});
