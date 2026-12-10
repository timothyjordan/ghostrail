import { describe, expect, it, vi } from "vitest";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { AgentConfig, Guardrails } from "../../src/config/index.js";
import type { AgentContext, AgentOutcome } from "../../src/loop/index.js";
import {
  GHOSTRAIL_MARKER,
  type GitHost,
  type OpenPr,
  type PrComment,
} from "../../src/publish/index.js";
import {
  MemoryWatermarkStore,
  type RespondConfig,
  type RespondDeps,
  parseUnmergedPaths,
  renderConflictInstruction,
  respondTick,
} from "../../src/respond/index.js";
import { REDACTION } from "../../src/secrets/redact.js";
import { type RunEvent, type RunRow, emptyRow } from "../../src/store/index.js";

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };

function fail(stdout = "", stderr = ""): ExecResult {
  return { exitCode: 1, stdout, stderr, durationMs: 1, timedOut: false };
}

/** Drop global git flags (like `-c core.hooksPath=/dev/null`) between `git` and the subcommand. */
function stripGitGlobalFlags(cmd: readonly string[]): string[] {
  if (cmd[0] !== "git") return [...cmd];
  let i = 1;
  while (i < cmd.length) {
    const token = cmd[i];
    if (token === undefined) break;
    if (token === "-C" || token === "-c" || token === "--git-dir" || token === "--work-tree") {
      i += 2;
      continue;
    }
    if (token.startsWith("-")) {
      i += 1;
      continue;
    }
    break;
  }
  return ["git", ...cmd.slice(i)];
}

/** A backend whose `exec` dispatches on the git subcommand, so each test only names what it cares about. */
function fakeBackend(execImpl?: (cmd: readonly string[]) => ExecResult) {
  const provisions: ProvisionSpec[] = [];
  const calls: string[][] = [];
  const exec = vi.fn(async (_ws: Workspace, cmd: readonly string[]): Promise<ExecResult> => {
    const normalized = stripGitGlobalFlags(cmd);
    calls.push(normalized);
    if (execImpl) return execImpl(normalized);
    if (
      normalized[0] === "git" &&
      normalized[1] === "diff" &&
      normalized.includes("--cached") &&
      normalized.includes("--quiet")
    ) {
      return { ...ok, exitCode: 1 };
    }
    return ok;
  });
  const teardown = vi.fn(async () => {});
  const backend: Backend = {
    kind: "fake",
    provision: vi.fn(async (spec: ProvisionSpec): Promise<Workspace> => {
      provisions.push(spec);
      return { id: "w", backend: "fake", ref: "/w", branch: spec.branch };
    }),
    exec,
    stream: vi.fn(async () => ok),
    teardown,
  };
  return { backend, provisions, calls, exec, teardown };
}

function fakeHost(comments: PrComment[], prs: OpenPr[], opts: { mergeError?: string } = {}) {
  const posted: { prNumber: number; body: string }[] = [];
  const merged: number[] = [];
  // TJ-1684: what the flow told the host it had just pushed.
  const mergeHeads: (string | undefined)[] = [];
  const host: GitHost = {
    openPr: vi.fn(async () => ({ number: 0, url: "" })),
    listOpenPrs: vi.fn(async () => prs),
    findOpenPrByBranch: vi.fn(async () => undefined),
    listComments: vi.fn(async () => comments),
    postComment: vi.fn(async (prNumber: number, body: string) => {
      posted.push({ prNumber, body });
    }),
    getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
    mergePr: vi.fn(async (prNumber: number, expectedHeadSha?: string) => {
      mergeHeads.push(expectedHeadSha);
      if (opts.mergeError !== undefined) throw new Error(opts.mergeError);
      merged.push(prNumber);
    }),
  };
  return { host, posted, merged, mergeHeads };
}

const PR: OpenPr = { number: 7, url: "http://x/7", headBranch: "fix/x" };
const agentConfig: AgentConfig = { kind: "claude-code", prompt: "respond.md", allowedTools: [] };
const guardrails: Guardrails = {
  maxItemsPerRun: 3,
  budgetUsdPerItem: 3,
  timeoutMs: 1000,
  maxCostUsdPerRun: 5,
  claimTtlMs: 1000,
  concurrency: 5,
};

const config: RespondConfig = {
  label: "ghostrail",
  selfLogins: ["ghostrail-bot"],
  agent: agentConfig,
  guardrails,
};

const trigger = (body = "Please resolve conflicts and merge"): PrComment => ({
  author: "alice",
  body,
  createdAt: "2026-02-01T00:00:00Z",
});

function deps(
  host: GitHost,
  backend: Backend,
  agentOutcome: AgentOutcome,
): { deps: RespondDeps; agent: { run: ReturnType<typeof vi.fn> } } {
  const agent = { run: vi.fn(async (_ctx: AgentContext) => agentOutcome) };
  const d: RespondDeps = {
    repoPath: "/repo",
    host,
    backend,
    agent,
    watermarks: new MemoryWatermarkStore(),
    baseBranch: "main",
  };
  return { deps: d, agent };
}

/** `deps`, plus the run events the pass emitted, in order. */
function depsWithEvents(
  host: GitHost,
  backend: Backend,
  agentOutcome: AgentOutcome,
): { deps: RespondDeps; events: RunEvent[] } {
  const events: RunEvent[] = [];
  const { deps: d } = deps(host, backend, agentOutcome);
  return { deps: { ...d, events: { emit: async (e) => void events.push(e) } }, events };
}

describe("parseUnmergedPaths", () => {
  it("splits lines and drops blanks", () => {
    expect(parseUnmergedPaths("a.ts\nb.ts\n\n")).toEqual(["a.ts", "b.ts"]);
  });

  it("returns [] for empty output", () => {
    expect(parseUnmergedPaths("")).toEqual([]);
    expect(parseUnmergedPaths("\n\n")).toEqual([]);
  });
});

describe("renderConflictInstruction", () => {
  it("names the base branch and lists the conflicted files", () => {
    const doc = renderConflictInstruction("main", ["src/a.ts", "src/b.ts"]);
    expect(doc).toContain("`main`");
    expect(doc).toContain("- src/a.ts");
    expect(doc).toContain("- src/b.ts");
  });
});

describe("respondTick: resolve conflicts and merge", () => {
  it("merges straight away when the branch is already up to date with base", async () => {
    const { host, posted, merged } = fakeHost([trigger()], [PR]);
    const { backend, calls } = fakeBackend((cmd) => {
      // Same HEAD before and after the merge: nothing to merge.
      if (cmd[0] === "git" && cmd[1] === "rev-parse") return { ...ok, stdout: "abc123" };
      return ok;
    });
    const { deps: d, agent } = deps(host, backend, { status: "noop" });

    const results = await respondTick(d, config);

    expect(results).toEqual([{ prNumber: 7, state: "responded", summary: "Merged into `main`." }]);
    expect(agent.run).not.toHaveBeenCalled();
    expect(merged).toEqual([7]);
    expect(posted[0]?.body).toContain("Merged into `main`.");
    expect(posted[0]?.body).toContain(GHOSTRAIL_MARKER);
    // No push: there was nothing new to push.
    expect(calls.some((c) => c[0] === "git" && c[1] === "push")).toBe(false);
  });

  it("pushes a clean merge commit, then merges the PR", async () => {
    const { host, merged } = fakeHost([trigger()], [PR]);
    let revParseCalls = 0;
    const { backend, calls } = fakeBackend((cmd) => {
      if (cmd[0] === "git" && cmd[1] === "rev-parse") {
        revParseCalls += 1;
        // HEAD moves: before != after, so a merge commit was created.
        return { ...ok, stdout: revParseCalls === 1 ? "before" : "after" };
      }
      return ok;
    });
    const { deps: d } = deps(host, backend, { status: "noop" });

    const results = await respondTick(d, config);

    expect(results[0]?.state).toBe("responded");
    expect(calls.some((c) => c.join(" ") === "git push origin fix/x")).toBe(true);
    expect(merged).toEqual([7]);
  });

  it("resolves a real conflict with the agent, commits, pushes, and merges", async () => {
    const { host, posted, merged } = fakeHost([trigger()], [PR]);
    let unmergedChecks = 0;
    const { backend, calls } = fakeBackend((cmd) => {
      if (cmd[0] === "git" && cmd[1] === "merge") return fail("", "CONFLICT (content)");
      if (
        cmd[0] === "git" &&
        cmd[1] === "diff" &&
        cmd.includes("--cached") &&
        cmd.includes("--quiet")
      ) {
        return { ...ok, exitCode: 1 };
      }
      if (cmd[0] === "git" && cmd[1] === "diff" && cmd.includes("--diff-filter=U")) {
        unmergedChecks++;
        return unmergedChecks === 1 ? { ...ok, stdout: "src/a.ts\0" } : ok;
      }
      return ok;
    });
    const { deps: d, agent } = deps(host, backend, {
      status: "done",
      summary: "resolved the conflict",
    });

    const results = await respondTick(d, config);

    expect(results[0]).toEqual({
      prNumber: 7,
      state: "responded",
      summary: "Resolved conflicts with `main` and merged.",
    });
    // The agent was handed a dedicated merge item, not the human's comment text.
    expect(agent.run).toHaveBeenCalledOnce();
    const ctx = agent.run.mock.calls[0]?.[0] as AgentContext;
    expect(ctx.item.id).toBe("PR-7-merge");
    // Committed with a merge-specific message, then pushed, then merged.
    expect(calls.some((c) => c.join(" ").startsWith("git commit -m merge:"))).toBe(true);
    expect(calls.some((c) => c.join(" ") === "git push origin fix/x")).toBe(true);
    expect(merged).toEqual([7]);
    expect(posted[0]?.body).toContain("Resolved conflicts with `main` and merged.");
  });

  /**
   * TJ-1684. The host cannot wait for GitHub to catch up unless it is told what
   * to wait for. On #134 the merge was attempted three seconds after the push
   * and got GitHub's settled answer about the head the push had replaced.
   */
  it("tells the host which commit it just pushed, so the merge is not asked too early", async () => {
    const RESOLVED = "c0ffee".padEnd(40, "0");
    const { host, mergeHeads, merged } = fakeHost([trigger()], [PR]);
    let unmergedChecks = 0;
    const { backend } = fakeBackend((cmd) => {
      if (cmd[0] === "git" && cmd[1] === "merge") return fail("", "CONFLICT (content)");
      if (
        cmd[0] === "git" &&
        cmd[1] === "diff" &&
        cmd.includes("--cached") &&
        cmd.includes("--quiet")
      ) {
        return { ...ok, exitCode: 1 };
      }
      if (cmd[0] === "git" && cmd[1] === "diff" && cmd.includes("--diff-filter=U")) {
        unmergedChecks++;
        return unmergedChecks === 1 ? { ...ok, stdout: "src/a.ts\0" } : ok;
      }
      if (cmd[0] === "git" && cmd[1] === "rev-parse") return { ...ok, stdout: `${RESOLVED}\n` };
      return ok;
    });
    const { deps: d } = deps(host, backend, { status: "done", summary: "resolved" });

    await respondTick(d, config);

    expect(merged).toEqual([7]);
    // The resolution commit, not the base and not undefined.
    expect(mergeHeads).toEqual([RESOLVED]);
  });

  it("asks for no wait when it pushed nothing, because there is no staleness to outlast", async () => {
    const { host, mergeHeads, merged } = fakeHost([trigger()], [PR]);
    // `git merge` succeeds and leaves HEAD where it was: already up to date.
    const { backend } = fakeBackend((cmd) => {
      if (cmd[0] === "git" && cmd[1] === "rev-parse") return { ...ok, stdout: "same\n" };
      return ok;
    });
    const { deps: d } = deps(host, backend, { status: "done", summary: "resolved" });

    await respondTick(d, config);

    expect(merged).toEqual([7]);
    expect(mergeHeads).toEqual([undefined]);
  });

  it("stops and posts the questions when the agent is blocked on the conflict, without merging", async () => {
    const { host, posted, merged } = fakeHost([trigger()], [PR]);
    const { backend, calls } = fakeBackend((cmd) => {
      if (cmd[0] === "git" && cmd[1] === "merge") return fail("", "CONFLICT (content)");
      if (cmd[0] === "git" && cmd[1] === "diff") return { ...ok, stdout: "src/a.ts\n" };
      return ok;
    });
    const { deps: d } = deps(host, backend, {
      status: "blocked",
      questions: "which side should win on src/a.ts?",
    });

    const results = await respondTick(d, config);

    expect(results[0]?.state).toBe("blocked");
    expect(posted[0]?.body).toContain("which side should win on src/a.ts?");
    expect(merged).toEqual([]);
    expect(calls.some((c) => c[0] === "git" && c[1] === "commit")).toBe(false);
    expect(calls.some((c) => c[0] === "git" && c[1] === "push")).toBe(false);
  });

  it("treats an agent noop on a real conflict as a failure, not a merge", async () => {
    const { host, posted, merged } = fakeHost([trigger()], [PR]);
    let unmergedChecks = 0;
    const { backend } = fakeBackend((cmd) => {
      if (cmd[0] === "git" && cmd[1] === "merge") return fail("", "CONFLICT (content)");
      if (
        cmd[0] === "git" &&
        cmd[1] === "diff" &&
        cmd.includes("--cached") &&
        cmd.includes("--quiet")
      ) {
        return { ...ok, exitCode: 1 };
      }
      if (cmd[0] === "git" && cmd[1] === "diff" && cmd.includes("--diff-filter=U")) {
        unmergedChecks++;
        return unmergedChecks === 1 ? { ...ok, stdout: "src/a.ts\0" } : ok;
      }
      return ok;
    });
    const { deps: d } = deps(host, backend, { status: "noop" });

    const results = await respondTick(d, config);

    expect(results[0]?.state).toBe("failed");
    expect(merged).toEqual([]);
    expect(posted[0]?.body).toContain("Could not resolve the conflicts with `main`");
  });

  it("treats a done outcome that commits nothing as a failure, and never merges", async () => {
    const { host, posted, merged } = fakeHost([trigger()], [PR]);
    let unmergedChecks = 0;
    const { backend } = fakeBackend((cmd) => {
      if (cmd[0] === "git" && cmd[1] === "merge") return fail("", "CONFLICT (content)");
      if (
        cmd[0] === "git" &&
        cmd[1] === "diff" &&
        cmd.includes("--cached") &&
        cmd.includes("--quiet")
      ) {
        return ok;
      }
      if (cmd[0] === "git" && cmd[1] === "rev-parse" && cmd.includes("MERGE_HEAD")) {
        return fail();
      }
      if (cmd[0] === "git" && cmd[1] === "diff" && cmd.includes("--diff-filter=U")) {
        unmergedChecks++;
        return unmergedChecks === 1 ? { ...ok, stdout: "src/a.ts\0" } : ok;
      }
      return ok;
    });
    const { deps: d } = deps(host, backend, { status: "done", summary: "did nothing useful" });

    const results = await respondTick(d, config);

    expect(results[0]?.state).toBe("failed");
    expect(merged).toEqual([]);
    expect(posted[0]?.body).toContain("the agent made no changes");
  });

  it("posts a marked comment and advances the watermark when leftover conflict markers remain so the next tick does not re-run the agent", async () => {
    const mergeComment = trigger();
    const { host, posted, merged } = fakeHost([mergeComment], [PR]);
    const { backend } = fakeBackend((cmd) => {
      if (cmd[0] === "git" && cmd[1] === "merge") return fail("", "CONFLICT (content)");
      if (cmd[0] === "git" && cmd[1] === "diff" && cmd.includes("--diff-filter=U")) {
        return { ...ok, stdout: cmd.includes("-z") ? "src/a.ts\0" : "src/a.ts\n" };
      }
      if (cmd[0] === "git" && cmd[1] === "diff" && cmd.includes("--check")) {
        return {
          exitCode: 2,
          stdout: "src/a.ts:1: leftover conflict marker\n",
          stderr: "",
          durationMs: 1,
          timedOut: false,
        };
      }
      if (cmd[0] === "git" && cmd[1] === "diff" && cmd.includes("-U0")) {
        return { ...ok, stdout: "+<<<<<<< HEAD\n" };
      }
      return ok;
    });
    const { deps: d, agent } = deps(host, backend, { status: "done", summary: "tried" });

    const first = await respondTick(d, config);

    expect(first[0]?.state).toBe("failed");
    expect(merged).toEqual([]);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.body).toContain("Could not resolve the conflicts with `main`");
    expect(posted[0]?.body).toContain("leftover conflict markers");
    expect(posted[0]?.body).toContain(GHOSTRAIL_MARKER);
    expect(await d.watermarks.get(PR.number)).toBe(mergeComment.createdAt);

    // Second tick must not re-run the paid conflict-resolution agent on the same merge comment.
    const second = await respondTick(d, config);
    expect(second[0]?.state).toBe("noop");
    expect(agent.run).toHaveBeenCalledTimes(1);
  });

  it("posts a marked comment and advances the watermark on GitCommitError so the next tick does not re-run the agent", async () => {
    const mergeComment = trigger();
    const { host, posted, merged } = fakeHost([mergeComment], [PR]);
    let unmergedChecks = 0;
    const { backend } = fakeBackend((cmd) => {
      if (cmd[0] === "git" && cmd[1] === "merge") return fail("", "CONFLICT (content)");
      if (cmd[0] === "git" && cmd[1] === "diff" && cmd.includes("--diff-filter=U")) {
        unmergedChecks++;
        return unmergedChecks === 1 ? { ...ok, stdout: "src/a.ts\0" } : ok;
      }
      if (
        cmd[0] === "git" &&
        cmd[1] === "diff" &&
        cmd.includes("--cached") &&
        cmd.includes("--quiet")
      ) {
        return { ...ok, exitCode: 1 };
      }
      if (cmd[0] === "git" && cmd[1] === "commit") return fail("", "Author identity unknown");
      return ok;
    });
    const { deps: d, agent } = deps(host, backend, { status: "done", summary: "resolved" });

    const first = await respondTick(d, config);

    expect(first[0]?.state).toBe("failed");
    expect(merged).toEqual([]);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.body).toContain("Could not resolve the conflicts with `main`");
    expect(posted[0]?.body).toContain("Author identity unknown");
    expect(posted[0]?.body).toContain(GHOSTRAIL_MARKER);
    expect(await d.watermarks.get(PR.number)).toBe(mergeComment.createdAt);

    const second = await respondTick(d, config);
    expect(second[0]?.state).toBe("noop");
    expect(agent.run).toHaveBeenCalledTimes(1);
  });

  it("preserves unquoted non-ASCII conflicted filenames via git diff -z and passes them to --check", async () => {
    const { host, merged } = fakeHost([trigger()], [PR]);
    let checkCmd: readonly string[] | undefined;
    let unmergedChecks = 0;
    const { backend } = fakeBackend((cmd) => {
      if (cmd[0] === "git" && cmd[1] === "merge") return fail("", "CONFLICT (content)");
      if (cmd[0] === "git" && cmd[1] === "diff" && cmd.includes("--diff-filter=U")) {
        unmergedChecks++;
        expect(cmd).toContain("-z");
        return unmergedChecks === 1 ? { ...ok, stdout: "café.md\0" } : ok;
      }
      if (cmd[0] === "git" && cmd[1] === "diff" && cmd.includes("--check")) {
        checkCmd = cmd;
        return ok;
      }
      if (
        cmd[0] === "git" &&
        cmd[1] === "diff" &&
        cmd.includes("--cached") &&
        cmd.includes("--quiet")
      ) {
        return { ...ok, exitCode: 1 };
      }
      return ok;
    });
    const { deps: d } = deps(host, backend, { status: "done", summary: "resolved café.md" });

    const results = await respondTick(d, config);
    expect(results[0]?.state).toBe("responded");
    expect(merged).toEqual([PR.number]);
    expect(checkCmd?.slice(-2)).toEqual(["--", "café.md"]);
  });

  it("fails without posting a comment when the merge fails for a reason other than a conflict", async () => {
    const { host, posted, merged } = fakeHost([trigger()], [PR]);
    // `git merge` fails, but no unmerged paths afterward: not a real conflict.
    const { backend } = fakeBackend((cmd) => {
      if (cmd[0] === "git" && cmd[1] === "merge") return fail("", "fatal: not a git repository");
      return ok;
    });
    const { deps: d, agent } = deps(host, backend, { status: "noop" });

    const results = await respondTick(d, config);

    expect(results[0]?.state).toBe("failed");
    expect(agent.run).not.toHaveBeenCalled();
    expect(merged).toEqual([]);
    expect(posted).toHaveLength(0);
  });

  it("reports resolved-and-pushed-but-not-merged when `gh pr merge` itself fails", async () => {
    const { host, posted, merged } = fakeHost([trigger()], [PR], {
      mergeError: "Pull request is not mergeable: required status check has not completed",
    });
    let unmergedChecks = 0;
    const { backend } = fakeBackend((cmd) => {
      if (cmd[0] === "git" && cmd[1] === "merge") return fail("", "CONFLICT (content)");
      if (
        cmd[0] === "git" &&
        cmd[1] === "diff" &&
        cmd.includes("--cached") &&
        cmd.includes("--quiet")
      ) {
        return { ...ok, exitCode: 1 };
      }
      if (cmd[0] === "git" && cmd[1] === "diff" && cmd.includes("--diff-filter=U")) {
        unmergedChecks++;
        return unmergedChecks === 1 ? { ...ok, stdout: "src/a.ts\0" } : ok;
      }
      return ok;
    });
    const { deps: d } = deps(host, backend, { status: "done", summary: "resolved" });

    const results = await respondTick(d, config);

    expect(results[0]?.state).toBe("failed");
    expect(merged).toEqual([]);
    // The comment says the conflicts were actually resolved and pushed, not
    // just "failed" with nothing to show for the work already done.
    expect(posted[0]?.body).toContain("Resolved conflicts with `main` and pushed");
    expect(posted[0]?.body).toContain("required status check has not completed");
  });

  it("routes a PR with an ordinary comment through the normal respond flow, not the merge flow", async () => {
    const ordinary: PrComment = {
      author: "alice",
      body: "please tweak",
      createdAt: "2026-02-01T00:00:00Z",
    };
    const { host, merged } = fakeHost([ordinary], [PR]);
    const { backend } = fakeBackend();
    const { deps: d, agent } = deps(host, backend, { status: "done", summary: "tweaked" });

    const results = await respondTick(d, config);

    expect(results[0]?.state).toBe("responded");
    expect(merged).toEqual([]);
    const ctx = agent.run.mock.calls[0]?.[0] as AgentContext;
    expect(ctx.item.id).toBe("PR-7");
  });

  it("pipelines merge requests one at a time even when concurrency allows more", async () => {
    const prA: OpenPr = { number: 1, url: "http://x/1", headBranch: "fix/a" };
    const prB: OpenPr = { number: 2, url: "http://x/2", headBranch: "fix/b" };
    const { host } = fakeHost([trigger()], [prA, prB]);

    let inFlight = 0;
    let maxInFlight = 0;
    const backend: Backend = {
      kind: "fake",
      provision: vi.fn(async (spec: ProvisionSpec): Promise<Workspace> => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { id: "w", backend: "fake", ref: "/w", branch: spec.branch };
      }),
      exec: vi.fn(async (): Promise<ExecResult> => ok),
      stream: vi.fn(async () => ok),
      teardown: vi.fn(async () => {
        inFlight -= 1;
      }),
    };
    const highConcurrencyConfig: RespondConfig = {
      ...config,
      guardrails: { ...guardrails, concurrency: 8 },
    };
    const { deps: d } = deps(host, backend, { status: "noop" });

    await respondTick(d, highConcurrencyConfig);

    expect(maxInFlight).toBe(1);
  });
});

/**
 * The merge pass writes to the run store like every other respond pass, so an
 * operator can see it on the board and the dashboard while it runs and once it
 * lands (TJ-1653). Claims come from `specs/dashboard-updates.spec.md`'s
 * "the respond pass writes to the run store" section, applied to the pass main
 * added after that spec was written.
 */
describe("respondTick: the merge pass writes to the run store", () => {
  it("emits claimed, pr_opened, and a responded outcome for a merge that lands", async () => {
    const { host } = fakeHost([trigger()], [PR]);
    const { backend } = fakeBackend();
    const { deps: d, events } = depsWithEvents(host, backend, { status: "done", summary: "x" });

    const results = await respondTick(d, config);

    expect(results[0]).toMatchObject({ state: "responded" });
    expect(events.map((e) => e.type)).toEqual(["claimed", "pr_opened", "outcome"]);
    expect(events[0]).toMatchObject({
      itemId: "PR-7-merge",
      title: "resolve conflicts with main for PR #7",
      url: PR.url,
    });
    expect(events[1]).toMatchObject({ prNumber: 7, prUrl: PR.url });
    expect(events[2]).toMatchObject({ state: "responded" });
    // One runId across all three, so the store folds them into one row.
    expect(new Set(events.map((e) => e.runId)).size).toBe(1);
  });

  it("gives the merge pass its own itemId, distinct from the comment pass on the same PR", async () => {
    const { host } = fakeHost([trigger()], [PR]);
    const { backend } = fakeBackend();
    const { deps: d, events } = depsWithEvents(host, backend, { status: "done", summary: "x" });

    await respondTick(d, config);

    const claimed = events.find((e) => e.type === "claimed");
    expect(claimed && "itemId" in claimed ? claimed.itemId : undefined).not.toBe("PR-7");
  });

  it("puts a failed merge's reason on the outcome event as error, not summary", async () => {
    const { host } = fakeHost([trigger()], [PR], { mergeError: "checks are still running" });
    const { backend } = fakeBackend();
    const { deps: d, events } = depsWithEvents(host, backend, { status: "done", summary: "x" });

    await respondTick(d, config);

    const outcome = events.find((e) => e.type === "outcome");
    expect(outcome).toMatchObject({ state: "failed", error: "checks are still running" });
    expect(outcome && "summary" in outcome ? outcome.summary : undefined).toBeUndefined();
  });

  it("emits a failed outcome when provisioning throws", async () => {
    const { host } = fakeHost([trigger()], [PR]);
    const backend: Backend = {
      kind: "fake",
      provision: vi.fn(async () => {
        throw new Error("no space left on device");
      }),
      exec: vi.fn(async () => ok),
      stream: vi.fn(async () => ok),
      teardown: vi.fn(async () => {}),
    };
    const { deps: d, events } = depsWithEvents(host, backend, { status: "done", summary: "x" });

    const results = await respondTick(d, config);

    expect(results[0]).toMatchObject({ state: "failed", summary: "no space left on device" });
    expect(events.map((e) => e.type)).toEqual(["claimed", "pr_opened", "outcome"]);
    expect(events[2]).toMatchObject({ state: "failed", error: "no space left on device" });
  });

  it("records nothing, and still merges, when no events sink is wired in", async () => {
    const { host, merged } = fakeHost([trigger()], [PR]);
    const { backend } = fakeBackend();
    const { deps: d } = deps(host, backend, { status: "done", summary: "x" });

    const results = await respondTick(d, config);

    expect(results[0]).toMatchObject({ state: "responded" });
    expect(merged).toEqual([7]);
  });
});

/**
 * Oracle: specs/respond-continues-its-run-row.spec.md (TJ-1665), "The
 * conflict-resolving merge pass".
 */
describe("the merge pass continues the row its item already has", () => {
  const priorRow = (): RunRow => ({
    ...emptyRow("run-that-opened-the-pr"),
    itemId: "TJ-42",
    title: "the original issue",
    prNumber: 7,
    prUrl: "http://x/7",
    state: "done",
    startedAt: 1000,
    finishedAt: 2000,
  });

  function withStore(rows: readonly RunRow[]): { deps: RespondDeps; events: RunEvent[] } {
    const { host } = fakeHost([trigger()], [PR]);
    // Same HEAD before and after: nothing to merge, so the pass goes straight
    // to merging the PR and the events are the ones under test.
    const { backend } = fakeBackend((cmd) =>
      cmd[0] === "git" && cmd[1] === "rev-parse" ? { ...ok, stdout: "abc123" } : ok,
    );
    const { deps: d, events } = depsWithEvents(host, backend, { status: "noop" });
    return { deps: { ...d, runs: { listRuns: async () => [...rows] } }, events };
  }

  it("reuses the run id of the row that opened the PR", async () => {
    const { deps: d, events } = withStore([priorRow()]);
    await respondTick(d, config);

    expect(events.length).toBeGreaterThan(0);
    for (const event of events) expect(event.runId).toBe("run-that-opened-the-pr");
  });

  it("does not re-emit claimed onto a row that already has one", async () => {
    const { deps: d, events } = withStore([priorRow()]);
    await respondTick(d, config);

    expect(events.some((e) => e.type === "claimed")).toBe(false);
    expect(events.some((e) => e.type === "outcome")).toBe(true);
  });

  it("still opens its own labelled row when the PR has none", async () => {
    const { deps: d, events } = withStore([]);
    await respondTick(d, config);

    const claimed = events.find((e) => e.type === "claimed");
    expect(claimed && "itemId" in claimed ? claimed.itemId : undefined).toBe("PR-7-merge");
  });
});

/**
 * Oracle: TJ-1680. The merge pass runs git inside the workspace, so it is the
 * flow that broke loudest when the image defaulted to one without git.
 */
describe("the merge pass provisions with the configured image", () => {
  it("puts the image in the spec", async () => {
    const { host } = fakeHost([trigger()], [PR]);
    const { backend, provisions } = fakeBackend((cmd) =>
      cmd[0] === "git" && cmd[1] === "rev-parse" ? { ...ok, stdout: "abc123" } : ok,
    );
    const { deps: d } = deps(host, backend, { status: "noop" });
    await respondTick({ ...d, image: "factory:local" }, config);

    expect(provisions).toHaveLength(1);
    expect(provisions[0]).toMatchObject({ image: "factory:local", mode: "attach" });
  });
});

describe("the merge pass redacts secrets from comments, results, and events", () => {
  const SECRET = "ghp_superSecretMergeToken987654";

  function conflictBackend() {
    return fakeBackend((cmd) => {
      if (cmd[0] === "git" && cmd[1] === "merge") return fail("", "CONFLICT");
      if (cmd[0] === "git" && cmd[1] === "diff") return { ...ok, stdout: "src/app.ts\n" };
      return ok;
    });
  }

  it("redacts secrets from blocked agent questions in PR comment, summary, and outcome event", async () => {
    const { host, posted } = fakeHost([trigger()], [PR]);
    const { backend } = conflictBackend();
    const { deps: d, events } = depsWithEvents(host, backend, {
      status: "blocked",
      questions: `Need token ${SECRET} to decide`,
    });

    const results = await respondTick({ ...d, secrets: [SECRET] }, config);

    expect(posted).toHaveLength(1);
    expect(posted[0]?.body).not.toContain(SECRET);
    expect(posted[0]?.body).toContain(REDACTION);
    expect(results[0]?.summary).not.toContain(SECRET);
    expect(results[0]?.summary).toContain(REDACTION);

    const outcome = events.find((e) => e.type === "outcome");
    expect(outcome).toBeDefined();
    expect(JSON.stringify(outcome)).not.toContain(SECRET);
    expect(JSON.stringify(outcome)).toContain(REDACTION);
  });

  it("redacts secrets from failed agent error in PR comment, summary, and outcome event", async () => {
    const { host, posted } = fakeHost([trigger()], [PR]);
    const { backend } = conflictBackend();
    const { deps: d, events } = depsWithEvents(host, backend, {
      status: "failed",
      error: `auth failed with ${SECRET}`,
    });

    const results = await respondTick({ ...d, secrets: [SECRET] }, config);

    expect(posted).toHaveLength(1);
    expect(posted[0]?.body).not.toContain(SECRET);
    expect(posted[0]?.body).toContain(REDACTION);
    expect(results[0]?.summary).not.toContain(SECRET);
    expect(results[0]?.summary).toContain(REDACTION);

    const outcome = events.find((e) => e.type === "outcome");
    expect(outcome).toBeDefined();
    expect(JSON.stringify(outcome)).not.toContain(SECRET);
    expect(JSON.stringify(outcome)).toContain(REDACTION);
  });

  it("redacts secrets from noop agent reason in PR comment, summary, and outcome event", async () => {
    const { host, posted } = fakeHost([trigger()], [PR]);
    const { backend } = conflictBackend();
    const { deps: d, events } = depsWithEvents(host, backend, {
      status: "noop",
      reason: `skipped because ${SECRET} was missing`,
    });

    const results = await respondTick({ ...d, secrets: [SECRET] }, config);

    expect(posted).toHaveLength(1);
    expect(posted[0]?.body).not.toContain(SECRET);
    expect(posted[0]?.body).toContain(REDACTION);
    expect(results[0]?.summary).not.toContain(SECRET);
    expect(results[0]?.summary).toContain(REDACTION);

    const outcome = events.find((e) => e.type === "outcome");
    expect(outcome).toBeDefined();
    expect(JSON.stringify(outcome)).not.toContain(SECRET);
    expect(JSON.stringify(outcome)).toContain(REDACTION);
  });

  it("redacts secrets from mergePr errors in PR comment, summary, and outcome event", async () => {
    const { host, posted } = fakeHost([trigger()], [PR], {
      mergeError: `API rejected bearer ${SECRET}`,
    });
    const { backend } = fakeBackend((cmd) =>
      cmd[0] === "git" && cmd[1] === "rev-parse" ? { ...ok, stdout: "abc123" } : ok,
    );
    const { deps: d, events } = depsWithEvents(host, backend, { status: "noop" });

    const results = await respondTick({ ...d, secrets: [SECRET] }, config);

    expect(posted).toHaveLength(1);
    expect(posted[0]?.body).not.toContain(SECRET);
    expect(posted[0]?.body).toContain(REDACTION);
    expect(results[0]?.summary).not.toContain(SECRET);
    expect(results[0]?.summary).toContain(REDACTION);

    const outcome = events.find((e) => e.type === "outcome");
    expect(outcome).toBeDefined();
    expect(JSON.stringify(outcome)).not.toContain(SECRET);
    expect(JSON.stringify(outcome)).toContain(REDACTION);
  });

  it("redacts secrets from git push failures in summary and outcome event", async () => {
    const { host } = fakeHost([trigger()], [PR]);
    let revParseCount = 0;
    const { backend } = fakeBackend((cmd) => {
      if (cmd[0] === "git" && cmd[1] === "rev-parse") {
        revParseCount += 1;
        return { ...ok, stdout: revParseCount === 1 ? "aaa111" : "bbb222" };
      }
      if (cmd[0] === "git" && cmd[1] === "push") {
        return fail("", `fatal: https://x-access-token:${SECRET}@github.com/org/repo.git failed`);
      }
      return ok;
    });
    const { deps: d, events } = depsWithEvents(host, backend, { status: "noop" });

    const results = await respondTick({ ...d, secrets: [SECRET] }, config);

    expect(results[0]?.state).toBe("failed");
    expect(results[0]?.summary).not.toContain(SECRET);
    expect(results[0]?.summary).toContain(REDACTION);

    const outcome = events.find((e) => e.type === "outcome");
    expect(outcome).toBeDefined();
    expect(JSON.stringify(outcome)).not.toContain(SECRET);
    expect(JSON.stringify(outcome)).toContain(REDACTION);
  });
});
