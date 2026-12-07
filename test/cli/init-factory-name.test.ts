import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cmdInit } from "../../src/cli/commands.js";
import { parseConfig } from "../../src/config/load.js";
import { REGISTRY_FILE, parseRegistry } from "../../src/global/registry.js";
import { defaultFactoryName, renderTemplateConfig } from "../../src/init/template.js";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    text: () => out.join(""),
    errText: () => err.join(""),
  };
}

describe("defaultFactoryName (TJ-1577)", () => {
  it("uses the target directory name for normal paths", () => {
    expect(defaultFactoryName("/home/timothy/Development/testbotpro")).toBe("testbotpro");
    expect(defaultFactoryName("/srv/repos/my.app")).toBe("my.app");
  });

  it("falls back to a usable name when the directory name is empty", () => {
    expect(defaultFactoryName("/")).toBe("ghostrail");
    expect(defaultFactoryName("")).toBe("ghostrail");
    expect(defaultFactoryName("   ")).toBe("ghostrail");
  });

  it("produces a usable name for exotic directory names", () => {
    expect(defaultFactoryName("/tmp/my project (2)")).toBe("my project (2)");
    expect(defaultFactoryName("/tmp/café")).toBe("café");
    expect(defaultFactoryName("/tmp/line\nbreak")).toBe("line break");
    expect(defaultFactoryName("/tmp/\x07\t  ")).toBe("ghostrail");
  });
});

describe("renderTemplateConfig (TJ-1577)", () => {
  it("replaces only [factory].name and preserves other sections and comments", () => {
    const sample = [
      "# header comment",
      "",
      "[factory]",
      'name = "code" # inline',
      'base_branch = "main"',
      "",
      "[other]",
      'name = "keep-me"',
      "",
    ].join("\n");

    const rendered = renderTemplateConfig(sample, "testbotpro");
    expect(rendered).toContain('name = "testbotpro" # inline');
    expect(rendered).toContain('[other]\nname = "keep-me"');
    expect(rendered).toContain("# header comment");
  });

  it("escapes quotes and backslashes into valid TOML", () => {
    const sample = [
      "[factory]",
      'name = "code"',
      "",
      "[source]",
      'kind = "linear"',
      'team = "TJ"',
      "",
      "[agent]",
      'kind = "claude-code"',
      'prompt = "prompts/resolve-issue.md"',
      "",
    ].join("\n");

    const rendered = renderTemplateConfig(sample, 'my "quoted" \\ repo');
    const parsed = parseConfig(rendered);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.factory.name).toBe('my "quoted" \\ repo');
    }
  });
});

describe("cmdInit derived factory name (TJ-1577)", () => {
  let root: string;
  let globalDir: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "ghostrail-tj1577-"));
    globalDir = await mkdtemp(join(tmpdir(), "ghostrail-tj1577-home-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(globalDir, { recursive: true, force: true });
  });

  it("names a repo scaffolded from the code template after its directory", async () => {
    const repo = join(root, "testbotpro");
    await mkdir(repo, { recursive: true });
    const cap = capture();

    expect(
      await cmdInit(["code", "--repo", repo, "--register"], cap.streams, repo, {
        GHOSTRAIL_HOME: globalDir,
      }),
    ).toBe(0);

    const parsed = parseConfig(await readFile(join(repo, "ghostrail.toml"), "utf8"));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.factory.name).toBe("testbotpro");

    const entries = parseRegistry(await readFile(join(globalDir, REGISTRY_FILE), "utf8"));
    expect(entries).toHaveLength(1);
    expect(entries?.[0]?.name).toBe("testbotpro");
  });

  it("names a repo scaffolded from the content template after its directory", async () => {
    const repo = join(root, "editorial-notes");
    await mkdir(repo, { recursive: true });
    const cap = capture();

    expect(
      await cmdInit(["content", "--repo", repo, "--register"], cap.streams, repo, {
        GHOSTRAIL_HOME: globalDir,
      }),
    ).toBe(0);

    const parsed = parseConfig(await readFile(join(repo, "ghostrail.toml"), "utf8"));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.factory.name).toBe("editorial-notes");

    const entries = parseRegistry(await readFile(join(globalDir, REGISTRY_FILE), "utf8"));
    expect(entries).toHaveLength(1);
    expect(entries?.[0]?.name).toBe("editorial-notes");
  });

  it("gives two repos scaffolded from the same template distinct display names", async () => {
    const repoA = join(root, "alpha-app");
    const repoB = join(root, "beta-app");
    await mkdir(repoA, { recursive: true });
    await mkdir(repoB, { recursive: true });
    const env = { GHOSTRAIL_HOME: globalDir };

    expect(
      await cmdInit(["code", "--repo", repoA, "--register"], capture().streams, repoA, env),
    ).toBe(0);
    expect(
      await cmdInit(["code", "--repo", repoB, "--register"], capture().streams, repoB, env),
    ).toBe(0);

    const entries = parseRegistry(await readFile(join(globalDir, REGISTRY_FILE), "utf8"));
    expect(entries?.map((e) => e.name)).toEqual(["alpha-app", "beta-app"]);
  });

  it("preserves an explicit [factory].name when ghostrail.toml already exists", async () => {
    const repo = join(root, "work");
    await mkdir(repo, { recursive: true });
    await writeFile(
      join(repo, "ghostrail.toml"),
      [
        "[factory]",
        'name = "docs-loop"',
        "",
        "[source]",
        'kind = "linear"',
        'team = "TJ"',
        "",
        "[agent]",
        'kind = "claude-code"',
        'prompt = "prompts/resolve-issue.md"',
        "",
      ].join("\n"),
      "utf8",
    );

    expect(
      await cmdInit(["code", "--repo", repo, "--register"], capture().streams, repo, {
        GHOSTRAIL_HOME: globalDir,
      }),
    ).toBe(0);

    const entries = parseRegistry(await readFile(join(globalDir, REGISTRY_FILE), "utf8"));
    expect(entries?.[0]?.name).toBe("docs-loop");
  });

  it("reports ghostrail.toml as up to date on --diff and --update right after init", async () => {
    const repo = join(root, "steady-repo");
    await mkdir(repo, { recursive: true });
    const env = { GHOSTRAIL_HOME: globalDir };

    expect(await cmdInit(["code", "--repo", repo], capture().streams, repo, env)).toBe(0);

    const diffCap = capture();
    expect(await cmdInit(["code", "--repo", repo, "--diff"], diffCap.streams, repo, env)).toBe(0);
    expect(diffCap.text()).toContain("everything matches the template");

    const updateCap = capture();
    expect(await cmdInit(["code", "--repo", repo, "--update"], updateCap.streams, repo, env)).toBe(
      0,
    );
    expect(updateCap.text()).toContain("ghostrail.toml\n    up to date");

    const parsed = parseConfig(await readFile(join(repo, "ghostrail.toml"), "utf8"));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.factory.name).toBe("steady-repo");
  });

  it("derives the name from the target repo directory when using --greenroom", async () => {
    const repo = join(root, "green-project");
    const greenroomDir = join(root, "external-config-dir");
    await mkdir(repo, { recursive: true });
    await mkdir(greenroomDir, { recursive: true });
    const env = { GHOSTRAIL_HOME: globalDir };

    expect(
      await cmdInit(
        ["code", "--repo", repo, "--greenroom", greenroomDir, "--register"],
        capture().streams,
        repo,
        env,
      ),
    ).toBe(0);

    const parsed = parseConfig(await readFile(join(greenroomDir, "ghostrail.toml"), "utf8"));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.factory.name).toBe("green-project");

    const entries = parseRegistry(await readFile(join(globalDir, REGISTRY_FILE), "utf8"));
    expect(entries?.[0]?.name).toBe("green-project");
  });
});
