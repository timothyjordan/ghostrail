# parseConfig

Parse and validate a `ghostrail.toml` document into a normalized config.

Signature: `parseConfig(toml: string): Result<GhostrailConfig>` where
`Result<T> = { ok: true; value: T } | { ok: false; errors: ConfigError[] }` and
`ConfigError = { path: string; message: string }`.

On success every optional field is filled with its default. On failure ALL
problems found are reported (validation does not stop at the first error), each
addressed by a dotted `path`.

## Required fields

- `[factory]` table with a non-empty string `name`.
- `[source]` table with `kind` equal to one of `"linear"`, `"github-issues"`,
  or `"beads"`.
- `[agent]` table with a non-empty string `kind` and a non-empty string
  `prompt`.

## Should

- **Minimal valid config parses.** Given `[factory]` with `name`, a `[source]`
  with a valid `kind`, and an `[agent]` with `kind` and `prompt`, the result is
  `ok: true`.
- **Defaults fill in on success:**
  - `factory.baseBranch` defaults to `"main"`.
  - `source.eligible` defaults to `{ labels: [], unassigned: true }`.
  - `agent.allowedTools` defaults to `["Read","Edit","Write","Bash","Grep","Glob"]`.
  - `backend` defaults to `{ kind: "local-worktree" }`.
  - `gate.commands` defaults to `[]`.
  - `guardrails` defaults to `maxItemsPerRun: 3`, `budgetUsdPerItem: 3`,
    `timeoutMs: 1_800_000` (30m), `maxCostUsdPerRun: 5`, `claimTtlMs: 7_200_000`
    (2h).
  - `output` defaults to `{ openPr: true, autoMerge: false }`.
- **snake_case is normalized to camelCase.** `base_branch`, `allowed_tools`,
  `max_items_per_run`, `open_pr`, `auto_merge`, `claim_ttl` in the TOML map to
  the camelCase fields above.
- **eligible.label accepts a string or an array.** A string `label` becomes a
  one-element `labels`; an array of strings becomes `labels` as-is.
- **Durations parse to milliseconds.** `guardrails.timeout = "45m"` yields
  `timeoutMs: 2_700_000`; `claim_ttl = "1h"` yields `claimTtlMs: 3_600_000`.

## Error reporting

- **Invalid TOML syntax** yields `ok: false` with a single error whose `path` is
  the empty string `""` and whose message begins with `"invalid TOML"`.
- **Missing required table** yields an error at that table's path, e.g. a missing
  `[factory]` gives an error with `path: "factory"`.
- **Missing required field** yields an error at the field path, e.g. a `[factory]`
  with no `name` gives an error with `path: "factory.name"`.
- **Bad enum value** yields an error at the field path, e.g. `source.kind = "jira"`
  gives an error with `path: "source.kind"`, and `backend.kind = "vm"` gives one
  with `path: "backend.kind"`.
- **Invalid duration** (e.g. `guardrails.timeout = "soon"`) yields an error with
  `path: "guardrails.timeout"`.
- **Non-positive number** (e.g. `guardrails.max_items_per_run = 0`) yields an
  error with `path: "guardrails.max_items_per_run"`.
- **Multiple problems are all reported.** A config missing both `factory.name`
  and a valid `source.kind` yields at least two errors, one per problem.

## Acceptance criteria

- Never throws for any string input (including invalid TOML).
- On `ok: true` there are no errors and `value` is a fully-defaulted config.
- On `ok: false` `errors` is a non-empty array and there is no `value`.
