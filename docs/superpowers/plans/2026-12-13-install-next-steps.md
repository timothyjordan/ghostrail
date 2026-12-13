# Implementation Plan: `ghostrail install` Next Steps (TJ-2325)

Spec: `specs/install-next-steps.spec.md`
Linear issue: TJ-2325

## Task 1: Add pure next-steps renderer and wire into `cmdInstall`

1. In `src/cli/prompt.ts`:
   - Export `INSTALL_AGENT_NEXT_STEP_PROMPT` (`"Use /ghostrail to walk me through setting up Ghostrail in this repo."`).
   - Export `INSTALL_CLI_NEXT_STEPS` (`["ghostrail init code && ghostrail doctor", "ghostrail start --interval 5m"] as const`).
   - Export `renderInstallNextSteps(): string` returning the formatted two-option Next steps block.
2. In `src/cli/commands.ts`:
   - Re-export `INSTALL_AGENT_NEXT_STEP_PROMPT`, `INSTALL_CLI_NEXT_STEPS`, and `renderInstallNextSteps` (or import from `./prompt.js`).
   - Extend `InstallDeps` with optional `npmInstall` and `installSkill` callbacks so `cmdInstall` can be tested end-to-end without spawning npm or writing to user agent directories.
   - Update `cmdInstall` to:
     - Use `deps.npmInstall ?? npmInstallGlobal` and `deps.installSkill ?? cmdSkill`.
     - After `runInstallOffers` finishes, if `code === 0 && skillCode === 0 && !parseSkillFlags(argv).uninstall`, write `\n${renderInstallNextSteps()}\n` to `streams.out`.
3. In `src/cli.ts`:
   - Pass `env` and `cwd` through to `cmdInstall(rest, streams, env, cwd)`.
4. In `src/commands/help.ts`:
   - Update the `install` command detail to mention that it finishes by printing next steps for continuing in a coding agent or on the command line.

## Task 2: Add black-box unit tests and run full verification

1. Add `test/cli/install-next-steps.test.ts` testing against `specs/install-next-steps.spec.md`:
   - `renderInstallNextSteps()` includes Option 1 (coding agent prompt referencing `/ghostrail` without any install command or embedded path) and Option 2 (CLI commands `ghostrail init code && ghostrail doctor` and `ghostrail start --interval 5m` without `npx ghostrail install`).
   - `cmdInstall` prints next steps after `runInstallOffers` on success (both TTY and non-TTY, never blocking stdin).
   - `cmdInstall` omits next steps when global npm install fails (`code !== 0`) or skill install fails (`skillCode !== 0`), and when `uninstall` is passed.
   - `cmdInstall` still prints next steps and exits `0` when an optional offer (e.g. `--image` build or `--start`) fails.
2. Run `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test:unit`, and `pnpm test:e2e` and verify all pass.
3. Commit atomically on `feat/install-next-steps`, push, open a PR referencing `TJ-2325`, move `TJ-2325` to `In Review`, and monitor CI and roborev until green.
