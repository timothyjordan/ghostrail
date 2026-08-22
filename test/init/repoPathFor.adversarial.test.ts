import { describe, expect, it } from "vitest";
import { repoPathFor } from "../../src/init/drift.js";
import type { PromptPaths } from "../../src/init/drift.js";

/**
 * Oracle: specs/template-update.spec.md, "Pairing a template file with the
 * repo's copy", plus the `repoPathFor` doc comment.
 *
 * The point is pairing BY ROLE, not by path. testbotpro moved its prompts to
 * `ghostrail/prompts/`, and a path-based comparison then reported every real
 * prompt as missing and named three files that do not exist.
 */

const TEMPLATE: PromptPaths = {
  agent: "prompts/resolve-issue.md",
  respond: "prompts/respond.md",
  triage: "prompts/triage.md",
};

const RELOCATED: PromptPaths = {
  agent: "ghostrail/prompts/resolve-issue.md",
  respond: "ghostrail/prompts/respond.md",
  triage: "ghostrail/prompts/triage.md",
};

describe("repoPathFor: a relocated prompt is found by its role", () => {
  it("maps the template's agent prompt to whatever path the repo names for the agent role", () => {
    expect(repoPathFor("prompts/resolve-issue.md", TEMPLATE, RELOCATED)).toBe(
      "ghostrail/prompts/resolve-issue.md",
    );
  });

  it("maps the template's respond prompt to the repo's respond path", () => {
    expect(repoPathFor("prompts/respond.md", TEMPLATE, RELOCATED)).toBe(
      "ghostrail/prompts/respond.md",
    );
  });

  it("maps the template's triage prompt to the repo's triage path", () => {
    expect(repoPathFor("prompts/triage.md", TEMPLATE, RELOCATED)).toBe(
      "ghostrail/prompts/triage.md",
    );
  });

  it("follows the role even when the repo renamed the file entirely", () => {
    const renamed: PromptPaths = { agent: "docs/agents/our-worker-instructions.markdown" };

    expect(repoPathFor("prompts/resolve-issue.md", TEMPLATE, renamed)).toBe(
      "docs/agents/our-worker-instructions.markdown",
    );
  });

  it("does not confuse one role's path with another's", () => {
    const swapped: PromptPaths = {
      agent: "ghostrail/prompts/respond.md",
      respond: "ghostrail/prompts/resolve-issue.md",
    };

    expect(repoPathFor("prompts/resolve-issue.md", TEMPLATE, swapped)).toBe(
      "ghostrail/prompts/respond.md",
    );
    expect(repoPathFor("prompts/respond.md", TEMPLATE, swapped)).toBe(
      "ghostrail/prompts/resolve-issue.md",
    );
  });

  it("returns the repo's path unchanged when both configs happen to agree", () => {
    expect(repoPathFor("prompts/resolve-issue.md", TEMPLATE, TEMPLATE)).toBe(
      "prompts/resolve-issue.md",
    );
  });
});

describe("repoPathFor: anything that is not a template prompt keeps its own path", () => {
  it("compares ghostrail.toml at the same relative path", () => {
    expect(repoPathFor("ghostrail.toml", TEMPLATE, RELOCATED)).toBe("ghostrail.toml");
  });

  it("keeps the path of a file that merely lives beside the prompts", () => {
    expect(repoPathFor("prompts/README.md", TEMPLATE, RELOCATED)).toBe("prompts/README.md");
  });

  it("keeps the path of a nested non-prompt file", () => {
    expect(repoPathFor(".github/workflows/ghostrail.yml", TEMPLATE, RELOCATED)).toBe(
      ".github/workflows/ghostrail.yml",
    );
  });

  it("does not treat a path just because the REPO names it as a prompt", () => {
    // `ghostrail/prompts/resolve-issue.md` is the repo's file, not a template
    // file; the lookup runs against the template's config.
    expect(repoPathFor("ghostrail/prompts/resolve-issue.md", TEMPLATE, RELOCATED)).toBe(
      "ghostrail/prompts/resolve-issue.md",
    );
  });
});

describe("repoPathFor: a stage the repo never enabled", () => {
  it("returns undefined for a role the repo's config does not configure at all", () => {
    const noTriage: PromptPaths = { agent: RELOCATED.agent, respond: RELOCATED.respond };

    expect(repoPathFor("prompts/triage.md", TEMPLATE, noTriage)).toBeUndefined();
  });

  it("does not fall back to the template's path for an unconfigured role", () => {
    // Falling back is what produced "prompts/triage.md missing" for files that
    // do not exist and were never meant to.
    const noTriage: PromptPaths = { agent: RELOCATED.agent };

    expect(repoPathFor("prompts/triage.md", TEMPLATE, noTriage)).not.toBe("prompts/triage.md");
    expect(repoPathFor("prompts/respond.md", TEMPLATE, noTriage)).not.toBe("prompts/respond.md");
  });

  it("returns undefined for every prompt when the repo config is empty", () => {
    expect(repoPathFor("prompts/resolve-issue.md", TEMPLATE, {})).toBeUndefined();
    expect(repoPathFor("prompts/respond.md", TEMPLATE, {})).toBeUndefined();
    expect(repoPathFor("prompts/triage.md", TEMPLATE, {})).toBeUndefined();
  });

  it("still pairs non-prompt files by path when the repo config is empty", () => {
    expect(repoPathFor("ghostrail.toml", TEMPLATE, {})).toBe("ghostrail.toml");
  });

  it("leaves the other roles alone when only one is unconfigured", () => {
    const agentOnly: PromptPaths = { agent: RELOCATED.agent };

    expect(repoPathFor("prompts/resolve-issue.md", TEMPLATE, agentOnly)).toBe(RELOCATED.agent);
    expect(repoPathFor("prompts/respond.md", TEMPLATE, agentOnly)).toBeUndefined();
  });
});

describe("repoPathFor: an empty template config", () => {
  it("treats every file as a plain path when the template names no prompts", () => {
    expect(repoPathFor("prompts/resolve-issue.md", {}, RELOCATED)).toBe("prompts/resolve-issue.md");
    expect(repoPathFor("ghostrail.toml", {}, RELOCATED)).toBe("ghostrail.toml");
  });

  it("treats every file as a plain path when both configs are empty", () => {
    expect(repoPathFor("prompts/resolve-issue.md", {}, {})).toBe("prompts/resolve-issue.md");
  });
});

describe("repoPathFor: purity", () => {
  it("is deterministic and does not mutate either config", () => {
    const template: PromptPaths = { ...TEMPLATE };
    const repo: PromptPaths = { agent: RELOCATED.agent };

    const first = repoPathFor("prompts/resolve-issue.md", template, repo);
    const second = repoPathFor("prompts/resolve-issue.md", template, repo);

    expect(second).toBe(first);
    expect(template).toEqual(TEMPLATE);
    expect(repo).toEqual({ agent: RELOCATED.agent });
  });
});

// The spec does not settle these.
//
// 1. Two roles pointing at the same template file: which role's repo path wins?
//    The spec assumes one file per role and never says.
// The spec now pins the role order: agent, then respond, then triage.
it("resolves a file registered to two roles through the earlier role", () => {
  const shared = "prompts/shared.md";
  expect(
    repoPathFor(shared, { agent: shared, triage: shared }, { agent: "a.md", triage: "t.md" }),
  ).toBe("a.md");
});

// 2. Path shape. The spec says "the same relative path" but never says whether
//    `./prompts/resolve-issue.md`, `prompts//resolve-issue.md`, or a
//    backslash-separated path are normalized before the lookup.
// The spec now pins this: exact string comparison, no path normalization.
it("does not match a differently-spelled but equivalent path", () => {
  const spelled = "./prompts/resolve-issue.md";
  expect(repoPathFor(spelled, { agent: "prompts/resolve-issue.md" }, { agent: "repo.md" })).toBe(
    spelled,
  );
});

// 3. An empty `templateRel`, or a config that names a role with an empty string:
//    both are degenerate inputs the spec does not describe.
// The spec now pins this: degenerate strings are not special-cased, they flow
// through the same comparison as any other value.
it("does not special-case empty strings", () => {
  expect(repoPathFor("", {}, {})).toBe("");
  expect(repoPathFor("", { agent: "" }, { agent: "repo.md" })).toBe("repo.md");
});
