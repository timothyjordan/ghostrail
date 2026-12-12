import { describe, expect, it, vi } from "vitest";
import type { Backend, ExecResult, Workspace } from "../../src/backend/types.js";
import { DEFAULT_GUARDRAILS, parseConfig } from "../../src/config/index.js";
import {
  GitHubPublisher,
  PathGuardrailError,
  checkStagedPaths,
  matchesGlob,
} from "../../src/publish/index.js";
import type { GitHost, OpenPr } from "../../src/publish/index.js";
import { MemoryWatermarkStore, commitAndPush, respondTick } from "../../src/respond/index.js";

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };
const ws: Workspace = { id: "w1", backend: "fake", ref: "/w1", branch: "ghostrail/tj-1-report" };

describe("matchesGlob and checkStagedPaths", () => {
  it("matches *, **, ?, character classes, and brace alternation", () => {
    expect(matchesGlob("reports/2026/weekly.md", "reports/**")).toBe(true);
    expect(matchesGlob("reports/weekly.md", "reports/**")).toBe(true);
    expect(matchesGlob("src/index.ts", "reports/**")).toBe(false);

    expect(matchesGlob("README.md", "**/*.md")).toBe(true);
    expect(matchesGlob("docs/guide/intro.md", "**/*.md")).toBe(true);
    expect(matchesGlob("docs/guide/intro.txt", "**/*.md")).toBe(false);

    expect(matchesGlob("reports/q1.json", "reports/*.{md,json}")).toBe(true);
    expect(matchesGlob("reports/q1.yaml", "reports/*.{md,json}")).toBe(false);

    expect(matchesGlob(".github/workflows/ci.yml", ".github/**")).toBe(true);
    expect(matchesGlob("a1.md", "a?.md")).toBe(true);
    expect(matchesGlob("a12.md", "a?.md")).toBe(false);
  });

  it("flags paths outside allowed_paths and paths matching forbidden_paths", () => {
    const result = checkStagedPaths(["reports/weekly.md", "reports/secret.env", "package.json"], {
      allowedPaths: ["reports/**"],
      forbiddenPaths: ["**/*.env", ".github/**"],
    });
    expect(result.notAllowed).toEqual(["package.json"]);
    expect(result.forbidden).toEqual(["reports/secret.env"]);
  });
});

describe("[output].allowed_paths and [output].forbidden_paths config parsing", () => {
  const BASE = `
[factory]
name = "f"
[source]
kind = "linear"
team = "TJ"
[agent]
kind = "claude-code"
prompt = "prompts/run.md"
`;

  it("parses allowed_paths and forbidden_paths arrays and rejects invalid types", () => {
    const parsed = parseConfig(`${BASE}
[output]
allowed_paths = ["reports/**/*.md", "data/*.json"]
forbidden_paths = [".github/**", "ghostrail.toml"]
`);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.output.allowedPaths).toEqual(["reports/**/*.md", "data/*.json"]);
    expect(parsed.value.output.forbiddenPaths).toEqual([".github/**", "ghostrail.toml"]);

    const bad = parseConfig(
      `${BASE}\n[output]\nallowed_paths = "reports/**"\nforbidden_paths = [123]\n`,
    );
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.errors.some((e) => e.path === "output.allowed_paths")).toBe(true);
    expect(bad.errors.some((e) => e.path === "output.forbidden_paths")).toBe(true);
  });
});

describe("GitHubPublisher path guardrails", () => {
  function makeHost(): GitHost {
    return {
      openPr: vi.fn(async () => ({ number: 1, url: "https://github.com/o/r/pull/1" })),
      listOpenPrs: vi.fn(async () => []),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async () => []),
      postComment: vi.fn(async () => {}),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
      mergePr: vi.fn(async () => {}),
    };
  }

  function makeBackend(stagedFiles: string[]) {
    const cmds: string[][] = [];
    const backend: Backend = {
      kind: "fake",
      provision: vi.fn(),
      exec: vi.fn(async (_w, cmd) => {
        cmds.push([...cmd]);
        if (cmd.includes("--cached") && cmd.includes("--name-only")) {
          return { ...ok, stdout: `${stagedFiles.join("\0")}\0` };
        }
        return ok;
      }),
      stream: vi.fn(),
      teardown: vi.fn(),
    };
    return { backend, cmds };
  }

  it("allows commit and push when all staged files match allowed_paths and none match forbidden_paths", async () => {
    const { backend, cmds } = makeBackend(["reports/2026-03.md"]);
    const host = makeHost();
    const publisher = new GitHubPublisher(backend, host, {
      baseBranch: "main",
      allowedPaths: ["reports/**/*.md"],
      forbiddenPaths: [".github/**"],
    });

    const pr = await publisher.openPullRequest(
      { id: "TJ-1", title: "Weekly report" },
      ws,
      "Added report",
    );
    expect(pr.number).toBe(1);
    expect(cmds.some((c) => c.includes("commit"))).toBe(true);
  });

  it("refuses to commit when a staged file is outside allowed_paths, listing offending paths", async () => {
    const { backend, cmds } = makeBackend(["reports/2026-03.md", "src/rogue.ts"]);
    const host = makeHost();
    const publisher = new GitHubPublisher(backend, host, {
      baseBranch: "main",
      allowedPaths: ["reports/**"],
    });

    await expect(
      publisher.openPullRequest({ id: "TJ-1", title: "Weekly report" }, ws, "Added report"),
    ).rejects.toThrow(/src\/rogue\.ts/);
    expect(cmds.some((c) => c.includes("commit"))).toBe(false);
    expect(host.openPr).not.toHaveBeenCalled();
  });

  it("refuses to commit when a staged file matches forbidden_paths, listing offending paths", async () => {
    const { backend, cmds } = makeBackend(["src/ok.ts", ".github/workflows/deploy.yml"]);
    const host = makeHost();
    const publisher = new GitHubPublisher(backend, host, {
      baseBranch: "main",
      forbiddenPaths: [".github/**"],
    });

    await expect(
      publisher.openPullRequest({ id: "TJ-1", title: "Fix" }, ws, "Fix"),
    ).rejects.toThrow(/\.github\/workflows\/deploy\.yml/);
    expect(cmds.some((c) => c.includes("commit"))).toBe(false);
  });
});

describe("respond commitAndPush and respondTick path guardrails", () => {
  it("commitAndPush throws PathGuardrailError before git commit", async () => {
    const cmds: string[][] = [];
    const backend: Backend = {
      kind: "fake",
      provision: vi.fn(),
      exec: vi.fn(async (_w, cmd) => {
        cmds.push([...cmd]);
        if (cmd.includes("--cached") && cmd.includes("--quiet")) {
          return { ...ok, exitCode: 1 };
        }
        if (cmd.includes("--cached") && cmd.includes("--name-only")) {
          return { ...ok, stdout: "reports/a.md\0infra/terraform.tf\0" };
        }
        return ok;
      }),
      stream: vi.fn(),
      teardown: vi.fn(),
    };

    await expect(
      commitAndPush(backend, ws, "respond: edit", [], {
        allowedPaths: ["reports/**"],
      }),
    ).rejects.toThrow(PathGuardrailError);
    expect(cmds.some((c) => c.includes("commit"))).toBe(false);
  });

  it("respondTick reports PathGuardrailError cleanly on the PR without pushing", async () => {
    const pr: OpenPr = {
      number: 5,
      url: "https://github.com/o/r/pull/5",
      headBranch: "ghostrail/tj-5",
    };
    const posted: string[] = [];
    const host: GitHost = {
      openPr: vi.fn(async () => ({ number: 0, url: "" })),
      listOpenPrs: vi.fn(async () => [pr]),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async () => [
        {
          author: "alice",
          authorAssociation: "OWNER",
          body: "Please update",
          createdAt: "2026-03-01T00:00:00Z",
        },
      ]),
      postComment: vi.fn(async (_n, body) => {
        posted.push(body);
      }),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: pr.url, checks: [] })),
      mergePr: vi.fn(async () => {}),
    };
    const backend: Backend = {
      kind: "fake",
      provision: vi.fn(async () => ws),
      exec: vi.fn(async (_w, cmd) => {
        if (cmd.includes("--cached") && cmd.includes("--quiet")) return { ...ok, exitCode: 1 };
        if (cmd.includes("--cached") && cmd.includes("--name-only")) {
          return { ...ok, stdout: ".github/workflows/ci.yml\0" };
        }
        return ok;
      }),
      stream: vi.fn(),
      teardown: vi.fn(async () => {}),
    };

    const results = await respondTick(
      {
        repoPath: "/repo",
        host,
        backend,
        agent: { run: vi.fn(async () => ({ status: "done" as const, summary: "Done" })) },
        watermarks: new MemoryWatermarkStore(),
        baseBranch: "main",
      },
      {
        label: "ghostrail",
        selfLogins: [],
        agent: { kind: "claude-code", prompt: "respond.md", allowedTools: [] },
        guardrails: DEFAULT_GUARDRAILS,
        forbiddenPaths: [".github/**"],
      },
    );

    expect(results[0]?.state).toBe("failed");
    expect(results[0]?.summary).toContain(".github/workflows/ci.yml");
    expect(posted[0]).toContain(".github/workflows/ci.yml");
  });
});
