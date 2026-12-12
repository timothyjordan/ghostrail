import { describe, expect, it } from "vitest";
import {
  type MultiSelectItem,
  type MultiSelectState,
  fitFrameToWidth,
  mapKeypressToMultiSelectKey,
  reduceMultiSelect,
  renderMultiSelect,
} from "../../src/cli/prompt.js";

function sampleState(
  overrides: Partial<MultiSelectState<"a" | "b" | "c">> = {},
): MultiSelectState<"a" | "b" | "c"> {
  const items: MultiSelectItem<"a" | "b" | "c">[] = [
    { id: "a", label: "Services", detail: "2 systemd units", selected: true },
    { id: "b", label: "Global skill", detail: "1 installed", selected: true },
    { id: "c", label: "Config & secrets", detail: "~/.config/ghostrail", selected: false },
  ];
  return { items, cursor: 0, status: "active", ...overrides };
}

describe("reduceMultiSelect", () => {
  it("moves cursor down and wraps from last item to first", () => {
    let state = sampleState({ cursor: 0 });
    state = reduceMultiSelect(state, "down");
    expect(state.cursor).toBe(1);
    state = reduceMultiSelect(state, "down");
    expect(state.cursor).toBe(2);
    state = reduceMultiSelect(state, "down");
    expect(state.cursor).toBe(0);
  });

  it("moves cursor up and wraps from first item to last", () => {
    let state = sampleState({ cursor: 0 });
    state = reduceMultiSelect(state, "up");
    expect(state.cursor).toBe(2);
    state = reduceMultiSelect(state, "up");
    expect(state.cursor).toBe(1);
  });

  it("toggles selection of the focused item on space without mutating input", () => {
    const initial = sampleState({ cursor: 2 });
    const snapshot = structuredClone(initial);

    const next = reduceMultiSelect(initial, "space");
    expect(next.items[2]?.selected).toBe(true);
    expect(next.items[0]?.selected).toBe(true);
    expect(initial).toEqual(snapshot);

    const toggledBack = reduceMultiSelect(next, "space");
    expect(toggledBack.items[2]?.selected).toBe(false);
  });

  it("toggle_all selects all when any item is unselected, then unselects all when all are selected", () => {
    const initial = sampleState();
    const allOn = reduceMultiSelect(initial, "toggle_all");
    expect(allOn.items.every((item) => item.selected)).toBe(true);

    const allOff = reduceMultiSelect(allOn, "toggle_all");
    expect(allOff.items.every((item) => !item.selected)).toBe(true);
  });

  it("transitions to confirmed on enter and ignores subsequent keys", () => {
    const confirmed = reduceMultiSelect(sampleState(), "enter");
    expect(confirmed.status).toBe("confirmed");

    expect(reduceMultiSelect(confirmed, "down")).toBe(confirmed);
    expect(reduceMultiSelect(confirmed, "space")).toBe(confirmed);
    expect(reduceMultiSelect(confirmed, "cancel")).toBe(confirmed);
  });

  it("transitions to cancelled on cancel and ignores subsequent keys", () => {
    const cancelled = reduceMultiSelect(sampleState(), "cancel");
    expect(cancelled.status).toBe("cancelled");

    expect(reduceMultiSelect(cancelled, "enter")).toBe(cancelled);
    expect(reduceMultiSelect(cancelled, "toggle_all")).toBe(cancelled);
  });

  it("handles empty item list safely for all keys", () => {
    const empty: MultiSelectState<string> = { items: [], cursor: 0, status: "active" };
    expect(reduceMultiSelect(empty, "up")).toBe(empty);
    expect(reduceMultiSelect(empty, "down")).toBe(empty);
    expect(reduceMultiSelect(empty, "space")).toBe(empty);
    expect(reduceMultiSelect(empty, "toggle_all")).toBe(empty);
    expect(reduceMultiSelect(empty, "enter").status).toBe("confirmed");
    expect(reduceMultiSelect(empty, "cancel").status).toBe("cancelled");
  });
});

describe("renderMultiSelect", () => {
  it("renders title, cursor, checkboxes, aligned labels with details, and control hint", () => {
    const out = renderMultiSelect("Select components to remove:", sampleState({ cursor: 1 }));
    const lines = out.split("\n");
    expect(lines[0]).toBe("Select components to remove:");
    expect(lines[1]).toBe("  [x] Services          2 systemd units");
    expect(lines[2]).toBe("> [x] Global skill      1 installed");
    expect(lines[3]).toBe("  [ ] Config & secrets  ~/.config/ghostrail");
    expect(lines[4]).toContain("space toggle");
    expect(lines[4]).toContain("enter confirm");
    expect(lines[4]).toContain("q cancel");
  });

  it("omits trailing detail spacing when an item has no detail", () => {
    const state: MultiSelectState<"a"> = {
      items: [{ id: "a", label: "Global CLI", selected: true }],
      cursor: 0,
      status: "active",
    };
    const lines = renderMultiSelect("Remove:", state).split("\n");
    expect(lines[1]).toBe("> [x] Global CLI");
  });
});

describe("mapKeypressToMultiSelectKey", () => {
  it("maps arrows, vim keys, space, a, enter, escape, q, and Ctrl-C", () => {
    expect(mapKeypressToMultiSelectKey(undefined, { name: "up" })).toBe("up");
    expect(mapKeypressToMultiSelectKey("k", { name: "k" })).toBe("up");
    expect(mapKeypressToMultiSelectKey(undefined, { name: "down" })).toBe("down");
    expect(mapKeypressToMultiSelectKey("j", { name: "j" })).toBe("down");
    expect(mapKeypressToMultiSelectKey(" ", { name: "space" })).toBe("space");
    expect(mapKeypressToMultiSelectKey("a", { name: "a" })).toBe("toggle_all");
    expect(mapKeypressToMultiSelectKey("\r", { name: "return" })).toBe("enter");
    expect(mapKeypressToMultiSelectKey(undefined, { name: "escape" })).toBe("cancel");
    expect(mapKeypressToMultiSelectKey("q", { name: "q" })).toBe("cancel");
    expect(mapKeypressToMultiSelectKey("\u0003", { name: "c", ctrl: true })).toBe("cancel");
    expect(mapKeypressToMultiSelectKey("x", { name: "x" })).toBeUndefined();
  });
});

describe("fitFrameToWidth", () => {
  it("truncates lines wider than columns - 1 with an ellipsis and preserves line count", () => {
    const frame =
      "Title\n  [ ] Global config  /very/long/path/to/.config/ghostrail (secrets.env, ghostrails.toml)";
    const fitted = fitFrameToWidth(frame, 40);
    const lines = fitted.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("Title");
    expect(lines[1]?.length).toBe(39);
    expect(lines[1]?.endsWith("...")).toBe(true);
  });

  it("leaves frames unchanged when columns is undefined or wider than every line", () => {
    const frame = "Short\nLines";
    expect(fitFrameToWidth(frame, undefined)).toBe(frame);
    expect(fitFrameToWidth(frame, 80)).toBe(frame);
  });
});
