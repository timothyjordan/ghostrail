import { describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config/index.js";

/**
 * Options for {@link buildToml}. Each field toggles or sets one line of the
 * `[source]` table so a test can include/exclude `team`, `project`, and
 * `assignee` independently. The rest of the config is a fixed, valid baseline
 * modeled on the shipped `ghostrail.toml` / `templates/<name>/ghostrail.toml`.
 */
interface SourceOpts {
  /** Team value to emit. Ignored when `omitTeam` is true. Defaults to "TJ". */
  team?: string;
  /** When true, no `team = ...` line is emitted at all. */
  omitTeam?: boolean;
  /** When set, emit `project = <value>`; when omitted, no project line. */
  project?: string;
  /** When set, emit `assignee = <value>` inside eligible; when omitted, none. */
  assignee?: string;
  /** Eligible label: a bare string or an array of strings. Defaults to "factory". */
  label?: string | string[];
  /** Eligible state. Defaults to "Todo". */
  state?: string;
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

/**
 * Build a full, otherwise-valid ghostrail TOML whose `[source]` table is
 * controlled by `opts`. The structure (factory/source/agent/backend/output)
 * mirrors the shipped example configs so only the fields under test vary.
 */
function buildToml(opts: SourceOpts = {}): string {
  const lines: string[] = [];

  lines.push("[factory]");
  lines.push('name = "test-factory"');
  lines.push('base_branch = "main"');
  lines.push("");

  lines.push("[source]");
  lines.push('kind = "linear"');
  if (!opts.omitTeam) {
    lines.push(`team = ${tomlString(opts.team ?? "TJ")}`);
  }
  if (opts.project !== undefined) {
    lines.push(`project = ${tomlString(opts.project)}`);
  }

  const eligibleParts: string[] = [];
  eligibleParts.push(`state = ${tomlString(opts.state ?? "Todo")}`);
  const label = opts.label ?? "factory";
  if (Array.isArray(label)) {
    eligibleParts.push(`label = [${label.map(tomlString).join(", ")}]`);
  } else {
    eligibleParts.push(`label = ${tomlString(label)}`);
  }
  if (opts.assignee !== undefined) {
    eligibleParts.push(`assignee = ${tomlString(opts.assignee)}`);
  }
  lines.push(`eligible = { ${eligibleParts.join(", ")} }`);
  lines.push("");

  lines.push("[agent]");
  lines.push('kind = "claude-code"');
  lines.push('prompt = "prompts/fix-bug.md"');
  lines.push("");

  lines.push("[backend]");
  lines.push('kind = "local-worktree"');
  lines.push("");

  lines.push("[output]");
  lines.push("open_pr = true");
  lines.push("auto_merge = false");

  return lines.join("\n");
}

describe("[source] team is required", () => {
  it("fails with an error at source.team when team is omitted", () => {
    const result = parseConfig(buildToml({ omitTeam: true }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "source.team")).toBe(true);
  });

  it("fails with an error at source.team when team is an empty string", () => {
    const result = parseConfig(buildToml({ team: "" }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "source.team")).toBe(true);
  });

  it("parses when team is a non-empty string", () => {
    const result = parseConfig(buildToml({ team: "TJ" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.team).toBe("TJ");
  });
});

describe("[source] project is optional", () => {
  it("is undefined when omitted", () => {
    const result = parseConfig(buildToml({}));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.project).toBeUndefined();
  });

  it("equals the set value when present", () => {
    const result = parseConfig(buildToml({ project: "Ghostrail Core" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.project).toBe("Ghostrail Core");
  });
});

describe("[source] eligible.assignee is optional with no default", () => {
  it("is undefined when omitted", () => {
    const result = parseConfig(buildToml({}));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.eligible.assignee).toBeUndefined();
  });

  it.each(["unassigned", "me", "someone@example.com"])(
    "equals the exact string %j when set",
    (assignee) => {
      const result = parseConfig(buildToml({ assignee }));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.source.eligible.assignee).toBe(assignee);
    },
  );
});

describe("[source] eligible.label normalizes to labels", () => {
  it("a single string becomes a one-element array", () => {
    const result = parseConfig(buildToml({ label: "factory" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.eligible.labels).toEqual(["factory"]);
  });

  it("an array stays an array", () => {
    const result = parseConfig(buildToml({ label: ["factory", "bug"] }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.eligible.labels).toEqual(["factory", "bug"]);
  });
});

describe("[source] eligible.state parses through", () => {
  it("carries the state string", () => {
    const result = parseConfig(buildToml({ state: "In Progress" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.eligible.state).toBe("In Progress");
  });
});

describe("[source] full round-trip", () => {
  it("preserves team, project, state, labels, and assignee", () => {
    const result = parseConfig(
      buildToml({
        team: "TJ",
        project: "Ghostrail Core",
        state: "Todo",
        label: ["factory", "bug"],
        assignee: "someone@example.com",
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.team).toBe("TJ");
    expect(result.value.source.project).toBe("Ghostrail Core");
    expect(result.value.source.eligible.state).toBe("Todo");
    expect(result.value.source.eligible.labels).toEqual(["factory", "bug"]);
    expect(result.value.source.eligible.assignee).toBe("someone@example.com");
  });
});
