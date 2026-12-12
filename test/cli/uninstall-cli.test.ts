import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "../../src/cli.js";
import { COMMANDS } from "../../src/commands/help.js";
import { type FetchLike, telemetryStatePath } from "../../src/telemetry/index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ghostrail-uninstall-cli-"));
  tempDirs.push(dir);
  return dir;
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    stdout: () => out.join(""),
    stderr: () => err.join(""),
  };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("ghostrail uninstall CLI wiring and telemetry guard", () => {
  it("lists uninstall in COMMANDS and serves help topics via `help uninstall` and `uninstall --help`", async () => {
    expect(COMMANDS.some((cmd) => cmd.name === "uninstall")).toBe(true);

    for (const argv of [
      ["help", "uninstall"],
      ["uninstall", "--help"],
      ["uninstall", "-h"],
    ]) {
      const cap = capture();
      const code = await run(argv, cap.streams);
      expect(code).toBe(0);
      expect(cap.stdout()).toContain("ghostrail uninstall [options]");
      expect(cap.stdout()).toContain("--purge");
      expect(cap.stdout()).toContain("--dry-run");
      expect(cap.stderr()).toBe("");
    }
  });

  it("never creates telemetry.json or sends telemetry events when running `ghostrail uninstall`", async () => {
    const home = await makeTempDir();
    const repo = await makeTempDir();
    const missingGlobalDir = join(home, "ghostrail-home");
    const env = {
      GHOSTRAIL_HOME: missingGlobalDir,
      GHOSTRAIL_GA4_MEASUREMENT_ID: "G-TEST123456",
      GHOSTRAIL_GA4_API_SECRET: "secret-123",
    };
    const fetchSpy = vi.fn<FetchLike>(async () => ({ ok: true, status: 200 }));
    const cap = capture();

    const code = await run(
      ["uninstall", "--dry-run", "--no-services", "--no-skill", "--no-cli"],
      cap.streams,
      {
        env,
        cwd: repo,
        isTty: true,
        fetchImpl: fetchSpy,
        uninstallDeps: {
          homedir: home,
          platform: "linux",
          isTty: true,
          manager: {
            kind: async () => "none",
            installRaw: async () => "written",
            install: async () => ({ outcome: "written", unit: "", file: "" }),
            enable: async () => undefined,
            disable: async () => undefined,
            remove: async () => {},
            states: async () => new Map(),
            listUnits: async () => [],
            readUnit: async () => undefined,
          },
          runCommand: async () => ({
            exitCode: 1,
            stdout: "",
            stderr: "",
            timedOut: false,
            durationMs: 1,
          }),
        },
      },
    );

    expect(code).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(cap.stderr()).toBe("");
    await expect(stat(telemetryStatePath(env))).rejects.toThrow();
    await expect(stat(missingGlobalDir)).rejects.toThrow();
  });
});
