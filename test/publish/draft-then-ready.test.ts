import { describe, expect, it, vi } from "vitest";
import type { Backend, ExecResult, Workspace } from "../../src/backend/types.js";
import { parseConfig } from "../../src/config/index.js";
import { type GitHost, GitHubPublisher, type PrSpec } from "../../src/publish/index.js";

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };
const ws: Workspace = { id: "w1", backend: "fake", ref: "/w1", branch: "ghostrail/tj-99" };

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

describe("[output].open_as_draft_then_ready config validation", () => {
  it("parses open_as_draft_then_ready = true when draft is false or omitted", () => {
    const parsed = parseConfig(`${BASE}\n[output]\nopen_as_draft_then_ready = true\n`);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.output.draft).toBe(false);
    expect(parsed.value.output.openAsDraftThenReady).toBe(true);
  });

  it("rejects combining open_as_draft_then_ready = true with draft = true", () => {
    const parsed = parseConfig(
      `${BASE}\n[output]\ndraft = true\nopen_as_draft_then_ready = true\n`,
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors.some((e) => e.path === "output.open_as_draft_then_ready")).toBe(true);
  });

  it("rejects non-boolean open_as_draft_then_ready", () => {
    const parsed = parseConfig(`${BASE}\n[output]\nopen_as_draft_then_ready = "yes"\n`);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors.some((e) => e.path === "output.open_as_draft_then_ready")).toBe(true);
  });
});

describe("GitHubPublisher openAsDraftThenReady runtime behavior", () => {
  const backend: Backend = {
    kind: "fake",
    provision: vi.fn(),
    exec: vi.fn(async () => ok),
    stream: vi.fn(),
    teardown: vi.fn(),
  };

  it("opens PR with draft: true and immediately calls markPrReady(pr.number)", async () => {
    const events: string[] = [];
    const openedSpecs: PrSpec[] = [];
    const host: GitHost = {
      openPr: vi.fn(async (spec) => {
        events.push("openPr");
        openedSpecs.push(spec);
        return { number: 77, url: "https://github.com/o/r/pull/77" };
      }),
      markPrReady: vi.fn(async (prNumber) => {
        events.push(`markPrReady:${prNumber}`);
      }),
      listOpenPrs: vi.fn(async () => []),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async () => []),
      postComment: vi.fn(async () => {}),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
      mergePr: vi.fn(async () => {}),
    };

    const publisher = new GitHubPublisher(backend, host, {
      baseBranch: "main",
      draft: false,
      openAsDraftThenReady: true,
    });
    const pr = await publisher.openPullRequest(
      { id: "TJ-99", title: "Draft then ready" },
      ws,
      "Summary",
    );
    expect(pr).toEqual({ number: 77, url: "https://github.com/o/r/pull/77" });
    expect(openedSpecs[0]?.draft).toBe(true);
    expect(events).toEqual(["openPr", "markPrReady:77"]);
  });

  it("does not call markPrReady when openAsDraftThenReady is false", async () => {
    const markPrReady = vi.fn(async () => {});
    const host: GitHost = {
      openPr: vi.fn(async () => ({ number: 78, url: "https://github.com/o/r/pull/78" })),
      markPrReady,
      listOpenPrs: vi.fn(async () => []),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async () => []),
      postComment: vi.fn(async () => {}),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
      mergePr: vi.fn(async () => {}),
    };

    const publisher = new GitHubPublisher(backend, host, {
      baseBranch: "main",
      draft: false,
    });
    await publisher.openPullRequest({ id: "TJ-100", title: "Direct ready" }, ws, "Summary");
    expect(markPrReady).not.toHaveBeenCalled();
  });

  it("retries markPrReady once on transient failure without warning", async () => {
    const onWarn = vi.fn();
    let attempts = 0;
    const markPrReady = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("transient GitHub API 502");
      }
    });
    const host: GitHost = {
      openPr: vi.fn(async () => ({ number: 79, url: "https://github.com/o/r/pull/79" })),
      markPrReady,
      listOpenPrs: vi.fn(async () => []),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async () => []),
      postComment: vi.fn(async () => {}),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
      mergePr: vi.fn(async () => {}),
    };

    const publisher = new GitHubPublisher(backend, host, {
      baseBranch: "main",
      draft: false,
      openAsDraftThenReady: true,
      onWarn,
    });
    const pr = await publisher.openPullRequest({ id: "TJ-101", title: "Retry ready" }, ws, "Sum");
    expect(pr).toEqual({ number: 79, url: "https://github.com/o/r/pull/79" });
    expect(markPrReady).toHaveBeenCalledTimes(2);
    expect(onWarn).not.toHaveBeenCalled();
  });

  it("returns the created PR and logs a warning if markPrReady fails after retry", async () => {
    const onWarn = vi.fn();
    const markPrReady = vi.fn(async () => {
      throw new Error("GraphQL error: pull request is not a draft");
    });
    const host: GitHost = {
      openPr: vi.fn(async () => ({ number: 80, url: "https://github.com/o/r/pull/80" })),
      markPrReady,
      listOpenPrs: vi.fn(async () => []),
      findOpenPrByBranch: vi.fn(async () => undefined),
      listComments: vi.fn(async () => []),
      postComment: vi.fn(async () => {}),
      getPrStatus: vi.fn(async () => ({ state: "open" as const, url: "", checks: [] })),
      mergePr: vi.fn(async () => {}),
    };

    const publisher = new GitHubPublisher(backend, host, {
      baseBranch: "main",
      draft: false,
      openAsDraftThenReady: true,
      onWarn,
    });
    const pr = await publisher.openPullRequest(
      { id: "TJ-102", title: "Ready fails" },
      ws,
      "Summary",
    );
    expect(pr).toEqual({ number: 80, url: "https://github.com/o/r/pull/80" });
    expect(markPrReady).toHaveBeenCalledTimes(2);
    expect(onWarn).toHaveBeenCalledTimes(1);
    expect(onWarn.mock.calls[0]?.[0]).toContain("#80");
    expect(onWarn.mock.calls[0]?.[0]).toContain("https://github.com/o/r/pull/80");
  });
});
