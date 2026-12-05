import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { concurrencyAdvice } from "../../src/loop/advice.js";

/**
 * Property tests for `concurrencyAdvice`, derived only from the spec
 * (TJ-1588, under TJ-1579). The spec deliberately does not pin wording, so
 * every assertion here is about the presence or absence of a *concept*.
 */

type Config = Parameters<typeof concurrencyAdvice>[0];
type Backend = Config["backend"];
type BackendKind = Backend["kind"];

const RUNS = { seed: 42, numRuns: 100 } as const;

/** Backends the spec says clone fresh per run, so nothing is shared. */
const CLONING_BACKENDS = ["container"] as const;

const shortText = fc.string({
  unit: fc.constantFrom("a", "b", "c", "x", "y", "z", "-", "_"),
  maxLength: 12,
});

const eligibleArb = fc.record({
  state: fc.option(shortText, { nil: undefined }),
  labels: fc.array(shortText, { maxLength: 3 }),
  assignee: fc.option(fc.constantFrom("unassigned", "me", "someone@example.com"), {
    nil: undefined,
  }),
});

interface ConfigParts {
  concurrency: number;
  backendKind: BackendKind;
  managedCheckout: boolean;
}

function makeConfigArb(parts: fc.Arbitrary<ConfigParts>): fc.Arbitrary<Config> {
  return fc
    .tuple(
      parts,
      fc.record({
        name: shortText,
        baseBranch: fc.constantFrom("main", "master", "trunk"),
        source: fc.option(fc.constantFrom("git@example.com:o/r.git", "/srv/repo"), {
          nil: undefined,
        }),
      }),
      fc.record({
        team: shortText,
        project: fc.option(shortText, { nil: undefined }),
        eligible: eligibleArb,
      }),
      fc.record({
        kind: fc.constantFrom("claude-code", "antigravity", "muse", "codex"),
        prompt: fc.constantFrom("prompts/run.md", "run.md"),
        allowedTools: fc.array(fc.constantFrom("Bash", "Read", "Write"), { maxLength: 3 }),
      }),
      fc.record({
        maxItemsPerRun: fc.integer({ min: 1, max: 50 }),
        budgetUsdPerItem: fc.double({ min: 0, max: 100, noNaN: true }),
        timeoutMs: fc.integer({ min: 0, max: 3_600_000 }),
        maxCostUsdPerRun: fc.double({ min: 0, max: 1000, noNaN: true }),
        claimTtlMs: fc.integer({ min: 0, max: 7_200_000 }),
      }),
      fc.record({
        openPr: fc.boolean(),
        draft: fc.boolean(),
        autoMerge: fc.boolean(),
        branchPrefix: fc.constantFrom("ghostrail/", "gr/"),
        commitType: fc.constantFrom("feat", "fix", "chore"),
      }),
      fc.record({
        commands: fc.array(fc.constantFrom("pnpm install", "pnpm test", "cargo build"), {
          maxLength: 3,
        }),
      }),
      fc.array(shortText, { maxLength: 3 }),
      fc.option(fc.constantFrom("container-image:1", "node:22"), { nil: undefined }),
    )
    .map(([p, factory, source, agent, guard, output, gate, artifacts, image]) => {
      const config = {
        factory,
        source: { kind: "linear", ...source },
        agent,
        backend: { kind: p.backendKind, image, managedCheckout: p.managedCheckout },
        gate,
        guardrails: { ...guard, concurrency: p.concurrency },
        output,
        artifacts,
      };
      return config as unknown as Config;
    });
}

const anyBackendKind: fc.Arbitrary<BackendKind> = fc.constantFrom(
  "local-worktree",
  "container",
) as fc.Arbitrary<BackendKind>;

/** Includes kinds this code has never heard of; the spec says it must not throw. */
const unexpectedBackendKind: fc.Arbitrary<BackendKind> = fc.oneof(
  fc.constantFrom("local-worktree", "container", "", "LOCAL-WORKTREE", "firecracker", "nomad"),
  shortText,
) as fc.Arbitrary<BackendKind>;

const worktreeConcurrent = makeConfigArb(
  fc.record({
    concurrency: fc.integer({ min: 2, max: 64 }),
    backendKind: fc.constant("local-worktree" as BackendKind),
    managedCheckout: fc.boolean(),
  }),
);

function adviceOf(config: Config): string {
  const advice = concurrencyAdvice(config);
  expect(advice, "expected advice for concurrent local-worktree").toBeTypeOf("string");
  return typeof advice === "string" ? advice : "";
}

// Concept detectors. Loose on wording, strict on the idea being present.
const mentionsToolCaches = (s: string): boolean => /cach/i.test(s);
const mentionsMachineLoad = (s: string): boolean =>
  /machine|host|cpu|memory|ram|load|resource|hardware/i.test(s);
const mentionsContainerAlternative = (s: string): boolean => /container/i.test(s);
const mentionsObjectStore = (s: string): boolean =>
  /object\s*(store|database|db)|shared\s+objects|\bgit\s+gc\b/i.test(s);

describe("concurrencyAdvice (property)", () => {
  it("returns undefined whenever concurrency is 1 or less, on any backend", () => {
    fc.assert(
      fc.property(
        makeConfigArb(
          fc.record({
            concurrency: fc.integer({ min: -1000, max: 1 }),
            backendKind: unexpectedBackendKind,
            managedCheckout: fc.boolean(),
          }),
        ),
        (config) => {
          expect(concurrencyAdvice(config)).toBeUndefined();
        },
      ),
      RUNS,
    );
  });

  it("returns undefined at the boundary values 1, 0, and negative concurrency", () => {
    fc.assert(
      fc.property(
        makeConfigArb(
          fc.record({
            concurrency: fc.constantFrom(1, 0, -1, -2, Number.MIN_SAFE_INTEGER),
            backendKind: anyBackendKind,
            managedCheckout: fc.boolean(),
          }),
        ),
        (config) => {
          expect(concurrencyAdvice(config)).toBeUndefined();
        },
      ),
      RUNS,
    );
  });

  it("returns undefined for a backend that clones per run, at any concurrency", () => {
    fc.assert(
      fc.property(
        makeConfigArb(
          fc.record({
            concurrency: fc.integer({ min: -5, max: 64 }),
            backendKind: fc.constantFrom(...CLONING_BACKENDS) as fc.Arbitrary<BackendKind>,
            managedCheckout: fc.boolean(),
          }),
        ),
        (config) => {
          expect(concurrencyAdvice(config)).toBeUndefined();
        },
      ),
      RUNS,
    );
  });

  it("returns advice for local-worktree above 1", () => {
    fc.assert(
      fc.property(worktreeConcurrent, (config) => {
        const advice = concurrencyAdvice(config);
        expect(advice).toBeTypeOf("string");
        expect((advice ?? "").trim().length).toBeGreaterThan(0);
      }),
      RUNS,
    );
  });

  it("names tool caches and machine load whenever advice is returned", () => {
    fc.assert(
      fc.property(worktreeConcurrent, (config) => {
        const advice = adviceOf(config);
        expect(mentionsToolCaches(advice), `no tool-cache concept in: ${advice}`).toBe(true);
        expect(mentionsMachineLoad(advice), `no machine-load concept in: ${advice}`).toBe(true);
      }),
      RUNS,
    );
  });

  it("names the container backend as the alternative whenever advice is returned", () => {
    fc.assert(
      fc.property(worktreeConcurrent, (config) => {
        const advice = adviceOf(config);
        expect(mentionsContainerAlternative(advice), `no alternative named in: ${advice}`).toBe(
          true,
        );
      }),
      RUNS,
    );
  });

  it("is a single line with no newline and no trailing newline", () => {
    fc.assert(
      fc.property(worktreeConcurrent, (config) => {
        const advice = adviceOf(config);
        expect(advice).not.toMatch(/[\n\r]/);
        expect(advice).toBe(advice.replace(/\s+$/, ""));
      }),
      RUNS,
    );
  });

  it("names the shared object store when managed_checkout is off", () => {
    fc.assert(
      fc.property(
        makeConfigArb(
          fc.record({
            concurrency: fc.integer({ min: 2, max: 64 }),
            backendKind: fc.constant("local-worktree" as BackendKind),
            managedCheckout: fc.constant(false),
          }),
        ),
        (config) => {
          const advice = adviceOf(config);
          expect(mentionsObjectStore(advice), `no object-store concept in: ${advice}`).toBe(true);
        },
      ),
      RUNS,
    );
  });

  it("never names a shared object store when managed_checkout is on", () => {
    fc.assert(
      fc.property(
        makeConfigArb(
          fc.record({
            concurrency: fc.integer({ min: 2, max: 64 }),
            backendKind: fc.constant("local-worktree" as BackendKind),
            managedCheckout: fc.constant(true),
          }),
        ),
        (config) => {
          const advice = adviceOf(config);
          expect(
            mentionsObjectStore(advice),
            `object store named despite managed checkout: ${advice}`,
          ).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it("never throws for any config, including unexpected backend kinds", () => {
    fc.assert(
      fc.property(
        makeConfigArb(
          fc.record({
            concurrency: fc.oneof(
              fc.integer({ min: -1000, max: 1000 }),
              fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1.5),
            ),
            backendKind: unexpectedBackendKind,
            managedCheckout: fc.boolean(),
          }),
        ),
        (config) => {
          expect(() => concurrencyAdvice(config)).not.toThrow();
        },
      ),
      RUNS,
    );
  });

  it("never returns a string containing a newline, for any config", () => {
    fc.assert(
      fc.property(
        makeConfigArb(
          fc.record({
            concurrency: fc.integer({ min: -5, max: 64 }),
            backendKind: unexpectedBackendKind,
            managedCheckout: fc.boolean(),
          }),
        ),
        (config) => {
          const advice = concurrencyAdvice(config);
          if (typeof advice === "string") {
            expect(advice).not.toMatch(/[\n\r]/);
          }
        },
      ),
      RUNS,
    );
  });

  it("is pure: the same config always yields the same result", () => {
    fc.assert(
      fc.property(
        makeConfigArb(
          fc.record({
            concurrency: fc.integer({ min: -5, max: 64 }),
            backendKind: unexpectedBackendKind,
            managedCheckout: fc.boolean(),
          }),
        ),
        (config) => {
          const first = concurrencyAdvice(config);
          const second = concurrencyAdvice(config);
          const third = concurrencyAdvice(structuredClone(config) as Config);
          expect(second).toStrictEqual(first);
          expect(third).toStrictEqual(first);
        },
      ),
      RUNS,
    );
  });

  it("depends on nothing but concurrency, backend kind, and managed_checkout", () => {
    fc.assert(
      fc.property(
        fc.record({
          concurrency: fc.integer({ min: -5, max: 64 }),
          backendKind: unexpectedBackendKind,
          managedCheckout: fc.boolean(),
        }),
        makeConfigArb(
          fc.record({
            concurrency: fc.constant(1),
            backendKind: fc.constant("container" as BackendKind),
            managedCheckout: fc.constant(true),
          }),
        ),
        makeConfigArb(
          fc.record({
            concurrency: fc.constant(1),
            backendKind: fc.constant("container" as BackendKind),
            managedCheckout: fc.constant(true),
          }),
        ),
        (parts, configA, configB) => {
          const a = {
            ...configA,
            backend: {
              ...configA.backend,
              kind: parts.backendKind,
              managedCheckout: parts.managedCheckout,
            },
            guardrails: { ...configA.guardrails, concurrency: parts.concurrency },
          } as Config;
          const b = {
            ...configB,
            backend: {
              ...configB.backend,
              kind: parts.backendKind,
              managedCheckout: parts.managedCheckout,
            },
            guardrails: { ...configB.guardrails, concurrency: parts.concurrency },
          } as Config;
          expect(concurrencyAdvice(a)).toStrictEqual(concurrencyAdvice(b));
        },
      ),
      RUNS,
    );
  });
});
