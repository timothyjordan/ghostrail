# Spec: `ghostrail doctor`

Source of intent: TJ-1514. Written before the implementation.

## Problem

`doctor` exists today only as a block of instructions in `skill/ghostrail/SKILL.md`
that a coding agent follows by hand. There is no CLI command, so the one place an
operator notices a failure — a terminal running `watch`, or the board — is the one
place they cannot ask "what's wrong". Grep confirms it: no `doctor` in `src/cli.ts`,
`src/cli/commands.ts`, or the help topics.

Worse, the skill's `doctor` would not have caught the failure that motivated this
issue: a `CLAUDE_CODE_OAUTH_TOKEN` that was present, uncommented, and correctly
forwarded into the container, and simply invalid — the container's `claude`
returned `401 Invalid bearer token`. The skill's checklist only reports
credentials as set/unset, so it would have reported this setup as healthy. A real
afternoon was lost to it.

**So the load-bearing requirement is that `doctor` probes rather than inspects.**
Presence checks are what let this class of failure hide, and the fix is a command
that actually exercises the thing that has to work (auth against the configured
backend, a Linear query) rather than checking that a variable has a value.

## Public surface

```ts
// src/doctor/types.ts
export type DoctorStatus = "pass" | "warn" | "fail";
export interface DoctorCheck {
  id: string;
  label: string;
  status: DoctorStatus;
  detail: string;
  fix?: string;
}
export interface DoctorReport {
  checks: DoctorCheck[];
}

// src/doctor/report.ts
export function hasFailure(report: DoctorReport): boolean;
export function orderedFixes(report: DoctorReport): string[];
export function renderDoctorText(report: DoctorReport): string;
export function renderDoctorJson(report: DoctorReport): string;

// src/doctor/checks.ts — one pure function per check family, taking already-
// gathered facts and returning DoctorCheck | DoctorCheck[]. No I/O.

// src/doctor/probes.ts — the I/O: git, docker, `claude -p`, a Linear query,
// package.json script lookup. Each probe is a free function so it can be
// swapped for a fake in tests.

// src/doctor/run.ts
export interface DoctorDeps { /* optional overrides for every probe above */ }
export async function runDoctor(options: DoctorRunOptions, deps?: DoctorDeps): Promise<DoctorReport>;

// src/cli/commands.ts
export async function cmdDoctor(
  argv: readonly string[],
  streams: CommandStreams,
  env?: CommandEnv,
  deps?: DoctorDeps,
): Promise<number>;
```

## Behavior

### Checks performed

Each check produces one `DoctorCheck` (a few produce one per configured item,
e.g. one per configured prompt path). `pass` means "verified, no action needed";
`warn` means "not necessarily broken, but worth looking at, and does not fail the
command"; `fail` means "confirmed broken, fix it".

1. **Config** (`config`). `ghostrail.toml` is read and parsed. A parse or
   validation failure is `fail`, and the detail carries every error the config
   loader reports, each prefixed with its dotted path (reusing the same
   `"config error at <path>: <message>"` shape every other command already
   prints) — so `doctor`'s output and every other command's config-error output
   point at the same key. A config that fails to parse short-circuits the
   config-dependent checks below (prompts, gate, backend): they are not run at
   all when there is no parsed config to read them from, rather than reported as
   failing.

2. **Prompts** (`prompt:agent`, `prompt:respond`, `prompt:triage`). One check per
   prompt path actually configured (`[agent].prompt` always; `[respond].prompt`
   and `[triage].prompt` only when those sections are present). Each is `fail`
   unless the path both exists on disk under the repo root **and** is committed
   (present in the `HEAD` tree, checked with `git cat-file -e`, not merely
   tracked or staged) — a fresh clone or worktree only has what is committed, so
   a prompt sitting uncommitted on disk is invisible at run time even though the
   operator can see it right there. A missing file and an uncommitted file are
   both `fail`, with distinct detail text so the fix is obvious (create it, vs.
   `git add` + commit it).

3. **Gate** (`gate`). `fail` when `[gate].commands` is empty — a factory with
   nothing to verify agent changes against is not a corner case worth a warning,
   it is broken. Otherwise `pass`, unless one or more commands look like a
   package-manager script invocation (`pnpm <script>`, `npm run <script>`, or
   `yarn <script>`, excluding package-manager builtins like `install`/`ci`/`add`)
   whose script name is not a key in the repo's `package.json` `scripts`, in
   which case `warn` and the detail names every such command. A command that
   does not match that shape (e.g. `make test`, `go test ./...`) is not checked
   further — this is best-effort resolution, not a shell-execution simulator,
   and a false failure here is worse than a missed one.

4. **Respond comment filter** (`respond:ignore-authors`). Whether the respond
   pass is filtering the bots that comment on its PRs, per
   specs/respond-comment-filtering.spec.md. `pass` when the resolved ignore
   list (built-ins + `[respond].ignore_authors` + `GHOSTRAIL_SELF_LOGINS`) is
   non-empty, naming what is ignored. `warn` when it is empty and the source
   kind has a known bot, fix: set `[respond].ignore_authors`. `warn` when it is
   empty and open factory PRs carry comments from authors that are neither the
   user nor ghostrail, naming those authors, since the fix is to add exactly
   those logins. `pass` when it is empty with nothing seen to filter.

   The authors are discovered by listing open factory PRs and their comments
   through `gh`, so the probe is skipped (yielding an empty list, hence the
   quiet `pass`) under `--quick`, when no GitHub token is set, or when the list
   is already non-empty and the check would pass regardless.

5. **Backend** (`backend`). For `[backend].kind = "local-worktree"` (or any
   non-container kind), `pass`: no image is needed. For `"container"`:
   - When `--quick` skips these probes, the check is `warn` and says so rather
     than silently passing (see "Probes and `--quick`" below).
   - Docker unreachable is `fail`, fix `docker version` should succeed. Checked
     before the image, since nothing below can be trusted without it.
   - `[backend].image` unset (so the container backend's own `alpine:3` default
     applies) is `warn`: that image has no node, pnpm, git, gh, or claude, so a
     factory using it provisions successfully and then fails at the gate. The
     fix names setting `[backend].image` or building the shipped image
     (`ghostrail image build`). Local presence of `alpine:3` itself is not
     checked here — it is a public image Docker pulls on demand, so absence
     locally is not a failure the way it is for a custom-built tag.
   - `[backend].image` set and not present locally is `fail`, fix
     `ghostrail image build --tag <image>` — an explicitly configured image is
     never auto-pulled from a registry `ghostrail image build` doesn't publish
     to, so if it is not built locally, provisioning cannot succeed.
   - Otherwise (docker reachable, a configured image present locally) `pass`.

6. **Claude profile** (`claude-profile`). When no ghostrail Claude profile exists
   (`resolveClaudeProfile` finds nothing), `pass`, noting runs use the operator's
   own `~/.claude`. When one exists:
   - Its detail always notes that a run redirects `HOME` (and `CLAUDE_CONFIG_DIR`)
     at the profile and passes `--settings` from it, and that the profile
     deliberately carries no `.credentials.json`, so only env-var auth
     (`ANTHROPIC_API_KEY` / `CLAUDE_CODE_OAUTH_TOKEN`) survives that redirect —
     an interactive login in the operator's real home is invisible to the agent.
   - `warn` when a skill requested via `--pin` at `claude-setup` time (checked
     against the same default pin list `claude-setup` itself defaults to) is not
     installed in the source `~/.claude/skills`, naming which. `claude-setup`
     only reports this once, at write time, and it is then forgotten; a factory
     agent later reading a CLAUDE.md section that assumes a skill the profile
     does not actually carry is worth surfacing again.
   - `pass` otherwise.

7. **Credentials** (`credential:claude-auth`, `credential:linear`,
   `credential:github`). Presence/shape only (no network yet — see the probe
   checks below), computed after applying the same secrets-file precedence
   every other command uses (`.ghostrail.env` > global `secrets.env` > ambient
   env). **No credential value is ever included in a check's `label`, `detail`,
   or `fix`** — only names and outcomes.
   - `credential:claude-auth`: `fail` when neither `ANTHROPIC_API_KEY` nor
     `CLAUDE_CODE_OAUTH_TOKEN` is set. `fail` when either is set to an empty or
     whitespace-only value (that class of bug is exactly what bit the board
     token that motivated this issue). `warn` when both are set to a non-empty
     value, since `ANTHROPIC_API_KEY` wins and a stale key silently beats a
     good OAuth token. `pass` (naming which one) when exactly one is set to a
     non-empty value.
   - `credential:linear`: `fail` when `LINEAR_API_KEY` is unset (every run
     requires it) or set to an empty/whitespace value; `pass` when set to a
     non-empty value.
   - `credential:github`: `fail` when either `GH_TOKEN` or `GITHUB_TOKEN` is set
     to an empty/whitespace value; `pass` when one is set or when host `gh auth
     status` succeeds on `local-worktree`; `warn` on `container` without an env
     token, under `--quick` without an env token, or when neither env token nor
     host `gh` auth is available (`fail` when `source.kind = "github-issues"`).
     See `specs/github-cli-host-auth.spec.md`.

8. **Claude auth probe** (`probe:claude-auth`). Only meaningful when
   `credential:claude-auth` is not already `fail` for "neither set". Runs a
   trivial `claude -p` prompt **in the configured backend**, not on the host:
   for `kind = "container"` this means inside the configured image (a healthy
   interactive host login says nothing about a container, which only receives
   forwarded env vars), for every other kind it runs directly. This is the
   single most valuable check in the whole command, because it is the one that
   would have caught the failure that motivated this issue.
   - A response containing `401` and `Invalid bearer token` (case-insensitive)
     is `fail`, detail "expired or revoked", fix `claude setup-token`.
   - Any other non-zero/error outcome is `fail` with the (redacted) error text.
   - A successful response is `pass`.
   - Never includes a credential value in its output, only `claude`'s own
     response text, itself passed through the same redaction as every other
     command's stdout.

9. **Linear auth probe** (`probe:linear-auth`). Only run when
   `credential:linear` is not already `fail`, and only once config has parsed
   (see below) — the query it sends is scoped to the configured team, project,
   and filter, so there is nothing to build it from otherwise. Sends the real
   eligible-issues query (`ELIGIBLE_ISSUES_QUERY`, the same document
   `LinearSource.listEligible` sends every tick — see
   specs/doctor-linear-probe-real-query.spec.md), scoped to `[source].team`,
   `[source].project`, and `[source].eligible`, with a small `first`. A
   credential that authenticates is not the same as the document every tick
   actually sends being valid GraphQL: doctor's old stand-in query
   (`{ viewer { id } }`) checked only the former, so it kept reporting this
   check as passing through the entire TJ-1660 outage where every real tick
   failed with `Linear HTTP 400`. A `401`/unauthorized response is `fail`, fix
   "generate a new key at Linear Settings > Security & Access". Any other
   failure — transport, HTTP, or GraphQL — is `fail` with the message text,
   which includes the failure body Linear sent (TJ-1661) rather than a bare
   status. Success is `pass`. Never includes the key value. When config failed
   to parse (check 1), this check is `not-run`, the same outcome as an unset
   credential, rather than omitted — it keeps its fixed place in
   `DoctorReport.checks` below.

10. **Recent history** (`history`). Reads this repo's run store
   (`.factory/events.ndjson`, resolved the same way `status`/`board` resolve
   it). An absent or empty store is `pass`, with a detail that says plainly
   that there is no history yet — explicitly not implying the setup is healthy,
   only that nothing has run. Otherwise the detail summarizes the last few runs
   by outcome state. When the single most recent run's state is `"failed"`,
   the check is `warn` (not `fail` — a past failure does not necessarily mean
   the current setup is still broken) and the detail includes that run's
   recorded `error`, or says plainly that none was recorded.

### Probes and `--quick`

Checks 7 and 8 (the `claude -p` and Linear probes) and the Docker/image half of
check 4 cost money or take real wall-clock time (a container start, a network
round trip). They run **by default** — presence-only checking is the exact thing
this command exists to fix, so opting out has to be a deliberate choice, not the
default. Passing `--quick` skips them; each skipped check reports `warn` (never
`pass`) with a detail saying it was skipped by `--quick`, so a quick run is never
mistaken for a clean bill of health.

### Ordering and output

`DoctorReport.checks` is in a fixed order: config, prompts (in `agent`,
`respond`, `triage` order), gate, respond comment filter, backend,
claude-profile, credentials (claude, linear, github order), probes (claude,
linear), history.

`renderDoctorText` prints one line per check (`<glyph> <label>: <detail>`, plus
a trailing ` — fix: <fix>` when the check carries one), in that order, followed
by a short **ordered** list of what to fix first: every `fail` check's fix (in
check order), then every `warn` check's fix that has one (in check order). A
check with no `fix` (typically a `pass`) contributes nothing to that list.

`renderDoctorJson` emits `{ "ok": <no fail checks>, "checks": [...], "fixes":
[...] }` with the same field names and ordering, for a wrapper or the board to
render.

`cmdDoctor` prints `renderDoctorJson` when `--json` is passed, else
`renderDoctorText`, and exits `0` when no check is `fail`, `1` otherwise —
usable as a CI gate. `--quick` and `--json` compose freely with each other and
with the existing `-c/--config` and `-C/--repo` flags.

## Unaffected

- `ghostrail.toml` parsing, secrets-file precedence, the Claude profile
  compose/write path, and the run store's on-disk format are all read by
  `doctor`, none of them changed by it.
- The skill's own `## doctor` section in `skill/ghostrail/SKILL.md` is rewritten
  to delegate to `ghostrail doctor` rather than re-describing the checks, so the
  two cannot drift; the checks themselves are not duplicated in the skill text.
- No existing command's exit code, output, or flags change.
- `doctor` never writes anything — no file, no config, no profile. It is
  read-only and side-effect-free by construction (the probes it runs are reads:
  a `claude -p` call and a Linear query are the two exceptions that cost
  anything, and neither mutates ghostrail's own state).
