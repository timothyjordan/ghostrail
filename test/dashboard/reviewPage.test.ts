import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { REVIEW_PAGE_HTML } from "../../src/dashboard/review-page.js";
import type { RunRow } from "../../src/store/events.js";

/**
 * The review page's script, run in a vm over a DOM stub, the same approach
 * `test/dashboard/page.test.ts` uses for the main dashboard page (see its
 * doc comment for why: the page ships as one inline string, so nothing about
 * it is importable, and a vm plus the handful of DOM calls the script
 * actually makes exercises the real rendering rather than asserting on the
 * template).
 *
 * Claims come from `specs/dashboard-review-mode.spec.md`. Clicking Prev/Next
 * and the merge button (real click events, real button elements) is left to
 * `e2e/dashboard-review.spec.ts`, which drives the page in a real browser;
 * this file covers `load()`'s rendering for a given `location.search` —
 * which run opens by default, boundary Prev/Next disabling, the merge
 * button's presence, and escaping — without simulating a click.
 */

interface StubElement {
  innerHTML: string;
  textContent: string;
  disabled: boolean;
  hidden: boolean;
  addEventListener: () => void;
}

interface Elements {
  [id: string]: StubElement;
}

interface PageContext {
  load(): Promise<void>;
}

/** The `/api/runs` response the stubbed fetch answers with. */
interface RunsResponse {
  name: string;
  path?: string;
  runs: RunRow[];
}

function loadPage(
  search: string,
  response: RunsResponse,
): { ctx: PageContext & vm.Context; elements: Elements; fetchCalls: string[] } {
  const script = /<script>([\s\S]*?)<\/script>/.exec(REVIEW_PAGE_HTML)?.[1];
  if (script === undefined) throw new Error("the page has no script block");

  const elements: Elements = {};
  const el = (id: string): StubElement => {
    const existing = elements[id];
    if (existing !== undefined) return existing;
    const created: StubElement = {
      innerHTML: "",
      textContent: "",
      disabled: false,
      hidden: false,
      addEventListener: () => {},
    };
    elements[id] = created;
    return created;
  };

  const fetchCalls: string[] = [];
  const ctx = vm.createContext({
    location: { search, pathname: "/review" },
    history: { replaceState: () => {} },
    URLSearchParams,
    document: { getElementById: el },
    fetch: async (url: string) => {
      fetchCalls.push(url);
      return { ok: true, json: async () => response };
    },
    setInterval: () => {},
    console,
  });
  vm.runInContext(script, ctx);
  return { ctx: ctx as PageContext & vm.Context, elements, fetchCalls };
}

const NEW_TAB = " target='_blank' rel='noopener noreferrer'";
const ISSUE_URL = "https://linear.app/x/issue/TJ-9";
const STARTED = Date.parse("2026-08-20T10:00:00Z");

function row(partial: Partial<RunRow> = {}): RunRow {
  return {
    schemaVersion: 1,
    runId: "run-1",
    itemId: "TJ-1",
    title: "A run",
    state: "done",
    gate: [],
    artifacts: [],
    events: 3,
    ...partial,
  };
}

describe("the review page", () => {
  it("opens the newest run by default, with Prev disabled and Next enabled", async () => {
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fdemo", {
      name: "demo",
      runs: [
        row({ runId: "run-newest", title: "Newest" }),
        row({ runId: "run-oldest", title: "Oldest" }),
      ],
    });
    await ctx.load();

    expect(elements.body?.innerHTML).toContain("Newest");
    expect(elements.body?.innerHTML).not.toContain("Oldest");
    expect(elements.pos?.textContent).toBe("run 1 of 2");
    expect(elements.prev?.disabled).toBe(true);
    expect(elements.next?.disabled).toBe(false);
    expect(elements.nav?.hidden).toBe(false);
  });

  it("opens the run named by ?run= instead of the newest", async () => {
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fdemo&run=run-oldest", {
      name: "demo",
      runs: [
        row({ runId: "run-newest", title: "Newest" }),
        row({ runId: "run-oldest", title: "Oldest" }),
      ],
    });
    await ctx.load();

    expect(elements.body?.innerHTML).toContain("Oldest");
    expect(elements.pos?.textContent).toBe("run 2 of 2");
    expect(elements.prev?.disabled).toBe(false);
    expect(elements.next?.disabled).toBe(true);
  });

  it("falls back to the newest run when ?run= names a run the ghostrail does not have", async () => {
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fdemo&run=nope", {
      name: "demo",
      runs: [
        row({ runId: "run-newest", title: "Newest" }),
        row({ runId: "run-oldest", title: "Oldest" }),
      ],
    });
    await ctx.load();

    expect(elements.body?.innerHTML).toContain("Newest");
    expect(elements.pos?.textContent).toBe("run 1 of 2");
  });

  it("shows a no-runs state and hides Prev/Next for a ghostrail with no runs", async () => {
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fempty", { name: "empty", runs: [] });
    await ctx.load();

    expect(elements.body?.innerHTML).toContain("no runs yet");
    expect(elements.nav?.hidden).toBe(true);
  });

  it("shows the merge button when the current run has a PR", async () => {
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fdemo", {
      name: "demo",
      runs: [row({ runId: "run-1", prNumber: 7, prUrl: "https://github.com/o/r/pull/7" })],
    });
    await ctx.load();

    expect(elements.body?.innerHTML).toContain("class='merge-btn'");
    expect(elements.body?.innerHTML).toContain("resolve conflicts and merge");
    expect(elements.body?.innerHTML).toContain("data-run='run-1'");
  });

  it("shows no merge button when the current run has no PR", async () => {
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fdemo", {
      name: "demo",
      runs: [row({ runId: "run-1" })],
    });
    await ctx.load();

    expect(elements.body?.innerHTML).not.toContain("merge-btn");
  });

  it("links the title and the item to the run's url (TJ-1653)", async () => {
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fdemo", {
      name: "demo",
      runs: [row({ runId: "run-1", itemId: "TJ-9", title: "Fix the thing", url: ISSUE_URL })],
    });
    await ctx.load();

    const html = elements.body?.innerHTML ?? "";
    expect(html).toContain(`<a href='${ISSUE_URL}'${NEW_TAB}>Fix the thing</a>`);
    expect(html).toContain(`<a href='${ISSUE_URL}'${NEW_TAB}>TJ-9</a>`);
  });

  it("leaves the item as plain text when the run has no url", async () => {
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fdemo", {
      name: "demo",
      runs: [row({ runId: "run-1", itemId: "TJ-9", title: "Fix the thing", url: undefined })],
    });
    await ctx.load();

    const html = elements.body?.innerHTML ?? "";
    expect(html).toContain("Fix the thing");
    expect(html).not.toContain("<a href=");
  });

  it("opens every link it renders in a new tab (TJ-1653)", async () => {
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fdemo", {
      name: "demo",
      runs: [
        row({
          runId: "run-1",
          url: ISSUE_URL,
          prNumber: 7,
          prUrl: "https://github.com/o/r/pull/7",
          artifacts: [{ name: "transcript.txt", hash: "a".repeat(64) }],
        }),
      ],
    });
    await ctx.load();

    const anchors = (elements.body?.innerHTML ?? "").match(/<a [^>]*>/g) ?? [];
    expect(anchors.length).toBeGreaterThan(0);
    for (const a of anchors) {
      expect(a).toContain("target='_blank'");
      expect(a).toContain("rel='noopener noreferrer'");
    }
  });

  it("says when a finished run finished", async () => {
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fdemo", {
      name: "demo",
      runs: [row({ runId: "run-1", startedAt: STARTED, finishedAt: STARTED + 60_000 })],
    });
    await ctx.load();

    const html = elements.body?.innerHTML ?? "";
    expect(html).toContain(", finished ");
    expect(html).not.toContain(", still running");
  });

  it("says a run with no finish time is still running, not a dangling 'finished' (TJ-1650)", async () => {
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fdemo", {
      name: "demo",
      runs: [row({ runId: "run-1", startedAt: STARTED, finishedAt: undefined })],
    });
    await ctx.load();

    const html = elements.body?.innerHTML ?? "";
    expect(html).toContain(", still running");
    expect(html).not.toContain(", finished");
  });

  it("escapes run text rather than rendering it as markup", async () => {
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fxss", {
      name: "xss",
      runs: [row({ runId: "r1", error: "<img src=x onerror=alert(1)>" })],
    });
    await ctx.load();

    expect(elements.body?.innerHTML).not.toContain("<img src=x");
    expect(elements.body?.innerHTML).toContain("&lt;img src=x");
  });

  it("requests only the one ghostrail's runs, never a fleet-wide listing", async () => {
    // The script calls `load()` once on its own at parse time, in addition
    // to the explicit call below, so at least one call is expected — the
    // claim under test is what every call names, not how many there are.
    const { ctx, fetchCalls } = loadPage("?path=%2Frepos%2Fdemo", { name: "demo", runs: [row()] });
    await ctx.load();
    expect(fetchCalls.length).toBeGreaterThan(0);
    for (const call of fetchCalls) {
      expect(call).toContain("/api/runs?path=%2Frepos%2Fdemo");
      expect(call).not.toContain("/api/ghostrails");
    }
  });
});

describe("the review page's in-progress label", () => {
  it("falls back to the shared in-progress label, matching the board and the dashboard", () => {
    expect(REVIEW_PAGE_HTML).toContain('r.state || "in-progress"');
  });
});

/** Contract: specs/dashboard-ghostrail-style.spec.md, Part 1. */
describe("REVIEW_PAGE_HTML: ghostrail.dev Lantern Signal Station theme", () => {
  it("includes the dark theme tokens, bundled fonts, inline favicon, and GhostMark", () => {
    expect(REVIEW_PAGE_HTML).toContain("--bg-sky: #0b1026;");
    expect(REVIEW_PAGE_HTML).toContain("--lantern: #f5b841;");
    expect(REVIEW_PAGE_HTML).toContain("data:font/woff2;base64,");
    expect(REVIEW_PAGE_HTML).toContain('rel="icon" type="image/svg+xml" href="data:image/svg+xml,');
    expect(REVIEW_PAGE_HTML).toContain('class="ghost-mark"');
    expect(REVIEW_PAGE_HTML).toContain('class="departure-bar"');
  });

  it("loads no external stylesheet or font URLs", () => {
    const style = /<style>([\s\S]*?)<\/style>/.exec(REVIEW_PAGE_HTML)?.[1] ?? "";
    expect(style).not.toMatch(/https?:\/\//i);
  });
});

/**
 * Claims come from specs/review-needs-action.spec.md (TJ-1677): review mode
 * pages through only the runs that need a person, not every run in the
 * ghostrail's history.
 */
describe("the review page's needs-action filter", () => {
  it("skips a run that is still in progress (no terminal state)", async () => {
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fdemo", {
      name: "demo",
      runs: [
        row({ runId: "run-running", title: "Still going", state: undefined }),
        row({ runId: "run-done", title: "Ready to merge", state: "done" }),
      ],
    });
    await ctx.load();

    expect(elements.body?.innerHTML).toContain("Ready to merge");
    expect(elements.body?.innerHTML).not.toContain("Still going");
    expect(elements.pos?.textContent).toBe("run 1 of 1");
  });

  it("skips a skipped run: nothing was done, and the next tick retries on its own", async () => {
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fdemo", {
      name: "demo",
      runs: [
        row({ runId: "run-skipped", title: "Claim lost", state: "skipped" }),
        row({ runId: "run-done", title: "Ready to merge", state: "done" }),
      ],
    });
    await ctx.load();

    expect(elements.body?.innerHTML).toContain("Ready to merge");
    expect(elements.body?.innerHTML).not.toContain("Claim lost");
    expect(elements.pos?.textContent).toBe("run 1 of 1");
  });

  it("skips a triage row that decided no split was needed", async () => {
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fdemo", {
      name: "demo",
      runs: [
        row({ runId: "run-triage-noop", title: "No split needed", state: "noop", kind: "triage" }),
        row({ runId: "run-split", title: "Ready for approval", state: "split", kind: "triage" }),
      ],
    });
    await ctx.load();

    expect(elements.body?.innerHTML).toContain("Ready for approval");
    expect(elements.body?.innerHTML).not.toContain("No split needed");
    expect(elements.pos?.textContent).toBe("run 1 of 1");
  });

  it("keeps a fix-loop or respond noop: it was handed back to a human for a look", async () => {
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fdemo", {
      name: "demo",
      runs: [row({ runId: "run-noop", title: "Needs a look", state: "noop", kind: undefined })],
    });
    await ctx.load();

    expect(elements.body?.innerHTML).toContain("Needs a look");
    expect(elements.pos?.textContent).toBe("run 1 of 1");
  });

  it("keeps blocked, failed, done, responded, and triage split runs", async () => {
    const runs = [
      row({ runId: "r-blocked", title: "Blocked", state: "blocked" }),
      row({ runId: "r-failed", title: "Failed", state: "failed" }),
      row({ runId: "r-done", title: "Done", state: "done" }),
      row({ runId: "r-responded", title: "Responded", state: "responded" }),
      row({ runId: "r-split", title: "Split", state: "split", kind: "triage" }),
    ];
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fdemo", { name: "demo", runs });
    await ctx.load();

    expect(elements.pos?.textContent).toBe("run 1 of 5");
  });

  it("shows 'nothing needs your attention' when runs exist but none need action", async () => {
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fdemo", {
      name: "demo",
      runs: [
        row({ runId: "run-running", state: undefined }),
        row({ runId: "run-skipped", state: "skipped" }),
      ],
    });
    await ctx.load();

    expect(elements.body?.innerHTML).toContain("nothing needs your attention right now");
    expect(elements.body?.innerHTML).not.toContain("no runs yet");
    expect(elements.nav?.hidden).toBe(true);
  });

  it("falls back to the newest actionable run when ?run= names a run that no longer needs action", async () => {
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fdemo&run=run-skipped", {
      name: "demo",
      runs: [
        row({ runId: "run-skipped", title: "Skipped", state: "skipped" }),
        row({ runId: "run-done", title: "Ready to merge", state: "done" }),
      ],
    });
    await ctx.load();

    expect(elements.body?.innerHTML).toContain("Ready to merge");
    expect(elements.pos?.textContent).toBe("run 1 of 1");
  });

  it("blocks javascript: and data: URLs in external links", async () => {
    const { ctx, elements } = loadPage("?path=%2Frepos%2Fdemo", {
      name: "demo",
      runs: [
        row({
          runId: "run-xss",
          title: "Click me",
          url: "javascript:alert(1)",
          prNumber: 7,
          prUrl: "data:text/html,<script>alert(2)</script>",
        }),
      ],
    });
    await ctx.load();
    const html = elements.body?.innerHTML ?? "";
    expect(html).not.toContain("href='javascript:");
    expect(html).not.toContain("href='data:");
    expect(html).toContain("Click me");
  });
});
