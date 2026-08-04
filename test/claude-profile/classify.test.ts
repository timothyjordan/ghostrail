import { describe, expect, it } from "vitest";
import {
  classifyClaudeMdSections,
  classifySettingsKeys,
  composeFactoryClaudeMd,
  composeFactorySettings,
  splitSections,
} from "../../src/claude-profile/index.js";
import type { ClaudeMdSection, Section } from "../../src/claude-profile/index.js";

describe("splitSections", () => {
  it("splits at top-level headings, body includes heading line", () => {
    const result = splitSections("# A\nx\n## B\ny");
    expect(result).toEqual([
      { heading: "A", body: "# A\nx" },
      { heading: "B", body: "## B\ny" },
    ]);
  });

  it("treats text before the first heading as a (preamble) section", () => {
    const result = splitSections("intro\n# A\nx");
    expect(result).toEqual([
      { heading: "(preamble)", body: "intro" },
      { heading: "A", body: "# A\nx" },
    ]);
  });

  it("does not treat H3 as a section boundary", () => {
    const result = splitSections("## A\n### sub\nx");
    expect(result).toHaveLength(1);
    const only = result[0];
    expect(only).toBeDefined();
    expect(only?.heading).toBe("A");
    expect(only?.body).toContain("### sub");
    expect(only?.body).toContain("x");
  });

  it("trims heading text and removes the #s", () => {
    const result = splitSections("##   Spaced  ");
    expect(result).toHaveLength(1);
    expect(result[0]?.heading).toBe("Spaced");
  });

  it("returns [] for the empty string", () => {
    expect(splitSections("")).toEqual([]);
  });
});

describe("classifyClaudeMdSections", () => {
  it("drops a section whose heading signals interactive-only content", () => {
    const sections: Section[] = [{ heading: "Statusline", body: "## Statusline\nstuff" }];
    const result = classifyClaudeMdSections(sections);
    expect(result).toHaveLength(1);
    expect(result[0]?.verdict).toBe("drop");
    expect(typeof result[0]?.reason).toBe("string");
    expect((result[0]?.reason ?? "").length).toBeGreaterThan(0);
  });

  it("drops sections about keyboard shortcuts / keybindings", () => {
    const sections: Section[] = [
      { heading: "Shortcuts", body: "## Shortcuts\nA keybinding for saving." },
    ];
    const result = classifyClaudeMdSections(sections);
    expect(result[0]?.verdict).toBe("drop");
  });

  it("keeps a normal section with no reason", () => {
    const sections: Section[] = [{ heading: "Workflow", body: "## Workflow\nBranch first." }];
    const result = classifyClaudeMdSections(sections);
    expect(result[0]?.verdict).toBe("keep");
    expect(result[0]?.reason).toBeUndefined();
  });

  it("is case-insensitive when matching signals", () => {
    const sections: Section[] = [
      { heading: "Misc", body: "## Misc\nConfigure your StatusLine here." },
    ];
    const result = classifyClaudeMdSections(sections);
    expect(result[0]?.verdict).toBe("drop");
  });

  it("preserves order and heading/body", () => {
    const sections: Section[] = [
      { heading: "Keep1", body: "## Keep1\nnormal" },
      { heading: "Theme", body: "## Theme\ntheme settings" },
      { heading: "Keep2", body: "## Keep2\nalso normal" },
    ];
    const result = classifyClaudeMdSections(sections);
    expect(result).toHaveLength(3);
    expect(result[0]?.heading).toBe("Keep1");
    expect(result[0]?.body).toBe("## Keep1\nnormal");
    expect(result[0]?.verdict).toBe("keep");
    expect(result[1]?.heading).toBe("Theme");
    expect(result[1]?.body).toBe("## Theme\ntheme settings");
    expect(result[1]?.verdict).toBe("drop");
    expect(result[2]?.heading).toBe("Keep2");
    expect(result[2]?.verdict).toBe("keep");
  });
});

describe("classifySettingsKeys", () => {
  it("marks interactive-only keys as not carried, others carried", () => {
    const result = classifySettingsKeys({ theme: "dark", permissions: {}, model: "opus" });
    const theme = result.find((e) => e.key === "theme");
    const permissions = result.find((e) => e.key === "permissions");
    const model = result.find((e) => e.key === "model");
    expect(theme).toBeDefined();
    expect(theme?.carried).toBe(false);
    expect(permissions).toBeDefined();
    expect(permissions?.carried).toBe(true);
    expect(model).toBeDefined();
    expect(model?.carried).toBe(true);
  });

  it("returns one entry per top-level key", () => {
    const result = classifySettingsKeys({ theme: "dark", permissions: {}, model: "opus" });
    expect(result).toHaveLength(3);
  });

  it("returns [] for an empty settings object", () => {
    expect(classifySettingsKeys({})).toEqual([]);
  });
});

describe("composeFactoryClaudeMd", () => {
  it("starts with the default header and includes only kept bodies", () => {
    const sections: ClaudeMdSection[] = [
      { heading: "A", body: "## A\nkeep me", verdict: "keep" },
      { heading: "B", body: "## B\ndrop me", verdict: "drop" },
    ];
    const result = composeFactoryClaudeMd(sections);
    expect(result.startsWith("# Ghostrail factory profile")).toBe(true);
    expect(result).toContain("keep me");
    expect(result).not.toContain("drop me");
  });

  it("uses a custom header verbatim as the start", () => {
    const sections: ClaudeMdSection[] = [{ heading: "A", body: "## A\nkeep me", verdict: "keep" }];
    const result = composeFactoryClaudeMd(sections, "# Custom Header");
    expect(result.startsWith("# Custom Header")).toBe(true);
  });

  it("never has 3 consecutive newlines", () => {
    const sections: ClaudeMdSection[] = [
      { heading: "A", body: "## A\n\n\n\nkeep me", verdict: "keep" },
      { heading: "B", body: "## B\n\n\n\nkeep me too", verdict: "keep" },
    ];
    const result = composeFactoryClaudeMd(sections);
    expect(result).not.toContain("\n\n\n");
  });

  it("ends with a trailing newline", () => {
    const sections: ClaudeMdSection[] = [{ heading: "A", body: "## A\nkeep me", verdict: "keep" }];
    const result = composeFactoryClaudeMd(sections);
    expect(result.endsWith("\n")).toBe(true);
  });
});

describe("composeFactorySettings", () => {
  it("returns { hooks: {} }", () => {
    expect(composeFactorySettings()).toEqual({ hooks: {} });
  });
});
