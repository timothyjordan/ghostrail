# `ghostrail learn` Self-Improvement Stage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement the MVP `ghostrail learn` self-improvement stage (`TJ-1403`, `TJ-1404`, `TJ-1405`) so Ghostrail generalizes `research`'s `scripts/improve.sh` across content and code factories with target path confinement, gate enforcement, GitHub-backed idempotency, and privileged-block flagging.

**Architecture:** Add an optional `[learn]` config block, structured git trailers on `run`/`respond`/`learn` commits, a modular `src/learn/` engine (git diff classification, candidate discovery/grouping, comment gathering, content-hash idempotency, privileged-block detection, and workspace/PR orchestration), and wire `ghostrail learn` into the CLI, `watch` schedule, `doctor`, and telemetry.

**Tech Stack:** TypeScript, Node.js 22, Vitest, Biome, Playwright (existing E2E suite), `gh` CLI via `GitHost`, `smol-toml`.

**Spec:** `specs/learn-stage.spec.md`

## Global Constraints

- Follow plain, direct English in code comments, PR bodies, help text, and docs; never use em dashes or spaced hyphens as sentence punctuation.
- Do not install new third-party dependencies.
- Preserve backwards compatibility for all configs without `[learn]` and all existing `Draft:` / `improve/*` history in `timothyjordan/research` and `timothyjordan/tjwrite`.
- Never allow `learn` to edit `base_branch` directly, edit paths outside `[learn].targets`, bypass `[gate]` when enabled, or auto-merge PRs.
- All pre-commit checks (`pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, `pnpm test:e2e`) must pass before pushing.

## Review Focus

1. **Squash-merged or non-baseline files on `main`:** Files touched in the lookback window that have no `Ghostrail-Pass: run` or `Draft:` baseline commit must be skipped cleanly without throwing or opening empty PRs.
2. **Intervening automated commits (`Lint fix:`, `roborev`, `Feedback-Source: automated`):** When an automated commit sits between the AI baseline and a later human edit, `buildEligibleDiff` must exclude the automated patch rather than leaking it into the diff.
3. **Target path confinement and agent-made commits:** If the learn agent edits a file outside `[learn].targets` or runs `git commit` directly, `assertStagedPathsAllowed` anchored to `preAgentHead` must refuse to commit and fail closed.
4. **Privileged-block detection fail-closed:** If a learn PR edits `ghostrail.toml` inside `[gate]`, `[guardrails]`, `[backend]`, or `[output]`, or edits `.github/workflows/**`, or produces invalid TOML in `ghostrail.toml`, `detectPrivilegedChanges` must flag it loudly in the PR body.
5. **No `respond` bot-loop on learn PRs:** Learn PRs must use the distinct `ghostrail-learn` label (not `ghostrail`), embed `<!-- ghostrail -->` and `<!-- ghostrail-learn-inputs-sha: <key> -->`, and skip re-running when an open, closed, or merged PR (or `Inputs-SHA:` trailer on `origin/<base>`) already matches the key.

---

## File Map

- Create: `src/learn/diff.ts` (baseline lookup, commit eligibility classification, clean/filtered Myers diff builder)
- Create: `src/learn/discover.ts` (lookback file scan, include/exclude/target filtering, identifier extraction, candidate grouping)
- Create: `src/learn/comments.ts` (best-effort tracker + merged PR human comment gathering and bot/marker filtering)
- Create: `src/learn/idempotency.ts` (SHA-256 inputs key, PR body marker & git trailer `alreadyHandled` check)
- Create: `src/learn/privileged.ts` (TOML section diffing for `[gate]`/`[guardrails]`/`[backend]`/`[output]` and `.github/workflows/**` flagging)
- Create: `src/learn/learn.ts` (`learnTick` orchestration, workspace provisioning, context staging, agent run, path guard, gate, commit/push/PR, event emission)
- Create: `src/learn/index.ts` (public barrel export)
- Create: `templates/content/prompts/learn.md` (starter learn prompt template)
- Modify: `src/config/schema.ts`, `src/config/load.ts` (`LearnConfig` + `validateLearn`)
- Modify: `src/agent/preamble.ts` (add `"learn"` to `PassKind`)
- Modify: `src/publish/githost.ts`, `src/publish/gh.ts` (`BranchPrSummary.body`/`url`, `GitHost.editPrBody`)
- Modify: `src/publish/github-publisher.ts`, `src/respond/respond.ts`, `src/respond/shared.ts` (structured git commit trailers)
- Modify: `src/loop/schedule.ts` (add `"learn"` to `PASS_ORDER`, `PassIntervals`, `PassLastRun`, `duePasses`)
- Modify: `src/factory/build.ts` (`buildLearnDeps`)
- Modify: `src/cli.ts`, `src/cli/commands.ts`, `src/commands/help.ts` (`cmdLearn`, `watch` integration, help page)
- Modify: `src/doctor/run.ts`, `src/doctor/checks.ts`, `src/telemetry/schema.ts` (`prompt:learn.prompt` check, `"learn"` telemetry allowlist)
- Modify: `docs/config.md`, `docs/ticks.md`, `ghostrail.example.toml` (documentation updates)
- Tests: `test/learn/config.test.ts`, `test/learn/diff.test.ts`, `test/learn/discover.test.ts`, `test/learn/privileged.test.ts`, `test/learn/idempotency.test.ts`, `test/learn/learn.test.ts`, `test/learn/cli-watch.test.ts`

---

### Task 1: Config schema and validation for `[learn]`

**Files:**
- Modify: `src/config/schema.ts`
- Modify: `src/config/load.ts`
- Test: `test/learn/config.test.ts`

**Interfaces:**
- Produces: `LearnConfig`, `DEFAULT_LEARN_EVERY_MS`, `DEFAULT_LEARN_LOOKBACK_DAYS`, `DEFAULT_LEARN_BRANCH_PREFIX`, `DEFAULT_LEARN_MAX_ITEMS`, `GhostrailConfig.learn?: LearnConfig`

- [ ] **Step 1: Write failing tests in `test/learn/config.test.ts`**
  Cover:
  - Config without `[learn]` parses with `config.learn === undefined`.
  - Minimal valid `[learn]` (`prompt`, `targets`) populates defaults (`lookbackDays: 90`, `everyMs: 30 * 60 * 1000`, `branchPrefix: "learn"`, `maxItemsPerRun: 5`, `runGate: true`).
  - `every = "off"` leaves `everyMs` undefined.
  - Validation errors for non-table `[learn]`, missing/unsafe `prompt`, missing/empty/invalid `targets`, invalid `include_paths`/`exclude_paths`, non-positive `lookback_days`/`max_items_per_run`, unsafe `branch_prefix` (for example `"../bad"`, `"-flag"`, `"a b"`).
- [ ] **Step 2: Run test to verify it fails**
  Run: `pnpm vitest run test/learn/config.test.ts`
- [ ] **Step 3: Implement `LearnConfig` and `validateLearn`**
  Add `LearnConfig` and constants in `src/config/schema.ts`; implement `validateLearn` in `src/config/load.ts` reusing `isSafeRelativePromptPath`, path-pattern validation, `validateEvery`, and branch-prefix validation.
- [ ] **Step 4: Run tests and typecheck**
  Run: `pnpm vitest run test/learn/config.test.ts && pnpm typecheck`
- [ ] **Step 5: Commit**
  Message: `feat(config): add [learn] configuration section and validator (TJ-1403)`

---

### Task 2: Structured commit trailers and `GitHost` extensions

**Files:**
- Modify: `src/publish/github-publisher.ts`
- Modify: `src/respond/shared.ts`
- Modify: `src/respond/respond.ts`
- Modify: `src/publish/githost.ts`
- Modify: `src/publish/gh.ts`
- Modify: `src/agent/preamble.ts`
- Test: `test/learn/trailers-and-host.test.ts`

**Interfaces:**
- Produces:
  - `GitHubPublisher` commits include `Ghostrail-Pass: run` and `Ghostrail-Item: <id>` trailers.
  - `commitAndPush` accepts optional `trailers?: readonly string[]` appended as a second `-m` paragraph.
  - `respond.ts` passes `["Ghostrail-Pass: respond", "Feedback-Source: human-comment"]` for human feedback and `["Ghostrail-Pass: respond", "Feedback-Source: automated"]` for green-gate CI/review fixes.
  - `BranchPrSummary` gains optional `body?: string` and `url?: string`; `GhHost.listPrsByBranch` requests `body,url` in `--json`.
  - `GitHost.editPrBody?(prNumber: number, body: string): Promise<void>` implemented in `GhHost` via `gh pr edit <num> --body-file -` (or `--body`).
  - `PassKind` includes `"learn"`.

- [ ] **Step 1: Write failing tests in `test/learn/trailers-and-host.test.ts`**
  Cover commit trailer emission in `GitHubPublisher` and `commitAndPush`, `GhHost.listPrsByBranch` parsing `body` and `url`, `GhHost.editPrBody`, and `buildUnattendedPreamble({ passKind: "learn", ... })` preserving the no-git rule.
- [ ] **Step 2: Run test to verify it fails**
  Run: `pnpm vitest run test/learn/trailers-and-host.test.ts`
- [ ] **Step 3: Implement trailers, `GitHost` methods, and `"learn"` `PassKind`**
  Update `github-publisher.ts`, `respond/shared.ts`, `respond/respond.ts`, `publish/githost.ts`, `publish/gh.ts`, and `agent/preamble.ts`.
- [ ] **Step 4: Run targeted and existing publish/respond tests**
  Run: `pnpm vitest run test/learn/trailers-and-host.test.ts test/publish test/respond`
- [ ] **Step 5: Commit**
  Message: `feat(publish): emit commit trailers and add PR body lookup/edit on GitHost (TJ-1403, TJ-1404)`

---

### Task 3: Git baseline resolution, commit eligibility, and diff extraction

**Files:**
- Create: `src/learn/diff.ts`
- Test: `test/learn/diff.test.ts`

**Interfaces:**
- Produces:
  - `CommitMeta { sha: string; subject: string; body: string }`
  - `EligibleDiffResult { baselineSha: string; latestSha: string; mode: "clean" | "filtered"; diff: string; baselineSubject: string; baselineBody: string }`
  - `isEligibleHumanCommit(meta: CommitMeta): boolean`
  - `findBaselineCommit(repoPath: string, ref: string, filePath: string): Promise<CommitMeta | undefined>`
  - `buildEligibleDiff(repoPath: string, ref: string, filePath: string): Promise<EligibleDiffResult | undefined>`

- [ ] **Step 1: Write failing tests in `test/learn/diff.test.ts`**
  Create real temp git repos in tests (matching existing git test helpers) covering:
  - `Ghostrail-Pass: run` baseline + human hand-edit -> `mode: "clean"`, diff matches human edit.
  - Legacy `Draft:` baseline + `Feedback-Source: human-comment` revision -> eligible.
  - Intervening `Lint fix:`, `roborev`, `Feedback-Source: automated`, or untagged `Revise report from feedback` commits between baseline and human edit -> `mode: "filtered"`, automated patch excluded from diff (Review Focus #2).
  - Trailing automated commit after human edit -> `latestSha` stops at the human edit, automated commit excluded.
  - Only `Draft:` or `Ghostrail-Pass: run` commit with no human edits -> returns `undefined`.
  - File with no baseline commit (human-authored or squash-merged) -> returns `undefined` (Review Focus #1).
- [ ] **Step 2: Run test to verify it fails**
  Run: `pnpm vitest run test/learn/diff.test.ts`
- [ ] **Step 3: Implement `src/learn/diff.ts`**
  Use `spawnCollect` with `git -C <repoPath> -c core.hooksPath=/dev/null` and `--` pathspec terminators everywhere.
- [ ] **Step 4: Run tests**
  Run: `pnpm vitest run test/learn/diff.test.ts`
- [ ] **Step 5: Commit**
  Message: `feat(learn): add git baseline resolution and eligible diff extraction (TJ-1403)`

---

### Task 4: Candidate discovery, grouping, comments, and GitHub-backed idempotency

**Files:**
- Create: `src/learn/discover.ts`
- Create: `src/learn/comments.ts`
- Create: `src/learn/idempotency.ts`
- Test: `test/learn/discover.test.ts`
- Test: `test/learn/idempotency.test.ts`

**Interfaces:**
- Produces:
  - `LearnFileDiff { path: string; baselineSha: string; latestSha: string; baselineBlob: string; mode: "clean" | "filtered"; diff: string }`
  - `LearnCandidate { identifier: string; branch: string; files: LearnFileDiff[]; mergePrNumber?: number }`
  - `extractItemIdentifier(baseline: CommitMeta, filePath: string): string`
  - `discoverLearnCandidates(options: DiscoverOptions): Promise<LearnCandidate[]>`
  - `gatherHumanComments(options: GatherCommentsOptions): Promise<string[]>`
  - `computeInputsKey(candidate: LearnCandidate, comments: readonly string[]): string`
  - `isAlreadyHandled(options: AlreadyHandledOptions): Promise<boolean>`
  - `LEARN_INPUTS_MARKER_PREFIX = "ghostrail-learn-inputs-sha"`

- [ ] **Step 1: Write failing tests in `test/learn/discover.test.ts` and `test/learn/idempotency.test.ts`**
  Cover:
  - Filtering by `include_paths`, `exclude_paths`, and automatic exclusion of `targets` paths.
  - Deleted files skipped.
  - Identifier extraction priority: `Ghostrail-Item` trailer -> `(<id>)` in subject -> basename `([A-Za-z]+-[0-9]+)` -> slug fallback.
  - Multi-file commits sharing `Ghostrail-Item: TJ-42` grouped into one `LearnCandidate` sorted by path.
  - `--once` substring filter matches identifier or file path.
  - Comment gathering filters out `<!-- ghostrail -->`, `<!-- research-bot -->`, `<!-- roborev-pr-comment -->`, `## roborev`, `*[bot]`, and `ignoreAuthors`; survives tracker/PR read errors without throwing.
  - Idempotency key changes when baseline, diff, or comments change; `isAlreadyHandled` detects `ghostrail-learn-inputs-sha:`, legacy `improve-inputs-sha:`, and `Inputs-SHA:` in git log (Review Focus #5).
- [ ] **Step 2: Run tests to verify they fail**
  Run: `pnpm vitest run test/learn/discover.test.ts test/learn/idempotency.test.ts`
- [ ] **Step 3: Implement `discover.ts`, `comments.ts`, and `idempotency.ts`**
  Reuse `matchesAnyGlob` (export from `src/publish/path-guard.ts` if not already exported) and `resolveIgnoredAuthors` from `src/respond/authors.ts`.
- [ ] **Step 4: Run tests**
  Run: `pnpm vitest run test/learn/discover.test.ts test/learn/idempotency.test.ts`
- [ ] **Step 5: Commit**
  Message: `feat(learn): add candidate discovery, comment gathering, and content-hash idempotency (TJ-1403, TJ-1404)`

---

### Task 5: Privileged-block detection (`TJ-1405`)

**Files:**
- Create: `src/learn/privileged.ts`
- Test: `test/learn/privileged.test.ts`

**Interfaces:**
- Produces:
  - `PRIVILEGED_CONFIG_SECTIONS = ["gate", "guardrails", "backend", "output"] as const`
  - `detectPrivilegedChanges(options: { changedPaths: readonly string[]; readBaseFile: (p: string) => Promise<string | undefined>; readStagedFile: (p: string) => Promise<string | undefined> }): Promise<string[]>`
  - `formatPrivilegedWarningBanner(flagged: readonly string[]): string`

- [ ] **Step 1: Write failing tests in `test/learn/privileged.test.ts`**
  Cover:
  - Editing `reference/research-rules.md` or `prompts/resolve.md` -> `[]` (not privileged).
  - Editing `ghostrail.toml` inside `[agent]` or `[learn]` only -> `[]`.
  - Editing `ghostrail.toml` inside `[gate]`, `[guardrails]`, `[backend]`, or `[output]` -> flags exact section(s), e.g. `ghostrail.toml ([gate])`.
  - Malformed TOML in staged `ghostrail.toml` -> fails closed and flags `ghostrail.toml (unparseable config)` (Review Focus #4).
  - Editing `.github/workflows/ci.yml` -> flags `.github/workflows/ci.yml (CI workflow)`.
- [ ] **Step 2: Run test to verify it fails**
  Run: `pnpm vitest run test/learn/privileged.test.ts`
- [ ] **Step 3: Implement `src/learn/privileged.ts`**
  Compare parsed `smol-toml` tables for each privileged section using canonical deep equality, plus glob match on `.github/workflows/**`.
- [ ] **Step 4: Run tests**
  Run: `pnpm vitest run test/learn/privileged.test.ts`
- [ ] **Step 5: Commit**
  Message: `feat(learn): add privileged-block change detector and PR warning banner (TJ-1405)`

---

### Task 6: `learnTick` orchestrator (`src/learn/learn.ts`)

**Files:**
- Create: `src/learn/learn.ts`
- Create: `src/learn/index.ts`
- Create: `templates/content/prompts/learn.md`
- Test: `test/learn/learn.test.ts`

**Interfaces:**
- Produces:
  - `LearnDeps`, `LearnRunConfig`, `LearnItemState = "learned" | "noop" | "blocked" | "failed" | "skipped"`
  - `LearnItemResult`, `LearnTickResult`
  - `learnTick(deps: LearnDeps, config: LearnRunConfig, options?: LearnTickOptions): Promise<LearnTickResult>`
  - `LEARN_CONTEXT_PATH = ".ghostrail/learn-context.md"`
  - `LEARN_NOTES_PATH = ".ghostrail/learn-notes.md"`
  - `LEARN_PR_LABEL = "ghostrail-learn"`

- [ ] **Step 1: Write failing tests in `test/learn/learn.test.ts`**
  Cover:
  - Happy path: provisions isolated workspace from `origin/main`, stages `.ghostrail/learn-context.md`, invokes agent with `passKind: "learn"`, validates `targets` via `assertStagedPathsAllowed`, runs `[gate]` when configured, commits with `Ghostrail-Pass: learn` + `Inputs-SHA:` trailers, pushes branch, opens PR with `ghostrail-learn` label and `<!-- ghostrail-learn-inputs-sha: ... -->`, emits `claimed`/`provisioned`/`agent_finished`/`gate_step`/`pr_opened`/`outcome("learned")`.
  - Refreshing an existing open `learn/<id>` PR when edits change: pushes `--force-with-lease` and calls `host.editPrBody` instead of creating a duplicate PR.
  - `--dry-run`: returns candidate summary with zero `backend.provision`, `agent.run`, or `host.openPr` calls.
  - Target confinement violation (agent edits file outside `learn.targets` or runs `git commit` directly): fails closed, does not push or open PR, records `"failed"` (Review Focus #3).
  - Gate failure: records `"failed"`, does not push or open PR.
  - Privileged-block edit (agent modifies `[gate]` in `ghostrail.toml` when allowed in `targets`): PR body starts with `> [!WARNING]` and `result.privilegedChanges` lists it (Review Focus #4).
  - Agent returns `noop` or leaves empty diff: tears down cleanly, records `"noop"`, opens no PR.
  - Lock contention: returns `{ skipped: true, reason: "locked", items: [] }`.
  - Respects `maxItemsPerRun` cap.
- [ ] **Step 2: Run test to verify it fails**
  Run: `pnpm vitest run test/learn/learn.test.ts`
- [ ] **Step 3: Implement `src/learn/learn.ts`, `src/learn/index.ts`, and `templates/content/prompts/learn.md`**
- [ ] **Step 4: Run tests**
  Run: `pnpm vitest run test/learn/learn.test.ts`
- [ ] **Step 5: Commit**
  Message: `feat(learn): implement learnTick self-improvement pass engine (TJ-1403, TJ-1404, TJ-1405)`

---

### Task 7: Wire `ghostrail learn` into factory build, CLI, `watch`, `doctor`, telemetry, and docs

**Files:**
- Modify: `src/loop/schedule.ts`
- Modify: `src/factory/build.ts`
- Modify: `src/cli.ts`
- Modify: `src/cli/commands.ts`
- Modify: `src/commands/help.ts`
- Modify: `src/doctor/run.ts`, `src/doctor/checks.ts`
- Modify: `src/telemetry/schema.ts`
- Modify: `docs/config.md`, `docs/ticks.md`, `ghostrail.example.toml`
- Test: `test/learn/cli-watch.test.ts`

**Interfaces:**
- Produces:
  - `PASS_ORDER = ["fix", "respond", "triage", "learn", "release"] as const`
  - `buildLearnDeps(config: GhostrailConfig, ctx: BuildContext): LearnDeps`
  - `cmdLearn(argv, streams, env, cwd, telemetry): Promise<number>`
  - `ghostrail learn [--dry-run] [--once <filter>]`
  - `doctor` prompt check `prompt:learn.prompt`

- [ ] **Step 1: Write failing tests in `test/learn/cli-watch.test.ts`**
  Cover:
  - `duePasses` includes `"learn"` when `intervals.learn` is set and due, omits when undefined, respects `lastRunAt.learn`.
  - `ghostrail learn` without `[learn]` exits 1 with `"no [learn] section in the config; add one to use \`ghostrail learn\`"`.
  - `ghostrail learn --help` prints help and exits 0.
  - `ghostrail learn --dry-run` works end-to-end against a temp repo without requiring agent invocation.
  - `doctor` validates `[learn].prompt` when `[learn]` is configured and reports missing prompt file.
  - `sanitizeCommand("learn")` returns `"learn"`.
- [ ] **Step 2: Run test to verify it fails**
  Run: `pnpm vitest run test/learn/cli-watch.test.ts`
- [ ] **Step 3: Implement wiring across `schedule.ts`, `build.ts`, `cli.ts`, `commands.ts`, `help.ts`, `doctor`, `telemetry`, and docs**
- [ ] **Step 4: Run full verification suite**
  Run: `pnpm lint && pnpm typecheck && pnpm test:unit && pnpm test:e2e`
- [ ] **Step 5: Commit**
  Message: `feat(cli): wire ghostrail learn into CLI, watch schedule, doctor, and docs (TJ-1403, TJ-1404, TJ-1405)`
