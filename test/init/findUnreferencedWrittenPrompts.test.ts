import { describe, expect, it } from "vitest";
import {
  type PromptPaths,
  findUnreferencedWrittenPrompts,
  formatUnreferencedPromptNotes,
  repoPathFor,
} from "../../src/init/drift.js";

const TEMPLATE_PROMPTS: PromptPaths = {
  agent: "prompts/resolve-issue.md",
  respond: "prompts/respond.md",
  triage: "prompts/triage.md",
};

const OPTIONAL_TEMPLATE_PROMPTS: PromptPaths = {
  release: "prompts/release.md",
};

describe("findUnreferencedWrittenPrompts", () => {
  it("returns an empty array when nothing was written", () => {
    const result = findUnreferencedWrittenPrompts(
      [],
      { "[agent].prompt": "prompts/resolve-issue.md" },
      TEMPLATE_PROMPTS,
    );
    expect(result).toEqual([]);
  });

  it("ignores ghostrail.toml including non-canonical path variants", () => {
    const result = findUnreferencedWrittenPrompts(
      ["ghostrail.toml", "./ghostrail.toml", "././ghostrail.toml", "prompts/../ghostrail.toml"],
      { "[agent].prompt": "prompts/resolve-issue.md" },
      TEMPLATE_PROMPTS,
    );
    expect(result).toEqual([]);
  });

  it("returns an empty array when every written prompt is referenced by the config", () => {
    const configPrompts = {
      "[agent].prompt": "prompts/resolve-issue.md",
      "[agent].retry_prompt": "prompts/retry.md",
      "[respond].prompt": "prompts/respond.md",
      "[triage].prompt": "prompts/triage.md",
      "[release].prompt": "prompts/release.md",
    };
    const written = [
      "prompts/resolve-issue.md",
      "prompts/retry.md",
      "prompts/respond.md",
      "prompts/triage.md",
      "prompts/release.md",
    ];
    expect(findUnreferencedWrittenPrompts(written, configPrompts, TEMPLATE_PROMPTS)).toEqual([]);
  });

  it("normalizes leading ./, repeated ././, duplicate slashes, internal /./, .., and backslashes", () => {
    const configPrompts = {
      "[agent].prompt": "././prompts/resolve-issue.md",
      "[respond].prompt": "prompts\\respond.md",
      "[triage].prompt": "prompts//triage.md",
      "[release].prompt": "prompts/./sub/../release.md",
    };
    const result = findUnreferencedWrittenPrompts(
      [
        "prompts/resolve-issue.md",
        "./prompts/respond.md",
        "prompts/triage.md",
        "prompts/release.md",
      ],
      configPrompts,
      TEMPLATE_PROMPTS,
    );
    expect(result).toEqual([]);
  });

  it("handles empty path strings without collapsing them to dot", () => {
    const result = findUnreferencedWrittenPrompts(
      [""],
      { "[agent].prompt": "prompts/resolve-issue.md" },
      TEMPLATE_PROMPTS,
    );
    expect(result).toEqual([{ writtenPath: "" }]);
  });

  it("identifies diverging keys for agent, respond, triage, and release roles via templatePrompts", () => {
    const templateWithRelease: PromptPaths = {
      ...TEMPLATE_PROMPTS,
      release: "prompts/release.md",
    };
    const configPrompts = {
      "[agent].prompt": "ghostrail/prompts/resolve-issue.md",
      "[respond].prompt": "ghostrail/prompts/respond.md",
      "[triage].prompt": "ghostrail/prompts/triage.md",
      "[release].prompt": "ghostrail/prompts/release.md",
    };

    const result = findUnreferencedWrittenPrompts(
      ["prompts/resolve-issue.md", "prompts/respond.md", "prompts/triage.md", "prompts/release.md"],
      configPrompts,
      templateWithRelease,
    );

    expect(result).toEqual([
      {
        writtenPath: "prompts/resolve-issue.md",
        divergingKey: "[agent].prompt",
        configuredPath: "ghostrail/prompts/resolve-issue.md",
      },
      {
        writtenPath: "prompts/respond.md",
        divergingKey: "[respond].prompt",
        configuredPath: "ghostrail/prompts/respond.md",
      },
      {
        writtenPath: "prompts/triage.md",
        divergingKey: "[triage].prompt",
        configuredPath: "ghostrail/prompts/triage.md",
      },
      {
        writtenPath: "prompts/release.md",
        divergingKey: "[release].prompt",
        configuredPath: "ghostrail/prompts/release.md",
      },
    ]);
  });

  it("suppresses opt-in optionalTemplatePrompts when the repo omits that role", () => {
    const configPrompts = {
      "[agent].prompt": "prompts/resolve-issue.md",
      "[respond].prompt": "prompts/respond.md",
      "[triage].prompt": "prompts/triage.md",
    };

    const result = findUnreferencedWrittenPrompts(
      ["prompts/release.md"],
      configPrompts,
      TEMPLATE_PROMPTS,
      OPTIONAL_TEMPLATE_PROMPTS,
    );

    expect(result).toEqual([]);
  });

  it("reports opt-in optionalTemplatePrompts when the repo configures that role to another path", () => {
    const configPrompts = {
      "[agent].prompt": "ghostrail/prompts/resolve-issue.md",
      "[release].prompt": "ghostrail/prompts/release.md",
    };

    const result = findUnreferencedWrittenPrompts(
      ["prompts/release.md"],
      configPrompts,
      TEMPLATE_PROMPTS,
      OPTIONAL_TEMPLATE_PROMPTS,
    );

    expect(result).toEqual([
      {
        writtenPath: "prompts/release.md",
        divergingKey: "[release].prompt",
        configuredPath: "ghostrail/prompts/release.md",
      },
    ]);
  });

  it("does not misattribute a matched-but-unconfigured role to an unrelated key sharing the same basename", () => {
    const configPrompts = {
      "[agent].prompt": "custom/triage.md",
    };

    const result = findUnreferencedWrittenPrompts(
      ["prompts/triage.md"],
      configPrompts,
      TEMPLATE_PROMPTS,
    );

    expect(result).toEqual([{ writtenPath: "prompts/triage.md" }]);
  });

  it("identifies diverging [release].prompt and [agent].retry_prompt via unique basename match when absent from templatePrompts", () => {
    const configPrompts = {
      "[agent].prompt": "ghostrail/prompts/resolve-issue.md",
      "[agent].retry_prompt": "ghostrail/prompts/retry.md",
      "[release].prompt": "ghostrail/prompts/release.md",
    };

    const result = findUnreferencedWrittenPrompts(
      ["prompts/release.md", "prompts/retry.md"],
      configPrompts,
      TEMPLATE_PROMPTS,
    );

    expect(result).toEqual([
      {
        writtenPath: "prompts/release.md",
        divergingKey: "[release].prompt",
        configuredPath: "ghostrail/prompts/release.md",
      },
      {
        writtenPath: "prompts/retry.md",
        divergingKey: "[agent].retry_prompt",
        configuredPath: "ghostrail/prompts/retry.md",
      },
    ]);
  });

  it("omits divergingKey when the config does not configure any matching role or filename", () => {
    const configPrompts = {
      "[agent].prompt": "ghostrail/prompts/resolve-issue.md",
    };

    const result = findUnreferencedWrittenPrompts(
      ["prompts/release.md"],
      configPrompts,
      TEMPLATE_PROMPTS,
    );

    expect(result).toEqual([{ writtenPath: "prompts/release.md" }]);
  });

  it("omits divergingKey when multiple config keys share the same basename", () => {
    const configPrompts = {
      "[agent].prompt": "dir-a/custom.md",
      "[respond].prompt": "dir-b/custom.md",
    };

    const result = findUnreferencedWrittenPrompts(["prompts/custom.md"], configPrompts, {});
    expect(result).toEqual([{ writtenPath: "prompts/custom.md" }]);
  });
});

describe("formatUnreferencedPromptNotes", () => {
  it("returns empty string when there are no unreferenced prompts", () => {
    expect(formatUnreferencedPromptNotes([])).toBe("");
  });

  it("formats notes both with and without diverging keys", () => {
    const formatted = formatUnreferencedPromptNotes([
      {
        writtenPath: "prompts/retry.md",
        divergingKey: "[agent].retry_prompt",
        configuredPath: "ghostrail/prompts/retry.md",
      },
      {
        writtenPath: "prompts/extra.md",
      },
    ]);

    expect(formatted).toContain("note: prompts/retry.md is not referenced by ghostrail.toml");
    expect(formatted).toContain("[agent].retry_prompt points at ghostrail/prompts/retry.md");
    expect(formatted).toContain("note: prompts/extra.md is not referenced by ghostrail.toml");
    expect(formatted).toContain("the file just written will not be read by the factory");
  });
});

describe("repoPathFor: release role", () => {
  it("maps release prompt when both template and repo configure release", () => {
    const template: PromptPaths = { ...TEMPLATE_PROMPTS, release: "prompts/release.md" };
    const repo: PromptPaths = { ...TEMPLATE_PROMPTS, release: "ghostrail/prompts/release.md" };
    expect(repoPathFor("prompts/release.md", template, repo)).toBe("ghostrail/prompts/release.md");
  });

  it("returns undefined when template configures release and repo omits it", () => {
    const template: PromptPaths = { ...TEMPLATE_PROMPTS, release: "prompts/release.md" };
    expect(repoPathFor("prompts/release.md", template, TEMPLATE_PROMPTS)).toBeUndefined();
  });

  it("maps optional template release prompt to repo path when repo configures release", () => {
    const repo: PromptPaths = { ...TEMPLATE_PROMPTS, release: "ghostrail/prompts/release.md" };
    expect(
      repoPathFor("prompts/release.md", TEMPLATE_PROMPTS, repo, OPTIONAL_TEMPLATE_PROMPTS),
    ).toBe("ghostrail/prompts/release.md");
  });

  it("keeps template path for optional template release prompt when repo omits release or has no config", () => {
    expect(
      repoPathFor(
        "prompts/release.md",
        TEMPLATE_PROMPTS,
        TEMPLATE_PROMPTS,
        OPTIONAL_TEMPLATE_PROMPTS,
      ),
    ).toBe("prompts/release.md");
    expect(
      repoPathFor("prompts/release.md", TEMPLATE_PROMPTS, undefined, OPTIONAL_TEMPLATE_PROMPTS),
    ).toBe("prompts/release.md");
  });
});
