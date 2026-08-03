import { describe, expect, it } from "vitest";
import { deepMerge, parseMergedConfig } from "../../src/config/index.js";
import { artifactFileName, resolveGlobalDir } from "../../src/global/index.js";
import { ghOpenPrArgs } from "../../src/publish/index.js";

const REPO = `
[factory]
name="f"
[source]
kind="linear"
project="TJ"
eligible={state="Todo",label="x",unassigned=true}
[agent]
kind="claude-code"
prompt="p.md"
`;

describe("deepMerge", () => {
  it("merges top-level keys from both objects, override wins on collision", () => {
    expect(deepMerge({ a: 1, b: 2 }, { b: 3, c: 4 })).toEqual({
      a: 1,
      b: 3,
      c: 4,
    });
  });

  it("merges nested plain objects recursively", () => {
    expect(deepMerge({ x: { p: 1, q: 2 } }, { x: { q: 9, r: 3 } })).toEqual({
      x: { p: 1, q: 9, r: 3 },
    });
  });

  it("replaces arrays rather than merging them", () => {
    expect(deepMerge({ a: [1, 2] }, { a: [3] })).toEqual({ a: [3] });
  });

  it("lets a scalar override replace a table", () => {
    expect(deepMerge({ a: { p: 1 } }, { a: 5 })).toEqual({ a: 5 });
  });

  it("lets a table override replace a scalar", () => {
    expect(deepMerge({ a: 5 }, { a: { p: 1 } })).toEqual({ a: { p: 1 } });
  });

  it("returns a new object without mutating frozen inputs", () => {
    const base: Record<string, unknown> = Object.freeze({ a: 1, b: 2 });
    const override: Record<string, unknown> = Object.freeze({ b: 3, c: 4 });

    let result: Record<string, unknown> = {};
    expect(() => {
      result = deepMerge(base, override);
    }).not.toThrow();

    expect(result).toEqual({ a: 1, b: 3, c: 4 });
    expect(result).not.toBe(base);
    expect(result).not.toBe(override);
    expect(base).toEqual({ a: 1, b: 2 });
    expect(override).toEqual({ b: 3, c: 4 });
  });
});

describe("parseMergedConfig", () => {
  it("accepts a full minimal valid repo config", () => {
    const result = parseMergedConfig(REPO);
    expect(result.ok).toBe(true);
  });

  it("fills a repo-omitted value from global settings", () => {
    const globalToml = `[backend]\nkind = "container"\n`;
    const result = parseMergedConfig(REPO, globalToml);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.backend.kind).toBe("container");
    }
  });

  it("lets the repo override a value from global settings", () => {
    const globalToml = `[backend]\nkind="container"\n`;
    const repoToml = `${REPO}\n[backend]\nkind="local-worktree"\n`;
    const result = parseMergedConfig(repoToml, globalToml);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.backend.kind).toBe("local-worktree");
    }
  });

  it("rejects invalid TOML in global settings with a root error mentioning global settings", () => {
    const invalidGlobal = `[backend\nkind = "container"`;
    const result = parseMergedConfig(REPO, invalidGlobal);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const rootError = result.errors.find((e) => e.path === "");
      expect(rootError).toBeDefined();
      expect(rootError?.message).toContain("global settings");
    }
  });
});

describe("artifactFileName", () => {
  it("appends .md when the name lacks the extension", () => {
    expect(artifactFileName("voice")).toBe("voice.md");
  });

  it("leaves a name that already ends with .md unchanged", () => {
    expect(artifactFileName("voice.md")).toBe("voice.md");
  });
});

describe("resolveGlobalDir", () => {
  it("returns GHOSTRAIL_HOME when it is a non-empty string", () => {
    expect(resolveGlobalDir({ GHOSTRAIL_HOME: "/custom" }, "/home/u")).toBe("/custom");
  });

  it("falls back to XDG_CONFIG_HOME/ghostrail", () => {
    expect(resolveGlobalDir({ XDG_CONFIG_HOME: "/x/cfg" }, "/home/u")).toBe("/x/cfg/ghostrail");
  });

  it("falls back to homedir/.config/ghostrail", () => {
    expect(resolveGlobalDir({}, "/home/u")).toBe("/home/u/.config/ghostrail");
  });
});

describe("ghOpenPrArgs", () => {
  it("includes --draft before labels when draft is true", () => {
    expect(
      ghOpenPrArgs({
        baseBranch: "main",
        headBranch: "b",
        title: "t",
        body: "x",
        labels: ["ghostrail"],
        draft: true,
      }),
    ).toEqual([
      "pr",
      "create",
      "--base",
      "main",
      "--head",
      "b",
      "--title",
      "t",
      "--body",
      "x",
      "--draft",
      "--label",
      "ghostrail",
    ]);
  });

  it("omits --draft when draft is false", () => {
    const args = ghOpenPrArgs({
      baseBranch: "main",
      headBranch: "b",
      title: "t",
      body: "x",
      labels: ["ghostrail"],
      draft: false,
    });
    expect(args).not.toContain("--draft");
    expect(args).toEqual([
      "pr",
      "create",
      "--base",
      "main",
      "--head",
      "b",
      "--title",
      "t",
      "--body",
      "x",
      "--label",
      "ghostrail",
    ]);
  });

  it("omits --draft when draft is not provided", () => {
    const args = ghOpenPrArgs({
      baseBranch: "main",
      headBranch: "b",
      title: "t",
      body: "x",
      labels: ["ghostrail"],
    });
    expect(args).not.toContain("--draft");
    expect(args).toEqual([
      "pr",
      "create",
      "--base",
      "main",
      "--head",
      "b",
      "--title",
      "t",
      "--body",
      "x",
      "--label",
      "ghostrail",
    ]);
  });
});
