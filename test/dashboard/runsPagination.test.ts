import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_RUN_PAGE_SIZE, parseRunPageQuery } from "../../src/dashboard/routes.js";
import { createDashboardServer } from "../../src/dashboard/server.js";

/**
 * Oracle: specs/dashboard-run-pagination.spec.md.
 *
 * Covers what TJ-1697 adds to `GET /api/runs?path=<path>`:
 *
 *   - `parseRunPageQuery`: undefined when neither `page` nor `pageSize` is
 *     present (the review page's existing, unpaginated request); otherwise a
 *     defaulted, clamped `{ page, pageSize }`.
 *   - The route: a `total` field always present, a `runs` slice only when
 *     paging is requested, everything else (400/404/405, the token check)
 *     unchanged from `specs/dashboard-review-mode.spec.md`.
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

function row(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { schemaVersion: 1, gate: [], artifacts: [], events: 1, ...over };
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

interface Fixture {
  entries?: Entry[];
  rows?: Record<string, unknown>[];
  options?: Options;
}

async function start(fixture: Fixture = {}): Promise<{ base: string }> {
  const entries = fixture.entries ?? [ENTRY_ONE];
  const rows = fixture.rows ?? [];

  const deps: Record<string, unknown> = {
    async readRegistry() {
      return entries;
    },
    async writeRegistry() {},
    async health() {
      return "ok";
    },
    async releaseEnabled() {
      return false;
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
        return rows;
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

  const server = createDashboardServer(deps as unknown as Deps, fixture.options);
  open.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${address.port}` };
}

async function json(res: Response): Promise<Record<string, unknown>> {
  return JSON.parse(await res.text()) as Record<string, unknown>;
}

describe("parseRunPageQuery", () => {
  it("is undefined when neither page nor pageSize is present", () => {
    expect(parseRunPageQuery(new URLSearchParams())).toBeUndefined();
    expect(parseRunPageQuery(new URLSearchParams("path=/repos/one"))).toBeUndefined();
  });

  it("defaults page to 1 and pageSize to 5 when pageSize alone is given", () => {
    expect(parseRunPageQuery(new URLSearchParams("pageSize=10"))).toEqual({
      page: 1,
      pageSize: 10,
    });
  });

  it("defaults pageSize to 5 when page alone is given", () => {
    expect(parseRunPageQuery(new URLSearchParams("page=3"))).toEqual({ page: 3, pageSize: 5 });
  });

  it("passes through valid values", () => {
    expect(parseRunPageQuery(new URLSearchParams("page=2&pageSize=20"))).toEqual({
      page: 2,
      pageSize: 20,
    });
  });

  it.each(["", "abc", "0", "-1", "1.5", "NaN", "Infinity"])(
    "falls back to the default page for a malformed page %o",
    (raw) => {
      expect(parseRunPageQuery(new URLSearchParams({ page: raw, pageSize: "10" }))).toEqual({
        page: 1,
        pageSize: 10,
      });
    },
  );

  it.each(["", "abc", "0", "-1", "1.5"])(
    "falls back to the default pageSize for a malformed pageSize %o",
    (raw) => {
      expect(parseRunPageQuery(new URLSearchParams({ page: "2", pageSize: raw }))).toEqual({
        page: 2,
        pageSize: 5,
      });
    },
  );

  it("clamps a hostile pageSize to the max instead of an unbounded slice", () => {
    expect(parseRunPageQuery(new URLSearchParams("pageSize=999999999"))).toEqual({
      page: 1,
      pageSize: MAX_RUN_PAGE_SIZE,
    });
  });

  it("does not clamp page, since a page past the end is just an empty slice", () => {
    expect(parseRunPageQuery(new URLSearchParams("page=999999999"))).toEqual({
      page: 999_999_999,
      pageSize: 5,
    });
  });
});

describe("createDashboardServer: GET /api/runs pagination", () => {
  it("returns every run and a total, unsliced, when no paging params are given", async () => {
    const rows = Array.from({ length: 8 }, (_, i) => row({ runId: `run-${i}` }));
    const h = await start({ rows });
    const res = await fetch(`${h.base}/api/runs?path=${encodeURIComponent(ENTRY_ONE.path)}`);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.runs).toHaveLength(8);
    expect(body.total).toBe(8);
  });

  it("slices to the requested page and reports the true total", async () => {
    const rows = Array.from({ length: 8 }, (_, i) => row({ runId: `run-${i}` }));
    const h = await start({ rows });
    const res = await fetch(
      `${h.base}/api/runs?path=${encodeURIComponent(ENTRY_ONE.path)}&page=2&pageSize=3`,
    );
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.total).toBe(8);
    expect((body.runs as Array<Record<string, unknown>>).map((r) => r.runId)).toEqual([
      "run-3",
      "run-4",
      "run-5",
    ]);
  });

  it("returns an empty runs array, not an error, for a page past the end", async () => {
    const rows = [row({ runId: "run-0" })];
    const h = await start({ rows });
    const res = await fetch(
      `${h.base}/api/runs?path=${encodeURIComponent(ENTRY_ONE.path)}&page=5&pageSize=5`,
    );
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.runs).toEqual([]);
    expect(body.total).toBe(1);
  });

  it("still answers 400/404/405 exactly as the unpaginated route does", async () => {
    const h = await start();
    const missing = await fetch(`${h.base}/api/runs?page=1&pageSize=5`);
    expect(missing.status).toBe(400);

    const unregistered = await fetch(`${h.base}/api/runs?path=%2Fnot%2Fregistered&page=1`);
    expect(unregistered.status).toBe(404);

    const wrongMethod = await fetch(
      `${h.base}/api/runs?path=${encodeURIComponent(ENTRY_ONE.path)}&page=1`,
      { method: "POST" },
    );
    expect(wrongMethod.status).toBe(405);
  });

  it("requires the configured token, same as the unpaginated route", async () => {
    const h = await start({ options: { token: "s3cret" } });
    const res = await fetch(
      `${h.base}/api/runs?path=${encodeURIComponent(ENTRY_ONE.path)}&page=1&pageSize=5`,
    );
    await res.text();
    expect(res.status).toBe(401);
  });
});
