import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { PAGE_HTML } from "../../src/board/page.js";

/**
 * The board page's new "CI failed" state and "Fix CI" button (TJ-1670), run in
 * a vm over a DOM stub. Same technique `test/dashboard/page.test.ts` already
 * uses for the dashboard's inline script: the page ships as one string, so a
 * vm plus the handful of DOM/fetch calls it actually makes is the only way to
 * exercise the real rendering and click logic rather than asserting on the
 * template text.
 *
 * Claims come from `specs/ci-failure-status-and-fix.spec.md`.
 */

interface Row {
  runId: string;
  state?: string;
  title?: string;
  itemId?: string;
  backend?: string;
  gate?: { name: string; exitCode: number; durationMs: number }[];
  prUrl?: string;
  prNumber?: number;
  startedAt?: number;
}

interface PageContext {
  rowHtml(row: Row): string;
  queueCiFix(runId: string, btn: { disabled: boolean; textContent: string }): Promise<void>;
}

/**
 * Answers the page's own unawaited startup `refresh()` (called once the
 * script loads) with empty-but-well-shaped responses, so it resolves quietly
 * instead of throwing on `runs.map` over an object. Tests that care about a
 * specific fetch call pass their own `fetchImpl` instead.
 */
function defaultFetch(url: string): Promise<{ ok: boolean; json(): Promise<unknown> }> {
  const body = String(url).startsWith("api/runs")
    ? []
    : String(url).startsWith("api/control")
      ? { enabled: true }
      : { total: 0, successRate: 0, prCount: 0 };
  return Promise.resolve({ ok: true, json: async () => body });
}

function loadPage(fetchImpl: typeof fetch = defaultFetch as unknown as typeof fetch) {
  const script = /<script>([\s\S]*?)<\/script>/.exec(PAGE_HTML)?.[1];
  if (script === undefined) throw new Error("the page has no script block");

  const ctx = vm.createContext({
    document: {
      getElementById: () => ({
        innerHTML: "",
        checked: false,
        disabled: false,
        addEventListener: () => {},
      }),
    },
    fetch: fetchImpl,
    setInterval: () => {},
  });
  vm.runInContext(script, ctx);
  return ctx as PageContext & vm.Context;
}

function row(partial: Partial<Row> = {}): Row {
  return { runId: "abcdef1234567890", state: "done", prNumber: 7, ...partial };
}

describe("the board page's CI-failed state and Fix CI button", () => {
  it("still shows 'done' before any PR status is known", () => {
    const ctx = loadPage();
    expect(ctx.rowHtml(row())).toContain("state done");
    expect(ctx.rowHtml(row())).not.toContain("fix-ci");
  });

  it("shows 'CI failed' and a Fix CI button once a check is confirmed failing", () => {
    const ctx = loadPage();
    const cache = vm.runInContext("prStatusCache", ctx) as Map<string, unknown>;
    cache.set("abcdef1234567890", {
      available: true,
      state: "open",
      checks: [{ name: "build", status: "completed", conclusion: "failure" }],
    });
    const html = ctx.rowHtml(row());
    expect(html).toContain("state ci-failed");
    expect(html).toContain("CI failed");
    expect(html).toContain("class='fix-ci'");
  });

  it("does not flag a run whose checks all succeeded", () => {
    const ctx = loadPage();
    const cache = vm.runInContext("prStatusCache", ctx) as Map<string, unknown>;
    cache.set("abcdef1234567890", {
      available: true,
      state: "open",
      checks: [{ name: "build", status: "completed", conclusion: "success" }],
    });
    expect(ctx.rowHtml(row())).toContain("state done");
  });

  it("does not flag a run whose PR already merged, even with a failing check on record", () => {
    const ctx = loadPage();
    const cache = vm.runInContext("prStatusCache", ctx) as Map<string, unknown>;
    cache.set("abcdef1234567890", {
      available: true,
      state: "merged",
      checks: [{ name: "build", status: "completed", conclusion: "failure" }],
    });
    // Terminal PR status wins over "done" (specs/dashboard-updates.spec.md);
    // "ci-failed" only applies while the PR is still open, so a merged PR
    // never gets flagged regardless of what its checks say.
    expect(ctx.rowHtml(row())).toContain("state merged");
    expect(ctx.rowHtml(row())).not.toContain("ci-failed");
  });

  it("never flags a run that has not reached 'done'", () => {
    const ctx = loadPage();
    const cache = vm.runInContext("prStatusCache", ctx) as Map<string, unknown>;
    cache.set("abcdef1234567890", {
      available: true,
      state: "open",
      checks: [{ name: "build", status: "completed", conclusion: "failure" }],
    });
    expect(ctx.rowHtml(row({ state: "blocked" }))).toContain("state blocked");
  });

  it("queues a fix and relabels the button on success", async () => {
    const queueCalls: { url: string; init?: RequestInit }[] = [];
    const ctx = loadPage(((url: string, init?: RequestInit) => {
      if (String(url).includes("queue-ci-fix")) {
        queueCalls.push({ url, init });
        return Promise.resolve({ ok: true, json: async () => ({ queued: true }) });
      }
      return defaultFetch(url);
    }) as unknown as typeof fetch);
    const btn = { disabled: false, textContent: "fix CI" };
    await ctx.queueCiFix("abcdef1234567890", btn);
    expect(queueCalls).toEqual([
      {
        url: "api/runs/abcdef1234567890/queue-ci-fix",
        init: { method: "POST", headers: { "content-type": "application/json" } },
      },
    ]);
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toBe("queued");
  });

  it("re-enables the button when queuing fails", async () => {
    const ctx = loadPage(((url: string) =>
      String(url).includes("queue-ci-fix")
        ? Promise.resolve({ ok: false, json: async () => ({}) })
        : defaultFetch(url)) as unknown as typeof fetch);
    const btn = { disabled: false, textContent: "fix CI" };
    await ctx.queueCiFix("abcdef1234567890", btn);
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toBe("fix CI");
  });
});
