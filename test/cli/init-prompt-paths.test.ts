import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cmdInit } from "../../src/cli/commands.js";
import {
  findUnreferencedWrittenPrompts,
  formatUnreferencedPromptNotes,
} from "../../src/init/drift.js";
import { readManifest } from "../../src/init/template.js";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    text: () => out.join(""),
    errText: () => err.join(""),
  };
}

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

function relocatedConfig(options?: {
  omitTriage?: boolean;
  includeRelease?: string;
}): string {
  const lines = [
    "[factory]",
    'name = "relocated"',
    "",
    "[source]",
    'kind = "linear"',
    'team = "TJ"',
    "",
    "[agent]",
    'kind = "claude-code"',
    'prompt = "ghostrail/prompts/resolve-issue.md"',
    "",
    "[backend]",
    'kind = "local-worktree"',
    "",
    "[gate]",
    "commands = []",
    "",
    "[respond]",
    'prompt = "ghostrail/prompts/respond.md"',
    "",
  ];
  if (!options?.omitTriage) {
    lines.push(
      "[triage]",
      'prompt = "ghostrail/prompts/triage.md"',
      'eligible = { state = "Todo", label = "triage", assignee = "unassigned" }',
      "",
    );
  }
  if (options?.includeRelease !== undefined) {
    lines.push("[release]", `prompt = "${options.includeRelease}"`, "");
  }
  return lines.join("\n");
}

async function writeRelocatedPrompts(
  root: string,
  which: readonly ("resolve-issue.md" | "respond.md" | "triage.md" | "release.md")[],
): Promise<void> {
  await mkdir(join(root, "ghostrail", "prompts"), { recursive: true });
  for (const name of which) {
    await writeFile(join(root, "ghostrail", "prompts", name), `# custom ${name}\n`, "utf8");
  }
}

describe("cmdInit prompt path resolution (TJ-1634, TJ-1635, TJ-1636)", () => {
  let repo: string;
  let greenroomDir: string;

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "ghostrail-init-paths-"));
    greenroomDir = await mkdtemp(join(tmpdir(), "ghostrail-init-greenroom-"));
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
    await rm(greenroomDir, { recursive: true, force: true });
  });

  describe("TJ-1634: plain init respects custom prompt paths", () => {
    it("keeps existing relocated prompts including [release].prompt and writes no stray prompts/", async () => {
      await writeFile(
        join(repo, "ghostrail.toml"),
        relocatedConfig({ includeRelease: "ghostrail/prompts/release.md" }),
        "utf8",
      );
      await writeRelocatedPrompts(repo, [
        "resolve-issue.md",
        "respond.md",
        "triage.md",
        "release.md",
      ]);

      const cap = capture();
      const code = await cmdInit(["code", "--repo", repo], cap.streams, repo);

      expect(code).toBe(0);
      expect(await exists(join(repo, "prompts", "resolve-issue.md"))).toBe(false);
      expect(await exists(join(repo, "prompts", "respond.md"))).toBe(false);
      expect(await exists(join(repo, "prompts", "triage.md"))).toBe(false);
      expect(await exists(join(repo, "prompts", "release.md"))).toBe(false);
      expect(await readFile(join(repo, "ghostrail", "prompts", "resolve-issue.md"), "utf8")).toBe(
        "# custom resolve-issue.md\n",
      );
      expect(await readFile(join(repo, "ghostrail", "prompts", "release.md"), "utf8")).toBe(
        "# custom release.md\n",
      );
      expect(cap.text()).toContain("ghostrail/prompts/resolve-issue.md");
      expect(cap.text()).toContain("ghostrail/prompts/respond.md");
      expect(cap.text()).toContain("ghostrail/prompts/triage.md");
      expect(cap.text()).toContain("ghostrail/prompts/release.md");
      expect(cap.text()).toContain("kept 5 existing");
      expect(cap.text()).not.toContain("note:");
    });

    it("writes missing relocated prompts including [release].prompt to their configured paths", async () => {
      await writeFile(
        join(repo, "ghostrail.toml"),
        relocatedConfig({ includeRelease: "ghostrail/prompts/release.md" }),
        "utf8",
      );
      await writeRelocatedPrompts(repo, ["resolve-issue.md", "respond.md"]);

      const cap = capture();
      const code = await cmdInit(["code", "--repo", repo], cap.streams, repo);

      expect(code).toBe(0);
      expect(await exists(join(repo, "ghostrail", "prompts", "triage.md"))).toBe(true);
      expect(await exists(join(repo, "ghostrail", "prompts", "release.md"))).toBe(true);
      expect(await exists(join(repo, "prompts", "triage.md"))).toBe(false);
      expect(await exists(join(repo, "prompts", "release.md"))).toBe(false);
      expect(cap.text()).not.toContain("note:");

      // Manifest keys remain template-relative so `--update` and `--diff` stay aligned.
      const manifest = await readManifest(repo);
      expect(manifest?.files["prompts/triage.md"]).toBeDefined();
      expect(manifest?.files["prompts/release.md"]).toBeDefined();
    });

    it("resolves relocated [release].prompt during init --update", async () => {
      await writeFile(
        join(repo, "ghostrail.toml"),
        relocatedConfig({ includeRelease: "ghostrail/prompts/release.md" }),
        "utf8",
      );
      await writeRelocatedPrompts(repo, [
        "resolve-issue.md",
        "respond.md",
        "triage.md",
        "release.md",
      ]);

      const cap = capture();
      const code = await cmdInit(["code", "--repo", repo, "--update"], cap.streams, repo);

      expect(code).toBe(0);
      const output = cap.text();
      expect(output).toContain("ghostrail/prompts/release.md");
      expect(output).not.toContain("  prompts/release.md\n");
    });

    it("ignores pre-existing relocated paths when --force overwrites ghostrail.toml", async () => {
      await writeFile(join(repo, "ghostrail.toml"), relocatedConfig(), "utf8");
      await writeRelocatedPrompts(repo, ["resolve-issue.md", "respond.md", "triage.md"]);

      const cap = capture();
      const code = await cmdInit(["code", "--force", "--repo", repo], cap.streams, repo);

      expect(code).toBe(0);
      expect(await exists(join(repo, "prompts", "resolve-issue.md"))).toBe(true);
      expect(await exists(join(repo, "prompts", "respond.md"))).toBe(true);
      expect(await exists(join(repo, "prompts", "triage.md"))).toBe(true);
      expect(await readFile(join(repo, "ghostrail.toml"), "utf8")).toContain(
        'prompt = "prompts/resolve-issue.md"',
      );
      expect(cap.text()).not.toContain("note:");
    });

    it("reads existing config from the greenroom directory when --greenroom is used", async () => {
      await writeFile(join(greenroomDir, "ghostrail.toml"), relocatedConfig(), "utf8");
      await writeRelocatedPrompts(greenroomDir, ["resolve-issue.md", "respond.md", "triage.md"]);

      const cap = capture();
      const code = await cmdInit(
        ["code", "--repo", repo, "--greenroom", greenroomDir],
        cap.streams,
        repo,
      );

      expect(code).toBe(0);
      expect(await exists(join(greenroomDir, "prompts", "resolve-issue.md"))).toBe(false);
      expect(await exists(join(greenroomDir, "prompts", "respond.md"))).toBe(false);
      expect(await exists(join(greenroomDir, "prompts", "triage.md"))).toBe(false);
      expect(cap.text()).toContain("ghostrail/prompts/resolve-issue.md");
    });

    it("skips an optional stage omitted from a valid existing config", async () => {
      await writeFile(join(repo, "ghostrail.toml"), relocatedConfig({ omitTriage: true }), "utf8");
      await writeRelocatedPrompts(repo, ["resolve-issue.md", "respond.md"]);

      const cap = capture();
      const code = await cmdInit(["code", "--repo", repo], cap.streams, repo);

      expect(code).toBe(0);
      expect(await exists(join(repo, "prompts", "triage.md"))).toBe(false);
      expect(await exists(join(repo, "ghostrail", "prompts", "triage.md"))).toBe(false);
    });

    it("scaffolds a fresh repo to the template layout unchanged with no warnings", async () => {
      const cap = capture();
      const code = await cmdInit(["code", "--repo", repo], cap.streams, repo);

      expect(code).toBe(0);
      expect(await exists(join(repo, "ghostrail.toml"))).toBe(true);
      expect(await exists(join(repo, "prompts", "resolve-issue.md"))).toBe(true);
      expect(await exists(join(repo, "prompts", "respond.md"))).toBe(true);
      expect(await exists(join(repo, "prompts", "triage.md"))).toBe(true);
      expect(await exists(join(repo, "prompts", "release.md"))).toBe(true);
      expect(cap.text()).not.toContain("note:");
    });
  });

  describe("TJ-1635: init --diff resolves relocated prompt paths", () => {
    it("reports real status at configured paths including [release].prompt and emits only existing diff -u paths", async () => {
      await writeFile(
        join(repo, "ghostrail.toml"),
        relocatedConfig({ includeRelease: "ghostrail/prompts/release.md" }),
        "utf8",
      );
      await writeRelocatedPrompts(repo, [
        "resolve-issue.md",
        "respond.md",
        "triage.md",
        "release.md",
      ]);

      const cap = capture();
      const code = await cmdInit(["code", "--repo", repo, "--diff"], cap.streams, repo);

      expect(code).toBe(0);
      const output = cap.text();
      expect(output).toContain("ghostrail/prompts/resolve-issue.md");
      expect(output).toContain("ghostrail/prompts/respond.md");
      expect(output).toContain("ghostrail/prompts/triage.md");
      expect(output).toContain("ghostrail/prompts/release.md");
      expect(output).not.toContain("prompts/resolve-issue.md  missing");
      expect(output).not.toContain("prompts/respond.md  missing");
      expect(output).not.toContain("prompts/triage.md  missing");
      expect(output).not.toContain("prompts/release.md  missing");

      // Every suggested `diff -u` command (without filtering) must reference paths that exist.
      const diffLines = output
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith("diff -u "));
      expect(diffLines).toHaveLength(5);
      for (const line of diffLines) {
        const [, , left, right] = line.split(/\s+/);
        expect(left).toBeDefined();
        expect(right).toBeDefined();
        expect(await exists(left as string)).toBe(true);
        expect(await exists(right as string)).toBe(true);
      }
    });

    it("does not report an omitted optional stage as missing in --diff", async () => {
      await writeFile(join(repo, "ghostrail.toml"), relocatedConfig({ omitTriage: true }), "utf8");
      await writeRelocatedPrompts(repo, ["resolve-issue.md", "respond.md"]);

      const cap = capture();
      const code = await cmdInit(["code", "--repo", repo, "--diff"], cap.streams, repo);

      expect(code).toBe(0);
      expect(cap.text()).not.toContain("triage.md");
    });

    it("preserves default-layout --diff output", async () => {
      const initCap = capture();
      expect(await cmdInit(["content", "--repo", repo], initCap.streams, repo)).toBe(0);

      const diffCap = capture();
      expect(await cmdInit(["content", "--repo", repo, "--diff"], diffCap.streams, repo)).toBe(0);
      const output = diffCap.text();
      expect(output).toContain("ghostrail.toml");
      expect(output).toContain("prompts/draft.md");
      expect(output).toContain("prompts/respond.md");
      expect(output).toContain("everything matches the template");
    });
  });

  describe("TJ-1636: init unreferenced prompt warning behavior", () => {
    it("does not emit a false-positive note for opt-in prompts/release.md on a default-layout repo", async () => {
      const firstCap = capture();
      expect(await cmdInit(["code", "--repo", repo], firstCap.streams, repo)).toBe(0);

      // Remove opt-in prompts/release.md (as on a repo scaffolded before release.md shipped).
      await rm(join(repo, "prompts", "release.md"));

      const rerunCap = capture();
      const code = await cmdInit(["code", "--repo", repo], rerunCap.streams, repo);

      expect(code).toBe(0);
      expect(await exists(join(repo, "prompts", "release.md"))).toBe(true);
      expect(rerunCap.text()).not.toContain("note:");
    });

    it("does not emit a false-positive note when [release].prompt uses non-canonical relative syntax", async () => {
      await writeFile(
        join(repo, "ghostrail.toml"),
        relocatedConfig({ includeRelease: "prompts//release.md" }),
        "utf8",
      );
      await writeRelocatedPrompts(repo, ["resolve-issue.md", "respond.md", "triage.md"]);

      const cap = capture();
      const code = await cmdInit(["code", "--repo", repo], cap.streams, repo);

      expect(code).toBe(0);
      expect(await exists(join(repo, "prompts", "release.md"))).toBe(true);
      expect(cap.text()).not.toContain("note:");
    });

    it("formats notes for genuine unreferenced written prompts with and without diverging keys", () => {
      const unreferenced = findUnreferencedWrittenPrompts(
        ["prompts/retry.md", "prompts/extra.md"],
        {
          "[agent].prompt": "ghostrail/prompts/resolve-issue.md",
          "[agent].retry_prompt": "ghostrail/prompts/retry.md",
        },
        {
          agent: "prompts/resolve-issue.md",
          respond: "prompts/respond.md",
          triage: "prompts/triage.md",
        },
        { release: "prompts/release.md" },
      );

      const notes = formatUnreferencedPromptNotes(unreferenced);
      expect(notes).toContain("note: prompts/retry.md is not referenced by ghostrail.toml");
      expect(notes).toContain("[agent].retry_prompt points at ghostrail/prompts/retry.md");
      expect(notes).toContain("note: prompts/extra.md is not referenced by ghostrail.toml");
      expect(notes).toContain("the file just written will not be read by the factory");
    });

    it("produces no extra warning when every written prompt is referenced by the existing config", async () => {
      await writeFile(
        join(repo, "ghostrail.toml"),
        [
          "[factory]",
          'name = "content-repo"',
          "",
          "[source]",
          'kind = "linear"',
          'team = "TJ"',
          "",
          "[agent]",
          'kind = "claude-code"',
          'prompt = "prompts/draft.md"',
          "",
          "[backend]",
          'kind = "local-worktree"',
          "",
          "[gate]",
          "commands = []",
          "",
          "[respond]",
          'prompt = "prompts/respond.md"',
          "",
        ].join("\n"),
        "utf8",
      );

      const cap = capture();
      const code = await cmdInit(["content", "--repo", repo], cap.streams, repo);

      expect(code).toBe(0);
      expect(await exists(join(repo, "prompts", "draft.md"))).toBe(true);
      expect(await exists(join(repo, "prompts", "respond.md"))).toBe(true);
      expect(cap.text()).not.toContain("note:");
    });
  });
});
