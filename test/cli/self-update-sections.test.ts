import { describe, expect, it, vi } from "vitest";
import type { ExecResult } from "../../src/backend/types.js";
import { cmdSelfUpdate } from "../../src/cli/commands.js";

/**
 * Contract: specs/self-update-sections.spec.md. The oracle is that spec, not
 * the implementation: these tests were written without reading
 * src/cli/commands.ts.
 *
 * Scoped to the presentation change: `self-update` output must group the CLI
 * binary's own status under a "ghostrail:" section and the delegated skill
 * step's forwarded output under a "skills:" section, in that order, so a
 * reader can tell which action a given line describes.
 */

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    out,
    err,
    all: () => out.join("") + err.join(""),
  };
}

function exec(over: Partial<ExecResult> = {}): ExecResult {
  return { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false, ...over };
}

const OLD = "1.2.3";
const NEW = "4.5.6";

function spies(
  over: {
    latestVersion?: string | undefined;
    npmInstall?: ExecResult;
    installedVersion?: string | undefined;
    runSkill?: ExecResult;
    locations?: { npmRoot?: string; which?: string };
  } = {},
) {
  const latestVersion = vi.fn(async () => ("latestVersion" in over ? over.latestVersion : NEW));
  const npmInstall = vi.fn(async (_version: string) => over.npmInstall ?? exec());
  const installedVersion = vi.fn(async () =>
    "installedVersion" in over ? over.installedVersion : NEW,
  );
  const runSkill = vi.fn(async (_argv: readonly string[]) => over.runSkill ?? exec());
  const locations = vi.fn(async () => over.locations ?? {});
  return {
    latestVersion,
    npmInstall,
    installedVersion,
    runSkill,
    locations,
    deps: {
      currentVersion: OLD,
      latestVersion,
      npmInstall,
      installedVersion,
      runSkill,
      locations,
    },
  };
}

describe("cmdSelfUpdate: sectioned output (TJ-1516)", () => {
  it("on a real update, prints a ghostrail: section before a skills: section", async () => {
    const c = capture();
    const s = spies({
      runSkill: exec({
        stdout:
          "  current   Claude Code — /home/x/.claude/skills/ghostrail/SKILL.md\nalready up to date\n",
      }),
    });

    const code = await cmdSelfUpdate([], c.streams, s.deps);

    expect(code).toBe(0);
    const text = c.all();
    const ghostrailIdx = text.indexOf("ghostrail:");
    const skillsIdx = text.indexOf("skills:");
    expect(ghostrailIdx).toBeGreaterThanOrEqual(0);
    expect(skillsIdx).toBeGreaterThanOrEqual(0);
    expect(ghostrailIdx).toBeLessThan(skillsIdx);
    // The CLI's own transition line is in the ghostrail: section, before the
    // skills: header, so it cannot be mistaken for the skill step's status.
    expect(text.indexOf(`${OLD} -> ${NEW}`)).toBeGreaterThan(ghostrailIdx);
    expect(text.indexOf(`${OLD} -> ${NEW}`)).toBeLessThan(skillsIdx);
    // The skill step's forwarded "already up to date" is inside the skills:
    // section, not floating right after the CLI's own status line.
    expect(text.indexOf("already up to date")).toBeGreaterThan(skillsIdx);
  });

  it("on the already-latest shortcut, still prints both sections in order", async () => {
    const c = capture();
    const s = spies({ latestVersion: OLD, runSkill: exec({ stdout: "already up to date\n" }) });

    const code = await cmdSelfUpdate([], c.streams, s.deps);

    expect(code).toBe(0);
    const text = c.all();
    const ghostrailIdx = text.indexOf("ghostrail:");
    const skillsIdx = text.indexOf("skills:");
    expect(ghostrailIdx).toBeGreaterThanOrEqual(0);
    expect(skillsIdx).toBeGreaterThan(ghostrailIdx);
    expect(text.indexOf("already on the latest version")).toBeGreaterThan(ghostrailIdx);
    expect(text.indexOf("already on the latest version")).toBeLessThan(skillsIdx);
  });

  it("when npm fails, prints no skills: section since the skill step never runs", async () => {
    const c = capture();
    const s = spies({ npmInstall: exec({ exitCode: 1, stderr: "EACCES" }) });

    const code = await cmdSelfUpdate([], c.streams, s.deps);

    expect(code).toBe(1);
    expect(c.all()).toContain("ghostrail:");
    expect(c.all()).not.toContain("skills:");
    expect(s.runSkill).not.toHaveBeenCalled();
  });

  it("when the update lands on a split install, prints no skills: section", async () => {
    const c = capture();
    const s = spies({ installedVersion: OLD });

    const code = await cmdSelfUpdate([], c.streams, s.deps);

    expect(code).toBe(1);
    expect(c.all()).toContain("ghostrail:");
    expect(c.all()).not.toContain("skills:");
    expect(s.runSkill).not.toHaveBeenCalled();
  });
});
