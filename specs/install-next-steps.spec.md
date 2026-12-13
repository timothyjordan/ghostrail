# Spec: `ghostrail install` next steps (`src/cli/prompt.ts`, `src/cli/commands.ts`)

Source of intent: TJ-2325. Written before the implementation.

## Problem

After `ghostrail install` installs the CLI, installs the `/ghostrail` skill, and runs the optional setup offers, it exits without telling the user what to do next. The landing page on `ghostrail.dev` gives two clear quickstart paths (starting in a coding agent, or starting on the command line), both leading with `npx ghostrail install`. Once `ghostrail install` has already run, the user should immediately see both follow-up paths right in their terminal without needing to run the install step again.

## Public surface

```ts
// src/cli/prompt.ts
export const INSTALL_AGENT_NEXT_STEP_PROMPT: string;
export const INSTALL_CLI_NEXT_STEPS: readonly string[];
export function renderInstallNextSteps(): string;
```

`InstallDeps` in `src/cli/commands.ts` also accepts optional test injectables for the global npm install and skill install steps:

```ts
export interface InstallDeps extends SecretsSetupDeps {
  // existing fields...
  npmInstall?: (version: string) => Promise<number>;
  installSkill?: (
    argv: readonly string[],
    streams: CommandStreams,
    env: CommandEnv,
    cwd: string,
  ) => Promise<number>;
}
```

## Rendered next steps

`renderInstallNextSteps()` is a pure function with no I/O that returns the complete formatted block (without a leading or trailing blank line; the caller handles spacing).

- **Option 1 (coding agent):** gives a single-line, copy-pasteable prompt modeled on the website's agent quickstart prompt, without the `npx ghostrail install` step and referencing `/ghostrail` directly without embedding a filesystem path:
  - `Use /ghostrail to walk me through setting up Ghostrail in this repo.`
  - Notes the supported agents (`Claude Code, Cursor, Codex, Antigravity`).
- **Option 2 (command line):** gives the website's CLI quickstart commands minus `npx ghostrail install`:
  - `ghostrail init code && ghostrail doctor`
  - `ghostrail start --interval 5m`
- **No install repetition:** neither option tells the user to run `npx ghostrail install` or `npm install -g ghostrail`, since install just completed.
- **No em dashes or spaced hyphens:** plain, direct English throughout.

Expected rendered block:

```text
Next steps:

  Option 1: Continue in your coding agent (Claude Code, Cursor, Codex, Antigravity)
    Paste this prompt in your repo:
    Use /ghostrail to walk me through setting up Ghostrail in this repo.

  Option 2: Continue on the command line
    From your repo, run:
    ghostrail init code && ghostrail doctor
    ghostrail start --interval 5m
```

## Command behavior

### `cmdInstall`

1. **Ordering:** runs global npm install, then `cmdSkill`, then `runInstallOffers`, and finally prints the next steps block to `streams.out` (preceded by a blank line and followed by a trailing newline) so it appears at the bottom of the terminal after any interactive offers finish.
2. **Non-blocking:** printing next steps never waits on stdin and works identically on a TTY and in non-interactive shells (CI, Dockerfiles, coding agents).
3. **Success-only gating:**
   - Prints next steps only when both the global npm install exited `0` and the skill install exited `0`, and `argv` did not invoke `uninstall`.
   - If the global npm install failed (`code !== 0`) or the skill install failed (`skillCode !== 0`), next steps are not printed so the CLI never tells the user to run `ghostrail` or `/ghostrail` right after reporting that installation failed.
4. **Optional offer failures remain non-fatal:** if an optional offer in `runInstallOffers` (image build, secrets setup, or service start) fails, `cmdInstall` still exits `0` and still prints next steps, consistent with `specs/install-image-and-secrets.spec.md` and `specs/install-offers-start.spec.md`.
5. **CLI dispatch:** `src/cli.ts` forwards `env` and `cwd` to `cmdInstall(rest, streams, env, cwd)` matching `cmdInit` and `cmdUninstall`.

## Unaffected

- `runInstallOffers` behavior, flags (`--image`, `--secrets`, `--start` and their `--no-*` counterparts), and existing tests are unchanged.
- `cmdSkill`, `cmdInit`, `cmdSelfUpdate`, and `cmdUninstall` output is unchanged.
- The landing page on `website/src/pages/index.astro` is unchanged.
