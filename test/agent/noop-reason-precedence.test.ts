import { describe, expect, it, vi } from "vitest";
import { ClaudeCodeAgent } from "../../src/agent/claude-code.js";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { AgentConfig, Guardrails } from "../../src/config/index.js";
import type { AgentContext } from "../../src/loop/index.js";

/**
 * Spec under test: the "Which reason wins" section of
 * specs/noop-reason-on-every-path.spec.md (TJ-1533), written before the
 * implementation. The ordering is:
 *
 *  1. the agent's own result document, when it carries a usable reason
 *  2. otherwise the `result` field of the claude -p output envelope
 *  3. otherwise no reason at all
 *
 * and only `noop` consults the envelope.
 *
 * This one is hand-written rather than testbotpro-generated because the subject
 * is the adapter's wiring across a backend seam, not a pure function: it needs a
 * backend double, which is what test/agent/profile-staging.test.ts already does.
 * The oracle is still the spec, never the implementation.
 */

const ok = (stdout = ""): ExecResult => ({
  exitCode: 0,
  stdout,
  stderr: "",
  durationMs: 1,
  timedOut: false,
});

/** An envelope exactly as `claude -p --output-format json` writes one. */
function envelope(result: string): string {
  return JSON.stringify({ type: "result", subtype: "success", is_error: false, result });
}

/**
 * A backend whose agent run writes `resultDoc` (or nothing, when undefined) and
 * whose `claude` invocation prints `stdout`.
 */
function fakeBackend(resultDoc: string | undefined, stdout: string, exitCode = 0): Backend {
  const exec = vi.fn(async (_ws: Workspace, command: readonly string[]) => {
    const target =
      command[0] === "cat"
        ? command[1]
        : command[0] === "sh" && command[1] === "-c" && command[3] === "_"
          ? command[4]
          : undefined;
    if (target === "p.md") return ok("work on {{id}}");
    if (target?.endsWith("result.json")) {
      return resultDoc === undefined
        ? { ...ok(), exitCode: 1 } // missing file
        : ok(resultDoc);
    }
    if (command[0] === "claude") return { ...ok(stdout), exitCode };
    return ok();
  });
  return {
    kind: "fake",
    provision: async (spec: ProvisionSpec): Promise<Workspace> => ({
      id: "w",
      backend: "fake",
      ref: "/w",
      branch: spec.branch,
    }),
    exec,
    stream: async () => ok(),
    teardown: async () => {},
  };
}

const guardrails: Guardrails = {
  maxItemsPerRun: 1,
  budgetUsdPerItem: 3,
  timeoutMs: 1000,
  maxCostUsdPerRun: 5,
  claimTtlMs: 1000,
  concurrency: 1,
};

const agentConfig: AgentConfig = { kind: "claude-code", prompt: "p.md", allowedTools: ["Read"] };

function ctx(backend: Backend): AgentContext {
  return {
    backend,
    workspace: { id: "w", backend: "fake", ref: "/w", branch: "b" },
    item: { id: "TJ-1", title: "Bug" },
    agent: agentConfig,
    guardrails,
  };
}

async function runWith(resultDoc: string | undefined, stdout: string, exitCode = 0) {
  return new ClaudeCodeAgent().run(ctx(fakeBackend(resultDoc, stdout, exitCode)));
}

describe("noop reason precedence: the agent's own reason wins", () => {
  it("keeps the result document's reason even when the envelope says something else", async () => {
    const outcome = await runWith(
      JSON.stringify({ status: "noop", reason: "already shipped in 33fc644" }),
      envelope("some other closing statement"),
    );

    expect(outcome).toEqual({ status: "noop", reason: "already shipped in 33fc644" });
  });
});

describe("noop reason precedence: the envelope fills a reason-less noop", () => {
  // The regression this exists for. The scaffolded prompts document a noop as
  // `{"status":"noop"}` with no reason, so this is the common case, not an edge.
  it("recovers the reason from the envelope when the document has none", async () => {
    const outcome = await runWith(
      '{"status":"noop"}',
      envelope("The work described here already landed on main."),
    );

    expect(outcome).toEqual({
      status: "noop",
      reason: "The work described here already landed on main.",
    });
  });

  it.each([
    ["an empty reason", '{"status":"noop","reason":""}'],
    ["a whitespace-only reason", '{"status":"noop","reason":"   \\n "}'],
    ["a non-string reason", '{"status":"noop","reason":42}'],
    ["a null reason", '{"status":"noop","reason":null}'],
  ])("falls through to the envelope for %s", async (_label, doc) => {
    const outcome = await runWith(doc, envelope("recovered from the envelope"));

    expect(outcome).toEqual({ status: "noop", reason: "recovered from the envelope" });
  });

  it("reads the envelope out of the last non-empty line of stream-json output", async () => {
    const stdout = `{"type":"system"}\n${envelope("last line wins")}\n\n`;
    const outcome = await runWith('{"status":"noop"}', stdout);

    expect(outcome).toEqual({ status: "noop", reason: "last line wins" });
  });
});

describe("noop reason precedence: nothing to recover", () => {
  it.each([
    ["the envelope has no result field", '{"type":"result","is_error":false}'],
    ["the envelope result is blank", envelope("   ")],
    ["stdout is not JSON at all", "plain chatter, no envelope"],
    ["stdout is empty", ""],
  ])("leaves the noop with no reason when %s", async (_label, stdout) => {
    const outcome = await runWith('{"status":"noop"}', stdout);

    expect(outcome).toEqual({ status: "noop" });
    expect("reason" in outcome).toBe(false);
  });
});

describe("noop reason precedence: only noop consults the envelope", () => {
  it("returns a done outcome exactly as parsed", async () => {
    const outcome = await runWith(
      JSON.stringify({ status: "done", summary: "did the thing", type: "fix" }),
      envelope("envelope text that must not appear"),
    );

    expect(outcome).toEqual({ status: "done", summary: "did the thing", type: "fix" });
  });

  it("does not put the envelope text into a done outcome with an empty summary", async () => {
    const outcome = await runWith(
      '{"status":"done","summary":""}',
      envelope("envelope text that must not appear"),
    );

    expect(outcome).toEqual({ status: "done", summary: "" });
  });

  it("returns a blocked outcome exactly as parsed", async () => {
    const outcome = await runWith(
      '{"status":"blocked","questions":"which database?"}',
      envelope("envelope text that must not appear"),
    );

    expect(outcome).toEqual({ status: "blocked", questions: "which database?" });
  });

  it("returns a failed outcome exactly as parsed", async () => {
    const outcome = await runWith(
      '{"status":"failed","error":"the build broke"}',
      envelope("envelope text that must not appear"),
    );

    expect(outcome).toEqual({ status: "failed", error: "the build broke" });
  });
});

describe("noop reason precedence: the missing-document path is unchanged", () => {
  it("still describes a silent run when no result document was written", async () => {
    const outcome = await runWith(undefined, envelope("nothing needed doing here"));

    expect(outcome).toEqual({ status: "noop", reason: "nothing needed doing here" });
  });

  it("still reports a reason for a silent run whose envelope is unreadable", async () => {
    const outcome = await runWith(undefined, "");

    expect(outcome.status).toBe("noop");
    // describeSilentRun always produces something, unlike spokenReason.
    expect(outcome.status === "noop" && (outcome.reason ?? "").length).toBeGreaterThan(0);
  });

  it("still routes a non-zero exit with no document to failed", async () => {
    const outcome = await runWith(undefined, envelope("it went wrong"), 1);

    expect(outcome.status).toBe("failed");
  });
});
