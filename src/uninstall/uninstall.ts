import { readdir, rm } from "node:fs/promises";
import { homedir as osHomedir, tmpdir } from "node:os";
import { isAbsolute, join, parse, relative, resolve } from "node:path";
import process from "node:process";
import { spawnCollect } from "../backend/proc.js";
import type { ExecOptions, ExecResult } from "../backend/types.js";
import {
  type MultiSelectAsker,
  type MultiSelectItem,
  askMultiSelectOnTerminal,
} from "../cli/prompt.js";
import { entryKey } from "../global/registry.js";
import { stateHome } from "../global/state-dir.js";
import { GlobalStore, resolveGlobalDir } from "../global/store.js";
import { DEFAULT_FACTORY_IMAGE } from "../image/build.js";
import {
  DASHBOARD_UNIT,
  type ManagerKind,
  type ServiceManager,
  isGeneratedUnit,
  systemdManager,
  systemdUnitDir,
  unitName,
} from "../service/index.js";
import { listInstalledSkills, uninstallSkill } from "../skill/install.js";
import { type FsFacade, nodeFs } from "../vendor/skilltend/fsFacade.js";
import type { PathCtx } from "../vendor/skilltend/registry.js";

/** Removable machine-level components managed by `ghostrail uninstall`. */
export type UninstallComponent = "services" | "skill" | "cli" | "image" | "config" | "state";

/** Components selected by default when uninstalling Ghostrail. */
export const DEFAULT_UNINSTALL_COMPONENTS: readonly UninstallComponent[] = [
  "services",
  "skill",
  "cli",
];

/** Optional components unselected by default (user data and Docker image). */
export const OPTIONAL_UNINSTALL_COMPONENTS: readonly UninstallComponent[] = [
  "image",
  "config",
  "state",
];

const ALL_COMPONENTS: readonly UninstallComponent[] = [
  ...DEFAULT_UNINSTALL_COMPONENTS,
  ...OPTIONAL_UNINSTALL_COMPONENTS,
];

/** Parsed CLI flags for `ghostrail uninstall`. */
export interface UninstallFlags {
  services: boolean | undefined;
  skill: boolean | undefined;
  cli: boolean | undefined;
  image: boolean | undefined;
  config: boolean | undefined;
  state: boolean | undefined;
  tag: string;
  yes: boolean;
  dryRun: boolean;
}

/** Minimal stream sink shared with CLI command handlers. */
export interface UninstallStreams {
  out: (text: string) => void;
  err: (text: string) => void;
}

/** One discovered systemd unit file on disk. */
export interface DiscoveredUnit {
  unit: string;
  file: string;
}

/** One registered repository read from `ghostrails.toml`. */
export interface RegisteredRepo {
  name: string;
  path: string;
}

/** Read-only snapshot of everything Ghostrail has installed on this machine. */
export interface UninstallInventory {
  managerKind: ManagerKind;
  generatedUnits: DiscoveredUnit[];
  handEditedUnits: DiscoveredUnit[];
  skillPaths: string[];
  npmRoot: string | undefined;
  npmGlobalInstalled: boolean;
  cliOnPath: string | undefined;
  imageTag: string;
  imagePresent: boolean;
  globalDir: string;
  configPresent: boolean;
  configEntries: string[];
  stateDir: string;
  statePresent: boolean;
  stateRepoCount: number;
  stateNestedInConfig: boolean;
  nestedStateSegment: string | undefined;
  registeredRepos: RegisteredRepo[];
  registryMalformed: boolean;
}

/** Injectable dependencies so tests never touch the host machine. */
export interface UninstallDeps {
  manager?: ServiceManager;
  fs?: FsFacade;
  runCommand?: (argv: readonly string[], options?: ExecOptions) => Promise<ExecResult>;
  homedir?: string;
  platform?: NodeJS.Platform;
  isTty?: boolean;
  askMultiSelect?: MultiSelectAsker;
}

const GHOSTRAIL_UNIT_RE = /^ghostrail-[A-Za-z0-9._-]+\.service$/;

function isSameOrAncestor(candidate: string, protectedPath: string): boolean {
  const rel = relative(candidate, protectedPath);
  return rel.length === 0 || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * True if `target` is safe to recursively delete as a ghostrail config or
 * state directory. Refuses filesystem roots, `$HOME` and any ancestor of
 * `$HOME`, `cwd` and any ancestor of `cwd`, standard XDG parent directories
 * (`~/.config`, `~/.local`, `~/.local/state`), and any extra protected path
 * (such as registered repo checkouts) or their ancestors.
 */
export function isSafeToRemoveDir(
  target: string,
  home: string,
  cwd?: string,
  extraProtectedPaths: readonly string[] = [],
): boolean {
  const resolved = cwd !== undefined && cwd.length > 0 ? resolve(cwd, target) : resolve(target);
  const root = parse(resolved).root;
  if (resolved === root) return false;
  const resolvedHome = resolve(home);
  if (isSameOrAncestor(resolved, resolvedHome)) return false;
  if (cwd !== undefined && cwd.length > 0 && isSameOrAncestor(resolved, resolve(cwd))) {
    return false;
  }
  const protectedDirs = new Set([
    resolve(resolvedHome, ".config"),
    resolve(resolvedHome, ".local"),
    resolve(resolvedHome, ".local", "state"),
  ]);
  if (protectedDirs.has(resolved)) return false;
  for (const extra of extraProtectedPaths) {
    if (extra.length > 0 && isSameOrAncestor(resolved, resolve(extra))) return false;
  }
  return true;
}

/**
 * Parse flags for `ghostrail uninstall`.
 *
 * Negative flags always win over positive flags regardless of order, including
 * across group shorthands (`--data`/`--no-data`, `--all`/`--purge`). Tag flags
 * follow `parseImageFlags`: empty or value-less values are ignored and the last
 * valid tag wins.
 */
export function parseUninstallFlags(argv: readonly string[]): UninstallFlags {
  const seen = new Set<string>();
  let tag = DEFAULT_FACTORY_IMAGE;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    const next = argv[i + 1];
    if ((arg === "--tag" || arg === "-t") && next !== undefined && next.length > 0) {
      tag = next;
      i++;
      continue;
    }
    if (arg === "--tag" || arg === "-t") {
      // Value-less or empty tag flag: ignore without touching earlier valid tags.
      continue;
    }
    seen.add(arg);
  }

  const hasAll = seen.has("--all") || seen.has("--purge");
  const hasData = seen.has("--data");
  const hasNoData = seen.has("--no-data");

  const decide = (component: UninstallComponent): boolean | undefined => {
    const isData = component === "config" || component === "state";
    if (seen.has(`--no-${component}`) || (isData && hasNoData)) return false;
    if (seen.has(`--${component}`) || (isData && hasData) || hasAll) return true;
    return undefined;
  };

  return {
    services: decide("services"),
    skill: decide("skill"),
    cli: decide("cli"),
    image: decide("image"),
    config: decide("config"),
    state: decide("state"),
    tag,
    yes: seen.has("--yes") || seen.has("-y"),
    dryRun: seen.has("--dry-run"),
  };
}

/**
 * Resolve unset flags to component defaults: default components start selected,
 * optional components start unselected.
 */
export function resolveInitialSelection(
  flags: UninstallFlags,
): Record<UninstallComponent, boolean> {
  return {
    services: flags.services ?? true,
    skill: flags.skill ?? true,
    cli: flags.cli ?? true,
    image: flags.image ?? false,
    config: flags.config ?? false,
    state: flags.state ?? false,
  };
}

function isPresent(inventory: UninstallInventory, component: UninstallComponent): boolean {
  switch (component) {
    case "services":
      return inventory.generatedUnits.length > 0 || inventory.handEditedUnits.length > 0;
    case "skill":
      return inventory.skillPaths.length > 0;
    case "cli":
      return inventory.npmGlobalInstalled || inventory.cliOnPath !== undefined;
    case "image":
      return inventory.imagePresent;
    case "config":
      return inventory.configPresent;
    case "state":
      return inventory.statePresent;
  }
}

function componentLabel(component: UninstallComponent): string {
  switch (component) {
    case "services":
      return "Background services";
    case "skill":
      return "Global /ghostrail skill";
    case "cli":
      return "Global CLI";
    case "image":
      return "Factory container image";
    case "config":
      return "Global config & secrets";
    case "state":
      return "Global run state";
  }
}

function componentDetail(inventory: UninstallInventory, component: UninstallComponent): string {
  switch (component) {
    case "services": {
      const total = inventory.generatedUnits.length + inventory.handEditedUnits.length;
      if (total === 0) {
        return inventory.managerKind === "systemd"
          ? "none installed"
          : `unsupported service manager (${inventory.managerKind})`;
      }
      const noun = total === 1 ? "unit" : "units";
      const suffix =
        inventory.handEditedUnits.length > 0
          ? `, ${inventory.handEditedUnits.length} hand-edited (stopped only)`
          : "";
      return `${total} systemd ${noun}${suffix}`;
    }
    case "skill": {
      const count = inventory.skillPaths.length;
      if (count === 0) return "none installed";
      return `${count} installed`;
    }
    case "cli": {
      if (inventory.npmGlobalInstalled) return "npm uninstall -g ghostrail";
      if (inventory.cliOnPath !== undefined) return `on PATH at ${inventory.cliOnPath} (not npm)`;
      return "not installed via npm";
    }
    case "image":
      return inventory.imagePresent ? inventory.imageTag : `${inventory.imageTag} (not found)`;
    case "config": {
      if (!inventory.configPresent) return `${inventory.globalDir} (not found)`;
      if (inventory.configEntries.length === 0) return inventory.globalDir;
      const preview = inventory.configEntries.slice(0, 4).join(", ");
      const more =
        inventory.configEntries.length > 4 ? `, +${inventory.configEntries.length - 4} more` : "";
      return `${inventory.globalDir} (${preview}${more})`;
    }
    case "state": {
      if (!inventory.statePresent) return `${inventory.stateDir} (not found)`;
      if (inventory.stateRepoCount > 0) {
        const noun = inventory.stateRepoCount === 1 ? "repo" : "repos";
        return `${inventory.stateDir} (${inventory.stateRepoCount} ${noun})`;
      }
      return inventory.stateDir;
    }
  }
}

/**
 * Build the ordered checklist of components to display in the multiselect or
 * apply non-interactively. Includes every component detected as present on the
 * machine plus any component explicitly opted into via CLI flags.
 */
export function buildMultiSelectItems(
  inventory: UninstallInventory,
  selection: Record<UninstallComponent, boolean>,
  flags?: UninstallFlags,
): MultiSelectItem<UninstallComponent>[] {
  const items: MultiSelectItem<UninstallComponent>[] = [];
  for (const component of ALL_COMPONENTS) {
    const explicitlyOptedIn =
      flags !== undefined
        ? flags[component] === true
        : OPTIONAL_UNINSTALL_COMPONENTS.includes(component) && selection[component];
    if (!isPresent(inventory, component) && !explicitlyOptedIn) continue;
    items.push({
      id: component,
      label: componentLabel(component),
      detail: componentDetail(inventory, component),
      selected: selection[component],
    });
  }
  return items;
}

function firstNonEmptyLine(text: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return undefined;
}

async function probeCliOnPath(
  runCommand: (argv: readonly string[], options?: ExecOptions) => Promise<ExecResult>,
  platform: NodeJS.Platform,
): Promise<string | undefined> {
  const locator = platform === "win32" ? "where" : "which";
  const result = await runCommand([locator, "ghostrail"], { timeoutMs: 5_000 });
  if (result.exitCode !== 0) return undefined;
  return firstNonEmptyLine(result.stdout);
}

/**
 * Read-only inspection of everything Ghostrail has installed on this machine.
 * Never mutates files, units, Docker images, or npm packages.
 */
export async function inspectUninstall(
  env: Record<string, string | undefined>,
  cwd: string,
  tag: string,
  deps: UninstallDeps = {},
): Promise<UninstallInventory> {
  const home = deps.homedir ?? osHomedir();
  const platform = deps.platform ?? process.platform;
  const fs = deps.fs ?? nodeFs;
  const runCommand = deps.runCommand ?? spawnCollect;
  const manager = deps.manager ?? systemdManager(env as NodeJS.ProcessEnv);

  const globalEnv = {
    ...(env.GHOSTRAIL_HOME === undefined ? {} : { GHOSTRAIL_HOME: env.GHOSTRAIL_HOME }),
    ...(env.XDG_CONFIG_HOME === undefined ? {} : { XDG_CONFIG_HOME: env.XDG_CONFIG_HOME }),
    ...(env.XDG_STATE_HOME === undefined ? {} : { XDG_STATE_HOME: env.XDG_STATE_HOME }),
  };
  const globalDir = resolve(cwd, resolveGlobalDir(globalEnv, home));
  const stateDir = resolve(cwd, stateHome(globalEnv, home));

  // Check whether stateDir is nested inside globalDir (the $GHOSTRAIL_HOME layout).
  const relState = relative(resolve(globalDir), resolve(stateDir));
  const stateNestedInConfig =
    relState.length > 0 && !relState.startsWith("..") && !isAbsolute(relState);
  const nestedStateSegment = stateNestedInConfig ? relState.split(/[/\\]/)[0] : undefined;

  // Read registry before any deletion so we can both find units and report repo files.
  const store = new GlobalStore(globalDir);
  const rawRegistry = await store.readRegistry();
  const registryMalformed = rawRegistry === undefined;
  const registeredRepos: RegisteredRepo[] = (rawRegistry ?? []).map((entry) => ({
    name: entry.name,
    path: entry.path,
  }));

  // 1. Services discovery.
  const managerKind = await manager.kind();
  const generatedUnits: DiscoveredUnit[] = [];
  const handEditedUnits: DiscoveredUnit[] = [];
  if (managerKind === "systemd") {
    const candidateNames = new Set<string>([DASHBOARD_UNIT]);
    for (const entry of rawRegistry ?? []) {
      candidateNames.add(unitName(entry.name, entryKey(entry)));
      candidateNames.add(unitName(entry.name, entry.path));
    }
    const listedSet = new Set<string>();
    if (manager.listUnits !== undefined) {
      try {
        for (const listed of await manager.listUnits()) {
          if (GHOSTRAIL_UNIT_RE.test(listed) && !listed.includes("..")) {
            candidateNames.add(listed);
            listedSet.add(listed);
          }
        }
      } catch {
        // Best-effort scan; registry and dashboard candidates still checked.
      }
    }

    const sortedCandidates = [...candidateNames].sort();
    for (const unit of sortedCandidates) {
      if (manager.readUnit !== undefined) {
        const read = await manager.readUnit(unit);
        if (read === undefined) continue;
        if (isGeneratedUnit(read.content)) {
          generatedUnits.push({ unit, file: read.file });
        } else {
          handEditedUnits.push({ unit, file: read.file });
        }
      } else if (listedSet.has(unit)) {
        generatedUnits.push({
          unit,
          file: join(systemdUnitDir(env as NodeJS.ProcessEnv), unit),
        });
      }
    }
  }

  // 2. Global skill discovery.
  const ctx: PathCtx = { home, cwd, env };
  let skillPaths: string[] = [];
  try {
    const found = await listInstalledSkills(ctx, "global", fs);
    skillPaths = found.map((target) => target.path);
  } catch {
    skillPaths = [];
  }

  // 3. Global CLI discovery (npm root -g + PATH lookup).
  const npm = platform === "win32" ? "npm.cmd" : "npm";
  const rootResult = await runCommand([npm, "root", "-g"], { cwd: tmpdir(), timeoutMs: 10_000 });
  const npmRoot = rootResult.exitCode === 0 ? firstNonEmptyLine(rootResult.stdout) : undefined;
  let npmGlobalInstalled = false;
  if (npmRoot !== undefined) {
    npmGlobalInstalled = (await fs.lstat(join(npmRoot, "ghostrail"))) !== null;
  }
  const cliOnPath = await probeCliOnPath(runCommand, platform);

  // 4. Factory container image discovery.
  const imageResult = await runCommand(["docker", "image", "inspect", tag], { timeoutMs: 5_000 });
  const imagePresent = imageResult.exitCode === 0;

  // 5. Global config directory discovery.
  let configEntries: string[] = [];
  let configDirExists = false;
  try {
    const entries = await readdir(globalDir);
    configDirExists = true;
    configEntries = entries
      .filter((entry) => !(stateNestedInConfig && entry === nestedStateSegment))
      .sort();
  } catch {
    configDirExists = false;
  }
  const configPresent = stateNestedInConfig ? configEntries.length > 0 : configDirExists;

  // 6. Global state directory discovery.
  let statePresent = false;
  let stateRepoCount = 0;
  try {
    await readdir(stateDir);
    statePresent = true;
    try {
      const repos = await readdir(join(stateDir, "repos"));
      stateRepoCount = repos.length;
    } catch {
      stateRepoCount = 0;
    }
  } catch {
    statePresent = false;
  }

  return {
    managerKind,
    generatedUnits,
    handEditedUnits,
    skillPaths,
    npmRoot,
    npmGlobalInstalled,
    cliOnPath,
    imageTag: tag,
    imagePresent,
    globalDir,
    configPresent,
    configEntries,
    stateDir,
    statePresent,
    stateRepoCount,
    stateNestedInConfig,
    nestedStateSegment,
    registeredRepos,
    registryMalformed,
  };
}

/** Render a human-readable dry-run plan without modifying anything. */
export function renderDryRunPlan(
  inventory: UninstallInventory,
  selected: ReadonlySet<UninstallComponent>,
): string {
  const lines: string[] = ["Dry run (nothing will be removed):", ""];

  lines.push("Would remove:");
  const wouldRemove: string[] = [];
  if (selected.has("services")) {
    if (inventory.managerKind !== "systemd") {
      wouldRemove.push(
        `  services: skipped (no supported service manager: ${inventory.managerKind})`,
      );
    } else if (inventory.generatedUnits.length === 0 && inventory.handEditedUnits.length === 0) {
      wouldRemove.push("  services: none installed");
    } else {
      for (const u of inventory.generatedUnits) {
        wouldRemove.push(`  service   ${u.unit} (stop, disable, delete ${u.file})`);
      }
      for (const u of inventory.handEditedUnits) {
        wouldRemove.push(
          `  service   ${u.unit} (stop & disable only; hand-edited file kept at ${u.file})`,
        );
      }
    }
  }
  if (selected.has("skill")) {
    if (inventory.skillPaths.length === 0) {
      wouldRemove.push("  skill     none installed");
    } else {
      for (const p of inventory.skillPaths) {
        wouldRemove.push(`  skill     ${p}`);
      }
    }
  }
  if (selected.has("image")) {
    if (inventory.imagePresent) {
      wouldRemove.push(`  image     ${inventory.imageTag} (docker rmi)`);
    } else {
      wouldRemove.push(`  image     ${inventory.imageTag} (not found)`);
    }
  }
  if (selected.has("config")) {
    if (!inventory.configPresent) {
      wouldRemove.push(`  config    ${inventory.globalDir} (not found)`);
    } else if (inventory.stateNestedInConfig && !selected.has("state")) {
      wouldRemove.push(
        `  config    entries in ${inventory.globalDir} (keeping ${inventory.stateDir})`,
      );
    } else {
      wouldRemove.push(`  config    ${inventory.globalDir}`);
    }
  }
  if (selected.has("state")) {
    if (inventory.statePresent) {
      wouldRemove.push(`  state     ${inventory.stateDir}`);
    } else {
      wouldRemove.push(`  state     ${inventory.stateDir} (not found)`);
    }
  }
  if (selected.has("cli")) {
    if (inventory.npmGlobalInstalled) {
      wouldRemove.push("  cli       npm uninstall -g ghostrail");
    } else if (inventory.cliOnPath !== undefined) {
      wouldRemove.push(
        `  cli       skipped (not installed via npm; found on PATH at ${inventory.cliOnPath}, remove with its package manager)`,
      );
    } else {
      wouldRemove.push("  cli       skipped (not installed via npm)");
    }
  }

  if (wouldRemove.length === 0) {
    lines.push("  (nothing selected)");
  } else {
    lines.push(...wouldRemove);
  }

  const keptLines = renderKeptSummaryLines(inventory, selected);
  if (keptLines.length > 0) {
    lines.push("", ...keptLines);
  }

  const repoLines = renderUntouchedReposLines(inventory);
  if (repoLines.length > 0) {
    lines.push("", ...repoLines);
  }

  return `${lines.join("\n")}\n`;
}

function renderKeptSummaryLines(
  inventory: UninstallInventory,
  selected: ReadonlySet<UninstallComponent>,
): string[] {
  const kept: string[] = [];
  for (const component of ALL_COMPONENTS) {
    if (selected.has(component)) continue;
    if (!isPresent(inventory, component)) continue;
    kept.push(`  ${component.padEnd(9)} ${componentDetail(inventory, component)}`);
  }
  if (kept.length === 0) return [];
  return ["Kept:", ...kept, "  (run `ghostrail uninstall --purge` to remove everything)"];
}

function renderUntouchedReposLines(inventory: UninstallInventory): string[] {
  if (inventory.registeredRepos.length === 0) return [];
  const width = Math.max(...inventory.registeredRepos.map((r) => r.name.length));
  return [
    "Repo files left untouched (ghostrail.toml, prompts/, .ghostrail.env, .ghostrail-config):",
    ...inventory.registeredRepos.map((r) => `  ${r.name.padEnd(width)}  ${r.path}`),
  ];
}

/**
 * Execute removal of the selected components in fixed order, with `cli` always
 * last so the running binary's package directory is not deleted mid-command.
 */
export async function executeUninstall(
  inventory: UninstallInventory,
  selected: ReadonlySet<UninstallComponent>,
  streams: UninstallStreams,
  env: Record<string, string | undefined>,
  cwd: string,
  deps: UninstallDeps = {},
): Promise<number> {
  const home = deps.homedir ?? osHomedir();
  const platform = deps.platform ?? process.platform;
  const fs = deps.fs ?? nodeFs;
  const runCommand = deps.runCommand ?? spawnCollect;
  const manager = deps.manager ?? systemdManager(env as NodeJS.ProcessEnv);

  let failed = false;

  // 1. Services
  if (selected.has("services")) {
    if (inventory.managerKind !== "systemd") {
      streams.out(`  skipped  services (no supported service manager: ${inventory.managerKind})\n`);
    } else if (inventory.generatedUnits.length === 0 && inventory.handEditedUnits.length === 0) {
      streams.out("  skipped  services (none installed)\n");
    } else {
      const hasFactoryUnit =
        inventory.generatedUnits.some((u) => u.unit !== DASHBOARD_UNIT) ||
        inventory.handEditedUnits.some((u) => u.unit !== DASHBOARD_UNIT);
      if (hasFactoryUnit) {
        streams.out(
          "stopping services; a ghostrail mid-tick finishes its run first, which can take minutes\n",
        );
      }

      let removedAnyUnit = false;
      for (const { unit } of inventory.generatedUnits) {
        const error = await manager.disable(unit);
        if (error !== undefined) {
          streams.err(`  failed   ${unit}: ${error}\n`);
          failed = true;
          continue;
        }
        try {
          await manager.remove(unit);
          removedAnyUnit = true;
          streams.out(`  removed  ${unit}\n`);
        } catch (err) {
          streams.err(`  failed   ${unit}: ${err instanceof Error ? err.message : String(err)}\n`);
          failed = true;
        }
      }

      for (const { unit, file } of inventory.handEditedUnits) {
        const error = await manager.disable(unit);
        if (error !== undefined) {
          streams.err(`  failed   ${unit}: ${error}\n`);
          failed = true;
          continue;
        }
        streams.out(
          `  kept     ${unit} (stopped, hand-edited at ${file}; remove manually if unwanted)\n`,
        );
      }

      if (removedAnyUnit && manager.reload !== undefined) {
        try {
          await manager.reload();
        } catch {
          // Reload is best-effort; units are already disabled and removed.
        }
      }
    }
  }

  // 2. Global /ghostrail skill
  if (selected.has("skill")) {
    try {
      const ctx: PathCtx = { home, cwd, env };
      const removed = await uninstallSkill(ctx, "global", fs);
      if (removed.length === 0) {
        streams.out("  skipped  skill (no ghostrail skill installed)\n");
      } else {
        for (const p of removed) streams.out(`  removed  ${p}\n`);
      }
    } catch (err) {
      streams.err(`  failed   skill: ${err instanceof Error ? err.message : String(err)}\n`);
      failed = true;
    }
  }

  // 3. Factory container image
  if (selected.has("image")) {
    if (!inventory.imagePresent) {
      streams.out(`  skipped  image ${inventory.imageTag} (not found)\n`);
    } else {
      const result = await runCommand(["docker", "rmi", inventory.imageTag], {
        timeoutMs: 60_000,
      });
      if (result.exitCode === 0) {
        streams.out(`  removed  image ${inventory.imageTag}\n`);
      } else {
        const detail = `${result.stderr}${result.stdout}`.trim() || `exit ${result.exitCode}`;
        streams.err(`  failed   image ${inventory.imageTag}: ${detail}\n`);
        failed = true;
      }
    }
  }

  const protectedRepoPaths = inventory.registeredRepos.map((repo) => repo.path);

  // 4. Global config directory
  if (selected.has("config")) {
    if (!inventory.configPresent) {
      streams.out(`  skipped  ${inventory.globalDir} (not found)\n`);
    } else if (!isSafeToRemoveDir(inventory.globalDir, home, cwd, protectedRepoPaths)) {
      streams.err(`  failed   refusing to delete unsafe config directory ${inventory.globalDir}\n`);
      failed = true;
    } else if (inventory.stateNestedInConfig && !selected.has("state")) {
      try {
        const entries = await readdir(inventory.globalDir);
        for (const entry of entries) {
          if (entry === inventory.nestedStateSegment) continue;
          await rm(join(inventory.globalDir, entry), { recursive: true, force: true });
        }
        streams.out(
          `  removed  config files in ${inventory.globalDir} (kept ${inventory.stateDir})\n`,
        );
      } catch (err) {
        streams.err(
          `  failed   ${inventory.globalDir}: ${err instanceof Error ? err.message : String(err)}\n`,
        );
        failed = true;
      }
    } else {
      try {
        await rm(inventory.globalDir, { recursive: true, force: true });
        streams.out(`  removed  ${inventory.globalDir}\n`);
      } catch (err) {
        streams.err(
          `  failed   ${inventory.globalDir}: ${err instanceof Error ? err.message : String(err)}\n`,
        );
        failed = true;
      }
    }
  }

  // 5. Global state directory
  if (selected.has("state")) {
    if (!inventory.statePresent) {
      streams.out(`  skipped  ${inventory.stateDir} (not found)\n`);
    } else if (!isSafeToRemoveDir(inventory.stateDir, home, cwd, protectedRepoPaths)) {
      streams.err(`  failed   refusing to delete unsafe state directory ${inventory.stateDir}\n`);
      failed = true;
    } else {
      try {
        await rm(inventory.stateDir, { recursive: true, force: true });
        streams.out(`  removed  ${inventory.stateDir}\n`);
      } catch (err) {
        streams.err(
          `  failed   ${inventory.stateDir}: ${err instanceof Error ? err.message : String(err)}\n`,
        );
        failed = true;
      }
    }
  }

  // 6. Global CLI (always last so the running binary's install directory stays intact until now).
  if (selected.has("cli")) {
    if (!inventory.npmGlobalInstalled) {
      if (inventory.cliOnPath !== undefined) {
        streams.out(
          `  skipped  global CLI (not installed via npm; ghostrail is still on PATH at ${inventory.cliOnPath}, remove it with the package manager that installed it)\n`,
        );
      } else {
        streams.out("  skipped  global CLI (not installed via npm)\n");
      }
    } else {
      const npm = platform === "win32" ? "npm.cmd" : "npm";
      const result = await runCommand([npm, "uninstall", "-g", "ghostrail"], {
        cwd: tmpdir(),
        timeoutMs: 60_000,
      });
      if (result.exitCode !== 0) {
        streams.err(
          `  failed   global CLI (npm exited ${result.exitCode}). Uninstall manually with: npm uninstall -g ghostrail\n`,
        );
        failed = true;
      } else {
        streams.out("  removed  global CLI (ghostrail)\n");
        const remaining = await probeCliOnPath(runCommand, platform);
        if (remaining !== undefined) {
          streams.out(
            `  note     ghostrail is still on PATH at ${remaining} (installed via another package manager or Node version)\n`,
          );
        }
      }
    }
  }

  const keptLines = renderKeptSummaryLines(inventory, selected);
  if (keptLines.length > 0) {
    streams.out(`\n${keptLines.join("\n")}\n`);
  }

  const repoLines = renderUntouchedReposLines(inventory);
  if (repoLines.length > 0) {
    streams.out(`\n${repoLines.join("\n")}\n`);
  }

  return failed ? 1 : 0;
}

/**
 * Full `ghostrail uninstall` orchestrator: parse flags, inspect the machine,
 * handle `--dry-run` or interactive multiselect (or non-interactive defaults),
 * and remove the confirmed components.
 */
export async function runUninstall(
  argv: readonly string[],
  streams: UninstallStreams,
  env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
  deps: UninstallDeps = {},
): Promise<number> {
  const flags = parseUninstallFlags(argv);
  const initialSelection = resolveInitialSelection(flags);
  const inventory = await inspectUninstall(env, cwd, flags.tag, deps);

  if (inventory.registryMalformed) {
    streams.err(`  note     could not parse ${join(inventory.globalDir, "ghostrails.toml")}\n`);
  }

  const items = buildMultiSelectItems(inventory, initialSelection, flags);
  if (items.length === 0) {
    streams.out("nothing to uninstall\n");
    const repoLines = renderUntouchedReposLines(inventory);
    if (repoLines.length > 0) {
      streams.out(`\n${repoLines.join("\n")}\n`);
    }
    return 0;
  }

  if (flags.dryRun) {
    const selected = new Set<UninstallComponent>(
      items.filter((item) => item.selected).map((item) => item.id),
    );
    streams.out(renderDryRunPlan(inventory, selected));
    return 0;
  }

  const interactive = (deps.isTty ?? process.stdin.isTTY === true) && !flags.yes;
  let chosenIds: UninstallComponent[];
  if (interactive) {
    const ask = deps.askMultiSelect ?? askMultiSelectOnTerminal;
    const answer = await ask("Select Ghostrail components to remove:", items);
    if (answer === undefined) {
      streams.out("uninstall cancelled\n");
      return 0;
    }
    chosenIds = answer;
  } else {
    chosenIds = items.filter((item) => item.selected).map((item) => item.id);
  }

  if (chosenIds.length === 0) {
    streams.out("nothing selected; nothing removed\n");
    return 0;
  }

  return executeUninstall(inventory, new Set(chosenIds), streams, env, cwd, deps);
}
