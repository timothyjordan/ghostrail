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
