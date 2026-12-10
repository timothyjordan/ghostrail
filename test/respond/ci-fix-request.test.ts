import { describe, expect, it, vi } from "vitest";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { AgentConfig, Guardrails } from "../../src/config/index.js";
import type { AgentContext, AgentOutcome } from "../../src/loop/index.js";
import type { Comment, Source, WorkItem } from "../../src/loop/ports.js";
import type { GitHost, OpenPr, PrComment, PrStatus } from "../../src/publish/index.js";
import {
  type CiFixQueueStore,
  MemoryCiFixQueueStore,
  MemoryWatermarkStore,
  type RespondConfig,
} from "../../src/respond/index.js";
import { FEEDBACK_PATH } from "../../src/respond/respond.js";
import type { RespondDeps } from "../../src/respond/respond.js";
import { respondTick } from "../../src/respond/respond.js";

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };

function fakeBackend() {
  const provisions: ProvisionSpec[] = [];
  const backend: Backend = {
    kind: "fake",
    provision: vi.fn(async (spec: ProvisionSpec): Promise<Workspace> => {
      provisions.push(spec);
      return { id: "w", backend: "fake", ref: "/w", branch: spec.branch };
    }),
    exec: vi.fn(async (_ws: Workspace, cmd: readonly string[]): Promise<ExecResult> => {
      if (cmd.includes("diff") && cmd.includes("--cached") && cmd.includes("--quiet")) {
        return { ...ok, exitCode: 1 };
      }
      return ok;
    }),
    stream: vi.fn(async () => ok),
    teardown: vi.fn(async () => {}),
  };
  return { backend, provisions };
}

function fakeHost(prs: OpenPr[], status: PrStatus, comments: PrComment[] = []) {
  const posted: { prNumber: number; body: string }[] = [];
  const getPrStatus = vi.fn(async () => status);
  const host: GitHost = {
    openPr: vi.fn(async () => ({ number: 0, url: "" })),
    listOpenPrs: vi.fn(async () => prs),
    findOpenPrByBranch: vi.fn(async () => undefined),
    listComments: vi.fn(async () => comments),
    postComment: vi.fn(async (prNumber: number, body: string) => {
      posted.push({ prNumber, body });
    }),
    getPrStatus,
    mergePr: vi.fn(async () => {}),
  };
  return { host, posted, getPrStatus };
}

function fakeSource() {
  const comment = vi.fn(async (_item: WorkItem, _body: string) => {});
  const source: Source = {
    listEligible: vi.fn(async (): Promise<WorkItem[]> => []),
    claim: vi.fn(async () => true),
    comment,
    listComments: vi.fn(async (): Promise<Comment[]> => []),
    reassignToHuman: vi.fn(async () => {}),
    reset: vi.fn(async () => {}),
  };
  return { source, comment };
}

const agentConfig: AgentConfig = { kind: "claude-code", prompt: "respond.md", allowedTools: [] };
const guardrails: Guardrails = {
  maxItemsPerRun: 3,
  budgetUsdPerItem: 3,
  timeoutMs: 1000,
  maxCostUsdPerRun: 5,
  claimTtlMs: 1000,
  concurrency: 1,
};

const config: RespondConfig = {
  label: "ghostrail",
  selfLogins: ["ghostrail-bot"],
  agent: agentConfig,
  guardrails,
};

const PR: OpenPr = { number: 7, url: "http://x/7", headBranch: "fix/tj-7-title" };

const failingStatus: PrStatus = {
  state: "open",
  url: "http://x/7",
  checks: [
    { name: "build", status: "completed", conclusion: "failure", url: "http://ci/1" },
    { name: "lint", status: "completed", conclusion: "success" },
  ],
};

const passingStatus: PrStatus = {
  state: "open",
  url: "http://x/7",
  checks: [{ name: "build", status: "completed", conclusion: "success" }],
};

function baseDeps(
  host: GitHost,
  backend: Backend,
  agentOutcome: AgentOutcome,
  ciFixQueue?: CiFixQueueStore,
  source?: Source,
): { deps: RespondDeps; agent: { run: ReturnType<typeof vi.fn> } } {
  const agent = { run: vi.fn(async (_ctx: AgentContext) => agentOutcome) };
  const deps: RespondDeps = {
    repoPath: "/repo",
    host,
    backend,
    agent,
    watermarks: new MemoryWatermarkStore(),
    baseBranch: "main",
    ...(ciFixQueue === undefined ? {} : { ciFixQueue }),
    ...(source === undefined ? {} : { source }),
  };
  return { deps, agent };
}

describe("respondTick's CI-fix queue", () => {
  it("is a no-op when nothing is queued, exactly as before this feature existed", async () => {
    const { host } = fakeHost([PR], passingStatus);
    const { backend } = fakeBackend();
    const queue = new MemoryCiFixQueueStore();
    const { deps, agent } = baseDeps(host, backend, { status: "noop" }, queue);

    const results = await respondTick(deps, config);

    expect(results).toEqual([{ prNumber: 7, state: "noop" }]);
    expect(agent.run).not.toHaveBeenCalled();
  });

  it("picks up a queued PR with no fresh comments, announces on GitHub, and dequeues once done", async () => {
    const { host, posted } = fakeHost([PR], failingStatus);
    const { backend } = fakeBackend();
    const queue = new MemoryCiFixQueueStore();
    await queue.add(7);
    const { deps, agent } = baseDeps(
      host,
      backend,
      { status: "done", summary: "fixed the build" },
      queue,
    );

    const results = await respondTick(deps, config);

    expect(results).toEqual([{ prNumber: 7, state: "responded", summary: "fixed the build" }]);
    expect(agent.run).toHaveBeenCalledOnce();
    // The announcement went out before the summary comment: it's the first post.
    expect(posted[0]?.body).toContain("build");
    expect(posted[0]?.body).toContain("<!-- ghostrail -->");
    expect(await queue.has(7)).toBe(false);
  });

  it("writes the failing checks into the feedback file the agent reads", async () => {
    const { host } = fakeHost([PR], failingStatus);
    const { backend } = fakeBackend();
    const queue = new MemoryCiFixQueueStore();
    await queue.add(7);
    const { deps } = baseDeps(host, backend, { status: "done", summary: "x" }, queue);

    await respondTick(deps, config);

    // writeWorkspaceFile shells the write as `sh -c "... > <path>"`, content
    // base64-encoded on stdin of a `base64 -d`; decode it back out.
    const write = (backend.exec as ReturnType<typeof vi.fn>).mock.calls
      .map((call) => call[1] as string[])
      .find((cmd) => cmd[2]?.includes(FEEDBACK_PATH));
    expect(write).toBeDefined();
    const script = write?.[2] ?? "";
    const encoded = /printf %s '([^']*)'/.exec(script)?.[1];
    expect(encoded).toBeDefined();
    const feedback = Buffer.from(encoded ?? "", "base64").toString("utf8");
    expect(feedback).toContain("CI failure to fix");
    expect(feedback).toContain("build: failure (http://ci/1)");
    expect(feedback).not.toContain("lint");
  });

  it("also announces on the tracker when the branch resolves to an issue id", async () => {
    const { host } = fakeHost([PR], failingStatus);
    const { backend } = fakeBackend();
    const queue = new MemoryCiFixQueueStore();
    await queue.add(7);
    const { source, comment } = fakeSource();
    const { deps } = baseDeps(host, backend, { status: "done", summary: "x" }, queue, source);

    await respondTick(deps, config);

    expect(comment).toHaveBeenCalledWith(
      expect.objectContaining({ id: "TJ-7" }),
      expect.stringContaining("build"),
    );
  });

  it("dequeues without running the agent once the checks are no longer failing", async () => {
    const { host } = fakeHost([PR], passingStatus);
    const { backend } = fakeBackend();
    const queue = new MemoryCiFixQueueStore();
    await queue.add(7);
    const { deps, agent } = baseDeps(host, backend, { status: "noop" }, queue);

    const results = await respondTick(deps, config);

    expect(results).toEqual([{ prNumber: 7, state: "noop" }]);
    expect(agent.run).not.toHaveBeenCalled();
    expect(backend.provision).not.toHaveBeenCalled();
    expect(await queue.has(7)).toBe(false);
  });

  it("leaves the request queued for the next tick when the status check fails", async () => {
    const { host } = fakeHost([PR], failingStatus);
    host.getPrStatus = vi.fn(async () => {
      throw new Error("gh: rate limited");
    });
    const { backend } = fakeBackend();
    const queue = new MemoryCiFixQueueStore();
    await queue.add(7);
    const { deps, agent } = baseDeps(host, backend, { status: "noop" }, queue);

    const results = await respondTick(deps, config);

    expect(results).toEqual([{ prNumber: 7, state: "noop" }]);
    expect(agent.run).not.toHaveBeenCalled();
    expect(await queue.has(7)).toBe(true);
  });

  it("sweeps a queued PR number that is no longer open", async () => {
    const { host } = fakeHost([], failingStatus);
    const { backend } = fakeBackend();
    const queue = new MemoryCiFixQueueStore();
    await queue.add(99);
    const { deps } = baseDeps(host, backend, { status: "noop" }, queue);

    await respondTick(deps, config);

    expect(await queue.has(99)).toBe(false);
  });
});
