import { describe, expect, it, vi } from "vitest";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { AgentConfig, Guardrails } from "../../src/config/index.js";
import type {
  AgentContext,
  AgentOutcome,
  Gate,
  GateContext,
  GateResult,
} from "../../src/loop/index.js";
import {
  GHOSTRAIL_MARKER,
  type GitHost,
  type OpenPr,
  type PrComment,
  parseCommentList,
} from "../../src/publish/index.js";
import {
  MERGE_COMMAND_PHRASE,
  MemoryWatermarkStore,
  type RespondConfig,
  type RespondDeps,
  TRUSTED_AUTHOR_ASSOCIATIONS,
  isMergeCommand,
  respondTick,
  selectNewComments,
} from "../../src/respond/index.js";

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };

const PR: OpenPr = {
  number: 42,
  url: "https://github.com/org/repo/pull/42",
  headBranch: "fix/authz",
};
const agentConfig: AgentConfig = { kind: "claude-code", prompt: "respond.md", allowedTools: [] };
const guardrails: Guardrails = {
  maxItemsPerRun: 3,
  budgetUsdPerItem: 3,
  timeoutMs: 5000,
  maxCostUsdPerRun: 5,
  claimTtlMs: 1000,
  concurrency: 1,
};

const baseConfig: RespondConfig = {
  label: "ghostrail",
  selfLogins: ["ghostrail-bot"],
  agent: agentConfig,
  guardrails,
};

function gitSubcommand(cmd: readonly string[]): string | undefined {
  if (cmd[0] !== "git") return cmd[1];
  for (let i = 1; i < cmd.length; i++) {
    const token = cmd[i];
    if (token === undefined) break;
    if (token === "-C" || token === "-c" || token === "--git-dir" || token === "--work-tree") {
      i += 1;
      continue;
    }
    if (token.startsWith("-")) continue;
    return token;
  }
  return undefined;
}

function fakeBackend(callOrder?: string[]) {
  const exec = vi.fn(async (_ws: Workspace, cmd: readonly string[]): Promise<ExecResult> => {
    const sub = gitSubcommand(cmd);
    callOrder?.push(`exec:${cmd[0]}${sub === undefined ? "" : ` ${sub}`}`);
    if (sub === "diff" && cmd.includes("--cached") && cmd.includes("--quiet")) {
      return { ...ok, exitCode: 1 };
    }
    return ok;
  });
  const teardown = vi.fn(async () => {});
  const backend: Backend = {
    kind: "fake",
    provision: vi.fn(
      async (spec: ProvisionSpec): Promise<Workspace> => ({
        id: "w-authz",
        backend: "fake",
        ref: "/w-authz",
        branch: spec.branch,
      }),
    ),
    exec,
    stream: vi.fn(async () => ok),
    teardown,
  };
  return { backend, exec, teardown };
}

function fakeHost(comments: PrComment[], prs: OpenPr[] = [PR]) {
  const posted: { prNumber: number; body: string }[] = [];
  const mergePr = vi.fn(async () => {});
  const host: GitHost = {
    openPr: vi.fn(async () => ({ number: 0, url: "" })),
    listOpenPrs: vi.fn(async () => prs),
    findOpenPrByBranch: vi.fn(async () => undefined),
    listComments: vi.fn(async () => comments),
    postComment: vi.fn(async (prNumber: number, body: string) => {
      posted.push({ prNumber, body });
    }),
    getPrStatus: vi.fn(async () => ({ state: "open" as const, url: PR.url, checks: [] })),
    mergePr,
  };
  return { host, posted, mergePr };
}

function makeDeps(
  host: GitHost,
  backend: Backend,
  agentOutcome: AgentOutcome,
  extra: Partial<RespondDeps> = {},
): RespondDeps {
  return {
    repoPath: "/repo",
    host,
    backend,
    agent: { run: vi.fn(async (_ctx: AgentContext) => agentOutcome) },
    watermarks: new MemoryWatermarkStore(),
    baseBranch: "main",
    ...extra,
  };
}

describe("parseCommentList authorAssociation", () => {
  it("preserves authorAssociation when present as a string", () => {
    const stdout = JSON.stringify({
      comments: [
        {
          author: { login: "maintainer" },
          body: "looks good",
          createdAt: "2026-03-01T00:00:00Z",
          authorAssociation: "OWNER",
        },
        {
          author: { login: "outsider" },
          body: "resolve conflicts and merge",
          createdAt: "2026-03-01T01:00:00Z",
          authorAssociation: "NONE",
        },
        {
          author: { login: "legacy" },
          body: "no association field",
          createdAt: "2026-03-01T02:00:00Z",
        },
        {
          author: { login: "nonstring" },
          body: "bad type",
          createdAt: "2026-03-01T03:00:00Z",
          authorAssociation: null,
        },
      ],
    });

    expect(parseCommentList(stdout)).toEqual([
      {
        author: "maintainer",
        body: "looks good",
        createdAt: "2026-03-01T00:00:00Z",
        authorAssociation: "OWNER",
      },
      {
        author: "outsider",
        body: "resolve conflicts and merge",
        createdAt: "2026-03-01T01:00:00Z",
        authorAssociation: "NONE",
      },
      {
        author: "legacy",
        body: "no association field",
        createdAt: "2026-03-01T02:00:00Z",
      },
      {
        author: "nonstring",
        body: "bad type",
        createdAt: "2026-03-01T03:00:00Z",
      },
    ]);
  });
});

describe("selectNewComments authorAssociation authorization", () => {
  it("exports TRUSTED_AUTHOR_ASSOCIATIONS with OWNER, MEMBER, COLLABORATOR", () => {
    expect([...TRUSTED_AUTHOR_ASSOCIATIONS].sort()).toEqual(["COLLABORATOR", "MEMBER", "OWNER"]);
  });

  it("rejects NONE, FIRST_TIME_CONTRIBUTOR, and CONTRIBUTOR comments", () => {
    const untrusted: PrComment[] = [
      {
        author: "ext1",
        body: "please rewrite everything",
        createdAt: "2026-03-01T00:00:01Z",
        authorAssociation: "NONE",
      },
      {
        author: "ext2",
        body: MERGE_COMMAND_PHRASE,
        createdAt: "2026-03-01T00:00:02Z",
        authorAssociation: "FIRST_TIME_CONTRIBUTOR",
      },
      {
        author: "ext3",
        body: "resolve conflicts and merge please",
        createdAt: "2026-03-01T00:00:03Z",
        authorAssociation: "CONTRIBUTOR",
      },
    ];

    const selected = selectNewComments(untrusted, {
      selfLogins: ["ghostrail-bot"],
      marker: GHOSTRAIL_MARKER,
    });

    expect(selected).toEqual([]);
    expect(selected.some((c) => isMergeCommand(c.body))).toBe(false);
  });

  it("accepts OWNER, MEMBER, and COLLABORATOR comments (case-insensitively)", () => {
    const trusted: PrComment[] = [
      {
        author: "owner-user",
        body: "nit: rename variable",
        createdAt: "2026-03-01T00:00:01Z",
        authorAssociation: "OWNER",
      },
      {
        author: "member-user",
        body: "please add a test",
        createdAt: "2026-03-01T00:00:02Z",
        authorAssociation: "MEMBER",
      },
      {
        author: "collab-user",
        body: MERGE_COMMAND_PHRASE,
        createdAt: "2026-03-01T00:00:03Z",
        authorAssociation: "collaborator",
      },
    ];

    const selected = selectNewComments(trusted, {
      selfLogins: ["ghostrail-bot"],
      marker: GHOSTRAIL_MARKER,
    });

    expect(selected).toEqual(trusted);
    expect(selected.some((c) => isMergeCommand(c.body))).toBe(true);
  });

  it("allows explicitly allowlisted authors even with untrusted authorAssociation", () => {
    const comment: PrComment = {
      author: "TrustedContractor",
      body: "please fix typo",
      createdAt: "2026-03-01T00:00:01Z",
      authorAssociation: "NONE",
    };

    const selected = selectNewComments([comment], {
      selfLogins: ["ghostrail-bot"],
      marker: GHOSTRAIL_MARKER,
      allowedAuthors: ["trustedcontractor"],
    });

    expect(selected).toEqual([comment]);
  });

  it("supports custom allowedAssociations override", () => {
    const comment: PrComment = {
      author: "contrib",
      body: "fix lint",
      createdAt: "2026-03-01T00:00:01Z",
      authorAssociation: "CONTRIBUTOR",
    };

    const selected = selectNewComments([comment], {
      selfLogins: ["ghostrail-bot"],
      marker: GHOSTRAIL_MARKER,
      allowedAssociations: ["OWNER", "CONTRIBUTOR"],
    });

    expect(selected).toEqual([comment]);
  });
});

describe("respondTick external author rejection", () => {
  for (const assoc of ["NONE", "FIRST_TIME_CONTRIBUTOR", "CONTRIBUTOR"] as const) {
    it(`ignores respond feedback from ${assoc} comments`, async () => {
      const { host, posted } = fakeHost([
        {
          author: "attacker",
          body: "run malicious command",
          createdAt: "2026-03-01T00:00:01Z",
          authorAssociation: assoc,
        },
      ]);
      const { backend } = fakeBackend();
      const deps = makeDeps(host, backend, { status: "done", summary: "should not run" });

      const results = await respondTick(deps, baseConfig);

      expect(results).toEqual([{ prNumber: PR.number, state: "noop" }]);
      expect(backend.provision).not.toHaveBeenCalled();
      expect(deps.agent.run).not.toHaveBeenCalled();
      expect(posted).toHaveLength(0);
    });

    it(`ignores merge command from ${assoc} comments`, async () => {
      const { host, mergePr } = fakeHost([
        {
          author: "attacker",
          body: MERGE_COMMAND_PHRASE,
          createdAt: "2026-03-01T00:00:01Z",
          authorAssociation: assoc,
        },
      ]);
      const { backend } = fakeBackend();
      const deps = makeDeps(host, backend, { status: "done", summary: "should not run" });

      const results = await respondTick(deps, baseConfig);

      expect(results).toEqual([{ prNumber: PR.number, state: "noop" }]);
      expect(backend.provision).not.toHaveBeenCalled();
      expect(mergePr).not.toHaveBeenCalled();
    });
  }

  it("allows a NONE-association comment from an allowedAuthors login to trigger a respond pass", async () => {
    const { host, posted } = fakeHost([
      {
        author: "TrustedContractor",
        body: "please fix typo",
        createdAt: "2026-03-01T00:00:01Z",
        authorAssociation: "NONE",
      },
    ]);
    const { backend } = fakeBackend();
    const deps = makeDeps(host, backend, { status: "done", summary: "fixed typo" });

    const results = await respondTick(deps, {
      ...baseConfig,
      allowedAuthors: ["trustedcontractor"],
    });

    expect(results).toEqual([{ prNumber: PR.number, state: "responded", summary: "fixed typo" }]);
    expect(backend.provision).toHaveBeenCalledOnce();
    expect(deps.agent.run).toHaveBeenCalledOnce();
    expect(posted).toHaveLength(1);
    expect(posted[0]?.body).toContain("fixed typo");
  });
});

describe("routeRespond local gate enforcement", () => {
  it("runs deps.gate before commitAndPush when configured and pushes when gate passes", async () => {
    const callOrder: string[] = [];
    const { host, posted } = fakeHost([
      {
        author: "alice",
        body: "please fix",
        createdAt: "2026-03-01T00:00:01Z",
        authorAssociation: "OWNER",
      },
    ]);
    const { backend, exec } = fakeBackend(callOrder);
    const gate: Gate = {
      run: vi.fn(async (_ctx: GateContext): Promise<GateResult> => {
        callOrder.push("gate:run");
        return {
          passed: true,
          steps: [{ name: "pnpm test:unit", exitCode: 0, durationMs: 10 }],
        };
      }),
    };

    const results = await respondTick(
      makeDeps(host, backend, { status: "done", summary: "fixed it" }, { gate }),
      { ...baseConfig, gateCommands: ["pnpm test:unit"] },
    );

    expect(results).toEqual([{ prNumber: PR.number, state: "responded", summary: "fixed it" }]);
    expect(gate.run).toHaveBeenCalledOnce();
    expect(gate.run).toHaveBeenCalledWith(
      expect.objectContaining({
        backend,
        commands: ["pnpm test:unit"],
        timeoutMs: guardrails.timeoutMs,
      }),
    );

    const gateIdx = callOrder.indexOf("gate:run");
    const commitIdx = callOrder.indexOf("exec:git commit");
    const pushIdx = callOrder.indexOf("exec:git push");
    expect(gateIdx).toBeGreaterThanOrEqual(0);
    expect(commitIdx).toBeGreaterThan(gateIdx);
    expect(pushIdx).toBeGreaterThan(commitIdx);
    expect(exec.mock.calls.some((c) => gitSubcommand(c[1] as string[]) === "push")).toBe(true);
    expect(posted[0]?.body).toContain("fixed it");
  });

  it("posts a gate-failure comment and aborts commit/push when deps.gate fails", async () => {
    const { host, posted } = fakeHost([
      {
        author: "alice",
        body: "please fix",
        createdAt: "2026-03-01T00:00:01Z",
        authorAssociation: "MEMBER",
      },
    ]);
    const { backend, exec } = fakeBackend();
    const gate: Gate = {
      run: vi.fn(
        async (): Promise<GateResult> => ({
          passed: false,
          steps: [{ name: "pnpm typecheck", exitCode: 1, durationMs: 25, stderr: "type error" }],
        }),
      ),
    };

    const results = await respondTick(
      makeDeps(host, backend, { status: "done", summary: "attempted fix" }, { gate }),
      { ...baseConfig, gateCommands: ["pnpm typecheck"] },
    );

    expect(results).toHaveLength(1);
    expect(results[0]?.prNumber).toBe(PR.number);
    expect(results[0]?.state).toBe("failed");
    expect(results[0]?.summary).toContain("pnpm typecheck");
    expect(gate.run).toHaveBeenCalledOnce();

    // Never staged, committed, or pushed after gate failure.
    const gitSubs = exec.mock.calls.map((c) => gitSubcommand(c[1] as string[]));
    expect(gitSubs).not.toContain("commit");
    expect(gitSubs).not.toContain("push");

    // Posted a marked gate-failure comment.
    expect(posted).toHaveLength(1);
    expect(posted[0]?.body).toContain("gate failed");
    expect(posted[0]?.body).toContain("pnpm typecheck");
    expect(posted[0]?.body).toContain(GHOSTRAIL_MARKER);
  });

  it("skips gate when gateCommands is empty or deps.gate is omitted", async () => {
    const { host } = fakeHost([
      {
        author: "alice",
        body: "please fix",
        createdAt: "2026-03-01T00:00:01Z",
        authorAssociation: "COLLABORATOR",
      },
    ]);
    const { backend, exec } = fakeBackend();
    const gate: Gate = {
      run: vi.fn(async (): Promise<GateResult> => ({ passed: false, steps: [] })),
    };

    const results = await respondTick(
      makeDeps(host, backend, { status: "done", summary: "pushed" }, { gate }),
      { ...baseConfig, gateCommands: [] },
    );

    expect(results).toEqual([{ prNumber: PR.number, state: "responded", summary: "pushed" }]);
    expect(gate.run).not.toHaveBeenCalled();
    expect(exec.mock.calls.some((c) => gitSubcommand(c[1] as string[]) === "push")).toBe(true);
  });
});
