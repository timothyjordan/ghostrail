import { VERSION } from "../version.js";

/**
 * Render the top-level help text shown by `ghostrail help` and printed
 * alongside the error on unknown input.
 */
export function renderHelp(): string {
  return [
    `ghostrail ${VERSION} — open source software factory for coding agents`,
    "",
    "Usage:",
    "  ghostrail <command> [options]",
    "",
    "Commands:",
    "  init <t>    Scaffold a repo from a template (code-local, content-loop)",
    "  install     Install the CLI globally + the /ghostrail agent skill",
    "  skill       Install/update the /ghostrail skill for your coding agents",
    "  self-update Update the CLI, then its skill",
    "  run         Drain eligible work once: claim, isolate, run, gate, open PRs",
    "  watch       Run ticks on an interval until interrupted (no cron needed)",
    "  triage      Decompose large issues in the triage queue into sub-issues",
    "  respond     Fold new human PR comments back into their branches",
    "  board       Serve the run store as a local dashboard",
    "  artifacts   List shared artifacts in the global store",
    "  claude-setup  Propose/compose the factory Claude profile from your ~/.claude",
    "  help        Show this help",
    "  version     Show the ghostrail version",
    "",
    "Options (run, watch, respond):",
    "  -c, --config <path>   Config file (default: ghostrail.toml)",
    "  -C, --repo <path>     Repo to operate on (default: cwd)",
    "",
    "Options (init):",
    "  -C, --repo <path>     Repo to scaffold into (default: cwd)",
    "      --diff            Report how your files differ from the template",
    "      --force           Overwrite existing files (destroys your edits)",
    "",
    "Options (skill):",
    "      --project         Install into this repo (default: your user config)",
    "      --agent <a,b>     Target specific agents (default: auto-detected)",
    "      --link            One shared copy in .agents/skills, symlinked",
    "      --check           Report whether your copy is out of date",
    "      --force           Overwrite a conflicting file",
    "  uninstall             Remove the skill from every agent",
    "",
    "Options (watch):",
    "  -i, --interval <dur>  Poll interval, e.g. 30s, 5m, 1h (default: 60s)",
    "      --max-ticks <n>   Stop after n ticks (default: run until interrupted)",
    "",
    "Docs: https://ghostrail.dev",
  ].join("\n");
}
