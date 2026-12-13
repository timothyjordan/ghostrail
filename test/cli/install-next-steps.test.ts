import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CommandStreams, cmdInstall } from "../../src/cli/commands.js";
import {
  INSTALL_AGENT_NEXT_STEP_PROMPT,
  INSTALL_CLI_NEXT_STEPS,
  renderInstallNextSteps,
} from "../../src/cli/prompt.js";
import { renderRegistry } from "../../src/global/index.js";

function capture(): { streams: CommandStreams; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    streams: {
      out: (text) => out.push(text),
      err: (text) => err.push(text),
    },
  };
}

describe("renderInstallNextSteps", () => {
  it("offers both a coding-agent prompt (without install) and CLI continuation commands", () => {
    const output = renderInstallNextSteps();

    expect(output.startsWith("Next steps:")).toBe(true);
    expect(output.endsWith("\n")).toBe(false);

    // Option 1: coding agent prompt referencing /ghostrail directly without a path
    expect(output).toContain("Option 1:");
    expect(output).toContain("Claude Code, Cursor, Codex, Antigravity");
    expect(output).toContain(INSTALL_AGENT_NEXT_STEP_PROMPT);
    expect(INSTALL_AGENT_NEXT_STEP_PROMPT).toContain("/ghostrail");
    expect(INSTALL_AGENT_NEXT_STEP_PROMPT).not.toContain("SKILL.md");

    // Option 2: command line quickstart without install
    expect(output).toContain("Option 2:");
    for (const cmd of INSTALL_CLI_NEXT_STEPS) {
      expect(output).toContain(cmd);
    }
    expect(output).toContain("ghostrail init code && ghostrail doctor");
    expect(output).toContain("ghostrail start --interval 5m");

    // Must not tell the user to run install again
    expect(output).not.toContain("npx ghostrail install");
    expect(output).not.toContain("npm install -g ghostrail");

    // Plain English style: no em dashes or spaced hyphens
    expect(output).not.toContain("\u2014");
    expect(output).not.toContain(" - ");
  });

  it("is deterministic and pure across calls", () => {
    expect(renderInstallNextSteps()).toBe(renderInstallNextSteps());
  });
});

describe("cmdInstall next steps", () => {
  let tmp: string;
  let home: string;

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "ghostrail-cmd-install-"));
    home = join(tmp, "config", "ghostrail");
  });

  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  it("prints next steps after offers on a successful non-TTY install without blocking", async () => {
    const c = capture();
    const order: string[] = [];
    const ask = vi.fn(async () => true);

    const exitCode = await cmdInstall(["--no-secrets"], c.streams, { GHOSTRAIL_HOME: home }, tmp, {
      isTty: false,
      ask,
      npmInstall: async () => {
        order.push("npm");
        return 0;
      },
      installSkill: async (_argv, streams) => {
        order.push("skill");
        streams.out("  install   Claude Code — /tmp/fake/SKILL.md\n");
        return 0;
      },
    });

    expect(exitCode).toBe(0);
    expect(order).toEqual(["npm", "skill"]);
    expect(ask).not.toHaveBeenCalled();

    const stdout = c.out.join("");
    const skillIdx = stdout.indexOf("Claude Code");
    const nextIdx = stdout.indexOf("Next steps:");
    expect(skillIdx).toBeGreaterThan(-1);
    expect(nextIdx).toBeGreaterThan(skillIdx);
    expect(stdout).toContain(`\n${renderInstallNextSteps()}\n`);
  });

  it("prints next steps after interactive TTY offers finish", async () => {
    const c = capture();
    const events: string[] = [];

    const exitCode = await cmdInstall([], c.streams, { GHOSTRAIL_HOME: home }, tmp, {
      isTty: true,
      ask: async () => {
        events.push("asked-offer");
        c.streams.out("[offer-marker]\n");
        return false;
      },
      launchEditor: async () => 0,
      npmInstall: async () => 0,
      installSkill: async () => 0,
    });

    expect(exitCode).toBe(0);
    expect(events).toEqual(["asked-offer"]);

    const stdout = c.out.join("");
    const offerIdx = stdout.indexOf("[offer-marker]");
    const nextIdx = stdout.indexOf("Next steps:");
    expect(offerIdx).toBeGreaterThan(-1);
    expect(nextIdx).toBeGreaterThan(offerIdx);
    expect(stdout).toContain(INSTALL_AGENT_NEXT_STEP_PROMPT);
    expect(stdout).toContain("ghostrail init code && ghostrail doctor");
  });

  it("omits next steps when the global npm install fails", async () => {
    const c = capture();

    const exitCode = await cmdInstall(["--no-secrets"], c.streams, { GHOSTRAIL_HOME: home }, tmp, {
      isTty: false,
      npmInstall: async () => 1,
      installSkill: async () => 0,
    });

    expect(exitCode).toBe(1);
    expect(c.err.join("")).toContain("global install failed");
    expect(c.out.join("")).not.toContain("Next steps:");
  });

  it("omits next steps when the skill install fails", async () => {
    const c = capture();

    const exitCode = await cmdInstall(["--no-secrets"], c.streams, { GHOSTRAIL_HOME: home }, tmp, {
      isTty: false,
      npmInstall: async () => 0,
      installSkill: async () => 1,
    });

    expect(exitCode).toBe(1);
    expect(c.out.join("")).not.toContain("Next steps:");
  });

  it("omits next steps when uninstall is forwarded in argv", async () => {
    const c = capture();

    const exitCode = await cmdInstall(
      ["uninstall", "--no-secrets"],
      c.streams,
      { GHOSTRAIL_HOME: home },
      tmp,
      {
        isTty: false,
        npmInstall: async () => 0,
        installSkill: async () => 0,
      },
    );

    expect(exitCode).toBe(0);
    expect(c.out.join("")).not.toContain("Next steps:");
  });

  it("still prints next steps and exits 0 when optional offers fail", async () => {
    await mkdir(home, { recursive: true });
    await writeFile(
      join(home, "ghostrails.toml"),
      renderRegistry([{ name: "demo", path: "/repos/demo", added: "2026-01-01", watch: true }]),
      "utf8",
    );

    const c = capture();

    const exitCode = await cmdInstall(
      ["--image", "--no-secrets", "--start"],
      c.streams,
      { GHOSTRAIL_HOME: home },
      tmp,
      {
        isTty: false,
        npmInstall: async () => 0,
        installSkill: async () => 0,
        runDocker: async () => 1,
        start: async () => 1,
      },
    );

    expect(exitCode).toBe(0);
    expect(c.err.join("")).toContain("image build failed");
    expect(c.err.join("")).toContain("could not start them");
    expect(c.out.join("")).toContain(renderInstallNextSteps());
  });
});
