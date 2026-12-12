import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { PAGE_HTML } from "../../src/board/page.js";
import type { RunRow } from "../../src/store/events.js";
import { IN_PROGRESS_STATE } from "../../src/store/index.js";
import { STABILITY_NOTICE } from "../../src/version.js";

describe("PAGE_HTML", () => {
  it("falls back to the shared in-progress label for a run with no state", () => {
    expect(PAGE_HTML).toContain(`r.state || ${JSON.stringify(IN_PROGRESS_STATE)}`);
  });
});

/** Contract: specs/stability-notice.spec.md, "The board carries it." */
describe("PAGE_HTML: the stability notice", () => {
  it("renders the stability notice", () => {
    expect(PAGE_HTML).toContain(STABILITY_NOTICE);
  });
});

/** Contract: specs/dashboard-ghostrail-style.spec.md, Part 1. */
describe("PAGE_HTML: ghostrail.dev Lantern Signal Station theme", () => {
  it("includes the dark theme tokens, bundled fonts, inline favicon, and GhostMark", () => {
    expect(PAGE_HTML).toContain("--bg-sky: #0b1026;");
    expect(PAGE_HTML).toContain("--lantern: #f5b841;");
    expect(PAGE_HTML).toContain("data:font/woff2;base64,");
    expect(PAGE_HTML).toContain('rel="icon" type="image/svg+xml" href="data:image/svg+xml,');
    expect(PAGE_HTML).toContain('class="ghost-mark"');
    expect(PAGE_HTML).toContain('class="departure-bar"');
  });

  it("loads no external stylesheet or font URLs", () => {
    const style = /<style>([\s\S]*?)<\/style>/.exec(PAGE_HTML)?.[1] ?? "";
    expect(style).not.toMatch(/https?:\/\//i);
  });
});

/**
 * The run/pause checkbox's `change` handler, run in a vm over a DOM stub.
 *
 * Claims come from `specs/checkbox-toggle-confirmed-only.spec.md`, not from
 * reading the script: the native flip must never stand past the handler that
 * observed it, the box reads `indeterminate` and `disabled` while the write
 * is outstanding, and it only ever settles on a value the server confirmed
 * (or the value it held before the click, on failure).
 */
interface CheckboxEl {
  checked: boolean;
  disabled: boolean;
  indeterminate: boolean;
  addEventListener(type: string, fn: () => void | Promise<void>): void;
}

type ControlResponse = { ok: boolean; json: () => Promise<{ enabled: boolean }> };

function loadBoardPage(opts: {
  initialEnabled?: boolean;
  postControl?: (body: { enabled: boolean }) => Promise<ControlResponse>;
}) {
  const running: CheckboxEl & { listeners: Record<string, () => void | Promise<void>> } = {
    checked: opts.initialEnabled ?? true,
    disabled: false,
    indeterminate: false,
    listeners: {},
    addEventListener(type, fn) {
      this.listeners[type] = fn;
    },
  };
  const rows = { innerHTML: "", addEventListener: () => {} };
  const stats = { innerHTML: "" };
  const elements: Record<string, unknown> = { running, rows, stats };

  const fetchImpl = async (url: string, init?: { method?: string; body?: string }) => {
    if (url === "api/runs") return { ok: true, json: async () => [] };
    if (url === "api/stats") {
      return { ok: true, json: async () => ({ total: 0, successRate: 0, prCount: 0 }) };
    }
    if (url === "api/control" && init?.method === "POST") {
      const body = JSON.parse(init.body ?? "{}") as { enabled: boolean };
      if (opts.postControl) return opts.postControl(body);
      return { ok: true, json: async () => body };
    }
    if (url === "api/control")
      return { ok: true, json: async () => ({ enabled: running.checked }) };
    throw new Error(`unexpected fetch ${url}`);
  };

  const script = /<script>([\s\S]*?)<\/script>/.exec(PAGE_HTML)?.[1];
  if (script === undefined) throw new Error("the page has no script block");

  const ctx = vm.createContext({
    document: { getElementById: (id: string) => elements[id] },
    fetch: fetchImpl,
    setInterval: () => {},
    JSON,
  });
  vm.runInContext(script, ctx);

  return { running };
}

describe("the run/pause checkbox", () => {
  it("undoes the native flip synchronously, before the request settles", () => {
    const { running } = loadBoardPage({ initialEnabled: true });
    // Simulate the browser's own click: it flips `checked` before `change` fires.
    running.checked = false;

    const settle = running.listeners.change?.();

    // Still inside the same synchronous turn as the click: the handler must
    // already have undone the flip, marked the box pending, and disabled it,
    // all before the network request has had any chance to resolve.
    expect(running.checked).toBe(true);
    expect(running.indeterminate).toBe(true);
    expect(running.disabled).toBe(true);

    return settle;
  });

  it("settles on the server's confirmed value, not the clicked one", async () => {
    const { running } = loadBoardPage({
      initialEnabled: true,
      postControl: async (body) => ({ ok: true, json: async () => ({ enabled: body.enabled }) }),
    });
    running.checked = false;

    await running.listeners.change?.();

    expect(running.checked).toBe(false);
    expect(running.indeterminate).toBe(false);
    expect(running.disabled).toBe(false);
  });

  it("reverts to the pre-click value on a failed write, never showing the clicked value", async () => {
    const { running } = loadBoardPage({
      initialEnabled: true,
      postControl: async () => ({ ok: false, json: async () => ({ enabled: false }) }),
    });
    running.checked = false;

    await running.listeners.change?.();

    expect(running.checked).toBe(true);
    expect(running.indeterminate).toBe(false);
    expect(running.disabled).toBe(false);
  });

  it("reverts to the pre-click value when the request itself throws", async () => {
    const { running } = loadBoardPage({
      initialEnabled: false,
      postControl: async () => {
        throw new Error("network error");
      },
    });
    running.checked = true;

    await running.listeners.change?.();

    expect(running.checked).toBe(false);
    expect(running.indeterminate).toBe(false);
    expect(running.disabled).toBe(false);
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

describe("PAGE_HTML: token forwarding, polling, and in-flight control state (TJ-2215)", () => {
  it("forwards ?token= from location.search on all fetch() calls and artifact links", async () => {
    const script = /<script>([\s\S]*?)<\/script>/.exec(PAGE_HTML)?.[1];
    if (script === undefined) throw new Error("the page has no script block");

    const fetched: string[] = [];
    const stubEl = () => ({ innerHTML: "", addEventListener: () => {}, checked: false });
    const ctx = vm.createContext({
      location: { search: "?token=sec%20ret" },
      URLSearchParams,
      URL,
      document: { getElementById: () => stubEl(), querySelector: () => null },
      fetch: async (url: string) => {
        fetched.push(url);
        if (url.startsWith("api/runs?")) return { ok: true, json: async () => [] };
        if (url.startsWith("api/stats?")) {
          return { ok: true, json: async () => ({ total: 0, successRate: 0, prCount: 0 }) };
        }
        return { ok: true, json: async () => ({ enabled: true }) };
      },
      setInterval: () => {},
    });
    vm.runInContext(script, ctx);
    await new Promise((r) => setTimeout(r, 10));

    expect(fetched).toContain("api/runs?token=sec%20ret");
    expect(fetched).toContain("api/stats?token=sec%20ret");
    expect(fetched).toContain("api/control?token=sec%20ret");

    const detailHtmlFn = vm.runInContext("detailBodyHtml", ctx) as (r: RunRow) => string;
    const html = detailHtmlFn(row({ artifacts: [{ name: "log.txt", hash: "a".repeat(64) }] }));
    expect(html).toContain(`api/artifacts/${"a".repeat(64)}?token=sec%20ret`);
  });

  it("polls pr-status only once per collapsed done row during refresh()", async () => {
    const script = /<script>([\s\S]*?)<\/script>/.exec(PAGE_HTML)?.[1];
    if (script === undefined) throw new Error("the page has no script block");

    let prStatusCalls = 0;
    const stubEl = () => ({ innerHTML: "", addEventListener: () => {}, checked: false });
    const ctx = vm.createContext({
      document: { getElementById: () => stubEl(), querySelector: () => null },
      fetch: async (url: string) => {
        if (url === "api/runs") {
          return {
            ok: true,
            json: async () => [row({ runId: "r-open", state: "done", prNumber: 42 })],
          };
        }
        if (url === "api/stats") {
          return { ok: true, json: async () => ({ total: 1, successRate: 1, prCount: 1 }) };
        }
        if (url === "api/control") return { ok: true, json: async () => ({ enabled: true }) };
        if (url === "api/runs/r-open/pr-status") {
          prStatusCalls += 1;
          return { ok: true, json: async () => ({ available: true, state: "open", checks: [] }) };
        }
        throw new Error(`unexpected fetch ${url}`);
      },
      setInterval: () => {},
    });
    vm.runInContext(script, ctx);
    await new Promise((r) => setTimeout(r, 20));
    expect(prStatusCalls).toBe(1);
  });

  it("keeps Fix CI button disabled across re-renders while queueCiFix is in flight", async () => {
    const script = /<script>([\s\S]*?)<\/script>/.exec(PAGE_HTML)?.[1];
    if (script === undefined) throw new Error("the page has no script block");

    let resolveQueue: (() => void) | undefined;
    const stubEl = () => ({ innerHTML: "", addEventListener: () => {}, checked: false });
    const ctx = vm.createContext({
      document: { getElementById: () => stubEl(), querySelector: () => null },
      fetch: async (url: string) => {
        if (url.includes("queue-ci-fix")) {
          await new Promise<void>((r) => {
            resolveQueue = r;
          });
          return { ok: true, json: async () => ({ queued: true }) };
        }
        if (url === "api/runs") return { ok: true, json: async () => [] };
        if (url === "api/stats") {
          return { ok: true, json: async () => ({ total: 0, successRate: 0, prCount: 0 }) };
        }
        return { ok: true, json: async () => ({ enabled: true }) };
      },
      setInterval: () => {},
    });
    vm.runInContext(script, ctx);

    const cache = vm.runInContext("prStatusCache", ctx) as Map<string, unknown>;
    cache.set("r1", {
      available: true,
      state: "open",
      checks: [{ name: "ci", status: "completed", conclusion: "failure" }],
    });
    const queueCiFix = vm.runInContext("queueCiFix", ctx) as (
      id: string,
      btn: { disabled: boolean; textContent: string },
    ) => Promise<void>;
    const rowHtmlFn = vm.runInContext("rowHtml", ctx) as (r: RunRow) => string;

    const btn = { disabled: false, textContent: "fix CI" };
    const inFlight = queueCiFix("r1", btn);
    expect(rowHtmlFn(row({ runId: "r1", state: "done", prNumber: 7 }))).toContain(
      "data-run-id='r1' disabled>fix CI</button>",
    );

    resolveQueue?.();
    await inFlight;
    expect(rowHtmlFn(row({ runId: "r1", state: "done", prNumber: 7 }))).toContain(
      "data-run-id='r1' disabled>queued</button>",
    );
  });

  it("ignores a stale in-flight refresh() that resolves after a confirmed runningBox toggle", async () => {
    const script = /<script>([\s\S]*?)<\/script>/.exec(PAGE_HTML)?.[1];
    if (script === undefined) throw new Error("the page has no script block");

    let resolveStaleControl: (() => void) | undefined;
    let controlGets = 0;
    const running: CheckboxEl & { listeners: Record<string, () => void | Promise<void>> } = {
      checked: true,
      disabled: false,
      indeterminate: false,
      listeners: {},
      addEventListener(type, fn) {
        this.listeners[type] = fn;
      },
    };
    const stubEl = () => ({ innerHTML: "", addEventListener: () => {}, checked: false });
    const elements: Record<string, unknown> = { running, rows: stubEl(), stats: stubEl() };

    const ctx = vm.createContext({
      document: { getElementById: (id: string) => elements[id], querySelector: () => null },
      fetch: async (url: string, init?: { method?: string; body?: string }) => {
        if (url === "api/control" && init?.method === "POST") {
          return { ok: true, json: async () => ({ enabled: false }) };
        }
        if (url === "api/control") {
          controlGets += 1;
          if (controlGets === 1) {
            // Startup poll stays in flight with stale enabled: true until after toggle confirms.
            await new Promise<void>((r) => {
              resolveStaleControl = r;
            });
          }
          return { ok: true, json: async () => ({ enabled: true }) };
        }
        if (url === "api/runs") return { ok: true, json: async () => [] };
        return { ok: true, json: async () => ({ total: 0, successRate: 0, prCount: 0 }) };
      },
      setInterval: () => {},
      JSON,
    });
    vm.runInContext(script, ctx);

    // User toggles running off while initial refresh() is still in flight.
    running.checked = false;
    await running.listeners.change?.();
    expect(running.checked).toBe(false);

    // Now the stale refresh() completes with enabled: true.
    resolveStaleControl?.();
    await new Promise((r) => setTimeout(r, 20));
    expect(running.checked).toBe(false);
  });

  it("does not starve #rows rendering when a slow /pr-status outlasts the poll interval", async () => {
    const script = /<script>([\s\S]*?)<\/script>/.exec(PAGE_HTML)?.[1];
    if (script === undefined) throw new Error("the page has no script block");

    let resolvePrStatus: (() => void) | undefined;
    let runsFetches = 0;
    let tick: (() => void) | undefined;
    const rowsEl = { innerHTML: "", addEventListener: () => {} };
    const statsEl = { innerHTML: "" };
    const runningEl = {
      checked: true,
      disabled: false,
      indeterminate: false,
      addEventListener: () => {},
    };
    const elements: Record<string, unknown> = { rows: rowsEl, stats: statsEl, running: runningEl };

    const ctx = vm.createContext({
      document: { getElementById: (id: string) => elements[id], querySelector: () => null },
      fetch: async (url: string) => {
        if (url === "api/runs") {
          runsFetches += 1;
          return {
            ok: true,
            json: async () => [
              row({ runId: "r-slow", title: "Slow PR run", state: "done", prNumber: 7 }),
            ],
          };
        }
        if (url === "api/stats") {
          return { ok: true, json: async () => ({ total: 1, successRate: 1, prCount: 1 }) };
        }
        if (url === "api/control") return { ok: true, json: async () => ({ enabled: true }) };
        if (url === "api/runs/r-slow/pr-status") {
          await new Promise<void>((r) => {
            resolvePrStatus = r;
          });
          return { ok: true, json: async () => ({ available: true, state: "open", checks: [] }) };
        }
        throw new Error(`unexpected fetch ${url}`);
      },
      setInterval: (fn: () => void) => {
        tick = fn;
      },
    });
    vm.runInContext(script, ctx);

    // Wait until the initial refresh() is blocked on /pr-status.
    await new Promise((r) => setTimeout(r, 15));
    expect(runsFetches).toBe(1);
    expect(resolvePrStatus).toBeDefined();

    // Simulate multiple 5s interval ticks firing while /pr-status is still slow.
    tick?.();
    tick?.();
    await new Promise((r) => setTimeout(r, 15));
    // Overlapping ticks must return early rather than starting competing polls.
    expect(runsFetches).toBe(1);

    // Once /pr-status resolves, the first refresh must still render #rows.
    resolvePrStatus?.();
    await new Promise((r) => setTimeout(r, 15));
    expect(rowsEl.innerHTML).toContain("Slow PR run");
  });
});
