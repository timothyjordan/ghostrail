# Spec: `[output].signoff` for DCO-enforced repositories

Source of intent: TJ-2311. Written before implementation.

## Problem

Ghostrail commits agent changes in `run`, `respond`, conflict resolution, and `learn` without `-s` (`--signoff`), and merges base branches cleanly with `git merge --no-edit` without `--signoff`. Repositories that enforce Developer Certificate of Origin (DCO) sign-off in CI (requiring a `Signed-off-by: Name <email>` trailer on every commit) reject every Ghostrail PR. When green-gate `respond` is active, Ghostrail repeatedly spawns the agent to fix the failing DCO check, which cannot succeed because the unattended agent does not rewrite git history.

## Approaches considered

1. **Pass git's native signoff flags (`-s` on `git commit`, `--signoff` on `git merge`) controlled by `[output].signoff` (selected):** Delegates `Signed-off-by` generation to git using the workspace's configured `user.name` and `user.email`, covers every Ghostrail-managed commit path (`run`, `respond`, `merge`, `learn`), and keeps default behavior unchanged (`false`).
2. **Manually append a `Signed-off-by:` trailer string:** Rejected because it duplicates git's identity resolution (`user.name`/`user.email`, `GIT_COMMITTER_*`) and risks diverging from native git behavior.
3. **Apply `-s` only in `GitHubPublisher` and `commitAndPush`:** Rejected because `ghostrail learn` PRs and clean merge commits in `respond/merge.ts` would still fail DCO checks on the same repositories.

## Configuration surface

Add an optional boolean key `signoff` to `[output]`:

- TOML key: `[output].signoff` (boolean, default `false`).
- TypeScript interface (`src/config/schema.ts`): `OutputConfig.signoff?: boolean` (always populated by `validateOutput` as `boolean`, defaulting to `false`, while remaining optional on the interface for backward compatibility with hand-constructed test fixtures).
- Validation (`src/config/load.ts`):
  - Omitted `[output]` table or omitted `signoff` key yields `output.signoff === false`.
  - `signoff = true` yields `output.signoff === true`; `signoff = false` yields `output.signoff === false`.
  - Non-boolean values (e.g. `"yes"`, `1`) fail validation with an error at path `output.signoff`.
  - Allowed in repo-committed `ghostrail.toml`, global config, and deployment overrides (not stripped by `stripUntrustedRepoKeys`), since DCO enforcement is a repository property.
- Effective config display (`src/config/deployment.ts`): `formatEffectiveConfig` prints `output.signoff` with its resolved value and provenance layer alongside the other `[output]` keys.
- Documentation (`docs/config.md`): document `signoff` in the `[output]` table (type `boolean`, values `true | false`, default `false`, required `no`) and explain that enabling it adds a `Signed-off-by` trailer to Ghostrail commits for DCO-enforced repositories.

## Runtime commit behavior

When `output.signoff` is `true`, every Ghostrail-managed git commit and clean merge commit includes git's sign-off flag; when `output.signoff` is `false` (default) or omitted, the flag is omitted:

1. **`GitHubPublisher.openPullRequest` (`src/publish/github-publisher.ts`):**
   - `PublisherOptions.signoff?: boolean` (defaults to `false`).
   - When `true`, passes `-s` to `git commit` alongside the existing `-m <subject>` and `-m <trailers>` flags so git appends `Signed-off-by:` inside the commit's trailer block.
   - When `false`, does not pass `-s` or `--signoff`.
2. **`commitAndPush` (`src/respond/shared.ts`) and `respond` (`src/respond/respond.ts`, `src/respond/merge.ts`):**
   - `CommitOptions = { signoff?: boolean }` optional parameter on `commitAndPush` (defaulting to `{ signoff: false }`).
   - `RespondConfig.signoff?: boolean` (defaults to `false`).
   - When `options?.signoff === true`, `commitAndPush` passes `-s` to `git commit`. When `false` or omitted, `-s` is not passed.
   - All three callers pass `{ signoff: config.signoff === true }`: green-gate CI/review fix commits in `respond.ts`, human-feedback / queued-CI commits in `respond.ts`, and conflict-resolution commits in `merge.ts`.
3. **Clean merge commits (`src/respond/merge.ts`):**
   - `mergeBaseIntoBranch` accepts `signoff = false`.
   - When `signoff` is `true`, passes `--signoff` (never `-s`, which means `--strategy` in `git merge`) to `git merge origin/<baseBranch> --no-edit`.
   - When `false`, does not pass `--signoff`.
4. **`ghostrail learn` (`src/learn/learn.ts`):**
   - `LearnRunConfig.signoff?: boolean` (defaults to `false`).
   - When `config.signoff === true`, passes `-s` to `git commit` alongside `-m <commitTitle>` and `-m <commitTrailers>`.
   - When `false` or omitted, does not pass `-s`.
5. **Factory dependency wiring (`src/factory/build.ts`):**
   - `buildLoopDeps` forwards `signoff: config.output.signoff ?? false` to `GitHubPublisher`.
   - `buildRespondDeps` forwards `signoff: config.output.signoff ?? false` in `RespondConfig`.
   - `buildLearnDeps` forwards `signoff: config.output.signoff ?? false` in `LearnRunConfig`.

## Non-goals and unaffected behavior

- No custom sign-off author override option; git resolves `user.name` and `user.email` from the workspace (already configured by `ContainerBackend` and host worktrees).
- Existing `Ghostrail-Pass`, `Ghostrail-Item`, `Feedback-Source`, and `Inputs-SHA` trailers remain unchanged.
- `git -c core.hooksPath=/dev/null` remains unchanged.
- `release` passes execute user-authored git commands inside the agent and are unchanged.
