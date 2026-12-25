# `[output].signoff` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an optional `[output].signoff` boolean config option (default `false`) that passes git's sign-off flag (`-s` for `git commit`, `--signoff` for `git merge`) across every Ghostrail-managed commit path so PRs pass DCO checks.

**Architecture:** Extend `OutputConfig` and `validateOutput` to parse `[output].signoff`, surface it in `formatEffectiveConfig` and `docs/config.md`, and thread a `signoff?: boolean` option from `src/factory/build.ts` into `GitHubPublisher`, `respond` (`commitAndPush` and `mergeBaseIntoBranch`), and `learn`.

**Tech Stack:** TypeScript, Vitest, pnpm (`pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, `pnpm test:e2e`).

**Spec:** `specs/output-signoff.spec.md`

## Global Constraints

- Default for `[output].signoff` is `false`; omitting `[output]` or `signoff` must leave git command arguments byte-for-byte unchanged.
- Never pass `-s` to `git merge` (`-s` means `--strategy` in `git merge`); always pass `--signoff` for `git merge` and `-s` for `git commit`.
- `OutputConfig.signoff` is optional on the TypeScript interface (`signoff?: boolean`) so existing test fixtures constructing `OutputConfig` literals continue to typecheck, while `validateOutput` always returns a concrete boolean (`false` by default).
- Plain, direct English in docs, comments, and commits; no em dashes or spaced hyphens as sentence punctuation.
- Do not strip `output.signoff` in `stripUntrustedRepoKeys`; repo-committed `ghostrail.toml` may set it.

## Review Focus

- `git merge` flag confusion: passing `-s` instead of `--signoff` to `git merge` would be parsed as `--strategy` and fail with an unknown merge strategy error (pinned in Task 2 merge test).
- Multi-`-m` trailer interaction: passing `-s` alongside `-m <title> -m <trailers>` must produce a valid `Signed-off-by:` trailer inside the commit trailer block in a real git repo (pinned in Task 2 publisher real-git test).
- Layer merging and provenance: setting `[output].signoff = true` in repo config or overriding it in deployment config must survive `resolveEffectiveConfig` without being stripped and appear in `formatEffectiveConfig` (pinned in Task 1 config/deployment test).
- Default preservation across all four paths: when `signoff` is omitted or `false`, none of `GitHubPublisher`, `commitAndPush`, `mergeBaseIntoBranch`, or `runLearn` may pass `-s` or `--signoff` (pinned in Tasks 2 and 3).
- Factory wiring completeness: `buildLoopDeps`, `buildRespondDeps`, and `buildLearnDeps` must each forward `config.output.signoff` rather than dropping it at the assembly boundary (pinned in Task 3 factory wiring tests).

---

### Task 1: Config schema, parsing, effective config display, and docs

**Files:**
- Modify: `src/config/schema.ts:245-266`
- Modify: `src/config/load.ts:644-701`
- Modify: `src/config/deployment.ts:435-458`
- Modify: `docs/config.md:141-162`
- Create: `test/config/output-signoff.test.ts`

**Interfaces:**
- Produces:
  - `OutputConfig.signoff?: boolean` in `src/config/schema.ts`
  - `parseConfig` / `validateConfigObject` returning `output.signoff: boolean` (default `false`) in `src/config/load.ts`
  - `formatEffectiveConfig` emitting `output.signoff = <true|false>  # <layer>` in `src/config/deployment.ts`

- [ ] **Step 1: Write the failing config and deployment tests in `test/config/output-signoff.test.ts`**

Cover:
1. Omitted `[output]` and omitted `signoff` default `output.signoff` to `false`.
2. `signoff = true` parses to `output.signoff === true`; `signoff = false` parses to `false`.
3. Non-boolean values (`"yes"`, `1`) fail validation with an error whose `path` is `"output.signoff"`.
4. `resolveEffectiveConfig` preserves repo-committed `[output].signoff = true` (no stripped-key warnings), allows deployment override to `false`, and `formatEffectiveConfig` prints `output.signoff = true  # repo` (and `output.signoff = false  # default` when unset).

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run test/config/output-signoff.test.ts`
Expected: FAIL (`output.signoff` is `undefined`, non-boolean accepted, missing from `formatEffectiveConfig`).

- [ ] **Step 3: Implement schema, loader, effective config output, and docs**

- In `src/config/schema.ts`, add `signoff?: boolean;` with JSDoc to `OutputConfig`.
- In `src/config/load.ts` (`validateOutput`), add `signoff: false` to `defaults` and `signoff: ctx.optionalBool(table, "signoff", "output", false)` to the returned object.
- In `src/config/deployment.ts` (`formatEffectiveConfig`), emit `lines.push(fmt("output.signoff", c.output.signoff ?? false));` in the `[output]` block.
- In `docs/config.md`, add `signoff` to the `[output]` table and add a short paragraph explaining DCO sign-off across Ghostrail commits (`run`, `respond`, merge, and `learn`).

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run test/config/output-signoff.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/config/schema.ts src/config/load.ts src/config/deployment.ts docs/config.md test/config/output-signoff.test.ts
git commit -m "feat(config): add [output].signoff option for DCO sign-off (TJ-2311)"
```

---

### Task 2: Publisher, respond, and merge sign-off support

**Files:**
- Modify: `src/publish/github-publisher.ts:7-106`
- Modify: `src/respond/shared.ts:77-100,137-265`
- Modify: `src/respond/respond.ts:46-60,962-976,1259-1272`
- Modify: `src/respond/merge.ts:83-126,272-285,333-345`
- Modify: `src/respond/index.ts:1-12`
- Create: `test/publish/output-signoff.test.ts`

**Interfaces:**
- Consumes: `OutputConfig.signoff` semantics from Task 1.
- Produces:
  - `PublisherOptions.signoff?: boolean` in `src/publish/github-publisher.ts`
  - `CommitOptions = { signoff?: boolean }` and `commitAndPush(..., options?: CommitOptions)` in `src/respond/shared.ts` (re-exported via `src/respond/respond.ts` and `src/respond/index.ts`)
  - `RespondConfig.signoff?: boolean` in `src/respond/shared.ts`

- [ ] **Step 1: Write failing tests in `test/publish/output-signoff.test.ts`**

Cover:
1. `GitHubPublisher.openPullRequest`: passes `"-s"` to `git commit` when `signoff: true`, omits `"-s"` and `"--signoff"` when `signoff: false` or omitted.
2. Real-git smoke test: executing the exact `git commit -s -m <title> -m <trailers>` argv produced by `GitHubPublisher` in a temporary git repo writes both `Ghostrail-Pass: run` and `Signed-off-by: ...` in the commit message trailer block.
3. `commitAndPush`: passes `"-s"` to `git commit` when `{ signoff: true }`, omits `"-s"` and `"--signoff"` when `{ signoff: false }` or omitted.
4. `respondTick` (human feedback and green-gate CI fix paths): passes `"-s"` to `git commit` when `RespondConfig.signoff` is `true`, omits it when `false`/omitted.
5. `resolveConflictsAndMergeSafely` (via `respondTick` with merge command):
   - Clean merge passes `"--signoff"` (and NOT `"-s"`) to `git merge origin/<baseBranch> --no-edit` when `signoff: true`, and omits `"--signoff"` when `false`/omitted.
   - Conflict resolution passes `"-s"` to `git commit` when `signoff: true`, and omits it when `false`/omitted.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run test/publish/output-signoff.test.ts`
Expected: FAIL (`-s` and `--signoff` not passed).

- [ ] **Step 3: Implement sign-off flags in publisher, respond, and merge**

- `src/publish/github-publisher.ts`: add `signoff?: boolean` to `PublisherOptions`, store `private readonly signoff: boolean` (`options.signoff ?? false`), and insert `...(this.signoff ? ["-s"] : [])` right after `"commit"` in `openPullRequest`.
- `src/respond/shared.ts`: add `signoff?: boolean` to `RespondConfig`, export `interface CommitOptions { signoff?: boolean }`, add optional 7th param `options?: CommitOptions` to `commitAndPush`, and insert `...(options?.signoff === true ? ["-s"] : [])` right after `"commit"`.
- `src/respond/respond.ts` & `src/respond/index.ts`: re-export `type CommitOptions` and pass `{ signoff: config.signoff === true }` at both `commitAndPush` calls in `respond.ts`.
- `src/respond/merge.ts`: add `signoff = false` param to `mergeBaseIntoBranch`, append `...(signoff ? ["--signoff"] : [])` to the `git merge` argv (never `-s`), pass `config.signoff === true` from `runMerge` to `mergeBaseIntoBranch`, and pass `undefined, { signoff: config.signoff === true }` to `commitAndPush` in the conflict resolution branch.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm vitest run test/publish/output-signoff.test.ts test/publish/github-publisher.test.ts test/respond/commit-and-push.test.ts test/respond/merge.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/publish/github-publisher.ts src/respond/shared.ts src/respond/respond.ts src/respond/merge.ts src/respond/index.ts test/publish/output-signoff.test.ts
git commit -m "feat(publish,respond): support sign-off commits and merges (TJ-2311)"
```

---

### Task 3: Learn commit sign-off and factory dependency wiring

**Files:**
- Modify: `src/learn/learn.ts:93-104,812-826`
- Modify: `src/factory/build.ts:204-225,349-376,457-467`
- Create: `test/factory/output-signoff-wiring.test.ts`

**Interfaces:**
- Consumes:
  - `OutputConfig.signoff` from Task 1
  - `PublisherOptions.signoff` and `RespondConfig.signoff` from Task 2
- Produces:
  - `LearnRunConfig.signoff?: boolean` in `src/learn/learn.ts`
  - `buildLoopDeps`, `buildRespondDeps`, and `buildLearnDeps` forwarding `config.output.signoff ?? false`

- [ ] **Step 1: Write failing tests in `test/factory/output-signoff-wiring.test.ts`**

Cover:
1. `buildLoopDeps`: when `config.output.signoff` is `true`, opening a PR through the constructed publisher invokes `git commit` with `"-s"`; when `false`/omitted, `"-s"` is omitted.
2. `buildRespondDeps`: forwards `signoff: true` when `config.output.signoff` is `true` and `signoff: false` when `false`/omitted.
3. `buildLearnDeps`: forwards `signoff: true` when `config.output.signoff` is `true` and `signoff: false` when `false`/omitted.
4. `learnTick` (`src/learn/learn.ts`): passes `"-s"` to `git commit` when `LearnRunConfig.signoff` is `true`, omits `"-s"` when `false`/omitted.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run test/factory/output-signoff-wiring.test.ts`
Expected: FAIL (`signoff` not forwarded / `-s` not passed by `learn`).

- [ ] **Step 3: Implement learn sign-off and factory wiring**

- `src/learn/learn.ts`: add `signoff?: boolean` to `LearnRunConfig`; in `runLearn`, build `commitArgs` with `...(config.signoff === true ? ["-s"] : [])` right after `"commit"`.
- `src/factory/build.ts`:
  - `buildLoopDeps`: pass `signoff: config.output.signoff ?? false` to `GitHubPublisher`.
  - `buildRespondDeps`: pass `signoff: config.output.signoff ?? false` on `respondConfig`.
  - `buildLearnDeps`: pass `signoff: config.output.signoff ?? false` on `learnConfig`.

- [ ] **Step 4: Run targeted tests and full verification suite**

Run:
- `pnpm vitest run test/factory/output-signoff-wiring.test.ts test/learn/learn.test.ts test/factory/build.test.ts`
- `pnpm lint`
- `pnpm typecheck`
- `pnpm build`
- `pnpm test:unit`
- `pnpm test:e2e`
Expected: all PASS with zero errors.

- [ ] **Step 5: Commit**

```bash
git add src/learn/learn.ts src/factory/build.ts test/factory/output-signoff-wiring.test.ts
git commit -m "feat(learn,factory): wire [output].signoff through learn and factory builders (TJ-2311)"
```
