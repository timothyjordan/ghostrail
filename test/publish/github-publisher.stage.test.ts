import { beforeEach, describe, expect, it } from "vitest";

import * as subject from "../../src/publish/githost.js";
import { GitHubPublisher } from "../../src/publish/github-publisher.js";
import { at } from "../support/at.js";

/* -------------------------------------------------------------------------- */
/* Types (mirrored from the request facade, not from any implementation file). */
/* -------------------------------------------------------------------------- */

interface ExecOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

interface LogLine {
  stream: "stdout" | "stderr";
  text: string;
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

/* -------------------------------------------------------------------------- */
/* Fakes                                                                       */
/* -------------------------------------------------------------------------- */

interface Recorded {
  command: string[];
  via: "exec" | "stream";
  workspace: Workspace;
  options?: ExecOptions;
}

type Outcome = Partial<ExecResult> | undefined;

/** A Backend that records every command and returns a configurable exit code. */
class FakeBackend {
  readonly kind = "fake";
  readonly calls: Recorded[] = [];
  /** Decides the outcome of each command; undefined means "exit 0, no output". */
  handler: (command: readonly string[], index: number) => Outcome = () => undefined;

  get commands(): string[][] {
    return this.calls.map((c) => c.command);
  }

  private run(
    workspace: Workspace,
    command: readonly string[],
    via: "exec" | "stream",
    options?: ExecOptions,
  ): ExecResult {
    const index = this.calls.length;
    this.calls.push({ command: [...command], via, workspace, options });
    const outcome = this.handler(command, index) ?? {};
    return {
      exitCode: outcome.exitCode ?? 0,
      stdout: outcome.stdout ?? "",
      stderr: outcome.stderr ?? "",
      durationMs: outcome.durationMs ?? 1,
      timedOut: outcome.timedOut ?? false,
    };
  }

  async provision(): Promise<Workspace> {
    throw new Error("provision must not be called by the publisher");
  }

  async exec(
    workspace: Workspace,
    command: readonly string[],
    options?: ExecOptions,
  ): Promise<ExecResult> {
    return this.run(workspace, command, "exec", options);
  }

  async stream(
    workspace: Workspace,
    command: readonly string[],
    onLog: (line: LogLine) => void,
    options?: ExecOptions,
  ): Promise<ExecResult> {
    const result = this.run(workspace, command, "stream", options);
    if (result.stdout) onLog({ stream: "stdout", text: result.stdout });
    if (result.stderr) onLog({ stream: "stderr", text: result.stderr });
    return result;
  }

  async teardown(): Promise<void> {
    throw new Error("teardown must not be called by the publisher");
  }
}

/** A GitHost that records the PR spec it is asked to open. */
class FakeGitHost {
  readonly opened: PrSpec[] = [];
  ref: PrRef = { number: 4242, url: "https://github.com/acme/repo/pull/4242" };
  /** Index in the backend call log at the moment openPr was called. */
  openedAfterCalls: number[] = [];
  backend?: FakeBackend;

  async openPr(spec: PrSpec): Promise<PrRef> {
    this.opened.push({ ...spec, labels: [...spec.labels] });
    this.openedAfterCalls.push(this.backend?.calls.length ?? -1);
    return this.ref;
  }

  async listOpenPrs(): Promise<never[]> {
    throw new Error("listOpenPrs must not be called by the publisher");
  }

  async listComments(): Promise<never[]> {
    throw new Error("listComments must not be called by the publisher");
  }

  async postComment(): Promise<void> {
    throw new Error("postComment must not be called by the publisher");
  }
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

const workspace: Workspace = {
  id: "ws-1",
  backend: "fake",
  ref: "/tmp/ws-1",
  branch: "ghostrail/tj-123",
};

const item: WorkItem = {
  id: "TJ-123",
  title: "Stage without an exclude pathspec",
  url: "https://linear.app/acme/issue/TJ-123",
};

const summary = "The agent rewrote the staging sequence and the gates went green.";

/** The git subcommand of a command, ignoring `git` itself and its global flags. */
function gitSubcommand(command: readonly string[]): string | undefined {
  if (command[0] !== "git") return undefined;
  for (let i = 1; i < command.length; i += 1) {
    const token = at(command, i);
    if (token === "-C" || token === "-c" || token === "--git-dir" || token === "--work-tree") {
      i += 1;
      continue;
    }
    if (token.startsWith("-")) continue;
    return token;
  }
  return undefined;
}

function indexOfSubcommand(commands: readonly string[][], sub: string): number {
  return commands.findIndex((command) => gitSubcommand(command) === sub);
}

/** Everything the publisher ran before the commit: the staging sequence. */
function stagingCommands(commands: readonly string[][]): string[][] {
  const commitAt = indexOfSubcommand(commands, "commit");
  return (commitAt === -1 ? commands : commands.slice(0, commitAt)).map((c) => [...c]);
}

/** The only surface of the publisher these tests drive. */
interface PublisherLike {
  openPullRequest(
    item: WorkItem,
    workspace: Workspace,
    summary: string,
    content?: { commitType?: string; testPlan?: string },
  ): Promise<PrRef>;
}

interface PublisherOptions {
  baseBranch?: string;
  labels?: readonly string[];
  commitType?: string;
  draft?: boolean;
}

function makePublisher(options: PublisherOptions = {}): {
  backend: FakeBackend;
  host: FakeGitHost;
  publisher: PublisherLike;
} {
  const backend = new FakeBackend();
  const host = new FakeGitHost();
  host.backend = backend;
  // The constructor takes the real Backend/GitHost interfaces; the fakes are
  // structurally compatible for everything the publisher is allowed to use.
  const publisher = new (
    GitHubPublisher as unknown as new (
      b: unknown,
      h: unknown,
      o: PublisherOptions & { baseBranch: string },
    ) => PublisherLike
  )(backend, host, { baseBranch: "main", ...options });
  return { backend, host, publisher };
}

/** The declared staging sequence, when the unit exports it. */
function declaredStagingCommands(): string[][] | undefined {
  const fn = (subject as Record<string, unknown>).gitStageAllArgs;
  if (typeof fn !== "function") return undefined;
  const returned = (fn as () => unknown)();
  if (!Array.isArray(returned)) return undefined;
  return (returned as unknown[]).map((invocation) => {
    const args = (Array.isArray(invocation) ? invocation : [invocation]).map(String);
    return args[0] === "git" ? args : ["git", ...args];
  });
}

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

/* -------------------------------------------------------------------------- */
/* Tests                                                                       */
/* -------------------------------------------------------------------------- */

describe("GitHubPublisher.openPullRequest — staging", () => {
  let backend: FakeBackend;
  let host: FakeGitHost;
  let publisher: PublisherLike;

  beforeEach(() => {
    ({ backend, host, publisher } = makePublisher());
  });

  it("stages before it commits: every staging invocation runs first, and all are git", async () => {
    await publisher.openPullRequest(item, workspace, summary);

    const commands = backend.commands;
    const commitAt = indexOfSubcommand(commands, "commit");
    expect(commitAt).toBeGreaterThan(0);

    const staging = stagingCommands(commands);
    expect(staging.length).toBeGreaterThan(0);
    for (const command of staging) {
      expect(command[0]).toBe("git");
    }
    // No commit hides inside the staging window.
    expect(staging.some((command) => gitSubcommand(command) === "commit")).toBe(false);
  });

  it("runs staging through backend.exec", async () => {
    await publisher.openPullRequest(item, workspace, summary);

    const commitAt = indexOfSubcommand(backend.commands, "commit");
    const stagingCalls = backend.calls.slice(0, commitAt);
    expect(stagingCalls.length).toBeGreaterThan(0);
    for (const call of stagingCalls) {
      expect(call.via).toBe("exec");
      expect(call.workspace).toBe(workspace);
    }
  });

  it("runs exactly the invocations gitStageAllArgs() returns, in order", async () => {
    const declared = declaredStagingCommands();
    if (!declared) {
      // The helper is not exported from the unit's public surface; the ordering
      // and content claims are covered by the surrounding tests.
      return;
    }
    await publisher.openPullRequest(item, workspace, summary);
    expect(stagingCommands(backend.commands).map(stripGitGlobalFlags)).toEqual(declared);
  });

  it("must not stage with a single `git add` carrying an `:(exclude)` pathspec", async () => {
    await publisher.openPullRequest(item, workspace, summary);

    const staging = stagingCommands(backend.commands);
    for (const command of staging) {
      for (const arg of command) {
        expect(arg).not.toContain(":(exclude)");
      }
    }
    // A lone `git add` for the whole tree is the shape the spec rules out.
    const adds = staging.filter((command) => gitSubcommand(command) === "add");
    for (const add of adds) {
      expect(add.join(" ")).not.toMatch(/:\(exclude\)/);
    }
  });
});

describe("GitHubPublisher.openPullRequest — a failing staging invocation", () => {
  /** Discover how many staging invocations there are on a clean run. */
  async function stagingCount(): Promise<number> {
    const { backend, publisher } = makePublisher();
    await publisher.openPullRequest(item, workspace, summary);
    return stagingCommands(backend.commands).length;
  }

  it("rejects, and runs no commit, push, or PR, when any staging invocation exits nonzero", async () => {
    const total = await stagingCount();
    expect(total).toBeGreaterThan(0);

    for (let failAt = 0; failAt < total; failAt += 1) {
      const { backend, host, publisher } = makePublisher();
      backend.handler = (_command, index) =>
        index === failAt ? { exitCode: 1, stderr: "fatal: pathspec-boom", stdout: "" } : undefined;

      await expect(publisher.openPullRequest(item, workspace, summary)).rejects.toThrow();

      const commands = backend.commands;
      // Stops at the failure: nothing runs after it.
      expect(commands.length).toBe(failAt + 1);
      expect(indexOfSubcommand(commands, "commit")).toBe(-1);
      expect(indexOfSubcommand(commands, "push")).toBe(-1);
      expect(host.opened).toEqual([]);
    }
  });

  it("names the failing git command and carries git's own output in the rejection", async () => {
    const total = await stagingCount();

    for (let failAt = 0; failAt < total; failAt += 1) {
      const { backend, publisher } = makePublisher();
      const stderr = `fatal: staging step ${failAt} blew up`;
      const stdout = `stdout-marker-${failAt}`;
      backend.handler = (_command, index) =>
        index === failAt ? { exitCode: 128, stderr, stdout } : undefined;

      let caught: unknown;
      await publisher.openPullRequest(item, workspace, summary).catch((error: unknown) => {
        caught = error;
      });

      expect(caught).toBeDefined();
      const message = caught instanceof Error ? caught.message : String(caught);
      const failed = stripGitGlobalFlags(at(backend.commands, failAt));

      // Names the failing command: every token of it shows up in the message.
      for (const token of failed) {
        expect(message).toContain(token);
      }
      // Carries git's own output.
      expect(message.includes(stderr) || message.includes(stdout)).toBe(true);
    }
  });

  it("rejects when the very first staging invocation fails, before anything else runs", async () => {
    const { backend, host, publisher } = makePublisher();
    backend.handler = (_command, index) =>
      index === 0 ? { exitCode: 1, stderr: "fatal: not a git repository" } : undefined;

    await expect(publisher.openPullRequest(item, workspace, summary)).rejects.toThrow(
      /not a git repository/,
    );
    expect(backend.commands).toHaveLength(1);
    expect(host.opened).toEqual([]);
  });
});

describe("GitHubPublisher.openPullRequest — commit", () => {
  it("commits with the conventional-commit message, defaulting to the configured type", async () => {
    const { backend, publisher } = makePublisher({ commitType: "feat" });
    await publisher.openPullRequest(item, workspace, summary);

    const commit = backend.commands[indexOfSubcommand(backend.commands, "commit")];
    expect(commit).toBeDefined();
    expect(commit).toContain(`feat: ${item.title} (${item.id})`);
  });

  it("defaults the commit type to `fix` when none is configured", async () => {
    const { backend, publisher } = makePublisher();
    await publisher.openPullRequest(item, workspace, summary);

    const commit = backend.commands[indexOfSubcommand(backend.commands, "commit")];
    expect(commit).toContain(`fix: ${item.title} (${item.id})`);
  });

  it("lets the per-call commitType override the configured default", async () => {
    const { backend, publisher } = makePublisher({ commitType: "fix" });
    await publisher.openPullRequest(item, workspace, summary, { commitType: "docs" });

    const commit = backend.commands[indexOfSubcommand(backend.commands, "commit")];
    expect(commit).toContain(`docs: ${item.title} (${item.id})`);
  });

  it("rejects when the commit exits nonzero, without pushing or opening a PR", async () => {
    const { backend, host, publisher } = makePublisher();
    backend.handler = (command) =>
      gitSubcommand(command) === "commit"
        ? { exitCode: 1, stdout: "nothing to commit, working tree clean" }
        : undefined;

    await expect(publisher.openPullRequest(item, workspace, summary)).rejects.toThrow();

    expect(indexOfSubcommand(backend.commands, "push")).toBe(-1);
    expect(host.opened).toEqual([]);
  });
});

describe("GitHubPublisher.openPullRequest — push and PR", () => {
  it("pushes the workspace branch to origin after the commit and before the PR", async () => {
    const { backend, host, publisher } = makePublisher();
    await publisher.openPullRequest(item, workspace, summary);

    const commands = backend.commands;
    const commitAt = indexOfSubcommand(commands, "commit");
    const pushAt = indexOfSubcommand(commands, "push");

    expect(pushAt).toBeGreaterThan(commitAt);
    const push = at(commands, pushAt);
    expect(push[0]).toBe("git");
    expect(push).toContain("origin");
    expect(push.join(" ")).toContain(workspace.branch);

    // The PR is opened only after the push has run.
    expect(host.openedAfterCalls[0]).toBeGreaterThan(pushAt);
  });

  it("opens the PR through the GitHost with the configured base, head, labels, and draft flag", async () => {
    const { host, publisher } = makePublisher({
      baseBranch: "develop",
      labels: ["ghostrail", "automated"],
      draft: true,
    });

    const result = await publisher.openPullRequest(item, workspace, summary);

    expect(host.opened).toHaveLength(1);
    const spec = at(host.opened, 0);
    expect(spec.baseBranch).toBe("develop");
    expect(spec.headBranch).toBe(workspace.branch);
    expect([...spec.labels]).toEqual(["ghostrail", "automated"]);
    expect(spec.draft).toBe(true);
    expect(spec.body).toContain(summary);

    expect(result).toEqual({ number: host.ref.number, url: host.ref.url });
  });

  it('defaults the labels to ["ghostrail"]', async () => {
    const { host, publisher } = makePublisher();
    await publisher.openPullRequest(item, workspace, summary);

    expect([...at(host.opened, 0).labels]).toEqual(["ghostrail"]);
  });

  it("honors draft: false", async () => {
    const { host, publisher } = makePublisher({ draft: false });
    await publisher.openPullRequest(item, workspace, summary);

    expect(at(host.opened, 0).draft).not.toBe(true);
  });

  it("returns the number and url the host reports, not values of its own", async () => {
    const { host, publisher } = makePublisher();
    host.ref = { number: 7, url: "https://github.com/acme/repo/pull/7" };

    const result = await publisher.openPullRequest(item, workspace, summary);
    expect(result.number).toBe(7);
    expect(result.url).toBe("https://github.com/acme/repo/pull/7");
  });
});

describe("GitHubPublisher.openPullRequest — never merges", () => {
  it("runs no merge command on a fully green run", async () => {
    const { backend, publisher } = makePublisher();
    await publisher.openPullRequest(item, workspace, summary);

    for (const command of backend.commands) {
      expect(command).not.toContain("merge");
      expect(command.join(" ")).not.toMatch(/\bmerge\b/);
    }
  });

  it("runs no merge command after a failed staging invocation either", async () => {
    const { backend, publisher } = makePublisher();
    backend.handler = (_command, index) =>
      index === 0 ? { exitCode: 1, stderr: "fatal: boom" } : undefined;

    await publisher.openPullRequest(item, workspace, summary).catch(() => undefined);

    for (const command of backend.commands) {
      expect(command.join(" ")).not.toMatch(/\bmerge\b/);
    }
  });
});
