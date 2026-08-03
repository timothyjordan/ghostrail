import { describe, expect, it } from "vitest";
import { buildClaudeArgs, parseAgentResult, renderPrompt } from "../../src/agent/index.js";
import type { WorkItem } from "../../src/loop/index.js";

describe("renderPrompt", () => {
  it("replaces id, title, and url placeholders", () => {
    const item: WorkItem = { id: "TJ-1", title: "Bug", url: "http://x" };
    expect(renderPrompt("Fix {{id}}: {{title}} ({{url}})", item)).toBe("Fix TJ-1: Bug (http://x)");
  });

  it("renders a missing url as an empty string", () => {
    const item: WorkItem = { id: "a", title: "b" };
    expect(renderPrompt("{{url}}", item)).toBe("");
  });

  it("replaces every occurrence of the same placeholder", () => {
    const item: WorkItem = { id: "X", title: "t" };
    expect(renderPrompt("{{id}}-{{id}}-{{id}}", item)).toBe("X-X-X");
  });

  it("replaces multiple different placeholders each appearing multiple times", () => {
    const item: WorkItem = { id: "1", title: "T", url: "u" };
    expect(renderPrompt("{{id}}{{title}}{{url}}{{id}}{{title}}{{url}}", item)).toBe("1Tu1Tu");
  });

  it("leaves an unknown placeholder untouched", () => {
    const item: WorkItem = { id: "a", title: "b" };
    expect(renderPrompt("{{nope}}", item)).toBe("{{nope}}");
  });

  it("leaves unknown placeholders untouched while replacing known ones", () => {
    const item: WorkItem = { id: "a", title: "b", url: "c" };
    expect(renderPrompt("{{id}} {{foo}} {{title}} {{bar}} {{url}}", item)).toBe(
      "a {{foo}} b {{bar}} c",
    );
  });

  it("returns a template with no placeholders unchanged", () => {
    const item: WorkItem = { id: "a", title: "b" };
    expect(renderPrompt("plain text, no vars", item)).toBe("plain text, no vars");
  });

  it("substitutes empty values for id and title when they are empty strings", () => {
    const item: WorkItem = { id: "", title: "" };
    expect(renderPrompt("[{{id}}][{{title}}][{{url}}]", item)).toBe("[][][]");
  });
});

describe("parseAgentResult", () => {
  it("returns a failed outcome for invalid JSON", () => {
    const result = parseAgentResult("not json at all {");
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(typeof result.error).toBe("string");
      expect(result.error.length).toBeGreaterThan(0);
    }
  });

  it("returns a failed outcome for empty string input", () => {
    const result = parseAgentResult("");
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.error.length).toBeGreaterThan(0);
    }
  });

  it("returns failed for a JSON array", () => {
    const result = parseAgentResult("[1,2,3]");
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.error.length).toBeGreaterThan(0);
    }
  });

  it("returns failed for a JSON number", () => {
    const result = parseAgentResult("42");
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.error.length).toBeGreaterThan(0);
    }
  });

  it("returns failed for JSON null", () => {
    const result = parseAgentResult("null");
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.error.length).toBeGreaterThan(0);
    }
  });

  it("returns failed for a JSON string", () => {
    const result = parseAgentResult('"just a string"');
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.error.length).toBeGreaterThan(0);
    }
  });

  it("returns failed for a JSON boolean", () => {
    const result = parseAgentResult("true");
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.error.length).toBeGreaterThan(0);
    }
  });

  it("parses a done outcome with a summary", () => {
    expect(parseAgentResult('{"status":"done","summary":"x"}')).toEqual({
      status: "done",
      summary: "x",
    });
  });

  it("coerces a missing summary on done to an empty string", () => {
    expect(parseAgentResult('{"status":"done"}')).toEqual({
      status: "done",
      summary: "",
    });
  });

  it("coerces an empty summary on done to an empty string", () => {
    expect(parseAgentResult('{"status":"done","summary":""}')).toEqual({
      status: "done",
      summary: "",
    });
  });

  it("coerces a non-string summary on done to an empty string", () => {
    expect(parseAgentResult('{"status":"done","summary":123}')).toEqual({
      status: "done",
      summary: "",
    });
  });

  it("parses a noop outcome", () => {
    expect(parseAgentResult('{"status":"noop"}')).toEqual({ status: "noop" });
  });

  it("parses a blocked outcome with questions", () => {
    expect(parseAgentResult('{"status":"blocked","questions":"q"}')).toEqual({
      status: "blocked",
      questions: "q",
    });
  });

  it("returns failed when blocked has missing questions", () => {
    const result = parseAgentResult('{"status":"blocked"}');
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.error.length).toBeGreaterThan(0);
    }
  });

  it("returns failed when blocked has empty questions", () => {
    const result = parseAgentResult('{"status":"blocked","questions":""}');
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.error.length).toBeGreaterThan(0);
    }
  });

  it("returns failed when blocked has non-string questions", () => {
    const result = parseAgentResult('{"status":"blocked","questions":42}');
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.error.length).toBeGreaterThan(0);
    }
  });

  it("parses a failed outcome with an error", () => {
    expect(parseAgentResult('{"status":"failed","error":"e"}')).toEqual({
      status: "failed",
      error: "e",
    });
  });

  it("returns failed with a fallback message when failed has missing error", () => {
    const result = parseAgentResult('{"status":"failed"}');
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.error.length).toBeGreaterThan(0);
    }
  });

  it("returns failed with a fallback message when failed has empty error", () => {
    const result = parseAgentResult('{"status":"failed","error":""}');
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.error.length).toBeGreaterThan(0);
    }
  });

  it("returns failed with a fallback message when failed has non-string error", () => {
    const result = parseAgentResult('{"status":"failed","error":{"nested":true}}');
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.error.length).toBeGreaterThan(0);
    }
  });

  it("returns failed for an unknown status", () => {
    const result = parseAgentResult('{"status":"weird"}');
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.error.length).toBeGreaterThan(0);
    }
  });

  it("returns failed for an object with no status field", () => {
    const result = parseAgentResult('{"summary":"x"}');
    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.error.length).toBeGreaterThan(0);
    }
  });
});

describe("buildClaudeArgs", () => {
  it("produces defaults with an empty allowedTools list", () => {
    expect(buildClaudeArgs({ prompt: "do it", allowedTools: [], addDir: "." })).toEqual([
      "-p",
      "do it",
      "--output-format",
      "json",
      "--permission-mode",
      "acceptEdits",
      "--add-dir",
      ".",
    ]);
  });

  it("joins allowedTools with commas", () => {
    expect(
      buildClaudeArgs({
        prompt: "p",
        allowedTools: ["Read", "Edit", "Bash"],
        addDir: "/repo",
      }),
    ).toEqual([
      "-p",
      "p",
      "--output-format",
      "json",
      "--permission-mode",
      "acceptEdits",
      "--add-dir",
      "/repo",
      "--allowedTools",
      "Read,Edit,Bash",
    ]);
  });

  it("omits the allowedTools flag entirely when the list is empty", () => {
    const args = buildClaudeArgs({ prompt: "p", allowedTools: [], addDir: "." });
    expect(args).not.toContain("--allowedTools");
  });

  it("adds a single allowedTool without a trailing comma", () => {
    expect(buildClaudeArgs({ prompt: "p", allowedTools: ["Read"], addDir: "." })).toEqual([
      "-p",
      "p",
      "--output-format",
      "json",
      "--permission-mode",
      "acceptEdits",
      "--add-dir",
      ".",
      "--allowedTools",
      "Read",
    ]);
  });

  it("adds the max-budget flag stringifying the number", () => {
    expect(
      buildClaudeArgs({
        prompt: "p",
        allowedTools: [],
        addDir: ".",
        maxBudgetUsd: 3,
      }),
    ).toEqual([
      "-p",
      "p",
      "--output-format",
      "json",
      "--permission-mode",
      "acceptEdits",
      "--add-dir",
      ".",
      "--max-budget-usd",
      "3",
    ]);
  });

  it("includes max-budget when it is zero", () => {
    const args = buildClaudeArgs({
      prompt: "p",
      allowedTools: [],
      addDir: ".",
      maxBudgetUsd: 0,
    });
    expect(args).toContain("--max-budget-usd");
    const idx = args.indexOf("--max-budget-usd");
    expect(args[idx + 1]).toBe("0");
  });

  it("adds the model flag", () => {
    expect(
      buildClaudeArgs({
        prompt: "p",
        allowedTools: [],
        addDir: ".",
        model: "sonnet",
      }),
    ).toEqual([
      "-p",
      "p",
      "--output-format",
      "json",
      "--permission-mode",
      "acceptEdits",
      "--add-dir",
      ".",
      "--model",
      "sonnet",
    ]);
  });

  it("assembles the full option set in the exact order: add-dir, allowedTools, max-budget, model", () => {
    expect(
      buildClaudeArgs({
        prompt: "do it",
        allowedTools: ["Read", "Edit"],
        addDir: "/work",
        outputFormat: "stream-json",
        permissionMode: "bypassPermissions",
        maxBudgetUsd: 5,
        model: "opus",
      }),
    ).toEqual([
      "-p",
      "do it",
      "--output-format",
      "stream-json",
      "--permission-mode",
      "bypassPermissions",
      "--add-dir",
      "/work",
      "--allowedTools",
      "Read,Edit",
      "--max-budget-usd",
      "5",
      "--model",
      "opus",
    ]);
  });

  it("uses override outputFormat and permissionMode in place of defaults", () => {
    expect(
      buildClaudeArgs({
        prompt: "p",
        allowedTools: [],
        addDir: ".",
        outputFormat: "stream-json",
        permissionMode: "bypassPermissions",
      }),
    ).toEqual([
      "-p",
      "p",
      "--output-format",
      "stream-json",
      "--permission-mode",
      "bypassPermissions",
      "--add-dir",
      ".",
    ]);
  });

  it("honors the text output format override", () => {
    const args = buildClaudeArgs({
      prompt: "p",
      allowedTools: [],
      addDir: ".",
      outputFormat: "text",
    });
    const idx = args.indexOf("--output-format");
    expect(args[idx + 1]).toBe("text");
  });
});
