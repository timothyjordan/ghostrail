import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { planSkillInstallMock } = vi.hoisted(() => ({ planSkillInstallMock: vi.fn() }));

vi.mock("../../src/skill/install.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/skill/install.js")>();
  return { ...actual, planSkillInstall: planSkillInstallMock };
});

const { cmdInit } = await import("../../src/cli/commands.js");

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    out,
    err,
  };
}

const INSTALL_LINE = "next: `ghostrail skill` installs the /ghostrail skill for your coding agent,";
const CUSTOMIZE_ONLY_LINE =
  "next: run `/ghostrail customize` in your coding agent to tailor the prompts to this repo";

describe("cmdInit next-steps hint", () => {
  let repo: string;

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "ghostrail-init-hint-repo-"));
    planSkillInstallMock.mockReset();
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("tells the user to install the skill when it is not installed anywhere detected", async () => {
    planSkillInstallMock.mockResolvedValue({
      targets: [],
      plans: [],
      content: "",
      upToDate: false,
    });

    const { streams, out } = capture();
    expect(await cmdInit(["code"], streams, repo)).toBe(0);
    const text = out.join("");
    expect(text).toContain(INSTALL_LINE);
    expect(text).not.toContain(CUSTOMIZE_ONLY_LINE);
  });

  it("only points at customize once the skill is already installed and current", async () => {
    planSkillInstallMock.mockResolvedValue({ targets: [], plans: [], content: "", upToDate: true });

    const { streams, out } = capture();
    expect(await cmdInit(["code"], streams, repo)).toBe(0);
    const text = out.join("");
    expect(text).toContain(CUSTOMIZE_ONLY_LINE);
    expect(text).not.toContain(INSTALL_LINE);
  });

  it("falls back to the install hint when skill detection itself fails", async () => {
    planSkillInstallMock.mockRejectedValue(new Error("could not determine home directory"));

    const { streams, out } = capture();
    expect(await cmdInit(["code"], streams, repo)).toBe(0);
    const text = out.join("");
    expect(text).toContain(INSTALL_LINE);
    expect(text).not.toContain(CUSTOMIZE_ONLY_LINE);
  });
});
