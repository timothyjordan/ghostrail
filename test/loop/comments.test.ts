import { describe, expect, it, vi } from "vitest";
import type { Backend, Workspace } from "../../src/backend/types.js";
import { COMMENTS_PATH, renderComments, writeCommentThread } from "../../src/loop/comments.js";
import type { Comment, Logger, Source, WorkItem } from "../../src/loop/ports.js";

const comment = (overrides: Partial<Comment> = {}): Comment => ({
  author: "someone",
  body: "hello world",
  createdAt: "2026-01-01T00:00:00Z",
  ...overrides,
});

describe("renderComments", () => {
  it("starts with the header line", () => {
    expect(renderComments([comment()]).startsWith("# Comment thread on this issue")).toBe(true);
  });

  it("includes the attribution line and the trimmed body without surrounding whitespace", () => {
    const c = comment({ author: "alice", body: "  what should this do?  " });
    const result = renderComments([c]);
    expect(result.includes("> from @alice at 2026-01-01T00:00:00Z")).toBe(true);
    expect(result.includes("what should this do?")).toBe(true);
    expect(result.includes("  what should this do?  ")).toBe(false);
  });

  it("separates two comments with a '---' separator and preserves order", () => {
    const asked = comment({ author: "ghostrail", body: "which backend?" });
    const answered = comment({ author: "alice", body: "use the local one" });
    const result = renderComments([asked, answered]);
    expect(result.includes("---")).toBe(true);
    expect(result.indexOf("which backend?")).toBeLessThan(result.indexOf("use the local one"));
  });

  it("renders just the header for an empty list", () => {
    expect(renderComments([])).toBe("# Comment thread on this issue\n\n\n");
  });
});

function makeWorkspace(): Workspace {
  return {
    id: "ws-1",
    backend: "fake",
    ref: "ref-1",
    branch: "ghostrail/tj-1",
    dir: "/ws/1",
  } as Workspace;
}

function makeItem(): WorkItem {
  return { id: "TJ-1", title: "Do the thing" };
}

const nullLogger: Logger = { info: () => {}, warn: () => {} };

describe("writeCommentThread", () => {
  it("writes the rendered thread to COMMENTS_PATH when there are comments", async () => {
    const source: Source = {
      listEligible: vi.fn(),
      claim: vi.fn(),
      comment: vi.fn(),
      listComments: vi.fn().mockResolvedValue([comment({ body: "please clarify the scope" })]),
      reassignToHuman: vi.fn(),
      reset: vi.fn(),
    };
    const exec = vi.fn().mockResolvedValue({
      exitCode: 0,
      stdout: "",
      stderr: "",
      durationMs: 0,
      timedOut: false,
    });
    const backend = { exec } as unknown as Backend;
    const workspace = makeWorkspace();

    await writeCommentThread(source, backend, workspace, makeItem(), nullLogger);

    expect(exec).toHaveBeenCalledTimes(1);
    const [, args] = exec.mock.calls[0] as [Workspace, string[]];
    expect(args.join(" ")).toContain(COMMENTS_PATH);
  });

  it("writes nothing when there are no comments", async () => {
    const source: Source = {
      listEligible: vi.fn(),
      claim: vi.fn(),
      comment: vi.fn(),
      listComments: vi.fn().mockResolvedValue([]),
      reassignToHuman: vi.fn(),
      reset: vi.fn(),
    };
    const exec = vi.fn();
    const backend = { exec } as unknown as Backend;

    await writeCommentThread(source, backend, makeWorkspace(), makeItem(), nullLogger);

    expect(exec).not.toHaveBeenCalled();
  });

  it("logs and does not throw when listComments rejects", async () => {
    const source: Source = {
      listEligible: vi.fn(),
      claim: vi.fn(),
      comment: vi.fn(),
      listComments: vi.fn().mockRejectedValue(new Error("network down")),
      reassignToHuman: vi.fn(),
      reset: vi.fn(),
    };
    const exec = vi.fn();
    const backend = { exec } as unknown as Backend;
    const warn = vi.fn();
    const logger: Logger = { info: () => {}, warn };

    await expect(
      writeCommentThread(source, backend, makeWorkspace(), makeItem(), logger),
    ).resolves.toBeUndefined();

    expect(exec).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("TJ-1");
  });

  it("merges comments from additional items after the primary item in order", async () => {
    const parent: WorkItem = { id: "TJ-2312", title: "Weekly check #weekly" };
    const child: WorkItem = { id: "TJ-2315", title: "Weekly check (2026-12-27)" };
    const source: Source = {
      listEligible: vi.fn(),
      claim: vi.fn(),
      comment: vi.fn(),
      listComments: vi.fn(async (target: WorkItem) => {
        if (target.id === parent.id) {
          return [comment({ author: "alice", body: "Please check provider-foo" })];
        }
        return [comment({ author: "bot", body: "Prior retry failed on lint" })];
      }),
      reassignToHuman: vi.fn(),
      reset: vi.fn(),
    };
    let written = "";
    const exec = vi.fn(async (_ws: Workspace, args: readonly string[]) => {
      const script = args[2] ?? "";
      const match = /printf %s '([^']+)' \| base64 -d/.exec(script);
      written =
        match?.[1] === undefined ? script : Buffer.from(match[1], "base64").toString("utf8");
      return { exitCode: 0, stdout: "", stderr: "", durationMs: 0, timedOut: false };
    });
    const backend = { exec } as unknown as Backend;

    await writeCommentThread(source, backend, makeWorkspace(), parent, nullLogger, [child]);

    expect(source.listComments).toHaveBeenCalledTimes(2);
    expect(exec).toHaveBeenCalledTimes(1);
    const parentIdx = written.indexOf("Please check provider-foo");
    const childIdx = written.indexOf("Prior retry failed on lint");
    expect(parentIdx).toBeGreaterThan(-1);
    expect(childIdx).toBeGreaterThan(parentIdx);
  });
});
