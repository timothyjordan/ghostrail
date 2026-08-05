import { describe, expect, it } from "vitest";
import { parseAgentResult } from "../../src/agent/result.js";
import type { AgentOutcome } from "../../src/loop/ports.js";

describe("parseAgentResult conventional-commit type", () => {
  it("done without a type omits the type key", () => {
    const outcome = parseAgentResult('{"status":"done","summary":"s"}');
    expect(outcome).toEqual<AgentOutcome>({ status: "done", summary: "s" });
    expect(outcome).not.toHaveProperty("type");
  });

  it("done with a valid type carries it through", () => {
    const outcome = parseAgentResult('{"status":"done","summary":"s","type":"feat"}');
    expect(outcome).toEqual<AgentOutcome>({ status: "done", summary: "s", type: "feat" });
  });

  it("normalizes a type by trimming and lowercasing", () => {
    const outcome = parseAgentResult('{"status":"done","summary":"s","type":" Fix "}');
    expect(outcome).toEqual<AgentOutcome>({ status: "done", summary: "s", type: "fix" });
  });

  describe("malformed type is ignored, yielding done with no type key", () => {
    const cases: Array<[string, string]> = [
      ["bang suffix (feat!)", '{"status":"done","summary":"s","type":"feat!"}'],
      ["contains a space (foo bar)", '{"status":"done","summary":"s","type":"foo bar"}'],
      ["contains a digit (a1)", '{"status":"done","summary":"s","type":"a1"}'],
      ["empty string", '{"status":"done","summary":"s","type":""}'],
      ["whitespace-only string", '{"status":"done","summary":"s","type":"   "}'],
      ["number", '{"status":"done","summary":"s","type":42}'],
      ["array", '{"status":"done","summary":"s","type":["feat"]}'],
      ["null", '{"status":"done","summary":"s","type":null}'],
      ["object", '{"status":"done","summary":"s","type":{"x":1}}'],
    ];

    for (const [label, raw] of cases) {
      it(label, () => {
        const outcome = parseAgentResult(raw);
        expect(outcome).toEqual<AgentOutcome>({ status: "done", summary: "s" });
        expect(outcome).not.toHaveProperty("type");
      });
    }
  });

  it("regression: noop needs nothing", () => {
    expect(parseAgentResult('{"status":"noop"}')).toEqual<AgentOutcome>({ status: "noop" });
  });

  it("regression: blocked missing questions becomes a failed outcome", () => {
    const outcome = parseAgentResult('{"status":"blocked"}');
    expect(outcome.status).toBe("failed");
  });
});
