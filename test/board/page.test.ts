import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { PAGE_HTML } from "../../src/board/page.js";
import { IN_PROGRESS_STATE } from "../../src/store/index.js";

describe("PAGE_HTML", () => {
  it("falls back to the shared in-progress label for a run with no state", () => {
    expect(PAGE_HTML).toContain(`r.state || ${JSON.stringify(IN_PROGRESS_STATE)}`);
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
