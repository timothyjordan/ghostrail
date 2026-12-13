import { VERSION } from "../version.js";

/** One command's entry in the help system: the list line and its topic page. */
export interface CommandHelp {
  name: string;
  /** One line, shown in the command list. Never contains a newline. */
  summary: string;
  /** A paragraph explaining what the command is for, shown on its topic page. */
  detail: string;
  usage: string;
  /** Rendered option lines for the topic page. May be empty. */
  options: string[];
}

const REPO_FLAGS = [
  "  -c, --config <path>   Config file (default: ghostrail.toml)",
  "  -C, --repo <path>     Working directory for the run store and lock (default: cwd)",
];

/**
 * Every top-level command, in the order the overview lists them. This is the
 * single source for both the command list and the topic pages, so the two can
 * never disagree about which commands exist.
 */
export const COMMANDS: readonly CommandHelp[] = [
  {
    name: "init",
    summary: "Scaffold a repo from a template (code, content)",
    detail:
      "Writes ghostrail.toml and the prompts into a repo, skipping anything that already exists. Pick code for a code repo gated by CI, or content for a writing repo with no code gate. Afterwards, run /ghostrail customize in your coding agent to tailor the prompts and gate commands to the codebase. Later, when a ghostrail release improves a template, `--update` carries what it can into your repo: files you never edited, plus the managed regions inside prompts you did edit, leaving your own wording alone. Whatever it cannot merge, it names. `--greenroom` scaffolds into a directory outside the repo instead, for a repo whose config and prompts should never end up in its own (possibly public) git history; run it again on a repo already set up the plain way to move it there.",
    usage: "ghostrail init <template> [options]",
    options: [
      "  -C, --repo <path>     Repo to scaffold into (default: cwd)",
      "      --diff            Report how your files differ from the template",
      "      --update          Take template changes you never edited, merge the",
      "                        managed regions of prompts you did, and name the",
      "                        rest",
      "      --force           Overwrite existing files (destroys your edits)",
      "      --greenroom [path]  Scaffold outside the repo (default: a per-repo",
      "                        directory in your global config dir)",
      "      --repoint         Move an already-registered ghostrail's entry to",
      "                        this checkout (default: report the mismatch and",
      "                        leave the registry alone)",
    ],
  },
  {
    name: "install",
    summary: "Install the CLI globally + the /ghostrail agent skill",
    detail:
      "Installs ghostrail on your PATH, pinned to the running version, then installs the /ghostrail skill into the coding agents you have configured. On a terminal, it then offers to create your credentials file and (when ghostrails are already registered) keep them running as background services, so an install inside a Dockerfile or CI job never blocks. Pass --image if you also want to build the optional container backend image. Finishes with next steps for continuing in your coding agent or on the command line.",
    usage: "ghostrail install [options]",
    options: [
      "      --image / --no-image      Build the optional container image (default: skip)",
      "      --secrets / --no-secrets  Create the credentials file (default: ask on a TTY)",
      "      --start / --no-start      Keep registered ghostrails running (default: ask on a TTY)",
    ],
  },
  {
    name: "uninstall",
    summary: "Remove ghostrail services, skill, CLI, and optionally data/image",
    detail:
      "Machine-level inverse of `ghostrail install`. Inspects what Ghostrail has installed and presents an interactive multiselect checklist on a terminal, with background services, the global /ghostrail skill, and the global npm CLI selected by default, and optional items (factory Docker image, global config/secrets dir, global run state dir) unselected. Stops hand-edited systemd units without deleting their files, never deletes foreign skills or per-repo files, and lists any registered repositories left untouched.",
    usage: "ghostrail uninstall [options]",
    options: [
      "      --services / --no-services  Stop and remove generated systemd user units (default: on)",
      "      --skill / --no-skill        Remove the global /ghostrail skill (default: on)",
      "      --cli / --no-cli            Uninstall the global npm package (default: on)",
      "      --image / --no-image        Remove the factory Docker image (default: off)",
      "      --config / --no-config      Remove ~/.config/ghostrail (default: off)",
      "      --state / --no-state        Remove ~/.local/state/ghostrail (default: off)",
      "      --data / --no-data          Shorthand for both --config and --state",
      "      --all, --purge              Select all components including image, config, and state",
      "  -t, --tag <tag>                 Factory image tag to remove (default: ghostrail-factory:local)",
      "  -y, --yes                       Skip the interactive multiselect prompt",
      "      --dry-run                   Show what would be removed without changing anything",
    ],
  },
  {
    name: "skill",
    summary: "Install/update the /ghostrail skill for your coding agents",
    detail:
      "Installs or updates the /ghostrail agent skill. Idempotent: it prints a checklist of what it would change, then applies it. Uninstall removes only files that are actually ghostrail's, never another product's skill of the same name.",
    usage: "ghostrail skill [uninstall] [options]",
    options: [
      "      --project         Install into this repo (default: your user config)",
      "      --agent <a,b>     Target specific agents (default: auto-detected)",
      "      --link            One shared copy in .agents/skills, symlinked",
      "      --check           Report whether your copy is out of date",
      "      --force           Overwrite a conflicting file",
      "  uninstall             Remove the skill from every agent",
    ],
  },
  {
    name: "self-update",
    summary: "Update the CLI, then its skill",
    detail:
      "Upgrades ghostrail to the latest published version, then installs that version's skill. The skill step runs from the newly installed binary, so it cannot write the previous skill back over the new one.",
    usage: "ghostrail self-update [skill options]",
    options: [],
  },
  {
    name: "image",
    summary: "Build or refresh the factory container image (container backend only)",
    detail:
      "Builds the toolchain image the container backend runs in, from the Dockerfile that ships inside the installed package. No repo checkout is needed. Passes --pull and --no-cache by default so the base image and toolchain (node, gh, claude) refresh on every rebuild, then reports the installed toolchain versions. Use --cached when iterating on the Dockerfile itself. `image update` is an alias for `image build`. Only the container backend uses an image; a local-worktree factory needs none. Point [backend].image at whatever tag you build.",
    usage: "ghostrail image build|update [options]",
    options: [
      "  -t, --tag <tag>       Image tag (default: ghostrail-factory:local)",
      "      --cached          Reuse Docker layer cache (skip --pull and --no-cache)",
    ],
  },
  {
    name: "secrets-setup",
    summary: "Scaffold the global secrets.env, then open it in your editor",
    detail:
      "Creates ~/.config/ghostrail/secrets.env with a commented placeholder for every credential ghostrail reads, then opens it in $VISUAL or $EDITOR. Append-only and safe to re-run: existing values are never rewritten, and a second run adds nothing. Reports what it would add unless --write is given.",
    usage: "ghostrail secrets-setup [options]",
    options: [
      "      --write           Create or top up the file (default: report only)",
      "      --no-edit         Do not open an editor after writing",
    ],
  },
  {
    name: "run",
    summary: "Drain eligible work once: claim, isolate, run, gate, open PRs",
    detail:
      "Performs one tick: discover eligible tracker work, claim it, provision an isolated workspace, run the agent, gate the result against your CI mirror, and route the outcome to a PR (done), back to a human (blocked), or a reset (failed). Exits after the tick. Pair it with cron, or use watch.",
    usage: "ghostrail run [options]",
    options: REPO_FLAGS,
  },
  {
    name: "watch",
    summary: "Run ticks on an interval until interrupted (no cron needed)",
    detail:
      'Runs the same tick as `run` on a loop until interrupted, the built-in alternative to cron. It also runs respond, triage, and learn when their config sections are present, each on its own interval (`[respond].every`, default 5m; `[triage].every`, default 30m; `[learn].every`, default 30m; any can be `"off"`). A throwing pass is logged rather than fatal, and never stops the others.',
    usage: "ghostrail watch [options]",
    options: [
      ...REPO_FLAGS,
      "  -i, --interval <dur>       Poll interval, e.g. 30s, 5m, 1h (default: 60s)",
      "      --max-ticks <n>        Stop after n ticks (default: run until interrupted)",
      "      --self-update-restart  Between ticks, update and relaunch with the same",
      "                             flags when a newer ghostrail is published",
    ],
  },
  {
    name: "triage",
    summary: "Decompose large issues in the triage queue into sub-issues",
    detail:
      "Reads the triage queue, has the agent write a decomposition plan, and creates the sub-issues from it. Creates real tracker items. Requires a [triage] section in the config.",
    usage: "ghostrail triage [options]",
    options: REPO_FLAGS,
  },
  {
    name: "respond",
    summary: "Fold new human PR comments back into their branches",
    detail:
      "Folds new human comments, from the pull request and from its tracker issue, back into the existing factory branch. Hidden markers plus a per-PR watermark mean it acts only on new comments and never on its own.",
    usage: "ghostrail respond [options]",
    options: REPO_FLAGS,
  },
  {
    name: "learn",
    summary: "Propose instruction updates from merged human edits and review comments",
    detail:
      "Scans merged base-branch history for eligible human edits after an AI baseline commit, gathers filtered human review comments, and opens or updates a PR editing only `[learn].targets`. Idempotent by GitHub-backed content hash, gated by `[gate]` when enabled, and never auto-merges. Requires a `[learn]` section in the config.",
    usage: "ghostrail learn [options]",
    options: [
      ...REPO_FLAGS,
      "      --dry-run             List candidates and keys without running the agent or opening PRs",
      "      --once <filter>       Process only candidates matching this identifier or path substring",
    ],
  },
  {
    name: "release",
    summary: "Cut a release now",
    detail:
      "Runs the [release] prompt attached directly to the base branch. What a release concretely does (version bump, changelog, npm publish, an extra artifact, whatever) is entirely the prompt's business; the factory just provisions the workspace and runs it. Requires a [release] section in the config. Never scheduled by watch on a timer — it only ever runs on an explicit request, from this command or the dashboard's release button.",
    usage: "ghostrail release [options]",
    options: REPO_FLAGS,
  },
  {
    name: "dashboard",
    summary: "Serve the local dashboard (all ghostrails, or one repo with -C)",
    detail:
      "Serves the local web dashboard and runs until stopped. By default, shows every registered ghostrail with its watch flag, live service state, health, recent runs, logs, and review mode (port 5051, also launched by `ghostrail start`). Pass `-C`/`--repo <path>` to serve a single repository's run store directly without touching the global registry. Binds loopback by default; off loopback, a token (via `--token` or `GHOSTRAIL_BOARD_TOKEN`) is required unless `--no-token` opts into read-only access. On untrusted networks, prefer SSH port-forwarding over plain HTTP. `ghostrail board` remains available as a backwards-compatible alias for single-repo mode.",
    usage: "ghostrail dashboard [options]",
    options: [
      "  -C, --repo <path>     Serve a single repo's run store instead of all ghostrails",
      "  -p, --port <n>        Port to bind (default: 5051, falling back upward)",
      "      --bind <addr>     Address to bind (default: 127.0.0.1; use 0.0.0.0 for LAN)",
      "      --token <token>   Require this token on every request",
      "      --no-token        Serve read-only off loopback without a token (write routes refused)",
    ],
  },
  {
    name: "start",
    summary: "Start ghostrails as user services, choosing which ones",
    detail:
      "Offers each registered ghostrail, pre-answered from its watch flag, records your answers back to the registry, then installs and starts a user service for each one you chose and stops the ones you did not. The watch flag is the single record of what should be running, shared with `stop`, `status`, and the dashboard. The service runs `watch`, which ticks the fix queue every interval and runs respond and triage on their own (`[respond].every`, `[triage].every`).",
    usage: "ghostrail start [options]",
    options: [
      "  -a, --all             Start every registered ghostrail",
      "  -n, --name <n>        Start this ghostrail (repeatable; name or path)",
      "  -i, --interval <dur>  Poll interval for the service (default: 5m)",
      "  -y, --yes             Do not prompt; use each ghostrail's watch flag",
      "      --no-dashboard    Do not start the cross-ghostrail dashboard",
      "      --dashboard-bind <addr>   Address the dashboard binds (default: 127.0.0.1)",
      "      --dashboard-port <n>      Port the dashboard binds (default: 5051)",
      "      --dashboard-token <tok>   Token for the dashboard (default: auto-generated in config dir)",
      "      --dashboard-no-token      Serve unauthenticated (read-only off loopback; write routes refused)",
    ],
  },
  {
    name: "stop",
    summary: "Stop running ghostrails without changing what should run",
    detail:
      'Stops and disables the user services for the selected ghostrails. It deliberately leaves the watch flag alone, because "not running right now" and "should not be running" are different statements. A ghostrail mid-tick finishes its run first, so this can take minutes.',
    usage: "ghostrail stop [options]",
    options: [
      "  -a, --all             Stop every registered ghostrail",
      "  -n, --name <n>        Stop this ghostrail (repeatable; name or path)",
      "      --no-dashboard    Leave the dashboard running",
    ],
  },
  {
    name: "status",
    summary: "What each ghostrail is doing, and what it should be doing",
    detail:
      "Prints every registered ghostrail with its watch flag (what should run), its service state (what is running), and whether its path still resolves.",
    usage: "ghostrail status",
    options: [],
  },
  {
    name: "doctor",
    summary: "Probe a setup and name the fix, rather than just inspect it",
    detail:
      "Checks config, prompt paths, the gate, the backend, the Claude profile, and credentials, then reports one line per check (pass/warn/fail) and an ordered list of what to fix first. Unlike a presence check, it actually runs `claude -p` in the configured backend and a cheap Linear query, since a credential being set is not the same as it working. Exits non-zero on any failing check, so it can gate CI.",
    usage: "ghostrail doctor [options]",
    options: [
      ...REPO_FLAGS,
      "      --json            Machine-readable output",
      "      --quick           Skip the probes that cost money or take real time",
    ],
  },
  {
    name: "ls",
    summary: "List the ghostrails this account knows about",
    detail:
      "Prints the repos ghostrail is set up for, from the registry in your global config dir, with each one's watch flag and whether its path still resolves. `ghostrail init` registers a new ghostrail, and `ghostrail init <template> --update` adopts a repo that was set up before the registry existed. A stale entry is reported, never removed for you.",
    usage: "ghostrail ls",
    options: [],
  },
  {
    name: "artifacts",
    summary: "List shared artifacts in the global store",
    detail:
      "Lists the shared references in ~/.config/ghostrail/artifacts/. Artifacts named in a config are staged into every run's workspace, so the same guidelines apply across all your factories.",
    usage: "ghostrail artifacts",
    options: [],
  },
  {
    name: "claude-setup",
    summary: "Propose/compose the factory Claude profile from your ~/.claude",
    detail:
      "Inspects your ~/.claude and proposes the factory Claude profile: which CLAUDE.md sections to keep, which settings are interactive-only, which skills to pin. Prints the proposal and changes nothing unless --write is given.",
    usage: "ghostrail claude-setup [options]",
    options: [
      "      --write           Compose the profile (default: report only)",
      "      --pin <skill>     Pin a skill into the profile (repeatable)",
    ],
  },
  {
    name: "config",
    summary: "Inspect the effective merged configuration and layer provenance",
    detail:
      "Resolves built-in defaults, global settings (~/.config/ghostrail/settings.toml), committed ghostrail.toml, and per-repo deployment overrides (~/.config/ghostrail/repos/<id>/config.toml) and prints the effective values with which layer set each key.",
    usage: "ghostrail config --effective [options]",
    options: [
      "  -c, --config <path>   Path to ghostrail.toml (default: ghostrail.toml)",
      "  -C, --repo <path>     Target repository (default: current directory)",
      "      --effective       Show the merged effective config and layer provenance",
      "      --json            Machine-readable JSON output",
    ],
  },
  {
    name: "prune",
    summary: "Delete local factory branches whose PR has merged",
    detail:
      "Scans local branches under [output].branch_prefix and deletes those whose pull request has merged. Never deletes the base branch, branches checked out in a worktree, branches with an open PR, or branches with extra commits pushed after the merge. Use --dry-run to preview deletions without changing git state.",
    usage: "ghostrail prune [options]",
    options: [
      "  -c, --config <path>   Path to ghostrail.toml (default: ghostrail.toml)",
      "  -C, --repo <path>     Target repository (default: current directory)",
      "      --dry-run         List branches that would be deleted without deleting them",
      "      --include-closed  Also delete branches whose PR was closed without merging",
      "      --json            Machine-readable JSON report",
    ],
  },
  {
    name: "maintain",
    summary: "Run merged-branch pruning and run-store retention under the global lock",
    detail:
      "Runs both merged-branch pruning and [retention] pruning (old run rows, events, and artifacts) under the repo's global lock. Designed for cron, launchd, or container-based schedules that run `ghostrail run` / `ghostrail respond` without `ghostrail watch`.",
    usage: "ghostrail maintain [options]",
    options: [
      "  -c, --config <path>   Path to ghostrail.toml (default: ghostrail.toml)",
      "  -C, --repo <path>     Target repository (default: current directory)",
      "      --dry-run         Preview branches and store items that would be pruned without deleting them",
      "      --json            Machine-readable JSON report",
    ],
  },
  {
    name: "telemetry",
    summary: "Inspect or toggle anonymous usage telemetry",
    detail:
      "Shows whether anonymous CLI usage telemetry is enabled and why, or toggles your global opt-out preference in ~/.config/ghostrail/telemetry.json. Environment variables (DO_NOT_TRACK=1, GHOSTRAIL_TELEMETRY=0, CI=true) and per-repo [telemetry] enabled = false in ghostrail.toml take precedence over the default.",
    usage: "ghostrail telemetry <status|enable|disable> [options]",
    options: ["      --json            Machine-readable output (status only)"],
  },
  {
    name: "help",
    summary: "Show this help, or `help <command>` for one command",
    detail:
      "With no argument, shows the command list. With a command name, shows what that command does and its options. `ghostrail <command> --help` does the same.",
    usage: "ghostrail help [command]",
    options: [],
  },
  {
    name: "version",
    summary: "Show the ghostrail version",
    detail: "Prints the installed ghostrail version and exits.",
    usage: "ghostrail version",
    options: [],
  },
];

/** The width the command column is padded to in the overview list. */
const NAME_COLUMN = Math.max(...COMMANDS.map((c) => c.name.length)) + 2;

/**
 * The overview: what ghostrail is, and every command with its one-line summary.
 * Deliberately carries no per-command options; those live on the topic pages,
 * so this stays a map rather than growing with every flag added.
 */
export function renderHelp(): string {
  return [
    `ghostrail ${VERSION} — open source software factory for coding agents`,
    "",
    "Usage:",
    "  ghostrail <command> [options]",
    "",
    "Commands:",
    ...COMMANDS.map((c) => `  ${c.name.padEnd(NAME_COLUMN)}${c.summary}`),
    "",
    "Run `ghostrail help <command>` for what a command does and its options,",
    "for example `ghostrail help watch`. `ghostrail <command> --help` works too.",
    "",
    "Docs: https://ghostrail.dev",
  ].join("\n");
}

/**
 * The topic page for one command: what it does, how to invoke it, and its
 * options. Undefined for a name that is not a command, so the caller can report
 * it however it likes. Lookup is exact, since every command name is lowercase
 * and accepting other casings would hide a typo.
 */
export function renderCommandHelp(name: string): string | undefined {
  const command = COMMANDS.find((c) => c.name === name);
  if (command === undefined) return undefined;

  const lines = [
    `ghostrail ${command.name} — ${command.summary}`,
    "",
    command.detail,
    "",
    "Usage:",
    `  ${command.usage}`,
  ];
  if (command.options.length > 0) lines.push("", "Options:", ...command.options);
  return lines.join("\n");
}
