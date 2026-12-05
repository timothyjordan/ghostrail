import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cmdLs,
  cmdStart,
  cmdStatus,
  cmdStop,
  dashboardDeps,
  resolveDisplayName,
} from "../../src/cli/commands.js";
import { collectViews } from "../../src/dashboard/server.js";
import {
  type Ghostrail,
  REGISTRY_FILE,
  parseRegistry,
  renderRegistry,
} from "../../src/global/registry.js";
import {
  DASHBOARD_UNIT,
  type ServiceManager,
  isUnitForIdentity,
  unitName,
} from "../../src/service/index.js";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    text: () => out.join(""),
    errText: () => err.join(""),
  };
}

function validToml(name: string): string {
  return [
    "[factory]",
    `name = ${JSON.stringify(name)}`,
    'base_branch = "main"',
    "",
    "[source]",
    'kind = "linear"',
    'team = "TJ"',
    "",
    "[agent]",
    'kind = "claude-code"',
    'prompt = "prompts/resolve-issue.md"',
    "",
  ].join("\n");
}

function fakeManager(opts: { existingUnits?: string[]; activeUnits?: string[] } = {}) {
  const calls = {
    installed: [] as string[],
    enabled: [] as string[],
    disabled: [] as string[],
    removed: [] as string[],
  };
  const active = new Set(opts.activeUnits ?? []);
  const manager: ServiceManager = {
    kind: async () => "systemd",
    install: async (spec) => {
      const unit = unitName(spec.name, spec.repo);
      calls.installed.push(unit);
      return { outcome: "written", unit, file: `/fake/${unit}` };
    },
    installRaw: async (unit) => {
      calls.installed.push(unit);
      return "written";
    },
    enable: async (unit) => {
      calls.enabled.push(unit);
      active.add(unit);
      return undefined;
    },
    disable: async (unit) => {
      calls.disabled.push(unit);
      active.delete(unit);
      return undefined;
    },
    remove: async (unit) => {
      calls.removed.push(unit);
    },
    states: async (units) => new Map(units.map((u) => [u, active.has(u) ? "active" : "inactive"])),
    listUnits: async () => [...(opts.existingUnits ?? [])],
  };
  return { manager, calls };
}

describe("isUnitForIdentity (TJ-1578)", () => {
  it("matches units for the same identity under any display name", () => {
    const id = "github.com/acme/testbotpro";
    expect(isUnitForIdentity(unitName("code", id), id)).toBe(true);
    expect(isUnitForIdentity(unitName("testbotpro", id), id)).toBe(true);
    expect(isUnitForIdentity(DASHBOARD_UNIT, id)).toBe(false);
    expect(isUnitForIdentity(unitName("testbotpro", "github.com/acme/other"), id)).toBe(false);
  });
});

describe("live display name resolution and rename handling (TJ-1578)", () => {
  let home: string;
  let repo: string;

  const env = () => ({ GHOSTRAIL_HOME: home }) as NodeJS.ProcessEnv;

  async function writeRegistryFile(entries: readonly Ghostrail[]): Promise<void> {
    await writeFile(join(home, REGISTRY_FILE), renderRegistry(entries), "utf8");
  }

  async function readEntries(): Promise<Ghostrail[]> {
    return parseRegistry(await readFile(join(home, REGISTRY_FILE), "utf8")) as Ghostrail[];
  }

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "ghostrail-tj1578-home-"));
    repo = await mkdtemp(join(tmpdir(), "ghostrail-tj1578-repo-"));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
    await rm(repo, { recursive: true, force: true });
  });

  it("reflects an edited [factory].name in ghostrail ls and the dashboard without editing the registry", async () => {
    await writeFile(join(repo, "ghostrail.toml"), validToml("testbotpro"), "utf8");
    const entry: Ghostrail = {
      name: "code-local",
      repo: "github.com/acme/testbotpro",
      path: repo,
      added: "2026-08-21",
      watch: true,
    };
    await writeRegistryFile([entry]);

    expect(await resolveDisplayName(entry)).toBe("testbotpro");

    const lsCap = capture();
    expect(await cmdLs([], lsCap.streams, env())).toBe(0);
    expect(lsCap.text()).toContain("testbotpro");
    expect(lsCap.text()).not.toContain("code-local");

    const { manager } = fakeManager();
    const views = await collectViews(dashboardDeps(env(), manager), [entry]);
    expect(views).toHaveLength(1);
    expect(views[0]?.name).toBe("testbotpro");
  });

  it("falls back to a usable name when ghostrail.toml is missing or unparseable", async () => {
    const entry: Ghostrail = {
      name: "saved-fallback",
      repo: "github.com/acme/missing-cfg",
      path: repo,
      added: "2026-08-21",
      watch: true,
    };
    await writeRegistryFile([entry]);

    // Missing ghostrail.toml
    expect(await resolveDisplayName(entry)).toBe("saved-fallback");
    const lsMissing = capture();
    expect(await cmdLs([], lsMissing.streams, env())).toBe(0);
    expect(lsMissing.text()).toContain("saved-fallback");

    // Unparseable ghostrail.toml
    await writeFile(join(repo, "ghostrail.toml"), "[factory\nname = broken\n", "utf8");
    expect(await resolveDisplayName(entry)).toBe("saved-fallback");
    const { manager } = fakeManager();
    const views = await collectViews(dashboardDeps(env(), manager), [entry]);
    expect(views[0]?.name).toBe("saved-fallback");
  });

  it("retires the old unit and any earlier renamed units when start runs after a rename", async () => {
    const repoId = "github.com/acme/testbotpro";
    await writeFile(join(repo, "ghostrail.toml"), validToml("testbotpro"), "utf8");
    await writeRegistryFile([
      {
        name: "code-local",
        repo: repoId,
        path: repo,
        added: "2026-08-21",
        watch: true,
      },
    ]);

    const oldUnit = unitName("code-local", repoId);
    const ancientUnit = unitName("earlier-name", repoId);
    const otherRepoUnit = unitName("other", "github.com/acme/other");
    const newUnit = unitName("testbotpro", repoId);

    const { manager, calls } = fakeManager({
      existingUnits: [oldUnit, ancientUnit, otherRepoUnit, DASHBOARD_UNIT],
      activeUnits: [oldUnit],
    });

    const code = await cmdStart(
      ["--yes", "--no-dashboard"],
      capture().streams,
      env(),
      undefined,
      false,
      manager,
    );
    expect(code).toBe(0);

    // Both old units for this repo are disabled and removed; unrelated units are untouched.
    expect(calls.disabled).toContain(oldUnit);
    expect(calls.removed).toContain(oldUnit);
    expect(calls.disabled).toContain(ancientUnit);
    expect(calls.removed).toContain(ancientUnit);
    expect(calls.disabled).not.toContain(otherRepoUnit);
    expect(calls.removed).not.toContain(otherRepoUnit);

    // New unit is installed and enabled, and the registry copy is refreshed.
    expect(calls.installed).toContain(newUnit);
    expect(calls.enabled).toContain(newUnit);
    expect((await readEntries())[0]?.name).toBe("testbotpro");
  });

  it("shows the new name in status and stops the old unit when stop runs before start", async () => {
    const repoId = "github.com/acme/testbotpro";
    await writeFile(join(repo, "ghostrail.toml"), validToml("testbotpro"), "utf8");
    await writeRegistryFile([
      {
        name: "code-local",
        repo: repoId,
        path: repo,
        added: "2026-08-21",
        watch: true,
      },
    ]);

    const oldUnit = unitName("code-local", repoId);
    const newUnit = unitName("testbotpro", repoId);
    const { manager, calls } = fakeManager({
      existingUnits: [oldUnit],
      activeUnits: [oldUnit],
    });

    const statusCap = capture();
    expect(await cmdStatus([], statusCap.streams, env(), manager)).toBe(0);
    expect(statusCap.text()).toContain("testbotpro");
    expect(statusCap.text()).toContain("active");

    const stopCap = capture();
    expect(
      await cmdStop(["--name", "testbotpro", "--no-dashboard"], stopCap.streams, env(), manager),
    ).toBe(0);
    expect(calls.disabled).toContain(newUnit);
    expect(calls.disabled).toContain(oldUnit);
  });
});
