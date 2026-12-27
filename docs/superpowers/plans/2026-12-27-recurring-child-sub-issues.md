# Recurring Child Sub-Issues Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Spawn an idempotent per-cycle child sub-issue for recurring items (`#daily`, `#weekly`, `#monthly`, `#every-*`) so PR workflow automations track the cycle child instead of closing or re-assigning the standing parent schedule issue.

**Architecture:** Add recurrence tag stripping and cycle-child marker helpers in `src/loop/recurrence.ts`, expose optional sub-issue methods on `Source` in `src/loop/ports.ts`, exclude recurring parents from epic expansion and cycle children from top-level eligibility in `src/source/dependencies.ts` and `src/source/github.ts`, preserve Linear parent `projectId` in `src/source/linear.ts`, and orchestrate eager idempotent child resolution, parent comment propagation, and outcome routing in `src/loop/engine.ts`.

**Tech Stack:** TypeScript, Vitest, Biome, GraphQL schema validation (`test/source/linear-schema.test.ts`).

**Spec:** `specs/recurring-child-sub-issues.spec.md`

## Global Constraints

- Linear GraphQL documents added or modified in `src/source/linear.ts` must stay registered in `LINEAR_DOCUMENTS` and pass `test/source/linear-schema.test.ts`.
- Never place the raw parent issue ID in the child's branch name, commit trailer (`Ghostrail-Item`), PR title, PR body, or agent prompt `{{id}}`.
- Non-recurring items, non-recurring epics, and `Source` implementations without `listSubIssues`/`createSubIssue` must keep existing behavior.
- All prose in specs, docs, comments, and commits uses plain English without em dashes or spaced hyphens as punctuation.

## Review Focus

- **Cycle 1 retry across UTC midnight:** First cycle has no prior `recur` marker; using a deterministic `"initial"` cycle key ensures retries reuse the same child even if the clock crosses midnight.
- **Unlabeled eligible queues (`eligible.labels = []`):** A spawned cycle child could match top-level eligibility queries; filtering `isCycleChild` in `dependencies.ts`, `github.ts`, and `engine.ts` prevents double-picks.
- **Multi-tag or tag-only parent titles:** Titles like `"#weekly"` or `"#daily #every-2d check"` must strip every valid recurrence tag cleanly without producing empty titles or stripping invalid tags like `#dailymeeting` or `#every-0d`.
- **Missing description on `createSubIssue` return value:** Neither `LinearSource.createSubIssue` nor `GitHubIssuesSource.createSubIssue` returns `description`; `engine.ts` must attach the parent's recurrence-stripped description to the agent item explicitly.
- **Retry history keyed on parent ID:** `runTick` looks up retry history by eligible item ID (parent); `claimed` and `outcome` events must keep `itemId: parent.id` so backoff, `retryContext`, and `giveUp` still trigger on recurring items.

---

### Task 1: Recurrence tag stripping and cycle-child marker helpers

**Files:**
- Modify: `src/loop/recurrence.ts`
- Test: `test/loop/recurrence.test.ts`

**Interfaces:**
- Produces in `src/loop/recurrence.ts`:
  - `export const INITIAL_CYCLE_KEY = "initial";`
  - `export function cycleKey(scheduledAt: Date | undefined): string`
  - `export function cycleMarker(key: string): string`
  - `export function parseCycleKey(text: string | undefined): string | undefined`
  - `export function isCycleChild(item: Pick<WorkItem, "title" | "description">): boolean`
  - `export function stripRecurrenceTags(text: string): string`
  - `export function formatCycleChildTitle(parentTitle: string, now: Date): string`
  - `export function formatCycleChildDescription(parentDescription: string | undefined, key: string): string`
  - Updated `export function recurrenceComment(recurrence: Recurrence, scheduledAt: Date, childId?: string): string`

- [ ] **Step 1: Write failing unit tests in `test/loop/recurrence.test.ts`**
  Cover `stripRecurrenceTags` (single tag, multiple tags, preserving newlines, ignoring `#dailymeeting` and `#every-0d`), `cycleKey` (`undefined` -> `"initial"`, `Date` -> `cycleTag(date)`), `cycleMarker` / `parseCycleKey` / `isCycleChild`, `formatCycleChildTitle` (date suffix, empty fallback `"Recurring task"`), `formatCycleChildDescription` (with/without parent description, tag stripping, embedded marker), and `recurrenceComment` with optional `childId` still recovered by `lastScheduledAt`.
- [ ] **Step 2: Run `pnpm vitest run test/loop/recurrence.test.ts` and confirm failures**
- [ ] **Step 3: Implement helpers in `src/loop/recurrence.ts`**
- [ ] **Step 4: Run `pnpm vitest run test/loop/recurrence.test.ts` and confirm pass**
- [ ] **Step 5: Commit atomically**

---

### Task 2: Epic-dependency non-interference, cycle-child exclusion, and Linear project inheritance

**Files:**
- Modify: `src/loop/ports.ts` (add optional `listSubIssues?` and `createSubIssue?` to `Source`)
- Modify: `src/source/dependencies.ts` (treat recurring roots as non-epics; skip `isCycleChild` items; parse optional `projectId` on roots)
- Modify: `src/source/linear.ts` (select `project { id }` in `ELIGIBLE_ISSUES_QUERY`, cache `projectIdByIdentifier`, forward `projectId` in `createSubIssue`)
- Modify: `test/fixtures/linear-schema.graphql` (refresh via `scripts/linear-schema-snapshot.mjs` if `ELIGIBLE_ISSUES_QUERY` changes)
- Modify: `src/source/github.ts` (skip `isCycleChild` in `listEligible`; treat recurring roots as non-epics in `listEligible` and `buildDependencyRoot`)
- Test: `test/source/dependencies.test.ts`, `test/source/linear-dependencies.test.ts`, `test/source/linear-triage.test.ts`, `test/source/linear-schema.test.ts`, `test/source/github-triage-dependencies.test.ts`

**Interfaces:**
- Consumes: `parseRecurrence`, `issueText`, `isCycleChild` from `src/loop/recurrence.ts`.
- Produces:
  - Optional `listSubIssues?` and `createSubIssue?` on `Source` in `src/loop/ports.ts`.
  - `DependencyRoot.projectId?: string` in `src/source/dependencies.ts`.

- [ ] **Step 1: Write failing unit tests**
  - `test/source/dependencies.test.ts`: recurring root with open/closed children returns the root itself (never its children) and still gates on root blockers; top-level candidate carrying a cycle marker is excluded even with `labels: []`.
  - `test/source/linear-triage.test.ts`: `createSubIssue` forwards `projectId` when the parent root had `project: { id }`, and omits `projectId` when absent.
  - `test/source/github-triage-dependencies.test.ts`: recurring GitHub issue with `sub_issues_summary.total > 0` returns the recurring parent directly (never expanding its children), and top-level open cycle children carrying `<!-- ghostrail:cycle key=... -->` are excluded even on unlabeled queues.
- [ ] **Step 2: Run targeted tests and verify failures**
- [ ] **Step 3: Implement changes in `ports.ts`, `dependencies.ts`, `linear.ts`, and `github.ts`; refresh `test/fixtures/linear-schema.graphql` if `ELIGIBLE_ISSUES_QUERY` was extended**
- [ ] **Step 4: Run targeted tests including `test/source/linear-schema.test.ts` and confirm pass**
- [ ] **Step 5: Commit atomically**

---

### Task 3: Engine child-spawning, parent comment forwarding, and outcome routing

**Files:**
- Modify: `src/loop/comments.ts` (support staging merged parent + optional child comments into `.ghostrail/comments.md`)
- Modify: `src/loop/engine.ts` (eager idempotent child resolution, clean branch naming without cycle suffix for children, agent item with parent stripped description, outcome routing for `done`/`failed`/`blocked`/`noop`, fallback when sub-issues are unsupported, defense-in-depth `isCycleChild` filter in `filterDue`)
- Test: `test/loop/runTick-recurrence.test.ts`, `test/loop/comments.test.ts`

**Interfaces:**
- Consumes: helpers from Task 1 (`cycleKey`, `cycleMarker`, `parseCycleKey`, `isCycleChild`, `stripRecurrenceTags`, `formatCycleChildTitle`, `formatCycleChildDescription`, `recurrenceComment`) and optional `Source.listSubIssues` / `Source.createSubIssue` from Task 2.
- Produces: `writeCommentThread` with optional extra source items / pre-fetched comments in `src/loop/comments.ts`; updated `runTick` behavior in `src/loop/engine.ts`.

- [ ] **Step 1: Write failing unit tests in `test/loop/runTick-recurrence.test.ts` and `test/loop/comments.test.ts`**
  Cover:
  - Linear-style and GitHub-style (`TriageSource`) recurring child spawning: child created with recurrence tags stripped, date suffix in title, `<!-- ghostrail:cycle key=... -->` in description; branch uses `<prefix>/<child-id>-<slug>` without cycle suffix; publisher receives `child` (parent ID never in branch, item ID, or title); parent receives `<!-- ghostrail:recur next=... -->` comment and `reset(parent)`.
  - Retry idempotency: when `listSubIssues(parent)` already contains a child with matching `<!-- ghostrail:cycle key=... -->` (both `"initial"` on Cycle 1 and `YYYYMMDD-HHMM` on Cycle 2+), `createSubIssue` is not called and the existing child is reused.
  - Parent description and comment forwarding: agent receives parent's stripped description (even when `createSubIssue` omits `description`), and `.ghostrail/comments.md` contains parent comments (plus child comments when reusing an existing child).
  - `failed` outcome (agent error and red gate): error comment goes to `child`, `parent` is reset (no recurrence marker), `claimed`/`outcome` events keep `itemId: parent.id` so retry backoff still applies.
  - `blocked` and `noop` outcomes: comment + `reassignToHuman` on `child`, pointer comment + `reassignToHuman` on `parent`, no reset and no recurrence marker.
  - Fallback when `listSubIssues` / `createSubIssue` are unsupported: existing single-issue recurrence behavior and `cycleTag` branch suffix stay intact.
  - Defense-in-depth: top-level item carrying a cycle marker is dropped by `filterDue`.
- [ ] **Step 2: Run targeted tests and verify failures**
- [ ] **Step 3: Implement changes in `src/loop/comments.ts` and `src/loop/engine.ts`**
- [ ] **Step 4: Run targeted tests and confirm pass**
- [ ] **Step 5: Commit atomically**

---

### Task 4: Documentation and full verification

**Files:**
- Modify: `docs/index.md`
- Modify: `docs/factory-research.md`
- Modify: `specs/recurring-issues.spec.md` (add cross-reference note pointing to `specs/recurring-child-sub-issues.spec.md`)

- [ ] **Step 1: Update recurring issues documentation in `docs/index.md`, `docs/factory-research.md`, and `specs/recurring-issues.spec.md`**
- [ ] **Step 2: Run full verification suite (`pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test:unit`, `pnpm test:e2e`)**
- [ ] **Step 3: Commit docs and push feature branch; open PR referencing `TJ-2373` and monitor CI**
