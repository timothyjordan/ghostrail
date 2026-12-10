import { describe, expect, it, vi } from "vitest";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { AgentConfig, Guardrails } from "../../src/config/index.js";
import type { AgentContext, AgentOutcome } from "../../src/loop/index.js";
import type { Comment, Source, WorkItem } from "../../src/loop/ports.js";
import {
  GHOSTRAIL_MARKER,
  type GitHost,
  type OpenPr,
  type PrComment,
} from "../../src/publish/index.js";
import { MemoryWatermarkStore, type RespondConfig } from "../../src/respond/index.js";
import { type RespondDeps, extractIssueId, respondTick } from "../../src/respond/respond.js";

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

function fakeSource(comments: Comment[]) {
  const listComments = vi.fn(async (_item: WorkItem): Promise<Comment[]> => comments);
  const source: Source = {
    listEligible: vi.fn(async (): Promise<WorkItem[]> => []),
    claim: vi.fn(async () => true),
    comment: vi.fn(async () => {}),
    listComments,
    reassignToHuman: vi.fn(async () => {}),
    reset: vi.fn(async () => {}),
  };
  return { source, listComments };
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

function deps(
  host: GitHost,
  backend: Backend,
  agentOutcome: AgentOutcome,
  source?: Source,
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
  if (source) d.source = source;
  return { deps: d, agent };
}

const trackerComment = (overrides: Partial<Comment> = {}): Comment => ({
  author: "alice",
  body: "please tweak the tracker",
  createdAt: "2026-02-01T00:00:00Z",
  ...overrides,
});

describe("extractIssueId", () => {
  it("uppercases the id from a prefixed, slugged branch", () => {
    expect(extractIssueId("fix/tj-123-some-title")).toBe("TJ-123");
  });

  it("uppercases the id from a prefixed branch with no title slug", () => {
    expect(extractIssueId("fix/tj-123")).toBe("TJ-123");
  });

  it("handles other prefixes and single-digit numbers", () => {
    expect(extractIssueId("content/ab-7-x")).toBe("AB-7");
  });

  it("returns undefined when the second segment is not <letters>-<number>", () => {
    expect(extractIssueId("fix/abc123-foo")).toBeUndefined();
  });

  it("returns undefined for a branch with no slash", () => {
    expect(extractIssueId("main")).toBeUndefined();
  });

  it("returns undefined when the second segment is a plain word slug", () => {
    expect(extractIssueId("feature/foo-bar")).toBeUndefined();
  });
});

describe("respondTick folds tracker comments", () => {
  const prTj5: OpenPr = { number: 5, url: "http://x/5", headBranch: "fix/tj-5-title" };

  it("runs the agent when only a fresh, unmarked, non-self tracker comment exists", async () => {
    const { host } = fakeHost([], [prTj5]);
    const { backend } = fakeBackend();
    const { source, listComments } = fakeSource([trackerComment()]);
    const { deps: d, agent } = deps(
      host,
      backend,
      { status: "done", summary: "done tweaking" },
      source,
    );

    const results = await respondTick(d, config);

    expect(results[0]?.prNumber).toBe(5);
    expect(results[0]?.state).not.toBe("noop");
    expect(agent.run).toHaveBeenCalledOnce();
    expect(backend.provision).toHaveBeenCalledOnce();
    // The tracker was queried for the branch's encoded issue id.
    expect(listComments).toHaveBeenCalledWith(expect.objectContaining({ id: "TJ-5" }));
  });

  it("ignores a tracker comment carrying the ghostrail marker", async () => {
    const { host } = fakeHost([], [prTj5]);
    const { backend } = fakeBackend();
    const { source } = fakeSource([
      trackerComment({ author: "ghostrail-bot", body: `auto ${GHOSTRAIL_MARKER}` }),
    ]);
    const { deps: d, agent } = deps(host, backend, { status: "done", summary: "x" }, source);

    const results = await respondTick(d, config);

    expect(results[0]?.state).toBe("noop");
    expect(agent.run).not.toHaveBeenCalled();
    expect(backend.provision).not.toHaveBeenCalled();
  });

  it("does not consult the tracker when deps.source is undefined", async () => {
    const { host } = fakeHost([], [prTj5]);
    const { backend } = fakeBackend();
    const { source, listComments } = fakeSource([trackerComment()]);
    // Source is created but NOT wired into deps.
    const { deps: d, agent } = deps(host, backend, { status: "done", summary: "x" });

    const results = await respondTick(d, config);

    expect(results[0]?.state).toBe("noop");
    expect(agent.run).not.toHaveBeenCalled();
    expect(listComments).not.toHaveBeenCalled();
    void source;
  });

  it("does not consult the tracker for a branch that encodes no issue id", async () => {
    const prNoId: OpenPr = { number: 9, url: "http://x/9", headBranch: "feature/foo-bar" };
    const { host } = fakeHost([], [prNoId]);
    const { backend } = fakeBackend();
    const { source, listComments } = fakeSource([trackerComment()]);
    const { deps: d, agent } = deps(host, backend, { status: "done", summary: "x" }, source);

    const results = await respondTick(d, config);

    expect(results[0]?.state).toBe("noop");
    expect(agent.run).not.toHaveBeenCalled();
    expect(listComments).not.toHaveBeenCalled();
  });
});
