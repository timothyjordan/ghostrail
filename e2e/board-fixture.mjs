/**
 * Two per-repo boards over fixed data, for the browser specs.
 *
 * Both boot the real `createBoardServer`, so the page, the routes and the
 * control rule under test are the shipped ones. Only the edges are stubbed: the
 * run store, the PR/CI lookup, and the run/pause flag. The specs therefore need
 * no `gh`, no GitHub credentials and no state directory.
 *
 * The second board is served without a `control`, which is a real configuration
 * rather than a contrivance: `BoardOptions` says a board that cannot reach the
 * flag reports the ghostrail as running and refuses to change it. That is the
 * only way to drive the page's revert-on-failure path, so it gets its own port.
 */
import { createHash } from "node:crypto";
import { createBoardServer } from "../dist/board/server.js";

const PORT = Number(process.env.BOARD_FIXTURE_PORT ?? 5098);
const NO_CONTROL_PORT = Number(process.env.BOARD_FIXTURE_NO_CONTROL_PORT ?? 5097);

const TRANSCRIPT = "the agent transcript, verbatim";
const TRANSCRIPT_HASH = createHash("sha256").update(TRANSCRIPT).digest("hex");

const row = (over) => ({
  schemaVersion: 1,
  gate: [],
  artifacts: [],
  events: 4,
  startedAt: Date.parse("2026-08-20T10:00:00Z"),
  finishedAt: Date.parse("2026-08-20T10:04:00Z"),
  ...over,
});

/**
 * Five runs, chosen so the stats strip is worth asserting on: five total, two
 * with a PR, and two of the four that reached a terminal state are `done`, so
 * the success rate is exactly 50%. The fifth has no state at all, which is the
 * in-progress case.
 */
const ROWS = [
  row({
    runId: "11111111-0000-0000-0000-000000000001",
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
    runId: "11111111-0000-0000-0000-000000000002",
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
    runId: "11111111-0000-0000-0000-000000000003",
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
    runId: "11111111-0000-0000-0000-000000000004",
    itemId: "TJ-103",
    title: "Nothing to do",
    state: "noop",
    backend: "container",
    summary: "The branch already carried this change.",
  }),
  row({
    runId: "11111111-0000-0000-0000-000000000005",
    itemId: "TJ-104",
    title: "Still going",
    backend: "container",
    branch: "gr/tj-104",
    finishedAt: undefined,
  }),
];

const ARTIFACTS = { [TRANSCRIPT_HASH]: Buffer.from(TRANSCRIPT) };

const store = {
  listRuns: async (filter = {}) =>
    ROWS.filter((r) => filter.state === undefined || r.state === filter.state),
  getRun: async (runId) => ROWS.find((r) => r.runId === runId),
  getEvents: async () => [],
  getArtifact: async (hash) => ARTIFACTS[hash],
};

/**
 * PR 101's check is deliberately unstable: in progress until the transition
 * fires, then concluded. That is how a spec proves the page refreshes CI on its
 * own poll rather than only on a reload.
 *
 * Time since the first lookup of a session, not a call counter, so a second
 * spec expanding the same row does not inherit what the first left behind. PR
 * 101 is reserved for that one test; assert against PR 53, whose merged state
 * never moves, for anything else.
 */
const CI_RUNNING_MS = 6_000;
const SESSION_GAP_MS = 30_000;
let ciFirstSeenAt = 0;
let ciLastSeenAt = 0;

const gitHost = {
  getPrStatus: async (prNumber) => {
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
};

let enabled = true;
const control = {
  read: async () => ({ enabled }),
  write: async (state) => {
    enabled = state.enabled;
  },
};

createBoardServer(store, { gitHost, control }).listen(PORT, "127.0.0.1", () => {
  process.stdout.write(`fixture board on http://127.0.0.1:${PORT}/\n`);
});

createBoardServer(store, { gitHost }).listen(NO_CONTROL_PORT, "127.0.0.1", () => {
  process.stdout.write(`fixture board without a control on http://127.0.0.1:${NO_CONTROL_PORT}/\n`);
});
