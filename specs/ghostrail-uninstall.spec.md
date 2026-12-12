# Spec: `ghostrail uninstall` (`src/uninstall/`, `src/cli/prompt.ts`)

Source of intent: TJ-2307. Written before the implementation. Nothing in this
document is derived from reading implementation code; it defines the contract
the implementation must satisfy.

## Problem

`ghostrail install` sets up the global CLI (`npm install -g`), the `/ghostrail`
agent skill across detected coding agents, and offers to build the factory
container image (`ghostrail-factory:local`), create `~/.config/ghostrail/secrets.env`,
and start user services (`ghostrail-*.service`, `ghostrail-dashboard.service`).
There is no inverse command to remove Ghostrail cleanly from a machine.
Uninstalling manually means remembering systemd user units, agent skill paths,
npm globals, optional Docker images, and separate XDG config and state
directories.

Add `ghostrail uninstall`: the machine-level inverse of `ghostrail install`. It
inspects what is installed, presents an interactive multiselect checklist on a
TTY (defaults pre-selected, optional data/image unselected), supports full
non-interactive flags and `--dry-run`, respects hand-edited units and
non-ghostrail skills, and leaves per-repo files untouched while listing any
registered repos.

## Scope

Machine-level only. `ghostrail uninstall` never deletes files inside user
repositories (`ghostrail.toml`, `prompts/`, `.ghostrail.env`,
`.ghostrail-config`, or project-scoped `.agents/skills/ghostrail`). If
`ghostrails.toml` lists registered repositories, `uninstall` prints them at the
end so the operator knows where repo-level files still live.

Six removable components, split into two groups:

### Default components (selected by default)

1. **`services`**: Ghostrail systemd user units (`ghostrail-*.service` and
   `ghostrail-dashboard.service`).
2. **`skill`**: Global `/ghostrail` agent skill installed across detected
   coding agents (never touches project-scoped skills or another product's
   skill).
3. **`cli`**: Global `ghostrail` npm package (`npm uninstall -g ghostrail`).

### Optional components (unselected by default)

4. **`image`**: Factory container image (`ghostrail-factory:local`, or the tag
   passed via `-t` / `--tag`).
5. **`config`**: Global config directory (`resolveGlobalDir`: `$GHOSTRAIL_HOME`,
   `$XDG_CONFIG_HOME/ghostrail`, or `~/.config/ghostrail`), which may hold
   `secrets.env`, `ghostrails.toml`, `settings.toml`, `artifacts/`,
   `greenroom/`, `claude-profile/`, `repos/`, `dashboard-token`, and
   `telemetry.json`.
6. **`state`**: Global run state directory (`stateHome`: `$GHOSTRAIL_HOME/state`,
   `$XDG_STATE_HOME/ghostrail`, or `~/.local/state/ghostrail`), which holds
   per-repo run history, events, artifacts, locks, and watermarks.

## Public surface

```ts
// src/cli/prompt.ts
export interface MultiSelectItem<K extends string = string> {
  id: K;
  label: string;
  detail?: string;
  selected: boolean;
}

export interface MultiSelectState<K extends string = string> {
  items: MultiSelectItem<K>[];
  cursor: number;
  status: "active" | "confirmed" | "cancelled";
}

export type MultiSelectKey =
  | "up"
  | "down"
  | "space"
  | "toggle_all"
  | "enter"
  | "cancel";

export function reduceMultiSelect<K extends string>(
  state: MultiSelectState<K>,
  key: MultiSelectKey,
): MultiSelectState<K>;

export function renderMultiSelect<K extends string>(
  title: string,
  state: MultiSelectState<K>,
): string;

export type MultiSelectAsker = <K extends string>(
  title: string,
  items: readonly MultiSelectItem<K>[],
) => Promise<K[] | undefined>;

// src/uninstall/uninstall.ts
export type UninstallComponent =
  | "services"
  | "skill"
  | "cli"
  | "image"
  | "config"
  | "state";

export const DEFAULT_UNINSTALL_COMPONENTS: readonly UninstallComponent[] = [
  "services",
  "skill",
  "cli",
];

export const OPTIONAL_UNINSTALL_COMPONENTS: readonly UninstallComponent[] = [
  "image",
  "config",
  "state",
];

export interface UninstallFlags {
  services: boolean | undefined;
  skill: boolean | undefined;
  cli: boolean | undefined;
  image: boolean | undefined;
  config: boolean | undefined;
  state: boolean | undefined;
  tag: string;
  yes: boolean;
  dryRun: boolean;
}

export function parseUninstallFlags(argv: readonly string[]): UninstallFlags;
export function resolveInitialSelection(
  flags: UninstallFlags,
): Record<UninstallComponent, boolean>;
export function buildMultiSelectItems(
  inventory: UninstallInventory,
  selection: Record<UninstallComponent, boolean>,
): MultiSelectItem<UninstallComponent>[];
```

## Flag parsing (`parseUninstallFlags` and `resolveInitialSelection`)

- Individual component toggles:
  - `--services` / `--no-services`
  - `--skill` / `--no-skill`
  - `--cli` / `--no-cli`
  - `--image` / `--no-image`
  - `--config` / `--no-config`
  - `--state` / `--no-state`
- Group shorthands:
  - `--data` / `--no-data`: applies to both `config` and `state`.
  - `--all` / `--purge`: opts into all six components.
- Negative always wins over positive regardless of argument order (matching
  `parseInstallOffers`). Specifically:
  - `--no-config` beats `--config`, `--data`, `--all`, and `--purge`.
  - `--no-state` beats `--state`, `--data`, `--all`, and `--purge`.
  - `--no-data` beats `--data`, `--config`, `--state`, `--all`, and `--purge`.
  - `--no-services`, `--no-skill`, `--no-cli`, `--no-image` beat their positive
    counterparts and `--all`/`--purge`.
- `-t <tag>` and `--tag <tag>` set the Docker image tag, defaulting to
  `DEFAULT_FACTORY_IMAGE` (`ghostrail-factory:local`). Empty or value-less tag
  flags are ignored and the last valid tag wins (matching `parseImageFlags`).
- `-y` and `--yes` set `yes = true` (skip the interactive multiselect prompt).
- `--dry-run` sets `dryRun = true` (inspect and print the plan without prompting
  or removing anything).
- Unknown tokens are ignored.
- `resolveInitialSelection(flags)` resolves `undefined` fields to `true` for
  default components (`services`, `skill`, `cli`) and `false` for optional
  components (`image`, `config`, `state`).

## Multiselect prompt (`reduceMultiSelect` and `renderMultiSelect`)

### Pure state reducer (`reduceMultiSelect`)

- Never mutates the input state or its `items` array.
- Once `status` is `"confirmed"` or `"cancelled"`, all keys return the state
  unchanged.
- On an empty `items` array, `"up"`, `"down"`, `"space"`, and `"toggle_all"` are
  no-ops; `"enter"` confirms and `"cancel"` cancels.
- `"up"` moves `cursor` up by 1, wrapping from `0` to `items.length - 1`.
- `"down"` moves `cursor` down by 1, wrapping from `items.length - 1` to `0`.
- `"space"` flips `selected` on `items[cursor]`.
- `"toggle_all"` selects every item if at least one item is unselected; if every
  item is already selected, it unselects every item.
- `"enter"` transitions `status` to `"confirmed"`.
- `"cancel"` transitions `status` to `"cancelled"`.

### Renderer (`renderMultiSelect`)

- Displays the title, one line per item showing cursor marker (`>` vs space),
  checkbox (`[x]` vs `[ ]`), label, and optional detail, plus a one-line control
  hint (`space toggle, a all, enter confirm, q cancel`).
- Pure function of `(title, state)`.

### Terminal runner (`askMultiSelectOnTerminal`)

- Uses Node's `readline.emitKeypressEvents` and raw TTY mode (no third-party
  dependencies).
- Maps `up`/`k` to `"up"`, `down`/`j` to `"down"`, `space` to `"space"`, `a` to
  `"toggle_all"`, `return`/`enter` to `"enter"`, and `escape`/`q`/Ctrl-C to
  `"cancel"`.
- Always restores raw mode, keypress listener, and cursor visibility in a
  `finally` block.
- Resolves to the selected item IDs on confirm, or `undefined` on cancel.

## Discovery (`inspectUninstall`)

Read-only inspection runs before prompting or deleting anything:

- **Services**:
  - Checks `manager.kind()`.
  - Reads `ghostrails.toml` if present and valid to record registered repos (an
    unreadable or malformed registry is noted, not fatal).
  - Discovers candidate unit names from:
    - `DASHBOARD_UNIT` (`ghostrail-dashboard.service`)
    - Registered repos (current live unit name, stored display-name unit name,
      and path-keyed legacy unit name)
    - `manager.listUnits()` matching `/^ghostrail-.*\.service$/` (catches
      orphaned units even if `ghostrails.toml` is missing or malformed)
  - For each unit present on disk, inspects its content with `isGeneratedUnit`:
    units carrying a valid `# ghostrail:generated` provenance stamp go into
    `generatedUnits`; units without a valid stamp go into `handEditedUnits`.
- **Skill**:
  - Calls `scanInstalled(ctx, "global", fs, GHOSTRAIL_SKILL)` to find verified
    Ghostrail global skill paths.
- **CLI**:
  - Checks `npm root -g` and whether `<npmRoot>/ghostrail` exists on disk.
  - Checks `which ghostrail` (or `where ghostrail` on Windows) for any
    `ghostrail` executable on `PATH`.
- **Image**:
  - Runs `docker image inspect <tag>` with a short timeout. Missing Docker CLI,
    stopped daemon, or absent image cleanly yields `imagePresent = false`.
- **Config**:
  - Checks `globalDir = resolveGlobalDir(env, home)`.
  - Lists top-level entries for display so the user sees what personal files
    exist (such as `secrets.env`, `ghostrails.toml`, `artifacts/`,
    `greenroom/`).
  - When `stateDir` is nested inside `globalDir` (`$GHOSTRAIL_HOME` layout),
    excludes `"state"` from `configEntries` so config and state stay distinct.
- **State**:
  - Checks `stateDir = stateHome(env, home)` for existence and counts repo state
    subdirectories under `repos/` when present.

## Interactive, non-interactive, and `--dry-run` flows

1. **Checklist construction (`buildMultiSelectItems`)**:
   - Includes a component if it was detected as present on the machine, OR if the
     user explicitly opted into it with a positive flag (`--services`,
     `--skill`, `--cli`, `--image`, `--config`, `--state`, `--data`, `--all`,
     `--purge`).
   - Ordered: `services`, `skill`, `cli`, `image`, `config`, `state`.
   - Each item's initial `selected` boolean comes from `resolveInitialSelection`.
   - If no items exist (nothing detected and nothing explicitly requested):
     prints `"nothing to uninstall\n"` (plus any leftover registered-repo notice
     if applicable) and exits `0` without prompting.
2. **`--dry-run`**:
   - Never prompts, never modifies the filesystem, service manager, Docker, or
     npm.
   - Prints what would be removed (every selected item with concrete paths, unit
     names, or tags), what would be kept (detected unselected items and any
     hand-edited units), and any registered repos left untouched.
   - Exits `0`.
3. **Interactive TTY (`isTty && !flags.yes`)**:
   - Invokes the multiselect prompt with `buildMultiSelectItems(inventory, initialSelection)`.
   - If the user cancels (`undefined`): prints `"uninstall cancelled\n"`, changes
     nothing, exits `0`.
   - If the user confirms with no items selected (`[]`): prints
     `"nothing selected; nothing removed\n"`, changes nothing, exits `0`.
   - Otherwise proceeds to execute only the confirmed selection.
4. **Non-interactive (`!isTty || flags.yes`)**:
   - Never blocks on stdin.
   - Uses `initialSelection` directly for all items in `buildMultiSelectItems`.
   - If zero items are selected: prints `"nothing selected; nothing removed\n"`
     and exits `0`.

## Removal semantics and ordering

Selected components are removed in a fixed order, with `cli` always last so the
currently running binary's install directory is not deleted mid-command:

1. **`services`**:
   - If `manager.kind() !== "systemd"`: reports skipped (unsupported service
     manager), not a failure.
   - If no units exist: reports skipped (none installed).
   - Otherwise:
     - If any non-dashboard units will be stopped, prints a notice beforehand
       that an in-flight tick finishes before stopping and may take minutes.
     - For every generated unit: disables and stops it (`manager.disable`), then
       removes the unit file (`manager.remove`).
     - For every hand-edited unit: disables and stops it (`manager.disable`),
       **leaves the file on disk**, and reports its path so the user can inspect
       or delete it manually.
     - Calls `manager.reload?.()` after removing unit files.
2. **`skill`**:
   - Calls `uninstallSkill(ctx, "global", fs)`, which removes only paths verified
     by frontmatter to belong to Ghostrail.
   - Prints each removed path, or skipped if none installed.
3. **`image`**:
   - If the image is absent, reports skipped (not found).
   - Otherwise runs `docker rmi <tag>` and reports removed or failed.
4. **`config`**:
   - If `stateDir` is nested inside `globalDir` (`$GHOSTRAIL_HOME` is set) and
     `state` is **not** selected: removes every entry inside `globalDir` except
     `state`, preserving `stateDir` intact.
   - Otherwise removes `globalDir` recursively (`rm(globalDir, { recursive: true, force: true })`).
5. **`state`**:
   - Removes `stateDir` recursively (`rm(stateDir, { recursive: true, force: true })`).
6. **`cli`** (always last):
   - Runs `npm uninstall -g ghostrail` with `cwd: tmpdir()`.
   - If npm exits non-zero, reports the failure and manual command
     (`npm uninstall -g ghostrail`) and marks the command failed.
   - If npm exits zero, reports removal; then re-checks `which ghostrail` and,
     if a binary is still on `PATH`, prints a clear note naming the remaining
     path (for example, another Node version, pnpm, yarn, or Homebrew).

### Post-removal summary

- If any detected items were not selected (kept), prints a `"Kept:"` section
  listing them and noting `ghostrail uninstall --purge` removes everything.
- If `ghostrails.toml` had registered repos (read before `config` deletion),
  prints a `"Repo files left untouched:"` section naming each repo and path.

### Error handling and exit code

- Steps are independent: a failure in one step is reported to stderr and does
  not abort the remaining selected steps.
- Exit code is `0` when every selected step succeeds or skips cleanly, and `1`
  if any selected step fails.

## Telemetry and zero side-effect guarantee

- Add `"uninstall"` to `ALLOWED_COMMANDS` in `src/telemetry/schema.ts`.
- In `src/cli.ts`, `ghostrail uninstall` must **not** initialize or write
  `<globalDir>/telemetry.json` before or after dispatch (same guard as
  `ghostrail telemetry disable`), so running `ghostrail uninstall` never creates
  files inside `~/.config/ghostrail` before inspection or after removal.

## Help and CLI wiring

- Register `uninstall` in `src/cli.ts` (`dispatch`) and `COMMANDS` in
  `src/commands/help.ts` (placed immediately after `install`).
- `ghostrail uninstall --help` and `ghostrail help uninstall` print the topic
  page documenting all flags and defaults.
