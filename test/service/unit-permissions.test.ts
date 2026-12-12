import { chmod, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installUnit, systemdManager, systemdUnitDir } from "../../src/service/manager.js";

describe("systemd unit file permissions", () => {
  let xdgRoot: string;
  let originalUmask: number;

  beforeEach(async () => {
    xdgRoot = await mkdtemp(join(tmpdir(), "ghostrail-unit-perms-"));
    // Force a permissive umask so tests verify explicit mode/chmod enforcement.
    originalUmask = process.umask(0o022);
  });

  afterEach(async () => {
    process.umask(originalUmask);
    await rm(xdgRoot, { recursive: true, force: true });
  });

  it("installRaw writes unit files with mode 0o600 and creates parent dir with 0o700", async () => {
    const env = { XDG_CONFIG_HOME: xdgRoot };
    const mgr = systemdManager(env);
    const unitFile = join(systemdUnitDir(env), "ghostrail-dashboard.service");
    const body = [
      "[Unit]",
      "Description=Ghostrail Dashboard",
      "[Service]",
      "Environment=GHOSTRAIL_BOARD_TOKEN=super-secret-token",
      "ExecStart=/usr/bin/ghostrail dashboard",
      "",
    ].join("\n");

    const outcome = await mgr.installRaw("ghostrail-dashboard.service", body);
    expect(outcome).toBe("written");

    const fileStat = await stat(unitFile);
    expect(fileStat.mode & 0o777).toBe(0o600);

    const dirStat = await stat(dirname(unitFile));
    expect(dirStat.mode & 0o777).toBe(0o700);
  });

  it("tightens permissions back to 0o600 when overwriting an existing generated unit", async () => {
    const env = { XDG_CONFIG_HOME: xdgRoot };
    const mgr = systemdManager(env);
    const unitFile = join(systemdUnitDir(env), "ghostrail-dashboard.service");

    const v1 = "[Service]\nEnvironment=GHOSTRAIL_BOARD_TOKEN=token-1\n";
    const v2 = "[Service]\nEnvironment=GHOSTRAIL_BOARD_TOKEN=token-2\n";

    expect(await mgr.installRaw("ghostrail-dashboard.service", v1)).toBe("written");
    await chmod(unitFile, 0o644);
    expect((await stat(unitFile)).mode & 0o777).toBe(0o644);

    expect(await mgr.installRaw("ghostrail-dashboard.service", v2)).toBe("written");
    expect((await stat(unitFile)).mode & 0o777).toBe(0o600);
  });

  it("installUnit also enforces 0o600 on generated service units", async () => {
    const env = { XDG_CONFIG_HOME: xdgRoot };
    const result = await installUnit(
      {
        name: "build",
        repo: "demo-repo",
        path: "/tmp/demo",
        exec: "/usr/bin/ghostrail",
        interval: "5m",
        stopTimeoutSec: 600,
        searchPath: "/usr/local/bin:/usr/bin:/bin",
      },
      env,
    );

    expect(result.outcome).toBe("written");
    expect((await stat(result.file)).mode & 0o777).toBe(0o600);
  });

  it("readUnit returns file path and content for installed units, and undefined when absent", async () => {
    const env = { XDG_CONFIG_HOME: xdgRoot };
    const mgr = systemdManager(env);

    expect(await mgr.readUnit?.("ghostrail-missing.service")).toBeUndefined();

    const body = "[Unit]\nDescription=Ghostrail Dashboard\n";
    await mgr.installRaw("ghostrail-dashboard.service", body);
    const read = await mgr.readUnit?.("ghostrail-dashboard.service");
    expect(read?.file).toBe(join(systemdUnitDir(env), "ghostrail-dashboard.service"));
    expect(read?.content).toContain("Description=Ghostrail Dashboard");
    expect(read?.content).toContain("# ghostrail:generated ");
  });
});
