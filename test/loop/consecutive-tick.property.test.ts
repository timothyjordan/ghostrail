import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Backend, ExecResult, ProvisionSpec, Workspace } from "../../src/backend/types.js";
import type { EligibleFilter, GhostrailConfig } from "../../src/config/index.js";
import { type LoopDeps, type WorkItem, runTick } from "../../src/loop/index.js";
import type { TriageSource } from "../../src/loop/ports.js";
import {
  type EventSink,
  type RunEvent,
  type RunRow,
  applyEvent,
  emptyRow,
} from "../../src/store/events.js";
import type { RunStore } from "../../src/store/port.js";
import { type TriageDeps, triageTick } from "../../src/triage/engine.js";

const ok: ExecResult = { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false };

function fakeBackend(): Backend {
  return {
    kind: "fake",
    provision: async (spec: ProvisionSpec): Promise<Workspace> => ({
      id: `w-${spec.branch}`,
      backend: "fake",
      ref: `/w/${spec.branch}`,
      branch: spec.branch,
    }),
    exec: async () => ok,
    stream: async () => ok,
    teardown: async () => {},
  };
}

/**
 * In-memory EventSink + RunHistory backed by the real `applyEvent` reducer,
 * so consecutive ticks see the exact rows produced by the previous tick.
 */
function makeMemoryStore(): EventSink & Pick<RunStore, "listRuns"> {
  const rows = new Map<string, RunRow>();
  return {
    emit: async (event: RunEvent) => {
      rows.set(event.runId, applyEvent(rows.get(event.runId) ?? emptyRow(event.runId), event));
    },
    listRuns: async () => [...rows.values()],
  };
}

interface SimulatedItem {
  id: string;
  title: string;
  state: string;
  assignee?: string;
  labels: string[];
  priorHumanAssignee?: string;
}

/**
 * Stateful in-memory tracker modeling LinearSource's exact eligibility, claim,
 * reset, and reassignToHuman semantics for any EligibleFilter + resetState.
 */
function makeStatefulSource(
  eligible: EligibleFilter,
  opts: { inProgressState?: string; resetState?: string },
): { source: TriageSource; item: SimulatedItem } {
  const inProgressState = opts.inProgressState ?? "In Progress";
  const resetState = opts.resetState ?? eligible.state ?? "Todo";

  // Seed one item that satisfies `eligible` at tick 1.
  const initialAssignee =
    eligible.assignee === "unassigned"
      ? undefined
      : eligible.assignee === "me"
        ? "bot-1"
        : eligible.assignee;
  const item: SimulatedItem = {
    id: "TJ-42",
    title: "Failing item",
    state: eligible.state ?? "Todo",
    ...(initialAssignee === undefined ? {} : { assignee: initialAssignee }),
    labels: [...eligible.labels],
    ...(initialAssignee !== undefined && initialAssignee !== "bot-1"
      ? { priorHumanAssignee: initialAssignee }
      : {}),
  };

  const matchesEligible = (): boolean => {
    if (eligible.state !== undefined && item.state !== eligible.state) return false;
    if (eligible.assignee === "unassigned" && item.assignee !== undefined) return false;
    if (eligible.assignee === "me" && item.assignee !== "bot-1") return false;
    if (
      eligible.assignee !== undefined &&
      eligible.assignee !== "unassigned" &&
      eligible.assignee !== "me" &&
      item.assignee !== eligible.assignee
    ) {
      return false;
    }
    return eligible.labels.every((label) => item.labels.includes(label));
  };

  const source: TriageSource = {
    listEligible: async (): Promise<WorkItem[]> =>
      matchesEligible() ? [{ id: item.id, title: item.title }] : [],
    claim: async () => {
      if (item.assignee !== undefined && item.assignee !== "bot-1") {
        item.priorHumanAssignee = item.assignee;
      }
      item.state = inProgressState;
      item.assignee = "bot-1";
      return true;
    },
    comment: async () => {},
    listComments: async () => [],
    reassignToHuman: async () => {
      item.assignee = item.priorHumanAssignee;
    },
    reset: async () => {
      item.state = resetState;
      item.assignee = undefined;
    },
    listSubIssues: async () => [],
    createSubIssue: async (_parent, spec) => ({ id: "TJ-99", title: spec.title }),
    linkBlockedBy: async () => {},
    markDecomposed: async () => {
      item.state = "Done";
      item.assignee = undefined;
    },
  };

  return { source, item };
}

function makeConfig(
  eligible: EligibleFilter,
  opts: { inProgressState?: string; resetState?: string },
): GhostrailConfig {
  return {
    factory: { name: "f", baseBranch: "main" },
    source: {
      kind: "linear",
      team: "TJ",
      eligible,
      ...(opts.inProgressState === undefined ? {} : { inProgressState: opts.inProgressState }),
      ...(opts.resetState === undefined ? {} : { resetState: opts.resetState }),
    },
    agent: { kind: "claude-code", prompt: "prompts/fix.md", allowedTools: [] },
    backend: { kind: "local-worktree", managedCheckout: false },
    gate: { commands: [] },
    guardrails: {
      maxItemsPerRun: 5,
      budgetUsdPerItem: 3,
      timeoutMs: 1000,
      maxCostUsdPerRun: 50,
      claimTtlMs: 1000,
      concurrency: 1,
    },
    output: {
      openPr: false,
      draft: false,
      autoMerge: false,
      branchPrefix: "ghostrail",
      commitType: "chore",
    },
    artifacts: [],
    triage: {
      prompt: "prompts/triage.md",
      eligible,
    },
  };
}

const stateArb = fc.constantFrom("Todo", "Backlog", "Ready", "Needs Attention");
const assigneeArb = fc.constantFrom<string | undefined>(
  undefined,
  "unassigned",
  "me",
  "alice@example.com",
);
const labelsArb = fc.uniqueArray(fc.constantFrom("fix", "triage", "factory", "urgent"), {
  minLength: 0,
  maxLength: 3,
});
const eligibleArb: fc.Arbitrary<EligibleFilter> = fc
  .record({
    state: fc.option(stateArb, { nil: undefined }),
    assignee: assigneeArb,
    labels: labelsArb,
  })
  .map(({ state, assignee, labels }) => ({
    labels,
    ...(state === undefined ? {} : { state }),
    ...(assignee === undefined ? {} : { assignee }),
  }));

const scenarioArb = fc.record({
  eligible: eligibleArb,
  resetState: fc.option(stateArb, { nil: undefined }),
  inProgressState: fc.option(fc.constantFrom("In Progress", "Working"), { nil: undefined }),
  failureMode: fc.constantFrom<"agent_failed" | "thrown_error">("agent_failed", "thrown_error"),
});

describe("property: a failing item is never run twice across two consecutive ticks without human action", () => {
  it("holds for runTick across arbitrary EligibleFilters and resetStates", async () => {
    await fc.assert(
      fc.asyncProperty(
        scenarioArb,
        async ({ eligible, resetState, inProgressState, failureMode }) => {
          const opts = {
            ...(resetState === undefined ? {} : { resetState }),
            ...(inProgressState === undefined ? {} : { inProgressState }),
          };
          const { source } = makeStatefulSource(eligible, opts);
          const store = makeMemoryStore();
          let agentRuns = 0;

          const deps: LoopDeps = {
            repoPath: "/repo",
            source,
            backend: fakeBackend(),
            agent: {
              run: async () => {
                agentRuns++;
                if (failureMode === "thrown_error") {
                  throw new Error("transient crash");
                }
                return { status: "failed", error: "persistent failure" };
              },
            },
            gate: { run: async () => ({ passed: true, steps: [] }) },
            publisher: { openPullRequest: async () => ({ number: 1, url: "https://x/pull/1" }) },
            lock: { acquire: async () => true, release: async () => {} },
            events: store,
            history: store,
          };

          const config = makeConfig(eligible, opts);
          await runTick(deps, config);
          await runTick(deps, config);

          expect(agentRuns).toBe(1);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("holds for triageTick across arbitrary EligibleFilters and resetStates", async () => {
    await fc.assert(
      fc.asyncProperty(
        scenarioArb,
        async ({ eligible, resetState, inProgressState, failureMode }) => {
          const opts = {
            ...(resetState === undefined ? {} : { resetState }),
            ...(inProgressState === undefined ? {} : { inProgressState }),
          };
          const { source } = makeStatefulSource(eligible, opts);
          const store = makeMemoryStore();
          let agentRuns = 0;

          const deps: TriageDeps = {
            repoPath: "/repo",
            source,
            backend: fakeBackend(),
            agent: {
              run: async () => {
                agentRuns++;
                if (failureMode === "thrown_error") {
                  throw new Error("transient crash");
                }
                return { status: "failed", error: "persistent failure" };
              },
            },
            lock: { acquire: async () => true, release: async () => {} },
            events: store,
            history: store,
          };

          const config = makeConfig(eligible, opts);
          await triageTick(deps, config);
          await triageTick(deps, config);

          expect(agentRuns).toBe(1);
        },
      ),
      { numRuns: 50 },
    );
  });
});
