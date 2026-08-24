import { describe, expect, it } from "vitest";
import type {
  Backend,
  ExecOptions,
  ExecResult,
  LogLine,
  ProvisionSpec,
  Workspace,
} from "../../src/backend/types.js";
import type { WorkItem } from "../../src/loop/ports.js";
import type { GitHost, PrRef, PrSpec } from "../../src/publish/githost.js";
import { commitMessage } from "../../src/publish/githost.js";
import { GitHubPublisher, type PublisherOptions } from "../../src/publish/github-publisher.js";

/** A Backend that records every exec command and always succeeds (exit 0). */
function makeBackend(): { backend: Backend; execCalls: string[][] } {
  const execCalls: string[][] = [];
  const ok = (): ExecResult => ({
    exitCode: 0,
    stdout: "",
    stderr: "",
    durationMs: 0,
    timedOut: false,
  });
  const backend: Backend = {
    kind: "fake",
    async provision(_spec: ProvisionSpec): Promise<Workspace> {
      throw new Error("provision should not be called");
    },
    async exec(
      _workspace: Workspace,
      command: readonly string[],
      _options?: ExecOptions,
    ): Promise<ExecResult> {
      execCalls.push([...command]);
      return ok();
    },
    async stream(
      _workspace: Workspace,
      command: readonly string[],
      _onLog: (line: LogLine) => void,
      _options?: ExecOptions,
    ): Promise<ExecResult> {
      execCalls.push([...command]);
      return ok();
    },
    async teardown(_workspace: Workspace): Promise<void> {},
  };
  return { backend, execCalls };
}

/** A GitHost that records the PrSpec passed to openPr and returns a fixed PrRef. */
function makeHost(): { host: GitHost; captured: () => PrSpec | undefined } {
  let spec: PrSpec | undefined;
  const host: GitHost = {
    async openPr(s: PrSpec): Promise<PrRef> {
      spec = s;
      return { number: 1, url: "https://github.com/o/r/pull/1" };
    },
    async listOpenPrs() {
      return [];
    },
    async findOpenPrByBranch() {
      return undefined;
    },
    async listComments() {
      return [];
    },
    async postComment() {},
    async getPrStatus() {
      return { state: "open" as const, url: "", checks: [] };
    },
    async mergePr() {},
  };
  return { host, captured: () => spec };
}

/** Find the message given to `git commit -m <message>` in the recorded exec calls. */
function commitMessageArg(execCalls: string[][]): string | undefined {
  for (const call of execCalls) {
    const isCommit = call.includes("git") && call.includes("commit");
    if (!isCommit) continue;
    const flag = call.indexOf("-m");
    if (flag !== -1 && flag + 1 < call.length) return call[flag + 1];
  }
  return undefined;
}

const item: WorkItem = { id: "TJ-1", title: "Fix the bug", url: "http://tracker/TJ-1" };
const workspace: Workspace = {
  id: "ws-1",
  backend: "fake",
  ref: "/tmp/ws-1",
  branch: "fix/tj-1-x",
};

describe("GitHubPublisher commit type", () => {
  it("uses the constructor commitType when no per-call type is given", async () => {
    const { backend, execCalls } = makeBackend();
    const { host, captured } = makeHost();
    const options: PublisherOptions = { baseBranch: "main", commitType: "chore" };

    await new GitHubPublisher(backend, host, options).openPullRequest(item, workspace, "summary");

    const expected = commitMessage(item.id, item.title, "chore");
    expect(commitMessageArg(execCalls)).toBe(expected);
    expect(captured()?.title).toBe(expected);
  });

  it("lets the per-call commitType argument win over the constructor default", async () => {
    const { backend, execCalls } = makeBackend();
    const { host, captured } = makeHost();
    const options: PublisherOptions = { baseBranch: "main", commitType: "chore" };

    await new GitHubPublisher(backend, host, options).openPullRequest(item, workspace, "summary", {
      commitType: "feat",
    });

    const expected = commitMessage(item.id, item.title, "feat");
    expect(commitMessageArg(execCalls)).toBe(expected);
    expect(captured()?.title).toBe(expected);
  });
});
