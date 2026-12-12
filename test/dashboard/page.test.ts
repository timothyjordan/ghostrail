import vm from "node:vm";
import { beforeEach, describe, expect, it } from "vitest";
import { DASHBOARD_PAGE_HTML } from "../../src/dashboard/page.js";
import type { RunRow } from "../../src/store/events.js";
import { IN_PROGRESS_STATE } from "../../src/store/index.js";
import { STABILITY_NOTICE, VERSION } from "../../src/version.js";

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
  toggleLog(path: string, buttonId: string): void;
  loadMoreLog(path: string): void;
  fmtCountdown(nextTickAt: number | undefined, tickStartedAt?: number | undefined): string;
  refreshLogs(): Promise<void>;
  refreshRuns(): Promise<void>;
  firstRunPage(path: string): void;
  prevRunPage(path: string): void;
  nextRunPage(path: string): void;
  lastRunPage(path: string): Promise<void>;
  changeRunPageSize(path: string, size: number): void;
  fetch(url: string): Promise<{ ok: boolean; json(): Promise<unknown> }>;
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
// What every link the dashboard renders carries, so it opens in a new tab
// without handing the opened page a `window.opener` back to this one.
const NEW_TAB = " target='_blank' rel='noopener noreferrer'";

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

function ghostrail(runs: RunRow[], over: Record<string, unknown> = {}) {
  return {
    name: "demo",
    path: "/repos/demo",
    watch: true,
    added: "2026-01-01",
    health: "ok",
    state: "active",
    releaseEnabled: false,
    runs,
    ...over,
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

  it("links each ghostrail's header line to review mode scoped to that ghostrail", () => {
    page.ctx.render([ghostrail([row()])]);
    const html = page.html();
    expect(html).toContain("<a class='review' href='review?path=%2Frepos%2Fdemo'>review</a>");
  });

  it("shows a release button next to review when releaseEnabled is true", () => {
    page.ctx.render([ghostrail([row()], { releaseEnabled: true })]);
    const html = page.html();
    expect(html).toContain("class='release-btn'");
    expect(html).toContain("data-path='/repos/demo'");
    expect(html.indexOf("class='review'")).toBeLessThan(html.indexOf("class='release-btn'"));
  });

  it("shows no release button when releaseEnabled is false", () => {
    page.ctx.render([ghostrail([row()], { releaseEnabled: false })]);
    expect(page.html()).not.toContain("release-btn");
  });

  it("shows a resolve-conflicts-and-merge button in the detail panel when the run has a PR", () => {
    page.ctx.render([ghostrail([row()])]);
    page.ctx.toggle("/repos/demo", "abcdef1234567890", "t-0-0");
    const html = page.html();
    expect(html).toContain("class='merge-btn'");
    expect(html).toContain("resolve conflicts and merge");
    expect(html).toContain("data-run='abcdef1234567890'");
  });

  it("shows no merge button when the run never opened a PR", () => {
    page.ctx.render([ghostrail([row({ prNumber: undefined, prUrl: undefined })])]);
    page.ctx.toggle("/repos/demo", "abcdef1234567890", "t-0-0");
    expect(page.html()).not.toContain("merge-btn");
  });

  it("links an artifact at the ghostrail it belongs to", () => {
    page.ctx.render([ghostrail([row()])]);
    page.ctx.toggle("/repos/demo", "abcdef1234567890", "t-0-0");
    // `&` is escaped for the attribute, as it must be in HTML.
    expect(page.html()).toContain(
      `<a href='/api/artifact?path=%2Frepos%2Fdemo&amp;hash=${HASH}'${NEW_TAB}>transcript.txt</a>`,
    );
  });

  it("links the item to the run's url, in the summary row and the detail (TJ-1653)", () => {
    page.ctx.render([ghostrail([row({ url: "https://linear.app/x/issue/TJ-9" })])]);
    page.ctx.toggle("/repos/demo", "abcdef1234567890", "t-0-0");
    const html = page.html();
    expect(html).toContain(`<a href='https://linear.app/x/issue/TJ-9'${NEW_TAB}>Fix the thing</a>`);
    expect(html).toContain(`<a href='https://linear.app/x/issue/TJ-9'${NEW_TAB}>TJ-9</a>`);
  });

  it("leaves the item as plain text when the run has no url", () => {
    page.ctx.render([ghostrail([row({ url: undefined })])]);
    const html = page.html();
    // Not an exact cell match: a failed row also carries its error on the
    // summary line (TJ-1676). The claim is that the item is not a link.
    expect(html).toContain("<td>Fix the thing<");
    expect(html).not.toContain(">Fix the thing</a>");
  });

  it("opens every link that leaves the dashboard in a new tab (TJ-1653)", () => {
    page.ctx.render([ghostrail([row({ url: "https://linear.app/x/issue/TJ-9" })])]);
    page.ctx.toggle("/repos/demo", "abcdef1234567890", "t-0-0");
    // The review link is the one anchor that stays inside the dashboard, so
    // it is the one anchor that keeps the tab (TJ-1657); it has its own claim
    // below. Everything else here points off the dashboard.
    const anchors = (page.html().match(/<a [^>]*>/g) ?? []).filter(
      (a) => !a.includes("class='review'"),
    );
    expect(anchors.length).toBeGreaterThan(0);
    for (const a of anchors) {
      expect(a).toContain("target='_blank'");
      expect(a).toContain("rel='noopener noreferrer'");
    }
  });

  it("keeps the tab for the review link, which stays inside the dashboard (TJ-1657)", () => {
    page.ctx.render([ghostrail([row()])]);
    const review = /<a class='review'[^>]*>/.exec(page.html())?.[0];
    expect(review).toBeDefined();
    expect(review).not.toContain("target='_blank'");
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
    expect(html).toContain(`<a href='https://ci/1'${NEW_TAB}>build</a>`);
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

  it("says when a finished run finished", () => {
    page.ctx.render([ghostrail([row()])]);
    page.ctx.toggle("/repos/demo", "abcdef1234567890", "t-0-0");
    const html = page.html();
    expect(html).toContain(", finished ");
    expect(html).not.toContain(", still running");
  });

  it("says a run with no finish time is still running, not a dangling 'finished' (TJ-1650)", () => {
    page.ctx.render([ghostrail([row({ finishedAt: undefined })])]);
    page.ctx.toggle("/repos/demo", "abcdef1234567890", "t-0-0");
    const html = page.html();
    expect(html).toContain(", still running");
    expect(html).not.toContain(", finished");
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
 * The log section (specs/dashboard-log.spec.md): a collapsed-by-default
 * twirl-down with an always-visible countdown, and a scrollable log panel
 * with a "load more" affordance once expanded.
 */
describe("the dashboard page's log section", () => {
  let page: ReturnType<typeof loadPage>;

  beforeEach(() => {
    page = loadPage();
  });

  function setLogData(path: string, data: unknown): void {
    const logData = vm.runInContext("logData", page.ctx) as Map<string, unknown>;
    logData.set(path, data);
  }

  it("renders collapsed by default, with no log panel", () => {
    page.ctx.render([ghostrail([])]);
    const html = page.html();
    expect(html).toContain("class='log-head'");
    expect(html).toContain("class='twirl log-twirl'");
    expect(html).not.toContain("log-panel");
  });

  it("shows an unknown countdown before any data has arrived", () => {
    page.ctx.render([ghostrail([])]);
    expect(page.html()).toContain("next tick: unknown");
  });

  it("shows the countdown even while collapsed, once data is known", () => {
    page.ctx.render([ghostrail([])]);
    setLogData("/repos/demo", { nextTickAt: Date.now() + 90_000, lines: [], total: 0 });
    page.ctx.render([ghostrail([])]);
    const html = page.html();
    expect(html).toContain("next tick in 1m");
    expect(html).not.toContain("log-panel");
  });

  it("says ticking now in the section header while a tick runs (TJ-1683)", () => {
    page.ctx.render([ghostrail([])]);
    setLogData("/repos/demo", {
      // A countdown that has already run out, which is exactly the state a long
      // tick leaves behind and the state that used to read a dead "due now".
      nextTickAt: Date.now() - 600_000,
      tickStartedAt: Date.now() - 300_000,
      lines: [],
      total: 0,
    });
    page.ctx.render([ghostrail([])]);
    const html = page.html();
    expect(html).toContain("ticking now");
    expect(html).not.toContain("due now");
  });

  it("expands into a log panel on twirl, and rotates the button", () => {
    page.ctx.render([ghostrail([])]);
    page.ctx.toggleLog("/repos/demo", "lt-0");
    const html = page.html();
    expect(html).toContain("twirl log-twirl open");
    expect(html).toContain("log-panel");
  });

  it("says there is no log yet before any lines have arrived", () => {
    page.ctx.render([ghostrail([])]);
    page.ctx.toggleLog("/repos/demo", "lt-0");
    expect(page.html()).toContain("no log yet");
  });

  it("renders fetched lines, oldest first, inside the scrollable panel", () => {
    page.ctx.render([ghostrail([])]);
    page.ctx.toggleLog("/repos/demo", "lt-0");
    setLogData("/repos/demo", {
      nextTickAt: undefined,
      lines: ["2026-01-01T00:00:00.000Z first", "2026-01-01T00:00:01.000Z second"],
      total: 2,
    });
    page.ctx.render([ghostrail([])]);
    const html = page.html();
    const panel = /<div class='log-panel'><pre>([\s\S]*?)<\/pre><\/div>/.exec(html)?.[1];
    expect(panel).toBeDefined();
    expect(panel?.indexOf("first")).toBeGreaterThanOrEqual(0);
    expect(panel?.indexOf("first") ?? -1).toBeLessThan(panel?.indexOf("second") ?? -1);
  });

  it("escapes log content rather than rendering it as markup", () => {
    page.ctx.render([ghostrail([])]);
    page.ctx.toggleLog("/repos/demo", "lt-0");
    setLogData("/repos/demo", { lines: ["<img src=x onerror=alert(1)>"], total: 1 });
    page.ctx.render([ghostrail([])]);
    const html = page.html();
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
  });

  it("shows load more exactly when more lines exist than are shown", () => {
    page.ctx.render([ghostrail([])]);
    page.ctx.toggleLog("/repos/demo", "lt-0");
    setLogData("/repos/demo", { lines: ["a", "b"], total: 5 });
    page.ctx.render([ghostrail([])]);
    expect(page.html()).toContain("load more");
  });

  it("hides load more once every line is shown", () => {
    page.ctx.render([ghostrail([])]);
    page.ctx.toggleLog("/repos/demo", "lt-0");
    setLogData("/repos/demo", { lines: ["a", "b"], total: 2 });
    page.ctx.render([ghostrail([])]);
    expect(page.html()).not.toContain("load more");
  });

  it("raises the requested limit each time load more is clicked", () => {
    page.ctx.render([ghostrail([])]);
    page.ctx.toggleLog("/repos/demo", "lt-0");
    page.ctx.loadMoreLog("/repos/demo");
    page.ctx.loadMoreLog("/repos/demo");
    const logLimit = vm.runInContext("logLimit", page.ctx) as Map<string, number>;
    expect(logLimit.get("/repos/demo")).toBe(300);
  });

  it("does not cache a non-ok /api/log response", async () => {
    page.ctx.render([ghostrail([])]);
    page.ctx.fetch = async () => ({ ok: false, json: async () => ({ error: "internal error" }) });
    await page.ctx.refreshLogs();
    const logData = vm.runInContext("logData", page.ctx) as Map<string, unknown>;
    expect(logData.has("/repos/demo")).toBe(false);
  });

  it("collapses an expanded log section again", () => {
    page.ctx.render([ghostrail([])]);
    page.ctx.toggleLog("/repos/demo", "lt-0");
    page.ctx.toggleLog("/repos/demo", "lt-0");
    expect(page.html()).not.toContain("log-panel");
  });

  describe("fmtCountdown", () => {
    it("reads unknown when there is no timestamp", () => {
      expect(page.ctx.fmtCountdown(undefined)).toBe("next tick: unknown");
    });

    it("reads due now once the countdown reaches or passes zero", () => {
      expect(page.ctx.fmtCountdown(Date.now() - 1000)).toBe("next tick: due now");
      expect(page.ctx.fmtCountdown(Date.now())).toBe("next tick: due now");
    });

    it("counts down in minutes and seconds", () => {
      const text = page.ctx.fmtCountdown(Date.now() + 125_000);
      expect(text).toMatch(/^next tick in 2m \d+s$/);
    });

    it("omits the minutes part once under a minute remains", () => {
      const text = page.ctx.fmtCountdown(Date.now() + 30_000);
      expect(text).toMatch(/^next tick in \d+s$/);
    });

    /**
     * TJ-1683. A tick that outlasts the interval is the ordinary case for an
     * agent-backed repo, not an edge case: the countdown hits zero and then has
     * nothing left to say for the rest of the run. A running tick therefore
     * overrides whatever the countdown would have said, in every direction.
     */
    it("reads ticking now while a tick is in flight, whatever the countdown says", () => {
      const started = Date.now() - 60_000;
      expect(page.ctx.fmtCountdown(Date.now() + 90_000, started)).toBe("ticking now");
      expect(page.ctx.fmtCountdown(Date.now() - 90_000, started)).toBe("ticking now");
      expect(page.ctx.fmtCountdown(undefined, started)).toBe("ticking now");
    });

    it("goes back to the countdown once no tick is in flight", () => {
      expect(page.ctx.fmtCountdown(Date.now() + 90_000, undefined)).toMatch(/^next tick in 1m/);
      expect(page.ctx.fmtCountdown(Date.now() - 1000, undefined)).toBe("next tick: due now");
    });
  });
});

/**
 * The run table's pagination bar (specs/dashboard-run-pagination.spec.md,
 * TJ-1697): first/prev/next/last and a page-size dropdown, per ghostrail,
 * fetched from `GET /api/runs?path=...&page=...&pageSize=...`.
 */
describe("the dashboard page's run pagination", () => {
  let page: ReturnType<typeof loadPage>;

  beforeEach(async () => {
    page = loadPage();
    // The script auto-invokes its own `load()` the moment it runs, which ends in
    // a `render([])` once its own (unstubbed) fetch resolves. Left unresolved,
    // that trailing render can land after a test's own render calls and clobber
    // `latest` back to empty right as the test awaits something. A macrotask
    // tick lets every microtask from that chain — it only ever touches empty
    // data, so it never does more than this — drain before each test starts.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  /** Stubs `/api/runs` against a full, newest-first run list per ghostrail path, slicing the way the real route does. */
  function stubRunsFetch(byPath: Record<string, RunRow[]>) {
    return async (url: string) => {
      if (!url.startsWith("/api/runs")) return { ok: true, json: async () => ({ ghostrails: [] }) };
      const query = new URLSearchParams(url.split("?")[1] ?? "");
      const path = query.get("path") ?? "";
      const reqPage = Number(query.get("page") ?? "1");
      const pageSize = Number(query.get("pageSize") ?? "5");
      const all = byPath[path] ?? [];
      const runs = all.slice((reqPage - 1) * pageSize, reqPage * pageSize);
      return { ok: true, json: async () => ({ name: "demo", path, runs, total: all.length }) };
    };
  }

  function manyRuns(count: number): RunRow[] {
    return Array.from({ length: count }, (_, i) =>
      row({ runId: `run-${i}`, itemId: `TJ-${i}`, title: `Run ${i}` }),
    );
  }

  it("shows a pagination bar with first/prev/next/last and a page-size dropdown", () => {
    page.ctx.render([ghostrail([row()])]);
    const html = page.html();
    expect(html).toContain("class='pg-first'");
    expect(html).toContain("class='pg-prev'");
    expect(html).toContain("class='pg-next'");
    expect(html).toContain("class='pg-last'");
    expect(html).toContain("class='pg-size'");
    for (const size of [5, 10, 15, 20, 25, 30]) {
      expect(html).toContain(`<option value='${size}'`);
    }
  });

  it("defaults the page-size dropdown to 5", () => {
    page.ctx.render([ghostrail([row()])]);
    expect(page.html()).toContain("<option value='5' selected>5</option>");
  });

  it("shows no pagination bar for a ghostrail with no runs", () => {
    page.ctx.render([ghostrail([])]);
    expect(page.html()).not.toContain("class='pager'");
  });

  it("disables first/prev on page 1 and leaves next/last enabled before the total is known", () => {
    page.ctx.render([ghostrail([row()])]);
    const html = page.html();
    expect(html).toMatch(/class='pg-first' type='button' data-path='[^']*' disabled/);
    expect(html).toMatch(/class='pg-prev' type='button' data-path='[^']*' disabled/);
    expect(html).not.toMatch(/class='pg-next'[^>]*disabled/);
    expect(html).not.toMatch(/class='pg-last'[^>]*disabled/);
  });

  it("reads 'page N' with no total until the count is known, then 'page N of M'", () => {
    page.ctx.render([ghostrail([row()])]);
    expect(page.html()).toContain("<span class='pos'>page 1</span>");
    const runsData = vm.runInContext("runsData", page.ctx) as Map<string, unknown>;
    runsData.set("/repos/demo", { runs: [row()], total: 5 });
    page.ctx.render([ghostrail([row()])]);
    expect(page.html()).toContain("<span class='pos'>page 1 of 1</span>");
  });

  it("fetches the next page and renders its rows, then disables next on the last page", async () => {
    const all = manyRuns(7);
    page.ctx.fetch = stubRunsFetch({ "/repos/demo": all });
    page.ctx.render([ghostrail(all.slice(0, 5))]);
    await page.ctx.refreshRuns();
    expect(page.html()).toContain("Run 0");
    expect(page.html()).not.toContain("Run 5");

    await page.ctx.nextRunPage("/repos/demo");
    const html = page.html();
    expect(html).toContain("<span class='pos'>page 2 of 2</span>");
    expect(html).toContain("Run 5");
    expect(html).toContain("Run 6");
    expect(html).not.toContain("Run 0");
    expect(html).toMatch(/class='pg-next'[^>]*disabled/);
    expect(html).toMatch(/class='pg-last'[^>]*disabled/);
  });

  it("does nothing when prev or first is clicked on page 1", async () => {
    const all = manyRuns(3);
    page.ctx.fetch = stubRunsFetch({ "/repos/demo": all });
    page.ctx.render([ghostrail(all)]);
    await page.ctx.refreshRuns();

    let fetchCalls = 0;
    page.ctx.fetch = async (url: string) => {
      fetchCalls += 1;
      return stubRunsFetch({ "/repos/demo": all })(url);
    };
    await page.ctx.prevRunPage("/repos/demo");
    await page.ctx.firstRunPage("/repos/demo");
    expect(fetchCalls).toBe(0);
  });

  it("steps back to page 1 with prev, and jumps straight to it with first", async () => {
    const all = manyRuns(12);
    page.ctx.fetch = stubRunsFetch({ "/repos/demo": all });
    page.ctx.render([ghostrail(all.slice(0, 5))]);
    await page.ctx.refreshRuns();
    await page.ctx.nextRunPage("/repos/demo");
    await page.ctx.nextRunPage("/repos/demo");
    expect(page.html()).toContain("<span class='pos'>page 3 of 3</span>");

    await page.ctx.prevRunPage("/repos/demo");
    expect(page.html()).toContain("<span class='pos'>page 2 of 3</span>");

    await page.ctx.firstRunPage("/repos/demo");
    expect(page.html()).toContain("<span class='pos'>page 1 of 3</span>");
    expect(page.html()).toContain("Run 0");
  });

  it("jumps to the real last page even when the total isn't known yet", async () => {
    const all = manyRuns(13);
    page.ctx.fetch = stubRunsFetch({ "/repos/demo": all });
    page.ctx.render([ghostrail(all.slice(0, 5))]);

    await page.ctx.lastRunPage("/repos/demo");
    const html = page.html();
    // 13 runs at 5 per page: 3 pages, the last holding runs 10-12.
    expect(html).toContain("<span class='pos'>page 3 of 3</span>");
    expect(html).toContain("Run 12");
    expect(html).not.toContain("Run 0");
  });

  it("changes the page size, refetches, and returns to page 1", async () => {
    const all = manyRuns(12);
    page.ctx.fetch = stubRunsFetch({ "/repos/demo": all });
    page.ctx.render([ghostrail(all.slice(0, 5))]);
    await page.ctx.nextRunPage("/repos/demo");
    expect(page.html()).toContain("<span class='pos'>page 2");

    await page.ctx.changeRunPageSize("/repos/demo", 10);
    const html = page.html();
    expect(html).toContain("<span class='pos'>page 1 of 2</span>");
    expect(html).toContain("Run 0");
    expect(html).toContain("Run 9");
    expect(html).not.toContain("Run 10");
    expect(html).toContain("<option value='10' selected>10</option>");
  });

  it("clamps a page stranded past the real end back onto the last real page", async () => {
    const all = manyRuns(10);
    page.ctx.fetch = stubRunsFetch({ "/repos/demo": all });
    page.ctx.render([ghostrail(all.slice(0, 5))]);
    await page.ctx.nextRunPage("/repos/demo");
    expect(page.html()).toContain("<span class='pos'>page 2 of 2</span>");

    // The runs that anchored page 2 are pruned out from under it before the
    // page's next poll — the pager must not get stuck on an empty page 2
    // while still claiming there is more.
    all.length = 3;
    await page.ctx.refreshRuns();
    const html = page.html();
    expect(html).toContain("<span class='pos'>page 1 of 1</span>");
    expect(html).toContain("Run 0");
    expect(html).toContain("Run 2");
    expect(html).not.toContain("Run 5");
  });

  it("paginates two ghostrails independently", async () => {
    const alphaRuns = manyRuns(8).map((r) => ({
      ...r,
      itemId: `A-${r.itemId}`,
      title: `alpha ${r.title}`,
    }));
    const betaRuns = manyRuns(3).map((r) => ({
      ...r,
      itemId: `B-${r.itemId}`,
      title: `beta ${r.title}`,
    }));
    page.ctx.fetch = stubRunsFetch({ "/repos/alpha": alphaRuns, "/repos/beta": betaRuns });
    page.ctx.render([
      ghostrail(alphaRuns.slice(0, 5), { name: "alpha", path: "/repos/alpha" }),
      ghostrail(betaRuns, { name: "beta", path: "/repos/beta" }),
    ]);
    await page.ctx.refreshRuns();
    await page.ctx.nextRunPage("/repos/alpha");

    const html = page.html();
    expect(html).toContain("alpha Run 5");
    expect(html).not.toContain("alpha Run 0");
    // beta has only 3 runs on its one page: untouched by alpha's navigation.
    expect(html).toContain("beta Run 0");
    expect(html).toContain("beta Run 2");
  });

  it("does not cache a non-ok /api/runs response, and clamps nothing on it", async () => {
    page.ctx.render([ghostrail([row()])]);
    page.ctx.fetch = async () => ({ ok: false, json: async () => ({ error: "internal error" }) });
    await page.ctx.refreshRuns();
    const runsData = vm.runInContext("runsData", page.ctx) as Map<string, unknown>;
    expect(runsData.has("/repos/demo")).toBe(false);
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

/**
 * The version label (TJ-1673), spec'd in
 * `specs/dashboard-version-label.spec.md`.
 *
 * This reads the page source rather than driving it: the claim is that the
 * running ghostrail's own version is baked into the static markup, not
 * something the page's client-side script computes.
 */
describe("the dashboard page's version label", () => {
  it("renders the ghostrail version next to the heading", () => {
    expect(DASHBOARD_PAGE_HTML).toContain(
      `<h1>ghostrails <span class="ver">v${VERSION}</span></h1>`,
    );
  });
});

/** Contract: specs/stability-notice.spec.md, "The cross-repo dashboard carries it too." */
describe("DASHBOARD_PAGE_HTML: the stability notice", () => {
  it("renders the stability notice", () => {
    expect(DASHBOARD_PAGE_HTML).toContain(STABILITY_NOTICE);
  });
});

/** Contract: specs/dashboard-ghostrail-style.spec.md, Part 1. */
describe("DASHBOARD_PAGE_HTML: ghostrail.dev Lantern Signal Station theme", () => {
  it("includes the dark theme tokens, bundled fonts, inline favicon, and GhostMark", () => {
    expect(DASHBOARD_PAGE_HTML).toContain("--bg-sky: #0b1026;");
    expect(DASHBOARD_PAGE_HTML).toContain("--lantern: #f5b841;");
    expect(DASHBOARD_PAGE_HTML).toContain("data:font/woff2;base64,");
    expect(DASHBOARD_PAGE_HTML).toContain(
      'rel="icon" type="image/svg+xml" href="data:image/svg+xml,',
    );
    expect(DASHBOARD_PAGE_HTML).toContain('class="ghost-mark"');
    expect(DASHBOARD_PAGE_HTML).toContain('class="departure-bar"');
  });

  it("loads no external stylesheet or font URLs", () => {
    const style = /<style>([\s\S]*?)<\/style>/.exec(DASHBOARD_PAGE_HTML)?.[1] ?? "";
    expect(style).not.toMatch(/https?:\/\//i);
  });
});

describe("DASHBOARD_PAGE_HTML: safeHref and in-flight control state (TJ-2215)", () => {
  it("blocks javascript: and data: URLs in external links", () => {
    const script = /<script>([\s\S]*?)<\/script>/.exec(DASHBOARD_PAGE_HTML)?.[1];
    if (script === undefined) throw new Error("the page has no script block");
    const listEl = { innerHTML: "", addEventListener: () => {}, focus: () => {} };
    const ctx = vm.createContext({
      location: { search: "" },
      URLSearchParams,
      URL,
      document: { getElementById: () => listEl },
      fetch: async () => ({ ok: true, json: async () => ({ ghostrails: [] }) }),
      setInterval: () => {},
      alert: () => {},
    }) as PageContext & vm.Context;
    vm.runInContext(script, ctx);

    const cache = vm.runInContext("prStatus", ctx) as Map<string, unknown>;
    cache.set(JSON.stringify(["/repos/demo", "abcdef1234567890"]), {
      available: true,
      state: "open",
      checks: [
        { name: "lint", status: "completed", conclusion: "success", url: "javascript:alert(3)" },
      ],
    });

    ctx.render([
      ghostrail([
        row({
          url: "javascript:alert(1)",
          prUrl: "data:text/html,<script>alert(2)</script>",
          artifacts: [],
        }),
      ]),
    ]);
    ctx.toggle("/repos/demo", "abcdef1234567890", "t-0-0");
    const html = listEl.innerHTML;
    expect(html).not.toContain("href='javascript:");
    expect(html).not.toContain("href='data:");
    expect(html).toContain("Fix the thing");
    expect(html).toContain("lint");
  });

  it("preserves watchPending, mergeState, releaseState, and ciFixPending across re-renders", async () => {
    let resolveWatch: (() => void) | undefined;
    let resolveMerge: (() => void) | undefined;
    let resolveRelease: (() => void) | undefined;
    let resolveCiFix: (() => void) | undefined;

    const script = /<script>([\s\S]*?)<\/script>/.exec(DASHBOARD_PAGE_HTML)?.[1];
    if (script === undefined) throw new Error("the page has no script block");
    const listeners: Record<string, (e: { target: unknown }) => unknown> = {};
    const listEl = {
      innerHTML: "",
      addEventListener: (type: string, fn: (e: { target: unknown }) => unknown) => {
        listeners[type] = fn;
      },
      focus: () => {},
    };
    const ctx = vm.createContext({
      location: { search: "" },
      URLSearchParams,
      URL,
      document: { getElementById: () => listEl },
      fetch: async (url: string) => {
        if (url.startsWith("/api/watch")) {
          await new Promise<void>((r) => {
            resolveWatch = r;
          });
          return {
            ok: true,
            json: async () => ({
              ghostrails: [ghostrail([row()], { watch: false, releaseEnabled: true })],
            }),
          };
        }
        if (url.startsWith("/api/merge")) {
          await new Promise<void>((r) => {
            resolveMerge = r;
          });
          return { ok: true, json: async () => ({ posted: true }) };
        }
        if (url.startsWith("/api/release")) {
          await new Promise<void>((r) => {
            resolveRelease = r;
          });
          return { ok: true, json: async () => ({ queued: true }) };
        }
        if (url.startsWith("/api/queue-ci-fix")) {
          await new Promise<void>((r) => {
            resolveCiFix = r;
          });
          return { ok: true, json: async () => ({ queued: true }) };
        }
        if (url.startsWith("/api/pr-status")) {
          return {
            ok: true,
            json: async () => ({
              available: true,
              state: "open",
              checks: [{ name: "ci", status: "completed", conclusion: "failure" }],
            }),
          };
        }
        return { ok: true, json: async () => ({ ghostrails: [] }) };
      },
      setInterval: () => {},
      alert: () => {},
    }) as PageContext & vm.Context;
    vm.runInContext(script, ctx);

    const g = ghostrail([row({ state: "done" })], { watch: true, releaseEnabled: true });
    const cache = vm.runInContext("prStatus", ctx) as Map<string, unknown>;
    cache.set(JSON.stringify(["/repos/demo", "abcdef1234567890"]), {
      available: true,
      state: "open",
      checks: [{ name: "ci", status: "completed", conclusion: "failure" }],
    });
    ctx.render([g]);
    ctx.toggle("/repos/demo", "abcdef1234567890", "t-0-0");

    // Start all four in-flight actions.
    const box = watchCheckbox("/repos/demo", false);
    const watchDone = listeners.change?.({ target: box });
    const mergeBtn = {
      disabled: false,
      parentElement: { querySelector: () => ({ textContent: "" }) },
    };
    const postMerge = vm.runInContext("postMerge", ctx) as (
      p: string,
      id: string,
      b: unknown,
    ) => Promise<void>;
    const mergeDone = postMerge("/repos/demo", "abcdef1234567890", mergeBtn);

    const releaseBtn = { disabled: false, nextElementSibling: { textContent: "" } };
    const postRelease = vm.runInContext("postRelease", ctx) as (
      p: string,
      b: unknown,
    ) => Promise<void>;
    const releaseDone = postRelease("/repos/demo", releaseBtn);

    const fixBtn = { disabled: false };
    const queueCiFix = vm.runInContext("queueCiFix", ctx) as (
      p: string,
      id: string,
      b: unknown,
    ) => Promise<void>;
    const ciFixDone = queueCiFix("/repos/demo", "abcdef1234567890", fixBtn);

    // Simulate a background poll re-render while all actions are in flight.
    ctx.render([g]);
    const midHtml = listEl.innerHTML;
    expect(midHtml).toContain("checked disabled data-path='/repos/demo'");
    expect(midHtml).toContain("posting…");
    expect(midHtml).toContain("queuing…");
    expect(midHtml).toContain(
      "class='merge-btn' type='button' data-path='/repos/demo' data-run='abcdef1234567890' disabled",
    );
    expect(midHtml).toContain("class='release-btn' type='button' data-path='/repos/demo' disabled");
    expect(midHtml).toContain(
      "class='fix-ci' data-path='/repos/demo' data-run='abcdef1234567890' disabled>fix CI</button>",
    );

    // Let all four actions finish, then re-render again.
    resolveWatch?.();
    resolveMerge?.();
    resolveRelease?.();
    resolveCiFix?.();
    await Promise.all([watchDone, mergeDone, releaseDone, ciFixDone]);

    ctx.render([ghostrail([row({ state: "done" })], { watch: false, releaseEnabled: true })]);
    const finalHtml = listEl.innerHTML;
    expect(finalHtml).toContain("posted — the next respond pass will pick it up");
    expect(finalHtml).toContain("queued — the next watch tick will cut it");
    expect(finalHtml).toContain("disabled>queued</button>");
  });

  it("ignores a stale in-flight load() that resolves after a confirmed watch toggle", async () => {
    let resolveStaleLoad: (() => void) | undefined;
    let loadCalls = 0;

    const script = /<script>([\s\S]*?)<\/script>/.exec(DASHBOARD_PAGE_HTML)?.[1];
    if (script === undefined) throw new Error("the page has no script block");
    const listeners: Record<string, (e: { target: unknown }) => unknown> = {};
    const listEl = {
      innerHTML: "",
      addEventListener: (type: string, fn: (e: { target: unknown }) => unknown) => {
        listeners[type] = fn;
      },
      focus: () => {},
    };
    const ctx = vm.createContext({
      location: { search: "" },
      URLSearchParams,
      URL,
      document: { getElementById: () => listEl },
      fetch: async (url: string) => {
        if (url === "/api/ghostrails") {
          loadCalls += 1;
          if (loadCalls === 1) {
            await new Promise<void>((r) => {
              resolveStaleLoad = r;
            });
          }
          return { ok: true, json: async () => ({ ghostrails: [ghostrail([], { watch: true })] }) };
        }
        if (url === "/api/watch") {
          return {
            ok: true,
            json: async () => ({ ghostrails: [ghostrail([], { watch: false })] }),
          };
        }
        return { ok: true, json: async () => ({ ghostrails: [] }) };
      },
      setInterval: () => {},
      alert: () => {},
    });
    vm.runInContext(script, ctx);

    // User confirms watch=false while the initial load() is still in flight.
    const box = watchCheckbox("/repos/demo", false);
    await listeners.change?.({ target: box });
    expect(listEl.innerHTML).not.toContain("checked");

    // Stale load() resolves with watch=true; it must be discarded.
    resolveStaleLoad?.();
    await new Promise((r) => setTimeout(r, 20));
    expect(listEl.innerHTML).not.toContain("checked");
  });

  it("does not starve refreshLogs() when slow /api/runs or /api/pr-status outlasts the poll interval", async () => {
    let resolveSlowPrStatus: (() => void) | undefined;
    let ghostrailFetches = 0;
    let logFetches = 0;
    let loadTick: (() => void) | undefined;

    const script = /<script>([\s\S]*?)<\/script>/.exec(DASHBOARD_PAGE_HTML)?.[1];
    if (script === undefined) throw new Error("the page has no script block");
    const listEl = { innerHTML: "", addEventListener: () => {}, focus: () => {} };
    const ctx = vm.createContext({
      location: { search: "" },
      URLSearchParams,
      URL,
      document: { getElementById: () => listEl },
      fetch: async (url: string) => {
        if (url === "/api/ghostrails") {
          ghostrailFetches += 1;
          return {
            ok: true,
            json: async () => ({ ghostrails: [ghostrail([row({ state: "done", prNumber: 7 })])] }),
          };
        }
        if (url.startsWith("/api/runs")) {
          return {
            ok: true,
            json: async () => ({
              name: "demo",
              path: "/repos/demo",
              runs: [row({ state: "done", prNumber: 7 })],
              total: 1,
            }),
          };
        }
        if (url.startsWith("/api/pr-status")) {
          await new Promise<void>((r) => {
            resolveSlowPrStatus = r;
          });
          return { ok: true, json: async () => ({ available: true, state: "open", checks: [] }) };
        }
        if (url.startsWith("/api/log")) {
          logFetches += 1;
          return { ok: true, json: async () => ({ lines: ["tick ok"], total: 1 }) };
        }
        throw new Error(`unexpected fetch ${url}`);
      },
      setInterval: (fn: () => void, ms: number) => {
        if (ms === 10000) loadTick = fn;
      },
      alert: () => {},
    });
    vm.runInContext(script, ctx);

    // Wait until load() is blocked inside refreshPrStatus().
    await new Promise((r) => setTimeout(r, 15));
    expect(ghostrailFetches).toBe(1);
    expect(resolveSlowPrStatus).toBeDefined();

    // Simulate overlapping 10s interval ticks while load() is still in flight.
    loadTick?.();
    loadTick?.();
    await new Promise((r) => setTimeout(r, 15));
    expect(ghostrailFetches).toBe(1);

    // Once pr-status resolves, refreshLogs() must still run to completion.
    resolveSlowPrStatus?.();
    await new Promise((r) => setTimeout(r, 20));
    expect(logFetches).toBe(1);
  });
});
