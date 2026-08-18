import { describe, expect, it } from "vitest";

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

interface OpenPr {
  number: number;
  url: string;
  headBranch: string;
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

/** A Backend that records every command and returns a configurable result. */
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

/** A GitHost that records every call and lets each test decide the lookup answer. */
class FakeGitHost {
  readonly opened: PrSpec[] = [];
  readonly lookups: string[] = [];
  ref: PrRef = { number: 4242, url: "https://github.com/acme/repo/pull/4242" };
  /** What `findOpenPrByBranch` resolves to. Undefined means "no open PR". */
  openPrForBranch: OpenPr | undefined;
  /** Index in the backend call log at the moment each hook fired. */
  readonly openedAfterCalls: number[] = [];
  readonly lookedUpAfterCalls: number[] = [];
  backend?: FakeBackend;

  private get callCount(): number {
    return this.backend?.calls.length ?? -1;
  }

  async openPr(spec: PrSpec): Promise<PrRef> {
    this.opened.push({ ...spec, labels: [...spec.labels] });
    this.openedAfterCalls.push(this.callCount);
    return this.ref;
  }

  async findOpenPrByBranch(headBranch: string): Promise<OpenPr | undefined> {
    this.lookups.push(headBranch);
    this.lookedUpAfterCalls.push(this.callCount);
    return this.openPrForBranch;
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
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const workspace: Workspace = {
  id: "ws-1",
  backend: "fake",
  ref: "/tmp/ws-1",
  branch: "ghostrail/tj-1",
};

const item: WorkItem = {
  id: "TJ-1",
  title: "Retry the push a factory rerun rejects",
  url: "https://linear.app/acme/issue/TJ-1",
};

const summary = "The agent redid the work and the gates went green.";

/** What git actually prints when the remote holds work the local branch lacks. */
const REJECTED_FETCH_FIRST = [
  " ! [rejected]        ghostrail/tj-1 -> ghostrail/tj-1 (fetch first)",
  "error: failed to push some refs to 'https://github.com/o/r'",
  "hint: Updates were rejected because the remote contains work that you do",
  "hint: not have locally.",
].join("\n");

/** The same rejection, phrased the way git words a diverged-history push. */
const REJECTED_NON_FAST_FORWARD = [
  " ! [rejected]        ghostrail/tj-1 -> ghostrail/tj-1 (non-fast-forward)",
  "error: failed to push some refs to 'https://github.com/o/r'",
  "hint: Updates were rejected because a pushed branch tip is behind its remote",
  "hint: counterpart.",
].join("\n");

/** The hint on one line, as it reads once git wraps differently. */
const REJECTED_SINGLE_LINE_HINT = [
  " ! [rejected]        ghostrail/tj-1 -> ghostrail/tj-1 (fetch first)",
  "error: failed to push some refs to 'https://github.com/o/r'",
  "hint: Updates were rejected because the remote contains work that you do not have locally.",
].join("\n");

/** A failure no force-push can fix. */
const NO_SUCH_REMOTE = [
  "fatal: 'origin' does not appear to be a git repository",
  "fatal: Could not read from remote repository.",
].join("\n");

const PERMISSION_DENIED = [
  "ERROR: Permission to o/r.git denied to ghostrail-bot.",
  "fatal: Could not read from remote repository.",
].join("\n");

const NETWORK_FAILURE = [
  "ssh: connect to host github.com port 22: Network is unreachable",
  "fatal: Could not read from remote repository.",
].join("\n");

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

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

function pushes(commands: readonly string[][]): string[][] {
  return commands.filter((command) => gitSubcommand(command) === "push");
}

/** True when the invocation would overwrite the remote branch. */
function isForced(command: readonly string[]): boolean {
  return command.some((token) => token === "-f" || token.startsWith("--force"));
}

/** The only surface of the publisher these tests drive. */
interface PublisherLike {
  openPullRequest(
    item: WorkItem,
    workspace: Workspace,
    summary: string,
    commitType?: string,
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

/** Answer the nth push (0-based) with `outcomes[n]`; everything else succeeds. */
function pushOutcomes(outcomes: readonly Outcome[]): (command: readonly string[]) => Outcome {
  let seen = 0;
  return (command) => {
    if (gitSubcommand(command) !== "push") return undefined;
    const outcome = outcomes[seen];
    seen += 1;
    return outcome;
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function rejectionOf(promise: Promise<unknown>): Promise<string> {
  let caught: unknown;
  let settled = false;
  await promise.catch((error: unknown) => {
    caught = error;
    settled = true;
  });
  expect(settled, "expected openPullRequest to reject").toBe(true);
  return messageOf(caught);
}

/* -------------------------------------------------------------------------- */
/* The ordinary path                                                           */
/* -------------------------------------------------------------------------- */

describe("GitHubPublisher.openPullRequest — the push that succeeds", () => {
  it("pushes once, opens the PR, and issues no second push", async () => {
    const { backend, host, publisher } = makePublisher();

    const result = await publisher.openPullRequest(item, workspace, summary);

    expect(pushes(backend.commands)).toHaveLength(1);
    expect(host.opened).toHaveLength(1);
    expect(result).toEqual({ number: host.ref.number, url: host.ref.url });
  });

  it("must not force-push when the first push succeeded", async () => {
    const { backend, publisher } = makePublisher();

    await publisher.openPullRequest(item, workspace, summary);

    for (const push of pushes(backend.commands)) {
      expect(isForced(push)).toBe(false);
    }
  });

  it("pushes the workspace branch to origin", async () => {
    const { backend, publisher } = makePublisher();

    await publisher.openPullRequest(item, workspace, summary);

    const push = at(pushes(backend.commands), 0);
    expect(push[0]).toBe("git");
    expect(push).toContain("origin");
    expect(push).toContain(workspace.branch);
  });

  it("keeps the flow intact: stage, then commit, then push, then open the PR", async () => {
    const { backend, host, publisher } = makePublisher();

    await publisher.openPullRequest(item, workspace, summary);

    const commands = backend.commands;
    const commitAt = indexOfSubcommand(commands, "commit");
    const pushAt = indexOfSubcommand(commands, "push");

    expect(commitAt).toBeGreaterThan(0); // staging ran first
    expect(pushAt).toBeGreaterThan(commitAt);
    expect(at(host.openedAfterCalls, 0)).toBeGreaterThan(pushAt);
  });
});

/* -------------------------------------------------------------------------- */
/* Recognizing the rejection                                                   */
/* -------------------------------------------------------------------------- */

describe("GitHubPublisher.openPullRequest — recognizing a non-fast-forward rejection", () => {
  const wordings: ReadonlyArray<readonly [string, string]> = [
    ["the `! [rejected]` / `fetch first` marker", REJECTED_FETCH_FIRST],
    ["the `non-fast-forward` marker", REJECTED_NON_FAST_FORWARD],
    ["the single-line `remote contains work` hint", REJECTED_SINGLE_LINE_HINT],
  ];

  for (const [label, output] of wordings) {
    it(`asks the host about the head branch when the push output shows ${label}`, async () => {
      const { backend, host, publisher } = makePublisher();
      host.openPrForBranch = undefined;
      backend.handler = pushOutcomes([{ exitCode: 1, stderr: output }]);

      await publisher.openPullRequest(item, workspace, summary);

      expect(host.lookups).toEqual([workspace.branch]);
    });

    it(`recovers with a forced retry when ${label} appears on stdout instead`, async () => {
      const { backend, host, publisher } = makePublisher();
      host.openPrForBranch = undefined;
      backend.handler = pushOutcomes([{ exitCode: 1, stdout: output }]);

      await publisher.openPullRequest(item, workspace, summary);

      expect(host.lookups).toEqual([workspace.branch]);
      expect(pushes(backend.commands)).toHaveLength(2);
    });
  }

  it("looks the branch up before it overwrites anything", async () => {
    const { backend, host, publisher } = makePublisher();
    host.openPrForBranch = undefined;
    backend.handler = pushOutcomes([{ exitCode: 1, stderr: REJECTED_FETCH_FIRST }]);

    await publisher.openPullRequest(item, workspace, summary);

    const forcedAt = backend.commands.findIndex(
      (command) => gitSubcommand(command) === "push" && isForced(command),
    );
    expect(forcedAt).toBeGreaterThan(-1);
    // The lookup happened while fewer commands had run than the forced push index.
    expect(at(host.lookedUpAfterCalls, 0)).toBeLessThanOrEqual(forcedAt);
  });
});

/* -------------------------------------------------------------------------- */
/* Rejection, no open PR: force-push and carry on                              */
/* -------------------------------------------------------------------------- */

describe("GitHubPublisher.openPullRequest — rejection with no open PR", () => {
  it("retries the push with --force and opens the PR as normal", async () => {
    const { backend, host, publisher } = makePublisher();
    host.openPrForBranch = undefined;
    backend.handler = pushOutcomes([{ exitCode: 1, stderr: REJECTED_FETCH_FIRST }]);

    const result = await publisher.openPullRequest(item, workspace, summary);

    const attempts = pushes(backend.commands);
    expect(attempts).toHaveLength(2);
    expect(isForced(at(attempts, 0))).toBe(false);
    expect(at(attempts, 1)).toContain("--force");
    expect(host.opened).toHaveLength(1);
    expect(at(host.opened, 0).headBranch).toBe(workspace.branch);
    expect(result).toEqual({ number: host.ref.number, url: host.ref.url });
  });

  it("must not use --force-with-lease on the retry", async () => {
    const { backend, host, publisher } = makePublisher();
    host.openPrForBranch = undefined;
    backend.handler = pushOutcomes([{ exitCode: 1, stderr: REJECTED_FETCH_FIRST }]);

    await publisher.openPullRequest(item, workspace, summary);

    for (const push of pushes(backend.commands)) {
      for (const token of push) {
        expect(token).not.toContain("--force-with-lease");
      }
    }
  });

  it("names origin and the workspace branch on the forced retry too", async () => {
    const { backend, host, publisher } = makePublisher();
    host.openPrForBranch = undefined;
    backend.handler = pushOutcomes([{ exitCode: 1, stderr: REJECTED_FETCH_FIRST }]);

    await publisher.openPullRequest(item, workspace, summary);

    const retry = at(pushes(backend.commands), 1);
    expect(retry[0]).toBe("git");
    expect(retry).toContain("origin");
    expect(retry).toContain(workspace.branch);
  });

  it("does not restage or recommit for the retry", async () => {
    const { backend, host, publisher } = makePublisher();
    host.openPrForBranch = undefined;
    backend.handler = pushOutcomes([{ exitCode: 1, stderr: REJECTED_FETCH_FIRST }]);

    await publisher.openPullRequest(item, workspace, summary);

    const commits = backend.commands.filter((command) => gitSubcommand(command) === "commit");
    expect(commits).toHaveLength(1);
  });

  it("rejects when the forced push itself fails, carrying git's output", async () => {
    const { backend, host, publisher } = makePublisher();
    host.openPrForBranch = undefined;
    backend.handler = pushOutcomes([
      { exitCode: 1, stderr: REJECTED_FETCH_FIRST },
      { exitCode: 128, stderr: PERMISSION_DENIED },
    ]);

    const message = await rejectionOf(publisher.openPullRequest(item, workspace, summary));

    expect(message).toContain("Permission to o/r.git denied to ghostrail-bot.");
    expect(host.opened).toEqual([]);
    expect(pushes(backend.commands)).toHaveLength(2);
  });

  it("must not open a PR, and must not push a third time, after a failed forced push", async () => {
    const { backend, host, publisher } = makePublisher();
    host.openPrForBranch = undefined;
    backend.handler = pushOutcomes([
      { exitCode: 1, stderr: REJECTED_FETCH_FIRST },
      { exitCode: 1, stderr: REJECTED_FETCH_FIRST },
    ]);

    await rejectionOf(publisher.openPullRequest(item, workspace, summary));

    expect(pushes(backend.commands)).toHaveLength(2);
    expect(host.opened).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Rejection with an open PR: stop                                             */
/* -------------------------------------------------------------------------- */

describe("GitHubPublisher.openPullRequest — rejection with an open PR", () => {
  const openPr: OpenPr = {
    number: 51,
    url: "https://github.com/o/r/pull/51",
    headBranch: workspace.branch,
  };

  it("rejects without pushing again and without opening a PR", async () => {
    const { backend, host, publisher } = makePublisher();
    host.openPrForBranch = openPr;
    backend.handler = pushOutcomes([{ exitCode: 1, stderr: REJECTED_FETCH_FIRST }]);

    await rejectionOf(publisher.openPullRequest(item, workspace, summary));

    expect(pushes(backend.commands)).toHaveLength(1);
    expect(host.opened).toEqual([]);
  });

  it("must not force-push when an open PR exists for the branch", async () => {
    const { backend, host, publisher } = makePublisher();
    host.openPrForBranch = openPr;
    backend.handler = pushOutcomes([{ exitCode: 1, stderr: REJECTED_FETCH_FIRST }]);

    await rejectionOf(publisher.openPullRequest(item, workspace, summary));

    for (const push of pushes(backend.commands)) {
      expect(isForced(push)).toBe(false);
    }
  });

  it("names the PR number and its url in the message", async () => {
    const { backend, host, publisher } = makePublisher();
    host.openPrForBranch = openPr;
    backend.handler = pushOutcomes([{ exitCode: 1, stderr: REJECTED_FETCH_FIRST }]);

    const message = await rejectionOf(publisher.openPullRequest(item, workspace, summary));

    expect(message).toContain(String(openPr.number));
    expect(message).toContain(openPr.url);
  });

  it("asks about the head branch, and only that branch", async () => {
    const { backend, host, publisher } = makePublisher();
    host.openPrForBranch = openPr;
    backend.handler = pushOutcomes([{ exitCode: 1, stderr: REJECTED_FETCH_FIRST }]);

    await rejectionOf(publisher.openPullRequest(item, workspace, summary));

    expect(host.lookups).toEqual([workspace.branch]);
  });
});

/* -------------------------------------------------------------------------- */
/* Any other push failure                                                      */
/* -------------------------------------------------------------------------- */

describe("GitHubPublisher.openPullRequest — a push failure that is not a rejection", () => {
  const failures: ReadonlyArray<readonly [string, string, string]> = [
    ["no matching remote", NO_SUCH_REMOTE, "does not appear to be a git repository"],
    ["permission denied", PERMISSION_DENIED, "Permission to o/r.git denied to ghostrail-bot."],
    ["a network failure", NETWORK_FAILURE, "Network is unreachable"],
  ];

  for (const [label, output, marker] of failures) {
    it(`rejects with git's own output on ${label}`, async () => {
      const { backend, publisher } = makePublisher();
      backend.handler = pushOutcomes([{ exitCode: 128, stderr: output }]);

      const message = await rejectionOf(publisher.openPullRequest(item, workspace, summary));

      expect(message).toContain(marker);
    });

    it(`never force-pushes, never looks the branch up, and opens no PR on ${label}`, async () => {
      const { backend, host, publisher } = makePublisher();
      backend.handler = pushOutcomes([{ exitCode: 128, stderr: output }]);

      await rejectionOf(publisher.openPullRequest(item, workspace, summary));

      const attempts = pushes(backend.commands);
      expect(attempts).toHaveLength(1);
      expect(isForced(at(attempts, 0))).toBe(false);
      expect(host.lookups).toEqual([]);
      expect(host.opened).toEqual([]);
    });
  }

  it("must not treat a failure that merely mentions a branch name as a rejection", async () => {
    const { backend, host, publisher } = makePublisher();
    backend.handler = pushOutcomes([
      {
        exitCode: 1,
        stderr:
          "error: src refspec ghostrail/tj-1 does not match any\nerror: failed to push some refs",
      },
    ]);

    await rejectionOf(publisher.openPullRequest(item, workspace, summary));

    expect(pushes(backend.commands)).toHaveLength(1);
    expect(host.lookups).toEqual([]);
    expect(host.opened).toEqual([]);
  });

  it("never merges, whatever the push does", async () => {
    const { backend, host, publisher } = makePublisher();
    host.openPrForBranch = undefined;
    backend.handler = pushOutcomes([{ exitCode: 1, stderr: REJECTED_FETCH_FIRST }]);

    await publisher.openPullRequest(item, workspace, summary);

    for (const command of backend.commands) {
      expect(command.join(" ")).not.toMatch(/\bmerge\b/);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Sharper edges                                                               */
/* -------------------------------------------------------------------------- */

describe("GitHubPublisher.openPullRequest — sharper push edges", () => {
  it("sets upstream on the first attempt: `git push -u origin <branch>`", async () => {
    const { backend, publisher } = makePublisher();

    await publisher.openPullRequest(item, workspace, summary);

    const push = at(pushes(backend.commands), 0);
    expect(push).toContain("-u");
    expect(push.indexOf("origin")).toBeGreaterThan(push.indexOf("-u"));
    expect(push.indexOf(workspace.branch)).toBeGreaterThan(push.indexOf("origin"));
  });

  it("carries the forced push's output when git wrote it to stdout", async () => {
    const { backend, host, publisher } = makePublisher();
    host.openPrForBranch = undefined;
    backend.handler = pushOutcomes([
      { exitCode: 1, stderr: REJECTED_FETCH_FIRST },
      { exitCode: 128, stdout: NO_SUCH_REMOTE },
    ]);

    const message = await rejectionOf(publisher.openPullRequest(item, workspace, summary));

    expect(message).toContain("does not appear to be a git repository");
    expect(host.opened).toEqual([]);
  });

  it("must not force-push a remote-side decline that is not a non-fast-forward", async () => {
    const { backend, host, publisher } = makePublisher();
    backend.handler = pushOutcomes([
      {
        exitCode: 1,
        stderr: [
          " ! [remote rejected] ghostrail/tj-1 -> ghostrail/tj-1 (protected branch hook declined)",
          "error: failed to push some refs to 'https://github.com/o/r'",
        ].join("\n"),
      },
    ]);

    await rejectionOf(publisher.openPullRequest(item, workspace, summary));

    const attempts = pushes(backend.commands);
    expect(attempts).toHaveLength(1);
    expect(isForced(at(attempts, 0))).toBe(false);
    expect(host.lookups).toEqual([]);
    expect(host.opened).toEqual([]);
  });

  it("opens the PR with the configured base, labels, and draft flag after a forced retry", async () => {
    const { backend, host, publisher } = makePublisher({
      baseBranch: "develop",
      labels: ["ghostrail", "automated"],
      draft: true,
    });
    host.openPrForBranch = undefined;
    backend.handler = pushOutcomes([{ exitCode: 1, stderr: REJECTED_NON_FAST_FORWARD }]);

    await publisher.openPullRequest(item, workspace, summary);

    const spec = at(host.opened, 0);
    expect(spec.baseBranch).toBe("develop");
    expect(spec.headBranch).toBe(workspace.branch);
    expect([...spec.labels]).toEqual(["ghostrail", "automated"]);
    expect(spec.draft).toBe(true);
    expect(spec.body).toContain(summary);
  });

  it("looks the branch up exactly once per rejected push", async () => {
    const { backend, host, publisher } = makePublisher();
    host.openPrForBranch = undefined;
    backend.handler = pushOutcomes([{ exitCode: 1, stderr: REJECTED_FETCH_FIRST }]);

    await publisher.openPullRequest(item, workspace, summary);

    expect(host.lookups).toHaveLength(1);
  });
});
