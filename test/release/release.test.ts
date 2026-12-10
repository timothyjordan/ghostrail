import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { GhostrailConfig } from "../../src/config/index.js";
import type { AgentConfig, Guardrails } from "../../src/config/index.js";
import { buildReleaseDeps } from "../../src/factory/build.js";
import { GlobalStore } from "../../src/global/store.js";
import type { AgentContext, AgentOutcome } from "../../src/loop/index.js";
import {
  type ReleaseDeps,
  type ReleaseRunConfig,
  clearReleaseRequest,
  readReleaseRequest,
  releaseNow,
  releaseTick,
  requestRelease,
  writeReleaseRequest,
} from "../../src/release/index.js";
import { type RunEvent, foldRun } from "../../src/store/index.js";

/**
 * Oracle: specs/release-pass.spec.md, "The release pass" and "Requesting a
 * release".
 */

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };

function fakeBackend() {
  const provisions: ProvisionSpec[] = [];
  const teardown = vi.fn(async () => {});
  const backend: Backend = {
    kind: "fake",
    provision: vi.fn(async (spec: ProvisionSpec): Promise<Workspace> => {
      provisions.push(spec);
      return { id: "w", backend: "fake", ref: "/w", branch: spec.branch };
    }),
    exec: vi.fn(async (): Promise<ExecResult> => ok),
    stream: vi.fn(async () => ok),
    teardown,
  };
  return { backend, provisions, teardown };
}

class MemorySink {
  events: RunEvent[] = [];
  async emit(event: RunEvent): Promise<void> {
    this.events.push(event);
  }
}

const agentConfig: AgentConfig = { kind: "claude-code", prompt: "release.md", allowedTools: [] };
const guardrails: Guardrails = {
  maxItemsPerRun: 3,
  budgetUsdPerItem: 3,
  timeoutMs: 1000,
  maxCostUsdPerRun: 5,
  claimTtlMs: 1000,
  concurrency: 1,
};
const config: ReleaseRunConfig = { agent: agentConfig, guardrails };

function deps(
  backend: Backend,
  events: MemorySink,
  stateDir: string,
  outcome: AgentOutcome,
): ReleaseDeps {
  return {
    repoPath: "/repo",
    backend,
    agent: { run: vi.fn(async (_ctx: AgentContext) => outcome) },
    baseBranch: "main",
    events,
    stateDir,
  };
}

let stateDir: string;

beforeEach(async () => {
  stateDir = await mkdtemp(join(tmpdir(), "ghostrail-release-"));
});

afterEach(async () => {
  await rm(stateDir, { recursive: true, force: true });
});

describe("requestRelease", () => {
  it("mints a run id, emits a claimed event, and persists the request", async () => {
    const events = new MemorySink();
    const request = await requestRelease(stateDir, events);
    expect(request.runId).toBeTruthy();
    expect(events.events).toEqual([
      {
        type: "claimed",
        runId: request.runId,
        ts: request.requestedAt,
        itemId: "release",
        title: "cut a release",
        kind: "release",
      },
    ]);
    const row = foldRun(request.runId, events.events);
    expect(row.state).toBeUndefined(); // in-progress until an outcome lands
    await expect(readReleaseRequest(stateDir)).resolves.toEqual(request);
  });

  it("is idempotent: a pending request is returned as-is, not duplicated", async () => {
    const events = new MemorySink();
    const first = await requestRelease(stateDir, events);
    const second = await requestRelease(stateDir, events);
    expect(second).toEqual(first);
    expect(events.events).toHaveLength(1);
  });

  it("deduplicates concurrent requestRelease calls atomically without emitting duplicate claimed rows", async () => {
    const events = new MemorySink();
    const results = await Promise.all(
      Array.from({ length: 8 }, () => requestRelease(stateDir, events)),
    );
    const uniqueRunIds = new Set(results.map((r) => r.runId));
    expect(uniqueRunIds.size).toBe(1);
    expect(events.events.filter((e) => e.type === "claimed")).toHaveLength(1);
    const files = await readdir(stateDir);
    expect(files.filter((name) => name.includes(".tmp-"))).toEqual([]);
  });

  it("replaces a stale malformed release-request.json cleanly and deduplicates concurrent callers", async () => {
    const reqPath = join(stateDir, "release-request.json");
    await writeFile(reqPath, "{corrupt", "utf8");
    const oldTime = new Date(Date.now() - 60_000);
    await utimes(reqPath, oldTime, oldTime);

    const events = new MemorySink();
    const results = await Promise.all(
      Array.from({ length: 4 }, () => requestRelease(stateDir, events)),
    );
    const uniqueRunIds = new Set(results.map((r) => r.runId));
    expect(uniqueRunIds.size).toBe(1);
    expect(events.events.filter((e) => e.type === "claimed")).toHaveLength(1);
    await expect(readReleaseRequest(stateDir)).resolves.toEqual(results[0]);
  });

  it("refuses to overwrite a freshly written unreadable release-request.json", async () => {
    const reqPath = join(stateDir, "release-request.json");
    await writeFile(reqPath, "{corrupt", "utf8");

    const events = new MemorySink();
    await expect(requestRelease(stateDir, events)).rejects.toThrow(/unreadable/);
    expect(events.events).toHaveLength(0);
  });
});

describe("releaseTick", () => {
  it("does nothing when there is no pending request", async () => {
    const events = new MemorySink();
    const { backend } = fakeBackend();
    const result = await releaseTick(deps(backend, events, stateDir, { status: "noop" }), config);
    expect(result).toBeUndefined();
    expect(backend.provision).not.toHaveBeenCalled();
  });

  it("runs the pending request, attached to the base branch, and clears it", async () => {
    const events = new MemorySink();
    await requestRelease(stateDir, events);
    const { backend, provisions, teardown } = fakeBackend();
    const result = await releaseTick(
      deps(backend, events, stateDir, { status: "done", summary: "cut 1.2.3" }),
      config,
    );
    expect(result?.state).toBe("released");
    expect(result?.summary).toBe("cut 1.2.3");
    expect(provisions[0]).toMatchObject({ branch: "main", baseBranch: "main", mode: "attach" });
    expect(teardown).toHaveBeenCalledOnce();
    await expect(readReleaseRequest(stateDir)).resolves.toBeUndefined();
  });

  it("clears the request even when the run fails, so a fresh one can be made", async () => {
    const events = new MemorySink();
    await requestRelease(stateDir, events);
    const { backend } = fakeBackend();
    backend.provision = vi.fn(async () => {
      throw new Error("provisioning exploded");
    });
    const result = await releaseTick(deps(backend, events, stateDir, { status: "noop" }), config);
    expect(result?.state).toBe("failed");
    expect(result?.summary).toContain("provisioning exploded");
    await expect(readReleaseRequest(stateDir)).resolves.toBeUndefined();
  });

  it("records claimed, provisioned, agent_finished, and outcome, in order", async () => {
    const events = new MemorySink();
    const { runId } = await requestRelease(stateDir, events);
    const { backend } = fakeBackend();
    await releaseTick(
      deps(backend, events, stateDir, { status: "done", summary: "cut it" }),
      config,
    );
    expect(events.events.map((e) => e.type)).toEqual([
      "claimed",
      "provisioned",
      "agent_finished",
      "outcome",
    ]);
    const row = foldRun(runId, events.events);
    expect(row.kind).toBe("release");
    expect(row.state).toBe("released");
    expect(row.summary).toBe("cut it");
  });

  it.each([
    [{ status: "blocked", questions: "which version?" } as const, "blocked", "which version?"],
    [{ status: "failed", error: "npm publish failed" } as const, "failed", "npm publish failed"],
    [{ status: "noop", reason: "already released" } as const, "noop", "already released"],
  ])("maps agent outcome %o to release state %s", async (outcome, state, summary) => {
    const events = new MemorySink();
    await requestRelease(stateDir, events);
    const { backend } = fakeBackend();
    const result = await releaseTick(deps(backend, events, stateDir, outcome), config);
    expect(result?.state).toBe(state);
    expect(result?.summary).toBe(summary);
  });

  it("skips when lock is held and leaves the pending request intact", async () => {
    const events = new MemorySink();
    const pending = await requestRelease(stateDir, events);
    const { backend } = fakeBackend();
    const lock = { acquire: vi.fn(async () => false), release: vi.fn(async () => {}) };
    const result = await releaseTick(
      { ...deps(backend, events, stateDir, { status: "done", summary: "ok" }), lock },
      config,
    );
    expect(result).toBeUndefined();
    expect(backend.provision).not.toHaveBeenCalled();
    expect(lock.release).not.toHaveBeenCalled();
    await expect(readReleaseRequest(stateDir)).resolves.toEqual(pending);
  });

  it("clears release-request.json under lock before launching runRelease", async () => {
    const events = new MemorySink();
    await requestRelease(stateDir, events);
    const { backend } = fakeBackend();
    let requestPresentDuringProvision: boolean | undefined;
    backend.provision = vi.fn(async (spec) => {
      requestPresentDuringProvision = (await readReleaseRequest(stateDir)) !== undefined;
      return { id: "w", backend: "fake", ref: "/w", branch: spec.branch };
    });
    const lock = { acquire: vi.fn(async () => true), release: vi.fn(async () => {}) };
    const result = await releaseTick(
      { ...deps(backend, events, stateDir, { status: "done", summary: "ok" }), lock },
      config,
    );
    expect(result?.state).toBe("released");
    expect(requestPresentDuringProvision).toBe(false);
    expect(lock.acquire).toHaveBeenCalledOnce();
    expect(lock.release).toHaveBeenCalledOnce();
  });
});

describe("releaseNow", () => {
  it("starts a fresh release when none is pending", async () => {
    const events = new MemorySink();
    const { backend } = fakeBackend();
    const result = await releaseNow(
      deps(backend, events, stateDir, { status: "done", summary: "cut 2.0.0" }),
      config,
    );
    expect(result.state).toBe("released");
    await expect(readReleaseRequest(stateDir)).resolves.toBeUndefined();
  });

  it("continues a request already pending instead of opening a second row", async () => {
    const events = new MemorySink();
    const pending = await requestRelease(stateDir, events);
    const { backend } = fakeBackend();
    const result = await releaseNow(
      deps(backend, events, stateDir, { status: "done", summary: "cut it" }),
      config,
    );
    expect(result.runId).toBe(pending.runId);
    expect(events.events.filter((e) => e.type === "claimed")).toHaveLength(1);
  });

  it("queues the release on disk when lock is held so watch picks it up", async () => {
    const events = new MemorySink();
    const { backend } = fakeBackend();
    const lock = { acquire: vi.fn(async () => false), release: vi.fn(async () => {}) };
    const result = await releaseNow(
      { ...deps(backend, events, stateDir, { status: "done", summary: "ok" }), lock },
      config,
    );
    expect(result.state).toBe("queued");
    expect(result.runId).toBeTruthy();
    expect(backend.provision).not.toHaveBeenCalled();
    expect(lock.release).not.toHaveBeenCalled();
    expect(events.events.filter((e) => e.type === "claimed")).toHaveLength(1);
    const queued = await readReleaseRequest(stateDir);
    expect(queued?.runId).toBe(result.runId);
  });

  it("returns noop when lock is held and another pass already cleared release-request.json", async () => {
    const events = new MemorySink();
    const { backend } = fakeBackend();
    const lock = {
      acquire: vi.fn(async () => {
        // Simulate another pass claiming and clearing the request while holding the lock.
        await clearReleaseRequest(stateDir);
        return false;
      }),
      release: vi.fn(async () => {}),
    };
    const result = await releaseNow(
      { ...deps(backend, events, stateDir, { status: "done", summary: "ok" }), lock },
      config,
    );
    expect(result.state).toBe("noop");
    expect(result.summary).toContain("already being handled by another pass");
    expect(backend.provision).not.toHaveBeenCalled();
    expect(lock.release).not.toHaveBeenCalled();
    await expect(readReleaseRequest(stateDir)).resolves.toBeUndefined();
  });
});

describe("readReleaseRequest / writeReleaseRequest / clearReleaseRequest", () => {
  it("returns undefined when there is no file, or it is malformed", async () => {
    await expect(readReleaseRequest(stateDir)).resolves.toBeUndefined();
    await writeReleaseRequest(stateDir, { runId: "", requestedAt: 1 });
    // An empty runId is not a usable request.
    await expect(readReleaseRequest(stateDir)).resolves.toBeUndefined();
  });

  it("round-trips a well-formed request", async () => {
    const request = { runId: "abc", requestedAt: 42 };
    await writeReleaseRequest(stateDir, request);
    await expect(readReleaseRequest(stateDir)).resolves.toEqual(request);
    await clearReleaseRequest(stateDir);
    await expect(readReleaseRequest(stateDir)).resolves.toBeUndefined();
  });

  it("clearing an already-absent request is not an error", async () => {
    await expect(clearReleaseRequest(stateDir)).resolves.toBeUndefined();
  });
});

describe("release provisioning parity (AUD-009)", () => {
  it("provisions with source + clone: true and stages artifacts when configured", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ghostrail-release-parity-"));
    try {
      const globalStore = new GlobalStore(dir);
      await mkdir(join(dir, "artifacts"), { recursive: true });
      await writeFile(join(dir, "artifacts", "release-notes.md"), "notes", "utf8");

      const provisions: ProvisionSpec[] = [];
      const execCalls: (readonly string[])[] = [];
      const ok: ExecResult = {
        exitCode: 0,
        stdout: "",
        stderr: "",
        durationMs: 1,
        timedOut: false,
      };
      const backend: Backend = {
        kind: "fake",
        provision: vi.fn(async (spec: ProvisionSpec): Promise<Workspace> => {
          provisions.push(spec);
          return { id: "w", backend: "fake", ref: "/w", branch: spec.branch };
        }),
        exec: vi.fn(async (_ws: Workspace, cmd: readonly string[]) => {
          execCalls.push(cmd);
          return ok;
        }),
        stream: vi.fn(async () => ok),
        teardown: vi.fn(async () => {}),
      };

      const result = await releaseNow(
        {
          repoPath: "/local/repo",
          source: "https://github.com/org/repo.git",
          globalStore,
          artifacts: ["release-notes.md"],
          backend,
          agent: { run: vi.fn(async () => ({ status: "done" as const, summary: "v1.0.0" })) },
          baseBranch: "main",
          stateDir: dir,
        },
        {
          agent: { kind: "claude-code", prompt: "prompts/release.md", allowedTools: [] },
          guardrails: {
            maxItemsPerRun: 1,
            budgetUsdPerItem: 2,
            timeoutMs: 1000,
            maxCostUsdPerRun: 5,
            claimTtlMs: 1000,
            concurrency: 1,
          },
        },
      );

      expect(result.state).toBe("released");
      expect(provisions[0]).toMatchObject({
        repoPath: "https://github.com/org/repo.git",
        clone: true,
        mode: "attach",
      });
      expect(
        execCalls.some((cmd) =>
          cmd.some((part) => part.includes(".ghostrail/artifacts/release-notes.md")),
        ),
      ).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("buildReleaseDeps forwards factory.source, globalStore, and artifacts", () => {
    const globalStore = new GlobalStore("/tmp/fake-global");
    const cfg: GhostrailConfig = {
      factory: {
        name: "demo",
        baseBranch: "main",
        source: "https://github.com/org/repo.git",
      },
      source: { kind: "linear", team: "TJ", eligible: { labels: [] } },
      backend: { kind: "local-worktree", managedCheckout: true },
      agent: { kind: "claude-code", prompt: "prompts/resolve.md", allowedTools: [] },
      gate: { commands: [] },
      output: {
        openPr: true,
        branchPrefix: "ghostrail",
        draft: true,
        autoMerge: false,
        commitType: "fix",
      },
      guardrails: {
        maxItemsPerRun: 1,
        budgetUsdPerItem: 2,
        timeoutMs: 1000,
        maxCostUsdPerRun: 5,
        claimTtlMs: 1000,
        concurrency: 1,
      },
      release: { prompt: "prompts/release.md" },
      artifacts: ["release-notes.md"],
    };
    const { deps } = buildReleaseDeps(cfg, {
      repoPath: "/repo",
      stateDir: "/state",
      linearApiKey: "",
      lock: { acquire: async () => true, release: async () => {} },
      globalStore,
    });
    expect(deps.source).toBe("https://github.com/org/repo.git");
    expect(deps.globalStore).toBe(globalStore);
    expect(deps.artifacts).toEqual(["release-notes.md"]);
  });
});
