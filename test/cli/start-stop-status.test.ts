// Integration tests for `ghostrail start` / `stop` / `status`, from
// specs/ghostrail-start.spec.md. The pure unit rendering has its own generated
// suites under test/service; what these cover is the command wiring, and in
// particular the two decisions that are easy to get backwards: which command
// owns the `watch` flag, and what happens with no service manager.
//
// Nothing here touches a real service manager, and that is load-bearing rather
// than tidy. An earlier version of this file let the commands reach the real
// systemctl: it installed and ENABLED four user services on the developer's
// machine, crash-looping against the temp dirs these tests had just deleted.
// Every case drives a fake ServiceManager instead, and the suite also redirects
// XDG_CONFIG_HOME so the unit directory cannot fall back to the real ~/.config.

import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cmdDashboard, cmdStart, cmdStatus, cmdStop } from "../../src/cli/commands.js";
import { DASHBOARD_TOKEN_FILE } from "../../src/global/dashboard-token.js";
import {
  type Ghostrail,
  REGISTRY_FILE,
  parseRegistry,
  renderRegistry,
} from "../../src/global/registry.js";
import {
  DASHBOARD_UNIT,
  type ManagerKind,
  type ServiceManager,
  renderDashboardUnit,
  systemdUnitDir,
} from "../../src/service/index.js";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    text: () => out.join(""),
    errText: () => err.join(""),
    all: () => out.join("") + err.join(""),
  };
}

/** Records what a command asked the manager to do, and does none of it. */
function fakeManager(kind: ManagerKind = "systemd") {
  const calls = {
    installed: [] as string[],
    rawUnits: new Map<string, string>(),
    enabled: [] as string[],
    disabled: [] as string[],
    removed: [] as string[],
  };
  const manager: ServiceManager = {
    kind: async () => kind,
    install: async (spec) => {
      const unit = `unit-${spec.name}.service`;
      calls.installed.push(unit);
      return { outcome: "written", unit, file: `/fake/${unit}` };
    },
    installRaw: async (unit, content) => {
      calls.installed.push(unit);
      calls.rawUnits.set(unit, content);
      return "written";
    },
    enable: async (unit) => {
      calls.enabled.push(unit);
      return undefined;
    },
    disable: async (unit) => {
      calls.disabled.push(unit);
      return undefined;
    },
    remove: async (unit) => {
      calls.removed.push(unit);
    },
    states: async (units) => new Map(units.map((u) => [u, "active"])),
  };
  return { manager, calls };
}

let home: string;
let repoA: string;
let repoB: string;

/** A registry with two ghostrails, both pointing at real repos. */
async function writeRegistryFile(entries: readonly Ghostrail[]): Promise<void> {
  await writeFile(join(home, REGISTRY_FILE), renderRegistry(entries), "utf8");
}

async function readEntries(): Promise<Ghostrail[]> {
  return parseRegistry(await readFile(join(home, REGISTRY_FILE), "utf8")) as Ghostrail[];
}

const env = () => ({ GHOSTRAIL_HOME: home, XDG_CONFIG_HOME: home }) as NodeJS.ProcessEnv;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "ghostrail-start-home-"));
  repoA = await mkdtemp(join(tmpdir(), "ghostrail-start-a-"));
  repoB = await mkdtemp(join(tmpdir(), "ghostrail-start-b-"));
  for (const repo of [repoA, repoB]) {
    await writeFile(join(repo, "ghostrail.toml"), "# a ghostrail\n", "utf8");
  }
});

afterEach(async () => {
  for (const dir of [home, repoA, repoB]) await rm(dir, { recursive: true, force: true });
});

describe("start: the selection is the watch flag", () => {
  it("writes --name choices back to the registry, switching the others off", async () => {
    await writeRegistryFile([
      { name: "alpha", path: repoA, added: "2026-01-01", watch: false },
      { name: "beta", path: repoB, added: "2026-01-01", watch: true },
    ]);

    await cmdStart(
      ["--name", "alpha"],
      capture().streams,
      env(),
      undefined,
      false,
      fakeManager().manager,
    );

    const after = await readEntries();
    expect(after.find((e) => e.name === "alpha")?.watch).toBe(true);
    expect(after.find((e) => e.name === "beta")?.watch).toBe(false);
  });

  it("--all marks every ghostrail as watched", async () => {
    await writeRegistryFile([
      { name: "alpha", path: repoA, added: "2026-01-01", watch: false },
      { name: "beta", path: repoB, added: "2026-01-01", watch: false },
    ]);

    await cmdStart(["--all"], capture().streams, env(), undefined, false, fakeManager().manager);

    expect((await readEntries()).every((e) => e.watch)).toBe(true);
  });

  it("keeps the registry's own order and every other field", async () => {
    const entries: Ghostrail[] = [
      { name: "beta", path: repoB, added: "2020-02-02", watch: false },
      { name: "alpha", path: repoA, added: "2019-01-01", watch: false },
    ];
    await writeRegistryFile(entries);

    await cmdStart(
      ["--name", "alpha"],
      capture().streams,
      env(),
      undefined,
      false,
      fakeManager().manager,
    );

    const after = await readEntries();
    expect(after.map((e) => e.name)).toEqual(["beta", "alpha"]);
    expect(after.map((e) => e.added)).toEqual(["2020-02-02", "2019-01-01"]);
  });

  it("fails, and changes nothing, when a named ghostrail is not registered", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: false }]);
    const cap = capture();

    const code = await cmdStart(
      ["--name", "nope"],
      cap.streams,
      env(),
      undefined,
      false,
      fakeManager().manager,
    );

    expect(code).toBe(1);
    expect(cap.errText()).toContain("nope");
    expect((await readEntries())[0]?.watch).toBe(false);
  });

  it("does not mutate registry.toml when the host has no systemd manager", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: false }]);
    const cap = capture();
    const { manager } = fakeManager();
    manager.kind = async () => "launchd";

    const code = await cmdStart(["--all"], cap.streams, env(), undefined, false, manager);

    expect(code).toBe(1);
    expect(cap.errText()).toContain("launchd");
    expect((await readEntries())[0]?.watch).toBe(false);
  });
});

describe("stop: never changes what should be running", () => {
  it("leaves every watch flag exactly as it found it", async () => {
    await writeRegistryFile([
      { name: "alpha", path: repoA, added: "2026-01-01", watch: true },
      { name: "beta", path: repoB, added: "2026-01-01", watch: false },
    ]);

    await cmdStop(["--all"], capture().streams, env(), fakeManager().manager);

    const after = await readEntries();
    // "not running right now" and "should not be running" are different
    // statements, and only the operator makes the second one.
    expect(after.map((e) => e.watch)).toEqual([true, false]);
  });

  it("warns that a stop can take minutes before it starts waiting", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: true }]);
    const cap = capture();

    await cmdStop(["--all"], cap.streams, env(), fakeManager().manager);

    expect(cap.text()).toMatch(/minutes/);
  });

  it("says there is nothing to stop rather than failing", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: false }]);
    const cap = capture();

    const code = await cmdStop([], cap.streams, env(), fakeManager().manager);

    expect(code).toBe(0);
    expect(cap.text()).toContain("nothing to stop");
  });
});

describe("status: reports desired state alongside actual", () => {
  it("shows the watch flag for each ghostrail", async () => {
    await writeRegistryFile([
      { name: "alpha", path: repoA, added: "2026-01-01", watch: true },
      { name: "beta", path: repoB, added: "2026-01-01", watch: false },
    ]);
    const cap = capture();

    expect(await cmdStatus([], cap.streams, env(), fakeManager().manager)).toBe(0);
    expect(cap.text()).toContain("alpha");
    expect(cap.text()).toContain("beta");
    expect(cap.text()).toMatch(/watch/);
    expect(cap.text()).toMatch(/off/);
  });

  it("flags a ghostrail whose path no longer resolves", async () => {
    await rm(repoB, { recursive: true, force: true });
    await writeRegistryFile([{ name: "beta", path: repoB, added: "2026-01-01", watch: true }]);
    const cap = capture();

    await cmdStatus([], cap.streams, env(), fakeManager().manager);

    expect(cap.text()).toContain("missing");
  });
});

describe("an empty or unreadable registry", () => {
  it("start says how to register one, and succeeds", async () => {
    const cap = capture();
    const code = await cmdStart([], cap.streams, env(), undefined, false, fakeManager().manager);
    expect(code).toBe(0);
    expect(cap.text()).toContain("no ghostrails registered yet");
  });

  it("status fails loudly on a registry that cannot be parsed", async () => {
    await writeFile(join(home, REGISTRY_FILE), "ghostrail = 3\n", "utf8");
    const cap = capture();

    const code = await cmdStatus([], cap.streams, env(), fakeManager().manager);

    expect(code).toBe(1);
    expect(cap.errText()).toContain("cannot parse");
  });
});

describe("start: dashboard authentication (TJ-1554)", () => {
  it("auto-generates a 0600 persistent token, injects it into the unit env, prints ?token=, and reuses it", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: true }]);
    const cap1 = capture();
    const mgr1 = fakeManager();

    const code1 = await cmdStart(["--all"], cap1.streams, env(), undefined, false, mgr1.manager);
    expect(code1).toBe(0);

    const tokenPath = join(home, DASHBOARD_TOKEN_FILE);
    const token = (await readFile(tokenPath, "utf8")).trim();
    expect(token).toMatch(/^[0-9a-f]{48}$/);
    expect((await stat(tokenPath)).mode & 0o777).toBe(0o600);

    const unit = mgr1.calls.rawUnits.get(DASHBOARD_UNIT) ?? "";
    expect(unit).toContain(`Environment=GHOSTRAIL_BOARD_TOKEN="${token}"`);
    const execStartLine = unit.split("\n").find((l) => l.startsWith("ExecStart=")) ?? "";
    expect(execStartLine).not.toContain(token);
    expect(cap1.text()).toContain(`http://127.0.0.1:5051/?token=${token}`);

    // A second start reuses the exact same token.
    const cap2 = capture();
    const mgr2 = fakeManager();
    const code2 = await cmdStart(["--all"], cap2.streams, env(), undefined, false, mgr2.manager);
    expect(code2).toBe(0);
    expect(cap2.text()).toContain(`http://127.0.0.1:5051/?token=${token}`);
    expect((await readFile(tokenPath, "utf8")).trim()).toBe(token);
  });

  it("skips token auto-generation when --dashboard-no-token is passed on loopback", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: true }]);
    const cap = capture();
    const mgr = fakeManager();

    const code = await cmdStart(
      ["--all", "--dashboard-no-token"],
      cap.streams,
      env(),
      undefined,
      false,
      mgr.manager,
    );
    expect(code).toBe(0);

    await expect(access(join(home, DASHBOARD_TOKEN_FILE))).rejects.toThrow();
    const unit = mgr.calls.rawUnits.get(DASHBOARD_UNIT) ?? "";
    expect(unit).not.toContain("GHOSTRAIL_BOARD_TOKEN");
    expect(unit).not.toContain("--no-token");
    expect(cap.text()).toContain("http://127.0.0.1:5051/\n");
    expect(cap.text()).not.toContain("?token=");
  });

  it("warns about read-only off-loopback exposure under --dashboard-bind 0.0.0.0 --dashboard-no-token", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: true }]);
    const cap = capture();
    const mgr = fakeManager();

    const code = await cmdStart(
      ["--all", "--dashboard-bind", "0.0.0.0", "--dashboard-no-token"],
      cap.streams,
      env(),
      undefined,
      false,
      mgr.manager,
    );
    expect(code).toBe(0);

    await expect(access(join(home, DASHBOARD_TOKEN_FILE))).rejects.toThrow();
    const unit = mgr.calls.rawUnits.get(DASHBOARD_UNIT) ?? "";
    expect(unit).toContain("--no-token");
    expect(cap.errText()).toContain("serving 0.0.0.0 unauthenticated (read-only)");
    expect(cap.errText()).toContain("write routes are refused without a token");
    expect(cap.text()).toContain("http://0.0.0.0:5051/\n");
  });

  it("emits a plain-HTTP warning when binding dashboard off loopback with a token", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: true }]);
    const cap = capture();
    const mgr = fakeManager();

    const code = await cmdStart(
      ["--all", "--dashboard-bind", "0.0.0.0", "--dashboard-token", "explicit-secret"],
      cap.streams,
      env(),
      undefined,
      false,
      mgr.manager,
    );
    expect(code).toBe(0);

    const unit = mgr.calls.rawUnits.get(DASHBOARD_UNIT) ?? "";
    expect(unit).toContain('Environment=GHOSTRAIL_BOARD_TOKEN="explicit-secret"');
    expect(cap.errText()).toContain("serving over plain HTTP on 0.0.0.0");
    expect(cap.text()).toContain("http://0.0.0.0:5051/?token=explicit-secret");
  });

  it("uses GHOSTRAIL_BOARD_TOKEN from global secrets.env without creating dashboard-token", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: true }]);
    await writeFile(join(home, "secrets.env"), "GHOSTRAIL_BOARD_TOKEN=from-secrets-env\n", "utf8");
    const cap = capture();
    const mgr = fakeManager();

    const code = await cmdStart(["--all"], cap.streams, env(), undefined, false, mgr.manager);
    expect(code).toBe(0);

    await expect(access(join(home, DASHBOARD_TOKEN_FILE))).rejects.toThrow();
    const unit = mgr.calls.rawUnits.get(DASHBOARD_UNIT) ?? "";
    expect(unit).toContain('Environment=GHOSTRAIL_BOARD_TOKEN="from-secrets-env"');
    expect(cap.text()).toContain("http://127.0.0.1:5051/?token=from-secrets-env");
  });

  it("aligns --dashboard-token with cmdDashboard when secrets.env has a different token", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: true }]);
    await writeFile(join(home, "secrets.env"), "GHOSTRAIL_BOARD_TOKEN=from-secrets-env\n", "utf8");
    const cap = capture();
    const mgr = fakeManager();

    const code = await cmdStart(
      ["--all", "--dashboard-token", "flag-override"],
      cap.streams,
      env(),
      undefined,
      false,
      mgr.manager,
    );
    expect(code).toBe(0);

    await expect(access(join(home, DASHBOARD_TOKEN_FILE))).rejects.toThrow();
    const unit = mgr.calls.rawUnits.get(DASHBOARD_UNIT) ?? "";
    const match = /^Environment=GHOSTRAIL_BOARD_TOKEN="([^"]+)"$/m.exec(unit);
    expect(match?.[1]).toBe("flag-override");
    expect(cap.text()).toContain("http://127.0.0.1:5051/?token=flag-override");

    const dashCap = capture();
    const dashEnv: Record<string, string | undefined> = {
      ...env(),
      GHOSTRAIL_BOARD_TOKEN: match?.[1],
    };
    const dashCode = await cmdDashboard(
      ["--bind", "192.0.2.1"],
      dashCap.streams,
      dashEnv,
      mgr.manager,
    );
    expect(dashCode).toBe(1);
    expect(dashEnv.GHOSTRAIL_BOARD_TOKEN).toBe("flag-override");
    expect(dashCap.errText()).toContain(
      "warning: serving the dashboard over plain HTTP on 192.0.2.1",
    );
    expect(dashCap.errText()).not.toContain("a token is required");
  });

  it("preserves pre-existing env.GHOSTRAIL_BOARD_TOKEN over secrets.env (different or blank) in cmdStart", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: true }]);
    await writeFile(join(home, "secrets.env"), "GHOSTRAIL_BOARD_TOKEN=from-secrets-env\n", "utf8");
    const cap1 = capture();
    const mgr1 = fakeManager();

    const code1 = await cmdStart(
      ["--all"],
      cap1.streams,
      { ...env(), GHOSTRAIL_BOARD_TOKEN: "from-shell" },
      undefined,
      false,
      mgr1.manager,
    );
    expect(code1).toBe(0);
    await expect(access(join(home, DASHBOARD_TOKEN_FILE))).rejects.toThrow();
    expect(mgr1.calls.rawUnits.get(DASHBOARD_UNIT) ?? "").toContain(
      'Environment=GHOSTRAIL_BOARD_TOKEN="from-shell"',
    );
    expect(cap1.text()).toContain("http://127.0.0.1:5051/?token=from-shell");

    await writeFile(join(home, "secrets.env"), "GHOSTRAIL_BOARD_TOKEN=\n", "utf8");
    const cap2 = capture();
    const mgr2 = fakeManager();

    const code2 = await cmdStart(
      ["--all"],
      cap2.streams,
      { ...env(), GHOSTRAIL_BOARD_TOKEN: "from-shell" },
      undefined,
      false,
      mgr2.manager,
    );
    expect(code2).toBe(0);
    await expect(access(join(home, DASHBOARD_TOKEN_FILE))).rejects.toThrow();
    expect(mgr2.calls.rawUnits.get(DASHBOARD_UNIT) ?? "").toContain(
      'Environment=GHOSTRAIL_BOARD_TOKEN="from-shell"',
    );
    expect(cap2.text()).toContain("http://127.0.0.1:5051/?token=from-shell");
  });

  it("aligns auto-generated token with cmdDashboard when secrets.env has a blank token on loopback and 0.0.0.0", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: true }]);
    await writeFile(join(home, "secrets.env"), "GHOSTRAIL_BOARD_TOKEN=\n", "utf8");

    // Loopback: cmdStart auto-generates a token and cmdDashboard preserves it over blank secrets.env.
    const capLoop = capture();
    const mgrLoop = fakeManager();
    const codeLoop = await cmdStart(
      ["--all"],
      capLoop.streams,
      env(),
      undefined,
      false,
      mgrLoop.manager,
    );
    expect(codeLoop).toBe(0);

    const generated = (await readFile(join(home, DASHBOARD_TOKEN_FILE), "utf8")).trim();
    expect(generated).toMatch(/^[0-9a-f]{48}$/);
    const loopUnit = mgrLoop.calls.rawUnits.get(DASHBOARD_UNIT) ?? "";
    expect(loopUnit).toContain(`Environment=GHOSTRAIL_BOARD_TOKEN="${generated}"`);
    expect(capLoop.text()).toContain(`http://127.0.0.1:5051/?token=${generated}`);

    const dashCapLoop = capture();
    const dashEnvLoop: Record<string, string | undefined> = {
      ...env(),
      GHOSTRAIL_BOARD_TOKEN: generated,
    };
    const dashCodeLoop = await cmdDashboard(
      ["--bind", "192.0.2.1"],
      dashCapLoop.streams,
      dashEnvLoop,
      mgrLoop.manager,
    );
    expect(dashCodeLoop).toBe(1);
    expect(dashEnvLoop.GHOSTRAIL_BOARD_TOKEN).toBe(generated);
    expect(dashCapLoop.errText()).toContain(
      "warning: serving the dashboard over plain HTTP on 192.0.2.1",
    );
    expect(dashCapLoop.errText()).not.toContain("a token is required");

    // Non-loopback (0.0.0.0): cmdStart reuses the generated token and cmdDashboard enforces it.
    const capPublic = capture();
    const mgrPublic = fakeManager();
    const codePublic = await cmdStart(
      ["--all", "--dashboard-bind", "0.0.0.0"],
      capPublic.streams,
      env(),
      undefined,
      false,
      mgrPublic.manager,
    );
    expect(codePublic).toBe(0);

    const publicUnit = mgrPublic.calls.rawUnits.get(DASHBOARD_UNIT) ?? "";
    expect(publicUnit).toContain(`Environment=GHOSTRAIL_BOARD_TOKEN="${generated}"`);
    expect(publicUnit).not.toContain("--no-token");
    expect(capPublic.text()).toContain(`http://0.0.0.0:5051/?token=${generated}`);
    expect(capPublic.errText()).toContain("serving over plain HTTP on 0.0.0.0");

    const dashCapPublic = capture();
    const dashEnvPublic: Record<string, string | undefined> = {
      ...env(),
      GHOSTRAIL_BOARD_TOKEN: generated,
    };
    const dashCodePublic = await cmdDashboard(
      ["--bind", "192.0.2.1"],
      dashCapPublic.streams,
      dashEnvPublic,
      mgrPublic.manager,
    );
    expect(dashCodePublic).toBe(1);
    expect(dashEnvPublic.GHOSTRAIL_BOARD_TOKEN).toBe(generated);
    expect(dashCapPublic.errText()).toContain(
      "warning: serving the dashboard over plain HTTP on 192.0.2.1",
    );
    expect(dashCapPublic.errText()).not.toContain("a token is required");
  });
});

describe("status: dashboard authentication URL (TJ-1554)", () => {
  async function writeDashboardUnit(content: string): Promise<void> {
    const dir = systemdUnitDir(env());
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, DASHBOARD_UNIT), content, "utf8");
  }

  it("prints ?token= from the installed dashboard unit and unescapes %% specifiers", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: true }]);
    await writeDashboardUnit(
      renderDashboardUnit("/usr/bin/ghostrail", 5051, "127.0.0.1", "tok%20secret", false),
    );
    const cap = capture();

    const code = await cmdStatus([], cap.streams, env(), fakeManager().manager);

    expect(code).toBe(0);
    expect(cap.text()).toContain("http://127.0.0.1:5051/?token=tok%2520secret\n");
    await expect(access(join(home, DASHBOARD_TOKEN_FILE))).rejects.toThrow();
  });

  it("prints the bare URL for a --no-token unit when secrets.env has no token, even with a stale dashboard-token file", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: true }]);
    await writeFile(join(home, DASHBOARD_TOKEN_FILE), "stale-token\n", "utf8");
    await writeDashboardUnit(
      renderDashboardUnit("/usr/bin/ghostrail", 5051, "0.0.0.0", undefined, true),
    );
    const cap = capture();

    const code = await cmdStatus([], cap.streams, env(), fakeManager().manager);

    expect(code).toBe(0);
    expect(cap.text()).toContain("http://127.0.0.1:5051/\n");
    expect(cap.text()).not.toContain("?token=");
  });

  it("prints ?token= from secrets.env for a --no-token unit because cmdDashboard enforces secrets.env over --no-token", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: true }]);
    await writeFile(join(home, DASHBOARD_TOKEN_FILE), "stale-token\n", "utf8");
    await writeFile(join(home, "secrets.env"), "GHOSTRAIL_BOARD_TOKEN=secrets-token\n", "utf8");
    await writeDashboardUnit(
      renderDashboardUnit("/usr/bin/ghostrail", 5051, "0.0.0.0", undefined, true),
    );
    const cap = capture();

    const code = await cmdStatus([], cap.streams, env(), fakeManager().manager);

    expect(code).toBe(0);
    expect(cap.text()).toContain("http://127.0.0.1:5051/?token=secrets-token\n");
  });

  it("ignores interactive shell GHOSTRAIL_BOARD_TOKEN when a unit exists without Environment=GHOSTRAIL_BOARD_TOKEN", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: true }]);
    await writeDashboardUnit(
      renderDashboardUnit("/usr/bin/ghostrail", 5051, "127.0.0.1", undefined, false),
    );

    // Without secrets.env: shell env must not leak into the printed URL.
    const bareCap = capture();
    const bareCode = await cmdStatus(
      [],
      bareCap.streams,
      { ...env(), GHOSTRAIL_BOARD_TOKEN: "from-shell" },
      fakeManager().manager,
    );
    expect(bareCode).toBe(0);
    expect(bareCap.text()).toContain("http://127.0.0.1:5051/\n");
    expect(bareCap.text()).not.toContain("?token=");

    // With secrets.env: prints secrets.env token instead of shell env token.
    await writeFile(join(home, "secrets.env"), "GHOSTRAIL_BOARD_TOKEN=from-secrets\n", "utf8");
    const secretsCap = capture();
    const secretsCode = await cmdStatus(
      [],
      secretsCap.streams,
      { ...env(), GHOSTRAIL_BOARD_TOKEN: "from-shell" },
      fakeManager().manager,
    );
    expect(secretsCode).toBe(0);
    expect(secretsCap.text()).toContain("http://127.0.0.1:5051/?token=from-secrets\n");
    await expect(access(join(home, DASHBOARD_TOKEN_FILE))).rejects.toThrow();
  });

  it("prints the bare URL when a loopback unit omits GHOSTRAIL_BOARD_TOKEN even if a stale dashboard-token file exists", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: true }]);
    await writeFile(join(home, DASHBOARD_TOKEN_FILE), "stale-token\n", "utf8");
    await writeDashboardUnit(
      renderDashboardUnit("/usr/bin/ghostrail", 5051, "127.0.0.1", undefined, false),
    );
    const cap = capture();

    const code = await cmdStatus([], cap.streams, env(), fakeManager().manager);

    expect(code).toBe(0);
    expect(cap.text()).toContain("http://127.0.0.1:5051/\n");
    expect(cap.text()).not.toContain("?token=");
  });

  it("prints ?token= from secrets.env when the dashboard unit omits GHOSTRAIL_BOARD_TOKEN", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: true }]);
    await writeFile(join(home, "secrets.env"), "GHOSTRAIL_BOARD_TOKEN=from-secrets\n", "utf8");
    await writeDashboardUnit(
      renderDashboardUnit("/usr/bin/ghostrail", 5051, "127.0.0.1", undefined, false),
    );
    const cap = capture();

    const code = await cmdStatus([], cap.streams, env(), fakeManager().manager);

    expect(code).toBe(0);
    expect(cap.text()).toContain("http://127.0.0.1:5051/?token=from-secrets\n");
    await expect(access(join(home, DASHBOARD_TOKEN_FILE))).rejects.toThrow();
  });

  it("prints ?token= after a default cmdStart when no unit file is on disk, and never creates dashboard-token on a fresh home", async () => {
    await writeRegistryFile([{ name: "alpha", path: repoA, added: "2026-01-01", watch: true }]);

    // Fresh home: status prints bare URL and must not create dashboard-token.
    const freshCap = capture();
    const freshCode = await cmdStatus([], freshCap.streams, env(), fakeManager().manager);
    expect(freshCode).toBe(0);
    expect(freshCap.text()).toContain("http://127.0.0.1:5051/\n");
    expect(freshCap.text()).not.toContain("?token=");
    await expect(access(join(home, DASHBOARD_TOKEN_FILE))).rejects.toThrow();

    // After default cmdStart: status prints the persisted token URL.
    const startCap = capture();
    const startCode = await cmdStart(
      ["--all"],
      startCap.streams,
      env(),
      undefined,
      false,
      fakeManager().manager,
    );
    expect(startCode).toBe(0);
    const persisted = (await readFile(join(home, DASHBOARD_TOKEN_FILE), "utf8")).trim();

    const statusCap = capture();
    const statusCode = await cmdStatus([], statusCap.streams, env(), fakeManager().manager);
    expect(statusCode).toBe(0);
    expect(statusCap.text()).toContain(`http://127.0.0.1:5051/?token=${persisted}\n`);
  });
});
