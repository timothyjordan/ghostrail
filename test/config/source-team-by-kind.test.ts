import { describe, expect, it } from "vitest";
import { SOURCE_KINDS, parseConfig } from "../../src/config/index.js";

/**
 * `[source].team` is a Linear-specific concept: it is the Linear team key.
 * Other source kinds scope differently (GitHub Issues uses owner/repo), so the
 * field is only REQUIRED when `kind = "linear"`. For every other kind it is
 * optional and normalizes to the empty string when absent.
 *
 * These tests drive that rule from the spec: build an otherwise-valid config
 * (structure mirrored from the shipped `ghostrail.toml` and
 * `templates/<name>/ghostrail.toml`) and vary only `kind` and the presence/value of
 * `team`.
 */

interface SourceOpts {
  /** The `[source].kind` value to emit. Defaults to "linear". */
  kind?: string;
  /** Team value to emit. Ignored when `omitTeam` is true. Defaults to "TJ". */
  team?: string;
  /** When true, no `team = ...` line is emitted at all. */
  omitTeam?: boolean;
  /** When set, emit `project = <value>`; when omitted, no project line. */
  project?: string;
  /** Eligible state. Defaults to "Todo". */
  state?: string;
  /** Eligible label: a bare string or an array of strings. Defaults to "factory". */
  label?: string | string[];
  /** When set, emit `assignee = <value>` inside eligible; when omitted, none. */
  assignee?: string;
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

/**
 * Build a full, otherwise-valid ghostrail TOML whose `[source]` table is
 * controlled by `opts`. Everything outside `[source]` is a fixed valid
 * baseline, so any parse failure is attributable to the fields under test.
 */
function buildToml(opts: SourceOpts = {}): string {
  const lines: string[] = [];

  lines.push("[factory]");
  lines.push('name = "test-factory"');
  lines.push('base_branch = "main"');
  lines.push("");

  lines.push("[source]");
  lines.push(`kind = ${tomlString(opts.kind ?? "linear")}`);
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
  lines.push('prompt = "prompts/resolve-issue.md"');
  lines.push("");

  lines.push("[backend]");
  lines.push('kind = "local-worktree"');
  lines.push("");

  lines.push("[output]");
  lines.push("open_pr = true");
  lines.push("auto_merge = false");

  return lines.join("\n");
}

/** Every source kind that is not Linear, derived from the schema's own list. */
const NON_LINEAR_KINDS = SOURCE_KINDS.filter((kind) => kind !== "linear");

describe("[source].team is required only for kind = linear", () => {
  it("fails at source.team when kind is linear and team is omitted", () => {
    const result = parseConfig(buildToml({ kind: "linear", omitTeam: true }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "source.team")).toBe(true);
  });

  it("fails at source.team when kind is linear and team is an empty string", () => {
    const result = parseConfig(buildToml({ kind: "linear", team: "" }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.path === "source.team")).toBe(true);
  });

  it("parses when kind is linear and team is a non-empty string", () => {
    const result = parseConfig(buildToml({ kind: "linear", team: "TJ" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.kind).toBe("linear");
    expect(result.value.source.team).toBe("TJ");
  });
});

describe("[source].team is optional for non-linear kinds", () => {
  it('github-issues with no team parses and yields team === ""', () => {
    const result = parseConfig(buildToml({ kind: "github-issues", omitTeam: true }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.kind).toBe("github-issues");
    expect(result.value.source.team).toBe("");
  });

  it('beads with no team parses and yields team === ""', () => {
    const result = parseConfig(buildToml({ kind: "beads", omitTeam: true }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.kind).toBe("beads");
    expect(result.value.source.team).toBe("");
  });

  it.each(NON_LINEAR_KINDS)('%s with no team parses with team === ""', (kind) => {
    const result = parseConfig(buildToml({ kind, omitTeam: true }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.team).toBe("");
  });

  it.each(NON_LINEAR_KINDS)("%s keeps a team that is supplied", (kind) => {
    const result = parseConfig(buildToml({ kind, team: "ACME" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.team).toBe("ACME");
  });

  it.each(NON_LINEAR_KINDS)("%s produces no source.team error when team is omitted", (kind) => {
    const result = parseConfig(buildToml({ kind, omitTeam: true }));
    if (result.ok) return;
    expect(result.errors.filter((e) => e.path === "source.team")).toEqual([]);
  });
});

describe("[source] other fields are unaffected by kind", () => {
  it.each(SOURCE_KINDS)("%s carries project and eligible through unchanged", (kind) => {
    const result = parseConfig(
      buildToml({
        kind,
        team: "TJ",
        project: "Ghostrail Core",
        state: "In Progress",
        label: ["factory", "bug"],
        assignee: "someone@example.com",
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.project).toBe("Ghostrail Core");
    expect(result.value.source.eligible.state).toBe("In Progress");
    expect(result.value.source.eligible.labels).toEqual(["factory", "bug"]);
    expect(result.value.source.eligible.assignee).toBe("someone@example.com");
  });

  it.each(NON_LINEAR_KINDS)("%s parses project and eligible even with team omitted", (kind) => {
    const result = parseConfig(
      buildToml({
        kind,
        omitTeam: true,
        project: "Ghostrail Core",
        state: "Todo",
        label: "factory",
        assignee: "unassigned",
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.team).toBe("");
    expect(result.value.source.project).toBe("Ghostrail Core");
    expect(result.value.source.eligible.state).toBe("Todo");
    expect(result.value.source.eligible.labels).toEqual(["factory"]);
    expect(result.value.source.eligible.assignee).toBe("unassigned");
  });
});
