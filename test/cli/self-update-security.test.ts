import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import type { ExecOptions, ExecResult } from "../../src/backend/types.js";
import {
  NPM_PUBLIC_REGISTRY,
  cmdSelfUpdate,
  compareSemver,
  maybeSelfUpdateAndRestart,
  npmInstallGlobalResult,
  registryLatestVersion,
} from "../../src/cli/commands.js";
import { at } from "../support/at.js";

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

describe("compareSemver", () => {
  it("compares upgrades, equal versions, and downgrades numerically", () => {
    expect(compareSemver("0.25.0", "0.24.0")).toBeGreaterThan(0);
    expect(compareSemver("1.10.0", "1.2.0")).toBeGreaterThan(0);
    expect(compareSemver("2.0.0", "1.9.9")).toBeGreaterThan(0);

    expect(compareSemver("0.24.0", "0.24.0")).toBe(0);
    expect(compareSemver("1.0.0-alpha.1", "1.0.0-alpha.1")).toBe(0);

    expect(compareSemver("0.23.0", "0.24.0")).toBeLessThan(0);
    expect(compareSemver("0.24.0", "1.0.0")).toBeLessThan(0);
  });

  it("handles prerelease precedence per SemVer 2.0.0", () => {
    expect(compareSemver("1.0.0", "1.0.0-rc.1")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0-rc.1", "1.0.0")).toBeLessThan(0);
    expect(compareSemver("1.0.0-alpha.10", "1.0.0-alpha.2")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0-beta", "1.0.0-alpha")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0-alpha.1", "1.0.0-alpha")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0-1", "1.0.0-alpha")).toBeLessThan(0);
  });

  it("rejects non-semver strings", () => {
    const invalid = [
      "file:./evil.tgz",
      "http://evil.example/ghostrail.tgz",
      "https://evil.example/ghostrail.tgz",
      "1.2",
      "v1.2.3",
      "1.2.3+build.1",
      "1.2.3-",
      "1.2.3-alpha..1",
      "latest",
      "",
      "0.25.0; rm -rf /",
    ];
    for (const candidate of invalid) {
      expect(compareSemver(candidate, "0.24.0")).toBeUndefined();
      expect(compareSemver("0.24.0", candidate)).toBeUndefined();
    }
  });
});

describe("maybeSelfUpdateAndRestart security", () => {
  it("allows upgrades (0.24.0 -> 0.25.0)", async () => {
    const c = capture();
    const selfUpdate = vi.fn(async () => 0);
    const restart = vi.fn();

    const restarted = await maybeSelfUpdateAndRestart(["--interval", "5m"], c.streams, {
      currentVersion: "0.24.0",
      latestVersion: async () => "0.25.0",
      selfUpdate,
      restart,
    });

    expect(restarted).toBe(true);
    expect(selfUpdate).toHaveBeenCalledTimes(1);
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it("refuses downgrades (latest < current)", async () => {
    const c = capture();
    const selfUpdate = vi.fn(async () => 0);
    const restart = vi.fn();

    const restarted = await maybeSelfUpdateAndRestart([], c.streams, {
      currentVersion: "0.24.0",
      latestVersion: async () => "0.23.0",
      selfUpdate,
      restart,
    });

    expect(restarted).toBe(false);
    expect(selfUpdate).not.toHaveBeenCalled();
    expect(restart).not.toHaveBeenCalled();
    expect(c.err.join("")).toMatch(/downgrade/i);
  });

  it.each(["file:./evil.tgz", "http://evil.example/pkg.tgz", "1.2"])(
    "refuses invalid registry version %s",
    async (badVersion) => {
      const c = capture();
      const selfUpdate = vi.fn(async () => 0);
      const restart = vi.fn();

      const restarted = await maybeSelfUpdateAndRestart([], c.streams, {
        currentVersion: "0.24.0",
        latestVersion: async () => badVersion,
        selfUpdate,
        restart,
      });

      expect(restarted).toBe(false);
      expect(selfUpdate).not.toHaveBeenCalled();
      expect(restart).not.toHaveBeenCalled();
      expect(c.err.join("")).toMatch(/invalid/i);
    },
  );
});

describe("cmdSelfUpdate security", () => {
  it("refuses downgrades and exits 1 without installing or running skill", async () => {
    const c = capture();
    const npmInstall = vi.fn(async () => exec());
    const runSkill = vi.fn(async () => exec());

    const code = await cmdSelfUpdate([], c.streams, {
      currentVersion: "0.24.0",
      latestVersion: async () => "0.23.0",
      npmInstall,
      installedVersion: async () => "0.23.0",
      runSkill,
      locations: async () => ({}),
    });

    expect(code).toBe(1);
    expect(npmInstall).not.toHaveBeenCalled();
    expect(runSkill).not.toHaveBeenCalled();
    expect(c.err.join("")).toMatch(/downgrade/i);
  });

  it.each(["file:./evil.tgz", "http://evil.example/pkg.tgz", "1.2"])(
    "refuses invalid registry version %s and exits 1",
    async (badVersion) => {
      const c = capture();
      const npmInstall = vi.fn(async () => exec());
      const runSkill = vi.fn(async () => exec());

      const code = await cmdSelfUpdate([], c.streams, {
        currentVersion: "0.24.0",
        latestVersion: async () => badVersion,
        npmInstall,
        installedVersion: async () => "0.24.0",
        runSkill,
        locations: async () => ({}),
      });

      expect(code).toBe(1);
      expect(npmInstall).not.toHaveBeenCalled();
      expect(runSkill).not.toHaveBeenCalled();
      expect(c.err.join("")).toMatch(/invalid/i);
    },
  );
});

describe("self-update npm registry pinning and cwd isolation", () => {
  it("registryLatestVersion pins public npm registry and runs in tmpdir()", async () => {
    const run = vi.fn(async (_cmd: readonly string[], _opts?: ExecOptions) =>
      exec({ stdout: "0.25.0\n" }),
    );

    const version = await registryLatestVersion(run);

    expect(version).toBe("0.25.0");
    expect(run).toHaveBeenCalledTimes(1);
    const [cmd, opts] = at(run.mock.calls, 0);
    expect(cmd).toContain(`--registry=${NPM_PUBLIC_REGISTRY}`);
    expect(cmd).toContain("https://registry.npmjs.org/".replace(/^/, "--registry="));
    expect(opts?.cwd).toBe(tmpdir());
  });

  it("npmInstallGlobalResult pins public npm registry and runs in tmpdir()", async () => {
    const run = vi.fn(async (_cmd: readonly string[], _opts?: ExecOptions) => exec());

    const result = await npmInstallGlobalResult("0.25.0", run);

    expect(result.exitCode).toBe(0);
    expect(run).toHaveBeenCalledTimes(1);
    const [cmd, opts] = at(run.mock.calls, 0);
    expect(cmd).toContain("ghostrail@0.25.0");
    expect(cmd).toContain(`--registry=${NPM_PUBLIC_REGISTRY}`);
    expect(opts?.cwd).toBe(tmpdir());
  });
});
