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
  goToPage(path: string, action: "first" | "prev" | "next" | "last"): Promise<void>;
  setPageSize(path: string, size: number): Promise<void>;
}

/**
 * `runsByPath` stubs `GET /api/runs?path=<path>`, the fetch pagination makes
 * the first time a section pages off its default view (TJ-1697). Omitted for
 * a path, it answers with no runs, matching a ghostrail nothing paginated.
 */
function loadPage(runsByPath: Record<string, unknown[]> = {}): {
  ctx: PageContext & vm.Context;
  html: () => string;
  fetchCalls: string[];
} {
  const script = /<script>([\s\S]*?)<\/script>/.exec(DASHBOARD_PAGE_HTML)?.[1];
  if (script === undefined) throw new Error("the page has no script block");

  // Only what the script touches. `focus` matters: the page moves focus back to
  // the twirl it re-rendered away, and a stub without it throws.
  const listEl = { innerHTML: "", addEventListener: () => {}, focus: () => {} };
  const fetchCalls: string[] = [];
  const ctx = vm.createContext({
    location: { search: "" },
    URLSearchParams,
    document: { getElementById: () => listEl },
    // The page loads on script end; answer with an empty registry so the
    // constructed state under test is only what the test renders.
    fetch: async (url: string) => {
      fetchCalls.push(url);
      if (url.startsWith("/api/runs")) {
        const path = new URL(url, "http://x").searchParams.get("path") ?? "";
        return { ok: true, json: async () => ({ name: path, path, runs: runsByPath[path] ?? [] }) };
      }
      // The script's own load() fires an /api/ghostrails request as soon as
      // it runs, unprompted by any test. Left resolving with an empty
      // registry (as before pagination existed), an `await` anywhere in a
      // test gives that pending promise a turn, and it repaints over
      // whatever the test just rendered with "No ghostrails registered".
      // Every test here drives `render`/`goToPage`/`setPageSize` directly, so
      // nothing needs that request to ever resolve.
      return new Promise(() => {});
    },
    setInterval: () => {},
    alert: () => {},
  });
  vm.runInContext(script, ctx);
  return { ctx: ctx as PageContext & vm.Context, html: () => listEl.innerHTML, fetchCalls };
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

function ghostrail(runs: RunRow[], path = "/repos/demo") {
  return {
    name: "demo",
    path,
    watch: true,
    added: "2026-01-01",
    health: "ok",
    state: "active",
    runs,
  };
}

/** `count` distinct rows, newest (index 0) first, for pagination fixtures. */
function manyRuns(count: number): RunRow[] {
  return Array.from({ length: count }, (_, i) => row({ runId: `run-${i}`, title: `Run ${i}` }));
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
    expect(html).toContain("<td>Fix the thing</td>");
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
 * Pagination controls on each ghostrail section (TJ-1697).
 *
 * Claims come from `specs/dashboard-run-pagination.spec.md`: the default page
 * renders from the listing with no fetch, paging off it fetches the whole
 * history once and caches it, prev/first are disabled on the first page,
 * next/last are disabled once the section is known to be on its last page
 * (a heuristic before the fetch, exact after), and paging state survives a
 * re-render the way `expanded` already does.
 */
describe("the dashboard page's pagination", () => {
  it("shows no pagination controls for a ghostrail with no runs", () => {
    const page = loadPage();
    page.ctx.render([ghostrail([])]);
    expect(page.html()).not.toContain("pager");
  });

  it("renders a page-size dropdown with 5, 10, 15, 20, 25, 30, defaulting to 5", () => {
    const page = loadPage();
    page.ctx.render([ghostrail(manyRuns(5).slice(0, 5))]);
    const html = page.html();
    expect(html).toContain("class='page-size'");
    for (const size of [5, 10, 15, 20, 25, 30]) {
      expect(html).toContain(`<option value='${size}'`);
    }
    expect(html).toContain("<option value='5' selected>");
  });

  it("disables prev and first on the default page, with no fetch", () => {
    const page = loadPage();
    page.ctx.render([ghostrail(manyRuns(5))]);
    const html = page.html();
    expect(html).toMatch(/data-action='first' disabled/);
    expect(html).toMatch(/data-action='prev' disabled/);
    expect(page.fetchCalls.filter((u) => u.startsWith("/api/runs?path="))).toEqual([]);
  });

  it("disables next and last when the ghostrail has fewer runs than a full page", () => {
    const page = loadPage();
    page.ctx.render([ghostrail(manyRuns(3))]);
    const html = page.html();
    expect(html).toMatch(/data-action='next' disabled/);
    expect(html).toMatch(/data-action='last' disabled/);
    expect(html).toContain("1-3");
  });

  it("enables next and last when a full page might be hiding more, before any fetch", () => {
    const page = loadPage();
    page.ctx.render([ghostrail(manyRuns(5))]);
    const html = page.html();
    expect(html).not.toMatch(/data-action='next' disabled/);
    expect(html).not.toMatch(/data-action='last' disabled/);
  });

  it("fetches the whole history once and shows the next page", async () => {
    const path = "/repos/demo";
    const all = manyRuns(12);
    const page = loadPage({ [path]: all });
    page.ctx.render([ghostrail(all.slice(0, 5), path)]);

    await page.ctx.goToPage(path, "next");
    const html = page.html();

    expect(page.fetchCalls.some((u) => u.startsWith("/api/runs?path="))).toBe(true);
    expect(html).toContain("Run 5");
    expect(html).toContain("Run 9");
    expect(html).not.toContain("Run 0<");
    expect(html).toContain("6-10 of 12");
    // prev/first are live again now that the section knows its history.
    expect(html).not.toMatch(/data-action='prev' disabled/);
    expect(html).not.toMatch(/data-action='first' disabled/);
  });

  it("jumps to the last page, disabling next and last there", async () => {
    const path = "/repos/demo";
    const all = manyRuns(12);
    const page = loadPage({ [path]: all });
    page.ctx.render([ghostrail(all.slice(0, 5), path)]);

    await page.ctx.goToPage(path, "last");
    const html = page.html();

    expect(html).toContain("Run 10");
    expect(html).toContain("Run 11");
    expect(html).toContain("11-12 of 12");
    expect(html).toMatch(/data-action='next' disabled/);
    expect(html).toMatch(/data-action='last' disabled/);
  });

  it("changes the page size, resetting to the first page of the new size", async () => {
    const path = "/repos/demo";
    const all = manyRuns(12);
    const page = loadPage({ [path]: all });
    page.ctx.render([ghostrail(all.slice(0, 5), path)]);

    await page.ctx.setPageSize(path, 10);
    const html = page.html();

    expect(html).toContain("Run 0");
    expect(html).toContain("Run 9");
    expect(html).not.toContain("Run 10<");
    expect(html).toContain("1-10 of 12");
    expect(html).toContain("<option value='10' selected>");
  });

  it("fetches only once across several page moves", async () => {
    const path = "/repos/demo";
    const all = manyRuns(12);
    const page = loadPage({ [path]: all });
    page.ctx.render([ghostrail(all.slice(0, 5), path)]);

    await page.ctx.goToPage(path, "next");
    await page.ctx.goToPage(path, "next");
    await page.ctx.goToPage(path, "prev");

    const runsFetches = page.fetchCalls.filter((u) => u.startsWith("/api/runs?path="));
    expect(runsFetches).toHaveLength(1);
  });

  it("keeps a section's page across a re-render, the same way expanded rows survive one", async () => {
    const path = "/repos/demo";
    const all = manyRuns(12);
    const page = loadPage({ [path]: all });
    page.ctx.render([ghostrail(all.slice(0, 5), path)]);
    await page.ctx.goToPage(path, "next");

    // A poll re-render with a fresh listing snapshot (as the 10s interval sends).
    page.ctx.render([ghostrail(all.slice(0, 5), path)]);
    const html = page.html();
    expect(html).toContain("Run 5");
    expect(html).toContain("6-10 of 12");
  });

  it("renders the listing's own runs again once paged back to the default page", async () => {
    const path = "/repos/demo";
    const all = manyRuns(12);
    const page = loadPage({ [path]: all });
    page.ctx.render([ghostrail(all.slice(0, 5), path)]);
    await page.ctx.goToPage(path, "next");

    // A newer run has since appeared at the front of the live listing.
    const freshest = row({ runId: "run-new", title: "Run new" });
    page.ctx.render([ghostrail([freshest, ...all.slice(0, 4)], path)]);
    await page.ctx.setPageSize(path, 5);
    const html = page.html();

    expect(html).toContain("Run new");
  });

  it("keeps an exact disabled next/last after paging for a ghostrail with exactly a full page", async () => {
    const path = "/repos/demo";
    const five = manyRuns(5);
    const page = loadPage({ [path]: five });
    page.ctx.render([ghostrail(five, path)]);

    // Clamps back to the one and only page, but the fetch it triggered now
    // knows the true total, so next/last read as exhausted rather than
    // reverting to "maybe more".
    await page.ctx.goToPage(path, "next");
    const html = page.html();

    expect(html).toContain("1-5 of 5");
    expect(html).toMatch(/data-action='next' disabled/);
    expect(html).toMatch(/data-action='last' disabled/);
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
