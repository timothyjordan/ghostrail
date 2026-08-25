import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { PAGE_HTML } from "../../src/board/page.js";
import type { RunRow } from "../../src/store/events.js";
import { IN_PROGRESS_STATE } from "../../src/store/index.js";

describe("PAGE_HTML", () => {
  it("falls back to the shared in-progress label for a run with no state", () => {
    expect(PAGE_HTML).toContain(`r.state || ${JSON.stringify(IN_PROGRESS_STATE)}`);
  });
});

/**
 * `detailBodyHtml`, run in a vm over a minimal DOM/fetch stub.
 *
 * The board page ships as one inline string with no exports, so the only way
 * to exercise its rendering logic is to run the script and read back the
 * global function it declares. The stub only supplies what the script touches
 * at load time (it calls `refresh()` immediately); nothing here drives the
 * page interactively.
 *
 * Claims come from `specs/run-detail-still-running.spec.md`.
 */
function loadDetailBodyHtml(): (row: RunRow) => string {
  const script = /<script>([\s\S]*?)<\/script>/.exec(PAGE_HTML)?.[1];
  if (script === undefined) throw new Error("the page has no script block");

  const stubEl = () => ({ innerHTML: "", addEventListener: () => {}, checked: false });
  const rows = stubEl();
  const stats = stubEl();
  const running = stubEl();
  const ctx = vm.createContext({
    document: {
      getElementById: (id: string) => ({ rows, stats, running })[id] ?? stubEl(),
      querySelector: () => null,
    },
    fetch: async (url: string) => ({
      ok: true,
      json: async () => {
        if (url.includes("api/runs")) return [];
        if (url.includes("api/stats")) return { total: 0, successRate: 0, prCount: 0 };
        if (url.includes("api/control")) return { enabled: false };
        return {};
      },
    }),
    setInterval: () => {},
  });
  vm.runInContext(script, ctx);
  return vm.runInContext("detailBodyHtml", ctx);
}

/** `rowHtml` out of the same page script, for the summary-line claims. */
function loadRowHtml(): (row: RunRow) => string {
  const script = /<script>([\s\S]*?)<\/script>/.exec(PAGE_HTML)?.[1];
  if (script === undefined) throw new Error("the page has no script block");
  const stubEl = () => ({ innerHTML: "", addEventListener: () => {}, checked: false });
  const ctx = vm.createContext({
    document: { getElementById: () => stubEl(), querySelector: () => null },
    fetch: async () => ({ ok: true, json: async () => [] }),
    setInterval: () => {},
  });
  vm.runInContext(script, ctx);
  return vm.runInContext("rowHtml", ctx);
}

function row(partial: Partial<RunRow> = {}): RunRow {
  return {
    schemaVersion: 1,
    runId: "r",
    gate: [],
    artifacts: [],
    events: 1,
    startedAt: Date.parse("2026-08-20T10:00:00Z"),
    ...partial,
  };
}

describe("detailBodyHtml", () => {
  it("says when a finished run finished", () => {
    const html = loadDetailBodyHtml()(row({ finishedAt: Date.parse("2026-08-20T10:04:00Z") }));
    expect(html).toContain(", finished ");
    expect(html).not.toContain(", still running");
  });

  it("says a run with no finish time is still running, not a dangling 'finished'", () => {
    const html = loadDetailBodyHtml()(row({ finishedAt: undefined }));
    expect(html).toContain(", still running");
    expect(html).not.toContain(", finished");
  });
});

/**
 * Oracle: TJ-1676. A failed row's reason belongs on the summary line, not only
 * behind a twirl nobody thinks to click.
 */
describe("rowHtml: the failure reason on the summary line", () => {
  it("shows the error for a failed run without expanding anything", () => {
    const html = loadRowHtml()(
      row({ state: "failed", error: "git checkout failed: pathspec did not match" }),
    );
    expect(html).toContain("git checkout failed: pathspec did not match");
  });

  it("adds nothing for a run that carries no error", () => {
    const html = loadRowHtml()(row({ state: "done", summary: "shipped it" }));
    expect(html).not.toContain("row-err");
  });

  it("truncates a long error but keeps the whole thing on hover", () => {
    const long = "x".repeat(400);
    const html = loadRowHtml()(row({ state: "failed", error: long }));
    expect(html).toContain("…");
    expect(html).toContain(`title='${long}'`);
  });

  it("flattens a multi-line error onto one line", () => {
    const html = loadRowHtml()(row({ state: "failed", error: "line one\nline two" }));
    expect(html).toContain("line one line two");
  });

  it("escapes an error so it cannot inject markup into the table", () => {
    const html = loadRowHtml()(row({ state: "failed", error: "<img src=x onerror=alert(1)>" }));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });
});

/**
 * Oracle: TJ-1676, refined. The panel shows the latest pass in its own fields
 * and the earlier ones as history, so a comment posted two passes ago is still
 * readable.
 */
describe("detailBodyHtml: earlier passes", () => {
  const entry = (over: Record<string, unknown> = {}) => ({
    ts: Date.parse("2026-08-20T10:00:00Z"),
    state: "done",
    summary: "shipped the thing",
    ...over,
  });

  it("shows nothing extra for a run with a single outcome", () => {
    const html = loadDetailBodyHtml()(
      row({ state: "done", summary: "shipped it", outcomes: [entry()] }),
    );
    expect(html).not.toContain("Earlier passes");
  });

  it("keeps an earlier pass's comment visible after a later pass fails", () => {
    const html = loadDetailBodyHtml()(
      row({
        state: "failed",
        error: "git checkout failed",
        outcomes: [
          entry({ summary: "Adds a pre-alpha stability warning" }),
          entry({
            ts: Date.parse("2026-08-25T10:00:00Z"),
            state: "failed",
            error: "git checkout failed",
            summary: undefined,
          }),
        ],
      }),
    );
    expect(html).toContain("Earlier passes");
    expect(html).toContain("Adds a pre-alpha stability warning");
  });

  it("puts the latest failure in the row's own Error field, not in history", () => {
    const html = loadDetailBodyHtml()(
      row({
        state: "failed",
        error: "the newest failure",
        outcomes: [
          entry(),
          entry({ state: "failed", error: "the newest failure", summary: undefined }),
        ],
      }),
    );
    const errorAt = html.indexOf("<b>Error</b>");
    const historyAt = html.indexOf("Earlier passes");
    expect(errorAt).toBeGreaterThan(-1);
    expect(historyAt).toBeGreaterThan(errorAt);
  });

  it("renders nothing for a row stored before history existed", () => {
    const html = loadDetailBodyHtml()(row({ state: "done", summary: "old row" }));
    expect(html).not.toContain("Earlier passes");
  });

  it("escapes an earlier pass's text", () => {
    const html = loadDetailBodyHtml()(
      row({
        state: "failed",
        error: "boom",
        outcomes: [
          entry({ summary: "<img src=x onerror=alert(1)>" }),
          entry({ state: "failed", error: "boom", summary: undefined }),
        ],
      }),
    );
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });
});
