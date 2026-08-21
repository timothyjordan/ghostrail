import { createHash } from "node:crypto";

/**
 * Rendering and naming for the user service units that keep a ghostrail
 * running. Pure: nothing here touches the disk or shells out, so the awkward
 * parts (unit naming, the stop timeout) are testable without a service manager.
 */

/** Everything a unit file needs. */
export interface UnitSpec {
  /** The ghostrail's display name, for the unit description. */
  name: string;
  /** Absolute path to the repo. Becomes the working directory. */
  path: string;
  /** Absolute path to the ghostrail binary. */
  exec: string;
  /** Poll interval, as a duration string like `5m`. */
  interval: string;
  /** How long the manager waits for a clean stop, in seconds. */
  stopTimeoutSec: number;
}

/** Lowercase, non-alphanumeric runs collapsed to `-`, trimmed. */
function slug(name: string): string {
  const out = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return out.length > 0 ? out : "ghostrail";
}

/**
 * The unit file name for a ghostrail: `ghostrail-<slug>-<hash>.service`.
 *
 * The hash of the path is not decoration. `name` is display-only and duplicates
 * are entirely legal: two repos scaffolded from the same template are both
 * called `code-local`. Keying the unit on the name alone would give them one
 * unit between them, so starting the second would silently hijack the first.
 * The identity is the path, so the path is what disambiguates.
 */
export function unitName(name: string, path: string): string {
  const hash = createHash("sha256").update(path, "utf8").digest("hex").slice(0, 8);
  return `ghostrail-${slug(name)}-${hash}.service`;
}

/** Headroom over the agent timeout, in seconds. */
const STOP_HEADROOM_SEC = 300;

/** Never wait less than this for a stop, however short the configured timeout. */
const MIN_STOP_SEC = 600;

/**
 * How long the service manager must wait for a clean stop.
 *
 * `watchLoop` checks its abort signal *before* each tick and each sleep, so a
 * SIGTERM arriving mid-tick does not interrupt the running agent: the tick
 * finishes first. A manager that gives up sooner SIGKILLs a live agent run,
 * orphaning its container and leaving the tracker issue claimed by a bot that no
 * longer exists.
 *
 * The headroom is there because the agent timeout bounds the agent, not the
 * tick: provisioning, the gate, and publishing all happen outside it.
 */
export function stopTimeoutSeconds(timeoutMs: number): number {
  // Total by construction. The caller reads this from a validated config, so a
  // negative or non-finite value should be unreachable, but this number is the
  // one thing standing between a stop and a SIGKILL through a live agent run.
  // Rendering `TimeoutStopSec=NaN` would make systemd reject the whole unit.
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) return MIN_STOP_SEC;
  const seconds = Math.ceil(timeoutMs / 1000) + STOP_HEADROOM_SEC;
  return Math.max(seconds, MIN_STOP_SEC);
}

/**
 * A systemd user unit. Deterministic, so an unchanged unit can be recognized
 * and an edited one left alone.
 *
 * Paths are written as-is: a unit file is not shell, and a path containing a
 * space is legal in `WorkingDirectory=`.
 */
export function renderSystemdUnit(spec: UnitSpec): string {
  return `${[
    "[Unit]",
    `Description=ghostrail factory (${spec.name})`,
    "Documentation=https://github.com/timothyjordan/ghostrail",
    "",
    "[Service]",
    "Type=simple",
    `WorkingDirectory=${spec.path}`,
    // Absolute: a bare `ghostrail` is not on a service manager's PATH, and on
    // an nvm install the real path is version-specific.
    `ExecStart=${spec.exec} watch --interval ${spec.interval}`,
    "Restart=on-failure",
    "RestartSec=30",
    // Long enough for an in-flight tick to finish. See stopTimeoutSeconds.
    `TimeoutStopSec=${spec.stopTimeoutSec}`,
    "",
    "[Install]",
    "WantedBy=default.target",
  ].join("\n")}\n`;
}

/**
 * Parse `systemctl --user show --property=Id --property=ActiveState` for
 * several units into unit name -> active state.
 *
 * Tolerates what the real command emits: records separated by blank lines,
 * properties in any order, extra properties, and a unit that does not exist
 * (reported as `inactive` rather than as a failure). A record with no `Id` is
 * skipped rather than fatal.
 */
export function parseUnitStates(stdout: string): Map<string, string> {
  const states = new Map<string, string>();
  for (const record of stdout.split(/\n\s*\n/)) {
    let id: string | undefined;
    let active: string | undefined;
    for (const line of record.split("\n")) {
      const eq = line.indexOf("=");
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      const value = line.slice(eq + 1).trim();
      if (key === "Id") id = value;
      else if (key === "ActiveState") active = value;
    }
    // A record carrying an Id but no ActiveState becomes "unknown" rather than
    // being dropped: the unit exists, and saying so beats pretending it does
    // not. A repeated Id keeps the last record, matching how systemd's own
    // later output would supersede earlier output.
    if (id !== undefined && id.length > 0) states.set(id, active ?? "unknown");
  }
  return states;
}

/** The unit that runs the cross-ghostrail dashboard. Only ever one. */
export const DASHBOARD_UNIT = "ghostrail-dashboard.service";

/**
 * The dashboard's unit. Unlike a ghostrail's, it has no `WorkingDirectory`
 * tied to a repo: it serves all of them and reads the registry from the global
 * config dir.
 *
 * Its stop timeout is short on purpose. A ghostrail needs minutes because an
 * in-flight tick is not interrupted; an HTTP server has nothing to protect.
 */
export function renderDashboardUnit(exec: string, port: number, bind: string): string {
  return `${[
    "[Unit]",
    "Description=ghostrail dashboard (all ghostrails)",
    "Documentation=https://github.com/timothyjordan/ghostrail",
    "",
    "[Service]",
    "Type=simple",
    `ExecStart=${exec} dashboard --port ${port} --bind ${bind}`,
    "Restart=on-failure",
    "RestartSec=10",
    "TimeoutStopSec=30",
    "",
    "[Install]",
    "WantedBy=default.target",
  ].join("\n")}\n`;
}
