import { spawn } from "node:child_process";
import { access, mkdir, readFile, readdir, rm, rmdir, stat, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { spawnCollect } from "../backend/proc.js";
import type { ExecResult } from "../backend/types.js";
import {
  DEFAULT_BOARD_PORT,
  PORT_FALLBACK_ATTEMPTS,
  isAddressInUse,
  isValidPort,
  portCandidates,
} from "../board/port.js";
import { createBoardServer, isLoopback, normalizeToken } from "../board/server.js";
import { DEFAULT_CLAUDE_PINS, buildProposal, writeProfile } from "../claude-profile/index.js";
import { parseDuration } from "../config/duration.js";
import {
  checkForkSafety,
  formatEffectiveConfig,
  formatForkSafetyError,
  loadLayeredConfigForRepo,
  resolveEffectiveConfig,
} from "../config/index.js";
import { parseConfig, parseTomlTable } from "../config/load.js";
import {
  DEFAULT_RETENTION,
  type GhostrailConfig,
  type TelemetryProjectConfig,
} from "../config/schema.js";
import {
  type DashboardDeps,
  MERGE_TRIGGER_COMMENT,
  createDashboardServer,
  defaultStateDir,
} from "../dashboard/index.js";
import {
  type DoctorDeps,
  hasFailure,
  renderDoctorJson,
  renderDoctorText,
  runDoctor,
} from "../doctor/index.js";
import {
  type BuildContext,
  buildLearnDeps,
  buildLoopDeps,
  buildReleaseDeps,
  buildRespondDeps,
  buildTriageDeps,
  repoGhRunner,
  resolveRepoSlug,
} from "../factory/build.js";
import { managedCheckoutPath } from "../factory/checkout.js";
import {
  describeMigration,
  migrateLegacyStore,
  resolveWorkRepo,
  stateDirFor,
} from "../factory/state.js";
import { DASHBOARD_TOKEN_FILE, ensureDashboardToken } from "../global/dashboard-token.js";
import {
  type Ghostrail,
  entryKey,
  findByPath,
  findForRepoResolving,
  replaceEntry,
  upsert,
} from "../global/registry.js";
import { canonicalRepoId, localRepoId, repoKey } from "../global/repo-id.js";
import { GlobalStore, resolveGlobalDir } from "../global/store.js";
import { isTempPath } from "../global/tempdir.js";
import {
  dockerBuildArgs,
  dockerDir,
  dockerInspectVersionsArgs,
  parseImageFlags,
} from "../image/build.js";
import {
  type PromptPaths,
  type PromptRole,
  type Signals,
  extractPlaceholders,
  findUnreferencedWrittenPrompts,
  formatUnreferencedPromptNotes,
  isClean,
  missingSignals,
  repoPathFor,
} from "../init/drift.js";
import { GREENROOM_POINTER_FILE, resolveGreenroomConfigPath } from "../init/greenroom.js";
import type { KnownAgentKind } from "../init/inspect.js";
import { mergeRegions, parseRegions, regionHashes } from "../init/regions.js";
import {
  type FileStatus,
  MANIFEST_FILE,
  classify,
  defaultFactoryName,
  hashContent,
  mergeManifest,
  readManifest,
  renderTemplateConfig,
  writeManifest,
} from "../init/template.js";
import { renderReadinessSummary, runInitWizard } from "../init/wizard.js";
import { learnTick } from "../learn/index.js";
import { FileLock } from "../lock/file-lock.js";
import { concurrencyAdvice } from "../loop/advice.js";
import { fileControl } from "../loop/control.js";
import { readControl } from "../loop/control.js";
import { type LoopDeps, runTick } from "../loop/engine.js";
import { clearTickStarted, markTickStarted, writeNextTickAt } from "../loop/next-tick.js";
import type { Lock, Logger } from "../loop/ports.js";
import {
  type PassIntervals,
  type PassLastRun,
  type PassName,
  duePasses,
} from "../loop/schedule.js";
import { appendLog } from "../loop/tick-log.js";
import { watchLoop } from "../loop/watch.js";
import {
  type GitRunner,
  type PruneReport,
  formatPruneReport,
  pruneFactoryBranches,
} from "../prune/index.js";
import { GhHost } from "../publish/gh.js";
import type { GitHost } from "../publish/githost.js";
import { releaseNow, releaseTick, requestRelease } from "../release/release.js";
import { parseAuthorList, resolveIgnoredAuthors } from "../respond/authors.js";
import { FileCiFixQueueStore } from "../respond/ci-fix-queue.js";
import { respondTick } from "../respond/respond.js";
import {
  GLOBAL_SECRETS_FILE,
  appendPlaceholders,
  applyOverrides,
  launchEditor as defaultLaunchEditor,
  loadEnvOverrides,
  missingSecrets,
  parseEnvFile,
  readSecretsFile,
  redactSecrets,
  renderFile,
  resolveEditor,
  secretValuesOf,
  writeSecretsFile,
} from "../secrets/index.js";
import {
  DASHBOARD_UNIT,
  type ManagerKind,
  type ServiceManager,
  type UnitSpec,
  isUnitForIdentity,
  renderDashboardUnit,
  servicePath,
  stopTimeoutSeconds,
  systemdManager,
  systemdUnitDir,
  unitName,
} from "../service/index.js";
import {
  applySkillPlan,
  describePlan,
  pathCtx,
  planSkillInstall,
  uninstallSkill,
} from "../skill/install.js";
import { atomicWriteFile } from "../store/atomic-write.js";
import { FileStore, type RetentionPolicy, type StorePruneReport } from "../store/file-store.js";
import {
  type RespondOutcome,
  type RunOutcome,
  type TelemetryClient,
  type TriageOutcome,
  bucketDurationMs,
  describeTelemetryReason,
  loadOrCreateTelemetryState,
  readTelemetryState,
  resolveTelemetryEnabled,
  sanitizeAgentKind,
  sanitizeBackendKind,
  sanitizeCheckIds,
  sanitizeSourceKind,
  telemetryStatePath,
  writeTelemetryState,
} from "../telemetry/index.js";
import { triageTick } from "../triage/engine.js";
import { type UninstallDeps, runUninstall } from "../uninstall/index.js";
import type { Scope } from "../vendor/skilltend/paths.js";
import { STABILITY_NOTICE, VERSION } from "../version.js";
import { type Asker, askOnTerminal, parseInstallOffers, renderInstallNextSteps } from "./prompt.js";
import { describeStalledUpdate } from "./update-diagnosis.js";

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

/**
 * `watch`'s logger: everything `makeLogger` does, plus a redacted copy of
 * every line appended to this repo's rolling watch log (`src/loop/tick-log.ts`),
 * so the dashboard has something to show for a daemon it has no live
 * connection to. `ghostrail run` and a standalone respond/triage pass keep
 * using the plain logger: only the watch loop is what the dashboard's log
 * section is about.
 */
function watchLogger(streams: CommandStreams, secrets: readonly string[], dir: string): Logger {
  const base = makeLogger(streams, secrets);
  return {
    info: (message) => {
      base.info(message);
      void appendLog(dir, redactSecrets(message, secrets));
    },
    warn: (message) => {
      base.warn(message);
      void appendLog(dir, `WARN ${redactSecrets(message, secrets)}`);
    },
  };
}

interface LoadedConfig {
  config: GhostrailConfig;
  globalStore: GlobalStore;
  /**
   * Host directory the config was actually read from, set only when that is
   * outside `flags.repo` (a greenroom directory). See
   * specs/greenroom-compatibility.spec.md.
   */
  promptSourceDir?: string;
  configPath: string;
  repoToml: string;
  globalToml?: string;
  globalPath?: string;
  deploymentToml?: string;
  deploymentPath: string;
  originUrl?: string;
  repoCommitted: boolean;
}

/**
 * The effective `ghostrail.toml` path for a repo: the repo's own file if it
 * has one, else wherever its `.ghostrail-config` pointer file names, else
 * undefined. Used for status/metadata reads that only ever look at the
 * repo's default config, never an explicit `--config`.
 */
async function resolveConfigPath(repo: string): Promise<string | undefined> {
  return resolveGreenroomConfigPath(repo);
}

/**
 * The config path `flags` name: an explicit `--config` wins outright, and a
 * relative default that resolves inside the repo is used as-is (the common
 * case). Only the untouched default (`ghostrail.toml`, absent from the repo)
 * falls through to `resolveConfigPath`'s `.ghostrail-config` lookup, so an
 * explicit but wrong `--config` still fails exactly as it did before.
 */
async function configPathForFlags(flags: CommandFlags): Promise<string> {
  if (isAbsolute(flags.config)) return flags.config;
  const local = join(flags.repo, flags.config);
  if (flags.config === "ghostrail.toml" && !(await pathExists(local))) {
    const resolved = await resolveConfigPath(flags.repo);
    if (resolved !== undefined) return resolved;
  }
  return local;
}

/**
 * Load the repo config layered over the global account settings and under any
 * per-repo deployment config (`~/.config/ghostrail/repos/<id>/config.toml`),
 * and resolve the global store. Prints errors and returns undefined on failure.
 */
async function loadConfig(
  flags: CommandFlags,
  streams: CommandStreams,
  env: CommandEnv,
): Promise<LoadedConfig | undefined> {
  const configPath = await configPathForFlags(flags);
  const layered = await loadLayeredConfigForRepo({ repoPath: flags.repo, configPath, env });
  if (!layered.parsed.ok) {
    for (const error of layered.parsed.errors) {
      if (error.path === "" && error.message.startsWith("cannot read ")) {
        streams.err(`${error.message}\n`);
      } else {
        streams.err(`config error at ${error.path || "(root)"}: ${error.message}\n`);
      }
    }
    return undefined;
  }
  for (const warning of layered.warnings) {
    streams.err(`${warning}\n`);
  }
  // Only set when the config actually used lives outside the repo: the
  // default (in-repo) case must read the agent's prompt from the provisioned
  // workspace exactly as it always has.
  const configDir = resolve(dirname(configPath));
  const promptSourceDir = configDir === resolve(flags.repo) ? undefined : configDir;
  return {
    config: layered.parsed.value,
    globalStore: layered.globalStore,
    configPath,
    repoToml: layered.repoToml ?? "",
    deploymentPath: layered.deploymentPath,
    repoCommitted: layered.repoCommitted,
    ...(layered.globalToml === undefined ? {} : { globalToml: layered.globalToml }),
    ...(layered.globalPath === undefined ? {} : { globalPath: layered.globalPath }),
    ...(layered.deploymentToml === undefined ? {} : { deploymentToml: layered.deploymentToml }),
    ...(layered.originUrl === undefined ? {} : { originUrl: layered.originUrl }),
    ...(promptSourceDir === undefined ? {} : { promptSourceDir }),
  };
}

/**
 * Load the global + repo secret files and apply them over `env` in place, with
 * precedence repo > global > env, then return the secret values for redaction.
 */
async function applySecrets(flags: CommandFlags, env: CommandEnv): Promise<string[]> {
  const globalDir = resolveGlobalDir(
    { GHOSTRAIL_HOME: env.GHOSTRAIL_HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME },
    homedir(),
  );
  const { overrides } = await loadEnvOverrides(globalDir, flags.repo);
  applyOverrides(env, overrides);
  return secretValuesOf(env);
}

/**
 * Extend a redaction secret list with the resolved values of any
 * operator-configured `[backend].forward_env` variables so forwarded values are
 * always masked by `redactSecrets` even when their names lack a secret suffix.
 */
function mergeForwardedSecrets(
  baseSecrets: readonly string[],
  env: CommandEnv,
  forwardEnv: readonly string[] | undefined,
): string[] {
  if (forwardEnv === undefined || forwardEnv.length === 0) return [...baseSecrets];
  const merged = new Set(baseSecrets);
  for (const value of secretValuesOf(env, forwardEnv)) {
    merged.add(value);
  }
  return [...merged];
}

/**
 * Load only the global secrets file (`secrets.env`) and apply it over `env` in
 * place, for multi-repo commands like `dashboard` that have no single repo root.
 */
async function applyGlobalSecrets(env: CommandEnv): Promise<string[]> {
  const globalDir = resolveGlobalDir(
    { GHOSTRAIL_HOME: env.GHOSTRAIL_HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME },
    homedir(),
  );
  const raw = await readSecretsFile(join(globalDir, GLOBAL_SECRETS_FILE));
  if (raw !== undefined) {
    applyOverrides(env, parseEnvFile(raw));
  }
  return secretValuesOf(env);
}

/** The composed ghostrail Claude profile dir, if one exists (has a settings.json). */
async function resolveClaudeProfile(env: CommandEnv): Promise<string | undefined> {
  const dir = join(
    resolveGlobalDir(
      { GHOSTRAIL_HOME: env.GHOSTRAIL_HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME },
      homedir(),
    ),
    "claude",
  );
  try {
    await access(join(dir, ".claude", "settings.json"));
    return dir;
  } catch {
    return undefined;
  }
}

interface LoopSetup {
  config: GhostrailConfig;
  deps: LoopDeps;
  secrets: string[];
  /** This repo's state directory, so `watch` reads its pause flag from it. */
  stateDir: string;
  /**
   * The context the loop deps were built from, so `watch` can assemble the
   * respond and triage passes from the same state dir, lock, and credentials
   * instead of redoing the setup (TJ-1664).
   */
  ctx: BuildContext;
  /**
   * The very logger `deps` were built with. `watch` narrates through this one
   * rather than a second logger of its own, so its lines and the engine's land
   * in the same places (TJ-1682).
   */
  logger: Logger;
}

/**
 * Builds the logger the loop deps get, given the state directory `prepareLoop`
 * resolved and the secrets to redact. Only `watch` overrides it, to persist a
 * copy of every line (see {@link watchLogger}).
 */
type LoggerFactory = (stateDir: string, secrets: readonly string[]) => Logger;

function assertForkSafe(loaded: LoadedConfig, streams: CommandStreams): boolean {
  const forkCheck = checkForkSafety({
    repoToml: loaded.repoToml,
    ...(loaded.deploymentToml === undefined ? {} : { deploymentToml: loaded.deploymentToml }),
    ...(loaded.originUrl === undefined ? {} : { originUrl: loaded.originUrl }),
  });
  if (!forkCheck.safe) {
    streams.err(`${formatForkSafetyError(forkCheck, loaded.deploymentPath)}\n`);
    return false;
  }
  return true;
}

/**
 * Shared setup for the run/watch loops: apply secrets, load the merged config,
 * require the Linear key, and assemble the loop deps. Prints errors and returns
 * undefined on failure.
 *
 * `loggerFor` is the seam TJ-1682 turned on: the logger the deps are built with
 * is decided here, because only here is the state directory known, and a caller
 * that builds its own afterwards cannot reach the engine's narration. Exported
 * so that invariant can be tested directly rather than inferred from a tick.
 */
export async function prepareLoop(
  flags: CommandFlags,
  streams: CommandStreams,
  env: CommandEnv,
  loggerFor: LoggerFactory = (_dir, secrets) => makeLogger(streams, secrets),
): Promise<LoopSetup | undefined> {
  const baseSecrets = await applySecrets(flags, env);
  const loaded = await loadConfig(flags, streams, env);
  if (loaded === undefined) return undefined;
  if (!assertForkSafe(loaded, streams)) return undefined;
  const { config, globalStore, promptSourceDir } = loaded;
  const secrets = mergeForwardedSecrets(baseSecrets, env, config.backend.forwardEnv);

  const linearApiKey = env.LINEAR_API_KEY ?? "";
  if (config.source.kind === "linear" && linearApiKey.length === 0) {
    streams.err("LINEAR_API_KEY is not set\n");
    return undefined;
  }

  const claudeProfileDir = await resolveClaudeProfile(env);
  const repoSlug = await resolveRepoSlug(config, flags.repo);
  const state = await prepareState(flags.repo, config, env, streams);
  const work = await resolveWorkRepo({ repoPath: flags.repo, stateDir: state.dir, config, env });
  if (work.note !== undefined) streams.err(`${work.note}\n`);
  const advice = concurrencyAdvice(config);
  if (advice !== undefined) streams.err(`${advice}\n`);
  // One lock per repo, not per checkout. This is the line that stops two clones
  // of one repo running overlapping ticks: while the store lived inside each
  // checkout they took different locks and nothing serialized them.
  const lock = new FileLock(join(state.dir, "lock"), config.guardrails.claimTtlMs);
  // Keyed on the state dir because that is what a persisting logger needs and
  // only `prepareLoop` knows it: the caller cannot build this itself (TJ-1682).
  const logger = loggerFor(state.dir, secrets);
  const ctx: BuildContext = {
    repoPath: flags.repo,
    ...(work.path === undefined ? {} : { workRepoPath: work.path }),
    stateDir: state.dir,
    linearApiKey,
    lock,
    globalStore,
    selfLogins: resolveIgnoredAuthors({
      sourceKind: config.source.kind,
      ...(config.respond === undefined ? {} : { configured: config.respond.ignoreAuthors }),
      ...(config.review === undefined ? {} : { reviewers: config.review.reviewers }),
      ...(env.GHOSTRAIL_SELF_LOGINS === undefined ? {} : { env: env.GHOSTRAIL_SELF_LOGINS }),
    }),
    ...(claudeProfileDir === undefined ? {} : { claudeProfileDir }),
    ...(promptSourceDir === undefined ? {} : { promptSourceDir }),
    ...(repoSlug === undefined ? {} : { repoSlug }),
    secrets,
    logger,
  };
  const envSelfLogins = parseAuthorList(env.GHOSTRAIL_SELF_LOGINS);
  const baseDeps = buildLoopDeps(config, ctx);
  const deps: LoopDeps =
    envSelfLogins.length > 0
      ? {
          ...baseDeps,
          trustedRecurrenceAuthors: [
            ...(baseDeps.trustedRecurrenceAuthors ?? []),
            ...envSelfLogins,
          ],
        }
      : baseDeps;
  return { config, deps, secrets, stateDir: state.dir, ctx, logger };
}

/** `ghostrail run`: drain eligible work once. */
export async function cmdRun(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  cwd = process.cwd(),
  telemetry?: TelemetryClient,
): Promise<number> {
  const flags = parseCommandFlags(argv, { config: "ghostrail.toml", repo: cwd });
  const setup = await prepareLoop(flags, streams, env);
  if (setup === undefined) return 1;

  const startedAt = Date.now();
  const result = await runTick(setup.deps, setup.config);
  let outcome: RunOutcome = "noop";
  if (!result.lockAcquired) {
    outcome = "skipped";
  } else if (result.results.some((r) => r.state === "failed" || r.state === "abandoned")) {
    outcome = "failed";
  } else if (result.results.some((r) => r.state === "blocked")) {
    outcome = "blocked";
  } else if (result.results.some((r) => r.state === "done")) {
    outcome = "done";
  } else if (result.results.some((r) => r.state === "skipped")) {
    outcome = "skipped";
  }
  telemetry?.track({
    event: "factory_run_completed",
    properties: {
      agent_kind: sanitizeAgentKind(setup.config.agent.kind),
      backend_kind: sanitizeBackendKind(setup.config.backend.kind),
      source_kind: sanitizeSourceKind(setup.config.source.kind),
      outcome,
      duration_ms_bucket: bucketDurationMs(Date.now() - startedAt),
    },
  });
  streams.out(`${redactSecrets(JSON.stringify(result, null, 2), setup.secrets)}\n`);
  await pruneMergedBranchesAfterTick(setup);
  await pruneStoreAfterRun(setup);
  return result.results.some((r) => r.state === "failed") ? 1 : 0;
}

interface WatchFlags {
  intervalMs: number;
  intervalLabel: string;
  maxTicks?: number;
  /** Present (true) only when --self-update-restart was given. */
  selfUpdateRestart?: boolean;
}

/**
 * Parse `ghostrail watch` options: `--interval`/`-i <duration>` (default `60s`),
 * an optional `--max-ticks <n>`, and `--self-update-restart`. Returns undefined
 * for a malformed interval.
 */
export function parseWatchFlags(argv: readonly string[]): WatchFlags | undefined {
  let intervalLabel = "60s";
  let maxTicks: number | undefined;
  let selfUpdateRestart = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if ((arg === "--interval" || arg === "-i") && next !== undefined) {
      intervalLabel = next;
      i++;
    } else if (arg === "--max-ticks" && next !== undefined) {
      const n = Number(next);
      if (Number.isSafeInteger(n) && n > 0) maxTicks = n;
      i++;
    } else if (arg === "--self-update-restart") {
      selfUpdateRestart = true;
    }
  }
  const intervalMs = parseDuration(intervalLabel);
  if (intervalMs === null) return undefined;
  return {
    intervalMs,
    intervalLabel,
    ...(maxTicks === undefined ? {} : { maxTicks }),
    ...(selfUpdateRestart ? { selfUpdateRestart: true } : {}),
  };
}

/** Injectables so self-update-restart can be tested without npm or a real process. */
export interface SelfUpdateRestartDeps {
  currentVersion?: string;
  /** The version the registry publishes as `latest`, or undefined if unreachable. */
  latestVersion?: () => Promise<string | undefined>;
  selfUpdate?: (argv: readonly string[], streams: CommandStreams) => Promise<number>;
  /** Relaunches with the same `watch` argv `watch` was originally given. */
  restart?: (watchArgv: readonly string[]) => void;
}

/** Detached so the relaunch survives this process exiting right after. */
function defaultRestart(watchArgv: readonly string[]): void {
  spawn("ghostrail", ["watch", ...watchArgv], { stdio: "inherit", detached: true }).unref();
}

/**
 * `--self-update-restart`'s whole behavior: called between ticks (never
 * mid-tick, since `watchLoop` awaits `tick()` to completion first). Checks
 * whether a newer ghostrail is published; if not, this is a no-op — refusing
 * to start an update *is* the "pause ticks" the feature asks for, since the
 * caller simply lets the loop continue. If a newer version exists, updates the
 * same way `ghostrail self-update` does and, only on success, relaunches a
 * detached process with the exact argv `watch` was given. A failed update is
 * reported and left running on the current version rather than restarted.
 */
/** Public npm registry URL pinned for self-update lookups and installs. */
export const NPM_PUBLIC_REGISTRY = "https://registry.npmjs.org/";

const STRICT_SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const NUMERIC_ID_RE = /^\d+$/;

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function parseStrictSemver(version: string): ParsedSemver | undefined {
  const match = STRICT_SEMVER_RE.exec(version);
  if (!match) return undefined;
  const [, majorStr, minorStr, patchStr, prereleaseStr] = match;
  if (majorStr === undefined || minorStr === undefined || patchStr === undefined) return undefined;
  const prerelease = prereleaseStr === undefined ? [] : prereleaseStr.split(".");
  if (prerelease.some((id) => id.length === 0)) return undefined;
  return {
    major: Number(majorStr),
    minor: Number(minorStr),
    patch: Number(patchStr),
    prerelease,
  };
}

/**
 * Compare two strict semver strings (`major.minor.patch[-prerelease]`).
 * Returns `< 0` if `a < b`, `0` if equal, `> 0` if `a > b`, or `undefined` if
 * either input is not valid strict semver.
 */
export function compareSemver(a: string, b: string): number | undefined {
  const pa = parseStrictSemver(a);
  const pb = parseStrictSemver(b);
  if (pa === undefined || pb === undefined) return undefined;

  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.min(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    const ai = aPre[i] as string;
    const bi = bPre[i] as string;
    if (ai === bi) continue;
    const aNum = NUMERIC_ID_RE.test(ai);
    const bNum = NUMERIC_ID_RE.test(bi);
    if (aNum && bNum) return Number(ai) - Number(bi);
    if (aNum) return -1;
    if (bNum) return 1;
    return ai < bi ? -1 : 1;
  }
  return aPre.length - bPre.length;
}

export async function maybeSelfUpdateAndRestart(
  watchArgv: readonly string[],
  streams: CommandStreams,
  deps: SelfUpdateRestartDeps = {},
): Promise<boolean> {
  const current = deps.currentVersion ?? VERSION;
  const latestVersion = deps.latestVersion ?? registryLatestVersion;
  const selfUpdate = deps.selfUpdate ?? cmdSelfUpdate;
  const restart = deps.restart ?? defaultRestart;

  const latest = await latestVersion();
  if (latest === undefined) return false;
  const cmp = compareSemver(latest, current);
  if (cmp === undefined) {
    streams.err(
      `self-update-restart: refusing invalid registry version "${latest}" (current ${current})\n`,
    );
    return false;
  }
  if (cmp <= 0) {
    if (cmp < 0) {
      streams.err(
        `self-update-restart: refusing downgrade ${current} -> ${latest}; staying on the running version\n`,
      );
    }
    return false;
  }

  streams.err(`self-update-restart: ${current} -> ${latest} available; updating\n`);
  const code = await selfUpdate([], streams);
  if (code !== 0) {
    streams.err("self-update-restart: update failed; staying on the running version\n");
    return false;
  }

  streams.err(`self-update-restart: restarting: ghostrail watch ${watchArgv.join(" ")}\n`);
  restart(watchArgv);
  return true;
}

/** `ghostrail watch`: run ticks on an interval until interrupted (no cron needed). */
/** One pass `watch` can run, returning whatever its tick returns. */
type PassRunner = () => Promise<unknown>;

/**
 * The passes this config can run under `watch`: the fix queue always, plus
 * respond and triage when their sections are present. A section that fails to
 * assemble (a triage source that isn't wired up yet, say) is reported once and
 * left out, rather than throwing on every tick.
 */
function schedulablePasses(
  setup: LoopSetup,
  streams: CommandStreams,
): Partial<Record<PassName, PassRunner>> {
  const passes: Partial<Record<PassName, PassRunner>> = {
    fix: () => runTick(setup.deps, setup.config),
  };
  if (setup.config.respond !== undefined) {
    const { deps, config: respondConfig } = buildRespondDeps(setup.config, setup.ctx);
    passes.respond = () => respondTick(deps, respondConfig);
  }
  if (setup.config.triage !== undefined) {
    try {
      const deps = buildTriageDeps(setup.config, setup.ctx);
      passes.triage = () => triageTick(deps, setup.config);
    } catch (error) {
      streams.err(
        `not watching triage: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }
  if (setup.config.learn !== undefined) {
    try {
      const { deps, config: learnConfig } = buildLearnDeps(setup.config, setup.ctx);
      passes.learn = () => learnTick(deps, learnConfig);
    } catch (error) {
      streams.err(
        `not watching learn: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }
  if (setup.config.release !== undefined) {
    const { deps, config: releaseConfig } = buildReleaseDeps(setup.config, setup.ctx);
    passes.release = () => releaseTick(deps, releaseConfig);
  }
  return passes;
}

/** The intervals for the passes that are actually wired up. */
function intervalsOf(
  config: GhostrailConfig,
  passes: Partial<Record<PassName, PassRunner>>,
): PassIntervals {
  const intervals: PassIntervals = {};
  if (passes.respond !== undefined && config.respond?.everyMs !== undefined) {
    intervals.respond = config.respond.everyMs;
  }
  if (passes.triage !== undefined && config.triage?.everyMs !== undefined) {
    intervals.triage = config.triage.everyMs;
  }
  if (passes.learn !== undefined && config.learn?.everyMs !== undefined) {
    intervals.learn = config.learn.everyMs;
  }
  if (passes.release !== undefined) {
    intervals.release = true;
  }
  return intervals;
}

/** The ", plus respond and triage" tail of the watch banner. */
function describeSchedule(passes: Partial<Record<PassName, PassRunner>>): string {
  const extra = (["respond", "triage", "learn", "release"] as const).filter(
    (pass) => passes[pass] !== undefined,
  );
  return extra.length === 0 ? "" : `, plus ${extra.join(" and ")}`;
}

export async function cmdWatch(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  cwd = process.cwd(),
): Promise<number> {
  const flags = parseCommandFlags(argv, { config: "ghostrail.toml", repo: cwd });
  const watch = parseWatchFlags(argv);
  if (watch === undefined) {
    streams.err('invalid --interval (use e.g. "30s", "5m", "1h")\n');
    return 1;
  }
  // The persisting logger has to be the one the loop deps are built with, not a
  // second one made afterwards: the engine narrates through `ctx.logger`, and a
  // logger `watch` keeps to itself only ever sees pause, resume, and a thrown
  // tick, which is why the log stayed empty (TJ-1682).
  const setup = await prepareLoop(flags, streams, env, (dir, secrets) =>
    watchLogger(streams, secrets, dir),
  );
  if (setup === undefined) return 1;

  const controller = new AbortController();
  const onSignal = (): void => controller.abort();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  const logger = setup.logger;
  // A process killed mid-tick leaves its marker behind; starting up is the one
  // moment we can be certain no tick of ours is running (TJ-1683).
  try {
    await clearTickStarted(setup.stateDir);
  } catch {
    // Display state only. Never worth refusing to start over.
  }
  const passes = schedulablePasses(setup, streams);
  streams.err(
    `watching every ${watch.intervalLabel}${describeSchedule(passes)}; press Ctrl-C to stop\n`,
  );
  let restarting = false;
  try {
    const controlDir = setup.stateDir;
    // In memory, for the life of this process: a restart re-runs every pass
    // once, which is what someone restarting a daemon expects to happen.
    const lastRunAt: PassLastRun = {};
    let lastPruneAt = Date.now();
    const ticks = await watchLoop({
      intervalMs: watch.intervalMs,
      signal: controller.signal,
      logger,
      isEnabled: async () => (await readControl(controlDir)).enabled,
      ...(watch.maxTicks === undefined ? {} : { maxTicks: watch.maxTicks }),
      tick: async () => {
        // Best-effort and for display only (specs/dashboard-log.spec.md): a
        // tick that outlasts the interval is ordinary here, and without this
        // the countdown reaches zero and has nothing left to say (TJ-1683).
        try {
          await markTickStarted(setup.stateDir, Date.now());
        } catch {
          // the countdown is a convenience, not something the loop depends on
        }
        const due = duePasses({
          now: Date.now(),
          intervals: intervalsOf(setup.config, passes),
          lastRunAt,
        });
        let didWork = false;
        for (const pass of due) {
          const run = passes[pass];
          if (run === undefined) continue;
          try {
            const result = await run();
            if (passDidWork(pass, result)) didWork = true;
            // Through the logger, not `streams.out`: this is the most useful
            // line a tick produces, and writing it straight to stdout kept it
            // out of the log the dashboard shows (TJ-1682). `watchLogger`
            // redacts, so this no longer redacts a second time.
            logger.info(`${pass}: ${JSON.stringify(result, null, 2)}`);
          } catch (error) {
            // One broken pass must not disable the other two, and must not
            // kill the loop. It still stamps lastRunAt below: a pass that
            // fails fast would otherwise retry on every base tick, which for
            // an agent-backed pass means spending money in a loop.
            logger.warn(
              `${pass} pass failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
          // `release` has no interval to stamp (see PassIntervals), same as `fix`.
          if (pass !== "fix" && pass !== "release") lastRunAt[pass] = Date.now();
        }
        const pruneNow = Date.now();
        if (shouldPruneOnWatchTick({ now: pruneNow, lastPruneAt, didWork })) {
          await pruneMergedBranchesAfterTick(setup);
          await pruneStoreAfterTick(setup, { now: pruneNow });
          lastPruneAt = pruneNow;
        }
        // Best-effort and for display only (specs/dashboard-log.spec.md): the
        // dashboard's countdown reads this back, but nothing here depends on
        // it, so a write failure must not touch the loop.
        try {
          await writeNextTickAt(setup.stateDir, Date.now() + watch.intervalMs);
        } catch {
          // the countdown is a convenience, not something the loop depends on
        }
        // Checked once per tick, never mid-tick: `watchLoop` awaits this whole
        // callback before starting the next one, so this only ever runs
        // between ticks (specs/self-update-restart.spec.md).
        if (watch.selfUpdateRestart === true) {
          restarting = await maybeSelfUpdateAndRestart(argv, streams);
          if (restarting) controller.abort();
        }
      },
    });
    streams.err(
      restarting ? "stopped for self-update-restart\n" : `stopped after ${ticks} tick(s)\n`,
    );
    return 0;
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  }
}

/** `ghostrail triage`: decompose large issues in the triage queue into sub-issues. */
export async function cmdTriage(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  cwd = process.cwd(),
  telemetry?: TelemetryClient,
): Promise<number> {
  const flags = parseCommandFlags(argv, { config: "ghostrail.toml", repo: cwd });
  const baseSecrets = await applySecrets(flags, env);
  const loaded = await loadConfig(flags, streams, env);
  if (loaded === undefined) return 1;
  if (!assertForkSafe(loaded, streams)) return 1;
  const { config, globalStore, promptSourceDir } = loaded;
  const secrets = mergeForwardedSecrets(baseSecrets, env, config.backend.forwardEnv);
  if (config.triage === undefined) {
    streams.err("no [triage] section in the config; add one to use `ghostrail triage`\n");
    return 1;
  }

  const linearApiKey = env.LINEAR_API_KEY ?? "";
  if (config.source.kind === "linear" && linearApiKey.length === 0) {
    streams.err("LINEAR_API_KEY is not set\n");
    return 1;
  }

  const claudeProfileDir = await resolveClaudeProfile(env);
  const repoSlug = await resolveRepoSlug(config, flags.repo);
  const triageState = await prepareState(flags.repo, config, env, streams);
  const triageWork = await resolveWorkRepo({
    repoPath: flags.repo,
    stateDir: triageState.dir,
    config,
    env,
  });
  if (triageWork.note !== undefined) streams.err(`${triageWork.note}\n`);
  const lock = new FileLock(join(triageState.dir, "lock"), config.guardrails.claimTtlMs);
  const deps = buildTriageDeps(config, {
    repoPath: flags.repo,
    ...(triageWork.path === undefined ? {} : { workRepoPath: triageWork.path }),
    stateDir: triageState.dir,
    linearApiKey,
    lock,
    globalStore,
    ...(claudeProfileDir === undefined ? {} : { claudeProfileDir }),
    ...(promptSourceDir === undefined ? {} : { promptSourceDir }),
    ...(repoSlug === undefined ? {} : { repoSlug }),
    logger: makeLogger(streams, secrets),
    secrets,
  });

  const result = await triageTick(deps, config);
  let triageOutcome: TriageOutcome = "noop";
  if (result.results.some((r) => r.state === "failed")) {
    triageOutcome = "failed";
  } else if (result.results.some((r) => r.state === "split")) {
    triageOutcome = "split";
  }
  telemetry?.track({
    event: "factory_triage_completed",
    properties: {
      agent_kind: sanitizeAgentKind(config.agent.kind),
      outcome: triageOutcome,
    },
  });
  streams.out(`${redactSecrets(JSON.stringify(result, null, 2), secrets)}\n`);
  return result.results.some((r) => r.state === "failed") ? 1 : 0;
}

/** `ghostrail respond`: fold new human PR comments back into their branches. */
export async function cmdRespond(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  cwd = process.cwd(),
  telemetry?: TelemetryClient,
): Promise<number> {
  const flags = parseCommandFlags(argv, { config: "ghostrail.toml", repo: cwd });
  const baseSecrets = await applySecrets(flags, env);
  const loaded = await loadConfig(flags, streams, env);
  if (loaded === undefined) return 1;
  if (!assertForkSafe(loaded, streams)) return 1;
  const { config, globalStore, promptSourceDir } = loaded;
  const secrets = mergeForwardedSecrets(baseSecrets, env, config.backend.forwardEnv);
  if (config.respond === undefined) {
    streams.err("no [respond] section in the config; add one to use `ghostrail respond`\n");
    return 1;
  }

  const linearApiKey = env.LINEAR_API_KEY ?? "";
  // The union of the source kind's built-in bots, `[respond].ignore_authors`,
  // and the environment variable. Without the built-ins, a Linear factory's
  // linkback comment reads as human feedback on every open PR (TJ-1667).
  const selfLogins = resolveIgnoredAuthors({
    sourceKind: config.source.kind,
    ...(config.respond === undefined ? {} : { configured: config.respond.ignoreAuthors }),
    ...(config.review === undefined ? {} : { reviewers: config.review.reviewers }),
    ...(env.GHOSTRAIL_SELF_LOGINS === undefined ? {} : { env: env.GHOSTRAIL_SELF_LOGINS }),
  });

  const claudeProfileDir = await resolveClaudeProfile(env);
  const repoSlug = await resolveRepoSlug(config, flags.repo);
  // Respond's watermarks live with the rest of the repo's state, so a pass run
  // from one checkout does not answer comments another checkout already handled.
  const respondState = await prepareState(flags.repo, config, env, streams);
  const respondWork = await resolveWorkRepo({
    repoPath: flags.repo,
    stateDir: respondState.dir,
    config,
    env,
  });
  if (respondWork.note !== undefined) streams.err(`${respondWork.note}\n`);
  const { deps, config: respondConfig } = buildRespondDeps(config, {
    repoPath: flags.repo,
    ...(respondWork.path === undefined ? {} : { workRepoPath: respondWork.path }),
    stateDir: respondState.dir,
    linearApiKey,
    lock: new FileLock(join(respondState.dir, "lock"), config.guardrails.claimTtlMs),
    globalStore,
    selfLogins,
    ...(claudeProfileDir === undefined ? {} : { claudeProfileDir }),
    ...(promptSourceDir === undefined ? {} : { promptSourceDir }),
    ...(repoSlug === undefined ? {} : { repoSlug }),
    logger: makeLogger(streams, secrets),
    secrets,
  });

  const results = await respondTick(deps, respondConfig);
  let respondOutcome: RespondOutcome = "noop";
  if (results.some((r) => r.state === "failed")) {
    respondOutcome = "failed";
  } else if (results.some((r) => r.state === "blocked")) {
    respondOutcome = "blocked";
  } else if (results.some((r) => r.state === "responded")) {
    respondOutcome = "responded";
  }
  telemetry?.track({
    event: "factory_respond_completed",
    properties: {
      agent_kind: sanitizeAgentKind(config.agent.kind),
      trigger: "human_comment",
      outcome: respondOutcome,
    },
  });
  streams.out(`${redactSecrets(JSON.stringify(results, null, 2), secrets)}\n`);
  return results.some((r) => r.state === "failed") ? 1 : 0;
}

interface LearnFlags {
  dryRun: boolean;
  only?: string;
}

function parseLearnFlags(argv: readonly string[]): LearnFlags | undefined {
  let dryRun = false;
  let only: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--once") {
      const value = argv[i + 1];
      if (value === undefined || value.length === 0 || value.startsWith("-")) {
        return undefined;
      }
      only = value;
      i += 1;
    } else if (arg?.startsWith("--once=")) {
      const value = arg.slice("--once=".length);
      if (value.length === 0) return undefined;
      only = value;
    }
  }
  return only === undefined ? { dryRun } : { dryRun, only };
}

/** `ghostrail learn`: propose factory instruction updates from merged human edits and comments. */
export async function cmdLearn(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  cwd = process.cwd(),
): Promise<number> {
  const learnFlags = parseLearnFlags(argv);
  if (learnFlags === undefined) {
    streams.err("invalid --once value (expected an identifier or path substring)\n");
    return 1;
  }
  const flags = parseCommandFlags(argv, { config: "ghostrail.toml", repo: cwd });
  const baseSecrets = await applySecrets(flags, env);
  const loaded = await loadConfig(flags, streams, env);
  if (loaded === undefined) return 1;
  if (!assertForkSafe(loaded, streams)) return 1;
  const { config, globalStore, promptSourceDir } = loaded;
  const secrets = mergeForwardedSecrets(baseSecrets, env, config.backend.forwardEnv);
  if (config.learn === undefined) {
    streams.err("no [learn] section in the config; add one to use `ghostrail learn`\n");
    return 1;
  }

  const claudeProfileDir = await resolveClaudeProfile(env);
  const repoSlug = await resolveRepoSlug(config, flags.repo);
  const learnState = await prepareState(flags.repo, config, env, streams);
  const learnWork = await resolveWorkRepo({
    repoPath: flags.repo,
    stateDir: learnState.dir,
    config,
    env,
  });
  if (learnWork.note !== undefined) streams.err(`${learnWork.note}\n`);

  const { deps, config: learnConfig } = buildLearnDeps(config, {
    repoPath: flags.repo,
    ...(learnWork.path === undefined ? {} : { workRepoPath: learnWork.path }),
    stateDir: learnState.dir,
    linearApiKey: env.LINEAR_API_KEY ?? "",
    lock: new FileLock(join(learnState.dir, "lock"), config.guardrails.claimTtlMs),
    selfLogins: parseAuthorList(env.GHOSTRAIL_SELF_LOGINS),
    globalStore,
    ...(claudeProfileDir === undefined ? {} : { claudeProfileDir }),
    ...(promptSourceDir === undefined ? {} : { promptSourceDir }),
    ...(repoSlug === undefined ? {} : { repoSlug }),
    logger: makeLogger(streams, secrets),
    secrets,
  });

  const result = await learnTick(deps, learnConfig, {
    dryRun: learnFlags.dryRun,
    ...(learnFlags.only === undefined ? {} : { only: learnFlags.only }),
  });
  streams.out(`${redactSecrets(JSON.stringify(result, null, 2), secrets)}\n`);
  const anyFailed = result.items.some((item) => item.state === "failed");
  return anyFailed ? 1 : 0;
}

/** `ghostrail release`: cut one release now. What "release" means is entirely [release].prompt's business. */
export async function cmdRelease(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  cwd = process.cwd(),
): Promise<number> {
  const flags = parseCommandFlags(argv, { config: "ghostrail.toml", repo: cwd });
  const baseSecrets = await applySecrets(flags, env);
  const loaded = await loadConfig(flags, streams, env);
  if (loaded === undefined) return 1;
  if (!assertForkSafe(loaded, streams)) return 1;
  const { config, globalStore, promptSourceDir } = loaded;
  const secrets = mergeForwardedSecrets(baseSecrets, env, config.backend.forwardEnv);
  if (config.release === undefined) {
    streams.err("no [release] section in the config; add one to use `ghostrail release`\n");
    return 1;
  }

  const claudeProfileDir = await resolveClaudeProfile(env);
  const releaseState = await prepareState(flags.repo, config, env, streams);
  const releaseWork = await resolveWorkRepo({
    repoPath: flags.repo,
    stateDir: releaseState.dir,
    config,
    env,
  });
  if (releaseWork.note !== undefined) streams.err(`${releaseWork.note}\n`);
  // No LINEAR_API_KEY requirement: a release touches no tracker item.
  const { deps, config: releaseConfig } = buildReleaseDeps(config, {
    repoPath: flags.repo,
    ...(releaseWork.path === undefined ? {} : { workRepoPath: releaseWork.path }),
    stateDir: releaseState.dir,
    linearApiKey: env.LINEAR_API_KEY ?? "",
    lock: new FileLock(join(releaseState.dir, "lock"), config.guardrails.claimTtlMs),
    globalStore,
    ...(claudeProfileDir === undefined ? {} : { claudeProfileDir }),
    ...(promptSourceDir === undefined ? {} : { promptSourceDir }),
    logger: makeLogger(streams, secrets),
    secrets,
  });

  const result = await releaseNow(deps, releaseConfig);
  streams.out(`${redactSecrets(JSON.stringify(result, null, 2), secrets)}\n`);
  return result.state === "failed" ? 1 : 0;
}

interface BoardFlags {
  repo: string;
  port: number;
  bind: string;
  token?: string;
  /** True when --repo/-C named a single repository explicitly. */
  repoExplicit?: boolean;
  /** True when --port/-p named the port, rather than it coming from the default. */
  portExplicit: boolean;
  /** True when --no-token opted out of authentication for a non-loopback bind. */
  noToken: boolean;
}

/** Parse `board` / `dashboard` flags: `--repo`, `--port`, `--bind`, `--token`, `--no-token`. */
export function parseBoardFlags(argv: readonly string[], defaults: BoardFlags): BoardFlags {
  const flags: BoardFlags = { ...defaults };
  if (argv.includes("--no-token")) flags.noToken = true;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (next === undefined) continue;
    if (arg === "--repo" || arg === "-C") {
      flags.repo = next;
      flags.repoExplicit = true;
      i++;
    } else if (arg === "--port" || arg === "-p") {
      if (isValidPort(Number(next))) {
        flags.port = Number(next);
        flags.portExplicit = true;
      }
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

/**
 * Bind an HTTP server to `port` (or the next free port in `portCandidates`
 * when the port was not explicitly named), reporting port fallback and friendly
 * `EADDRINUSE` errors consistently for both `board` and `dashboard`.
 */
function listenWithPortFallback(
  server: Server,
  options: {
    name: "board" | "dashboard";
    bind: string;
    port: number;
    portExplicit: boolean;
    streams: CommandStreams;
  },
): Promise<number> {
  const { name, bind, port, portExplicit, streams } = options;
  const candidates = portExplicit ? [port] : portCandidates(port, PORT_FALLBACK_ATTEMPTS);

  return new Promise<number>((resolvePromise) => {
    let index = 0;

    server.on("error", (error) => {
      // Only a busy port is worth retrying, and only when we chose the port
      // ourselves. A port the user named is never moved silently, because
      // something (a bookmark, a proxy) usually depends on that exact number.
      const next = candidates[index + 1];
      if (isAddressInUse(error) && next !== undefined) {
        index++;
        server.listen(next, bind);
        return;
      }
      if (isAddressInUse(error) && portExplicit) {
        streams.err(`${name} error: port ${port} is already in use\n`);
      } else if (isAddressInUse(error)) {
        const last = candidates[candidates.length - 1] ?? port;
        streams.err(`${name} error: no free port between ${port} and ${last}\n`);
      } else {
        streams.err(`${name} error: ${error.message}\n`);
      }
      resolvePromise(1);
    });

    const first = candidates[0] ?? port;
    server.listen(first, bind, () => {
      const bound = candidates[index] ?? first;
      if (bound !== port) {
        streams.out(`port ${port} was busy, using ${bound}\n`);
      }
      streams.out(`ghostrail ${name} on http://${bind}:${bound}/\n`);
    });
  });
}

async function serveSingleRepoBoard(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv,
  cwd: string,
  options: { defaultPort: number; name: "board" | "dashboard" },
): Promise<number> {
  const { defaultPort, name } = options;
  const preExistingBoardToken = normalizeToken(env.GHOSTRAIL_BOARD_TOKEN);
  const preFlags = parseBoardFlags(argv, {
    repo: cwd,
    port: defaultPort,
    bind: "127.0.0.1",
    portExplicit: false,
    noToken: false,
  });
  const repoPath = isAbsolute(preFlags.repo) ? preFlags.repo : resolve(cwd, preFlags.repo);
  await applySecrets({ config: "ghostrail.toml", repo: repoPath }, env);
  const envToken = preExistingBoardToken ?? normalizeToken(env.GHOSTRAIL_BOARD_TOKEN);
  if (envToken !== undefined) {
    env.GHOSTRAIL_BOARD_TOKEN = envToken;
  }

  const flags = parseBoardFlags(argv, {
    repo: cwd,
    port: defaultPort,
    bind: "127.0.0.1",
    portExplicit: false,
    noToken: false,
    ...(envToken === undefined ? {} : { token: envToken }),
  });

  // A --port that failed validation leaves the default in place. Say so, rather
  // than quietly serving somewhere the user did not ask for.
  if (!flags.portExplicit && (argv.includes("--port") || argv.includes("-p"))) {
    streams.err("ignoring --port: must be a whole number from 1 to 65535\n");
  }

  // A token wins over --no-token: given a contradictory command line, serving
  // authenticated is the safer reading and almost certainly what was meant.
  const token = normalizeToken(flags.token);
  const unauthenticated = flags.noToken && token === undefined;
  if (unauthenticated && !isLoopback(flags.bind)) {
    streams.err(
      `serving the ${name} unauthenticated (read-only) on ${flags.bind}: anyone who can reach this host can read your run history, issue titles, branch names, and gate output; write routes are refused without a token\n`,
    );
  } else if (!isLoopback(flags.bind) && token !== undefined) {
    streams.err(
      `warning: serving the ${name} over plain HTTP on ${flags.bind}; prefer SSH port-forwarding or a TLS reverse proxy on untrusted networks\n`,
    );
  }

  // The config, not just the checkout's origin: a factory with `[factory].source`
  // is keyed on that, so reading the origin alone would point the board at a
  // different repo's history than the one the runs are written to.
  const boardConfig = await configAt(repoPath, env);
  const store = new FileStore((await stateDirFor(repoPath, boardConfig, env)).dir);
  const gitHost = new GhHost(repoGhRunner(repoPath), await resolveRepoSlug(boardConfig, repoPath));
  let server: ReturnType<typeof createBoardServer>;
  try {
    server = createBoardServer(store, {
      bind: flags.bind,
      gitHost,
      control: fileControl(store.dir),
      // Same directory `buildRespondDeps` resolves for this repo and config
      // (`stateDirFor`), so a "Fix CI" click here is what the next
      // `ghostrail respond` tick actually reads.
      ciFixQueue: new FileCiFixQueueStore(join(store.dir, "ci-fix-queue.json")),
      ...(flags.token === undefined ? {} : { token: flags.token }),
      ...(unauthenticated ? { allowNoToken: true } : {}),
    });
  } catch (error) {
    streams.err(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  return listenWithPortFallback(server, {
    name,
    bind: flags.bind,
    port: flags.port,
    portExplicit: flags.portExplicit,
    streams,
  });
}

/** `ghostrail board`: hidden compatibility alias for single-repo `ghostrail dashboard -C <path>`. */
export async function cmdBoard(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  cwd = process.cwd(),
): Promise<number> {
  return serveSingleRepoBoard(argv, streams, env, cwd, {
    defaultPort: DEFAULT_BOARD_PORT,
    name: "board",
  });
}

/** The cross-ghostrail dashboard's default port, one above the board's. */
export const DEFAULT_DASHBOARD_PORT = 5051;

/**
 * The `owner/repo` slug for a registered ghostrail, for `gh --repo`.
 *
 * The registry's `repo` is the ghostrail's identity and is already canonical
 * (`host/owner/name`), so it answers this without running anything. Two entries
 * cannot: `local:<path>` has no remote by definition, and an entry written
 * before repo identities existed has no `repo` at all. Both fall back to
 * `resolveRepoSlug` with the repo's config and origin.
 *
 * Undefined is not a failure. It leaves `gh` to infer the repo from the
 * checkout, exactly as an unscoped invocation always has.
 */
async function dashboardRepoSlug(entry: Ghostrail, env: CommandEnv): Promise<string | undefined> {
  const repo = entry.repo;
  if (repo !== undefined && !repo.startsWith("local:")) {
    const parts = repo.split("/");
    if (parts.length === 3) return `${parts[1]}/${parts[2]}`;
  }
  return resolveRepoSlug(await configAt(entry.path, env), entry.path);
}

/** Build the dashboard server's dependencies from the real environment. */
export function dashboardDeps(env: CommandEnv, manager: ServiceManager): DashboardDeps {
  const store = globalStoreFor(env);
  // A ghostrail's slug does not change while the dashboard runs, and resolving
  // it can cost a `git` call. The page refetches PR status for every expanded
  // row every 10s, so without this that cost recurs for as long as a row is
  // open. Keyed on the identity, so two clones of one repo share the answer.
  const slugs = new Map<string, Promise<string | undefined>>();
  const slugFor = (entry: Ghostrail): Promise<string | undefined> => {
    const key = entryKey(entry);
    const known = slugs.get(key);
    if (known !== undefined) return known;
    const resolving = dashboardRepoSlug(entry, env);
    slugs.set(key, resolving);
    return resolving;
  };
  const ciFixQueues = new Map<string, FileCiFixQueueStore>();
  const ciFixQueueFor = async (entry: Ghostrail): Promise<FileCiFixQueueStore> => {
    const dir = await defaultStateDir(entry);
    let queue = ciFixQueues.get(dir);
    if (queue === undefined) {
      queue = new FileCiFixQueueStore(join(dir, "ci-fix-queue.json"));
      ciFixQueues.set(dir, queue);
    }
    return queue;
  };
  return {
    // Constructing this runs nothing; only a request that needs it spends a
    // subprocess. A machine with no `gh` and no credentials still serves the
    // whole dashboard, with PR status reported as unavailable.
    prStatus: async (entry, prNumber) =>
      new GhHost(repoGhRunner(entry.path), await slugFor(entry)).getPrStatus(prNumber),
    // The same directory `buildRespondDeps` resolves for this repo and
    // config, so a "Fix CI" click here is what that ghostrail's next
    // `ghostrail respond` tick actually reads. Cached per stateDir so
    // concurrent requests share the store's in-process write serialization.
    ciFixQueue: ciFixQueueFor,
    // Posts the same trigger comment a human typing "resolve conflicts and
    // merge" by hand would; the next respond pass does the actual work (see
    // specs/dashboard-review-mode.spec.md). A machine with no `gh` and no
    // credentials still serves the whole dashboard; the route just answers
    // 503 rather than failing to start.
    mergeTrigger: async (entry, prNumber) =>
      new GhHost(repoGhRunner(entry.path), await slugFor(entry)).postComment(
        prNumber,
        MERGE_TRIGGER_COMMENT,
      ),
    releaseEnabled: (path) => releaseEnabledFor(path, env),
    // Queuing a release is a local file write plus a store event, not a `gh`
    // call, so this never needs the "no credentials" fallback mergeTrigger has.
    releaseTrigger: async (entry) => {
      const dir = await defaultStateDir(entry);
      return requestRelease(dir, new FileStore(dir));
    },
    readRegistry: () => store.readRegistry(),
    writeRegistry: (entries) => store.writeRegistry(entries),
    health: ghostrailHealth,
    displayName: (entry) => resolveDisplayName(entry),
    stateDir: defaultStateDir,
    states: async (entries) => {
      if ((await manager.kind()) !== "systemd") return new Map();
      const resolved = await Promise.all(
        entries.map(async (e) => {
          const liveName = await resolveDisplayName(e);
          const key = entryKey(e);
          const liveUnit = unitName(liveName, key);
          const fallbackUnit = e.name === liveName ? undefined : unitName(e.name, key);
          return { entry: e, liveUnit, fallbackUnit };
        }),
      );
      const queryUnits = [
        ...new Set(
          resolved.flatMap((r) =>
            r.fallbackUnit === undefined ? [r.liveUnit] : [r.liveUnit, r.fallbackUnit],
          ),
        ),
      ];
      const byUnit = await manager.states(queryUnits);
      // Keyed by path, since that is a ghostrail's identity everywhere else.
      return new Map(
        resolved.map((r) => {
          const liveState = byUnit.get(r.liveUnit);
          if (liveState !== undefined && liveState !== "inactive" && liveState !== "unknown") {
            return [r.entry.path, liveState];
          }
          const fallbackState =
            r.fallbackUnit === undefined ? undefined : byUnit.get(r.fallbackUnit);
          if (
            fallbackState !== undefined &&
            fallbackState !== "inactive" &&
            fallbackState !== "unknown"
          ) {
            return [r.entry.path, fallbackState];
          }
          return [r.entry.path, liveState ?? fallbackState ?? "unknown"];
        }),
      );
    },
  };
}

/**
 * `ghostrail dashboard`: serve every registered ghostrail, or a single
 * repository's run store when `-C`/`--repo` is given.
 *
 * This is what the dashboard's service unit invokes, the way `watch` is what a
 * ghostrail's unit invokes. Running it by hand works, but `ghostrail start` is
 * how most people will meet it.
 */
export async function cmdDashboard(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  manager: ServiceManager = systemdManager(env as NodeJS.ProcessEnv),
  cwd = process.cwd(),
): Promise<number> {
  const preFlags = parseBoardFlags(argv, {
    repo: cwd,
    port: DEFAULT_DASHBOARD_PORT,
    bind: "127.0.0.1",
    portExplicit: false,
    noToken: false,
  });
  if (preFlags.repoExplicit) {
    return serveSingleRepoBoard(argv, streams, env, cwd, {
      defaultPort: DEFAULT_DASHBOARD_PORT,
      name: "dashboard",
    });
  }

  const preExistingBoardToken = normalizeToken(env.GHOSTRAIL_BOARD_TOKEN);
  await applyGlobalSecrets(env);
  const envToken = preExistingBoardToken ?? normalizeToken(env.GHOSTRAIL_BOARD_TOKEN);
  if (envToken !== undefined) {
    env.GHOSTRAIL_BOARD_TOKEN = envToken;
  }

  const flags = parseBoardFlags(argv, {
    repo: ".",
    port: DEFAULT_DASHBOARD_PORT,
    bind: "127.0.0.1",
    portExplicit: false,
    noToken: false,
    ...(envToken === undefined ? {} : { token: envToken }),
  });

  if (!flags.portExplicit && (argv.includes("--port") || argv.includes("-p"))) {
    streams.err("ignoring --port: must be a whole number from 1 to 65535\n");
  }

  const token = normalizeToken(flags.token);
  const unauthenticated = flags.noToken && token === undefined;
  if (unauthenticated && !isLoopback(flags.bind)) {
    streams.err(
      `serving the dashboard unauthenticated (read-only) on ${flags.bind}: anyone who can reach this host can read your run history and fleet status; write routes are refused without a token\n`,
    );
  } else if (!isLoopback(flags.bind) && token !== undefined) {
    streams.err(
      `warning: serving the dashboard over plain HTTP on ${flags.bind}; prefer SSH port-forwarding or a TLS reverse proxy on untrusted networks\n`,
    );
  }

  let server: ReturnType<typeof createDashboardServer>;
  try {
    server = createDashboardServer(dashboardDeps(env, manager), {
      bind: flags.bind,
      ...(flags.token === undefined ? {} : { token: flags.token }),
      ...(unauthenticated ? { allowNoToken: true } : {}),
    });
  } catch (error) {
    streams.err(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  return listenWithPortFallback(server, {
    name: "dashboard",
    bind: flags.bind,
    port: flags.port,
    portExplicit: flags.portExplicit,
    streams,
  });
}

/** `ghostrail artifacts`: list the shared artifacts available in the global store. */
export async function cmdArtifacts(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
): Promise<number> {
  const dir = resolveGlobalDir(
    { GHOSTRAIL_HOME: env.GHOSTRAIL_HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME },
    homedir(),
  );
  const names = await new GlobalStore(dir).listArtifacts();
  streams.out(`global store: ${dir}\n`);
  if (names.length === 0) {
    streams.out(
      `no artifacts yet. add .md files under ${join(dir, "artifacts")}/ to share them.\n`,
    );
    return 0;
  }
  streams.out(`artifacts:\n${names.map((name) => `  ${name}`).join("\n")}\n`);
  return 0;
}

/**
 * How a registered ghostrail stands on disk. A stale entry is reported and
 * never auto-pruned: an unmounted drive or a moved repo does not mean the
 * operator stopped wanting that ghostrail, and quietly deleting their config to
 * tidy a listing would be presumptuous.
 */
export type GhostrailHealth = "ok" | "no config" | "missing";

/** Check one registered path without trusting the registry's own claims. */
export async function ghostrailHealth(path: string): Promise<GhostrailHealth> {
  if (!(await pathExists(path))) return "missing";
  return (await resolveConfigPath(path)) !== undefined ? "ok" : "no config";
}

/**
 * Whether a registered ghostrail has `[release]` configured — the dashboard's
 * gate for showing the release button. False for anything that cannot be
 * read or parsed, the same leniency `ghostrailHealth` already has: a config
 * problem hides the button rather than erroring the whole listing.
 */
export async function releaseEnabledFor(
  path: string,
  env: CommandEnv = process.env,
): Promise<boolean> {
  const configPath = await resolveConfigPath(path);
  if (configPath === undefined) return false;
  try {
    const layered = await loadLayeredConfigForRepo({ repoPath: path, configPath, env });
    return layered.parsed.ok && layered.parsed.value.release !== undefined;
  } catch {
    return false;
  }
}

/** `ghostrail ls`: the ghostrails this account knows about. */
export async function cmdLs(
  _argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
): Promise<number> {
  const store = globalStoreFor(env);
  const entries = await store.readRegistry();

  if (entries === undefined) {
    streams.err(`cannot parse ${store.registryPath()}\n`);
    streams.err("fix or remove it; a registry that does not parse is treated as none at all\n");
    return 1;
  }
  if (entries.length === 0) {
    streams.out("no ghostrails registered yet\n");
    streams.out("`ghostrail init <template>` registers a new one, and\n");
    streams.out("`ghostrail init <template> --update` adopts a repo set up before the registry\n");
    return 0;
  }

  const rows = await Promise.all(
    entries.map(async (entry) => ({
      entry,
      name: await resolveDisplayName(entry),
      health: await ghostrailHealth(entry.path),
    })),
  );
  const width = Math.max(...rows.map((row) => row.name.length));
  streams.out(`${store.registryPath()}\n\n`);
  for (const { entry, name, health } of rows) {
    const watch = entry.watch ? "watch" : "  off";
    const note = health === "ok" ? "" : `  (${health})`;
    streams.out(`  ${watch}  ${name.padEnd(width)}  ${entry.path}${note}\n`);
  }
  if (rows.some((row) => row.health !== "ok")) {
    streams.out("\nsome entries no longer resolve. remove one by deleting its block from\n");
    streams.out(`${store.registryPath()}\n`);
  }
  return 0;
}

/** Resolve the absolute path of the running ghostrail binary, for a unit file. */
function ghostrailExecPath(): string {
  return process.argv[1] ?? "ghostrail";
}

/** A ghostrail's configured agent timeout, for the unit's stop timeout. */
async function agentTimeoutMs(repo: string, env: CommandEnv = process.env): Promise<number> {
  const config = await configAt(repo, env);
  return config?.guardrails.timeoutMs ?? 30 * 60_000;
}

/** Flags shared by start/stop/status: which ghostrails to act on. */
interface SelectFlags {
  all: boolean;
  names: string[];
  interval: string;
  yes: boolean;
  /** The dashboard comes up with the ghostrails unless this is set. */
  noDashboard: boolean;
  /** Address the dashboard binds. Loopback unless asked otherwise. */
  dashboardBind: string;
  dashboardPort: number;
  /** Token for the dashboard, required to bind it anywhere but loopback. */
  dashboardToken: string | undefined;
  /**
   * Opt out of authentication for a non-loopback bind, the same escape hatch
   * `ghostrail dashboard --no-token` already offers. A token wins over it, so a
   * contradictory command line serves the authenticated reading.
   */
  dashboardNoToken: boolean;
}

function parseSelectFlags(argv: readonly string[]): SelectFlags {
  const flags: SelectFlags = {
    all: false,
    names: [],
    interval: "5m",
    yes: false,
    noDashboard: false,
    dashboardBind: "127.0.0.1",
    dashboardPort: DEFAULT_DASHBOARD_PORT,
    dashboardToken: undefined,
    dashboardNoToken: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--all" || arg === "-a") flags.all = true;
    else if ((arg === "--name" || arg === "-n") && next !== undefined) {
      flags.names.push(next);
      i++;
    } else if ((arg === "--interval" || arg === "-i") && next !== undefined) {
      flags.interval = next;
      i++;
    } else if (arg === "--yes" || arg === "-y") flags.yes = true;
    else if (arg === "--no-dashboard") flags.noDashboard = true;
    else if (arg === "--dashboard-bind" && next !== undefined) {
      flags.dashboardBind = next;
      i++;
    } else if (arg === "--dashboard-port" && next !== undefined) {
      const port = Number(next);
      if (Number.isInteger(port) && port >= 1 && port <= 65535) flags.dashboardPort = port;
      i++;
    } else if (arg === "--dashboard-token" && next !== undefined) {
      flags.dashboardToken = next;
      i++;
    } else if (arg === "--dashboard-no-token") flags.dashboardNoToken = true;
  }
  return flags;
}

/** Load the registry, reporting the two failure shapes distinctly. */
async function loadRegistry(
  store: GlobalStore,
  streams: CommandStreams,
): Promise<Ghostrail[] | undefined> {
  const entries = await store.readRegistry();
  if (entries === undefined) {
    streams.err(`cannot parse ${store.registryPath()}\n`);
    return undefined;
  }
  if (entries.length === 0) {
    streams.out("no ghostrails registered yet\n");
    streams.out("`ghostrail init <template>` registers one, and\n");
    streams.out("`ghostrail init <template> --update` adopts an existing repo\n");
  }
  return entries;
}

/** Say what platform we are on when there is no service manager to use. */
function explainNoManager(kind: ManagerKind, streams: CommandStreams, interval: string): void {
  if (kind === "launchd") {
    streams.err("this machine uses launchd, which ghostrail cannot install services for yet\n");
  } else {
    streams.err("no user service manager found (looked for systemd)\n");
  }
  streams.err(
    `run a ghostrail by hand instead:\n  cd <repo> && ghostrail watch --interval ${interval}\n`,
  );
}

/**
 * Unit file names this ghostrail may have owned under an earlier identity or
 * display name, excluding `current`.
 */
async function staleUnitCandidates(
  manager: ServiceManager,
  entry: Ghostrail,
  current: string,
  previousName?: string,
): Promise<string[]> {
  const candidates = new Set<string>([
    unitName(entry.name, entry.path),
    ...(entry.repo === undefined ? [] : [unitName(entry.name, entry.repo)]),
  ]);
  if (previousName !== undefined && previousName !== entry.name) {
    candidates.add(unitName(previousName, entry.path));
    if (entry.repo !== undefined) candidates.add(unitName(previousName, entry.repo));
  }
  if (manager.listUnits !== undefined) {
    try {
      for (const existing of await manager.listUnits()) {
        if (
          isUnitForIdentity(existing, entry.path) ||
          (entry.repo !== undefined && isUnitForIdentity(existing, entry.repo))
        ) {
          candidates.add(existing);
        }
      }
    } catch {
      // Best-effort scan; explicit candidates above still apply.
    }
  }
  candidates.delete(current);
  return [...candidates];
}

/**
 * Stop and delete units this ghostrail owned under an earlier name.
 *
 * Two things move a unit's name: adopting a repo identity (the hash stops being
 * of the checkout path) and renaming the ghostrail. Both leave an enabled unit
 * behind that still points at the same repo, which is a second watcher for work
 * only one should do. Best-effort: failing to tidy up must never stop `start`.
 */
async function retireStaleUnits(
  manager: ServiceManager,
  entry: Ghostrail,
  current: string,
  streams: CommandStreams,
  previousName?: string,
): Promise<void> {
  const candidates = await staleUnitCandidates(manager, entry, current, previousName);
  for (const stale of candidates) {
    try {
      await manager.disable(stale);
      await manager.remove(stale);
    } catch {
      // Tidying is a courtesy; the ghostrail still starts without it.
      streams.err(`  note     ${entry.name}: could not remove the old unit ${stale}\n`);
    }
  }
}

/**
 * `ghostrail start`: choose which ghostrails should be running, record that in
 * the registry, and make the services match.
 */
export async function cmdStart(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  ask: Asker = askOnTerminal,
  isTty: boolean = process.stdin.isTTY === true,
  manager: ServiceManager = systemdManager(env as NodeJS.ProcessEnv),
): Promise<number> {
  const flags = parseSelectFlags(argv);
  const store = globalStoreFor(env);
  const rawEntries = await loadRegistry(store, streams);
  if (rawEntries === undefined) return 1;
  if (rawEntries.length === 0) return 0;

  const previousNames = new Map(rawEntries.map((e) => [e.path, e.name]));
  const entries: Ghostrail[] = await Promise.all(
    rawEntries.map(async (e) => ({ ...e, name: await resolveDisplayName(e) })),
  );

  // Which ghostrails should be watched after this command.
  let chosen: Ghostrail[];
  if (flags.all) {
    chosen = [...entries];
  } else if (flags.names.length > 0) {
    const wanted = new Set(flags.names);
    chosen = entries.filter((e) => wanted.has(e.name) || wanted.has(e.path));
    const missing = flags.names.filter((n) => !entries.some((e) => e.name === n || e.path === n));
    for (const name of missing) streams.err(`no registered ghostrail named ${name}\n`);
    if (missing.length > 0) return 1;
  } else if (isTty && !flags.yes) {
    streams.out("Which ghostrails do you want to start?\n");
    chosen = [];
    for (const entry of entries) {
      // Pre-answered from `watch`, so the prompt reflects the standing decision
      // rather than asking it fresh every time.
      if (await ask(`  ${entry.name}  (${entry.path})`, entry.watch)) chosen.push(entry);
    }
  } else {
    chosen = entries.filter((e) => e.watch);
  }

  const chosenPaths = new Set(chosen.map((e) => e.path));

  const kind = await manager.kind();
  if (kind !== "systemd") {
    explainNoManager(kind, streams, flags.interval);
    return 1;
  }

  // The selection IS the watch flag. One piece of state, so the CLI, the
  // dashboard, and the units cannot disagree about what should be running.
  const updated = entries.map((e) => ({ ...e, watch: chosenPaths.has(e.path) }));
  await store.writeRegistry(updated);

  let failed = false;
  for (const entry of updated) {
    const unit = unitName(entry.name, entryKey(entry));
    // A unit this ghostrail used to own. The name is a hash of the identity, so
    // it changes when a path-keyed entry gains a repo identity, and again if
    // the display name changes. Left alone, the old unit stays enabled and
    // pointed at the same repo, so two watchers race exactly as they did before
    // any of this. Retire it before installing the new one.
    await retireStaleUnits(manager, entry, unit, streams, previousNames.get(entry.path));
    if (!entry.watch) {
      const error = await manager.disable(unit);
      if (error === undefined) streams.out(`  stopped  ${entry.name}\n`);
      continue;
    }
    if ((await ghostrailHealth(entry.path)) !== "ok") {
      streams.err(`  skipped  ${entry.name}: ${entry.path} has no ghostrail.toml\n`);
      failed = true;
      continue;
    }
    // Said here as well as at run time: this is where someone configures a
    // ghostrail, and the moment they can still change their mind cheaply.
    const startConfig = await configAt(entry.path, env);
    const startAdvice = startConfig === undefined ? undefined : concurrencyAdvice(startConfig);
    if (startAdvice !== undefined) streams.err(`  note     ${entry.name}: ${startAdvice}\n`);
    const spec: UnitSpec = {
      name: entry.name,
      repo: entryKey(entry),
      path: entry.path,
      exec: ghostrailExecPath(),
      interval: flags.interval,
      stopTimeoutSec: stopTimeoutSeconds(await agentTimeoutMs(entry.path, env)),
      // Captured here, from the shell that ran `start`, because this is the
      // only moment ghostrail sees the operator's environment. The service
      // itself only ever sees the manager's.
      searchPath: servicePath(env.PATH, ghostrailExecPath()),
    };
    const { outcome, file } = await manager.install(spec);
    if (outcome === "hand-edited") {
      streams.err(`  skipped  ${entry.name}: ${file} was edited; remove it to regenerate\n`);
      failed = true;
      continue;
    }
    const error = await manager.enable(unit);
    if (error !== undefined) {
      streams.err(`  failed   ${entry.name}: ${error}\n`);
      failed = true;
      continue;
    }
    streams.out(
      `  started  ${entry.name}  (${outcome === "written" ? "new unit" : "unit unchanged"})\n`,
    );
  }

  // The dashboard is how you see what any of this is doing, so it comes up with
  // the ghostrails rather than being a command to remember.
  if (!flags.noDashboard) {
    const preExistingBoardToken = normalizeToken(env.GHOSTRAIL_BOARD_TOKEN);
    const secretsEnv: CommandEnv = { ...env };
    await applyGlobalSecrets(secretsEnv);
    const explicitToken =
      normalizeToken(flags.dashboardToken) ??
      preExistingBoardToken ??
      normalizeToken(secretsEnv.GHOSTRAIL_BOARD_TOKEN);
    // A token wins over --dashboard-no-token, matching `dashboard` itself:
    // given a contradictory command line, serve the authenticated reading.
    // When neither an explicit token nor --dashboard-no-token is supplied,
    // persist an auto-generated token in the global config dir so the
    // long-lived dashboard service is authenticated by default.
    const globalDir = resolveGlobalDir(
      { GHOSTRAIL_HOME: env.GHOSTRAIL_HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME },
      homedir(),
    );
    const token =
      explicitToken ?? (flags.dashboardNoToken ? undefined : await ensureDashboardToken(globalDir));
    // Quoting in a unit file only goes so far. Rather than half-escaping, refuse
    // a token that cannot be written cleanly and say which characters are out.
    if (token !== undefined && /["'\\\n\r]/.test(token)) {
      streams.err(
        "  skipped  dashboard: a dashboard token cannot contain quotes, backslashes, or newlines\n",
      );
      return 1;
    }
    // Non-loopback is part of the condition, so a loopback unit never carries
    // `--no-token`. On loopback the flag changes nothing today, but it would sit
    // in the unit waiting for someone to hand-edit the bind, and then quietly
    // mean "serve this to the network unauthenticated".
    const unauthenticated =
      flags.dashboardNoToken && token === undefined && !isLoopback(flags.dashboardBind);
    if (!isLoopback(flags.dashboardBind)) {
      if (unauthenticated) {
        // Loud, because it is not a footgun anyone should hit silently: the unit
        // outlives the command, and nothing later in its life says it is open.
        streams.err(
          `  warning  dashboard: serving ${flags.dashboardBind} unauthenticated (read-only); anyone who can reach this host can read your run history and fleet status; write routes are refused without a token\n`,
        );
      } else if (token !== undefined) {
        streams.err(
          `  warning  dashboard: serving over plain HTTP on ${flags.dashboardBind}; prefer SSH port-forwarding or a TLS reverse proxy on untrusted networks\n`,
        );
      }
    }
    const outcome = await manager.installRaw(
      DASHBOARD_UNIT,
      renderDashboardUnit(
        ghostrailExecPath(),
        flags.dashboardPort,
        flags.dashboardBind,
        token,
        unauthenticated,
      ),
    );
    if (outcome === "hand-edited") {
      streams.err("  skipped  dashboard: its unit was edited; remove it to regenerate\n");
      failed = true;
    } else {
      const error = await manager.enable(DASHBOARD_UNIT);
      if (error === undefined) {
        const url =
          token === undefined
            ? `http://${flags.dashboardBind}:${flags.dashboardPort}/`
            : `http://${flags.dashboardBind}:${flags.dashboardPort}/?token=${encodeURIComponent(token)}`;
        streams.out(`  started  dashboard  ${url}\n`);
      } else {
        streams.err(`  failed   dashboard: ${error}\n`);
        failed = true;
      }
    }
  }

  streams.out(
    "\n`watch` ticks the fix queue every interval, plus respond and triage on their own (`[respond].every`, `[triage].every`)\n",
  );
  return failed ? 1 : 0;
}

/** `ghostrail stop`: take ghostrails down without changing what should run. */
export async function cmdStop(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  manager: ServiceManager = systemdManager(env as NodeJS.ProcessEnv),
): Promise<number> {
  const flags = parseSelectFlags(argv);
  const store = globalStoreFor(env);
  const rawEntries = await loadRegistry(store, streams);
  if (rawEntries === undefined) return 1;
  if (rawEntries.length === 0) return 0;

  const resolved = await Promise.all(
    rawEntries.map(async (entry) => ({
      entry: { ...entry, name: await resolveDisplayName(entry) },
      previousName: entry.name,
    })),
  );

  const wanted = new Set(flags.names);
  const targets =
    flags.names.length > 0
      ? resolved.filter(
          (r) => wanted.has(r.entry.name) || wanted.has(r.previousName) || wanted.has(r.entry.path),
        )
      : resolved.filter((r) => flags.all || r.entry.watch);

  if (targets.length === 0) {
    streams.out("nothing to stop\n");
    return 0;
  }
  const kind = await manager.kind();
  if (kind !== "systemd") {
    explainNoManager(kind, streams, flags.interval);
    return 1;
  }

  // Say this before the first stop, not after: an in-flight tick is not
  // interrupted, so this can sit for minutes and look hung.
  streams.out("stopping; a ghostrail mid-tick finishes its run first, which can take minutes\n");
  let failed = false;
  for (const { entry, previousName } of targets) {
    const unit = unitName(entry.name, entryKey(entry));
    const error = await manager.disable(unit);
    for (const stale of await staleUnitCandidates(manager, entry, unit, previousName)) {
      await manager.disable(stale);
    }
    if (error !== undefined) {
      streams.err(`  failed   ${entry.name}: ${error}\n`);
      failed = true;
      continue;
    }
    streams.out(`  stopped  ${entry.name}\n`);
  }

  // The dashboard came up with them, so it goes down with them. Leaving it
  // serving a board of things that are not running would be its own confusion.
  if (!flags.noDashboard) {
    const error = await manager.disable(DASHBOARD_UNIT);
    if (error === undefined) streams.out("  stopped  dashboard\n");
    else {
      streams.err(`  failed   dashboard: ${error}\n`);
      failed = true;
    }
  }
  // Deliberately does not touch `watch`: "not running now" and "should not run"
  // are different statements, and only the operator makes the second one.
  return failed ? 1 : 0;
}

/** `ghostrail status`: what each ghostrail is doing, and what it should be doing. */
export async function cmdStatus(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  manager: ServiceManager = systemdManager(env as NodeJS.ProcessEnv),
): Promise<number> {
  const store = globalStoreFor(env);
  const rawEntries = await loadRegistry(store, streams);
  if (rawEntries === undefined) return 1;
  if (rawEntries.length === 0) return 0;

  const resolved = await Promise.all(
    rawEntries.map(async (entry) => {
      const liveName = await resolveDisplayName(entry);
      const key = entryKey(entry);
      const liveUnit = unitName(liveName, key);
      const fallbackUnit = entry.name === liveName ? undefined : unitName(entry.name, key);
      return { entry: { ...entry, name: liveName }, liveUnit, fallbackUnit };
    }),
  );

  const kind = await manager.kind();
  const queryUnits = [
    ...new Set(
      resolved.flatMap((r) =>
        r.fallbackUnit === undefined ? [r.liveUnit] : [r.liveUnit, r.fallbackUnit],
      ),
    ),
  ];
  const states = kind === "systemd" ? await manager.states(queryUnits) : new Map<string, string>();

  const width = Math.max(...resolved.map((r) => r.entry.name.length));
  for (const { entry, liveUnit, fallbackUnit } of resolved) {
    let state = "unknown";
    if (kind === "systemd") {
      const liveState = states.get(liveUnit);
      const fallbackState = fallbackUnit === undefined ? undefined : states.get(fallbackUnit);
      if (liveState !== undefined && liveState !== "inactive" && liveState !== "unknown") {
        state = liveState;
      } else if (
        fallbackState !== undefined &&
        fallbackState !== "inactive" &&
        fallbackState !== "unknown"
      ) {
        state = fallbackState;
      } else {
        state = liveState ?? fallbackState ?? "unknown";
      }
    }
    const health = await ghostrailHealth(entry.path);
    const wants = entry.watch ? "watch" : "  off";
    const note = health === "ok" ? "" : `  (${health})`;
    streams.out(
      `  ${wants}  ${state.padEnd(8)}  ${entry.name.padEnd(width)}  ${entry.path}${note}\n`,
    );
  }
  if (kind === "systemd") {
    // Listed with the ghostrails so "what is running" has one answer, not two.
    const dash = (await manager.states([DASHBOARD_UNIT])).get(DASHBOARD_UNIT) ?? "unknown";
    const token = await resolveStatusDashboardToken(env);
    const dashUrl =
      token === undefined
        ? `http://127.0.0.1:${DEFAULT_DASHBOARD_PORT}/`
        : `http://127.0.0.1:${DEFAULT_DASHBOARD_PORT}/?token=${encodeURIComponent(token)}`;
    streams.out(`\n        ${dash.padEnd(8)}  dashboard  ${dashUrl}\n`);
  } else {
    streams.out("\nno supported service manager here, so nothing is reported as running\n");
  }
  return 0;
}

/** Parse GHOSTRAIL_BOARD_TOKEN from a systemd dashboard unit file. */
function parseDashboardUnitToken(unitContent: string): string | undefined {
  const match =
    /^Environment=(?:"GHOSTRAIL_BOARD_TOKEN=([^"\r\n]*)"|GHOSTRAIL_BOARD_TOKEN="([^"\r\n]*)"|GHOSTRAIL_BOARD_TOKEN=([^\s\r\n]*))$/m.exec(
      unitContent,
    );
  const raw = match?.[1] ?? match?.[2] ?? match?.[3];
  return raw === undefined ? undefined : normalizeToken(raw.replace(/%%/g, "%"));
}

/**
 * Resolve the active dashboard token for `ghostrail status` without mutating
 * the filesystem (never creates `<globalDir>/dashboard-token`).
 */
async function resolveStatusDashboardToken(env: CommandEnv): Promise<string | undefined> {
  const unitPath = join(systemdUnitDir(env as NodeJS.ProcessEnv), DASHBOARD_UNIT);
  const unitContent = await readIfPresent(unitPath);
  if (unitContent !== undefined) {
    const unitToken = parseDashboardUnitToken(unitContent);
    if (unitToken !== undefined) return unitToken;
    // Unit exists without Environment=GHOSTRAIL_BOARD_TOKEN: systemd never
    // inherits the caller's interactive shell env, so only secrets.env applies
    // at runtime (even when ExecStart passes --no-token). Never fall back to a
    // potentially stale dashboard-token file.
    const secretsEnv: CommandEnv = {
      GHOSTRAIL_HOME: env.GHOSTRAIL_HOME,
      XDG_CONFIG_HOME: env.XDG_CONFIG_HOME,
    };
    await applyGlobalSecrets(secretsEnv);
    return normalizeToken(secretsEnv.GHOSTRAIL_BOARD_TOKEN);
  }

  // No unit file on disk: resolve read-only using the same precedence as
  // `cmdStart` (env, then secrets.env, then an existing dashboard-token file).
  const preExisting = normalizeToken(env.GHOSTRAIL_BOARD_TOKEN);
  if (preExisting !== undefined) return preExisting;
  const secretsEnv: CommandEnv = {
    GHOSTRAIL_HOME: env.GHOSTRAIL_HOME,
    XDG_CONFIG_HOME: env.XDG_CONFIG_HOME,
  };
  await applyGlobalSecrets(secretsEnv);
  const secretsToken = normalizeToken(secretsEnv.GHOSTRAIL_BOARD_TOKEN);
  if (secretsToken !== undefined) return secretsToken;

  const globalDir = resolveGlobalDir(
    { GHOSTRAIL_HOME: env.GHOSTRAIL_HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME },
    homedir(),
  );
  const persisted = await readIfPresent(join(globalDir, DASHBOARD_TOKEN_FILE));
  return normalizeToken(persisted?.trim());
}

/** The quickstart templates bundled with the package. */
export const TEMPLATES = ["code", "content"] as const;

function templatesDir(): string {
  return fileURLToPath(new URL("../../templates", import.meta.url));
}

/** True if a path exists. */
async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The files a template scaffolds into a repo: `ghostrail.toml` and everything
 * under `prompts/`. The template's own README is intentionally excluded, so
 * scaffolding into an existing repo never drops template docs on it.
 */
async function scaffoldFiles(srcDir: string): Promise<string[]> {
  const entries = await readdir(srcDir, { recursive: true });
  const wanted: string[] = [];
  for (const rel of entries) {
    const normalized = rel.split(sep).join("/");
    if (normalized !== "ghostrail.toml" && !normalized.startsWith("prompts/")) continue;
    if ((await stat(join(srcDir, rel))).isDirectory()) continue;
    wanted.push(rel);
  }
  return wanted;
}

/** Manifest keys are always posix-separated so a manifest is portable. */
function manifestKey(rel: string): string {
  return rel.split(sep).join("/");
}

/** Read a file's content, or undefined if it is not there. */
async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Human-readable label per status, plus whether the file wants a look. */
const STATUS_LABEL: Record<FileStatus, string> = {
  missing: "missing (the template has it, this repo does not)",
  "up-to-date": "up to date",
  "unknown-baseline": "differs (no recorded baseline)",
  "upstream-changed": "template changed, yours is untouched (safe to take)",
  "locally-modified": "locally customized, template unchanged",
  conflict: "conflict (you and the template both changed it)",
};

/**
 * Render one template file for `repo`. `ghostrail.toml` gets the repo's
 * derived directory name as `[factory].name`; every other file is verbatim.
 */
function renderTemplateFile(key: string, rawTemplate: string, repo: string): string {
  return key === "ghostrail.toml"
    ? renderTemplateConfig(rawTemplate, defaultFactoryName(repo))
    : rawTemplate;
}

/**
 * `ghostrail init <template> --diff`: report how each scaffolded file stands
 * against the template shipped with this CLI. Strictly read-only, including the
 * manifest, so it is safe to run at any time.
 */
async function reportTemplateDiff(
  template: string,
  srcDir: string,
  repo: string,
  streams: CommandStreams,
): Promise<number> {
  const manifest = await readManifest(repo);
  const rels = await scaffoldFiles(srcDir);
  const { templatePrompts, optionalTemplatePrompts, repoPrompts } = await loadPromptPathMaps(
    srcDir,
    repo,
  );

  const rows: { templateRel: string; repoRel: string; status: FileStatus }[] = [];
  let known = 0;
  for (const rel of rels) {
    const key = manifestKey(rel);
    const repoRel = repoPathFor(key, templatePrompts, repoPrompts, optionalTemplatePrompts);
    if (repoRel === undefined) continue;
    const templateContent = renderTemplateFile(
      key,
      await readFile(join(srcDir, rel), "utf8"),
      repo,
    );
    const current = await readIfPresent(join(repo, repoRel));
    const baseline = manifest?.files[key];
    if (baseline !== undefined) known++;
    rows.push({
      templateRel: key,
      repoRel,
      status: classify(
        current === undefined ? undefined : hashContent(current),
        hashContent(templateContent),
        baseline,
      ),
    });
  }

  // A manifest with no baselines for these files tells us nothing, so do not
  // present it as provenance just because the file exists.
  const from =
    known === 0 || manifest === undefined
      ? "no recorded baseline, so local edits cannot be told apart from template changes"
      : `scaffolded from ${manifest.template} @ ${manifest.version}`;
  streams.out(`${template} vs ${repo} (${from})\n\n`);

  const width = rows.length === 0 ? 0 : Math.max(...rows.map((row) => row.repoRel.length));
  for (const row of rows) {
    streams.out(`  ${row.repoRel.padEnd(width)}  ${STATUS_LABEL[row.status]}\n`);
  }

  const review = rows.filter((row) => row.status !== "up-to-date");
  if (review.length === 0) {
    streams.out(`\neverything matches the template shipped with ghostrail ${VERSION}\n`);
    return 0;
  }
  streams.out("\ndiff against the shipped template to see what changed:\n");
  for (const row of review) {
    streams.out(`  diff -u ${join(repo, row.repoRel)} ${join(srcDir, row.templateRel)}\n`);
  }
  if (known === 0) {
    streams.out(
      "\nno baselines recorded for this repo, so the statuses above cannot tell a\n" +
        "local edit from a template change. `ghostrail init` (without --diff) adopts\n" +
        "a baseline for every file that still matches the template exactly.\n",
    );
  }
  return 0;
}

/** The global store for this environment. */
function globalStoreFor(env: CommandEnv): GlobalStore {
  return new GlobalStore(
    resolveGlobalDir(
      { GHOSTRAIL_HOME: env.GHOSTRAIL_HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME },
      homedir(),
    ),
  );
}

/** A ghostrail's display name: `[factory].name`, else the directory. */
async function ghostrailName(repo: string): Promise<string> {
  const configPath = await resolveConfigPath(repo);
  const raw = configPath === undefined ? undefined : await readIfPresent(configPath);
  if (raw !== undefined) {
    const parsed = parseConfig(raw);
    if (parsed.ok && parsed.value.factory.name.length > 0) return parsed.value.factory.name;
  }
  return defaultFactoryName(repo);
}

/**
 * Live display name for a registered ghostrail: `[factory].name` from its
 * current `ghostrail.toml`, falling back to the registry's recorded `name`
 * (and finally the directory name) when the config is missing or unparseable.
 */
export async function resolveDisplayName(entry: Ghostrail): Promise<string> {
  const config = await configAt(entry.path);
  if (config !== undefined && config.factory.name.length > 0) {
    return config.factory.name;
  }
  if (entry.name.length > 0) return entry.name;
  return defaultFactoryName(entry.path);
}

/**
 * Record this repo in the ghostrails registry, so `start` and the board have
 * something to list. Adding only: an entry that already exists is left exactly
 * as it is, because re-running `init --update` must not switch `watch` back on
 * for a ghostrail the operator deliberately turned off.
 *
 * `options.repoint` gates the one case that is an act, not an add: an entry
 * that already has an identity, pointing at a checkout other than this one.
 * Off by default, an existing entry is reported and left alone rather than
 * rewritten, so a second clone of a registered repo cannot silently steal the
 * entry that governs what `start` runs unattended (TJ-1652).
 *
 * Never fails the command. Scaffolding the repo is the job; registering it is a
 * convenience, and aborting a good scaffold over an unwritable config dir would
 * be the worse trade.
 */
/**
 * The repo identity for a checkout: its `origin`, canonicalized, else its path.
 *
 * The path fallback is deliberate and visible (`local:` prefixed), not an
 * accident: a repo with no remote genuinely has no identity beyond where it
 * sits, and inventing one would be the bug this whole change exists to fix.
 */
async function resolveRepoId(path: string): Promise<string> {
  const origin = await spawnCollect(["git", "-C", path, "remote", "get-url", "origin"]);
  const canonical = origin.exitCode === 0 ? canonicalRepoId(origin.stdout) : undefined;
  return canonical ?? localRepoId(path);
}

/**
 * Resolve where this repo's state lives, carrying over a `.factory` from inside
 * the checkout if one is still there.
 *
 * Migration runs here rather than at install time because this is the first
 * moment a command knows which repo it is working on. It never fails the
 * command: a copy that could not happen is reported and the original is left
 * untouched, which is strictly better than refusing to run.
 */
/**
 * A repo's parsed config, or undefined when it has none or it does not parse.
 *
 * Best-effort on purpose: a command that only reads state (the board) should
 * still work against a repo whose config is mid-edit, falling back to keying on
 * the checkout's origin.
 */
async function configAt(
  repo: string,
  env: CommandEnv = process.env,
): Promise<GhostrailConfig | undefined> {
  const configPath = await resolveConfigPath(repo);
  if (configPath === undefined) return undefined;
  const layered = await loadLayeredConfigForRepo({ repoPath: repo, configPath, env });
  return layered.parsed.ok ? layered.parsed.value : undefined;
}

async function prepareState(
  repo: string,
  config: GhostrailConfig,
  env: CommandEnv,
  streams: CommandStreams,
): Promise<{ dir: string; repoId: string }> {
  const state = await stateDirFor(repo, config, env);
  const note = describeMigration(await migrateLegacyStore(state.legacy, state.dir));
  if (note !== undefined) streams.err(`${note}\n`);
  return { dir: state.dir, repoId: state.repoId };
}

async function registerGhostrail(
  repo: string,
  env: CommandEnv,
  streams: CommandStreams,
  options: { repoint?: boolean; forceRegister?: boolean } = {},
): Promise<void> {
  const store = globalStoreFor(env);
  const path = resolve(repo);
  try {
    if (options.forceRegister !== true && (await isTempPath(path, env))) {
      // `watch` defaults to true and, for a repo with no remote, `path` is the
      // identity: registering here would switch on a service unit pointed at a
      // directory that is going to vanish. Scaffolding still happened; only the
      // registry write is skipped, and said plainly rather than silently.
      streams.out(
        `not registered: ${path} looks like a temp directory\n  run \`ghostrail init <template> --register\` to register it anyway\n`,
      );
      return;
    }
    const entries = await store.readRegistry();
    if (entries === undefined) {
      streams.err(
        `note: ${store.registryPath()} could not be parsed, so this ghostrail was not registered\n`,
      );
      return;
    }
    const repoId = await resolveRepoId(path);
    const existing = await findForRepoResolving(entries, repoId, path, resolveRepoId);
    if (existing !== undefined) {
      if (existing.repo === repoId && existing.path === path) {
        const liveName = await resolveDisplayName(existing);
        if (liveName !== existing.name) {
          await store.writeRegistry(
            replaceEntry(entries, entryKey(existing), { ...existing, name: liveName }),
          );
        }
        return;
      }
      // An entry that already has an identity, at a *different* path than this
      // checkout, is a deliberate repoint, not a migration. `--update` promises
      // to write only what it can prove is safe everywhere else, and moving the
      // entry that governs what `start` runs unattended is a far bigger act
      // than anything else it does, so it never happens as a side effect of
      // asking for template changes. Report it and leave the registry alone,
      // the way a stale entry is already reported rather than pruned.
      if (existing.repo !== undefined && options.repoint !== true) {
        streams.out(
          `this repo already has the ghostrail "${existing.name}", registered at a different checkout
  registered: ${existing.path}
  this one:   ${path}
  \`ghostrail ls\` lists it; re-run with --repoint to point it here instead
`,
        );
        return;
      }
      // Everything the entry already carries survives, `watch` above all:
      // re-registering must never switch a ghostrail back on that the operator
      // deliberately turned off.
      const adopted: Ghostrail = { ...existing, repo: repoId, path };
      // By the entry's *old* key: adopting an identity re-keys it, so an
      // ordinary upsert would append beside it rather than replace it.
      await store.writeRegistry(replaceEntry(entries, entryKey(existing), adopted));
      if (existing.repo === undefined) {
        // Registered before repo identities existed. Adopting it here is the
        // migration; appending instead would give one repo two entries and two
        // service units, which is the failure this all exists to remove.
        streams.out(`adopted the existing ghostrail "${existing.name}" for ${repoId}\n`);
      } else {
        streams.out(
          `this repo already has the ghostrail "${existing.name}"; pointed it at this checkout\n` +
            `  was: ${existing.path}\n  now: ${path}\n`,
        );
      }
      return;
    }
    const entry: Ghostrail = {
      name: await ghostrailName(repo),
      repo: repoId,
      path,
      added: new Date().toISOString().slice(0, 10),
      watch: true,
    };
    await store.writeRegistry(upsert(entries, entry));
    streams.out(`registered ghostrail "${entry.name}" (${path})\n`);
  } catch (error) {
    streams.err(
      `note: could not register this ghostrail: ${
        error instanceof Error ? error.message : String(error)
      }\n`,
    );
  }
}

/**
 * Prompt paths a config file names, by role. `undefined` when the file cannot
 * be read or parsed, which is a different thing from a config that names no
 * prompts, and the two need opposite handling in {@link repoPathFor}.
 */
async function promptPathsAt(configPath: string): Promise<PromptPaths | undefined> {
  const raw = await readIfPresent(configPath);
  if (raw === undefined) return undefined;
  const parsed = parseConfig(raw);
  if (!parsed.ok) return undefined;
  const { agent, respond, triage, learn, release } = parsed.value;
  return {
    agent: agent.prompt,
    ...(respond === undefined ? {} : { respond: respond.prompt }),
    ...(triage === undefined ? {} : { triage: triage.prompt }),
    ...(learn === undefined ? {} : { learn: learn.prompt }),
    ...(release === undefined ? {} : { release: release.prompt }),
  };
}

/**
 * Template prompt files that a template ships for users to opt into even when
 * the template's own `ghostrail.toml` leaves the section commented out.
 */
const OPTIONAL_TEMPLATE_PROMPTS: Partial<Record<PromptRole, string>> = {
  learn: "prompts/learn.md",
  release: "prompts/release.md",
};

/**
 * Load prompt-path maps for both the shipped template and the target config
 * root (`repo`, or the greenroom directory). Shared by `init`, `init --diff`,
 * and `init --update` so all three resolve relocated prompts identically.
 */
async function loadPromptPathMaps(
  srcDir: string,
  configRoot: string,
): Promise<{
  templatePrompts: PromptPaths;
  optionalTemplatePrompts: PromptPaths;
  repoPrompts: PromptPaths | undefined;
}> {
  const templatePrompts = (await promptPathsAt(join(srcDir, "ghostrail.toml"))) ?? {};
  const optionalTemplatePrompts: PromptPaths = {};
  for (const [role, rel] of Object.entries(OPTIONAL_TEMPLATE_PROMPTS) as [PromptRole, string][]) {
    if (templatePrompts[role] === undefined && (await pathExists(join(srcDir, rel)))) {
      optionalTemplatePrompts[role] = rel;
    }
  }
  const repoPrompts = await promptPathsAt(join(configRoot, "ghostrail.toml"));
  return { templatePrompts, optionalTemplatePrompts, repoPrompts };
}

/**
 * Every prompt path configured in `configPath`, keyed by its TOML location
 * (for example `"[agent].prompt"` or `"[agent].retry_prompt"`). Returns
 * `undefined` when the file is missing or cannot be parsed.
 */
async function allConfiguredPromptPaths(
  configPath: string,
): Promise<Record<string, string> | undefined> {
  const raw = await readIfPresent(configPath);
  if (raw === undefined) return undefined;
  const parsed = parseConfig(raw);
  if (!parsed.ok) return undefined;
  const { agent, respond, triage, learn, release } = parsed.value;
  const paths: Record<string, string> = {
    "[agent].prompt": agent.prompt,
  };
  if (agent.retryPrompt !== undefined) paths["[agent].retry_prompt"] = agent.retryPrompt;
  if (respond !== undefined) paths["[respond].prompt"] = respond.prompt;
  if (triage !== undefined) paths["[triage].prompt"] = triage.prompt;
  if (learn !== undefined) paths["[learn].prompt"] = learn.prompt;
  if (release !== undefined) paths["[release].prompt"] = release.prompt;
  return paths;
}

/**
 * `ghostrail init <template> --update`: take the template changes this repo
 * never edited, and name what a customized file is missing.
 *
 * Three jobs, ordered by how much can be proved.
 *
 * A file still matching its recorded baseline was never touched, so a changed
 * template can overwrite it whole.
 *
 * A file the repo edited is never overwritten, but the managed regions inside
 * it can be rewritten in place (TJ-1539): ghostrail owns those outright, so
 * their current text is irrelevant to producing the new text. A region the repo
 * edited is left alone and reported, never silently discarded.
 *
 * Whatever is left is named, not written: the placeholders and result fields
 * the template gained, which is what every hand port consisted of before
 * regions existed, and the skill places them in the repo's own wording.
 */
async function applyTemplateUpdate(
  template: string,
  srcDir: string,
  repo: string,
  streams: CommandStreams,
  env: CommandEnv,
  options: { repoint: boolean; register: boolean },
): Promise<number> {
  const manifest = await readManifest(repo);
  const rels = await scaffoldFiles(srcDir);
  const { templatePrompts, optionalTemplatePrompts, repoPrompts } = await loadPromptPathMaps(
    srcDir,
    repo,
  );

  // The installed template is the last PUBLISHED release, so say what was
  // compared against: a repo can be current with the release and behind main.
  streams.out(`comparing against ${template} @ ${VERSION}\n\n`);

  const written: Record<string, string> = {};
  const writtenRegions: Record<string, Record<string, string>> = {};
  let pending = 0;
  let took = 0;
  let mergedRegions = 0;
  let mergedFiles = 0;

  for (const rel of rels) {
    const key = manifestKey(rel);
    const repoRel = repoPathFor(key, templatePrompts, repoPrompts, optionalTemplatePrompts);
    if (repoRel === undefined) {
      // A stage this repo has not enabled. Nothing to carry into it.
      streams.out(`  ${key}\n    not configured in this repo, skipped\n`);
      continue;
    }
    const templateContent = renderTemplateFile(
      key,
      await readFile(join(srcDir, rel), "utf8"),
      repo,
    );
    const current = await readIfPresent(join(repo, repoRel));
    const status = classify(
      current === undefined ? undefined : hashContent(current),
      hashContent(templateContent),
      manifest?.files[key],
    );

    if (status === "up-to-date") {
      streams.out(`  ${repoRel}\n    up to date\n`);
      continue;
    }
    if (status === "missing") {
      // Scaffolding an absent file is what plain `init` is for. Doing it here
      // would make --update write files nobody asked it to carry, and would
      // break its one safety claim: it only ever writes what it can prove is
      // untouched.
      streams.out(`  ${repoRel}\n    absent; \`ghostrail init ${template}\` scaffolds it\n`);
      continue;
    }
    if (status === "upstream-changed") {
      // Still hashes to its baseline, so the repo never edited it and taking
      // the template destroys nothing. This is the only case that writes.
      await mkdir(dirname(join(repo, repoRel)), { recursive: true });
      await writeFile(join(repo, repoRel), templateContent, "utf8");
      written[key] = hashContent(templateContent);
      took++;
      streams.out(`  ${repoRel}\n    took the template's version (you had not edited it)\n`);
      continue;
    }

    // Customized, or no baseline to prove otherwise. The file as a whole is
    // never written, but the regions ghostrail owns inside it can be (TJ-1539).
    let text = current ?? "";
    const lines: string[] = [];
    const recordedRegions = manifest?.regions?.[key];
    const merged = mergeRegions(text, templateContent, recordedRegions);

    if ("error" in merged) {
      // Malformed markers on either side. Write nothing and fall back to the
      // signal report, which is always available and always safe.
      lines.push(`      markers unusable: ${merged.error}`);
    } else if (recordedRegions === undefined && merged.conflicted.length > 0) {
      // Every region is unprovable for the same one reason, so say it once
      // rather than per region. Report progress, not just the problem: a
      // region already matching the template IS recorded by this run, so the
      // count climbs as regions are ported and the advice cannot loop.
      //
      // Pointing at a bare `init` here would loop forever: it keeps a
      // customized file rather than overwriting it, so it never records a
      // baseline for the one file that needs one.
      const adopted = Object.keys(merged.hashes).length;
      const total = adopted + merged.conflicted.length;
      lines.push(`      adopting regions: ${adopted}/${total} match the template and are recorded`);
      lines.push("      bring the rest to the template's text and re-run; each one that matches");
      lines.push("      is recorded, and merges on its own from then on");
      pending++;
      if (adopted > 0) writtenRegions[key] = merged.hashes;
    } else {
      for (const id of merged.updated) lines.push(`      updated         ${id}`);
      for (const id of merged.inserted) lines.push(`      inserted        ${id}`);
      for (const id of merged.conflicted) {
        lines.push(`      edited locally  ${id}  (left alone; port it by hand)`);
        pending++;
      }
      for (const id of merged.unplaceable) {
        lines.push(`      unplaceable     ${id}  (no shared region to anchor to)`);
        pending++;
      }
      if (merged.updated.length + merged.inserted.length > 0) {
        text = merged.text;
        await writeFile(join(repo, repoRel), text, "utf8");
        mergedRegions += merged.updated.length + merged.inserted.length;
        mergedFiles++;
        // Region baselines only. Recording the merged file's whole-file hash
        // would make `classify` call it `upstream-changed` on the next run,
        // and that branch overwrites the file, destroying the customization
        // this path exists to protect.
        writtenRegions[key] = merged.hashes;
      } else if (Object.keys(merged.hashes).length > 0) {
        writtenRegions[key] = merged.hashes;
      }
    }

    // Whatever the regions did or could not do, the editable remainder can
    // still be missing a signal. Read it off the merged text so a placeholder
    // just delivered by a region is not reported as still missing.
    const signals = missingSignals(text, templateContent);
    for (const name of signals.placeholders) {
      lines.push(`      placeholder     {{${name}}}`);
      pending++;
    }
    for (const name of signals.fields) {
      lines.push(`      result field    "${name}"`);
      pending++;
    }

    if (lines.length === 0) {
      streams.out(`  ${repoRel}\n    customized, nothing to take\n`);
      continue;
    }
    streams.out(`  ${repoRel}\n    customized:\n${lines.join("\n")}\n`);
  }

  if (Object.keys(written).length > 0 || Object.keys(writtenRegions).length > 0) {
    await writeManifest(repo, mergeManifest(manifest, template, VERSION, written, writtenRegions));
  }

  await registerGhostrail(repo, env, streams, {
    repoint: options.repoint,
    forceRegister: options.register,
  });

  streams.out("\n");
  if (took > 0) streams.out(`took ${took} file(s) you had not edited\n`);
  if (mergedRegions > 0) {
    streams.out(
      `merged ${mergedRegions} managed region(s) into ${mergedFiles} customized file(s)\n`,
    );
  }
  if (pending === 0) {
    streams.out("nothing needs placing by hand\n");
    return 0;
  }
  streams.out(
    `${pending} signal(s) need placing in prompts you have customized.\nRun \`/ghostrail update\` and the skill will port them into your own wording.\n`,
  );
  return 0;
}

/**
 * Where `--greenroom` scaffolds when no path is given: `<global config
 * dir>/greenroom/<repo key>`, the same identity-derived key `stateDirFor`
 * already uses, so a bare `--greenroom` needs no path and a second run on a
 * machine that already knows this repo lands in the same place.
 */
async function defaultGreenroomDir(repo: string, env: CommandEnv): Promise<string> {
  const globalDir = resolveGlobalDir(
    { GHOSTRAIL_HOME: env.GHOSTRAIL_HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME },
    homedir(),
  );
  const repoId = await resolveRepoId(repo);
  return join(globalDir, "greenroom", repoKey(repoId));
}

/**
 * Remove a repo's own copy of a plain `init`'s scaffold, now superseded by a
 * greenroom directory: the scaffolded files themselves, the provenance
 * manifest, and a `prompts/` directory only if scaffolding left it empty
 * (something else living there is left alone).
 */
async function removeLocalScaffold(repo: string, rels: readonly string[]): Promise<void> {
  for (const rel of rels) {
    await rm(join(repo, rel), { force: true });
  }
  await rm(join(repo, MANIFEST_FILE), { force: true });
  try {
    await rmdir(join(repo, "prompts"));
  } catch {
    // Non-empty, or never existed: leave it exactly as it is.
  }
}

/**
 * `ghostrail init <template> [--repo <path>] [--force|--diff|--update|--greenroom
 * [<path>]] [--register] [--repoint]`:
 * scaffold `ghostrail.toml` and `prompts/` from a quickstart template. Safe for
 * a fresh OR an existing repo: existing files are left untouched (skipped)
 * unless `--force` is given. `--diff` reports drift instead of writing
 * anything, `--update` takes the template changes this repo never edited while
 * naming what a customized file is missing, and `--greenroom` scaffolds into a
 * directory outside the repo instead of into it (see
 * specs/greenroom-compatibility.spec.md), converting an existing plain `init`
 * in place when the repo already has one.
 *
 * Registration is skipped, not just the write, when the target looks like a
 * temp directory (TJ-1654); `--register` registers it anyway.
 *
 * `--repoint` opts into the one registry write that is an act rather than an
 * add: moving an already-registered ghostrail's entry to this checkout when it
 * is currently pointing somewhere else. Without it, that mismatch is reported
 * and the registry is left alone (TJ-1652).
 */
export async function cmdInit(
  argv: readonly string[],
  streams: CommandStreams,
  cwd = process.cwd(),
  env: CommandEnv = process.env,
  telemetry?: TelemetryClient,
): Promise<number> {
  let template: string | undefined;
  let repo = cwd;
  let force = false;
  let diff = false;
  let update = false;
  let repoint = false;
  let register = false;
  let greenroom = false;
  let greenroomPath: string | undefined;
  let nonInteractive = false;
  let fullDoctor = false;
  let agentKindOverride: KnownAgentKind | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if ((arg === "--repo" || arg === "-C") && next !== undefined) {
      repo = next;
      i++;
    } else if (arg === "--force" || arg === "-f") {
      force = true;
    } else if (arg === "--diff") {
      diff = true;
    } else if (arg === "--update") {
      update = true;
    } else if (arg === "--repoint") {
      repoint = true;
    } else if (arg === "--register") {
      register = true;
    } else if (arg === "--yes" || arg === "-y" || arg === "--no-interactive") {
      nonInteractive = true;
    } else if (arg === "--full-doctor") {
      fullDoctor = true;
    } else if (arg === "--agent" && next !== undefined) {
      if (next === "claude-code" || next === "antigravity" || next === "muse" || next === "codex") {
        agentKindOverride = next;
      }
      i++;
    } else if (arg === "--greenroom") {
      greenroom = true;
      if (next !== undefined && !next.startsWith("-")) {
        greenroomPath = next;
        i++;
      }
    } else if (arg !== undefined && !arg.startsWith("-")) {
      template ??= arg;
    }
  }

  if (template === undefined || !(TEMPLATES as readonly string[]).includes(template)) {
    streams.err(
      `usage: ghostrail init <template> [--repo <path>] [--force|--diff|--update|--greenroom [<path>]] [--register] [--repoint]\ntemplates: ${TEMPLATES.join(", ")}\n`,
    );
    return 1;
  }
  if (diff && force) {
    streams.err("init: --diff is read-only and cannot be combined with --force\n");
    return 1;
  }
  if (update && (force || diff)) {
    // --force overwrites customizations and --diff writes nothing, so neither
    // has a sensible ordering against --update. Refuse rather than pick one.
    streams.err("init: --update cannot be combined with --force or --diff\n");
    return 1;
  }
  if (greenroom && (update || diff)) {
    // --update and --diff both compare against the template this CLI ships;
    // where the resulting files land is an orthogonal question, and combining
    // them is refused rather than guessing an order.
    streams.err("init: --greenroom cannot be combined with --update or --diff\n");
    return 1;
  }

  const srcDir = join(templatesDir(), template);
  if (update) {
    try {
      return await applyTemplateUpdate(template, srcDir, repo, streams, env, {
        repoint,
        register,
      });
    } catch (error) {
      streams.err(
        `init --update failed: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      return 1;
    }
  }
  if (diff) {
    try {
      return await reportTemplateDiff(template, srcDir, repo, streams);
    } catch (error) {
      streams.err(
        `init --diff failed: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      return 1;
    }
  }

  const configRoot = greenroom
    ? resolve(greenroomPath ?? (await defaultGreenroomDir(repo, env)))
    : repo;

  const written: string[] = [];
  const skipped: string[] = [];
  // Baselines for the files this run actually wrote. A skipped file gets no
  // entry: we do not know what it was scaffolded from, and recording the user's
  // current content would later read as "never edited", which is worse than
  // admitting the baseline is unknown.
  const baselines: Record<string, string> = {};
  const regionBaselines: Record<string, Record<string, string>> = {};

  /**
   * Record the per-region baselines for a file whose content provably IS the
   * template's. Without this a repo would customize its editable text, hit the
   * region path on the next `--update`, find nothing recorded, and be told
   * every untouched region is a local edit. The merge would then almost never
   * fire, which is the entire feature.
   */
  const recordRegions = (key: string, content: string): void => {
    const parsed = parseRegions(content);
    if (!parsed.ok || parsed.regions.length === 0) return;
    regionBaselines[key] = regionHashes(parsed.regions);
  };

  const rels = await scaffoldFiles(srcDir);
  const {
    templatePrompts,
    optionalTemplatePrompts,
    repoPrompts: existingRepoPrompts,
  } = await loadPromptPathMaps(srcDir, configRoot);
  const repoPrompts = force ? undefined : existingRepoPrompts;
  const existingAllPrompts = force
    ? undefined
    : await allConfiguredPromptPaths(join(configRoot, "ghostrail.toml"));
  try {
    const existing = await readManifest(configRoot);
    for (const rel of rels) {
      const key = manifestKey(rel);
      const repoRel = repoPathFor(key, templatePrompts, repoPrompts, optionalTemplatePrompts);
      if (repoRel === undefined) continue;
      const to = join(configRoot, repoRel);
      const rawContent = await readFile(join(srcDir, rel), "utf8");
      const content = renderTemplateFile(key, rawContent, repo);
      const templateHash = hashContent(content);
      const rawHash = hashContent(rawContent);

      if (!force && (await pathExists(to))) {
        skipped.push(repoRel);
        // One case where a skipped file's baseline is not a guess: it already
        // matches the template byte for byte (either the rendered config or the
        // pre-TJ-1577 raw template), so it provably is what init writes. That
        // is what makes adoption work for a repo scaffolded before provenance
        // existed. Never overwrite a baseline already recorded.
        if (existing?.files[key] === undefined) {
          const current = await readIfPresent(to);
          if (current !== undefined) {
            const currentHash = hashContent(current);
            if (currentHash === templateHash || currentHash === rawHash) {
              baselines[key] = currentHash;
              recordRegions(key, current);
            }
          }
        }
        continue;
      }
      await mkdir(dirname(to), { recursive: true });
      await writeFile(to, content, "utf8");
      written.push(repoRel);
      baselines[key] = templateHash;
      recordRegions(key, content);
    }
    await writeManifest(
      configRoot,
      mergeManifest(existing, template, VERSION, baselines, regionBaselines),
    );
  } catch (error) {
    streams.err(`init failed: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  streams.out(`initialized ${template} in ${configRoot}: wrote ${written.length} file(s)`);
  if (skipped.length > 0) {
    streams.out(
      `, kept ${skipped.length} existing (${skipped.join(", ")}; use --force to overwrite)`,
    );
  }
  streams.out("\n");

  if (!force && existingAllPrompts !== undefined) {
    const unreferenced = findUnreferencedWrittenPrompts(
      written,
      existingAllPrompts,
      templatePrompts,
      optionalTemplatePrompts,
    );
    const notes = formatUnreferencedPromptNotes(unreferenced);
    if (notes.length > 0) streams.out(notes);
  }

  if (greenroom) {
    // A repo set up before switching to a greenroom (or by a plain `init`
    // moments ago) has its own copies now superseded by configRoot: this is
    // the "switch to it later" path, distinguished from "from the start" only
    // by whether there was anything here to remove.
    await removeLocalScaffold(repo, rels);
    await writeFile(join(repo, GREENROOM_POINTER_FILE), `${configRoot}\n`, "utf8");
    streams.out(`wrote ${join(repo, GREENROOM_POINTER_FILE)}, pointing at ${configRoot}\n`);
    streams.out(
      "this repo's config and prompts now live outside it; keep that pointer file out of\n" +
        "version control (it is host-specific), the same as .ghostrail.env\n",
    );
  }

  if (agentKindOverride !== undefined) {
    const configFilePath = join(configRoot, "ghostrail.toml");
    const currentToml = await readIfPresent(configFilePath);
    if (currentToml !== undefined) {
      const updated = currentToml.replace(
        /^(\[agent\][\s\S]*?^kind\s*=\s*)"[^"]*"/m,
        `$1"${agentKindOverride}"`,
      );
      if (updated !== currentToml) {
        await writeFile(configFilePath, updated, "utf8");
      }
    }
  }

  await registerGhostrail(repo, env, streams, { repoint, forceRegister: register });
  const interactive = !nonInteractive && Boolean(process.stdin.isTTY);
  try {
    const wizard = await runInitWizard({
      repoPath: repo,
      interactive,
      ...(agentKindOverride === undefined ? {} : { agentKind: agentKindOverride }),
      template: template === "content" ? "content" : "code",
      quickDoctor: !fullDoctor,
    });
    const configPath = join(configRoot, "ghostrail.toml");
    const parsedConfig = (await loadDoctorConfig(repo, configPath, env)).parsed;
    const report = await runDoctor({
      repoPath: repo,
      config: parsedConfig,
      env,
      quick: !fullDoctor,
      claudeSourceHome: env.HOME ?? homedir(),
      historyRows: [],
    });
    streams.out(renderReadinessSummary(wizard.inspection, report));
  } catch {
    // Readiness summary is best-effort; never fail init after scaffolding succeeded.
  }
  if (telemetry !== undefined) {
    const rawConfig = await readIfPresent(join(configRoot, "ghostrail.toml"));
    const parsedConfig = rawConfig === undefined ? undefined : parseConfig(rawConfig);
    const cfg = parsedConfig?.ok ? parsedConfig.value : undefined;
    const [hasReporig, hasCi, hasPrReview] = await Promise.all([
      pathExists(join(repo, ".agents", "reporig.json")),
      pathExists(join(repo, ".github", "workflows")),
      pathExists(join(repo, ".roborev.toml")),
    ]);
    telemetry.track({
      event: "factory_init_completed",
      properties: {
        agent_kind: sanitizeAgentKind(cfg?.agent.kind ?? "claude-code"),
        backend_kind: sanitizeBackendKind(cfg?.backend.kind ?? "local-worktree"),
        source_kind: sanitizeSourceKind(cfg?.source.kind ?? "linear"),
        has_reporig: hasReporig,
        has_ci: hasCi,
        has_pr_review: hasPrReview,
        interactive,
      },
    });
  }
  streams.out(await initNextStepsHint(env, cwd));
  streams.out(`${STABILITY_NOTICE}\n`);
  return 0;
}

/**
 * The `next:` hint at the end of a plain `ghostrail init`. Skips telling the
 * user to run `ghostrail skill` when it is already installed and current, so
 * a repeat `init` does not repeat advice already followed. Detection reuses
 * the same plan `ghostrail skill --check` reports on; any failure there is
 * best-effort only and falls back to the original two-line hint rather than
 * failing `init`, which already succeeded at scaffolding.
 */
async function initNextStepsHint(env: CommandEnv, cwd: string): Promise<string> {
  const customizeOnly =
    "next: run `/ghostrail customize` in your coding agent to tailor the prompts to this repo\n";
  const installAndCustomize =
    "next: `ghostrail skill` installs the /ghostrail skill for your coding agent,\n" +
    "      then run `/ghostrail customize` there to tailor the prompts to this repo\n";
  try {
    const plan = await planSkillInstall(pathCtx(env, cwd), { scope: "global" });
    return plan.upToDate ? customizeOnly : installAndCustomize;
  } catch {
    return installAndCustomize;
  }
}

interface SkillFlags {
  scope: Scope;
  agents: string[];
  link: boolean;
  force: boolean;
  check: boolean;
  uninstall: boolean;
  yes: boolean;
}

/**
 * Parse `ghostrail skill` options. Default scope is `global` (the user's own
 * agent config), because the skill drives ghostrail wherever you are; `--project`
 * commits it alongside a repo so collaborators share it.
 */
export function parseSkillFlags(argv: readonly string[]): SkillFlags {
  const flags: SkillFlags = {
    scope: "global",
    agents: [],
    link: false,
    force: false,
    check: false,
    uninstall: false,
    yes: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--project") flags.scope = "local";
    else if (arg === "--link") flags.link = true;
    else if (arg === "--force" || arg === "-f") flags.force = true;
    else if (arg === "--check") flags.check = true;
    else if (arg === "--yes" || arg === "-y") flags.yes = true;
    else if (arg === "uninstall") flags.uninstall = true;
    else if (arg === "--agent" && next !== undefined) {
      flags.agents.push(
        ...next
          .split(",")
          .map((a) => a.trim())
          .filter((a) => a.length > 0),
      );
      i++;
    }
  }
  return flags;
}

/**
 * `ghostrail skill [uninstall] [--project] [--agent a,b] [--link] [--check] [--force] [--yes]`:
 * install or update the `/ghostrail` agent skill for the coding agents configured
 * on this machine. Idempotent — re-running when nothing changed is a no-op.
 */
export async function cmdSkill(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  cwd = process.cwd(),
): Promise<number> {
  const flags = parseSkillFlags(argv);
  const ctx = pathCtx(env, cwd);

  try {
    if (flags.uninstall) {
      const removed = await uninstallSkill(ctx, flags.scope);
      if (removed.length === 0) {
        streams.out("no ghostrail skill installed\n");
        return 0;
      }
      for (const path of removed) streams.out(`  removed  ${path}\n`);
      return 0;
    }

    const plan = await planSkillInstall(ctx, {
      scope: flags.scope,
      agents: flags.agents,
      link: flags.link,
      force: flags.force,
    });

    if (plan.plans.length === 0) {
      streams.err("no coding agents detected; pass --agent <name> to choose one\n");
      return 1;
    }

    // The checklist: always show what would happen before anything is written.
    for (const line of describePlan(plan.plans)) streams.out(`${line}\n`);

    if (plan.upToDate) {
      streams.out("already up to date\n");
      return 0;
    }
    if (flags.check) {
      streams.out("out of date; run `ghostrail skill` to update\n");
      return 1;
    }

    const result = await applySkillPlan(plan);
    streams.out(
      `installed ${result.created.length}, updated ${result.updated.length}, unchanged ${result.unchanged.length}\n`,
    );
    if (result.conflicts.length > 0) {
      streams.err(`${result.conflicts.length} conflict(s) skipped; pass --force to overwrite\n`);
      return 1;
    }
    return 0;
  } catch (error) {
    streams.err(`skill: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

/** Run `npm install -g ghostrail@<version>`; resolves the exit code. */
async function npmInstallGlobal(version: string): Promise<number> {
  return (await npmInstallGlobalResult(version)).exitCode;
}

/**
 * The full result of the global install, not just its exit code, so a caller
 * can show what npm actually said. npm's output is the only clue when an
 * install "succeeds" into a prefix that is not the one on PATH.
 */
export async function npmInstallGlobalResult(
  version: string,
  run: typeof spawnCollect = spawnCollect,
): Promise<ExecResult> {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  return run([npm, "install", "-g", `ghostrail@${version}`, `--registry=${NPM_PUBLIC_REGISTRY}`], {
    cwd: tmpdir(),
  });
}

/**
 * `ghostrail install`: put the CLI permanently on PATH, then install the skill.
 * The two steps are independent — a failed global install still leaves you with a
 * working skill, but the command exits non-zero so the failure is visible.
 *
 * Pins to the running version rather than `latest`, so `npx ghostrail@x.y.z
 * install` gives you exactly x.y.z.
 */
export async function cmdInstall(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  cwd = process.cwd(),
  deps: InstallDeps = {},
): Promise<number> {
  streams.out(`${STABILITY_NOTICE}\n`);
  streams.out(`installing ghostrail@${VERSION} globally...\n`);
  const runNpmInstall = deps.npmInstall ?? npmInstallGlobal;
  const runSkillInstall = deps.installSkill ?? cmdSkill;
  const code = await runNpmInstall(VERSION);
  if (code !== 0) {
    streams.err(
      `global install failed (npm exited ${code}). Install it yourself with: npm install -g ghostrail\n`,
    );
  }
  const skillCode = await runSkillInstall(argv, streams, env, cwd);
  await runInstallOffers(argv, streams, env, deps);
  const exitCode = code === 0 ? skillCode : 1;
  if (exitCode === 0 && !parseSkillFlags(argv).uninstall) {
    streams.out(`\n${renderInstallNextSteps()}\n`);
  }
  return exitCode;
}

/**
 * `ghostrail uninstall`: machine-level inverse of `ghostrail install`.
 * Stops and removes generated services, removes the global `/ghostrail` skill,
 * uninstalls the global npm package, and optionally removes the factory Docker
 * image, global config dir, and global run state dir.
 */
export async function cmdUninstall(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  cwd = process.cwd(),
  deps: UninstallDeps = {},
): Promise<number> {
  return runUninstall(argv, streams, env, cwd, deps);
}

/**
 * Handle optional post-install setup steps: building the container image when
 * explicitly requested with `--image`, offering to create the credentials file,
 * and offering to start registered ghostrails. Interactive prompts only run on
 * a TTY, so a Dockerfile or CI install never blocks on stdin.
 *
 * Failures here are reported and swallowed. A failed optional extra must not
 * make a successful install look like a failed one.
 */
export async function runInstallOffers(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv,
  deps: InstallDeps = {},
): Promise<void> {
  const offers = parseInstallOffers(argv);
  const interactive = deps.isTty ?? process.stdin.isTTY === true;
  const ask = deps.ask ?? askOnTerminal;

  const decide = async (
    stated: boolean | undefined,
    question: string,
    defaultYes: boolean,
  ): Promise<boolean> => {
    if (stated !== undefined) return stated;
    if (!interactive) return false;
    return ask(question, defaultYes);
  };

  // Default worktree-first isolation relies on each agent's built-in sandbox,
  // so only build the optional container image when `--image` is passed.
  if (offers.image === true) {
    const code = await cmdImage(["build"], streams, deps);
    if (code !== 0) streams.err("image build failed; run `ghostrail image build` to retry\n");
  }

  const secretsPath = join(
    resolveGlobalDir(
      { GHOSTRAIL_HOME: env.GHOSTRAIL_HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME },
      homedir(),
    ),
    GLOBAL_SECRETS_FILE,
  );
  const wantsSecrets = await decide(
    offers.secrets,
    `\nCreate your credentials (secrets) file at ${secretsPath}?`,
    true,
  );
  if (wantsSecrets) {
    const code = await cmdSecretsSetup(["--write"], streams, env, {
      ...(deps.isTty === undefined ? {} : { isTty: deps.isTty }),
      ...(deps.launchEditor === undefined ? {} : { launchEditor: deps.launchEditor }),
    });
    if (code !== 0) {
      streams.err("secrets setup failed; run `ghostrail secrets-setup --write` to retry\n");
    }
  }

  // Only worth asking when there is something to start. A first install has an
  // empty registry, so this mostly matters on a reinstall or an upgrade; the
  // honest first-run sequence is install, then init, then start.
  const registry = await globalStoreFor(env).readRegistry();
  const registered = registry?.length ?? 0;
  if (registered === 0) return;

  const wantsStart = await decide(
    offers.start,
    `\nKeep your ${registered} registered ghostrail(s) running as background services?\nThey poll your tracker and run agents, which costs money. \`ghostrail stop\` undoes it.`,
    false,
  );
  if (wantsStart) {
    // Non-interactive on purpose: the registry already records which ghostrails
    // should run, and an installer is the wrong place to relitigate that.
    const start = deps.start ?? ((args: readonly string[]) => cmdStart(args, streams, env));
    const code = await start(["--yes"]);
    if (code !== 0) streams.err("could not start them; run `ghostrail start` to retry\n");
  }
}

/**
 * `ghostrail self-update`: upgrade the CLI to the latest published version, then
 * install that version's skill.
 *
 * The skill step is delegated to the NEWLY installed binary on purpose. This
 * process still holds the old bundled SKILL.md, so doing it in-process would
 * upgrade the CLI and then write the previous skill back over it.
 */
export async function cmdSelfUpdate(
  argv: readonly string[],
  streams: CommandStreams,
  deps: SelfUpdateDeps = {},
): Promise<number> {
  const current = deps.currentVersion ?? VERSION;
  const install = deps.npmInstall ?? npmInstallGlobalResult;
  const readInstalled = deps.installedVersion ?? installedVersion;
  const readLatest = deps.latestVersion ?? registryLatestVersion;
  const runSkill =
    deps.runSkill ?? ((args: readonly string[]) => spawnCollect(["ghostrail", "skill", ...args]));

  streams.out(`updating ghostrail (currently ${current})...\n\n`);

  // Everything about the CLI binary itself is grouped under this header, so a
  // reader can tell it apart from the "skills:" section finishWithSkill prints
  // next. Before this, "already up to date" (the skills' status) landed right
  // after "updated X -> Y" (the CLI's status) with nothing marking which one
  // it described.
  streams.out("ghostrail:\n");

  // Resolve `latest` BEFORE installing, so "nothing newer existed" is ruled out
  // before anything else is inferred from an unchanged version.
  const latest = await readLatest();
  if (latest !== undefined) {
    const cmp = compareSemver(latest, current);
    if (cmp === undefined) {
      streams.err(`  refusing invalid registry version "${latest}" (current ${current})\n`);
      return 1;
    }
    if (cmp === 0) {
      streams.out(`  already on the latest version (${current})\n`);
      return finishWithSkill(argv, streams, runSkill);
    }
    if (cmp < 0) {
      streams.err(`  refusing downgrade from ${current} to ${latest}\n`);
      return 1;
    }
  }

  // The exact version, not the tag. `npm view` reads the registry while
  // `npm install` may resolve `latest` from a cached packument, so for a few
  // minutes after a release the two disagree and npm cheerfully reinstalls the
  // version already present, exits 0, and leaves nothing to distinguish that
  // from a failed install. Naming the version closes the window: a stale cache
  // now produces a real npm error instead of a silent no-op.
  const installResult = await install(latest ?? "latest");
  if (installResult.exitCode !== 0) {
    streams.err(installResult.stderr || installResult.stdout);
    streams.err(`  update failed (npm exited ${installResult.exitCode})\n`);
    return 1;
  }

  // npm exiting 0 only means it installed something somewhere. When several
  // node versions are installed (mise, nvm, asdf), the global prefix it writes
  // to is often not the one PATH resolves, and the update silently does
  // nothing. Ask the binary that PATH actually finds.
  const installed = await readInstalled();
  if (installed === undefined) {
    streams.err("  updated, but `ghostrail` is not on your PATH to verify it\n");
    return 1;
  }
  if (installed === current) {
    // Which explanation fits is decided by the machine, not assumed. Ruling out
    // "nothing newer existed" does not leave a split install as the only
    // possibility, and asserting it while printing two agreeing paths is what
    // sent an operator looking for a second node install that did not exist.
    const locations = await (deps.locations ?? probeInstallLocations)();
    for (const line of describeStalledUpdate({
      current,
      ...(latest === undefined ? {} : { wanted: latest }),
      locations,
    })) {
      streams.err(`  ${line}\n`);
    }
    return 1;
  }

  streams.out(`  updated ${current} -> ${installed}\n`);

  // Only now is the skill worth reinstalling. Running it after a failed update
  // would spawn the OLD binary, write the OLD skill, and report it as current.
  return finishWithSkill(argv, streams, runSkill);
}

/**
 * Run the skill step and map its result to an exit code. Shared by the two
 * success paths (a real update, and already being on the latest), both of which
 * are running the newest binary on PATH.
 *
 * Its own section header keeps the skill step's forwarded stdout (including
 * its "already up to date") from reading as a continuation of the "ghostrail:"
 * section above, which is what made the two easy to conflate.
 */
async function finishWithSkill(
  argv: readonly string[],
  streams: CommandStreams,
  runSkill: (args: readonly string[]) => Promise<ExecResult>,
): Promise<number> {
  streams.out("\nskills:\n");
  const skill = await runSkill(argv);
  streams.out(skill.stdout);
  if (skill.exitCode !== 0) {
    streams.err(skill.stderr || "skill update failed after upgrading the CLI\n");
    return 1;
  }
  return 0;
}

/** Injectables so self-update can be tested without npm, PATH, or a network. */
export interface SelfUpdateDeps {
  currentVersion?: string;
  /** The version the registry publishes as `latest`, or undefined if unreachable. */
  latestVersion?: () => Promise<string | undefined>;
  npmInstall?: (version: string) => Promise<ExecResult>;
  /** The version reported by whichever `ghostrail` is on PATH. */
  installedVersion?: () => Promise<string | undefined>;
  runSkill?: (argv: readonly string[]) => Promise<ExecResult>;
  /** Reports where npm installs and which binary PATH finds. */
  locations?: () => Promise<{ npmRoot?: string; which?: string }>;
}

/**
 * The version npm publishes as `latest`, or undefined when the registry cannot
 * be reached. Undefined is a normal outcome (offline, proxy, registry hiccup),
 * never an error: the caller degrades to a weaker claim rather than failing.
 */
export async function registryLatestVersion(
  run: typeof spawnCollect = spawnCollect,
): Promise<string | undefined> {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = await run(
    [npm, "view", "ghostrail", "version", `--registry=${NPM_PUBLIC_REGISTRY}`],
    { cwd: tmpdir() },
  );
  if (result.exitCode !== 0) return undefined;
  const version = result.stdout.trim();
  return version.length === 0 ? undefined : version;
}

/** The version reported by whichever `ghostrail` is on PATH, or undefined. */
async function installedVersion(): Promise<string | undefined> {
  const result = await spawnCollect(["ghostrail", "version"]);
  if (result.exitCode !== 0) return undefined;
  const version = result.stdout.trim();
  return version.length === 0 ? undefined : version;
}

/** Ask npm where it installs, and the shell which ghostrail it runs. */
async function probeInstallLocations(): Promise<{ npmRoot?: string; which?: string }> {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const root = await spawnCollect([npm, "root", "-g"]);
  const found = await spawnCollect([process.platform === "win32" ? "where" : "which", "ghostrail"]);
  return {
    ...(root.exitCode === 0 ? { npmRoot: root.stdout.trim() } : {}),
    ...(found.exitCode === 0 ? { which: found.stdout.trim() } : {}),
  };
}

interface ClaudeSetupFlags {
  home: string;
  profile: string;
  write: boolean;
  pins: string[];
}

function parseClaudeSetupFlags(
  argv: readonly string[],
  defaults: ClaudeSetupFlags,
): ClaudeSetupFlags {
  const flags: ClaudeSetupFlags = { ...defaults, pins: [...defaults.pins] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--write") flags.write = true;
    else if (arg === "--home" && next !== undefined) {
      flags.home = next;
      i++;
    } else if (arg === "--profile" && next !== undefined) {
      flags.profile = next;
      i++;
    } else if (arg === "--pin" && next !== undefined) {
      flags.pins.push(next);
      i++;
    }
  }
  return flags;
}

/**
 * `ghostrail claude-setup`: inspect the user's ~/.claude and propose the factory
 * Claude profile (which CLAUDE.md sections to keep vs drop, which settings are
 * interactive-only, which skills to pin). Prints the proposal; `--write` composes
 * the profile.
 */
export async function cmdClaudeSetup(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
): Promise<number> {
  const globalDir = resolveGlobalDir(
    { GHOSTRAIL_HOME: env.GHOSTRAIL_HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME },
    homedir(),
  );
  const flags = parseClaudeSetupFlags(argv, {
    home: env.HOME ?? homedir(),
    profile: join(globalDir, "claude"),
    write: false,
    pins: [...DEFAULT_CLAUDE_PINS],
  });

  const proposal = await buildProposal(flags.home, flags.profile, flags.pins);

  streams.out("Claude profile setup\n");
  streams.out(`  source:  ${join(flags.home, ".claude")}\n`);
  streams.out(`  profile: ${join(flags.profile, ".claude")}\n\n`);

  if (!proposal.claudeMd.present) {
    streams.out("CLAUDE.md: none found in source\n");
  } else {
    const keep = proposal.claudeMd.sections.filter((s) => s.verdict === "keep");
    const drop = proposal.claudeMd.sections.filter((s) => s.verdict === "drop");
    streams.out(
      `CLAUDE.md: ${proposal.claudeMd.sections.length} sections (${keep.length} keep, ${drop.length} drop)\n`,
    );
    for (const section of drop) streams.out(`  drop  ${section.heading}  (${section.reason})\n`);
  }

  if (proposal.settings.present) {
    const dropped = proposal.settings.keys.filter((k) => !k.carried);
    streams.out(
      `settings.json: ${proposal.settings.keys.length} keys, ${dropped.length} interactive-only not carried\n`,
    );
    for (const key of dropped) streams.out(`  skip  ${key.key}\n`);
  }

  streams.out("skills:\n");
  for (const skill of proposal.skills) {
    streams.out(`  ${skill.pin ? "pin " : "skip"}  ${skill.name}\n`);
  }
  for (const missing of proposal.missingPins) {
    streams.out(`  MISSING (requested via --pin, not installed): ${missing}\n`);
  }

  if (flags.write) {
    await writeProfile(proposal);
    streams.out(`\nwrote profile to ${join(flags.profile, ".claude")}\n`);
  } else {
    streams.out("\ndry run: re-run with --write to compose the profile\n");
  }
  return 0;
}

/** Injectables so `image` and the install offers can be driven in tests. */
export interface InstallDeps extends SecretsSetupDeps {
  /** Runs docker; defaults to spawning it and streaming its output. */
  runDocker?: (args: readonly string[]) => Promise<number>;
  /**
   * Inspects installed toolchain versions inside a built image; defaults to
   * running `docker` with `dockerInspectVersionsArgs` when `runDocker` is not mocked.
   */
  inspectImage?: (tag: string) => Promise<string | undefined>;
  /** Overrides TTY detection for the prompts. */
  isTty?: boolean;
  /** Answers a yes/no prompt; defaults to reading the terminal. */
  ask?: Asker;
  /**
   * Runs `start` when the offer is accepted; defaults to the real command.
   *
   * Injectable for the same blunt reason the ServiceManager is: without it, a
   * test that accepts this offer installs and enables real user services on the
   * developer's machine. That has already happened once on this project.
   */
  start?: (argv: readonly string[]) => Promise<number>;
  /** Runs global npm install of ghostrail@<version>; injectable for tests. */
  npmInstall?: (version: string) => Promise<number>;
  /** Installs the /ghostrail agent skill; injectable for tests. */
  installSkill?: (
    argv: readonly string[],
    streams: CommandStreams,
    env: CommandEnv,
    cwd: string,
  ) => Promise<number>;
}

/**
 * `ghostrail image build` / `ghostrail image update`: build or refresh the
 * factory toolchain image from the Dockerfile inside the installed package, so
 * no repo checkout is needed.
 */
export async function cmdImage(
  argv: readonly string[],
  streams: CommandStreams,
  deps: InstallDeps = {},
): Promise<number> {
  const [subcommand, ...rest] = argv;
  if (subcommand !== "build" && subcommand !== "update") {
    streams.err(
      `ghostrail image: unknown subcommand '${subcommand ?? ""}'\n\nUsage: ghostrail image build|update [--tag <tag>] [--cached]\n`,
    );
    return 1;
  }

  const { tag, cached } = parseImageFlags(rest);
  const context = dockerDir();
  const dockerfile = join(context, "factory.Dockerfile");
  const args = dockerBuildArgs(dockerfile, context, tag, { cached });

  streams.out(`building ${tag} from ${dockerfile}\n`);
  const run = deps.runDocker ?? streamDocker;
  const code = await run(args);
  if (code === 0) {
    streams.out(`built ${tag}\n`);
    const inspect = deps.inspectImage ?? (deps.runDocker ? undefined : inspectImageVersions);
    if (inspect) {
      try {
        const versions = await inspect(tag);
        if (versions !== undefined && versions.trim().length > 0) {
          streams.out(`${versions.trim()}\n`);
        }
      } catch {
        // Inspection is informational; failure does not fail the build.
      }
    }
    return 0;
  }
  streams.err(
    `docker exited ${code}. Is Docker installed and running? \`docker version\` should succeed.\n`,
  );
  return code;
}

/** Inspect installed toolchain versions in a built image; returns undefined on failure. */
async function inspectImageVersions(tag: string): Promise<string | undefined> {
  const result = await spawnCollect(["docker", ...dockerInspectVersionsArgs(tag)], {
    timeoutMs: 15_000,
  });
  if (result.exitCode !== 0) return undefined;
  const text = result.stdout.trim();
  return text.length > 0 ? text : undefined;
}

/** Spawn docker inheriting the terminal, so a long build shows progress. */
function streamDocker(args: readonly string[]): Promise<number> {
  return new Promise<number>((resolve) => {
    const child = spawn("docker", [...args], { stdio: "inherit" });
    child.on("error", () => resolve(1));
    child.on("close", (code) => resolve(code ?? 1));
  });
}

interface SecretsSetupFlags {
  write: boolean;
  edit: boolean;
}

/** Parse `secrets-setup` flags: `--write` and `--no-edit`. */
function parseSecretsSetupFlags(argv: readonly string[]): SecretsSetupFlags {
  return {
    write: argv.includes("--write"),
    edit: !argv.includes("--no-edit"),
  };
}

/** Injectables so the editor launch can be observed instead of performed. */
export interface SecretsSetupDeps {
  launchEditor?: (command: readonly string[], path: string) => Promise<number>;
  isTty?: boolean;
}

/**
 * `ghostrail secrets-setup`: scaffold the global secrets file. Reports which
 * credentials are missing a placeholder; `--write` creates the file or tops it
 * up (append-only, never touching an existing value) and then opens it in the
 * user's editor so values are typed there rather than into a shell.
 *
 * Output names keys only. No value from the file is ever printed.
 */
export async function cmdSecretsSetup(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  deps: SecretsSetupDeps = {},
): Promise<number> {
  const flags = parseSecretsSetupFlags(argv);
  const globalDir = resolveGlobalDir(
    { GHOSTRAIL_HOME: env.GHOSTRAIL_HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME },
    homedir(),
  );
  const path = join(globalDir, GLOBAL_SECRETS_FILE);
  const existing = await readSecretsFile(path);
  const missing = missingSecrets(existing);

  streams.out(`secrets file: ${path}\n`);
  streams.out(`  status: ${existing === undefined ? "absent" : "present"}\n\n`);

  if (missing.length === 0) {
    streams.out("every credential ghostrail reads already has a line; nothing to add\n");
  } else {
    const verb = flags.write ? "adding" : "would add";
    streams.out(`${verb} ${missing.length} commented placeholder(s):\n`);
    for (const spec of missing) streams.out(`  ${spec.key}\n`);
  }

  if (!flags.write) {
    streams.out(
      `\ndry run: re-run with --write to ${existing === undefined ? "create it" : "update it"}\n`,
    );
    return 0;
  }

  if (missing.length > 0) {
    const content =
      existing === undefined ? renderFile(missing) : appendPlaceholders(existing, missing);
    await writeSecretsFile(path, content);
    streams.out(`\n${existing === undefined ? "created" : "updated"} ${path}\n`);
  } else {
    streams.out("\nleft unchanged\n");
  }

  return openSecretsInEditor(path, flags, streams, env, deps);
}

/**
 * Open the secrets file for editing after a write, or explain why it was not
 * opened. Never changes the command's exit code: the file is already written.
 */
async function openSecretsInEditor(
  path: string,
  flags: SecretsSetupFlags,
  streams: CommandStreams,
  env: CommandEnv,
  deps: SecretsSetupDeps,
): Promise<number> {
  const fill = `fill in the values you need: ${path}\n`;
  if (!flags.edit) {
    streams.out(fill);
    return 0;
  }

  const isTty = deps.isTty ?? process.stdin.isTTY === true;
  if (!isTty) {
    streams.out(`not a terminal, so not opening an editor. ${fill}`);
    return 0;
  }

  const editor = resolveEditor(env);
  if (editor === undefined) {
    streams.out(`set $EDITOR or $VISUAL to open this automatically. ${fill}`);
    return 0;
  }

  const launch = deps.launchEditor ?? defaultLaunchEditor;
  const code = await launch(editor, path);
  if (code !== 0) streams.err(`editor exited ${code}; the file is written. ${fill}`);
  return 0;
}

interface DoctorFlags extends CommandFlags {
  json: boolean;
  quick: boolean;
}

/** Parse `doctor` flags: the shared `-c/-C` pair, plus `--json` and `--quick`. */
function parseDoctorFlags(argv: readonly string[], defaults: DoctorFlags): DoctorFlags {
  const base = parseCommandFlags(argv, defaults);
  return {
    ...base,
    json: defaults.json || argv.includes("--json"),
    quick: defaults.quick || argv.includes("--quick"),
  };
}

/**
 * Load `ghostrail.toml` merged with the global settings as a {@link Result},
 * rather than printing and returning undefined like {@link loadConfig} — unlike
 * every other command, `doctor` has useful things to say even when config is
 * broken (credentials, the Claude profile, run history), so it never aborts.
 */
async function loadDoctorConfig(repoPath: string, configPath: string, env: CommandEnv) {
  return loadLayeredConfigForRepo({ repoPath, configPath, env });
}

/**
 * `ghostrail doctor`: probe a setup rather than merely inspect it, and name the
 * fix for whatever is broken. See specs/doctor-command.spec.md.
 */
export async function cmdDoctor(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  deps: DoctorDeps = {},
  telemetry?: TelemetryClient,
): Promise<number> {
  const flags = parseDoctorFlags(argv, {
    config: "ghostrail.toml",
    repo: ".",
    json: false,
    quick: false,
  });

  const secrets = await applySecrets(flags, env);
  const configPath = await configPathForFlags(flags);
  const layered = await loadDoctorConfig(flags.repo, configPath, env);
  const config = layered.parsed;
  const configDir = resolve(dirname(configPath));
  const promptSourceDir = configDir === resolve(flags.repo) ? undefined : configDir;
  const repoSlug = config.ok ? await resolveRepoSlug(config.value, flags.repo) : undefined;

  const forkCheck =
    layered.repoToml !== undefined
      ? checkForkSafety({
          repoToml: layered.repoToml,
          ...(layered.deploymentToml === undefined
            ? {}
            : { deploymentToml: layered.deploymentToml }),
          ...(layered.originUrl === undefined ? {} : { originUrl: layered.originUrl }),
        })
      : undefined;
  const forkUnsafe = forkCheck !== undefined && !forkCheck.safe;

  const claudeProfileDir = await resolveClaudeProfile(env);
  const state = await stateDirFor(flags.repo, config.ok ? config.value : undefined, env);
  const historyRows = await new FileStore(state.dir).listRuns();

  const report = await runDoctor(
    {
      repoPath: flags.repo,
      ...(promptSourceDir === undefined ? {} : { promptSourceDir }),
      ...(repoSlug === undefined ? {} : { repoSlug }),
      config,
      env,
      quick: flags.quick || forkUnsafe,
      claudeProfileDir,
      claudeSourceHome: env.HOME ?? homedir(),
      historyRows,
    },
    deps,
  );

  if (forkCheck !== undefined && !forkCheck.safe) {
    report.checks.push({
      id: "config:fork-safety",
      label: "Fork safety",
      status: "fail",
      detail: forkCheck.reasons.join("; "),
      fix: formatForkSafetyError(forkCheck, layered.deploymentPath),
    });
  }

  if (layered.strippedRepoKeys.length > 0) {
    report.checks.push({
      id: "config:untrusted-repo-keys",
      label: "Repo config trust",
      status: "warn",
      detail: `ignored repo-committed ${layered.strippedRepoKeys.join(", ")} in ${configPath}`,
      fix: `move ${layered.strippedRepoKeys.join(", ")} to ${join(layered.globalDir, "settings.toml")} or ${layered.deploymentPath}`,
    });
  }

  const passCount = report.checks.filter((c) => c.status === "pass").length;
  const warnCount = report.checks.filter((c) => c.status === "warn").length;
  const failChecks = report.checks.filter((c) => c.status === "fail");
  telemetry?.track({
    event: "factory_doctor_completed",
    properties: {
      agent_kind: config.ok ? sanitizeAgentKind(config.value.agent.kind) : "other",
      backend_kind: config.ok ? sanitizeBackendKind(config.value.backend.kind) : "other",
      source_kind: config.ok ? sanitizeSourceKind(config.value.source.kind) : "other",
      quick: flags.quick,
      pass_count: passCount,
      warn_count: warnCount,
      fail_count: failChecks.length,
      failed_check_ids: sanitizeCheckIds(failChecks.map((c) => c.id)),
    },
  });

  const rendered = flags.json ? renderDoctorJson(report) : renderDoctorText(report);
  streams.out(redactSecrets(rendered, secrets));
  return hasFailure(report) ? 1 : 0;
}

/**
 * Best-effort read of `[telemetry]` from a repository's `ghostrail.toml` (or
 * `.ghostrail-config` greenroom pointer) layered with global settings and
 * per-repo deployment overrides.
 *
 * Most-restrictive-wins (`enabled = false` in any parseable layer disables
 * telemetry even if another layer has a TOML syntax or schema error).
 */
export async function readProjectTelemetryConfig(
  repoPath: string,
  env: CommandEnv = process.env,
): Promise<TelemetryProjectConfig | undefined> {
  const configPath = await resolveConfigPath(repoPath);
  if (configPath === undefined) return undefined;
  const layered = await loadLayeredConfigForRepo({ repoPath, configPath, env });
  if (layered.parsed.ok) return layered.parsed.value.telemetry;

  let sawTrue = false;
  for (const [raw, label] of [
    [layered.globalToml, "global settings"],
    [layered.repoToml, "config"],
    [layered.deploymentToml, "deployment config"],
  ] as const) {
    if (raw === undefined) continue;
    const table = parseTomlTable(raw, label);
    if (!table.ok) continue;
    const telemetry = table.value.telemetry;
    if (typeof telemetry !== "object" || telemetry === null || Array.isArray(telemetry)) continue;
    const enabled = (telemetry as Record<string, unknown>).enabled;
    if (enabled === false) return { enabled: false };
    if (enabled === true) sawTrue = true;
  }
  return sawTrue ? { enabled: true } : undefined;
}

/**
 * `ghostrail telemetry <status|enable|disable>`: inspect or toggle anonymous
 * CLI usage telemetry.
 */
export async function cmdTelemetry(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  cwd = process.cwd(),
): Promise<number> {
  const json = argv.includes("--json");
  const positional = argv.filter((arg) => !arg.startsWith("-"));
  const subcommand = positional[0] ?? "status";
  const statePath = telemetryStatePath(env, env.HOME ?? homedir());

  if (subcommand === "status") {
    const state = await readTelemetryState(statePath);
    const projectConfig = await readProjectTelemetryConfig(cwd, env);
    const decision = resolveTelemetryEnabled(env, state, projectConfig);
    if (json) {
      streams.out(`${JSON.stringify({ enabled: decision.enabled, reason: decision.reason })}\n`);
    } else {
      streams.out(`telemetry: ${decision.enabled ? "enabled" : "disabled"}\n`);
      streams.out(`reason: ${describeTelemetryReason(decision.reason)}\n`);
    }
    return 0;
  }

  if (subcommand === "disable") {
    const state = await loadOrCreateTelemetryState(statePath);
    await writeTelemetryState(statePath, { ...state, enabled: false });
    streams.out("telemetry disabled\n");
    return 0;
  }

  if (subcommand === "enable") {
    const state = await loadOrCreateTelemetryState(statePath);
    await writeTelemetryState(statePath, { ...state, enabled: true });
    streams.out("telemetry enabled\n");
    const projectConfig = await readProjectTelemetryConfig(cwd, env);
    const decision = resolveTelemetryEnabled(env, { ...state, enabled: true }, projectConfig);
    if (!decision.enabled) {
      streams.err(
        `note: telemetry is still disabled in this shell due to ${describeTelemetryReason(decision.reason)}\n`,
      );
    }
    return 0;
  }

  streams.err(`ghostrail telemetry: unknown subcommand '${subcommand}'\n`);
  streams.err("usage: ghostrail telemetry <status|enable|disable> [--json]\n");
  return 1;
}

/** True when a repo location looks like a remote URL rather than a local directory. */
function isRemoteRepoTarget(target: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(target) || /^[^@\s]+@[^:\s]+:/i.test(target);
}

/** Minimum cadence for periodic branch pruning during idle `watch` loops (15 minutes). */
export const PRUNE_WATCH_INTERVAL_MS = 15 * 60 * 1000;

/**
 * True when a scheduled pass actually performed work during a `watch` tick.
 * Both `fix` and `release` are evaluated on every base tick, so idle runs
 * (`fix` with empty `results`, `release` with `undefined` when no release was
 * requested) must not trigger branch pruning every minute.
 */
export function passDidWork(pass: PassName, result: unknown): boolean {
  if (pass === "fix") {
    return (
      typeof result === "object" &&
      result !== null &&
      Array.isArray((result as { results?: unknown }).results) &&
      (result as { results: unknown[] }).results.length > 0
    );
  }
  if (pass === "learn") {
    return (
      typeof result === "object" &&
      result !== null &&
      Array.isArray((result as { items?: unknown }).items) &&
      (result as { items: Array<{ state?: string }> }).items.some(
        (item) => item.state !== "skipped",
      )
    );
  }
  if (pass === "release") {
    return result !== undefined;
  }
  return true;
}

/**
 * Decide whether an automatic branch prune should run at the end of a `watch`
 * tick: run immediately when a pass did real work, or once every `intervalMs`
 * during idle ticks so idle loops do not burn GitHub API quota every minute.
 */
export function shouldPruneOnWatchTick(params: {
  now: number;
  lastPruneAt: number;
  didWork: boolean;
  intervalMs?: number;
}): boolean {
  if (params.didWork) return true;
  const interval = params.intervalMs ?? PRUNE_WATCH_INTERVAL_MS;
  return params.now - params.lastPruneAt >= interval;
}

/**
 * Best-effort pruning of merged factory branches at the end of a `run` or
 * `watch` tick (TJ-1567). Logs every deleted branch via `setup.logger` so
 * deletions are never silent, and never fails the tick on git or host errors.
 */
export async function pruneMergedBranchesAfterTick(
  setup: Pick<LoopSetup, "config" | "ctx" | "logger">,
  options: { now?: number } = {},
): Promise<void> {
  const targetRepo = setup.ctx.workRepoPath ?? setup.ctx.repoPath;
  if (isRemoteRepoTarget(targetRepo)) return;
  try {
    const host = new GhHost(setup.ctx.ghRunner ?? repoGhRunner(targetRepo), setup.ctx.repoSlug);
    const report = await pruneFactoryBranches({
      repoPath: targetRepo,
      baseBranch: setup.config.factory.baseBranch,
      branchPrefix: setup.config.output.branchPrefix,
      host,
      ...(setup.config.output.retainMergedBranchesMs === undefined
        ? {}
        : { retainMergedMs: setup.config.output.retainMergedBranchesMs }),
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    for (const item of report.deleted) {
      setup.logger.info(`pruned branch ${item.branch} (PR #${item.prNumber}, ${item.prState})`);
    }
    for (const err of report.errors) {
      setup.logger.warn(`failed to prune branch ${err.branch}: ${err.error}`);
    }
  } catch (error) {
    setup.logger.warn(
      `branch prune skipped: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Default retention policy for periodic watch store pruning. */
export const DEFAULT_STORE_RETENTION: RetentionPolicy = {
  ...(DEFAULT_RETENTION.retainRunsMs === undefined
    ? {}
    : { retainRunsMs: DEFAULT_RETENTION.retainRunsMs }),
  ...(DEFAULT_RETENTION.retainEventsMs === undefined
    ? {}
    : { retainEventsMs: DEFAULT_RETENTION.retainEventsMs }),
  ...(DEFAULT_RETENTION.retainArtifactsMs === undefined
    ? {}
    : { retainArtifactsMs: DEFAULT_RETENTION.retainArtifactsMs }),
  ...(DEFAULT_RETENTION.maxArtifactBytes === undefined
    ? {}
    : { maxArtifactBytes: DEFAULT_RETENTION.maxArtifactBytes }),
};

const RETENTION_MARKER_FILE = "last-retention-prune";

/** Default throttle interval for opportunistic retention pruning at the end of `ghostrail run`. */
export const RUN_RETENTION_THROTTLE_MS = PRUNE_WATCH_INTERVAL_MS;

function resolveRetentionPolicy(
  configured: GhostrailConfig["retention"],
  override?: RetentionPolicy,
): RetentionPolicy | undefined {
  if (override !== undefined) return override;
  if (configured !== undefined && !configured.enabled) return undefined;
  if (configured === undefined) return DEFAULT_STORE_RETENTION;
  return {
    ...(configured.retainRunsMs === undefined ? {} : { retainRunsMs: configured.retainRunsMs }),
    ...(configured.retainEventsMs === undefined
      ? {}
      : { retainEventsMs: configured.retainEventsMs }),
    ...(configured.retainArtifactsMs === undefined
      ? {}
      : { retainArtifactsMs: configured.retainArtifactsMs }),
    ...(configured.maxArtifactBytes === undefined
      ? {}
      : { maxArtifactBytes: configured.maxArtifactBytes }),
  };
}

/**
 * Best-effort pruning of old run rows, events, and artifacts at the end of a
 * watch maintenance cycle. Honors `[retention]` in `ghostrail.toml` (including
 * `enabled = false` to opt out) and logs any error without failing the tick.
 */
export async function pruneStoreAfterTick(
  setup: Pick<LoopSetup, "stateDir" | "logger"> & { config?: Pick<GhostrailConfig, "retention"> },
  options: { now?: number; policy?: RetentionPolicy } = {},
): Promise<void> {
  const policy = resolveRetentionPolicy(setup.config?.retention, options.policy);
  if (policy === undefined) return;
  try {
    const store = new FileStore(setup.stateDir);
    const now = options.now ?? Date.now();
    await store.prune(policy, now);
    await atomicWriteFile(join(setup.stateDir, RETENTION_MARKER_FILE), `${now}\n`).catch(() => {});
  } catch (error) {
    setup.logger.warn(
      `store prune skipped: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Opportunistic, throttled `[retention]` pruning at the end of `ghostrail run`
 * so cron / non-systemd runs get run-store retention parity with `watch`
 * without slowing down frequent invocations.
 */
export async function pruneStoreAfterRun(
  setup: Pick<LoopSetup, "stateDir" | "logger"> & {
    config?: Pick<GhostrailConfig, "retention">;
    ctx?: Pick<BuildContext, "lock">;
  },
  options: { now?: number; throttleMs?: number; policy?: RetentionPolicy } = {},
): Promise<boolean> {
  const policy = resolveRetentionPolicy(setup.config?.retention, options.policy);
  if (policy === undefined) return false;

  const now = options.now ?? Date.now();
  const throttleMs = options.throttleMs ?? RUN_RETENTION_THROTTLE_MS;
  const markerPath = join(setup.stateDir, RETENTION_MARKER_FILE);
  try {
    const raw = (await readFile(markerPath, "utf8")).trim();
    const lastMs = Number(raw);
    if (Number.isFinite(lastMs) && now - lastMs < throttleMs) {
      return false;
    }
  } catch {
    // Missing or unreadable marker -> eligible to prune now.
  }

  const lock = setup.ctx?.lock;
  if (lock !== undefined) {
    const acquired = await lock.acquire().catch(() => false);
    if (!acquired) return false;
  }
  try {
    const store = new FileStore(setup.stateDir);
    await store.prune(policy, now);
    await atomicWriteFile(markerPath, `${now}\n`).catch(() => {});
    return true;
  } catch (error) {
    setup.logger.warn(
      `store prune skipped: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  } finally {
    if (lock !== undefined) {
      await lock.release().catch(() => {});
    }
  }
}

export interface PruneFlags {
  dryRun: boolean;
  includeClosed: boolean;
  json: boolean;
}

/** Parse `ghostrail prune` flags (`--dry-run`, `--include-closed`, `--json`). */
export function parsePruneFlags(argv: readonly string[]): PruneFlags {
  return {
    dryRun: argv.includes("--dry-run"),
    includeClosed: argv.includes("--include-closed"),
    json: argv.includes("--json"),
  };
}

export interface PruneCommandDeps {
  host?: Pick<GitHost, "listAllPrs" | "listPrsByBranch">;
  git?: GitRunner;
  now?: number;
}

async function isExistingDir(dir: string): Promise<boolean> {
  try {
    return (await stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

/** Merge multiple PruneReports (e.g. managed bare clone + local checkout) into one. */
function mergePruneReports(dryRun: boolean, reports: readonly PruneReport[]): PruneReport {
  const merged: PruneReport = {
    dryRun,
    deleted: [],
    wouldDelete: [],
    skipped: [],
    errors: [],
  };
  for (const r of reports) {
    merged.deleted.push(...r.deleted);
    merged.wouldDelete.push(...r.wouldDelete);
    merged.skipped.push(...r.skipped);
    merged.errors.push(...r.errors);
  }
  return merged;
}

async function resolvePruneTargets(
  repoPath: string,
  config: GhostrailConfig,
  env: CommandEnv,
): Promise<string[]> {
  const targets: string[] = [];
  if (config.backend.managedCheckout && config.backend.kind === "local-worktree") {
    try {
      const state = await stateDirFor(repoPath, config, env);
      const managed = managedCheckoutPath(state.dir);
      if (await isExistingDir(managed)) {
        targets.push(managed);
      }
    } catch {
      // Fall back to pruning the local checkout directly.
    }
  }
  const resolvedRepo = resolve(repoPath);
  if (!isRemoteRepoTarget(repoPath) && !targets.some((t) => resolve(t) === resolvedRepo)) {
    targets.push(repoPath);
  }
  return targets;
}

/**
 * `ghostrail prune`: delete local factory branches under `[output].branch_prefix`
 * whose pull request has merged (or closed with `--include-closed`).
 *
 * Targets the managed bare checkout under the repo's state dir when one exists
 * (matching `prepareLoop`), as well as `flags.repo` when it is a distinct local
 * checkout.
 */
export async function cmdPrune(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  cwd = process.cwd(),
  deps: PruneCommandDeps = {},
): Promise<number> {
  const flags = parseCommandFlags(argv, { config: "ghostrail.toml", repo: cwd });
  const pruneFlags = parsePruneFlags(argv);
  await applySecrets(flags, env);
  const loaded = await loadConfig(flags, streams, env);
  if (loaded === undefined) return 1;

  const { config } = loaded;
  const repoSlug = await resolveRepoSlug(config, flags.repo);
  const host = deps.host ?? new GhHost(repoGhRunner(flags.repo), repoSlug);
  const targets = await resolvePruneTargets(flags.repo, config, env);

  let report: PruneReport;
  try {
    const reports: PruneReport[] = [];
    for (const targetRepo of targets) {
      reports.push(
        await pruneFactoryBranches({
          repoPath: targetRepo,
          baseBranch: config.factory.baseBranch,
          branchPrefix: config.output.branchPrefix,
          host,
          dryRun: pruneFlags.dryRun,
          includeClosed: pruneFlags.includeClosed,
          ...(config.output.retainMergedBranchesMs === undefined
            ? {}
            : { retainMergedMs: config.output.retainMergedBranchesMs }),
          ...(deps.git === undefined ? {} : { git: deps.git }),
          ...(deps.now === undefined ? {} : { now: deps.now }),
        }),
      );
    }
    report = mergePruneReports(pruneFlags.dryRun, reports);
  } catch (error) {
    streams.err(`ghostrail prune: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  if (pruneFlags.json) {
    streams.out(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    streams.out(`${formatPruneReport(report)}\n`);
  }
  return report.errors.length > 0 ? 1 : 0;
}

export interface MaintainFlags {
  dryRun: boolean;
  json: boolean;
}

/** Parse `ghostrail maintain` flags (`--dry-run`, `--json`). */
export function parseMaintainFlags(argv: readonly string[]): MaintainFlags {
  return {
    dryRun: argv.includes("--dry-run"),
    json: argv.includes("--json"),
  };
}

export interface MaintainRetentionReport extends StorePruneReport {
  enabled: boolean;
  error?: string;
}

export interface MaintainReport {
  lockAcquired: boolean;
  dryRun: boolean;
  branches: PruneReport;
  retention: MaintainRetentionReport;
}

export interface MaintainCommandDeps extends PruneCommandDeps {
  lock?: Lock;
}

/** Format a human-readable summary for `ghostrail maintain`. */
export function formatMaintainReport(report: MaintainReport): string {
  if (!report.lockAcquired) {
    return "another tick holds the lock; skipping maintenance";
  }
  const lines: string[] = [formatPruneReport(report.branches)];
  const ret = report.retention;
  if (!ret.enabled) {
    lines.push("retention: disabled ([retention].enabled = false)");
  } else if (ret.error !== undefined) {
    lines.push(`retention error: ${ret.error}`);
  } else {
    const verb = ret.dryRun ? "would prune" : "pruned";
    lines.push(
      `retention: ${verb} ${ret.runsPruned} run(s), ${ret.eventsPruned} event(s), ${ret.artifactsPruned} artifact(s) (${ret.artifactBytesFreed} bytes)`,
    );
  }
  return lines.join("\n");
}

/**
 * `ghostrail maintain`: run merged-branch pruning and `[retention]` store,
 * event, and artifact pruning under the repo's global lock. Designed for cron
 * and container-based schedules that do not run `ghostrail watch`.
 */
export async function cmdMaintain(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  cwd = process.cwd(),
  deps: MaintainCommandDeps = {},
): Promise<number> {
  const flags = parseCommandFlags(argv, { config: "ghostrail.toml", repo: cwd });
  const maintainFlags = parseMaintainFlags(argv);
  const baseSecrets = await applySecrets(flags, env);
  const loaded = await loadConfig(flags, streams, env);
  if (loaded === undefined) return 1;
  const { config } = loaded;
  const secrets = mergeForwardedSecrets(baseSecrets, env, config.backend.forwardEnv);

  const state = await stateDirFor(flags.repo, config, env);
  const lock = deps.lock ?? new FileLock(join(state.dir, "lock"), config.guardrails.claimTtlMs);
  const acquired = await lock.acquire();
  const emptyBranches: PruneReport = {
    dryRun: maintainFlags.dryRun,
    deleted: [],
    wouldDelete: [],
    skipped: [],
    errors: [],
  };
  const emptyRetention: MaintainRetentionReport = {
    enabled: config.retention?.enabled ?? true,
    dryRun: maintainFlags.dryRun,
    runsPruned: 0,
    eventsPruned: 0,
    artifactsPruned: 0,
    artifactBytesFreed: 0,
  };
  if (!acquired) {
    const skipped: MaintainReport = {
      lockAcquired: false,
      dryRun: maintainFlags.dryRun,
      branches: emptyBranches,
      retention: emptyRetention,
    };
    if (maintainFlags.json) {
      streams.out(`${JSON.stringify(skipped, null, 2)}\n`);
    } else {
      streams.out(`${formatMaintainReport(skipped)}\n`);
    }
    return 0;
  }

  try {
    const now = deps.now ?? Date.now();
    const repoSlug = await resolveRepoSlug(config, flags.repo);
    const host = deps.host ?? new GhHost(repoGhRunner(flags.repo), repoSlug);
    const targets = await resolvePruneTargets(flags.repo, config, env);

    let branches: PruneReport;
    try {
      const reports: PruneReport[] = [];
      for (const targetRepo of targets) {
        reports.push(
          await pruneFactoryBranches({
            repoPath: targetRepo,
            baseBranch: config.factory.baseBranch,
            branchPrefix: config.output.branchPrefix,
            host,
            dryRun: maintainFlags.dryRun,
            ...(config.output.retainMergedBranchesMs === undefined
              ? {}
              : { retainMergedMs: config.output.retainMergedBranchesMs }),
            ...(deps.git === undefined ? {} : { git: deps.git }),
            now,
          }),
        );
      }
      branches = mergePruneReports(maintainFlags.dryRun, reports);
    } catch (error) {
      const message = redactSecrets(
        error instanceof Error ? error.message : String(error),
        secrets,
      );
      branches = {
        ...emptyBranches,
        errors: [{ branch: "(all)", error: message }],
      };
    }

    const policy = resolveRetentionPolicy(config.retention);
    let retention: MaintainRetentionReport;
    if (policy === undefined) {
      retention = { ...emptyRetention, enabled: false };
    } else {
      try {
        const store = new FileStore(state.dir);
        const storeReport = await store.pruneWithReport(policy, now, {
          dryRun: maintainFlags.dryRun,
        });
        if (!maintainFlags.dryRun) {
          await atomicWriteFile(join(state.dir, RETENTION_MARKER_FILE), `${now}\n`).catch(() => {});
        }
        retention = { enabled: true, ...storeReport };
      } catch (error) {
        const message = redactSecrets(
          error instanceof Error ? error.message : String(error),
          secrets,
        );
        retention = { ...emptyRetention, enabled: true, error: message };
      }
    }

    const report: MaintainReport = {
      lockAcquired: true,
      dryRun: maintainFlags.dryRun,
      branches,
      retention,
    };
    if (maintainFlags.json) {
      streams.out(`${redactSecrets(JSON.stringify(report, null, 2), secrets)}\n`);
    } else {
      streams.out(`${redactSecrets(formatMaintainReport(report), secrets)}\n`);
    }
    return branches.errors.length > 0 || retention.error !== undefined ? 1 : 0;
  } finally {
    await lock.release().catch(() => {});
  }
}

/**
 * `ghostrail config --effective [--json]`: print the resolved effective
 * configuration across built-in defaults, global settings, committed
 * `ghostrail.toml`, and per-repo deployment overrides, with per-key provenance.
 */
export async function cmdConfig(
  argv: readonly string[],
  streams: CommandStreams,
  env: CommandEnv = process.env,
  cwd = process.cwd(),
): Promise<number> {
  const flags = parseCommandFlags(argv, { config: "ghostrail.toml", repo: cwd });
  const json = argv.includes("--json");
  const loaded = await loadConfig(flags, streams, env);
  if (loaded === undefined) return 1;

  const effective = resolveEffectiveConfig({
    repoToml: loaded.repoToml,
    repoPath: loaded.configPath,
    repoRoot: flags.repo,
    stripUntrustedRepoKeys: loaded.repoCommitted,
    ...(loaded.globalToml === undefined ? {} : { globalToml: loaded.globalToml }),
    ...(loaded.globalPath === undefined ? {} : { globalPath: loaded.globalPath }),
    ...(loaded.deploymentToml === undefined ? {} : { deploymentToml: loaded.deploymentToml }),
    deploymentPath: loaded.deploymentPath,
  });
  if (!effective.ok) {
    for (const error of effective.errors) {
      streams.err(`config error at ${error.path || "(root)"}: ${error.message}\n`);
    }
    return 1;
  }

  if (json) {
    streams.out(`${JSON.stringify(effective.value, null, 2)}\n`);
  } else {
    streams.out(`${formatEffectiveConfig(effective.value)}\n`);
  }
  return 0;
}
