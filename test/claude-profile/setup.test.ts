import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildProposal, writeProfile } from "../../src/claude-profile/index.js";

const CLAUDE_MD = `# Global

## Workflow
Branch first, PR always.

## Statusline
Show the model in the status line.
`;

describe("claude-setup proposal + write", () => {
  let home: string;
  let profile: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "ghostrail-home-"));
    profile = await mkdtemp(join(tmpdir(), "ghostrail-profile-"));
    const cdir = join(home, ".claude");
    await mkdir(join(cdir, "skills", "testbotpro"), { recursive: true });
    await mkdir(join(cdir, "skills", "other"), { recursive: true });
    await writeFile(join(cdir, "CLAUDE.md"), CLAUDE_MD);
    await writeFile(
      join(cdir, "settings.json"),
      '{"theme":"dark","permissions":{"allow":["Read"]}}',
    );
    await writeFile(join(cdir, "skills", "testbotpro", "SKILL.md"), "testbotpro");
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
    await rm(profile, { recursive: true, force: true });
  });

  it("proposes keep/drop, carried settings, and pinned skills", async () => {
    const p = await buildProposal(home, profile, ["testbotpro"]);
    expect(p.claudeMd.present).toBe(true);
    const drop = p.claudeMd.sections.filter((s) => s.verdict === "drop");
    expect(drop.map((s) => s.heading)).toEqual(["Statusline"]);
    expect(p.settings.keys.find((k) => k.key === "theme")?.carried).toBe(false);
    expect(p.settings.keys.find((k) => k.key === "permissions")?.carried).toBe(true);
    expect(p.skills).toEqual([
      { name: "other", pin: false },
      { name: "testbotpro", pin: true },
    ]);
    expect(p.missingPins).toEqual([]);
  });

  it("reports requested pins that are not installed", async () => {
    const p = await buildProposal(home, profile, ["testbotpro", "nope"]);
    expect(p.missingPins).toEqual(["nope"]);
  });

  it("writes the composed profile: curated CLAUDE.md, settings, and pinned skill", async () => {
    const p = await buildProposal(home, profile, ["testbotpro"]);
    await writeProfile(p);

    const md = await readFile(join(profile, ".claude", "CLAUDE.md"), "utf8");
    expect(md).toContain("Branch first"); // kept
    expect(md).not.toContain("status line"); // dropped interactive section
    expect(md).toContain("Ghostrail factory profile"); // header

    const settings = JSON.parse(await readFile(join(profile, ".claude", "settings.json"), "utf8"));
    expect(settings).toEqual({ hooks: {} });

    const skill = await readFile(
      join(profile, ".claude", "skills", "testbotpro", "SKILL.md"),
      "utf8",
    );
    expect(skill).toBe("testbotpro");
  });
});
