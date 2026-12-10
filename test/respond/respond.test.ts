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
  respondTick,
} from "../../src/respond/index.js";
import { type RunEvent, type RunRow, emptyRow } from "../../src/store/index.js";

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };

function fakeBackend(execImpl?: (cmd: readonly string[]) => ExecResult) {
  const provisions: ProvisionSpec[] = [];
  const exec = vi.fn(async (_ws: Workspace, cmd: readonly string[]): Promise<ExecResult> => {
    if (execImpl) return execImpl(cmd);
    if (cmd.includes("diff") && cmd.includes("--cached") && cmd.includes("--quiet")) {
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
  return { backend, provisions, exec, teardown };
}

function fakeHost(comments: PrComment[], prs: OpenPr[]) {
  const posted: { prNumber: number; body: string }[] = [];
  const host: GitHost = {
    openPr: vi.fn(async () => ({ number: 0, url: "" })),
    listOpenPrs: vi.fn(async () => prs),
    findOpenPrByBranch: vi.fn(async () => undefined),
    listComments: vi.fn(async () => comments),
    postComment: vi.fn(async (prNumber: number, body: string) => {
      posted.push({ prNumber, body });
    }),
    getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
    mergePr: vi.fn(async () => {}),
  };
  return { host, posted };
}

const PR: OpenPr = { number: 7, url: "http://x/7", headBranch: "fix/x" };
const agentConfig: AgentConfig = { kind: "claude-code", prompt: "respond.md", allowedTools: [] };
const guardrails: Guardrails = {
  maxItemsPerRun: 3,
  budgetUsdPerItem: 3,
  timeoutMs: 1000,
  maxCostUsdPerRun: 5,
  claimTtlMs: 1000,
  concurrency: 1,
};

function deps(host: GitHost, backend: Backend, agentOutcome: AgentOutcome): RespondDeps {
  const agent = { run: vi.fn(async (_ctx: AgentContext) => agentOutcome) };
  return {
    repoPath: "/repo",
    host,
    backend,
    agent,
    watermarks: new MemoryWatermarkStore(),
    baseBranch: "main",
  };
}

const config: RespondConfig = {
  label: "ghostrail",
  selfLogins: ["ghostrail-bot"],
  agent: agentConfig,
  guardrails,
};

const human = (createdAt: string): PrComment => ({
  author: "alice",
  body: "please tweak",
  createdAt,
});

describe("respondTick", () => {
  it("does nothing when there are no fresh human comments", async () => {
    const own: PrComment = {
      author: "ghostrail-bot",
      body: `hi ${GHOSTRAIL_MARKER}`,
      createdAt: "2026-01-01T00:00:00Z",
    };
    const { host, posted } = fakeHost([own], [PR]);
    const { backend } = fakeBackend();
    const results = await respondTick(deps(host, backend, { status: "noop" }), config);
    expect(results).toEqual([{ prNumber: 7, state: "noop" }]);
    expect(backend.provision).not.toHaveBeenCalled();
    expect(posted).toHaveLength(0);
  });

  it("attaches to the PR branch, pushes on done, and posts a marked summary", async () => {
    const { host, posted } = fakeHost([human("2026-02-01T00:00:00Z")], [PR]);
    const { backend, provisions, exec, teardown } = fakeBackend();
    const watermarks = new MemoryWatermarkStore();
    const agent = {
      run: vi.fn(async () => ({ status: "done" as const, summary: "done tweaking" })),
    };
    const results = await respondTick(
      { repoPath: "/repo", host, backend, agent, watermarks, baseBranch: "main" },
      config,
    );
    expect(results).toEqual([{ prNumber: 7, state: "responded", summary: "done tweaking" }]);
    // Attached to the existing PR branch, not a new one.
    expect(provisions[0]).toMatchObject({ branch: "fix/x", baseBranch: "fix/x", mode: "attach" });
    // Committed + pushed via the backend.
    const cmds = exec.mock.calls.map((c) => (c[1] as string[]).join(" "));
    expect(cmds.some((c) => c.startsWith("git -c core.hooksPath=/dev/null commit"))).toBe(true);
    expect(
      cmds.some((c) =>
        c.startsWith("git -c core.hooksPath=/dev/null -c credential.helper= push origin fix/x"),
      ),
    ).toBe(true);
    // Posted a summary carrying the marker.
    expect(posted[0]?.body).toContain("done tweaking");
    expect(posted[0]?.body).toContain(GHOSTRAIL_MARKER);
    // Watermark advanced to the latest handled comment.
    expect(await watermarks.get(7)).toBe("2026-02-01T00:00:00Z");
    expect(teardown).toHaveBeenCalledOnce();
  });

  it("posts the questions and does not push when the agent is blocked", async () => {
    const { host, posted } = fakeHost([human("2026-02-01T00:00:00Z")], [PR]);
    const { backend, exec } = fakeBackend();
    const results = await respondTick(
      deps(host, backend, { status: "blocked", questions: "which one?" }),
      config,
    );
    expect(results[0]?.state).toBe("blocked");
    expect(posted[0]?.body).toContain("which one?");
    expect(exec.mock.calls.some((c) => (c[1] as string[]).includes("push"))).toBe(false);
  });

  it("puts the agent's noop reason into the PR comment", async () => {
    const { host, posted } = fakeHost([human("2026-02-01T00:00:00Z")], [PR]);
    const { backend } = fakeBackend();
    const results = await respondTick(
      deps(host, backend, {
        status: "noop",
        reason: "the feedback was already addressed in a1b2c3d",
      }),
      config,
    );
    expect(results[0]?.state).toBe("noop");
    expect(posted[0]?.body).toContain("No changes were needed");
    expect(posted[0]?.body).toContain("the feedback was already addressed in a1b2c3d");
  });

  it("says only the fixed line when a noop carries no reason", async () => {
    const { host, posted } = fakeHost([human("2026-02-01T00:00:00Z")], [PR]);
    const { backend } = fakeBackend();
    const results = await respondTick(deps(host, backend, { status: "noop" }), config);
    expect(results[0]?.state).toBe("noop");
    expect(posted[0]?.body).toContain("No changes were needed");
  });

  it("treats a done outcome with no committable change as a noop", async () => {
    const { host, posted } = fakeHost([human("2026-02-01T00:00:00Z")], [PR]);
    // git diff --cached --quiet returns 0 (nothing staged) and no MERGE_HEAD exists.
    const { backend } = fakeBackend((cmd) =>
      cmd.includes("MERGE_HEAD") ? { ...ok, exitCode: 1 } : ok,
    );
    const results = await respondTick(
      deps(host, backend, { status: "done", summary: "x" }),
      config,
    );
    expect(results[0]?.state).toBe("noop");
    expect(posted[0]?.body).toContain("No changes were needed");
  });
});

describe("respondTick event emission", () => {
  it("emits nothing to the store when there are no fresh comments", async () => {
    const own: PrComment = {
      author: "ghostrail-bot",
      body: `hi ${GHOSTRAIL_MARKER}`,
      createdAt: "2026-01-01T00:00:00Z",
    };
    const { host } = fakeHost([own], [PR]);
    const { backend } = fakeBackend();
    const events: RunEvent[] = [];
    await respondTick(
      {
        ...deps(host, backend, { status: "noop" }),
        events: { emit: vi.fn(async (e) => void events.push(e)) },
      },
      config,
    );
    expect(events).toEqual([]);
  });

  it("emits claimed, pr_opened, agent_finished, and a responded outcome for a successful pass", async () => {
    const { host } = fakeHost([human("2026-02-01T00:00:00Z")], [PR]);
    const { backend } = fakeBackend();
    const agent = {
      run: vi.fn(async () => ({ status: "done" as const, summary: "done tweaking" })),
    };
    const events: RunEvent[] = [];
    await respondTick(
      {
        repoPath: "/repo",
        host,
        backend,
        agent,
        watermarks: new MemoryWatermarkStore(),
        baseBranch: "main",
        events: { emit: vi.fn(async (e) => void events.push(e)) },
      },
      config,
    );

    expect(events.map((e) => e.type)).toEqual([
      "claimed",
      "pr_opened",
      "agent_finished",
      "outcome",
    ]);
    expect(events[0]).toMatchObject({ itemId: "PR-7", title: "respond to PR #7", url: PR.url });
    expect(events[1]).toMatchObject({ prNumber: 7, prUrl: PR.url });
    expect(events[2]).toMatchObject({ type: "agent_finished", status: "done" });
    expect(events[3]).toMatchObject({ state: "responded", summary: "done tweaking" });
    // Every event shares one runId, so the store folds them into a single row.
    const runIds = new Set(events.map((e) => e.runId));
    expect(runIds.size).toBe(1);
  });

  it("puts a blocked result's questions on the outcome event as summary, not error", async () => {
    const { host } = fakeHost([human("2026-02-01T00:00:00Z")], [PR]);
    const { backend } = fakeBackend();
    const events: RunEvent[] = [];
    await respondTick(
      {
        ...deps(host, backend, { status: "blocked", questions: "which one?" }),
        events: { emit: vi.fn(async (e) => void events.push(e)) },
      },
      config,
    );
    const outcome = events.find((e) => e.type === "outcome");
    expect(outcome).toMatchObject({ state: "blocked", summary: "which one?" });
    expect(outcome && "error" in outcome ? outcome.error : undefined).toBeUndefined();
  });

  it("emits a failed outcome event with the error message when provisioning throws", async () => {
    const { host } = fakeHost([human("2026-02-01T00:00:00Z")], [PR]);
    const backend: Backend = {
      kind: "fake",
      provision: vi.fn(async () => {
        throw new Error("no space left on device");
      }),
      exec: vi.fn(async () => ok),
      stream: vi.fn(async () => ok),
      teardown: vi.fn(async () => {}),
    };
    const agent = { run: vi.fn(async () => ({ status: "done" as const, summary: "x" })) };
    const events: RunEvent[] = [];
    const results = await respondTick(
      {
        repoPath: "/repo",
        host,
        backend,
        agent,
        watermarks: new MemoryWatermarkStore(),
        baseBranch: "main",
        events: { emit: vi.fn(async (e) => void events.push(e)) },
      },
      config,
    );

    expect(results[0]).toMatchObject({ state: "failed", summary: "no space left on device" });
    expect(events.map((e) => e.type)).toEqual(["claimed", "pr_opened", "outcome"]);
    expect(events[2]).toMatchObject({ state: "failed", error: "no space left on device" });
  });

  it("records nothing when RespondDeps has no events sink", async () => {
    const { host } = fakeHost([human("2026-02-01T00:00:00Z")], [PR]);
    const { backend } = fakeBackend();
    // No `events` field at all; respondTick must not throw reaching for it.
    const results = await respondTick(
      deps(host, backend, { status: "done", summary: "x" }),
      config,
    );
    expect(results[0]?.state).toBe("responded");
  });
});

/**
 * Oracle: specs/respond-continues-its-run-row.spec.md (TJ-1665).
 */
describe("a respond pass continues the row its item already has", () => {
  const priorRow = (over: Partial<RunRow> = {}): RunRow => ({
    ...emptyRow("run-that-opened-the-pr"),
    itemId: "TJ-42",
    title: "the original issue",
    prNumber: 7,
    prUrl: "http://x/7",
    state: "done",
    startedAt: 1000,
    finishedAt: 2000,
    ...over,
  });

  function respondWithStore(
    rows: readonly RunRow[],
    outcome: AgentOutcome = { status: "done", summary: "done tweaking" },
  ): { events: RunEvent[]; run: () => Promise<unknown> } {
    const { host } = fakeHost([human("2026-02-01T00:00:00Z")], [PR]);
    const { backend } = fakeBackend();
    const events: RunEvent[] = [];
    const base = deps(host, backend, outcome);
    return {
      events,
      run: () =>
        respondTick(
          {
            ...base,
            events: { emit: vi.fn(async (e) => void events.push(e)) },
            runs: { listRuns: vi.fn(async () => [...rows]) },
          },
          config,
        ),
    };
  }

  it("reuses the run id of the row that opened the PR", async () => {
    const { events, run } = respondWithStore([priorRow()]);
    await run();

    expect(events.length).toBeGreaterThan(0);
    for (const event of events) expect(event.runId).toBe("run-that-opened-the-pr");
  });

  it("adds only agent_finished and outcome to a row that already exists", async () => {
    const { events, run } = respondWithStore([priorRow()]);
    await run();

    expect(events.map((e) => e.type)).toEqual(["agent_finished", "outcome"]);
  });

  it("never re-emits claimed, which would overwrite the item's real id and title", async () => {
    const { events, run } = respondWithStore([priorRow()]);
    await run();

    expect(events.some((e) => e.type === "claimed")).toBe(false);
  });

  it("records the respond state on the continued row", async () => {
    const { events, run } = respondWithStore([priorRow()]);
    await run();

    expect(events.find((e) => e.type === "outcome")).toMatchObject({
      state: "responded",
      runId: "run-that-opened-the-pr",
    });
  });

  it("starts its own row, fully, when the PR has none", async () => {
    const { events, run } = respondWithStore([]);
    await run();

    expect(events.map((e) => e.type)).toEqual([
      "claimed",
      "pr_opened",
      "agent_finished",
      "outcome",
    ]);
    expect(new Set(events.map((e) => e.runId)).size).toBe(1);
  });

  it("starts its own row when a store is there but holds no row for this PR", async () => {
    const { events, run } = respondWithStore([priorRow({ prNumber: 99, runId: "someone-else" })]);
    await run();

    expect(events.map((e) => e.type)).toContain("claimed");
    expect(events.every((e) => e.runId !== "run-that-opened-the-pr")).toBe(true);
  });

  it("keeps recording under a fresh id when the store cannot be read", async () => {
    const { host } = fakeHost([human("2026-02-01T00:00:00Z")], [PR]);
    const { backend } = fakeBackend();
    const events: RunEvent[] = [];
    const results = await respondTick(
      {
        ...deps(host, backend, { status: "done", summary: "ok" }),
        events: { emit: vi.fn(async (e) => void events.push(e)) },
        runs: {
          listRuns: vi.fn(async () => {
            throw new Error("store is unreadable");
          }),
        },
      },
      config,
    );

    expect(results[0]).toMatchObject({ state: "responded" });
    expect(events.map((e) => e.type)).toContain("claimed");
  });

  it("still records a row per pass when no lookup is wired in", async () => {
    const { host } = fakeHost([human("2026-02-01T00:00:00Z")], [PR]);
    const { backend } = fakeBackend();
    const events: RunEvent[] = [];
    await respondTick(
      {
        ...deps(host, backend, { status: "done", summary: "ok" }),
        events: { emit: vi.fn(async (e) => void events.push(e)) },
      },
      config,
    );

    expect(events.map((e) => e.type)).toContain("claimed");
  });

  it("continues the row for a blocked pass too", async () => {
    const { events, run } = respondWithStore([priorRow()], {
      status: "blocked",
      questions: "which one?",
    });
    await run();

    expect(events.find((e) => e.type === "outcome")).toMatchObject({
      state: "blocked",
      runId: "run-that-opened-the-pr",
    });
  });
});

/**
 * Oracle: TJ-1680. Both respond flows provision with the configured image, or
 * the container backend silently substitutes one with no git and no agent.
 */
describe("respond provisions with the configured image", () => {
  it("puts the image in the spec for the comment-answering pass", async () => {
    const { host } = fakeHost([human("2026-02-01T00:00:00Z")], [PR]);
    const { backend, provisions } = fakeBackend();
    await respondTick(
      { ...deps(host, backend, { status: "done", summary: "ok" }), image: "factory:local" },
      config,
    );

    expect(provisions).toHaveLength(1);
    expect(provisions[0]).toMatchObject({ image: "factory:local", mode: "attach" });
  });

  it("leaves the image out of the spec when none is configured", async () => {
    const { host } = fakeHost([human("2026-02-01T00:00:00Z")], [PR]);
    const { backend, provisions } = fakeBackend();
    await respondTick(deps(host, backend, { status: "done", summary: "ok" }), config);

    expect(provisions[0]).not.toHaveProperty("image");
  });
});

describe("respondTick locking", () => {
  it("skips cleanly without querying the host when the lock is already held", async () => {
    const { host } = fakeHost([human("2026-02-01T00:00:00Z")], [PR]);
    const { backend } = fakeBackend();
    const lock = { acquire: vi.fn(async () => false), release: vi.fn(async () => {}) };

    const results = await respondTick(
      { ...deps(host, backend, { status: "done", summary: "ok" }), lock },
      config,
    );

    expect(results).toEqual([]);
    expect(host.listOpenPrs).not.toHaveBeenCalled();
    expect(lock.acquire).toHaveBeenCalledOnce();
    expect(lock.release).not.toHaveBeenCalled();
  });

  it("releases the lock even when listing open PRs throws", async () => {
    const { host } = fakeHost([], [PR]);
    host.listOpenPrs = vi.fn(async () => {
      throw new Error("gh failed");
    });
    const { backend } = fakeBackend();
    const lock = { acquire: vi.fn(async () => true), release: vi.fn(async () => {}) };

    await expect(
      respondTick({ ...deps(host, backend, { status: "noop" }), lock }, config),
    ).rejects.toThrow("gh failed");

    expect(lock.acquire).toHaveBeenCalledOnce();
    expect(lock.release).toHaveBeenCalledOnce();
  });
});
