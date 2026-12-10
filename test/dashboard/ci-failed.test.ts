import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { DASHBOARD_PAGE_HTML } from "../../src/dashboard/page.js";
import type { RunRow } from "../../src/store/events.js";

/**
 * The dashboard page's new "CI failed" state and "Fix CI" button (TJ-1670),
 * run in a vm over a DOM stub, the same technique `test/dashboard/page.test.ts`
 * already uses for this inline script.
 *
 * Claims come from `specs/ci-failure-status-and-fix.spec.md`.
 */

interface PageContext {
  render(ghostrails: unknown[]): void;
  queueCiFix(
    path: string,
    runId: string,
    btn: { disabled: boolean; textContent: string },
  ): Promise<void>;
}

function defaultFetch(): Promise<{ ok: boolean; json(): Promise<unknown> }> {
  return Promise.resolve({ ok: true, json: async () => ({ ghostrails: [] }) });
}

function loadPage(fetchImpl: typeof fetch = defaultFetch as unknown as typeof fetch) {
  const script = /<script>([\s\S]*?)<\/script>/.exec(DASHBOARD_PAGE_HTML)?.[1];
  if (script === undefined) throw new Error("the page has no script block");

  const listEl = { innerHTML: "", addEventListener: () => {}, focus: () => {} };
  const ctx = vm.createContext({
    location: { search: "" },
    URLSearchParams,
    document: { getElementById: () => listEl },
    fetch: fetchImpl,
    setInterval: () => {},
    alert: () => {},
  });
  vm.runInContext(script, ctx);
  return { ctx: ctx as PageContext & vm.Context, html: () => listEl.innerHTML };
}

function row(partial: Partial<RunRow> = {}): RunRow {
  return {
    schemaVersion: 1,
    runId: "abcdef1234567890",
    itemId: "TJ-9",
    title: "Fix the thing",
    state: "done",
    prNumber: 7,
    prUrl: "https://github.com/o/r/pull/7",
    gate: [],
    artifacts: [],
    events: 3,
    ...partial,
  };
}

function ghostrail(runs: RunRow[]) {
  return {
    name: "demo",
    path: "/repos/demo",
    watch: true,
    added: "2026-01-01",
    health: "ok",
    state: "active",
    runs,
  };
}

describe("the dashboard page's CI-failed state and Fix CI button", () => {
  it("still shows 'done' before any PR status is known", () => {
    const { ctx, html } = loadPage();
    ctx.render([ghostrail([row()])]);
    expect(html()).toContain("state done");
    expect(html()).not.toContain("fix-ci");
  });

  it("shows 'CI failed' and a Fix CI button once a check is confirmed failing", () => {
    const { ctx, html } = loadPage();
    ctx.render([ghostrail([row()])]);
    const cache = vm.runInContext("prStatus", ctx) as Map<string, unknown>;
    cache.set(JSON.stringify(["/repos/demo", "abcdef1234567890"]), {
      available: true,
      state: "open",
      checks: [{ name: "build", status: "completed", conclusion: "failure" }],
    });
    ctx.render([ghostrail([row()])]);
    expect(html()).toContain("state ci-failed");
    expect(html()).toContain("CI failed");
    expect(html()).toContain("class='fix-ci'");
  });

  it("shows 'merged' and does not flag a run whose PR already merged, even with a failing check on record", () => {
    const { ctx, html } = loadPage();
    ctx.render([ghostrail([row()])]);
    const cache = vm.runInContext("prStatus", ctx) as Map<string, unknown>;
    cache.set(JSON.stringify(["/repos/demo", "abcdef1234567890"]), {
      available: true,
      state: "merged",
      checks: [{ name: "build", status: "completed", conclusion: "failure" }],
    });
    ctx.render([ghostrail([row()])]);
    expect(html()).toContain("state merged");
    expect(html()).not.toContain("ci-failed");
  });

  it("shows 'closed' for a run whose PR was closed", () => {
    const { ctx, html } = loadPage();
    ctx.render([ghostrail([row()])]);
    const cache = vm.runInContext("prStatus", ctx) as Map<string, unknown>;
    cache.set(JSON.stringify(["/repos/demo", "abcdef1234567890"]), {
      available: true,
      state: "closed",
      checks: [],
    });
    ctx.render([ghostrail([row()])]);
    expect(html()).toContain("state closed");
    expect(html()).not.toContain("state done");
  });

  it("queues a fix and relabels the button on success", async () => {
    const queueCalls: string[] = [];
    const { ctx } = loadPage((async (url: string) => {
      if (String(url).includes("queue-ci-fix")) {
        queueCalls.push(String(url));
        return { ok: true, json: async () => ({ queued: true }) };
      }
      return defaultFetch();
    }) as unknown as typeof fetch);
    const btn = { disabled: false, textContent: "fix CI" };
    await ctx.queueCiFix("/repos/demo", "abcdef1234567890", btn);
    expect(queueCalls).toEqual(["/api/queue-ci-fix?path=%2Frepos%2Fdemo&run=abcdef1234567890"]);
    expect(btn.disabled).toBe(true);
  });

  it("re-enables the button when queuing fails", async () => {
    const { ctx } = loadPage((async (url: string) =>
      String(url).includes("queue-ci-fix")
        ? { ok: false, json: async () => ({}) }
        : defaultFetch()) as unknown as typeof fetch);
    const btn = { disabled: false, textContent: "fix CI" };
    await ctx.queueCiFix("/repos/demo", "abcdef1234567890", btn);
    expect(btn.disabled).toBe(false);
  });
});
