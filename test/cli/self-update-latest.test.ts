import { describe, expect, it, vi } from "vitest";
import type { ExecResult } from "../../src/backend/types.js";
import { cmdSelfUpdate } from "../../src/cli/commands.js";
import { at } from "../support/at.js";

/**
 * Contract: specs/self-update-verify.spec.md, the TJ-1512 extension. The
 * oracle is that spec, not the implementation: these tests were written
 * without reading src/cli/commands.ts.
 *
 * This file is scoped to the `latestVersion` behavior added by TJ-1512:
 *   - the "already on the latest" shortcut (no install, skill still runs)
 *   - the split of "npm succeeds but the version did not change" into a known
 *     -newer-exists case (split install) and a latest-unknown case (can't verify)
 *   - the ordering claim that `latest` is resolved before installing
 *
 * As with the sibling suite, every effect dep is injected on every call,
 * `latestVersion` included, so nothing here shells out to npm or the network.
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
 * All effect deps as spies. Defaults describe a normal successful update
 * (latest is known and newer, npm succeeds, the version changes); each test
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

describe("cmdSelfUpdate: latestVersion behavior (TJ-1512)", () => {
  describe("already on the latest version", () => {
    it("exits 0, names the version, and never calls npmInstall", async () => {
      const c = capture();
      // latestVersion resolves to exactly the running version: nothing to install.
      const s = spies({ latestVersion: OLD });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(0);
      expect(c.all()).toContain(OLD);
      // Spec: "A test must assert the install was not called, not merely that
      // the exit code was 0."
      expect(s.npmInstall).not.toHaveBeenCalled();
    });

    it("still runs the skill step exactly once, with the given argv", async () => {
      const c = capture();
      const s = spies({ latestVersion: OLD });
      const argv = ["--project", "foo"];

      const code = await cmdSelfUpdate(argv, c.streams, s.deps);

      expect(code).toBe(0);
      expect(s.runSkill).toHaveBeenCalledTimes(1);
      expect([...at(s.runSkill.mock.calls, 0)[0]]).toEqual(argv);
      expect(s.npmInstall).not.toHaveBeenCalled();
    });

    it("exits 1 and surfaces the skill step's stderr when it fails, still without installing", async () => {
      const c = capture();
      const s = spies({
        latestVersion: OLD,
        runSkill: exec({ exitCode: 1, stderr: "refusing to overwrite a foreign skill" }),
      });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(1);
      expect(c.all()).toContain("refusing to overwrite a foreign skill");
      expect(s.npmInstall).not.toHaveBeenCalled();
    });

    it("exits 1 with non-empty output when the failing skill step said nothing at all", async () => {
      const c = capture();
      const s = spies({
        latestVersion: OLD,
        runSkill: exec({ exitCode: 3, stdout: "", stderr: "" }),
      });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(1);
      // "otherwise a fallback message when that is empty": a silent failure is
      // exactly the class of bug this spec exists to prevent.
      expect(c.all().trim()).not.toBe("");
      expect(s.npmInstall).not.toHaveBeenCalled();
    });
  });

  describe("npm succeeds but the version did not change, and a newer version is known to exist", () => {
    it("is a split-install failure: exit 1, locations reported, skill step not run", async () => {
      const c = capture();
      // Default latestVersion (NEW) differs from currentVersion (OLD): a newer
      // version is known to exist. installedVersion stays OLD: npm ran but PATH
      // still resolves the old binary.
      const s = spies({ installedVersion: OLD });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(1);
      expect(c.all()).toContain(OLD);
      expect(s.locations).toHaveBeenCalled();
      expect(c.all()).toContain(NPM_ROOT);
      expect(c.all()).toContain(WHICH_PATH);
      expect(s.runSkill).not.toHaveBeenCalled();
    });

    it("says the update went elsewhere, distinctly from the latest-unknown wording", async () => {
      const c = capture();
      const s = spies({ installedVersion: OLD });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(1);
      // Spec: "saying it is still on the current version and that the new one
      // went elsewhere." This is the one branch where that claim is sound,
      // because a newer version is known (not merely unverifiable).
      expect(c.all()).toMatch(/went (somewhere else|elsewhere)/i);
    });
  });

  describe("npm succeeds, the version did not change, and latest is unknown", () => {
    it("exits 1, never runs the skill step, and still reports the locations as a possible cause", async () => {
      const c = capture();
      const s = spies({ latestVersion: undefined, installedVersion: OLD });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(1);
      expect(c.all()).toContain(OLD);
      expect(s.locations).toHaveBeenCalled();
      expect(c.all()).toContain(NPM_ROOT);
      expect(c.all()).toContain(WHICH_PATH);
      expect(s.runSkill).not.toHaveBeenCalled();
    });

    it("says latest could not be determined, and does not claim a newer version exists or that it went elsewhere", async () => {
      const c = capture();
      const s = spies({ latestVersion: undefined, installedVersion: OLD });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(1);
      // Spec: "it says the latest version could not be determined and that
      // ghostrail is still on the current one." Assert on meaning, not exact
      // prose, so this survives a copy edit but still fails if the two
      // messages (known-newer vs. unknown) were swapped.
      expect(c.all()).toMatch(
        /(could not|cannot|couldn't|unable to|failed to)\s+(be\s+)?determin/i,
      );
      // The "went elsewhere" / "new version exists" framing is exactly what
      // could not be established here, per the spec's own wording:
      // "the wording must not assert that a newer version exists."
      expect(c.all()).not.toMatch(/went (somewhere else|elsewhere)/i);
      expect(c.all()).not.toMatch(/new(er)? version (is |exists|available)/i);
    });
  });

  describe("latest is unknown but the install did change the version", () => {
    it("is treated as a normal successful update: exit 0, skill step runs", async () => {
      const c = capture();
      // latest could not be resolved, but installedVersion differs from
      // currentVersion, so the "npm succeeds and the version changed" path
      // applies regardless of whether latest was known.
      const s = spies({ latestVersion: undefined, installedVersion: NEW });

      const code = await cmdSelfUpdate([], c.streams, s.deps);

      expect(code).toBe(0);
      expect(c.all()).toContain(OLD);
      expect(c.all()).toContain(NEW);
      expect(s.runSkill).toHaveBeenCalledTimes(1);
    });
  });

  describe("latest is resolved before installing", () => {
    it("when already current, latestVersion is consulted and npmInstall never runs", async () => {
      const c = capture();
      const s = spies({ latestVersion: OLD });

      await cmdSelfUpdate([], c.streams, s.deps);

      expect(s.latestVersion).toHaveBeenCalledTimes(1);
      expect(s.npmInstall).not.toHaveBeenCalled();
    });

    it("when an update proceeds, latestVersion resolves strictly before npmInstall is called", async () => {
      const c = capture();
      const s = spies(); // defaults: latest known and newer, install proceeds

      await cmdSelfUpdate([], c.streams, s.deps);

      expect(s.latestVersion).toHaveBeenCalledTimes(1);
      expect(s.npmInstall).toHaveBeenCalledTimes(1);
      const latestOrder = at(s.latestVersion.mock.invocationCallOrder, 0);
      const installOrder = at(s.npmInstall.mock.invocationCallOrder, 0);
      // Spec: "It resolves `latest` before installing. Checking first is what
      // removes the ambiguity."
      expect(latestOrder).toBeLessThan(installOrder);
    });
  });
});
