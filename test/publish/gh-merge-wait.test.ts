// Regression tests for TJ-1684, the merge race on PR #134.
//
// `resolveConflictsAndMerge` resolved the conflicts, pushed, and then called
// `gh pr merge` three seconds later. GitHub had not recomputed mergeability for
// the commit just pushed, so it answered about the *previous* head: the
// conflicted state the flow had that moment finished fixing. gh reported
// "is not mergeable: the merge commit cannot be cleanly created" (its `DIRTY`
// wording, distinct from the `UNKNOWN` one) and the flow gave up on a PR that
// was, by then, perfectly mergeable.
//
// Oracle: the host must not merge until the forge reports the SHA that was
// pushed. Waiting on a settled answer about the *old* head would be no fix at
// all, which is why these assert on the SHA and not merely on "not UNKNOWN".

import { describe, expect, it } from "vitest";
import { GhHost, hasCaughtUp, parsePrHead } from "../../src/publish/gh.js";

type GhResult = { exitCode: number; stdout: string; stderr: string };

const PUSHED = "a".repeat(40);
const STALE = "b".repeat(40);

const view = (headRefOid: string, mergeable: string): string =>
  JSON.stringify({ headRefOid, mergeable });

/**
 * A fake `gh` whose `pr view` answers change over time: the first `staleReads`
 * reads report the pre-push head, and every read after that reports the pushed
 * one. Models exactly what GitHub does while it recomputes.
 */
function makeHost(opts: { staleReads: number; mergeableWhenStale?: string }) {
  const calls: string[][] = [];
  let reads = 0;
  const run = async (args: readonly string[]): Promise<GhResult> => {
    calls.push([...args]);
    if (args[0] === "pr" && args[1] === "view") {
      reads++;
      const stale = reads <= opts.staleReads;
      return {
        exitCode: 0,
        stdout: stale
          ? view(STALE, opts.mergeableWhenStale ?? "CONFLICTING")
          : view(PUSHED, "MERGEABLE"),
        stderr: "",
      };
    }
    return { exitCode: 0, stdout: "", stderr: "" };
  };

  let clock = 0;
  const host = new GhHost(run, undefined, {
    // No real time passes: the wait's own poll interval drives the clock.
    sleep: async (ms: number) => {
      clock += ms;
    },
    now: () => clock,
  });
  return { host, calls, mergeCalls: () => calls.filter((c) => c[1] === "merge") };
}

describe("mergePr waits for GitHub to see the commit that was pushed", () => {
  it("does not merge while GitHub still reports the pre-push head", async () => {
    const { host, calls, mergeCalls } = makeHost({ staleReads: 3 });

    await host.mergePr(134, PUSHED);

    // It kept asking rather than believing the first (stale) answer.
    const views = calls.filter((c) => c[1] === "view");
    expect(views.length).toBe(4);
    expect(mergeCalls()).toHaveLength(1);

    // And the merge came last, after the read that finally reported the push.
    expect(calls[calls.length - 1]?.[1]).toBe("merge");
  });

  it("merges immediately when GitHub is already current", async () => {
    const { host, calls, mergeCalls } = makeHost({ staleReads: 0 });

    await host.mergePr(134, PUSHED);

    expect(calls.filter((c) => c[1] === "view")).toHaveLength(1);
    expect(mergeCalls()).toHaveLength(1);
  });

  it("keeps waiting through an UNKNOWN mergeability on the right head", async () => {
    // UNKNOWN is GitHub still computing. Merging on it would be the same class
    // of bug: acting on an answer that is not an answer yet.
    const calls: string[][] = [];
    let reads = 0;
    const run = async (args: readonly string[]): Promise<GhResult> => {
      calls.push([...args]);
      if (args[1] === "view") {
        reads++;
        return {
          exitCode: 0,
          stdout: view(PUSHED, reads <= 2 ? "UNKNOWN" : "MERGEABLE"),
          stderr: "",
        };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    let clock = 0;
    const host = new GhHost(run, undefined, {
      sleep: async (ms: number) => {
        clock += ms;
      },
      now: () => clock,
    });

    await host.mergePr(134, PUSHED);

    expect(calls.filter((c) => c[1] === "view")).toHaveLength(3);
    expect(calls.filter((c) => c[1] === "merge")).toHaveLength(1);
  });

  it("gives up waiting and still attempts the merge, so the merge reports the reason", async () => {
    // GitHub never catches up. Refusing to even try would turn a slow answer
    // into a worse outcome than the bug: `gh pr merge` states the real reason,
    // and the caller already turns that into a PR comment.
    const { host, mergeCalls } = makeHost({ staleReads: Number.MAX_SAFE_INTEGER });

    await host.mergePr(134, PUSHED);

    expect(mergeCalls()).toHaveLength(1);
  });

  it("skips the wait entirely when the caller pushed nothing", async () => {
    const { host, calls, mergeCalls } = makeHost({ staleReads: 0 });

    await host.mergePr(134);

    expect(calls.filter((c) => c[1] === "view")).toHaveLength(0);
    expect(mergeCalls()).toHaveLength(1);
  });

  it("does not let a failing read pass as a caught-up one", async () => {
    let reads = 0;
    const calls: string[][] = [];
    const run = async (args: readonly string[]): Promise<GhResult> => {
      calls.push([...args]);
      if (args[1] === "view") {
        reads++;
        // The read itself fails twice, then succeeds with the pushed head.
        if (reads <= 2) return { exitCode: 1, stdout: "", stderr: "gh: API rate limit" };
        return { exitCode: 0, stdout: view(PUSHED, "MERGEABLE"), stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    let clock = 0;
    const host = new GhHost(run, undefined, {
      sleep: async (ms: number) => {
        clock += ms;
      },
      now: () => clock,
    });

    await host.mergePr(134, PUSHED);

    expect(calls.filter((c) => c[1] === "view")).toHaveLength(3);
    expect(calls.filter((c) => c[1] === "merge")).toHaveLength(1);
  });
});

describe("hasCaughtUp", () => {
  it("is false for the stale head, whatever mergeability it claims", () => {
    // The exact shape of the #134 failure: a settled, confident answer about
    // the wrong commit.
    expect(hasCaughtUp({ headRefOid: STALE, mergeable: "CONFLICTING" }, PUSHED)).toBe(false);
    expect(hasCaughtUp({ headRefOid: STALE, mergeable: "MERGEABLE" }, PUSHED)).toBe(false);
  });

  it("is false while mergeability is still being computed or missing", () => {
    expect(hasCaughtUp({ headRefOid: PUSHED, mergeable: "UNKNOWN" }, PUSHED)).toBe(false);
    expect(hasCaughtUp({ headRefOid: PUSHED }, PUSHED)).toBe(false);
  });

  it("is true once the pushed head has a settled answer, including a conflicting one", () => {
    expect(hasCaughtUp({ headRefOid: PUSHED, mergeable: "MERGEABLE" }, PUSHED)).toBe(true);
    // A real conflict against the new head is a real answer: stop waiting and
    // let the merge fail with GitHub's own reason.
    expect(hasCaughtUp({ headRefOid: PUSHED, mergeable: "CONFLICTING" }, PUSHED)).toBe(true);
  });

  it("is false for a reply that carries no head at all", () => {
    expect(hasCaughtUp({}, PUSHED)).toBe(false);
    expect(hasCaughtUp({ mergeable: "MERGEABLE" }, PUSHED)).toBe(false);
  });
});

describe("parsePrHead", () => {
  it("reads both fields", () => {
    expect(parsePrHead(view(PUSHED, "MERGEABLE"))).toEqual({
      headRefOid: PUSHED,
      mergeable: "MERGEABLE",
    });
  });

  it("returns an empty record for anything it cannot read", () => {
    for (const bad of ["", "not json", "null", "[]", "7", '"text"']) {
      expect(parsePrHead(bad)).toEqual({});
    }
  });

  it("omits a field that is present but not a string", () => {
    const parsed = parsePrHead(JSON.stringify({ headRefOid: 42, mergeable: true }));
    expect(Object.hasOwn(parsed, "headRefOid")).toBe(false);
    expect(Object.hasOwn(parsed, "mergeable")).toBe(false);
  });
});
