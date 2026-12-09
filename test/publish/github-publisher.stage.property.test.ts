import * as fc from "fast-check";
/**
 * Property-based tests for `GitHubPublisher`, derived strictly from the unit's
 * spec (`specText` in the testbotpro request), never from its implementation.
 *
 * Spec claims under test:
 *  - `openPullRequest` stages the workspace by running EVERY git invocation that
 *    `gitStageAllArgs()` returns, in order, through `backend.exec`, each prefixed
 *    with `git`.
 *  - Staging happens before the commit.
 *  - Any nonzero staging exit rejects, with no commit, push, or PR after it.
 *  - The rejection names the failing git command and carries git's own output.
 *  - Commit message and PR title are `<type>: <title> (<id>)`, type defaulting to
 *    the configured commit type (itself defaulting to `fix`).
 *  - A nonzero commit rejects without pushing or opening a PR.
 *  - The branch is pushed to `origin` before the PR is opened.
 *  - The PR carries the configured base branch, the workspace branch as head, the
 *    configured labels and draft flag, and its number/url are returned.
 *  - Must not: stage with a single `git add` carrying an `:(exclude)` pathspec;
 *    push or open a PR after a staging/commit failure; merge anything.
 *
 * Every `fc.assert` is seeded (42) and bounded so failures reproduce exactly.
 */
import { describe, expect, it } from "vitest";

import { GitHubPublisher } from "../../src/publish/github-publisher.js";
import { at } from "../support/at.js";

/* ------------------------------------------------------------------ */
/* Local structural types (mirrors of the facade, so the test does not  */
/* depend on which module re-exports each interface).                   */
/* ------------------------------------------------------------------ */

interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

interface Workspace {
  id: string;
  backend: string;
  ref: string;
  branch: string;
  profilePath?: string;
}

interface WorkItem {
  id: string;
  title: string;
  url?: string;
}

interface PrSpec {
  baseBranch: string;
  headBranch: string;
  title: string;
  body: string;
  labels: readonly string[];
  draft?: boolean;
}

interface PrRef {
  number: number;
  url: string;
}

interface PublisherOptions {
  baseBranch: string;
  labels?: readonly string[];
  commitType?: string;
  draft?: boolean;
}

const SEED = 42;

const ok = (stdout = ""): ExecResult => ({
  exitCode: 0,
  stdout,
  stderr: "",
  durationMs: 1,
  timedOut: false,
});

/* ------------------------------------------------------------------ */
/* Fakes                                                               */
/* ------------------------------------------------------------------ */

/** Records every command; `fail` decides the exit code per invocation. */
class FakeBackend {
  readonly kind = "fake";
  readonly commands: string[][] = [];

  constructor(
    private readonly fail: (cmd: string[], index: number) => ExecResult | undefined = () =>
      undefined,
  ) {}

  async provision(): Promise<Workspace> {
    throw new Error("the publisher must not provision workspaces");
  }

  async exec(_ws: Workspace, command: readonly string[], _options?: unknown): Promise<ExecResult> {
    const index = this.commands.length;
    const cmd = [...command];
    this.commands.push(cmd);
    return this.fail(cmd, index) ?? ok();
  }

  async stream(
    ws: Workspace,
    command: readonly string[],
    _onLog: (line: { stream: "stdout" | "stderr"; text: string }) => void,
    options?: unknown,
  ): Promise<ExecResult> {
    return this.exec(ws, command, options);
  }

  async teardown(): Promise<void> {
    /* no-op */
  }
}

/** Records the PR spec and how many commands had run when `openPr` was called. */
class FakeHost {
  readonly specs: PrSpec[] = [];
  /** `backend.commands.length` at the moment each `openPr` call arrived. */
  readonly commandCountAtOpen: number[] = [];

  constructor(
    private readonly backend: FakeBackend,
    readonly ref: PrRef = { number: 7, url: "https://example.test/pr/7" },
  ) {}

  async openPr(spec: PrSpec): Promise<PrRef> {
    this.specs.push({ ...spec, labels: [...spec.labels] });
    this.commandCountAtOpen.push(this.backend.commands.length);
    return this.ref;
  }

  async listOpenPrs(): Promise<unknown[]> {
    return [];
  }

  async listComments(): Promise<unknown[]> {
    return [];
  }

  async postComment(): Promise<void> {
    /* no-op */
  }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function makePublisher(
  backend: FakeBackend,
  host: FakeHost,
  options: PublisherOptions,
): {
  openPullRequest: (
    item: WorkItem,
    workspace: Workspace,
    summary: string,
    content?: { commitType?: string; testPlan?: string },
  ) => Promise<PrRef>;
} {
  // The constructor takes the real Backend/GitHost interfaces; the fakes are
  // structurally compatible for everything the publisher is allowed to use.
  return new (
    GitHubPublisher as unknown as new (
      b: unknown,
      h: unknown,
      o: PublisherOptions,
    ) => {
      openPullRequest: (
        item: WorkItem,
        workspace: Workspace,
        summary: string,
        content?: { commitType?: string; testPlan?: string },
      ) => Promise<PrRef>;
    }
  )(backend, host, options);
}

/** The git subcommand of an invocation, skipping global flags like `-C dir`. */
function subcommand(cmd: string[]): string | undefined {
  for (let i = 1; i < cmd.length; i++) {
    const arg = at(cmd, i);
    if (arg === "-C" || arg === "-c") {
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) continue;
    return arg;
  }
  return undefined;
}

const indexOfSub = (cmds: string[][], sub: string): number =>
  cmds.findIndex((c) => subcommand(c) === sub);

const hasSub = (cmds: string[][], sub: string): boolean => indexOfSub(cmds, sub) >= 0;

/** `gitStageAllArgs()` if the subject exports it; otherwise undefined. */
async function stageArgsFromSubject(): Promise<string[][] | undefined> {
  const mod = (await import("../../src/publish/githost.js")) as Record<string, unknown>;
  const fn = mod.gitStageAllArgs;
  if (typeof fn !== "function") return undefined;
  const result = (fn as () => readonly (readonly string[])[])();
  if (!Array.isArray(result)) return undefined;
  return result.map((args) => [...args]);
}

const workspaceOf = (branch: string): Workspace => ({
  id: "ws-1",
  backend: "fake",
  ref: "/tmp/ws-1",
  branch,
});

/** A full, all-green publish. Returns the recorded commands and PR spec. */
async function publishGreen(
  item: WorkItem,
  workspace: Workspace,
  options: PublisherOptions,
  summary = "summary",
  commitTypeOverride?: string,
): Promise<{ backend: FakeBackend; host: FakeHost; result: PrRef }> {
  const backend = new FakeBackend();
  const host = new FakeHost(backend);
  const publisher = makePublisher(backend, host, options);
  const result = await publisher.openPullRequest(
    item,
    workspace,
    summary,
    commitTypeOverride === undefined ? {} : { commitType: commitTypeOverride },
  );
  return { backend, host, result };
}

/* ------------------------------------------------------------------ */
/* Arbitraries                                                          */
/* ------------------------------------------------------------------ */

const printable = (minLength: number, maxLength: number) =>
  fc
    .string({ minLength, maxLength })
    .map((s) => s.replace(/[\r\n\t]/g, " ").trim())
    .filter((s) => s.length >= Math.min(minLength, 1));

const itemIdArb = fc
  .tuple(fc.constantFrom("TJ", "AB", "ZZ", "GR", "X"), fc.integer({ min: 1, max: 99999 }))
  .map(([prefix, n]) => `${prefix}-${n}`);

const titleArb = printable(1, 60);

const commitTypeArb = fc.constantFrom("fix", "feat", "chore", "docs", "refactor", "perf", "test");

const branchArb = fc
  .tuple(fc.constantFrom("ghostrail", "fix", "feat"), fc.integer({ min: 1, max: 9999 }))
  .map(([p, n]) => `${p}/auto-${n}`);

const baseBranchArb = fc.constantFrom("main", "master", "develop", "trunk", "release/1.x");

const labelsArb = fc.uniqueArray(
  fc.constantFrom("ghostrail", "automated", "bot", "content", "needs-review"),
  { minLength: 0, maxLength: 4 },
);

const itemArb = fc.record({ id: itemIdArb, title: titleArb });

const optionsArb = fc.record({
  baseBranch: baseBranchArb,
  labels: labelsArb,
  commitType: commitTypeArb,
  draft: fc.boolean(),
});

/* ------------------------------------------------------------------ */
/* Properties                                                           */
/* ------------------------------------------------------------------ */

/** Drop global git flags (like `-c core.hooksPath=/dev/null`) between `git` and the subcommand. */
function stripGitGlobalFlags(command: readonly string[]): string[] {
  if (command[0] !== "git") return [...command];
  let i = 1;
  while (i < command.length) {
    const token = command[i];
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
  return ["git", ...command.slice(i)];
}

describe("GitHubPublisher (property)", () => {
  it("stages with every git invocation gitStageAllArgs() returns, in order, each prefixed with git", async () => {
    const expectedStaging = await stageArgsFromSubject();
    await fc.assert(
      fc.asyncProperty(itemArb, branchArb, optionsArb, async (item, branch, options) => {
        const { backend } = await publishGreen(item, workspaceOf(branch), options);
        const commands = backend.commands;
        const commitIndex = indexOfSub(commands, "commit");
        expect(commitIndex).toBeGreaterThan(0);

        const staging = commands.slice(0, commitIndex);
        // Every invocation is prefixed with `git`.
        for (const cmd of staging) expect(cmd[0]).toBe("git");

        if (expectedStaging) {
          expect(staging.map((c) => stripGitGlobalFlags(c).slice(1))).toEqual(expectedStaging);
        }
      }),
      { seed: SEED, numRuns: 50 },
    );
  });

  it("runs at least one staging invocation and never stages after committing", async () => {
    await fc.assert(
      fc.asyncProperty(itemArb, branchArb, optionsArb, async (item, branch, options) => {
        const { backend } = await publishGreen(item, workspaceOf(branch), options);
        const commands = backend.commands;
        const commitIndex = indexOfSub(commands, "commit");
        expect(commitIndex).toBeGreaterThanOrEqual(1);

        const stagingVerbs = new Set(["add", "stage", "rm", "reset", "stash"]);
        const after = commands.slice(commitIndex + 1);
        for (const cmd of after) {
          expect(stagingVerbs.has(subcommand(cmd) ?? "")).toBe(false);
        }
      }),
      { seed: SEED, numRuns: 50 },
    );
  });

  it("never stages with an :(exclude) pathspec", async () => {
    await fc.assert(
      fc.asyncProperty(itemArb, branchArb, optionsArb, async (item, branch, options) => {
        const { backend } = await publishGreen(item, workspaceOf(branch), options);
        for (const cmd of backend.commands) {
          for (const arg of cmd) {
            expect(arg.includes(":(exclude)")).toBe(false);
          }
        }
      }),
      { seed: SEED, numRuns: 50 },
    );
  });

  it("commits with `<type>: <title> (<id>)` using the configured commit type", async () => {
    await fc.assert(
      fc.asyncProperty(itemArb, branchArb, optionsArb, async (item, branch, options) => {
        const { backend, host } = await publishGreen(item, workspaceOf(branch), options);
        const expected = `${options.commitType}: ${item.title} (${item.id})`;
        const commit = at(backend.commands, indexOfSub(backend.commands, "commit"));
        expect(commit.includes(expected)).toBe(true);
        expect(at(host.specs, 0).title).toBe(expected);
      }),
      { seed: SEED, numRuns: 100 },
    );
  });

  it("defaults the commit type to `fix` when none is configured or passed", async () => {
    await fc.assert(
      fc.asyncProperty(itemArb, branchArb, baseBranchArb, async (item, branch, baseBranch) => {
        const { backend, host } = await publishGreen(item, workspaceOf(branch), { baseBranch });
        const expected = `fix: ${item.title} (${item.id})`;
        const commit = at(backend.commands, indexOfSub(backend.commands, "commit"));
        expect(commit.includes(expected)).toBe(true);
        expect(at(host.specs, 0).title).toBe(expected);
      }),
      { seed: SEED, numRuns: 100 },
    );
  });

  it("lets the per-call commitType override the configured one", async () => {
    await fc.assert(
      fc.asyncProperty(
        itemArb,
        branchArb,
        optionsArb,
        commitTypeArb,
        async (item, branch, options, override) => {
          const { backend, host } = await publishGreen(
            item,
            workspaceOf(branch),
            options,
            "summary",
            override,
          );
          const expected = `${override}: ${item.title} (${item.id})`;
          const commit = at(backend.commands, indexOfSub(backend.commands, "commit"));
          expect(commit.includes(expected)).toBe(true);
          expect(at(host.specs, 0).title).toBe(expected);
        },
      ),
      { seed: SEED, numRuns: 100 },
    );
  });

  it("opens the PR with the configured base branch, workspace head branch, labels and draft flag, and returns its number/url", async () => {
    await fc.assert(
      fc.asyncProperty(itemArb, branchArb, optionsArb, async (item, branch, options) => {
        const { host, result } = await publishGreen(item, workspaceOf(branch), options);
        expect(host.specs).toHaveLength(1);
        const spec = at(host.specs, 0);
        expect(spec.baseBranch).toBe(options.baseBranch);
        expect(spec.headBranch).toBe(branch);
        expect([...spec.labels]).toEqual([...options.labels]);
        expect(spec.draft).toBe(options.draft);
        expect(result.number).toBe(host.ref.number);
        expect(result.url).toBe(host.ref.url);
      }),
      { seed: SEED, numRuns: 100 },
    );
  });

  it('defaults the PR labels to ["ghostrail"] when none are configured', async () => {
    await fc.assert(
      fc.asyncProperty(itemArb, branchArb, baseBranchArb, async (item, branch, baseBranch) => {
        const { host } = await publishGreen(item, workspaceOf(branch), { baseBranch });
        expect([...at(host.specs, 0).labels]).toEqual(["ghostrail"]);
      }),
      { seed: SEED, numRuns: 50 },
    );
  });

  it("carries the summary into the PR body", async () => {
    await fc.assert(
      fc.asyncProperty(
        itemArb,
        branchArb,
        optionsArb,
        printable(1, 120),
        async (item, branch, options, summary) => {
          const { host } = await publishGreen(item, workspaceOf(branch), options, summary);
          const body = at(host.specs, 0).body;
          expect(typeof body).toBe("string");
          expect(body.includes(summary)).toBe(true);
        },
      ),
      { seed: SEED, numRuns: 50 },
    );
  });

  it("pushes the workspace branch to origin before opening the PR", async () => {
    await fc.assert(
      fc.asyncProperty(itemArb, branchArb, optionsArb, async (item, branch, options) => {
        const { backend, host } = await publishGreen(item, workspaceOf(branch), options);
        const pushIndex = indexOfSub(backend.commands, "push");
        expect(pushIndex).toBeGreaterThanOrEqual(0);
        const push = at(backend.commands, pushIndex);
        expect(at(push, 0)).toBe("git");
        expect(push.includes("origin")).toBe(true);
        expect(push.includes(branch)).toBe(true);
        // The push must already have run when the host was asked to open the PR.
        expect(at(host.commandCountAtOpen, 0)).toBeGreaterThan(pushIndex);
        // ...and it must come after the commit.
        expect(pushIndex).toBeGreaterThan(indexOfSub(backend.commands, "commit"));
      }),
      { seed: SEED, numRuns: 50 },
    );
  });

  it("never merges anything", async () => {
    await fc.assert(
      fc.asyncProperty(itemArb, branchArb, optionsArb, async (item, branch, options) => {
        const { backend } = await publishGreen(item, workspaceOf(branch), options);
        for (const cmd of backend.commands) {
          expect(subcommand(cmd)).not.toBe("merge");
          for (const arg of cmd) expect(arg.toLowerCase().includes("merge")).toBe(false);
        }
      }),
      { seed: SEED, numRuns: 50 },
    );
  });

  it("rejects when ANY staging invocation exits nonzero, with no commit, push, or PR after it", async () => {
    await fc.assert(
      fc.asyncProperty(
        itemArb,
        branchArb,
        optionsArb,
        fc.nat({ max: 32 }),
        async (item, branch, options, rawPick) => {
          const workspace = workspaceOf(branch);

          // Discover how many staging invocations there are for these inputs.
          const probe = await publishGreen(item, workspace, options);
          const stagingCount = indexOfSub(probe.backend.commands, "commit");
          expect(stagingCount).toBeGreaterThanOrEqual(1);

          const failIndex = rawPick % stagingCount;
          const backend = new FakeBackend((_cmd, index) =>
            index === failIndex
              ? {
                  exitCode: 1,
                  stdout: "",
                  stderr: "staging blew up",
                  durationMs: 1,
                  timedOut: false,
                }
              : undefined,
          );
          const host = new FakeHost(backend);
          const publisher = makePublisher(backend, host, options);

          await expect(
            publisher.openPullRequest(item, workspace, "summary"),
          ).rejects.toBeInstanceOf(Error);

          const after = backend.commands.slice(failIndex + 1);
          expect(hasSub(after, "commit")).toBe(false);
          expect(hasSub(after, "push")).toBe(false);
          expect(host.specs).toHaveLength(0);
        },
      ),
      { seed: SEED, numRuns: 50 },
    );
  });

  it("names the failing git command and carries git output in the rejection message", async () => {
    await fc.assert(
      fc.asyncProperty(
        itemArb,
        branchArb,
        optionsArb,
        fc.nat({ max: 32 }),
        fc.integer({ min: 1, max: 255 }),
        fc.integer({ min: 1000, max: 9999 }),
        async (item, branch, options, rawPick, exitCode, token) => {
          const workspace = workspaceOf(branch);
          const probe = await publishGreen(item, workspace, options);
          const stagingCount = indexOfSub(probe.backend.commands, "commit");
          const failIndex = rawPick % stagingCount;
          const marker = `git-said-${token}`;

          let failed: string[] | undefined;
          const backend = new FakeBackend((cmd, index) => {
            if (index !== failIndex) return undefined;
            failed = cmd;
            return { exitCode, stdout: "", stderr: marker, durationMs: 1, timedOut: false };
          });
          const host = new FakeHost(backend);
          const publisher = makePublisher(backend, host, options);

          const error = await publisher.openPullRequest(item, workspace, "summary").then(
            () => undefined,
            (e: unknown) => e,
          );

          expect(error).toBeInstanceOf(Error);
          const message = String((error as Error).message);
          expect(failed).toBeDefined();
          if (failed === undefined) throw new Error("no git invocation was made to fail");
          // Names the failing git command...
          expect(message.includes(stripGitGlobalFlags(failed).join(" "))).toBe(true);
          // ...and carries git's own output.
          expect(message.includes(marker)).toBe(true);
        },
      ),
      { seed: SEED, numRuns: 50 },
    );
  });

  it("rejects when the commit exits nonzero, without pushing or opening a PR", async () => {
    await fc.assert(
      fc.asyncProperty(
        itemArb,
        branchArb,
        optionsArb,
        fc.integer({ min: 1, max: 255 }),
        fc.integer({ min: 1000, max: 9999 }),
        async (item, branch, options, exitCode, token) => {
          const workspace = workspaceOf(branch);
          const marker = `nothing-to-commit-${token}`;
          const backend = new FakeBackend((cmd) =>
            subcommand(cmd) === "commit"
              ? { exitCode, stdout: marker, stderr: "", durationMs: 1, timedOut: false }
              : undefined,
          );
          const host = new FakeHost(backend);
          const publisher = makePublisher(backend, host, options);

          await expect(
            publisher.openPullRequest(item, workspace, "summary"),
          ).rejects.toBeInstanceOf(Error);

          expect(hasSub(backend.commands, "push")).toBe(false);
          expect(host.specs).toHaveLength(0);
        },
      ),
      { seed: SEED, numRuns: 50 },
    );
  });

  it("rejects and opens no PR when the push exits nonzero", async () => {
    await fc.assert(
      fc.asyncProperty(
        itemArb,
        branchArb,
        optionsArb,
        fc.integer({ min: 1, max: 255 }),
        async (item, branch, options, exitCode) => {
          const backend = new FakeBackend((cmd) =>
            subcommand(cmd) === "push"
              ? { exitCode, stdout: "", stderr: "push rejected", durationMs: 1, timedOut: false }
              : undefined,
          );
          const host = new FakeHost(backend);
          const publisher = makePublisher(backend, host, options);

          await expect(
            publisher.openPullRequest(item, workspaceOf(branch), "summary"),
          ).rejects.toBeInstanceOf(Error);
          expect(host.specs).toHaveLength(0);
        },
      ),
      { seed: SEED, numRuns: 50 },
    );
  });

  it("issues the same command sequence for identical inputs (deterministic staging)", async () => {
    await fc.assert(
      fc.asyncProperty(itemArb, branchArb, optionsArb, async (item, branch, options) => {
        const first = await publishGreen(item, workspaceOf(branch), options);
        const second = await publishGreen(item, workspaceOf(branch), options);
        expect(second.backend.commands).toEqual(first.backend.commands);
        expect(second.host.specs).toEqual(first.host.specs);
      }),
      { seed: SEED, numRuns: 50 },
    );
  });
});
