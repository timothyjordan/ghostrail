# Implementation Plan: `ghostrail uninstall` (TJ-2307)

Spec: `specs/ghostrail-uninstall.spec.md`
Linear issue: TJ-2307

## Task 1: Add zero-dependency multiselect prompt to `src/cli/prompt.ts`

1. Define and export `MultiSelectItem`, `MultiSelectState`, `MultiSelectKey`, `MultiSelectAsker`, `reduceMultiSelect`, `renderMultiSelect`, and `askMultiSelectOnTerminal` in `src/cli/prompt.ts`.
2. Keep `reduceMultiSelect` and `renderMultiSelect` pure and immutable so keyboard navigation, wrap-around, toggle, toggle-all, confirm, cancel, empty-list handling, and post-terminal immutability are fully testable without a TTY.
3. Implement `askMultiSelectOnTerminal` with `node:readline` `emitKeypressEvents` and raw mode, restoring raw mode, listeners, and cursor visibility in `finally`.
4. Add unit tests in `test/cli/prompt.test.ts` covering `reduceMultiSelect` and `renderMultiSelect` (including edge cases and immutability).
5. Run `pnpm typecheck && pnpm test:unit` and commit atomically.

## Task 2: Extend `ServiceManager` seam for safe unit inspection and reload

1. Add optional `reload?(): Promise<void>` and `readUnit?(unit: string): Promise<{ file: string; content: string } | undefined>` to `ServiceManager` in `src/service/manager.ts`, wired on `systemdManager`.
2. Export `readUnitFile` (or implement inline cleanly in `systemdManager`) using `systemdUnitDir(env)`.
3. Verify existing service tests pass and add unit test coverage for `readUnit` and `reload` in `test/service/`.
4. Run `pnpm typecheck && pnpm test:unit` and commit atomically.

## Task 3: Implement `src/uninstall/` (flag parser, discovery, planner, executor)

1. Create `src/uninstall/uninstall.ts` and `src/uninstall/index.ts` exporting:
   - `UninstallComponent`, `DEFAULT_UNINSTALL_COMPONENTS`, `OPTIONAL_UNINSTALL_COMPONENTS`, `UninstallFlags`
   - `parseUninstallFlags`, `resolveInitialSelection`, `buildMultiSelectItems`
   - `UninstallInventory`, `UninstallDeps`, `inspectUninstall`, `renderDryRunPlan`, `executeUninstall`, `runUninstall`
2. Implement `inspectUninstall` with injectable deps (`manager`, `fs`, `runCommand`, `env`, `cwd`, `homedir`) so tests never touch the host machine:
   - Discover systemd units from registry + `DASHBOARD_UNIT` + `manager.listUnits()` matching `/^ghostrail-.*\.service$/`, classifying generated vs hand-edited via `isGeneratedUnit`.
   - Discover global skills via `scanInstalled(ctx, "global", fs, GHOSTRAIL_SKILL)`.
   - Discover npm global package via `npm root -g` + existence check, plus `which`/`where ghostrail`.
   - Discover factory Docker image via `docker image inspect <tag>` (gracefully absent if Docker unavailable).
   - Discover `globalDir` and `stateDir`, keeping `config` and `state` cleanly separated even when `GHOSTRAIL_HOME` nests `stateDir` inside `globalDir`.
3. Implement `executeUninstall`:
   - Enforce fixed execution order (`services`, `skill`, `image`, `config`, `state`, `cli` last).
   - Respect hand-edited systemd units (disable/stop, keep file on disk, report path).
   - Preserve `<GHOSTRAIL_HOME>/state` when removing `config` without `state`.
   - Check `which ghostrail` after `npm uninstall -g ghostrail` to warn if another install remains on `PATH`.
   - Print kept items and registered repos left untouched.
   - Report step failures independently and return exit code `0` on full success / clean skips, `1` on any selected step failure.
4. Add thorough black-box unit tests in `test/uninstall/uninstall.test.ts` covering:
   - Flag parsing and negative-wins precedence (`--data`, `--no-data`, `--purge`, `--all`, `--no-*`, `--tag`, `-t`, `--yes`, `--dry-run`).
   - Discovery with generated vs hand-edited units, malformed registry, nested `GHOSTRAIL_HOME`, missing Docker, and empty machine.
   - Interactive multiselect flow (default selection, toggling, cancel, empty confirm), non-interactive flow, and `--dry-run`.
   - Removal ordering (`cli` last), `GHOSTRAIL_HOME` selective config deletion preserving `state`, non-systemd platforms, split-install post-uninstall PATH warning, step failure isolation, and untouched repo files.
5. Run `pnpm typecheck && pnpm test:unit` and commit atomically.

## Task 4: Wire `ghostrail uninstall` into CLI, help, telemetry, and docs

1. Add `cmdUninstall` in `src/cli/commands.ts` delegating to `runUninstall`.
2. Wire `uninstall` in `src/cli.ts`:
   - Dispatch `first === "uninstall"` to `cmdUninstall`.
   - Skip `createTelemetrySession` and post-run telemetry tracking for `uninstall` (like `telemetry disable`) so `uninstall` never creates `~/.config/ghostrail/telemetry.json`.
3. Add `"uninstall"` to `ALLOWED_COMMANDS` in `src/telemetry/schema.ts`.
4. Add the `uninstall` entry to `COMMANDS` in `src/commands/help.ts` right after `install`.
5. Add CLI dispatch / help / telemetry zero-side-effect tests in `test/cli/`.
6. Update `README.md`, `docs/setup.md`, and `docs/index.md` to document `ghostrail uninstall`.
7. Run `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, and `pnpm test:e2e`, commit atomically, push branch, open PR referencing `TJ-2307`, move `TJ-2307` to `In Review`, and monitor CI and roborev checks.
