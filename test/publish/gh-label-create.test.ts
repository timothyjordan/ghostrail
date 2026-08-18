import { describe, expect, it } from "vitest";
import {
  GHOSTRAIL_LABEL_COLOR,
  GHOSTRAIL_LABEL_DESCRIPTION,
  GhHost,
  ghCreateLabelArgs,
} from "../../src/publish/gh.js";
import type { PrSpec } from "../../src/publish/githost.js";
import { at } from "../support/at.js";

type GhResult = { exitCode: number; stdout: string; stderr: string };
type Responder = (args: readonly string[]) => GhResult;

const PR_URL = "https://github.com/owner/repo/pull/42";
/** What `gh pr create` prints: the PR url on its own line. */
const PR_CREATE_STDOUT = `Creating pull request for fix/tj-1 into main in owner/repo\n${PR_URL}\n`;

function ok(stdout = ""): GhResult {
  return { exitCode: 0, stdout, stderr: "" };
}

function failed(stderr: string, exitCode = 1): GhResult {
  return { exitCode, stdout: "", stderr };
}

function isLabelCreate(args: readonly string[]): boolean {
  return args[0] === "label" && args[1] === "create";
}

function isPrCreate(args: readonly string[]): boolean {
  return args[0] === "pr" && args[1] === "create";
}

/**
 * A fake `gh` runner that records every argument vector it is handed and
 * answers each call from `respond`.
 */
function makeRunner(respond: Responder): {
  run: (args: readonly string[]) => Promise<GhResult>;
  calls: string[][];
} {
  const calls: string[][] = [];
  const run = async (args: readonly string[]): Promise<GhResult> => {
    calls.push([...args]);
    return respond(args);
  };
  return { run, calls };
}

/** Default responder: everything succeeds, `pr create` prints the PR url. */
function happyResponder(args: readonly string[]): GhResult {
  if (isPrCreate(args)) return ok(PR_CREATE_STDOUT);
  if (args[0] === "pr" && args[1] === "list") return ok("[]");
  if (args[0] === "pr" && args[1] === "view") return ok('{"comments":[]}');
  return ok();
}

function labelCreateCalls(calls: readonly string[][]): string[][] {
  return calls.filter(isLabelCreate);
}

function firstIndex(calls: readonly string[][], match: (args: string[]) => boolean): number {
  return calls.findIndex(match);
}

function flagValues(args: readonly string[], flag: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] !== flag) continue;
    const value = args[i + 1];
    if (value !== undefined) out.push(value);
  }
  return out;
}

function flagValue(args: readonly string[], flag: string): string | undefined {
  return flagValues(args, flag)[0];
}

function makeSpec(overrides: Partial<PrSpec> = {}): PrSpec {
  return {
    baseBranch: "main",
    headBranch: "fix/tj-1",
    title: "Fix the bug",
    body: "Fixed it.",
    labels: ["ghostrail", "content"],
    ...overrides,
  };
}

/** Swallow a rejection so a test can assert on the recorded calls regardless. */
async function settle(promise: Promise<unknown>): Promise<void> {
  await promise.then(
    () => undefined,
    () => undefined,
  );
}

describe("ghCreateLabelArgs", () => {
  it("builds `label create <label> --color <color> --description <description>`", () => {
    expect(ghCreateLabelArgs("ghostrail")).toEqual([
      "label",
      "create",
      "ghostrail",
      "--color",
      GHOSTRAIL_LABEL_COLOR,
      "--description",
      GHOSTRAIL_LABEL_DESCRIPTION,
    ]);
  });

  it("never passes --force, so an existing label keeps its color and description", () => {
    expect(ghCreateLabelArgs("ghostrail")).not.toContain("--force");
  });
});

describe("GhHost.openPr label creation", () => {
  it("creates every label in the spec, in order, each with the ghostrail color and description", async () => {
    const { run, calls } = makeRunner(happyResponder);
    await new GhHost(run).openPr(makeSpec({ labels: ["ghostrail", "content", "docs"] }));

    const labelCalls = labelCreateCalls(calls);
    expect(labelCalls).toHaveLength(3);
    expect(at(labelCalls, 0)).toEqual([
      "label",
      "create",
      "ghostrail",
      "--color",
      GHOSTRAIL_LABEL_COLOR,
      "--description",
      GHOSTRAIL_LABEL_DESCRIPTION,
    ]);
    expect(labelCalls.map((args) => at(args, 2))).toEqual(["ghostrail", "content", "docs"]);
  });

  it("creates the labels before it opens the PR", async () => {
    const { run, calls } = makeRunner(happyResponder);
    await new GhHost(run).openPr(makeSpec());

    const prIndex = firstIndex(calls, isPrCreate);
    expect(prIndex).toBeGreaterThanOrEqual(0);
    const labelIndexes = calls
      .map((args, index) => (isLabelCreate(args) ? index : -1))
      .filter((index) => index >= 0);
    expect(labelIndexes).toHaveLength(2);
    for (const index of labelIndexes) expect(index).toBeLessThan(prIndex);
  });

  it("issues no label-create call when the spec carries no labels", async () => {
    const { run, calls } = makeRunner(happyResponder);
    await new GhHost(run).openPr(makeSpec({ labels: [] }));

    expect(labelCreateCalls(calls)).toEqual([]);
    expect(firstIndex(calls, isPrCreate)).toBeGreaterThanOrEqual(0);
  });

  it("never passes --force to gh label create", async () => {
    const { run, calls } = makeRunner(happyResponder);
    await new GhHost(run).openPr(makeSpec());

    for (const args of labelCreateCalls(calls)) expect(args).not.toContain("--force");
  });

  it("scopes the label-create calls with --repo when the host has a slug", async () => {
    const { run, calls } = makeRunner(happyResponder);
    await new GhHost(run, "owner/repo").openPr(makeSpec());

    const labelCalls = labelCreateCalls(calls);
    expect(labelCalls).toHaveLength(2);
    for (const args of labelCalls) {
      expect(args).toContain("--repo");
      expect(flagValue(args, "--repo")).toBe("owner/repo");
    }
  });

  it("passes no --repo token on the label-create calls when the host has no slug", async () => {
    const { run, calls } = makeRunner(happyResponder);
    await new GhHost(run).openPr(makeSpec());

    for (const args of labelCreateCalls(calls)) expect(args).not.toContain("--repo");
  });
});

describe("GhHost.openPr label-create failures", () => {
  it("ignores an 'already exists' failure and still opens the PR", async () => {
    const { run, calls } = makeRunner((args) =>
      isLabelCreate(args)
        ? failed('failed to create label: "ghostrail" already exists')
        : happyResponder(args),
    );

    const ref = await new GhHost(run).openPr(makeSpec());

    expect(firstIndex(calls, isPrCreate)).toBeGreaterThanOrEqual(0);
    expect(ref).toEqual({ number: 42, url: PR_URL });
  });

  it("still runs gh pr create when the token may not write labels", async () => {
    const { run, calls } = makeRunner((args) =>
      isLabelCreate(args)
        ? failed("HTTP 403: Resource not accessible by integration", 4)
        : happyResponder(args),
    );

    await expect(new GhHost(run).openPr(makeSpec())).resolves.toEqual({
      number: 42,
      url: PR_URL,
    });
    expect(labelCreateCalls(calls)).toHaveLength(2);
    expect(firstIndex(calls, isPrCreate)).toBeGreaterThanOrEqual(0);
  });

  it("attempts every label even when an earlier label-create call fails", async () => {
    const { run, calls } = makeRunner((args) =>
      isLabelCreate(args) && args[2] === "ghostrail"
        ? failed("could not create label")
        : happyResponder(args),
    );

    await new GhHost(run).openPr(makeSpec({ labels: ["ghostrail", "content"] }));

    expect(labelCreateCalls(calls).map((args) => at(args, 2))).toEqual(["ghostrail", "content"]);
  });
});

describe("GhHost.openPr PR creation", () => {
  it("returns the number and url parsed from gh pr create output", async () => {
    const { run } = makeRunner(happyResponder);

    await expect(new GhHost(run).openPr(makeSpec())).resolves.toEqual({
      number: 42,
      url: PR_URL,
    });
  });

  it("leaves the gh pr create arguments as base, head, title, body and one --label per label", async () => {
    const { run, calls } = makeRunner(happyResponder);
    const spec = makeSpec({ labels: ["ghostrail", "content"] });
    await new GhHost(run).openPr(spec);

    const prCall = calls.find(isPrCreate);
    expect(prCall).toBeDefined();
    if (prCall === undefined) return;
    expect(flagValue(prCall, "--base")).toBe(spec.baseBranch);
    expect(flagValue(prCall, "--head")).toBe(spec.headBranch);
    expect(flagValue(prCall, "--title")).toBe(spec.title);
    expect(flagValue(prCall, "--body")).toBe(spec.body);
    expect(flagValues(prCall, "--label")).toEqual(["ghostrail", "content"]);
    expect(prCall).not.toContain("--draft");
  });

  it("carries the draft flag when the spec asks for a draft", async () => {
    const { run, calls } = makeRunner(happyResponder);
    await new GhHost(run).openPr(makeSpec({ draft: true }));

    const prCall = calls.find(isPrCreate);
    expect(prCall).toBeDefined();
    expect(prCall ?? []).toContain("--draft");
  });

  it("rejects when gh pr create fails, naming the command and carrying gh's output", async () => {
    const stderr = "GraphQL: Could not resolve to a label with the name 'ghostrail'";
    const { run } = makeRunner((args) =>
      isPrCreate(args) ? failed(stderr, 1) : happyResponder(args),
    );

    const error = await new GhHost(run)
      .openPr(makeSpec())
      .then(() => undefined)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    const message = error instanceof Error ? error.message : String(error);
    expect(message).toContain("pr create");
    expect(message).toContain(stderr);
  });
});

describe("GhHost operations that must not create labels", () => {
  it("issues no label-create call from listOpenPrs", async () => {
    const { run, calls } = makeRunner(happyResponder);

    await settle(new GhHost(run, "owner/repo").listOpenPrs("ghostrail"));

    expect(labelCreateCalls(calls)).toEqual([]);
  });

  it("issues no label-create call from listComments", async () => {
    const { run, calls } = makeRunner(happyResponder);

    await settle(new GhHost(run, "owner/repo").listComments(42));

    expect(labelCreateCalls(calls)).toEqual([]);
  });

  it("issues no label-create call from postComment", async () => {
    const { run, calls } = makeRunner(happyResponder);

    await settle(new GhHost(run, "owner/repo").postComment(42, "hello"));

    expect(labelCreateCalls(calls)).toEqual([]);
  });
});
