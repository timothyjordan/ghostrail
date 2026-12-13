# Implementation Plan: Host `gh` and `git` auth in `doctor` and `secrets-setup` (TJ-2319)

Spec: `specs/github-cli-host-auth.spec.md`
Linear issue: TJ-2319

## Task 1: Update `checkGithubCredential`, `checkGithubProbe`, and `runDoctor`

1. Update `checkGithubCredential` in `src/doctor/checks.ts`:
   - Export `GithubCredentialOptions` (`required`, `hostGhAuth`, `backendKind`, `quick`).
   - Keep blank-token checks as `fail` and set-token checks as `pass`.
   - When neither env var is set:
     - `hostGhAuth === true` and `backendKind === "container"` -> `warn` noting container HTTPS pushes and release passes need `GH_TOKEN`.
     - `hostGhAuth === true` otherwise -> `pass` (`using host \`gh\` login (no GH_TOKEN or GITHUB_TOKEN set)`).
     - `quick === true` -> `warn` noting `gh auth status` was skipped under `--quick`.
     - Otherwise -> `fail` if `required`, `warn` if not, recommending `gh auth login` (for `local-worktree`) or `ghostrail secrets-setup --write`.
2. Update `checkGithubProbe` unauthorized detail/fix in `src/doctor/checks.ts` to mention both `gh auth login` and `GH_TOKEN` / `GITHUB_TOKEN`.
3. Update `runDoctor` in `src/doctor/run.ts`:
   - Call `vcsProbeFn` before `respond:ignore-authors`, `credential:github`, and `probe:github-auth` while keeping the output order of `checks` unchanged.
   - Use `githubAuthUsable = !githubTokenBlank && (githubTokenSet || vcsFacts.githubAuthAvailable)` to gate `prAuthorsFn` and `githubProbeFn`.
   - Handle `--quick` before `not-run` when no token var is blank so `doctor --quick` reports `skipped (--quick)` rather than falsely claiming no auth is usable when `gh auth status` was skipped.
   - Pass `{ required: isGitHubIssues, hostGhAuth: vcsFacts.githubAuthAvailable, backendKind, quick: options.quick }` to `checkGithubCredential`.
4. Update and add unit tests in `test/doctor/checks.test.ts` and `test/doctor/run.test.ts` covering:
   - `local-worktree` with `gh auth login` (`hostGhAuth: true`) and no `GH_TOKEN`: `credential:github` passes, `probe:github-auth` runs and passes, and `probePrCommentAuthors` runs.
   - `container` with `hostGhAuth: true` and no `GH_TOKEN`: `credential:github` warns about container HTTPS pushes / release passes.
   - Neither `GH_TOKEN` nor `gh auth login` (`githubAuthAvailable: false`): `credential:github` fails for `github-issues` (warns for `linear`) and `probe:github-auth` reports `not-run`.
   - Blank `GH_TOKEN="  "` even when `hostGhAuth: true`: `credential:github` fails and `probe:github-auth` does not run.
   - `--quick` with no `GH_TOKEN`: `credential:github` warns (not fails) and `probe:github-auth` reports `skipped (--quick)`.
5. Run `pnpm typecheck && pnpm exec vitest run test/doctor/` and commit atomically.

## Task 2: Update `secrets-setup` copy, docs, and existing specs

1. Update `HEADER` and `DESCRIPTIONS.GH_TOKEN` in `src/secrets/setup.ts` to note that `GH_TOKEN` is optional on `local-worktree` when signed in with `gh auth login` and `git`.
2. Update `README.md`, `docs/setup.md`, `skill/ghostrail/SKILL.md`, `specs/github-issues-parity.spec.md`, and `specs/doctor-command.spec.md` to reflect host `gh` + `git` auth on `local-worktree` vs `GH_TOKEN` for containers/bots/headless hosts.
3. Run `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test:unit`, and `pnpm test:e2e` and confirm all checks pass.
4. Commit atomically, push `fix/github-cli-host-auth`, open PR referencing `TJ-2319`, move `TJ-2319` to `In Review`, and monitor CI and roborev until green.
