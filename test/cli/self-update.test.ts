import { describe, expect, it, vi } from "vitest";
import type { ExecResult } from "../../src/backend/types.js";
import { cmdSelfUpdate } from "../../src/cli/commands.js";
import { at } from "../support/at.js";

/**
 * Contract: specs/self-update-verify.spec.md. The oracle is that spec, not the
 * implementation: these tests were written without reading src/cli/commands.ts.
 *
 * Nothing here may spawn npm, read PATH, or hit the network, so every run
 * injects all five effect deps as spies plus an explicit currentVersion.
 * `latestVersion` is one of them: leaving it out makes every test shell out to
 * `npm view`, which is slow and turns these into network tests.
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

/** A complete ExecResult so each test only states the fields it cares about. */
function exec(over: Partial<ExecResult> = {}): ExecResult {
  return { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false, ...over };
}

/** The version the process is running, and the version npm publishes. */
const OLD = "1.2.3";
const NEW = "4.5.6";

const NPM_ROOT = "/opt/mise/installs/node/22.11.0/lib/node_modules";
const WHICH_PATH = "/home/dev/.nvm/versions/node/v20.9.0/bin/ghostrail";

/**
 * All effect deps as spies. Defaults describe the happy path; each test
 * overrides only the behavior it is exercising.
 */
function spies(
  over: {
    latestVersion?: string | undefined;
    npmInstall?: ExecResult;
    installedVersion?: string | undefined;
    runSkill?: ExecResult;
    locations?: { npmRoot?: string; which?: string };
  } = {},
) {
  // Default: the registry has something newer than what is running, which is
  // the precondition for every pre-existing case in this file.
  const latestVersion = vi.fn(async () => ("latestVersion" in over ? over.latestVersion : NEW));
  const npmInstall = vi.fn(async (_version: string) => over.npmInstall ?? exec());
  const installedVersion = vi.fn(async () =>
    "installedVersion" in over ? over.installedVersion : NEW,
  );
  const runSkill = vi.fn(async (_argv: readonly string[]) => over.runSkill ?? exec());
  const locations = vi.fn(async () => over.locations ?? { npmRoot: NPM_ROOT, which: WHICH_PATH });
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

describe("cmdSelfUpdate", () => {
  describe("npm fails", () => {
    it("exits 1, surfaces npm's stderr, and never runs the skill step", async () => {
      const c = capture();
      const s = spies({
        npmInstall: exec({ exitCode: 1, stderr: "EACCES: permission denied, mkdir /usr/lib" }),
      });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(1);
      expect(c.all()).toContain(OLD);
      expect(c.all()).toContain("EACCES: permission denied, mkdir /usr/lib");
      expect(s.runSkill).not.toHaveBeenCalled();
    });

    it("falls back to npm's stdout when its stderr is empty", async () => {
      const c = capture();
      const s = spies({
        npmInstall: exec({ exitCode: 1, stderr: "", stdout: "npm ERR! code E404 registry down" }),
      });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(1);
      expect(c.all()).toContain(OLD);
      expect(c.all()).toContain("npm ERR! code E404 registry down");
      expect(s.runSkill).not.toHaveBeenCalled();
    });

    it("maps any non-zero npm exit to 1 and still skips the skill step", async () => {
      const c = capture();
      const s = spies({ npmInstall: exec({ exitCode: 7, stderr: "boom" }) });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(1);
      expect(s.runSkill).not.toHaveBeenCalled();
    });
  });

  describe("npm succeeds but the version did not change", () => {
    it("exits 1, reports the unchanged version, and never runs the skill step", async () => {
      const c = capture();
      const s = spies({ installedVersion: OLD });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(1);
      expect(c.all()).toContain(OLD);
      // The property is that it never reads as a success, not that the target
      // version goes unmentioned: naming what should have landed is useful, and
      // "updated X -> Y" is the line that would be a lie.
      expect(c.all()).not.toContain(`updated ${OLD} -> ${NEW}`);
      expect(s.runSkill).not.toHaveBeenCalled();
    });

    it("reports the npm root and the resolved path, and explains the disagreement", async () => {
      const c = capture();
      const s = spies({ installedVersion: OLD });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(1);
      expect(s.locations).toHaveBeenCalled();
      expect(c.all()).toContain(NPM_ROOT);
      expect(c.all()).toContain(WHICH_PATH);
      // The spec fixes the meaning, not the wording: some line has to say that
      // the two locations disagreeing is what caused this.
      expect(c.all()).toMatch(/differ|disagre|mismatch|not match|the same/i);
      expect(s.runSkill).not.toHaveBeenCalled();
    });

    it("omits the resolved path when only the npm root is available", async () => {
      const c = capture();
      const s = spies({ installedVersion: OLD, locations: { npmRoot: NPM_ROOT } });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(1);
      expect(c.all()).toContain(NPM_ROOT);
      expect(c.all()).not.toContain(WHICH_PATH);
      expect(c.all()).not.toContain("undefined");
      expect(s.runSkill).not.toHaveBeenCalled();
    });

    it("omits the npm root when only the resolved path is available", async () => {
      const c = capture();
      const s = spies({ installedVersion: OLD, locations: { which: WHICH_PATH } });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(1);
      expect(c.all()).toContain(WHICH_PATH);
      expect(c.all()).not.toContain(NPM_ROOT);
      expect(c.all()).not.toContain("undefined");
      expect(s.runSkill).not.toHaveBeenCalled();
    });

    it("still fails cleanly when neither location is available", async () => {
      const c = capture();
      const s = spies({ installedVersion: OLD, locations: {} });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(1);
      expect(c.all()).toContain(OLD);
      expect(c.all()).not.toContain("undefined");
      expect(s.runSkill).not.toHaveBeenCalled();
    });
  });

  describe("ghostrail is not on PATH after the install", () => {
    it("exits 1 saying it cannot verify, and never runs the skill step", async () => {
      const c = capture();
      const s = spies({ installedVersion: undefined });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(1);
      expect(c.all()).toContain(OLD);
      expect(c.all()).toMatch(/verif/i);
      expect(s.runSkill).not.toHaveBeenCalled();
    });
  });

  describe("npm succeeds and the version changed", () => {
    it("exits 0, names both versions, and forwards the skill step's stdout", async () => {
      const c = capture();
      const s = spies({
        runSkill: exec({ stdout: "skill installed at ~/.claude/skills/ghostrail" }),
      });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(0);
      expect(c.all()).toContain(OLD);
      expect(c.all()).toContain(NEW);
      expect(c.all()).toContain("skill installed at ~/.claude/skills/ghostrail");
      expect(s.npmInstall).toHaveBeenCalledTimes(1);
    });

    it("runs the skill step exactly once with the arguments it was given", async () => {
      const c = capture();
      const s = spies();
      const argv = ["--project"];

      const code = await cmdSelfUpdate(argv, c.streams, s.deps);

      expect(code).toBe(0);
      expect(s.runSkill).toHaveBeenCalledTimes(1);
      expect([...at(s.runSkill.mock.calls, 0)[0]]).toEqual(argv);
    });

    it("exits 1 and surfaces the skill step's stderr when it fails", async () => {
      const c = capture();
      const s = spies({
        runSkill: exec({ exitCode: 1, stderr: "refusing to overwrite a foreign skill" }),
      });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(1);
      expect(c.all()).toContain(NEW);
      expect(c.all()).toContain("refusing to overwrite a foreign skill");
      expect(s.runSkill).toHaveBeenCalledTimes(1);
    });

    it("still prints a message when the failing skill step said nothing", async () => {
      const c = capture();
      const s = spies({ runSkill: exec({ exitCode: 2, stderr: "", stdout: "" }) });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(1);
      // Wording is not fixed by the spec, but the failure cannot be silent and
      // the only thing that could have failed here is the skill step.
      expect(c.all().trim()).not.toBe("");
      expect(c.all()).toMatch(/skill/i);
    });
  });
});
