# Spec: Host `gh` and `git` authentication in `doctor` and `secrets-setup` (TJ-2319)

Source of intent: TJ-2319. Written before the implementation. Defines the black-box contract for recognizing an existing host `gh auth login` session in `ghostrail doctor`, `ghostrail secrets-setup`, and docs so operators on `local-worktree` do not need to create or store a redundant `GH_TOKEN` / `GITHUB_TOKEN`.

## Problem

On the default `local-worktree` backend, Ghostrail runtime commands (`run`, `watch`, `respond`, `triage`, `publish`, and the `github-issues` source) already work without `GH_TOKEN` or `GITHUB_TOKEN` when the user is signed into `gh` (`gh auth login`) and `git` (SSH or a credential helper such as `gh auth setup-git`):

- `repoGhRunner` spawns `gh` inheriting the user's environment, so `gh` uses its logged-in session automatically.
- `LocalWorktreeBackend` and `ensureManagedCheckout` only inject a token helper when `GH_TOKEN` or `GITHUB_TOKEN` is set, preserving SSH and global git credential helpers otherwise.

However, `ghostrail doctor` and `secrets-setup` still treat `GH_TOKEN` / `GITHUB_TOKEN` as required:

1. `checkGithubCredential` ignores `gh auth status`, failing `credential:github` on `github-issues` sources and warning on `linear` sources even when `probeVcs` confirms `gh auth status` succeeded.
2. `runDoctor` refuses to run `probe:github-auth` and `probePrCommentAuthors` when neither `GH_TOKEN` nor `GITHUB_TOKEN` is set, even when host `gh` auth is available.
3. `secrets-setup` descriptions, `SKILL.md`, `README.md`, and `docs/setup.md` describe `GH_TOKEN` as required without explaining when `gh auth login` + `git` is sufficient.

## Contracts

### 1. `checkGithubCredential` (`src/doctor/checks.ts`)

Signature:

```ts
export interface GithubCredentialOptions {
  /** True when GitHub is the active issue tracker (`[source].kind = "github-issues"`). */
  required?: boolean;
  /** True when host `gh auth status` succeeded (from `probeVcs`). */
  hostGhAuth?: boolean;
  /** Active backend kind, used to warn when `container` runs lack `GH_TOKEN`. */
  backendKind?: BackendKind;
  /** True under `--quick`, when `gh auth status` was skipped. */
  quick?: boolean;
}

export function checkGithubCredential(
  ghToken: string | undefined,
  githubToken: string | undefined,
  options?: GithubCredentialOptions,
): DoctorCheck;
```

Behavior:

1. **Blank env var:** If `GH_TOKEN` or `GITHUB_TOKEN` is set to whitespace only (`classifyCredential(...) === "blank"`), return `fail` (`GH_TOKEN is set but empty` / `GITHUB_TOKEN is set but empty`), regardless of `hostGhAuth` or `quick`. An empty token variable breaks `gh`.
2. **Active env var:** If `GH_TOKEN` or `GITHUB_TOKEN` is set to a non-empty value, return `pass` (`using GH_TOKEN` / `using GITHUB_TOKEN`).
3. **No env var set, `hostGhAuth === true`:**
   - When `backendKind === "container"`: return `warn` explaining that `gh` host login works on the host, but container HTTPS pushes and release passes need `GH_TOKEN` (`using host \`gh\` login (no GH_TOKEN or GITHUB_TOKEN set); container HTTPS pushes and release passes need GH_TOKEN`), with fix `run \`ghostrail secrets-setup --write\` to set GH_TOKEN, or switch to local-worktree to use your host \`gh\` and \`git\` logins`.
   - Otherwise (`local-worktree` or omitted): return `pass` with detail `using host \`gh\` login (no GH_TOKEN or GITHUB_TOKEN set)`.
4. **No env var set, `hostGhAuth` not true, and `quick === true`:**
   - Return `warn` with detail `no GH_TOKEN or GITHUB_TOKEN set; skipped \`gh auth status\` (--quick)` and fix `run \`ghostrail doctor\` without --quick to verify your \`gh\` login, or run \`ghostrail secrets-setup --write\` to set GH_TOKEN`.
5. **No env var set, `hostGhAuth` not true, and not `quick`:**
   - When `required === true`: return `fail` with detail `neither GH_TOKEN nor GITHUB_TOKEN is set, and \`gh\` is not authenticated; required for github-issues source` and fix `run \`gh auth login\` (for local-worktree) or \`ghostrail secrets-setup --write\` to set GH_TOKEN`.
   - Otherwise: return `warn` with detail `neither GH_TOKEN nor GITHUB_TOKEN is set, and \`gh\` is not authenticated; publishing a PR will fail` and fix `run \`gh auth login\` (for local-worktree) or \`ghostrail secrets-setup --write\` to set GH_TOKEN`.

### 2. `checkGithubProbe` (`src/doctor/checks.ts`)

- When `result.kind === "unauthorized"`, detail is `GitHub authentication was rejected (unauthorized)` and fix mentions both `gh auth login` and refreshing `GH_TOKEN` / `GITHUB_TOKEN` (`run \`gh auth login\` with repo scope, or refresh GH_TOKEN / GITHUB_TOKEN with repo / Issues read-write access`).

### 3. `runDoctor` orchestration (`src/doctor/run.ts`)

- Call `vcsProbeFn` before evaluating `respond:ignore-authors`, `credential:github`, and `probe:github-auth`, while preserving the exact documented output order of `report.checks`.
- Compute:
  - `githubTokenSet = classifyCredential(env.GH_TOKEN) === "set" || classifyCredential(env.GITHUB_TOKEN) === "set"`
  - `githubTokenBlank = classifyCredential(env.GH_TOKEN) === "blank" || classifyCredential(env.GITHUB_TOKEN) === "blank"`
  - `githubAuthUsable = !githubTokenBlank && (githubTokenSet || vcsFacts.githubAuthAvailable)`
- **`respond:ignore-authors`:** Run `prAuthorsFn` when `!options.quick && githubAuthUsable`.
- **`credential:github`:** Pass `{ required: isGitHubIssues, hostGhAuth: vcsFacts.githubAuthAvailable, backendKind, quick: options.quick }` to `checkGithubCredential`.
- **`probe:github-auth`** (when `isGitHubIssues && options.config.ok`):
  - If `options.quick`: return `{ kind: "skipped" }` (even when no env token is set, since `gh auth status` was skipped under `--quick`, unless a token var is explicitly blank).
  - Else if `!githubAuthUsable`: return `{ kind: "not-run", reason: githubTokenBlank ? "GH_TOKEN or GITHUB_TOKEN is set but empty" : "neither GH_TOKEN nor GITHUB_TOKEN is set and `gh` is not authenticated" }`.
  - Else: run `githubProbeFn` (which already runs `gh api` using `gh auth login` when no env token is set).

### 4. `secrets-setup` and documentation

- Update `DESCRIPTIONS.GH_TOKEN` and `HEADER` in `src/secrets/setup.ts` to note that `GH_TOKEN` is optional on `local-worktree` when already signed in with `gh auth login` and `git` (SSH or a credential helper), and needed for containers (HTTPS pushes / release passes), dedicated bot accounts, or headless services without keyring/SSH agent access. Keep `DESCRIPTIONS` single-line and keep all `HEADER` lines comments with no `KEY=` assignment syntax.
- Update `README.md`, `docs/setup.md`, `skill/ghostrail/SKILL.md`, `specs/github-issues-parity.spec.md`, and `specs/doctor-command.spec.md` to match.

## Non-goals

- Changing `container` backend push isolation (`preserveOperatorGitConfig` remains `false` for containers).
- Changing `LINEAR_API_KEY` requirements (Linear has no ambient host CLI login used by Ghostrail).
