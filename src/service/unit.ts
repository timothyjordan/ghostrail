import { createHash } from "node:crypto";
import { dirname, isAbsolute } from "node:path";

/**
 * Rendering and naming for the user service units that keep a ghostrail
 * running. Pure: nothing here touches the disk or shells out, so the awkward
 * parts (unit naming, the stop timeout) are testable without a service manager.
 */

/** Everything a unit file needs. */
export interface UnitSpec {
  /** The ghostrail's display name, for the unit description. */
  name: string;
  /**
   * The repo this ghostrail is for, canonical. Decides the unit's name, so one
   * repo gets one unit however many checkouts of it exist.
   */
  repo: string;
  /** Absolute path to the checkout. Becomes the working directory. */
  path: string;
  /** Absolute path to the ghostrail binary. */
  exec: string;
  /** Poll interval, as a duration string like `5m`. */
  interval: string;
  /** How long the manager waits for a clean stop, in seconds. */
  stopTimeoutSec: number;
  /** PATH the service runs with. Build it with {@link servicePath}. */
  searchPath: string;
}

/** Lowercase, non-alphanumeric runs collapsed to `-`, trimmed. */
function slug(name: string): string {
  const out = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return out.length > 0 ? out : "ghostrail";
}

/** Short identity hash embedded in a ghostrail's unit file name. */
export function unitHash(identity: string): string {
  return createHash("sha256").update(identity, "utf8").digest("hex").slice(0, 8);
}

/**
 * The unit file name for a ghostrail: `ghostrail-<slug>-<hash>.service`.
 *
 * The hash is not decoration. `name` is display-only and duplicates are
 * entirely legal: two repos scaffolded from the same template are both called
 * `code`. Keying the unit on the name alone would give them one unit between
 * them, so starting the second would silently hijack the first.
 *
 * What it hashes is the ghostrail's identity, which is its repo. Hashing the
 * checkout path instead gave every clone of one repo its own unit, so two
 * checkouts became two watchers polling the same tracker query and racing each
 * other for the same items.
 */
export function unitName(name: string, identity: string): string {
  return `ghostrail-${slug(name)}-${unitHash(identity)}.service`;
}

/**
 * True if `unit` is a ghostrail unit for `identity`, under any display name.
 *
 * Renaming `[factory].name` changes the `<slug>` prefix while keeping the
 * identity hash fixed, so matching by hash lets `start` retire the old unit
 * even after multiple renames.
 */
export function isUnitForIdentity(unit: string, identity: string): boolean {
  return unit.startsWith("ghostrail-") && unit.endsWith(`-${unitHash(identity)}.service`);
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
/**
 * Flatten a value onto one line for a directive that is one line.
 *
 * A display name comes from the repo's own `ghostrail.toml`, so this is not a
 * hostile-input defence so much as keeping a malformed name from silently
 * meaning something else: an embedded newline in `Description=` would end that
 * directive and hand whatever followed to systemd as further unit directives.
 */
function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ");
}

/**
 * Never empty: a unit carrying `Environment=PATH=""` would be worse than one
 * carrying no PATH at all, since it loses even the manager's own default.
 */
const FALLBACK_PATH = "/usr/local/bin:/usr/bin:/bin";

/** Characters that would break out of the quoted `Environment=` value. */
const UNWRITABLE = /["\\\r\n]/;

/**
 * The PATH a generated unit runs with, from the PATH of the shell that ran
 * `ghostrail start` plus the directory holding the ghostrail binary.
 *
 * The captured shell PATH is the oracle on purpose. It is the environment the
 * operator has already proven `ghostrail run` works in, and it covers tools
 * this code has never heard of: a gate command is arbitrary, so enumerating the
 * ones we know about (`claude`, `node`, `pnpm`) would fix today's failure and
 * leave `cargo` or `make` broken in exactly the same way.
 *
 * Without this the service inherits the manager's PATH, which on a normal Linux
 * user session is `/usr/bin` and friends. `claude` lives in `~/.local/bin` and
 * an nvm node lives under `~/.nvm`, so the first thing a tick did was spawn a
 * bare `claude` and get ENOENT.
 */
export function servicePath(inherited: string | undefined, exec: string): string {
  const kept: string[] = [];
  for (const entry of (inherited ?? "").split(":")) {
    // Empty means "the working directory" to a PATH lookup, and the working
    // directory here is a repo a coding agent is actively writing to. A service
    // that prefers a binary the agent just wrote is a worse failure than the
    // one being fixed. Relative entries mean the same thing, one step removed.
    if (!isAbsolute(entry)) continue;
    // Dropped rather than half-escaped, the same call the dashboard token
    // makes: the value is written quoted, and these are the characters that
    // would end the quoting early or escape whatever follows.
    if (UNWRITABLE.test(entry)) continue;
    if (!kept.includes(entry)) kept.push(entry);
  }

  // Added only when missing, and never moved when already there. On an nvm
  // install this directory holds node and ghostrail itself, and it is the one
  // entry the service certainly needs, because it is the binary the unit runs.
  // Hoisting it when it is already listed would silently reorder the
  // operator's own PATH, changing which binary wins wherever two directories
  // hold the same tool. Fixing a missing entry is the job; re-ranking the ones
  // that are there is not.
  const execDir = isAbsolute(exec) ? dirname(exec) : undefined;
  if (execDir !== undefined && !UNWRITABLE.test(execDir) && !kept.includes(execDir)) {
    kept.unshift(execDir);
  }

  return kept.length > 0 ? kept.join(":") : FALLBACK_PATH;
}

export function renderSystemdUnit(spec: UnitSpec): string {
  return `${[
    "[Unit]",
    `Description=ghostrail factory (${oneLine(spec.name)})`,
    "Documentation=https://github.com/timothyjordan/ghostrail",
    "",
    "[Service]",
    "Type=simple",
    `WorkingDirectory=${spec.path}`,
    // The service manager's PATH is not the operator's, and everything a tick
    // does is spawn something by bare name: the agent, then every gate command.
    // See servicePath for what goes in it.
    // Quoted, because `Environment=` splits its argument on whitespace into
    // separate assignments, so an entry containing a space would become a
    // second, malformed one. `%` is doubled because systemd expands specifiers
    // (`%h` and friends) here, and a directory named with one is not a request
    // to substitute the home directory.
    `Environment=PATH="${spec.searchPath.replace(/%/g, "%%")}"`,
    // Absolute: a bare `ghostrail` is not on a service manager's PATH, and on
    // an nvm install the real path is version-specific.
    // Quoted: systemd word-splits ExecStart, so an unquoted path containing a
    // space would run the wrong binary with the rest as arguments. Unlike
    // WorkingDirectory, this line is not taken verbatim.
    `ExecStart="${spec.exec}" watch --interval ${spec.interval}`,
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
export function renderDashboardUnit(
  exec: string,
  port: number,
  bind: string,
  token?: string,
  allowNoToken?: boolean,
): string {
  return `${[
    "[Unit]",
    "Description=ghostrail dashboard (all ghostrails)",
    "Documentation=https://github.com/timothyjordan/ghostrail",
    "",
    "[Service]",
    "Type=simple",
    // By environment, not on the command line: ExecStart shows up in
    // `systemctl cat` and in `ps` for every user on the machine, and a token
    // either of those reveals is not a token. The value is quoted so a token
    // containing a space still round-trips; callers reject one containing a
    // quote or backslash rather than half-escaping it here.
    // Blank is absent, here as well as in the CLI. Writing
    // `Environment=GHOSTRAIL_BOARD_TOKEN=` would set the variable to nothing,
    // which is the blank-token case that made the dashboard accept everyone.
    // The caller normalizes too; this is the surface that makes the promise.
    // `%` is doubled because systemd expands specifiers (`%h` and friends)
    // inside `Environment=` values.
    ...(token === undefined || token.trim().length === 0
      ? []
      : [`Environment=GHOSTRAIL_BOARD_TOKEN="${token.replace(/%/g, "%%")}"`]),
    // Quoted for the same reason as the ghostrail unit's ExecStart.
    `ExecStart="${exec}" dashboard --port ${port} --bind ${bind}${
      allowNoToken === true && (token === undefined || token.trim().length === 0)
        ? " --no-token"
        : ""
    }`,
    "Restart=on-failure",
    "RestartSec=10",
    "TimeoutStopSec=30",
    "",
    "[Install]",
    "WantedBy=default.target",
  ].join("\n")}\n`;
}

/** First line of a unit ghostrail generated, carrying a hash of the rest. */
const GENERATED_PREFIX = "# ghostrail:generated ";

/** sha256 of `body`, lowercase hex. */
function digest(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

/**
 * Stamp a unit body with a provenance marker.
 *
 * Deciding "was this hand-edited" by comparing the file to what would be
 * written now conflates two different things, because the desired content also
 * changes when the operator passes a different flag. `start --interval 10m`
 * after a default `start` was reported as an edited unit, which was both the
 * wrong diagnosis and the wrong advice.
 *
 * The marker records what ghostrail wrote, so a changed flag and a human edit
 * stop looking alike. It is the first line and is excluded from its own hash.
 */
export function stampUnit(body: string): string {
  return `${GENERATED_PREFIX}${digest(body)}\n${body}`;
}

/**
 * True when `contents` still matches the marker ghostrail stamped into it.
 *
 * False for a unit with no marker, which includes every unit written before
 * this existed. That is the safe direction: the operator is told to remove a
 * file they can see rather than having one silently overwritten.
 */
export function isGeneratedUnit(contents: string): boolean {
  const newline = contents.indexOf("\n");
  if (newline === -1) return false;
  const first = contents.slice(0, newline);
  if (!first.startsWith(GENERATED_PREFIX)) return false;
  const claimed = first.slice(GENERATED_PREFIX.length).trim();
  return claimed.length > 0 && claimed === digest(contents.slice(newline + 1));
}
