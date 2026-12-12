import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExecOptions, ExecResult } from "../../src/backend/types.js";
import type { MultiSelectItem } from "../../src/cli/prompt.js";
import { renderRegistry } from "../../src/global/registry.js";
import {
  DASHBOARD_UNIT,
  type ManagerKind,
  type ServiceManager,
  stampUnit,
  unitName,
} from "../../src/service/index.js";
import {
  type UninstallComponent,
  type UninstallDeps,
  buildMultiSelectItems,
  inspectUninstall,
  parseUninstallFlags,
  resolveInitialSelection,
  runUninstall,
} from "../../src/uninstall/index.js";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    stdout: () => out.join(""),
    stderr: () => err.join(""),
  };
}

interface FakeServiceState {
  kind: ManagerKind;
  units: Map<string, { file: string; content: string }>;
  disabled: string[];
  removed: string[];
  reloaded: number;
  failDisableFor?: Set<string>;
}

function makeFakeManager(state: FakeServiceState): ServiceManager {
  return {
    kind: async () => state.kind,
    installRaw: async () => "written",
    install: async (spec) => ({
      outcome: "written",
      unit: unitName(spec.name, spec.repo),
      file: `/fake/${unitName(spec.name, spec.repo)}`,
    }),
    enable: async () => undefined,
    disable: async (unit) => {
      state.disabled.push(unit);
      if (state.failDisableFor?.has(unit)) return `failed to disable ${unit}`;
      return undefined;
    },
    remove: async (unit) => {
      state.removed.push(unit);
      state.units.delete(unit);
    },
    states: async () => new Map(),
    listUnits: async () => [...state.units.keys()],
    readUnit: async (unit) => state.units.get(unit),
    reload: async () => {
      state.reloaded++;
    },
  };
}

function ok(stdout = ""): ExecResult {
  return { exitCode: 0, stdout, stderr: "", timedOut: false, durationMs: 1 };
}

function fail(exitCode = 1, stderr = "failed"): ExecResult {
  return { exitCode, stdout: "", stderr, timedOut: false, durationMs: 1 };
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

describe("parseUninstallFlags and resolveInitialSelection", () => {
  it("leaves all component preferences unset by default and resolves defaults vs optionals", () => {
    const flags = parseUninstallFlags([]);
    expect(flags).toEqual({
      services: undefined,
      skill: undefined,
      cli: undefined,
      image: undefined,
      config: undefined,
      state: undefined,
      tag: "ghostrail-factory:local",
      yes: false,
      dryRun: false,
    });
    expect(resolveInitialSelection(flags)).toEqual({
      services: true,
      skill: true,
      cli: true,
      image: false,
      config: false,
      state: false,
    });
  });

  it("applies --data, --all, and --purge shorthands while letting negative flags always win", () => {
    const dataOnly = parseUninstallFlags(["--data"]);
    expect(dataOnly.config).toBe(true);
    expect(dataOnly.state).toBe(true);
    expect(dataOnly.image).toBeUndefined();

    const dataWithoutState = parseUninstallFlags(["--no-state", "--data"]);
    expect(dataWithoutState.config).toBe(true);
    expect(dataWithoutState.state).toBe(false);

    const noDataBeatsConfig = parseUninstallFlags(["--config", "--state", "--no-data"]);
    expect(noDataBeatsConfig.config).toBe(false);
    expect(noDataBeatsConfig.state).toBe(false);

    const purgeExceptConfig = parseUninstallFlags(["--no-config", "--purge"]);
    expect(resolveInitialSelection(purgeExceptConfig)).toEqual({
      services: true,
      skill: true,
      cli: true,
      image: true,
      config: false,
      state: true,
    });

    const allExceptCli = parseUninstallFlags(["--all", "--no-cli"]);
    expect(allExceptCli.cli).toBe(false);
    expect(allExceptCli.image).toBe(true);
  });

  it("parses --tag/-t with last valid occurrence winning and ignores empty or value-less tag", () => {
    expect(parseUninstallFlags(["-t", "custom:v1"]).tag).toBe("custom:v1");
    expect(parseUninstallFlags(["--tag", "keep:me", "--tag"]).tag).toBe("keep:me");
    expect(parseUninstallFlags(["--tag", "keep:me", "-t", ""]).tag).toBe("keep:me");
    expect(parseUninstallFlags(["-y", "--dry-run"]).yes).toBe(true);
    expect(parseUninstallFlags(["-y", "--dry-run"]).dryRun).toBe(true);
  });
});

describe("ghostrail uninstall end-to-end orchestration", () => {
  let root: string;
  let fakeHome: string;
  let xdgConfig: string;
  let xdgState: string;
  let npmRoot: string;
  let cwd: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "ghostrail-uninstall-test-"));
    fakeHome = join(root, "home");
    xdgConfig = join(root, "xdg-config");
    xdgState = join(root, "xdg-state");
    npmRoot = join(root, "npm-global");
    cwd = join(root, "repo");
    await mkdir(fakeHome, { recursive: true });
    await mkdir(xdgConfig, { recursive: true });
    await mkdir(xdgState, { recursive: true });
    await mkdir(npmRoot, { recursive: true });
    await mkdir(cwd, { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function baseEnv(): Record<string, string | undefined> {
    return {
      XDG_CONFIG_HOME: xdgConfig,
      XDG_STATE_HOME: xdgState,
    };
  }

  async function installSampleMachine(
    options: {
      withHandEditedUnit?: boolean;
      withForeignSkill?: boolean;
      withImage?: boolean;
      withGlobalNpm?: boolean;
      withConfig?: boolean;
      withState?: boolean;
    } = {},
  ): Promise<{
    serviceState: FakeServiceState;
    commandLog: string[][];
    runCommand: (argv: readonly string[], options?: ExecOptions) => Promise<ExecResult>;
    deps: UninstallDeps;
    configDir: string;
    stateDir: string;
    ghostrailSkillPath: string;
    foreignSkillPath: string;
  }> {
    const configDir = join(xdgConfig, "ghostrail");
    const stateDir = join(xdgState, "ghostrail");
    const unitDir = join(xdgConfig, "systemd", "user");

    if (options.withConfig !== false) {
      await mkdir(configDir, { recursive: true });
      await writeFile(join(configDir, "secrets.env"), "LINEAR_API_KEY=test\n", "utf8");
      await writeFile(
        join(configDir, "ghostrails.toml"),
        renderRegistry([
          {
            name: "alpha",
            repo: "github.com/org/alpha",
            path: "/work/alpha",
            added: "2026-12-01",
            watch: true,
          },
        ]),
        "utf8",
      );
    }

    if (options.withState !== false) {
      await mkdir(join(stateDir, "repos", "repo-alpha"), { recursive: true });
      await writeFile(join(stateDir, "repos", "repo-alpha", "runs.json"), "[]", "utf8");
    }

    // Install ghostrail skill for Claude + optional foreign skill.
    const ghostrailSkillPath = join(fakeHome, ".claude", "skills", "ghostrail");
    await mkdir(ghostrailSkillPath, { recursive: true });
    await writeFile(
      join(ghostrailSkillPath, "SKILL.md"),
      "---\nname: ghostrail\nversion: 0.26.0\n---\n# Ghostrail\n",
      "utf8",
    );

    const foreignSkillPath = join(fakeHome, ".codex", "skills", "ghostrail");
    if (options.withForeignSkill) {
      await mkdir(foreignSkillPath, { recursive: true });
      await writeFile(
        join(foreignSkillPath, "SKILL.md"),
        "---\nname: other-product\n---\n# Not ghostrail\n",
        "utf8",
      );
    }

    if (options.withGlobalNpm !== false) {
      await mkdir(join(npmRoot, "ghostrail"), { recursive: true });
    }

    const alphaUnit = unitName("alpha", "github.com/org/alpha");
    const units = new Map<string, { file: string; content: string }>([
      [
        DASHBOARD_UNIT,
        {
          file: join(unitDir, DASHBOARD_UNIT),
          content: stampUnit("[Unit]\nDescription=ghostrail dashboard\n"),
        },
      ],
      [
        alphaUnit,
        {
          file: join(unitDir, alphaUnit),
          content: options.withHandEditedUnit
            ? "[Unit]\nDescription=custom edited unit\n"
            : stampUnit("[Unit]\nDescription=ghostrail factory (alpha)\n"),
        },
      ],
    ]);

    const serviceState: FakeServiceState = {
      kind: "systemd",
      units,
      disabled: [],
      removed: [],
      reloaded: 0,
    };

    const commandLog: string[][] = [];
    let cliUninstalled = false;
    const runCommand = async (
      argv: readonly string[],
      _options?: ExecOptions,
    ): Promise<ExecResult> => {
      commandLog.push([...argv]);
      const [cmd, sub, sub2] = argv;
      if (cmd === "npm" && sub === "root" && sub2 === "-g") {
        return ok(`${npmRoot}\n`);
      }
      if (cmd === "which" && sub === "ghostrail") {
        return cliUninstalled || options.withGlobalNpm === false
          ? fail(1)
          : ok("/usr/local/bin/ghostrail\n");
      }
      if (cmd === "docker" && sub === "image" && sub2 === "inspect") {
        return options.withImage ? ok("[]\n") : fail(1, "No such image");
      }
      if (cmd === "docker" && sub === "rmi") {
        return options.withImage ? ok("Untagged\n") : fail(1, "No such image");
      }
      if (cmd === "npm" && sub === "uninstall" && sub2 === "-g") {
        cliUninstalled = true;
        return ok("removed 1 package\n");
      }
      return fail(1, `unexpected command: ${argv.join(" ")}`);
    };

    return {
      serviceState,
      commandLog,
      runCommand,
      configDir,
      stateDir,
      ghostrailSkillPath,
      foreignSkillPath,
      deps: {
        manager: makeFakeManager(serviceState),
        runCommand,
        homedir: fakeHome,
        platform: "linux",
        isTty: false,
      },
    };
  }

  it("reports nothing to uninstall on a clean machine without prompting", async () => {
    const askSpy = vi.fn(async () => []);
    const serviceState: FakeServiceState = {
      kind: "systemd",
      units: new Map(),
      disabled: [],
      removed: [],
      reloaded: 0,
    };
    const cap = capture();
    const code = await runUninstall([], cap.streams, baseEnv(), cwd, {
      manager: makeFakeManager(serviceState),
      runCommand: async () => fail(1),
      homedir: fakeHome,
      platform: "linux",
      isTty: true,
      askMultiSelect: askSpy,
    });

    expect(code).toBe(0);
    expect(cap.stdout()).toContain("nothing to uninstall");
    expect(askSpy).not.toHaveBeenCalled();
  });

  it("non-interactive default removes services, skill, and CLI (last), keeping config, state, and image", async () => {
    const fixture = await installSampleMachine({ withImage: true, withForeignSkill: true });
    const executionOrder: string[] = [];
    const baseMgr = makeFakeManager(fixture.serviceState);
    const trackingManager: ServiceManager = {
      ...baseMgr,
      disable: async (u) => {
        executionOrder.push(`disable:${u}`);
        return baseMgr.disable(u);
      },
      remove: async (u) => {
        executionOrder.push(`remove:${u}`);
        return baseMgr.remove(u);
      },
    };
    const origRun = fixture.runCommand;
    const trackingRun = async (argv: readonly string[], opts?: ExecOptions) => {
      if (argv[0] === "npm" && argv[1] === "uninstall") executionOrder.push("npm:uninstall");
      return origRun(argv, opts);
    };

    const cap = capture();
    const code = await runUninstall([], cap.streams, baseEnv(), cwd, {
      ...fixture.deps,
      manager: trackingManager,
      runCommand: trackingRun,
    });

    expect(code).toBe(0);
    expect(fixture.serviceState.reloaded).toBe(1);
    expect(fixture.serviceState.removed).toContain(DASHBOARD_UNIT);
    expect(fixture.serviceState.removed).toContain(unitName("alpha", "github.com/org/alpha"));
    // CLI uninstall runs strictly last.
    expect(executionOrder.at(-1)).toBe("npm:uninstall");
    // Ghostrail skill removed, foreign skill untouched.
    expect(await exists(fixture.ghostrailSkillPath)).toBe(false);
    expect(await exists(fixture.foreignSkillPath)).toBe(true);
    // Optional data kept by default.
    expect(await exists(fixture.configDir)).toBe(true);
    expect(await exists(fixture.stateDir)).toBe(true);
    expect(fixture.commandLog.some((cmd) => cmd[0] === "docker" && cmd[1] === "rmi")).toBe(false);
    // Summary notes kept items and untouched repos.
    expect(cap.stdout()).toContain("Kept:");
    expect(cap.stdout()).toContain("--purge");
    expect(cap.stdout()).toContain("Repo files left untouched");
    expect(cap.stdout()).toContain("/work/alpha");
  });

  it("stops hand-edited systemd units without deleting their unit files", async () => {
    const fixture = await installSampleMachine({ withHandEditedUnit: true });
    const alphaUnit = unitName("alpha", "github.com/org/alpha");
    const cap = capture();

    const code = await runUninstall(["--yes"], cap.streams, baseEnv(), cwd, fixture.deps);

    expect(code).toBe(0);
    expect(fixture.serviceState.disabled).toContain(alphaUnit);
    expect(fixture.serviceState.removed).not.toContain(alphaUnit);
    expect(fixture.serviceState.removed).toContain(DASHBOARD_UNIT);
    expect(cap.stdout()).toContain(`kept     ${alphaUnit}`);
    expect(cap.stdout()).toContain("hand-edited");
  });

  it("presents a TTY multiselect with defaults selected and optionals unselected, honoring toggles and cancel", async () => {
    const fixture = await installSampleMachine({ withImage: true });

    // 1. Cancel removes nothing.
    let capturedItems: readonly MultiSelectItem<UninstallComponent>[] = [];
    const capCancel = capture();
    const cancelCode = await runUninstall([], capCancel.streams, baseEnv(), cwd, {
      ...fixture.deps,
      isTty: true,
      askMultiSelect: async (_title, items) => {
        capturedItems = items as readonly MultiSelectItem<UninstallComponent>[];
        return undefined;
      },
    });
    expect(cancelCode).toBe(0);
    expect(capCancel.stdout()).toContain("uninstall cancelled");
    expect(capturedItems.map((i) => [i.id, i.selected])).toEqual([
      ["services", true],
      ["skill", true],
      ["cli", true],
      ["image", false],
      ["config", false],
      ["state", false],
    ]);
    expect(await exists(fixture.ghostrailSkillPath)).toBe(true);

    // 2. Confirm with empty selection removes nothing.
    const capEmpty = capture();
    const emptyCode = await runUninstall([], capEmpty.streams, baseEnv(), cwd, {
      ...fixture.deps,
      isTty: true,
      askMultiSelect: async () => [],
    });
    expect(emptyCode).toBe(0);
    expect(capEmpty.stdout()).toContain("nothing selected; nothing removed");
    expect(await exists(fixture.ghostrailSkillPath)).toBe(true);

    // 3. Confirm with image + config toggled on removes only those.
    const capPick = capture();
    const pickCode = await runUninstall([], capPick.streams, baseEnv(), cwd, {
      ...fixture.deps,
      isTty: true,
      askMultiSelect: async <K extends string>() => ["image", "config"] as K[],
    });
    expect(pickCode).toBe(0);
    expect(fixture.commandLog.some((cmd) => cmd[0] === "docker" && cmd[1] === "rmi")).toBe(true);
    expect(await exists(fixture.configDir)).toBe(false);
    expect(await exists(fixture.stateDir)).toBe(true);
    expect(await exists(fixture.ghostrailSkillPath)).toBe(true);
  });

  it("--dry-run prints the removal plan without prompting or modifying anything", async () => {
    const fixture = await installSampleMachine({ withImage: true });
    const askSpy = vi.fn(async () => []);
    const cap = capture();

    const code = await runUninstall(["--dry-run", "--purge"], cap.streams, baseEnv(), cwd, {
      ...fixture.deps,
      isTty: true,
      askMultiSelect: askSpy,
    });

    expect(code).toBe(0);
    expect(askSpy).not.toHaveBeenCalled();
    expect(cap.stdout()).toContain("Dry run");
    expect(cap.stdout()).toContain(DASHBOARD_UNIT);
    expect(cap.stdout()).toContain("ghostrail-factory:local");
    expect(cap.stdout()).toContain(fixture.configDir);
    expect(cap.stdout()).toContain(fixture.stateDir);
    expect(fixture.serviceState.disabled).toEqual([]);
    expect(await exists(fixture.ghostrailSkillPath)).toBe(true);
    expect(await exists(fixture.configDir)).toBe(true);
    expect(await exists(fixture.stateDir)).toBe(true);
  });

  it("preserves nested <GHOSTRAIL_HOME>/state when removing config without state", async () => {
    const ghostrailHome = join(root, "custom-home");
    const nestedState = join(ghostrailHome, "state");
    await mkdir(join(nestedState, "repos", "r1"), { recursive: true });
    await writeFile(join(ghostrailHome, "secrets.env"), "KEY=val\n", "utf8");
    await writeFile(join(ghostrailHome, "settings.toml"), "[factory]\n", "utf8");
    await writeFile(join(nestedState, "repos", "r1", "runs.json"), "[]", "utf8");

    const env = { GHOSTRAIL_HOME: ghostrailHome };
    const serviceState: FakeServiceState = {
      kind: "none",
      units: new Map(),
      disabled: [],
      removed: [],
      reloaded: 0,
    };
    const deps: UninstallDeps = {
      manager: makeFakeManager(serviceState),
      runCommand: async () => fail(1),
      homedir: fakeHome,
      platform: "linux",
      isTty: false,
    };

    const inventory = await inspectUninstall(env, cwd, "ghostrail-factory:local", deps);
    expect(inventory.stateNestedInConfig).toBe(true);
    expect(inventory.configEntries).toEqual(["secrets.env", "settings.toml"]);

    const cap = capture();
    const code = await runUninstall(
      ["--config", "--no-state", "--no-services", "--no-skill", "--no-cli", "--yes"],
      cap.streams,
      env,
      cwd,
      deps,
    );

    expect(code).toBe(0);
    expect(await exists(join(ghostrailHome, "secrets.env"))).toBe(false);
    expect(await exists(join(ghostrailHome, "settings.toml"))).toBe(false);
    expect(await exists(join(nestedState, "repos", "r1", "runs.json"))).toBe(true);
    expect(await readFile(join(nestedState, "repos", "r1", "runs.json"), "utf8")).toBe("[]");
  });

  it("skips services cleanly on non-systemd platforms and warns if another ghostrail remains on PATH", async () => {
    const serviceState: FakeServiceState = {
      kind: "launchd",
      units: new Map(),
      disabled: [],
      removed: [],
      reloaded: 0,
    };
    const cap = capture();
    const code = await runUninstall(["--services", "--cli", "--yes"], cap.streams, baseEnv(), cwd, {
      manager: makeFakeManager(serviceState),
      runCommand: async (argv) => {
        if (argv[0] === "npm" && argv[1] === "root") return ok(`${npmRoot}\n`);
        if (argv[0] === "npm" && argv[1] === "uninstall") return ok("");
        if (argv[0] === "which" && argv[1] === "ghostrail") {
          return ok("/opt/homebrew/bin/ghostrail\n");
        }
        return fail(1);
      },
      homedir: fakeHome,
      platform: "darwin",
      isTty: false,
    });

    expect(code).toBe(0);
    expect(cap.stdout()).toContain("skipped  services (no supported service manager: launchd)");
    expect(cap.stdout()).toContain("ghostrail is still on PATH at /opt/homebrew/bin/ghostrail");
  });

  it("isolates failures so one failing step does not abort remaining steps and exits 1", async () => {
    const fixture = await installSampleMachine({ withImage: true });
    const origRun = fixture.runCommand;
    const cap = capture();

    const code = await runUninstall(["--purge", "--yes"], cap.streams, baseEnv(), cwd, {
      ...fixture.deps,
      runCommand: async (argv, opts) => {
        if (argv[0] === "docker" && argv[1] === "rmi") return fail(1, "image in use");
        return origRun(argv, opts);
      },
    });

    expect(code).toBe(1);
    expect(cap.stderr()).toContain("image ghostrail-factory:local: image in use");
    // Later steps still ran.
    expect(await exists(fixture.configDir)).toBe(false);
    expect(await exists(fixture.stateDir)).toBe(false);
    expect(fixture.commandLog.some((cmd) => cmd[0] === "npm" && cmd[1] === "uninstall")).toBe(true);
  });

  it("buildMultiSelectItems includes absent components only when explicitly opted in", async () => {
    const serviceState: FakeServiceState = {
      kind: "systemd",
      units: new Map(),
      disabled: [],
      removed: [],
      reloaded: 0,
    };
    const inventory = await inspectUninstall(baseEnv(), cwd, "ghostrail-factory:local", {
      manager: makeFakeManager(serviceState),
      runCommand: async () => fail(1),
      homedir: fakeHome,
      platform: "linux",
    });

    const defaultFlags = parseUninstallFlags([]);
    expect(
      buildMultiSelectItems(inventory, resolveInitialSelection(defaultFlags), defaultFlags),
    ).toEqual([]);

    const explicitImage = parseUninstallFlags(["--image"]);
    const items = buildMultiSelectItems(
      inventory,
      resolveInitialSelection(explicitImage),
      explicitImage,
    );
    expect(items.map((i) => i.id)).toEqual(["image"]);
    expect(items[0]?.selected).toBe(true);
  });

  it("refuses to recursively delete unsafe root, home, parent-of-home, or cwd directories", async () => {
    await writeFile(join(fakeHome, "important.txt"), "keep", "utf8");
    await writeFile(join(cwd, "README.md"), "repo file", "utf8");
    const serviceState: FakeServiceState = {
      kind: "none",
      units: new Map(),
      disabled: [],
      removed: [],
      reloaded: 0,
    };
    const deps: UninstallDeps = {
      manager: makeFakeManager(serviceState),
      runCommand: async () => fail(1),
      homedir: fakeHome,
      platform: "linux",
      isTty: false,
    };

    // 1. GHOSTRAIL_HOME set to $HOME itself.
    const capHome = capture();
    expect(
      await runUninstall(
        ["--config", "--no-services", "--no-skill", "--no-cli", "--yes"],
        capHome.streams,
        { GHOSTRAIL_HOME: fakeHome },
        cwd,
        deps,
      ),
    ).toBe(1);
    expect(capHome.stderr()).toContain("refusing to delete unsafe config directory");
    expect(await exists(join(fakeHome, "important.txt"))).toBe(true);

    // 2. GHOSTRAIL_HOME set to a parent directory of $HOME (e.g. /home or /Users).
    const capParent = capture();
    expect(
      await runUninstall(
        ["--config", "--no-services", "--no-skill", "--no-cli", "--yes"],
        capParent.streams,
        { GHOSTRAIL_HOME: root },
        cwd,
        deps,
      ),
    ).toBe(1);
    expect(capParent.stderr()).toContain("refusing to delete unsafe config directory");
    expect(await exists(join(fakeHome, "important.txt"))).toBe(true);

    // 3. GHOSTRAIL_HOME set to "." (relative path resolving to cwd / repo root).
    const capCwd = capture();
    expect(
      await runUninstall(
        ["--config", "--no-services", "--no-skill", "--no-cli", "--yes"],
        capCwd.streams,
        { GHOSTRAIL_HOME: "." },
        cwd,
        deps,
      ),
    ).toBe(1);
    expect(capCwd.stderr()).toContain("refusing to delete unsafe config directory");
    expect(await exists(join(cwd, "README.md"))).toBe(true);
  });

  it("skips npm uninstall cleanly when ghostrail is installed via a non-npm manager on a machine without npm", async () => {
    const serviceState: FakeServiceState = {
      kind: "none",
      units: new Map(),
      disabled: [],
      removed: [],
      reloaded: 0,
    };
    const calls: string[][] = [];
    const cap = capture();
    const code = await runUninstall(["--yes"], cap.streams, baseEnv(), cwd, {
      manager: makeFakeManager(serviceState),
      runCommand: async (argv) => {
        calls.push([...argv]);
        if (argv[0] === "npm") return fail(127, "npm: not found");
        if (argv[0] === "which" && argv[1] === "ghostrail") {
          return ok("/home/user/.bun/bin/ghostrail\n");
        }
        return fail(1);
      },
      homedir: fakeHome,
      platform: "linux",
      isTty: false,
    });

    expect(code).toBe(0);
    expect(calls.some((c) => c[0] === "npm" && c[1] === "uninstall")).toBe(false);
    expect(cap.stdout()).toContain("skipped  global CLI (not installed via npm");
    expect(cap.stdout()).toContain("/home/user/.bun/bin/ghostrail");

    // Dry-run matches executeUninstall and does not promise npm uninstall -g.
    const capDry = capture();
    const dryCode = await runUninstall(["--dry-run"], capDry.streams, baseEnv(), cwd, {
      manager: makeFakeManager(serviceState),
      runCommand: async (argv) => {
        if (argv[0] === "npm") return fail(127, "npm: not found");
        if (argv[0] === "which" && argv[1] === "ghostrail") {
          return ok("/home/user/.bun/bin/ghostrail\n");
        }
        return fail(1);
      },
      homedir: fakeHome,
      platform: "linux",
      isTty: false,
    });
    expect(dryCode).toBe(0);
    expect(capDry.stdout()).toContain("skipped (not installed via npm");
    expect(capDry.stdout()).not.toContain("npm uninstall -g ghostrail");
  });

  it("keeps a generated unit file when disable fails, exits 1, and still runs remaining steps", async () => {
    const fixture = await installSampleMachine();
    const alphaUnit = unitName("alpha", "github.com/org/alpha");
    fixture.serviceState.failDisableFor = new Set([alphaUnit]);
    const cap = capture();

    const code = await runUninstall(["--yes"], cap.streams, baseEnv(), cwd, fixture.deps);

    expect(code).toBe(1);
    expect(cap.stderr()).toContain(`failed   ${alphaUnit}`);
    expect(fixture.serviceState.removed).not.toContain(alphaUnit);
    expect(fixture.serviceState.removed).toContain(DASHBOARD_UNIT);
    expect(await exists(fixture.ghostrailSkillPath)).toBe(false);
    expect(fixture.commandLog.some((cmd) => cmd[0] === "npm" && cmd[1] === "uninstall")).toBe(true);
  });
});
