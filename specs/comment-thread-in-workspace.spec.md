# Spec: the tracker comment thread reaches the agent (`renderComments`, run and triage)

Source of intent: TJ-1583. Written before the implementation.

## Problem

An agent that hits a design question mid-run reports `{"status":"blocked",
"questions":"..."}`. `route()` in `src/loop/engine.ts` already posts that
question as a tracker comment and hands the item back to a human
(`reassignToHuman`); `triageItem` in `src/triage/engine.ts` does the same for a
blocked triage pass. That much already works: the question really does reach
Linear as a comment, mediated through the tracker exactly as intended, with no
interactive session involved.

What happens next does not work. A human who replies in the issue's comment
thread and reassigns the item back to the factory gets a *second* run that
starts from scratch: `WorkItem` carries only `id`, `title`, `url`, and
`description` (`src/loop/ports.ts`), and `renderPrompt`
(`specs/issue-description-in-prompt.spec.md`) substitutes only those four
fields. The comment thread — the bot's own question and the human's answer —
is never read by anything. The new run re-asks the same question, or guesses,
because nothing told it an answer was already given.

`Source.listComments(item)` already exists and already returns the full thread
(used today by `src/respond/respond.ts` for PR feedback). The gap is that
`src/loop/engine.ts` (`runItem`) and `src/triage/engine.ts` (`triageItem`)
never call it before running the agent.

## Public surface

```ts
// src/loop/comments.ts
export const COMMENTS_PATH = ".ghostrail/comments.md";
export function renderComments(comments: readonly Comment[]): string;
```

`Comment` is the existing `{ author: string; body: string; createdAt: string }`
from `src/loop/ports.ts`.

## Behavior

**`renderComments`**

- Renders `comments`, in the order given, as one markdown document: a `#
  Comment thread on this issue` heading, then one blockquote block per comment
  (`> from @{author} at {createdAt}`, a blank line, the comment's `body`
  trimmed), blocks separated by a `---` line. This is the same shape
  `src/respond/respond.ts`'s `renderFeedback` already uses for PR feedback, so
  an agent that has learned to read one reads the other the same way.
- An empty `comments` array still renders the heading with no blocks below it
  (mirrors `renderFeedback`; callers are expected to skip the call/write
  entirely when there is nothing to show — see below — but the function itself
  stays total).
- Pure: same input always renders the same output, `comments` is never
  mutated, no I/O.

**Wiring into the run loop (`runItem` in `src/loop/engine.ts`)**

- After provisioning the workspace and staging artifacts, and before
  `agent.run`, the loop calls `deps.source.listComments(item)`.
- When the result is non-empty, its `renderComments` output is written to
  `COMMENTS_PATH` in the workspace (via the existing `writeWorkspaceFile`
  helper), so the agent can read it before starting.
- When the result is empty, no file is written — an item's first run, before
  anyone has commented, behaves exactly as before this change.
- The lookup is best-effort, matching `listTrackerComments` in
  `src/respond/respond.ts`: a thrown error is logged and treated as no
  comments, never as a reason to fail or reset the item. Comment history is
  helpful context, not a precondition for doing the work.
- This runs for every claimed item, not only ones that were previously
  blocked. An issue commented on before it was ever assigned to the factory
  gets the same benefit, and the loop has no reliable way to distinguish
  "was blocked before" from "a human just left a note" without adding tracker
  state this change does not need.

**Wiring into triage (`triageItem` in `src/triage/engine.ts`)**

- The same rule, in the same place in the sequence (after provisioning and
  artifact staging, before `agent.run`): non-empty comments are rendered to
  `COMMENTS_PATH` in the workspace; empty comments write nothing; a lookup
  failure is logged and treated as no comments.
- A triage pass that reported `blocked` (see `src/triage/engine.ts`'s `route`)
  and was reassigned to a human now sees that human's answer on its next
  attempt, the same way the run loop does.

**Prompts**

- `prompts/resolve-issue.md`, `templates/code/prompts/resolve-issue.md`,
  `prompts/triage.md`, `templates/code/prompts/triage.md`, and
  `templates/content/prompts/draft.md` each gain a short section telling the
  agent to read `COMMENTS_PATH` when it exists, and that an already-answered
  question in that thread is settled — it should act on the answer, not ask
  again. `draft.md` is the `[agent].prompt` for the content template, so it
  runs through the same `runItem` as `resolve-issue.md` does for the code
  template. `templates/content/` has no triage prompt, and its `respond.md`
  runs through `respondTick`, not `runItem`/`triageItem`, so it is unaffected
  (see "Unaffected" below).

## Unaffected

- `respondTick` and its own `FEEDBACK_PATH` / watermark mechanism
  (`src/respond/respond.ts`) are untouched, including for the content
  template's `prompts/respond.md`. That pass already has a working,
  independent comment-delivery path for open PRs; this change only closes the
  equivalent gap for the pre-PR run and triage passes.
- The `Source` / `TriageSource` port surface (`src/loop/ports.ts`) is
  unchanged: `listComments` already existed and is only called from a new call
  site.
- Tracker state transitions — `claim`, `reassignToHuman`, `reset`,
  `markDecomposed` — are unchanged. A human still has to explicitly hand a
  blocked item back to the factory (there is no new polling or automatic
  re-trigger); this change only affects what the agent sees once that happens.
- `renderPrompt` and the `{{id}}`/`{{title}}`/`{{url}}`/`{{description}}`
  substitution contract (`specs/issue-description-in-prompt.spec.md`) are
  unchanged. The comment thread reaches the agent through a workspace file, the
  same mechanism `FEEDBACK_PATH` already uses, not through a new template
  placeholder.
- Sub-issue/epic creation from a triage plan (`applyTriagePlan`,
  `src/triage/apply.ts`) is unchanged; `ghostrail triage` already turns a
  planning issue into tracker-only output (a comment plus new sub-issues, never
  a PR), which is the existing implementation of "a plan that ends in new
  issues, not a PR."
