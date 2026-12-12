import { mkdtemp, rm } from "node:fs/promises";
import { type Server, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PAGE_HTML } from "../../src/board/page.js";
import { createBoardServer, isLoopbackHost, parseRoute } from "../../src/board/server.js";
import { fileControl } from "../../src/loop/control.js";
import { MemoryCiFixQueueStore } from "../../src/respond/index.js";
import { FileStore } from "../../src/store/file-store.js";

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return `http://127.0.0.1:${port}`;
}

function rawRequest(
  port: number,
  options: { method?: string; path: string; headers?: Record<string, string> },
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
    req.end();
  });
}

function loadBoardHelpers(): {
  esc: (s: unknown) => string;
  errLine: (r: { error?: string }) => string;
  safeHref: (u: unknown) => string;
  rowHtml: (r: Record<string, unknown>) => string;
  detailBodyHtml: (r: Record<string, unknown>) => string;
  checkLineHtml: (c: Record<string, unknown>) => string;
} {
  const script = /<script>([\s\S]*?)<\/script>/.exec(PAGE_HTML)?.[1];
  if (script === undefined) throw new Error("the page has no script block");

  const stubEl = () => ({ innerHTML: "", addEventListener: () => {}, checked: false });
  const ctx = vm.createContext({
    URL,
    document: { getElementById: () => stubEl(), querySelector: () => null },
    fetch: async () => ({ ok: true, json: async () => [] }),
    setInterval: () => {},
  });
  vm.runInContext(script, ctx);
  return {
    esc: vm.runInContext("esc", ctx) as (s: unknown) => string,
    errLine: vm.runInContext("errLine", ctx) as (r: { error?: string }) => string,
    safeHref: vm.runInContext("safeHref", ctx) as (u: unknown) => string,
    rowHtml: vm.runInContext("rowHtml", ctx) as (r: Record<string, unknown>) => string,
    detailBodyHtml: vm.runInContext("detailBodyHtml", ctx) as (
      r: Record<string, unknown>,
    ) => string,
    checkLineHtml: vm.runInContext("checkLineHtml", ctx) as (c: Record<string, unknown>) => string,
  };
}

describe("board security controls", () => {
  describe("PAGE_HTML single-quote escaping", () => {
    it("escapes single quotes to &#39; in esc() and keeps errLine inside title='...'", () => {
      const { esc, errLine } = loadBoardHelpers();
      expect(esc("a'b")).toBe("a&#39;b");

      const html = errLine({ error: "fail' data-x='1" });
      expect(html).toContain("title='fail&#39; data-x=&#39;1'");
      expect(html).not.toContain("title='fail' data-x='1'");
    });
  });

  describe("HTTP security headers and CSRF protection", () => {
    let dir: string;
    let store: FileStore;
    const servers: Server[] = [];

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "ghostrail-board-sec-"));
      store = new FileStore(dir);
      await store.append({ type: "claimed", runId: "r1", ts: 1000, itemId: "TJ-1", title: "Bug" });
      await store.append({ type: "pr_opened", runId: "r1", ts: 1100, prNumber: 9, prUrl: "u" });
      await store.append({ type: "outcome", runId: "r1", ts: 1200, state: "done" });
    });

    afterEach(async () => {
      for (const server of servers.splice(0)) await new Promise((r) => server.close(r));
      await rm(dir, { recursive: true, force: true });
    });

    async function start(ciFixQueue = new MemoryCiFixQueueStore()) {
      const control = fileControl(dir);
      const server = createBoardServer(store, { control, ciFixQueue });
      servers.push(server);
      const base = await listen(server);
      return { base, control, ciFixQueue };
    }

    it("sends X-Frame-Options: DENY and CSP frame-ancestors 'none' on GET /", async () => {
      const { base } = await start();
      const res = await fetch(`${base}/`);
      expect(res.status).toBe(200);
      expect(res.headers.get("x-frame-options")).toBe("DENY");
      expect(res.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    });

    it("rejects cross-site, form text/plain, and cross-origin Origin POSTs to /api/control", async () => {
      const { base, control } = await start();

      const crossSite = await fetch(`${base}/api/control`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "sec-fetch-site": "cross-site",
        },
        body: JSON.stringify({ enabled: false }),
      });
      expect(crossSite.status).toBe(403);

      const formPlain = await fetch(`${base}/api/control`, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify({ enabled: false }),
      });
      expect(formPlain.status).toBe(403);

      const crossOrigin = await fetch(`${base}/api/control`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.example",
        },
        body: JSON.stringify({ enabled: false }),
      });
      expect(crossOrigin.status).toBe(403);

      expect(await control.read()).toEqual({ enabled: true });
    });

    it("rejects cross-site, form text/plain, and cross-origin Origin POSTs to /api/runs/:id/queue-ci-fix", async () => {
      const { base, ciFixQueue } = await start();

      const crossSite = await fetch(`${base}/api/runs/r1/queue-ci-fix`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "sec-fetch-site": "cross-site",
        },
      });
      expect(crossSite.status).toBe(403);

      const formPlain = await fetch(`${base}/api/runs/r1/queue-ci-fix`, {
        method: "POST",
        headers: { "content-type": "text/plain" },
      });
      expect(formPlain.status).toBe(403);

      const crossOrigin = await fetch(`${base}/api/runs/r1/queue-ci-fix`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.example",
        },
      });
      expect(crossOrigin.status).toBe(403);

      expect(await ciFixQueue.has(9)).toBe(false);
    });

    it("rejects non-loopback Host headers with 403 on a loopback board server", async () => {
      const server = createBoardServer(store, { bind: "127.0.0.1" });
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const addr = server.address();
      const port = typeof addr === "object" && addr !== null ? addr.port : 0;

      for (const badHost of ["evil.example", `evil.example:${port}`, "localhost.evil.example"]) {
        const res = await rawRequest(port, {
          path: "/api/runs",
          headers: { host: badHost },
        });
        expect(res.status).toBe(403);
        expect(JSON.parse(res.body)).toEqual({ error: "forbidden host" });
      }

      for (const okHost of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) {
        const res = await rawRequest(port, {
          path: "/api/runs",
          headers: { host: okHost },
        });
        expect(res.status).toBe(200);
      }
    });

    it("allows custom Host headers on a non-loopback board server when token is valid", async () => {
      const server = createBoardServer(store, { bind: "0.0.0.0", token: "s3cr3t" });
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const addr = server.address();
      const port = typeof addr === "object" && addr !== null ? addr.port : 0;

      const res = await rawRequest(port, {
        path: "/api/runs",
        headers: { host: "board.internal:5050", "x-ghostrail-token": "s3cr3t" },
      });
      expect(res.status).toBe(200);
    });

    it("returns 400 for malformed percent-encoding instead of throwing 500", async () => {
      const { base } = await start();
      expect(parseRoute("/api/runs/%E0%A4%A")).toEqual({ kind: "badrequest" });
      expect(parseRoute("/api/artifacts/%ZZ")).toEqual({ kind: "badrequest" });

      const runRes = await fetch(`${base}/api/runs/%E0%A4%A`);
      expect(runRes.status).toBe(400);

      const artifactRes = await fetch(`${base}/api/artifacts/%ZZ`);
      expect(artifactRes.status).toBe(400);
    });

    it("refuses board write routes with 403 off loopback under --no-token while keeping GET routes working", async () => {
      const control = fileControl(dir);
      const ciFixQueue = new MemoryCiFixQueueStore();
      const server = createBoardServer(store, {
        bind: "0.0.0.0",
        allowNoToken: true,
        control,
        ciFixQueue,
      });
      servers.push(server);
      const base = await listen(server);

      expect((await fetch(`${base}/`)).status).toBe(200);
      expect((await fetch(`${base}/api/runs`)).status).toBe(200);
      expect((await fetch(`${base}/api/control`)).status).toBe(200);

      const controlPost = await fetch(`${base}/api/control`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });
      expect(controlPost.status).toBe(403);
      expect(await controlPost.json()).toEqual({
        error: "write routes require a token when serving off loopback without authentication",
      });
      expect(await control.read()).toEqual({ enabled: true });

      const queuePost = await fetch(`${base}/api/runs/r1/queue-ci-fix`, {
        method: "POST",
        headers: { "content-type": "application/json" },
      });
      expect(queuePost.status).toBe(403);
      expect(await queuePost.json()).toEqual({
        error: "write routes require a token when serving off loopback without authentication",
      });
      expect(await ciFixQueue.has(9)).toBe(false);
    });

    it("allows board write routes off loopback when a valid token is presented", async () => {
      const control = fileControl(dir);
      const ciFixQueue = new MemoryCiFixQueueStore();
      const server = createBoardServer(store, {
        bind: "0.0.0.0",
        token: "secret",
        control,
        ciFixQueue,
      });
      servers.push(server);
      const base = await listen(server);

      const controlPost = await fetch(`${base}/api/control`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-ghostrail-token": "secret",
        },
        body: JSON.stringify({ enabled: false }),
      });
      expect(controlPost.status).toBe(200);
      expect(await control.read()).toEqual({ enabled: false });

      const queuePost = await fetch(`${base}/api/runs/r1/queue-ci-fix`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-ghostrail-token": "secret",
        },
      });
      expect(queuePost.status).toBe(200);
      expect(await ciFixQueue.has(9)).toBe(true);
    });
  });

  describe("isLoopbackHost", () => {
    it("accepts loopback hosts with optional ports and rejects everything else", () => {
      for (const ok of [
        "127.0.0.1",
        "127.0.0.1:5050",
        "localhost",
        "LOCALHOST:8080",
        "[::1]",
        "[::1]:5050",
      ]) {
        expect(isLoopbackHost(ok)).toBe(true);
      }
      for (const bad of [
        undefined,
        "",
        "evil.example",
        "evil.example:5050",
        "localhost.evil.example",
        "evil.localhost",
        "127.0.0.2",
        "127.0.0.1:abc",
        "user@localhost",
      ]) {
        expect(isLoopbackHost(bad)).toBe(false);
      }
    });
  });

  describe("PAGE_HTML safeHref() URL validation", () => {
    it("blocks javascript:, data:, and vbscript: URLs in external links", () => {
      const { safeHref, rowHtml, detailBodyHtml, checkLineHtml } = loadBoardHelpers();
      expect(safeHref("https://github.com/o/r/pull/1")).toBe("https://github.com/o/r/pull/1");
      expect(safeHref("http://example.com/a")).toBe("http://example.com/a");
      expect(safeHref("javascript:alert(1)")).toBe("");
      expect(safeHref("data:text/html,<script>alert(1)</script>")).toBe("");
      expect(safeHref("vbscript:msgbox(1)")).toBe("");

      const rHtml = rowHtml({
        runId: "abcdef12",
        itemId: "TJ-1",
        title: "Bug",
        url: "javascript:alert(1)",
        prNumber: 7,
        prUrl: "data:text/html,x",
        gate: [],
      });
      expect(rHtml).not.toContain("javascript:");
      expect(rHtml).not.toContain("<a href=");

      const dHtml = detailBodyHtml({
        runId: "abcdef12",
        itemId: "TJ-1",
        url: "javascript:alert(1)",
        prUrl: "javascript:alert(2)",
        gate: [],
        artifacts: [],
      });
      expect(dHtml).not.toContain("<a href=");

      const cHtml = checkLineHtml({
        name: "lint",
        status: "completed",
        conclusion: "success",
        url: "javascript:alert(3)",
      });
      expect(cHtml).not.toContain("<a href=");
      expect(cHtml).toContain("lint");
    });
  });
});
