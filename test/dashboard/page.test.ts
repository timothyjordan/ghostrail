import vm from "node:vm";
import { beforeEach, describe, expect, it } from "vitest";
import { DASHBOARD_PAGE_HTML } from "../../src/dashboard/page.js";
import type { RunRow } from "../../src/store/events.js";
import { IN_PROGRESS_STATE } from "../../src/store/index.js";

/**
 * The dashboard page's script, run in a vm over a DOM stub.
 *
 * The page ships as one inline string, so nothing about it is importable and it
 * would otherwise have no coverage at all: the repo has no browser harness, and
 * the board's equivalent page has never had one. A vm plus the handful of DOM
 * calls the script actually makes is not a browser, but it does exercise the
 * real rendering and toggling logic rather than asserting on the HTML template.
 *
 * Claims come from `specs/dashboard-run-detail.spec.md`, not from reading the
 * script: what a collapsed row shows, what expanding adds, that expansion
 * survives the 10s poll's re-render, and that every link is a link.
 */
interface PageContext {
  render(ghostrails: unknown[]): void;
  toggle(path: string, runId: string, buttonId: string): void;
}

type WatchResponse = {
  ok: boolean;
  statusText?: string;
  json: () => Promise<{ ghostrails?: unknown[]; error?: string }>;
};

function loadPage(
  opts: { watchResponse?: (body: { path: string; watch: boolean }) => Promise<WatchResponse> } = {},
): {
  ctx: PageContext & vm.Context;
  html: () => string;
  alerts: string[];
  fireChange: (target: unknown) => unknown;
} {
  const script = /<script>([\s\S]*?)<\/script>/.exec(DASHBOARD_PAGE_HTML)?.[1];
  if (script === undefined) throw new Error("the page has no script block");

  // Only what the script touches. `focus` matters: the page moves focus back to
  // the twirl it re-rendered away, and a stub without it throws.
  const listeners: Record<string, (e: { target: unknown }) => unknown> = {};
  const listEl = {
    innerHTML: "",
    addEventListener: (type: string, fn: (e: { target: unknown }) => unknown) => {
      listeners[type] = fn;
    },
    focus: () => {},
  };
  const alerts: string[] = [];
  const fetchImpl = async (url: string, init?: { body?: string }) => {
    if (url.startsWith("/api/watch")) {
      if (opts.watchResponse) {
        return opts.watchResponse(JSON.parse(init?.body ?? "{}"));
      }
      return { ok: true, json: async () => ({ ghostrails: [] }) };
    }
    return { ok: true, json: async () => ({ ghostrails: [] }) };
  };
  const ctx = vm.createContext({
    location: { search: "" },
    URLSearchParams,
    document: { getElementById: () => listEl },
    fetch: fetchImpl,
    setInterval: () => {},
    alert: (msg: string) => alerts.push(msg),
  });
  vm.runInContext(script, ctx);
  return {
    ctx: ctx as PageContext & vm.Context,
    html: () => listEl.innerHTML,
    alerts,
    fireChange: (target) => listeners.change?.({ target }),
  };
}

const HASH = "a".repeat(64);

function row(partial: Partial<RunRow> = {}): RunRow {
  return {
    schemaVersion: 1,
    runId: "abcdef1234567890",
    itemId: "TJ-9",
    title: "Fix the thing",
    kind: "bug",
    state: "failed",
    backend: "container",
    branch: "gr/tj-9",
    costUsd: 1.2345,
    tokensIn: 100,
    tokensOut: 20,
    gate: [
      { name: "lint", exitCode: 0, durationMs: 12 },
      { name: "test", exitCode: 1, durationMs: 90 },
    ],
    prNumber: 7,
    prUrl: "https://github.com/o/r/pull/7",
    error: "boom",
    summary: "the comment ghostrail posted",
    artifacts: [{ name: "transcript.txt", hash: HASH }],
    startedAt: 1_700_000_000_000,
    finishedAt: 1_700_000_060_000,
    events: 9,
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

describe("the dashboard page", () => {
  let page: ReturnType<typeof loadPage>;

  beforeEach(() => {
    page = loadPage();
  });

  it("renders a run as a summary row with the detail collapsed", () => {
    page.ctx.render([ghostrail([row()])]);
    const html = page.html();
    expect(html).toContain("class='twirl'");
    expect(html).toContain("Fix the thing");
    // Gate results are one mark per step, in order: lint passed, test failed.
    expect(html).toContain("<td>✓✗</td>");
    expect(html).toContain(">#7</a>");
    expect(html).not.toContain("detail-cell");
  });

  it("expands a row into the run's full detail", () => {
    page.ctx.render([ghostrail([row()])]);
    page.ctx.toggle("/repos/demo", "abcdef1234567890", "t-0-0");
    const html = page.html();

    expect(html).toContain("twirl open");
    expect(html).toContain("detail-cell");
    expect(html).toContain("gr/tj-9");
    expect(html).toContain("$1.2345");
    expect(html).toContain("in 100 / out 20");
    expect(html).toContain("failed (exit 1)");
    expect(html).toContain("boom");
    expect(html).toContain("the comment ghostrail posted");
    expect(html).toContain("https://github.com/o/r/pull/7");
  });

  it("links an artifact at the ghostrail it belongs to", () => {
    page.ctx.render([ghostrail([row()])]);
    page.ctx.toggle("/repos/demo", "abcdef1234567890", "t-0-0");
    // `&` is escaped for the attribute, as it must be in HTML.
    expect(page.html()).toContain(
      `<a href='/api/artifact?path=%2Frepos%2Fdemo&amp;hash=${HASH}'>transcript.txt</a>`,
    );
  });

  it("escapes run text rather than rendering it as markup", () => {
    page.ctx.render([ghostrail([row({ error: "<img src=x onerror=alert(1)>" })])]);
    page.ctx.toggle("/repos/demo", "abcdef1234567890", "t-0-0");
    const html = page.html();
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
  });

  it("says PR status is still loading before it arrives", () => {
    page.ctx.render([ghostrail([row()])]);
    page.ctx.toggle("/repos/demo", "abcdef1234567890", "t-0-0");
    expect(page.html()).toContain("loading CI status");
  });

  it("shows merge state and every CI check once status is known", () => {
    page.ctx.render([ghostrail([row()])]);
    page.ctx.toggle("/repos/demo", "abcdef1234567890", "t-0-0");
    const cache = vm.runInContext("prStatus", page.ctx) as Map<string, unknown>;
    cache.set(JSON.stringify(["/repos/demo", "abcdef1234567890"]), {
      available: true,
      state: "merged",
      mergedAt: "2026-08-20T18:21:57Z",
      url: "https://github.com/o/r/pull/7",
      checks: [
        { name: "build", status: "completed", conclusion: "success", url: "https://ci/1" },
        { name: "slow", status: "in_progress" },
      ],
    });
    // The poll re-renders the whole list; the open row must come back open.
    page.ctx.render([ghostrail([row()])]);
    const html = page.html();

    expect(html).toContain("detail-cell");
    expect(html).toContain("merged");
    expect(html).toContain("<a href='https://ci/1'>build</a>");
    expect(html).toContain("success");
    // A check with no conclusion yet reports its status instead.
    expect(html).toContain("in_progress");
  });

  it("reports unavailable PR status as unknown rather than an error", () => {
    page.ctx.render([ghostrail([row()])]);
    page.ctx.toggle("/repos/demo", "abcdef1234567890", "t-0-0");
    const cache = vm.runInContext("prStatus", page.ctx) as Map<string, unknown>;
    cache.set(JSON.stringify(["/repos/demo", "abcdef1234567890"]), {
      available: false,
      error: "gh: command not found",
    });
    page.ctx.render([ghostrail([row()])]);
    expect(page.html()).toContain("PR status unknown: gh: command not found");
  });

  it("collapses an expanded row again", () => {
    page.ctx.render([ghostrail([row()])]);
    page.ctx.toggle("/repos/demo", "abcdef1234567890", "t-0-0");
    page.ctx.toggle("/repos/demo", "abcdef1234567890", "t-0-0");
    expect(page.html()).not.toContain("detail-cell");
  });

  it("keeps the empty-registry and no-runs notes", () => {
    page.ctx.render([]);
    expect(page.html()).toContain("No ghostrails registered");
    page.ctx.render([ghostrail([])]);
    expect(page.html()).toContain("no runs yet");
  });
});

/**
 * The in-progress label, kept from TJ-1568.
 *
 * These read the page source rather than driving it, because the claim is about
 * which constant the page spells rather than what it renders: the board and the
 * dashboard must not word the same idea two different ways.
 */
describe("the dashboard page's in-progress label", () => {
  it("falls back to the shared in-progress label for a run with no state", () => {
    expect(DASHBOARD_PAGE_HTML).toContain(`r.state || ${JSON.stringify(IN_PROGRESS_STATE)}`);
  });

  it("never falls back to a bare '?' for a run's state", () => {
    expect(DASHBOARD_PAGE_HTML).not.toContain('r.state || "?"');
  });
});

/**
 * The watch checkbox's `change` handler.
 *
 * Claims come from `specs/checkbox-toggle-confirmed-only.spec.md`, not from
 * reading the script: the native flip must never stand past the handler that
 * observed it, the box reads `indeterminate` and `disabled` while the write
 * is outstanding, and it only ever settles on a value the server confirmed
 * (or the value it held before the click, on failure).
 */
function watchCheckbox(path: string, checked: boolean) {
  return {
    matches: (sel: string) => sel === "input[type=checkbox]",
    checked,
    disabled: false,
    indeterminate: false,
    dataset: { path },
  };
}

describe("the watch checkbox", () => {
  it("undoes the native flip synchronously, before the request settles", () => {
    const page = loadPage();
    // Simulate the browser's own click: it flips `checked` before `change` fires.
    const box = watchCheckbox("/repos/demo", true);

    const settle = page.fireChange(box);

    // Still inside the same synchronous turn as the click: the handler must
    // already have undone the flip, marked the box pending, and disabled it,
    // all before the network request has had any chance to resolve.
    expect(box.checked).toBe(false);
    expect(box.indeterminate).toBe(true);
    expect(box.disabled).toBe(true);

    return settle;
  });

  it("settles on the server's confirmed state once the write succeeds", async () => {
    const page = loadPage({
      watchResponse: async () => ({
        ok: true,
        json: async () => ({ ghostrails: [ghostrail([])] }),
      }),
    });
    const box = watchCheckbox("/repos/demo", true);

    await page.fireChange(box);

    // A successful write re-renders the whole list from the confirmed data,
    // so the stale stub element is no longer in the tree; the rendered
    // checkbox is what carries the confirmed value.
    expect(page.html()).toContain("checked");
    expect(page.alerts).toEqual([]);
  });

  it("reverts to the pre-click value on a failed write, never showing the clicked value", async () => {
    const page = loadPage({
      watchResponse: async () => ({
        ok: false,
        statusText: "Internal Server Error",
        json: async () => ({ error: "disk full" }),
      }),
    });
    const box = watchCheckbox("/repos/demo", true);

    await page.fireChange(box);

    expect(box.checked).toBe(false);
    expect(box.indeterminate).toBe(false);
    expect(box.disabled).toBe(false);
    expect(page.alerts).toEqual(["could not update: disk full"]);
  });

  it("reverts to the pre-click value when the request itself throws", async () => {
    const page = loadPage({
      watchResponse: async () => {
        throw new Error("network error");
      },
    });
    const box = watchCheckbox("/repos/demo", false);

    await page.fireChange(box);

    expect(box.checked).toBe(true);
    expect(box.indeterminate).toBe(false);
    expect(box.disabled).toBe(false);
    expect(page.alerts).toEqual(["could not update: network error"]);
  });
});
