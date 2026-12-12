import { chmod, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { spawnCollect } from "../backend/proc.js";
import {
  type UnitSpec,
  isGeneratedUnit,
  parseUnitStates,
  renderSystemdUnit,
  stampUnit,
  unitName,
} from "./unit.js";

/**
 * Talking to the platform's user service manager. Detection is deliberate:
 * "no service manager" and "a service manager this does not support yet" are
 * different answers and deserve different messages.
 */
export type ManagerKind = "systemd" | "launchd" | "none";

/** Which manager this platform offers, whether or not it is supported. */
export async function detectManager(): Promise<ManagerKind> {
  if (process.platform === "darwin") {
    const launchctl = await spawnCollect(["launchctl", "help"], { timeoutMs: 5_000 });
    // launchctl exits nonzero for `help`, so presence is what is being tested.
    return launchctl.exitCode === 127 ? "none" : "launchd";
  }
  const systemctl = await spawnCollect(["systemctl", "--user", "--version"], {
    timeoutMs: 5_000,
  });
  return systemctl.exitCode === 0 ? "systemd" : "none";
}

/** Where systemd looks for this user's units. */
export function systemdUnitDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  return join(base, "systemd", "user");
}

/** What `install` did with one unit, so the caller can report it honestly. */
export type InstallOutcome = "written" | "unchanged" | "hand-edited";

/**
 * Write a unit unless it is already right, or has been edited.
 *
 * An edited unit is never overwritten. Same instinct as `init --update`: a
 * customization is deliberate until proven otherwise, and silently reverting
 * one is the kind of thing that makes a tool untrustworthy.
 */
export async function installUnit(
  spec: UnitSpec,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ outcome: InstallOutcome; unit: string; file: string }> {
  const unit = unitName(spec.name, spec.repo);
  const file = join(systemdUnitDir(env), unit);
  const outcome = await writeUnitFile(file, renderSystemdUnit(spec), env);
  return { outcome, unit, file };
}

/**
 * Write a unit unless it is already right, or a human has edited it.
 *
 * Three cases, not two. Equality alone cannot tell "ghostrail wrote this and
 * the operator has since asked for a different interval" from "someone edited
 * this by hand", and treating the first as the second refused a change nobody
 * made. The provenance marker separates them.
 */
async function writeUnitFile(
  file: string,
  body: string,
  env: NodeJS.ProcessEnv,
): Promise<InstallOutcome> {
  const wanted = stampUnit(body);

  let current: string | undefined;
  try {
    current = await readFile(file, "utf8");
  } catch {
    current = undefined;
  }
  if (current === wanted) return "unchanged";
  // Ours and untouched, so replacing it destroys nothing even though the
  // content differs. This is the changed-flag case.
  if (current !== undefined && !isGeneratedUnit(current)) return "hand-edited";

  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, wanted, { encoding: "utf8", mode: 0o600 });
  await chmod(file, 0o600);
  return "written";
}

/** Run a systemctl user subcommand, returning its exit code and output. */
async function systemctl(args: readonly string[]): Promise<{ code: number; out: string }> {
  const result = await spawnCollect(["systemctl", "--user", ...args], { timeoutMs: 30_000 });
  return { code: result.exitCode, out: `${result.stdout}${result.stderr}` };
}

/** Reload the manager so a newly written unit is visible. */
export async function reload(): Promise<void> {
  await systemctl(["daemon-reload"]);
}

/** Enable and start a unit. Returns an error message, or undefined on success. */
export async function enableAndStart(unit: string): Promise<string | undefined> {
  const result = await systemctl(["enable", "--now", unit]);
  return result.code === 0 ? undefined : result.out.trim();
}

/**
 * Stop and disable a unit.
 *
 * This can genuinely take minutes: an in-flight tick is not interrupted, so the
 * manager waits out the current agent run. Callers should say so before this
 * starts rather than letting it look hung.
 */
export async function disableAndStop(unit: string): Promise<string | undefined> {
  const result = await systemctl(["disable", "--now", unit]);
  if (result.code === 0) return undefined;
  // A unit that was never installed is not a failure to stop. The goal is that
  // it is not running, and it is not. Reporting this as an error made `stop` on
  // a never-started ghostrail look broken.
  if (/does not exist|not loaded|no such file/i.test(result.out)) return undefined;
  return result.out.trim();
}

/** Remove a unit file. Absent is success: the goal is that it is not there. */
export async function removeUnit(
  unit: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  await rm(join(systemdUnitDir(env), unit), { force: true });
}

/** Active state per unit, for the units asked about. */
export async function unitStates(units: readonly string[]): Promise<Map<string, string>> {
  if (units.length === 0) return new Map();
  const result = await systemctl(["show", "--property=Id", "--property=ActiveState", ...units]);
  return parseUnitStates(result.out);
}

/** List unit file names present in the user's systemd unit directory. */
export async function listUserUnits(env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  try {
    return await readdir(systemdUnitDir(env));
  } catch {
    return [];
  }
}

/** Read an installed user unit file and its path, or undefined if absent. */
export async function readUnitFile(
  unit: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ file: string; content: string } | undefined> {
  const file = join(systemdUnitDir(env), unit);
  try {
    const content = await readFile(file, "utf8");
    return { file, content };
  } catch {
    return undefined;
  }
}

/**
 * The service manager, behind a seam.
 *
 * This is injectable for one blunt reason: without it, a test that calls
 * `ghostrail start` installs and enables real user services on the developer's
 * machine. That is not hypothetical. Writing these tests did exactly that,
 * leaving four enabled units crash-looping against deleted temp directories,
 * because the default unit directory falls back to the real `~/.config` and
 * `systemctl enable --now` does what it is told.
 *
 * A command must be drivable without touching the machine it runs on.
 */
export interface ServiceManager {
  kind(): Promise<ManagerKind>;
  /** Write a unit file verbatim, for units with no UnitSpec (the dashboard). */
  installRaw(unit: string, contents: string): Promise<InstallOutcome>;
  install(spec: UnitSpec): Promise<{ outcome: InstallOutcome; unit: string; file: string }>;
  /** Enable and start. Returns an error message, or undefined on success. */
  enable(unit: string): Promise<string | undefined>;
  /** Stop and disable. Returns an error message, or undefined on success. */
  disable(unit: string): Promise<string | undefined>;
  /** Delete a unit file. Absent is success: the goal is that it is not there. */
  remove(unit: string): Promise<void>;
  states(units: readonly string[]): Promise<Map<string, string>>;
  /** Optional: list unit file names currently installed, so renamed units can be retired. */
  listUnits?(): Promise<string[]>;
  /** Optional: read an installed unit file and its path, for provenance checks before deletion. */
  readUnit?(unit: string): Promise<{ file: string; content: string } | undefined>;
  /** Optional: reload the service manager daemon after unit file changes. */
  reload?(): Promise<void>;
}

/** The real one: systemd through `systemctl --user`. */
export function systemdManager(env: NodeJS.ProcessEnv = process.env): ServiceManager {
  return {
    kind: detectManager,
    install: (spec) => installUnit(spec, env),
    installRaw: (unit, contents) => writeUnitFile(join(systemdUnitDir(env), unit), contents, env),
    enable: async (unit) => {
      await reload();
      return enableAndStart(unit);
    },
    disable: disableAndStop,
    remove: (unit) => removeUnit(unit, env),
    states: unitStates,
    listUnits: () => listUserUnits(env),
    readUnit: (unit) => readUnitFile(unit, env),
    reload,
  };
}
