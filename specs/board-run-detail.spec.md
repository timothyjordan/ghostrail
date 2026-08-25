# Spec: run detail on the board (TJ-1565)

Source of intent: TJ-1565 ("Ghostrails dashboards detail"). Written from the
issue text and the current board behavior, not from the implementation this
spec accompanies.

## Problem

The board (`ghostrail board`) shows one flat table: run id, item, state,
backend, a string of gate check marks, a PR link, and a timestamp. That is all
a row ever shows. There is no way to see:

- why a run failed, was blocked, or made no change, beyond a state label (the
  text ghostrail already posts back to the tracker as a comment exists in the
  run's events but is discarded before it reaches a row);
- the completion summary that becomes the PR body's comment;
- whether an opened PR has since been merged;
- whether CI is running, and what it found, for a PR the run opened.

The issue asks for the same summary table plus a per-row expandable ("twirl
down") detail panel carrying this information, with a link wherever one
exists.

## Behavior

### Capturing the completion text (`src/store/events.ts`, `src/loop/engine.ts`)

- The `outcome` event gains an optional `summary?: string` field, and `RunRow`
  gains the same. `applyEvent` copies it onto the row exactly like `error`:
  present only when the event carries it.
- `recordResult` in `src/loop/engine.ts` includes `result.summary` on the
  `outcome` event it emits, when the run result has one. Today it drops
  `result.summary` entirely (only `state` and `error` reach the event), which
  is why a done, blocked, or noop run has no recorded comment text even though
  `RunResult.summary` already carries the questions text (blocked), the reason
  (noop), or the PR-bound summary (done).
- `result.error` is unaffected: a failed run's comment text was already
  `result.error`, already recorded, already on the row.

### Live PR status (`src/publish/githost.ts`, `src/publish/gh.ts`)

- `GitHost` gains `getPrStatus(prNumber: number): Promise<PrStatus>`, where:
  ```ts
  export interface CheckRun {
    name: string;
    /** "queued" | "in_progress" | "completed" | other raw values GitHub returns, lowercased. */
    status: string;
    /** Only present once status is "completed": "success" | "failure" | "cancelled" | ... lowercased. */
    conclusion?: string;
    url?: string;
  }
  export interface PrStatus {
    state: "open" | "closed" | "merged";
    mergedAt?: string;
    url: string;
    checks: CheckRun[];
  }
  ```
- `GhHost.getPrStatus` runs
  `gh pr view <number> --json state,mergedAt,url,statusCheckRollup` and parses
  the result with a pure function, `parsePrStatus(stdout: string): PrStatus`,
  exported for testing:
  - `state` lowercases GitHub's `OPEN`/`CLOSED`/`MERGED` to `open`/`closed`/`merged`.
    An unrecognized or missing value falls back to `"open"`, since an
    in-flight PR is the common case a caller retries against.
  - `mergedAt` passes through GitHub's ISO timestamp when present and
    non-null; omitted otherwise.
  - Each entry of `statusCheckRollup` becomes one `CheckRun`:
    - A GitHub Actions check run (`name`, `status`, `conclusion`,
      `detailsUrl`) maps field-for-field, lowercasing `status` and
      `conclusion`, and dropping `conclusion` when it is an empty string
      (GitHub's shape for "not concluded yet").
    - A legacy commit status (`context`, `state`, `targetUrl`) maps `context`
      to `name` and `targetUrl` to `url`. `state` of `"PENDING"` (any case)
      becomes `status: "in_progress"` with no conclusion; any other value
      becomes `status: "completed"` with `conclusion` set to that value,
      lowercased.
    - An entry missing its required fields (`name`/`context` and
      `status`/`state`) is dropped rather than crashing the parse.
  - `statusCheckRollup` absent, `null`, or not an array yields `checks: []`.
  - Malformed JSON, or JSON that is not an object, throws (the caller decides
    how to surface that; this mirrors how the file already handles unparsable
    `gh` output elsewhere — see `parsePrUrl`).

### The board's PR-status endpoint (`src/board/server.ts`)

- `BoardOptions` gains an optional `gitHost`, typed as the narrow
  `{ getPrStatus(prNumber: number): Promise<PrStatus> }` (not the full
  `GitHost`, so the board depends on nothing it does not use). Board callers
  that omit it keep today's behavior exactly.
- A new route, `GET /api/runs/:id/pr-status`, requires the same token as every
  other route.
  - Unknown run id: 404, `{ error: "not found" }`, matching `/api/runs/:id`.
  - Known run id with no `prNumber` on its row: 404,
    `{ error: "no pull request for this run" }`.
  - Known run id with a `prNumber`, but no `gitHost` configured: 200,
    `{ available: false }`. The board must still serve everything else with no
    GitHub access at all — this is what makes that possible.
  - `gitHost` configured: 200, `{ available: true, ...status }` on success, or
    200 `{ available: false, error: <message> }` if `getPrStatus` rejects (a
    revoked token, `gh` missing, the API being down). A live GitHub lookup
    failing must never turn into a 500 for a route whose whole point is
    "tell me what's known"; the caller (the board page) treats
    `available: false` as "status unknown," not as an error to alarm over.

### Board CLI wiring (`src/cli/commands.ts`)

- `cmdBoard` builds a `GhHost` the same way `buildLoopDeps`/`buildRespondDeps`
  already do (`repoGhRunner(flags.repo)`, best-effort repo slug from
  `git -C <repo> remote get-url origin`), and passes it as `gitHost`.
  Constructing it never runs `gh`; only a request that needs it does, so a
  repo with no GitHub remote and no `gh` installed still serves the board
  exactly as before, just with the PR-status endpoint answering
  `available: false`.

### The board page (`src/board/page.ts`)

- The top-level table is unchanged in kind: still one row per run, still the
  existing columns, in the existing spreadsheet-like shape.
- Every row gains a twirl-down control (a triangle that rotates open) at the
  left. Clicking it expands an inline detail panel for that run and rotates
  the triangle; clicking again collapses it and rotates it back. Multiple rows
  may be expanded at once.
- Expanding a row fetches `/api/runs/:id` (already served) and renders, when
  present on the row: item id, kind, backend, branch, cost and token counts,
  every gate step with its name, pass/fail, and duration, every artifact as a
  link to `/api/artifacts/:hash`, the error text, and the summary/comment
  text.
- When the row has a `prNumber`, the expanded panel also fetches
  `/api/runs/:id/pr-status` and renders, once the fetch resolves:
  - `available: false` (with or without an `error`): a muted "status
    unknown" line, never a blank panel and never a thrown error.
  - `available: true`: the PR's open/closed/merged state (and, once merged,
    the merge time), plus one line per check with its name, status or
    conclusion, and a link when the check has a `url`.
  - While a row showing PR status is expanded, the board re-fetches that
    row's PR status on the same interval it already polls `/api/runs` (every
    5s), so a check moving from "in progress" to a conclusion, or a PR
    becoming merged, appears without a manual reload. Collapsing the row
    stops its polling.
- Every link already on the page (PR) and every new one this change adds (CI
  checks, artifacts) is a real `<a href>`, not just text, so "a link for
  everything that has a link" holds for the whole page, not only the summary
  table.

## Unaffected

- `computeStats` and the top-level stats strip: unchanged.
- The events API (`/api/runs/:id/events`) and the artifact-bytes API
  (`/api/artifacts/:hash`): unchanged.
- Everything before a run opens a PR: `getPrStatus` is only ever called for a
  row that already has a `prNumber`.
- The respond pass and its own comment-posting: this change only affects what
  the board can display about a run's own row; it does not add new events to
  the store for respond-pass activity. (Superseded by TJ-1653: the respond pass
  now emits its own run events — see `dashboard-updates.spec.md`.)
- Token authentication: the new route is gated exactly like the others,
  through the same `options.token` check in `handle`.
