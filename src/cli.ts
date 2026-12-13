import process from "node:process";
import { parseArgs } from "./args.js";
import {
  cmdArtifacts,
  cmdBoard,
  cmdClaudeSetup,
  cmdConfig,
  cmdDashboard,
  cmdDoctor,
  cmdImage,
  cmdInit,
  cmdInstall,
  cmdLearn,
  cmdLs,
  cmdMaintain,
  cmdPrune,
  cmdRelease,
  cmdRespond,
  cmdRun,
  cmdSecretsSetup,
  cmdSelfUpdate,
  cmdSkill,
  cmdStart,
  cmdStatus,
  cmdStop,
  cmdTelemetry,
  cmdTriage,
  cmdUninstall,
  cmdWatch,
  parseCommandFlags,
  readProjectTelemetryConfig,
} from "./cli/commands.js";
import { renderCommandHelp, renderHelp } from "./commands/help.js";
import {
  type AllowedCommand,
  type FetchLike,
  NoopTelemetryClient,
  type TelemetryClient,
  bucketDurationMs,
  bucketExitCode,
  createTelemetrySession,
  sanitizeCommand,
} from "./telemetry/index.js";
import type { UninstallDeps } from "./uninstall/index.js";
import { VERSION } from "./version.js";

/** Minimal stream sink so `run` can be driven and observed in tests. */
export interface Streams {
  out: (text: string) => void;
  err: (text: string) => void;
}

/** Optional runtime overrides for testing top-level CLI dispatch and telemetry. */
export interface RunOptions {
  env?: Record<string, string | undefined>;
  cwd?: string;
  isTty?: boolean;
  fetchImpl?: FetchLike;
  telemetry?: TelemetryClient;
  uninstallDeps?: UninstallDeps;
}

const defaultStreams: Streams = {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
};

function resolveCommandName(argv: readonly string[]): AllowedCommand {
  const [first, ...rest] = argv;
  if (first === undefined) return "help";
  if (first === "help" || rest.includes("--help") || rest.includes("-h")) return "help";
  if (first === "--version" || first === "-v" || first === "version") return "version";
  if (first === "--help" || first === "-h") return "help";
  return sanitizeCommand(first);
}

async function dispatch(
  argv: readonly string[],
  streams: Streams,
  env: Record<string, string | undefined>,
  cwd: string,
  telemetry: TelemetryClient,
  uninstallDeps?: UninstallDeps,
): Promise<number> {
  const [first, ...rest] = argv;

  // `ghostrail help <command>` and `ghostrail <command> --help` are the same
  // topic page. The second form is checked before dispatch so that typing
  // `ghostrail watch --help` shows help instead of starting a tick.
  // `board` is a hidden backwards-compatible alias for `dashboard`.
  const resolveHelpTopic = (name: string): string => (name === "board" ? "dashboard" : name);
  if (first === "help" && rest.length > 0) {
    const topic = renderCommandHelp(resolveHelpTopic(rest[0] ?? ""));
    if (topic === undefined) {
      streams.err(`ghostrail: no help for '${rest[0] ?? ""}'\n\n`);
      streams.out(`${renderHelp()}\n`);
      return 1;
    }
    streams.out(`${topic}\n`);
    return 0;
  }
  if (first !== undefined && (rest.includes("--help") || rest.includes("-h"))) {
    const topic = renderCommandHelp(resolveHelpTopic(first));
    if (topic !== undefined) {
      streams.out(`${topic}\n`);
      return 0;
    }
  }

  if (first === "run") return cmdRun(rest, streams, env, cwd, telemetry);
  if (first === "watch") return cmdWatch(rest, streams, env, cwd);
  if (first === "triage") return cmdTriage(rest, streams, env, cwd, telemetry);
  if (first === "respond") return cmdRespond(rest, streams, env, cwd, telemetry);
  if (first === "learn") return cmdLearn(rest, streams, env, cwd);
  if (first === "release") return cmdRelease(rest, streams, env, cwd);
  if (first === "board") return cmdBoard(rest, streams, env, cwd);
  if (first === "init") return cmdInit(rest, streams, cwd, env, telemetry);
  if (first === "skill") return cmdSkill(rest, streams);
  if (first === "install") return cmdInstall(rest, streams, env, cwd);
  if (first === "uninstall") return cmdUninstall(rest, streams, env, cwd, uninstallDeps);
  if (first === "image") return cmdImage(rest, streams);
  if (first === "self-update") return cmdSelfUpdate(rest, streams);
  if (first === "artifacts") return cmdArtifacts(rest, streams);
  if (first === "ls") return cmdLs(rest, streams);
  if (first === "dashboard") return cmdDashboard(rest, streams, env, undefined, cwd);
  if (first === "start") return cmdStart(rest, streams);
  if (first === "stop") return cmdStop(rest, streams);
  if (first === "status") return cmdStatus(rest, streams);
  if (first === "claude-setup") return cmdClaudeSetup(rest, streams);
  if (first === "secrets-setup") return cmdSecretsSetup(rest, streams);
  if (first === "doctor") return cmdDoctor(rest, streams, env, {}, telemetry);
  if (first === "config") return cmdConfig(rest, streams, env, cwd);
  if (first === "prune") return cmdPrune(rest, streams, env, cwd);
  if (first === "maintain") return cmdMaintain(rest, streams, env, cwd);
  if (first === "telemetry") return cmdTelemetry(rest, streams, env, cwd);

  const parsed = parseArgs(argv);
  switch (parsed.command) {
    case "version":
      streams.out(`${VERSION}\n`);
      return 0;
    case "help":
      streams.out(`${renderHelp()}\n`);
      return 0;
    case "unknown":
      streams.err(`ghostrail: unknown command '${parsed.raw}'\n\n`);
      streams.out(`${renderHelp()}\n`);
      return 1;
  }
}

/**
 * Execute the ghostrail CLI for the given arguments (argv with the node binary
 * and script path already stripped) and resolve the intended process exit code.
 * Subcommands (`run`, `respond`) dispatch to their handlers; otherwise the
 * top-level flags (`help`, `version`) are handled here.
 *
 * `run` performs no process-level side effects beyond writing to the provided
 * streams and whatever the dispatched command does.
 */
export async function run(
  argv: readonly string[],
  streams: Streams = defaultStreams,
  options: RunOptions = {},
): Promise<number> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const isTty = options.isTty ?? Boolean(process.stderr.isTTY);
  const [first, ...rest] = argv;
  // Never create or write telemetry.json when opting out or uninstalling.
  const skipTelemetry = (first === "telemetry" && rest[0] === "disable") || first === "uninstall";

  let telemetry: TelemetryClient = options.telemetry ?? new NoopTelemetryClient();
  if (options.telemetry === undefined && !skipTelemetry) {
    try {
      const repoFlag = parseCommandFlags(rest, { config: "ghostrail.toml", repo: cwd }).repo;
      const projectConfig = await readProjectTelemetryConfig(repoFlag, env);
      const session = await createTelemetrySession({
        env,
        cliVersion: VERSION,
        isTty,
        writeErr: streams.err,
        ...(projectConfig === undefined ? {} : { projectConfig }),
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
      });
      telemetry = session.client;
    } catch {
      telemetry = new NoopTelemetryClient();
    }
  }

  const startedAt = Date.now();
  let exitCode = 1;
  try {
    exitCode = await dispatch(argv, streams, env, cwd, telemetry, options.uninstallDeps);
    return exitCode;
  } finally {
    if (!skipTelemetry) {
      try {
        telemetry.track({
          event: "cli_command_completed",
          properties: {
            command: resolveCommandName(argv),
            exit_code_bucket: bucketExitCode(exitCode),
            duration_ms_bucket: bucketDurationMs(Date.now() - startedAt),
          },
        });
        await telemetry.flush();
      } catch {
        // Telemetry must never change exit code or surface errors.
      }
    }
  }
}
