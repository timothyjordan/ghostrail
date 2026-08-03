import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import process from "node:process";
import { createBoardServer } from "../board/server.js";
import { parseConfig } from "../config/load.js";
import { STORE_DIR, buildLoopDeps, buildRespondDeps } from "../factory/build.js";
import { FileLock } from "../lock/file-lock.js";
import { runTick } from "../loop/engine.js";
import type { Logger } from "../loop/ports.js";
import { respondTick } from "../respond/respond.js";
import { redactSecrets } from "../secrets/redact.js";
import { FileStore } from "../store/file-store.js";

export interface CommandStreams {
  out: (text: string) => void;
  err: (text: string) => void;
}

export interface CommandFlags {
  config: string;
  repo: string;
}

/**
 * Parse the flags shared by `run` and `respond`: `--config`/`-c <path>` and
 * `--repo`/`-C <path>`, starting from the given defaults. Unknown tokens are
 * ignored. A flag missing its value is ignored.
 */
export function parseCommandFlags(argv: readonly string[], defaults: CommandFlags): CommandFlags {
  const flags: CommandFlags = { ...defaults };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if ((arg === "--config" || arg === "-c") && next !== undefined) {
      flags.config = next;
      i++;
    } else if ((arg === "--repo" || arg === "-C") && next !== undefined) {
      flags.repo = next;
      i++;
    }
  }
  return flags;
}

interface CommandEnv {
  [key: string]: string | undefined;
}

function makeLogger(streams: CommandStreams, secrets: readonly string[]): Logger {
  return {
    info: (message) => streams.out(`${redactSecrets(message, secrets)}\n`),
    warn: (message) => streams.err(`${redactSecrets(message, secrets)}\n`),
  };
}

/** Load and validate config from `<repo>/<config>`; print errors and return undefined on failure. */
async function loadConfig(flags: CommandFlags, streams: CommandStreams) {
  const configPath = isAbsolute(flags.config) ? flags.config : join(flags.repo, flags.config);
  let toml: string;
  try {
    toml = await readFile(configPath, "utf8");
  } catch {
    streams.err(`cannot read config file: ${configPath}\n`);
    return undefined;
  }
  const parsed = parseConfig(toml);
  if (!parsed.ok) {
    for (const error of parsed.errors) {
      streams.err(`config error at ${error.path || "(root)"}: ${error.message}\n`);
    }
    return undefined;
  }
  return parsed.value;
}

/** `ghostrail run`: drain eligible work once. */
export async function cmdRun(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  cwd = process.cwd(),
): Promise<number> {
  const flags = parseCommandFlags(argv, { config: "ghostrail.toml", repo: cwd });
  const config = await loadConfig(flags, streams);
  if (config === undefined) return 1;

  const linearApiKey = env.LINEAR_API_KEY;
  if (linearApiKey === undefined || linearApiKey.length === 0) {
    streams.err("LINEAR_API_KEY is not set\n");
    return 1;
  }

  const secrets = [linearApiKey];
  const lock = new FileLock(join(flags.repo, ".factory", "lock"), config.guardrails.claimTtlMs);
  const deps = buildLoopDeps(config, {
    repoPath: flags.repo,
    linearApiKey,
    lock,
    logger: makeLogger(streams, secrets),
  });

  const result = await runTick(deps, config);
  streams.out(`${redactSecrets(JSON.stringify(result, null, 2), secrets)}\n`);
  return result.results.some((r) => r.state === "failed") ? 1 : 0;
}

/** `ghostrail respond`: fold new human PR comments back into their branches. */
export async function cmdRespond(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  cwd = process.cwd(),
): Promise<number> {
  const flags = parseCommandFlags(argv, { config: "ghostrail.toml", repo: cwd });
  const config = await loadConfig(flags, streams);
  if (config === undefined) return 1;

  const linearApiKey = env.LINEAR_API_KEY ?? "";
  const secrets = linearApiKey.length > 0 ? [linearApiKey] : [];
  const selfLogins = (env.GHOSTRAIL_SELF_LOGINS ?? "")
    .split(",")
    .map((login) => login.trim())
    .filter((login) => login.length > 0);

  const { deps, config: respondConfig } = buildRespondDeps(config, {
    repoPath: flags.repo,
    linearApiKey,
    lock: { acquire: async () => true, release: async () => {} },
    selfLogins,
    logger: makeLogger(streams, secrets),
  });

  const results = await respondTick(deps, respondConfig);
  streams.out(`${redactSecrets(JSON.stringify(results, null, 2), secrets)}\n`);
  return results.some((r) => r.state === "failed") ? 1 : 0;
}

interface BoardFlags {
  repo: string;
  port: number;
  bind: string;
  token?: string;
}

/** Parse `board` flags: `--repo`, `--port`, `--bind`, `--token`. */
export function parseBoardFlags(argv: readonly string[], defaults: BoardFlags): BoardFlags {
  const flags: BoardFlags = { ...defaults };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (next === undefined) continue;
    if (arg === "--repo" || arg === "-C") {
      flags.repo = next;
      i++;
    } else if (arg === "--port" || arg === "-p") {
      if (Number.isFinite(Number(next))) flags.port = Number(next);
      i++;
    } else if (arg === "--bind") {
      flags.bind = next;
      i++;
    } else if (arg === "--token") {
      flags.token = next;
      i++;
    }
  }
  return flags;
}

/** `ghostrail board`: serve the run store as a dashboard. Runs until stopped. */
export function cmdBoard(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  cwd = process.cwd(),
): Promise<number> {
  const flags = parseBoardFlags(argv, {
    repo: cwd,
    port: 4369,
    bind: "127.0.0.1",
    ...(env.GHOSTRAIL_BOARD_TOKEN === undefined ? {} : { token: env.GHOSTRAIL_BOARD_TOKEN }),
  });

  const store = new FileStore(join(flags.repo, STORE_DIR));
  let server: ReturnType<typeof createBoardServer>;
  try {
    server = createBoardServer(store, {
      bind: flags.bind,
      ...(flags.token === undefined ? {} : { token: flags.token }),
    });
  } catch (error) {
    streams.err(`${error instanceof Error ? error.message : String(error)}\n`);
    return Promise.resolve(1);
  }

  return new Promise<number>((resolve) => {
    server.on("error", (error) => {
      streams.err(`board error: ${error.message}\n`);
      resolve(1);
    });
    server.listen(flags.port, flags.bind, () => {
      streams.out(`ghostrail board on http://${flags.bind}:${flags.port}/\n`);
    });
  });
}
