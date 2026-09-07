/**
 * A dashboard over fixed data, for the browser specs.
 *
 * It boots the real `createDashboardServer`, so the page, the routes, and the
 * token rule under test are the shipped ones. Only the edges are stubbed: the
 * registry, the per-ghostrail run stores, and the PR/CI lookup. That keeps the
 * specs deterministic and lets them run on a machine with no `gh`, no GitHub
 * credentials, and no ghostrails registered.
 *
 * PR 101's check is deliberately unstable: it reports `in_progress` until the
 * transition below fires, then `success`. That is how the specs prove the page
 * refreshes CI on its own poll rather than only on a reload.
 *
 * PR 101 is reserved for that one test. A spec may expand its row, but must not
 * assert that the check is still in progress, because the first spec to look
 * spends the in-progress window for everything after it. Assert against PR 53,
 * whose merged state never moves, for anything else.
 *
 * A third ghostrail, gamma, holds one run of its own (PR 900) so the
 * merge-trigger specs (review mode's and the twirl-down panel's "resolve
 * conflicts and merge" button) have an isolated PR to fail against, without
 * touching alpha's or beta's fixed row counts or PR 101's timing state.
 * gamma's trigger always fails; every other ghostrail's always succeeds.
 *
 * `stateDir` resolves to a real temp directory per ghostrail, so `/api/log`
 * (specs/dashboard-log.spec.md) has somewhere to read from too: alpha's is
 * seeded with a few log lines and a next-tick timestamp, beta's and gamma's
 * are left empty (never ticked under `watch`), the same as a freshly
 * registered ghostrail.
 */
import { createHash } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDashboardServer } from "../dist/dashboard/server.js";
import { writeNextTickAt } from "../dist/loop/next-tick.js";
import { appendLog } from "../dist/loop/tick-log.js";

const PORT = Number(process.env.FIXTURE_PORT ?? 5099);

const TRANSCRIPT = "the agent transcript, verbatim";
export const TRANSCRIPT_HASH = createHash("sha256").update(TRANSCRIPT).digest("hex");

const row = (over) => ({
  schemaVersion: 1,
  gate: [],
  artifacts: [],
  events: 4,
  startedAt: Date.parse("2026-08-20T10:00:00Z"),
  finishedAt: Date.parse("2026-08-20T10:04:00Z"),
  ...over,
});

const RUNS = {
  "/repos/alpha": [
    row({
      runId: "aaaaaaaa-0000-0000-0000-000000000001",
      itemId: "TJ-100",
      title: "Ship the merged one",
      // One row carries the tracker URL, so the item link has something to
      // point at and the rows without it still show plain text (TJ-1653).
      url: "https://linear.app/o/issue/TJ-100",
      kind: "issue",
      state: "done",
      backend: "container",
      branch: "gr/tj-100",
      costUsd: 0.4211,
      tokensIn: 5000,
      tokensOut: 900,
      gate: [
        { name: "lint", exitCode: 0, durationMs: 300 },
        { name: "test", exitCode: 0, durationMs: 4200 },
      ],
      prNumber: 53,
      prUrl: "https://github.com/o/alpha/pull/53",
      summary: "Rewired the thing and added a regression test.",
      artifacts: [{ name: "transcript.txt", hash: TRANSCRIPT_HASH }],
    }),
    row({
      runId: "aaaaaaaa-0000-0000-0000-000000000002",
      itemId: "TJ-101",
      title: "Waiting on CI",
      state: "done",
      backend: "local-worktree",
      branch: "gr/tj-101",
      gate: [{ name: "lint", exitCode: 0, durationMs: 250 }],
      prNumber: 101,
      prUrl: "https://github.com/o/alpha/pull/101",
      summary: "Opened for review.",
    }),
    row({
      runId: "aaaaaaaa-0000-0000-0000-000000000003",
      itemId: "TJ-102",
      title: "The one that failed",
      state: "failed",
      backend: "container",
      branch: "gr/tj-102",
      gate: [
        { name: "lint", exitCode: 0, durationMs: 210 },
        { name: "test", exitCode: 1, durationMs: 3100 },
      ],
      error: "gate step 'test' failed: 3 assertions did not hold",
    }),
    row({
      runId: "aaaaaaaa-0000-0000-0000-000000000004",
      itemId: "TJ-103",
      title: "Nothing to do",
      state: "noop",
      backend: "container",
      summary: "The branch already carried this change.",
    }),
    row({
      runId: "aaaaaaaa-0000-0000-0000-000000000005",
      itemId: "TJ-104",
      title: "Still going",
      backend: "container",
      branch: "gr/tj-104",
      finishedAt: undefined,
    }),
  ],
  "/repos/beta": [
    row({
      runId: "bbbbbbbb-0000-0000-0000-000000000001",
      itemId: "TJ-200",
      title: "Blocked on a question",
      state: "blocked",
      backend: "container",
      summary: "Which database should this use?",
    }),
  ],
  // A ghostrail of its own, so the merge-trigger failure path has an isolated
  // PR to exercise without disturbing alpha's or beta's fixed row counts or
  // alpha's PR 101, whose CI-timing state the detail specs depend on.
  "/repos/gamma": [
    row({
      runId: "cccccccc-0000-0000-0000-000000000001",
      itemId: "TJ-300",
      title: "Needs a rebase",
      state: "done",
      backend: "container",
      branch: "gr/tj-300",
      prNumber: 900,
      prUrl: "https://github.com/o/gamma/pull/900",
      summary: "Opened for review.",
    }),
  ],
};

const ARTIFACTS = { [TRANSCRIPT_HASH]: Buffer.from(TRANSCRIPT) };

let registry = [
  {
    name: "alpha",
    repo: "github.com/o/alpha",
    path: "/repos/alpha",
    added: "2026-01-01",
    watch: true,
  },
  {
    name: "beta",
    repo: "github.com/o/beta",
    path: "/repos/beta",
    added: "2026-01-02",
    watch: false,
  },
  {
    name: "gamma",
    repo: "github.com/o/gamma",
    path: "/repos/gamma",
    added: "2026-01-03",
    watch: false,
  },
];

/**
 * When PR 101's check flips from running to concluded.
 *
 * Time since the first lookup of a session, not a call counter. A counter is
 * global to the process, so a second spec expanding the same row would inherit
 * whatever the first left behind and see the wrong answer. A gap longer than
 * the page's poll means a new session, which re-arms the transition, so each
 * spec sees the check start in progress and reach `success` on a later poll.
 */
const CI_RUNNING_MS = 8_000;
const SESSION_GAP_MS = 30_000;
let ciFirstSeenAt = 0;
let ciLastSeenAt = 0;

// One real temp directory per ghostrail, so /api/log has somewhere to read
// from. Alpha's is seeded below; beta's and gamma's are left empty, matching
// a ghostrail that has never ticked under `watch`.
const stateDirs = new Map(
  await Promise.all(
    registry.map(async (e) => [e.path, await mkdtemp(join(tmpdir(), "ghostrail-dashboard-e2e-"))]),
  ),
);

const alphaDir = stateDirs.get("/repos/alpha");
await writeNextTickAt(alphaDir, Date.now() + 90_000);
await appendLog(alphaDir, "tick started");
await appendLog(alphaDir, "TJ-100: opened https://github.com/o/alpha/pull/53");
await appendLog(alphaDir, "TJ-102: gate step 'test' failed: 3 assertions did not hold");

const server = createDashboardServer({
  readRegistry: async () => registry,
  writeRegistry: async (next) => {
    registry = [...next];
  },
  health: async () => "ok",
  // TJ-1679 made this a required dep that `collectViews` calls for every entry.
  // This fixture is plain .mjs, so nothing typechecks it and a missing method
  // surfaced only as a 500 on /api/ghostrails and an empty page. alpha has a
  // `[release]` section and beta does not, so the page renders both states.
  releaseEnabled: async (path) => path === "/repos/alpha",
  releaseTrigger: async () => ({ runId: "release-run-1" }),
  states: async (entries) =>
    new Map(entries.map((e) => [e.path, e.path === "/repos/alpha" ? "active" : "inactive"])),
  stateDir: async (entry) => stateDirs.get(entry.path),
  store: (entry) => ({
    listRuns: async () => RUNS[entry.path] ?? [],
    getRun: async (runId) => (RUNS[entry.path] ?? []).find((r) => r.runId === runId),
    getArtifact: async (hash) => ARTIFACTS[hash],
  }),
  prStatus: async (_entry, prNumber) => {
    if (prNumber === 53) {
      return {
        state: "merged",
        mergedAt: "2026-08-20T18:21:57Z",
        url: "https://github.com/o/alpha/pull/53",
        checks: [
          {
            name: "build",
            status: "completed",
            conclusion: "success",
            url: "https://github.com/o/alpha/actions/runs/1",
          },
        ],
      };
    }
    const now = Date.now();
    if (now - ciLastSeenAt > SESSION_GAP_MS) ciFirstSeenAt = now;
    ciLastSeenAt = now;
    const running = now - ciFirstSeenAt < CI_RUNNING_MS;
    return {
      state: "open",
      url: "https://github.com/o/alpha/pull/101",
      checks: [
        running
          ? { name: "ci", status: "in_progress", url: "https://github.com/o/alpha/actions/runs/2" }
          : {
              name: "ci",
              status: "completed",
              conclusion: "success",
              url: "https://github.com/o/alpha/actions/runs/2",
            },
      ],
    };
  },
  // gamma's PR always fails to trigger, so the merge-button specs can cover
  // both outcomes without any real GitHub access. Every other ghostrail's
  // trigger succeeds.
  mergeTrigger: async (entry) => {
    if (entry.path === "/repos/gamma") {
      throw new Error("gh: pr comment failed: simulated failure");
    }
  },
});

server.listen(PORT, "127.0.0.1", () => {
  process.stdout.write(`fixture dashboard on http://127.0.0.1:${PORT}/\n`);
});
