import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PAGE_HTML } from "../../src/board/page.js";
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

function loadBoardHelpers(): {
  esc: (s: unknown) => string;
  errLine: (r: { error?: string }) => string;
} {
  const script = /<script>([\s\S]*?)<\/script>/.exec(PAGE_HTML)?.[1];
  if (script === undefined) throw new Error("the page has no script block");

  const stubEl = () => ({ innerHTML: "", addEventListener: () => {}, checked: false });
  const ctx = vm.createContext({
    document: { getElementById: () => stubEl(), querySelector: () => null },
    fetch: async () => ({ ok: true, json: async () => [] }),
    setInterval: () => {},
  });
  vm.runInContext(script, ctx);
  return {
    esc: vm.runInContext("esc", ctx) as (s: unknown) => string,
    errLine: vm.runInContext("errLine", ctx) as (r: { error?: string }) => string,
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
  });
});
