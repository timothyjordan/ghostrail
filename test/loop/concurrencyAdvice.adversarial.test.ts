import { describe, expect, it } from "vitest";

import type { BackendKind, GhostrailConfig } from "../../src/config/schema.js";
import { concurrencyAdvice } from "../../src/loop/advice.js";

/**
 * Tests are written from the spec for TJ-1588 only:
 *
 * - undefined when `concurrency` is 1 or less
 * - undefined for any backend that clones per run (`container` and relatives)
 * - a warning for `local-worktree` above 1, naming tool caches and machine load
 * - the object store named only when managed checkout is off
 * - the container backend named as the alternative
 * - one line, no trailing newline, pure, never throws
 *
 * The spec deliberately does not pin wording, so assertions look for the
 * concepts it names, not for verbatim strings.
 */

interface Overrides {
  readonly backendKind?: string;
  readonly managedCheckout?: boolean;
  readonly concurrency?: number;
}

function makeConfig(overrides: Overrides = {}): GhostrailConfig {
  const backendKind = overrides.backendKind ?? "local-worktree";
  return {
    factory: {
      name: "ghostrail",
      baseBranch: "main",
    },
    source: {
      kind: "linear" as GhostrailConfig["source"]["kind"],
      team: "TJ",
      eligible: { labels: [] },
    },
    agent: {
      kind: "claude-code",
      prompt: "prompts/build.md",
      allowedTools: ["Read", "Edit"],
    },
    backend: {
      // The spec exercises unexpected backend kinds on purpose, so the string
      // is widened into the declared union here rather than at each call site.
      kind: backendKind as BackendKind,
      managedCheckout: overrides.managedCheckout ?? true,
    },
    gate: {
      commands: ["pnpm install", "pnpm test"],
    },
    guardrails: {
      maxItemsPerRun: 5,
      budgetUsdPerItem: 2,
      timeoutMs: 30 * 60 * 1000,
      maxCostUsdPerRun: 10,
      claimTtlMs: 2 * 60 * 60 * 1000,
      concurrency: overrides.concurrency ?? 1,
    },
    output: {
      openPr: true,
      draft: true,
      autoMerge: false,
      branchPrefix: "ghostrail/",
      commitType: "feat",
    },
    artifacts: [],
  };
}

const CACHE = /cache/i;
const MACHINE = /machine|cpu|memory|ram|load|resource/i;
const CONTAINER = /container/i;
const OBJECT_STORE = /object[\s_-]?store/i;

function adviceFor(overrides: Overrides): string {
  const advice = concurrencyAdvice(makeConfig(overrides));
  expect(advice, "expected advice for these settings").toBeTypeOf("string");
  if (typeof advice !== "string") {
    throw new Error("unreachable: advice is not a string");
  }
  return advice;
}

describe("concurrencyAdvice: silent when nothing overlaps", () => {
  const backends = ["local-worktree", "container"];
  const quietConcurrencies = [1, 0, -1, -5, Number.NEGATIVE_INFINITY];

  for (const backendKind of backends) {
    for (const managedCheckout of [true, false]) {
      for (const concurrency of quietConcurrencies) {
        it(`is undefined at concurrency ${concurrency} on ${backendKind} (managedCheckout=${managedCheckout})`, () => {
          expect(
            concurrencyAdvice(makeConfig({ backendKind, managedCheckout, concurrency })),
          ).toBeUndefined();
        });
      }
    }
  }

  it("is undefined at concurrency 1 even with managed checkout off, the noisiest quiet case", () => {
    expect(
      concurrencyAdvice(
        makeConfig({ backendKind: "local-worktree", managedCheckout: false, concurrency: 1 }),
      ),
    ).toBeUndefined();
  });
});

describe("concurrencyAdvice: silent for backends that clone per run", () => {
  for (const concurrency of [2, 3, 8, 64, 1000]) {
    it(`is undefined on container at concurrency ${concurrency}`, () => {
      expect(
        concurrencyAdvice(makeConfig({ backendKind: "container", concurrency })),
      ).toBeUndefined();
    });
  }

  it("is undefined on container regardless of managedCheckout, which cloning backends ignore", () => {
    for (const managedCheckout of [true, false]) {
      expect(
        concurrencyAdvice(
          makeConfig({ backendKind: "container", managedCheckout, concurrency: 4 }),
        ),
      ).toBeUndefined();
    }
  });
});

describe("concurrencyAdvice: warns for local-worktree above 1", () => {
  it("returns advice at concurrency 2, the first value where runs overlap", () => {
    const advice = adviceFor({ backendKind: "local-worktree", concurrency: 2 });
    expect(advice.length).toBeGreaterThan(0);
  });

  for (const concurrency of [2, 3, 10, 250]) {
    it(`names tool caches, machine load, and the container alternative at concurrency ${concurrency}`, () => {
      const advice = adviceFor({ backendKind: "local-worktree", concurrency });
      expect(advice).toMatch(CACHE);
      expect(advice).toMatch(MACHINE);
      expect(advice).toMatch(CONTAINER);
    });
  }

  it("names caches, machine, and container with managed checkout off too", () => {
    const advice = adviceFor({
      backendKind: "local-worktree",
      managedCheckout: false,
      concurrency: 2,
    });
    expect(advice).toMatch(CACHE);
    expect(advice).toMatch(MACHINE);
    expect(advice).toMatch(CONTAINER);
  });
});

describe("concurrencyAdvice: the object store is conditional on managed checkout", () => {
  it("names the object store when managedCheckout is false", () => {
    const advice = adviceFor({
      backendKind: "local-worktree",
      managedCheckout: false,
      concurrency: 2,
    });
    expect(advice).toMatch(OBJECT_STORE);
  });

  it("must not name the object store when managedCheckout is true", () => {
    const advice = adviceFor({
      backendKind: "local-worktree",
      managedCheckout: true,
      concurrency: 2,
    });
    expect(advice).not.toMatch(OBJECT_STORE);
  });

  it("keeps the object store out of the managed-checkout message at every concurrency", () => {
    for (const concurrency of [2, 5, 99]) {
      const advice = adviceFor({
        backendKind: "local-worktree",
        managedCheckout: true,
        concurrency,
      });
      expect(advice).not.toMatch(OBJECT_STORE);
    }
  });
});

describe("concurrencyAdvice: shape of the returned line", () => {
  const cases: Overrides[] = [
    { backendKind: "local-worktree", managedCheckout: true, concurrency: 2 },
    { backendKind: "local-worktree", managedCheckout: false, concurrency: 2 },
    { backendKind: "local-worktree", managedCheckout: false, concurrency: 32 },
  ];

  for (const overrides of cases) {
    it(`returns a single line with no newline (managedCheckout=${String(overrides.managedCheckout)}, concurrency=${String(overrides.concurrency)})`, () => {
      const advice = adviceFor(overrides);
      expect(advice).not.toContain("\n");
      expect(advice).not.toContain("\r");
      expect(advice.endsWith("\n")).toBe(false);
      const lines = advice.split("\n");
      expect(lines).toHaveLength(1);
      const only = lines[0];
      expect(only).toBeDefined();
      if (only === undefined) {
        throw new Error("unreachable: split always yields one element");
      }
      expect(only).toBe(advice);
    });

    it(`returns non-empty, non-blank text (managedCheckout=${String(overrides.managedCheckout)}, concurrency=${String(overrides.concurrency)})`, () => {
      const advice = adviceFor(overrides);
      expect(advice.trim().length).toBeGreaterThan(0);
    });
  }
});

describe("concurrencyAdvice: purity and determinism", () => {
  it("returns the same string for the same config on repeated calls", () => {
    const config = makeConfig({
      backendKind: "local-worktree",
      managedCheckout: false,
      concurrency: 4,
    });
    const first = concurrencyAdvice(config);
    const second = concurrencyAdvice(config);
    const third = concurrencyAdvice(config);
    expect(second).toBe(first);
    expect(third).toBe(first);
  });

  it("returns the same string for two structurally identical configs", () => {
    const a = concurrencyAdvice(
      makeConfig({ backendKind: "local-worktree", managedCheckout: true, concurrency: 3 }),
    );
    const b = concurrencyAdvice(
      makeConfig({ backendKind: "local-worktree", managedCheckout: true, concurrency: 3 }),
    );
    expect(b).toBe(a);
  });

  it("does not mutate the config it is handed", () => {
    const config = makeConfig({
      backendKind: "local-worktree",
      managedCheckout: false,
      concurrency: 6,
    });
    const before = JSON.stringify(config);
    concurrencyAdvice(config);
    expect(JSON.stringify(config)).toBe(before);
  });
});

describe("concurrencyAdvice: never throws", () => {
  const oddBackends = [
    "container-pool",
    "firecracker",
    "remote-vm",
    "some-future-backend",
    "",
    "LOCAL-WORKTREE",
  ];

  for (const backendKind of oddBackends) {
    for (const concurrency of [0, 1, 2, 16]) {
      it(`does not throw for backend "${backendKind}" at concurrency ${concurrency}`, () => {
        expect(() => concurrencyAdvice(makeConfig({ backendKind, concurrency }))).not.toThrow();
      });
    }
  }

  it("does not throw for extreme concurrency values", () => {
    for (const concurrency of [
      Number.MAX_SAFE_INTEGER,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.NaN,
      1.5,
      0.5,
    ]) {
      expect(() =>
        concurrencyAdvice(makeConfig({ backendKind: "local-worktree", concurrency })),
      ).not.toThrow();
      expect(() =>
        concurrencyAdvice(makeConfig({ backendKind: "container", concurrency })),
      ).not.toThrow();
    }
  });

  it("returns undefined or a single line for any backend kind, never something else", () => {
    for (const backendKind of [...oddBackends, "local-worktree", "container"]) {
      const advice = concurrencyAdvice(makeConfig({ backendKind, concurrency: 4 }));
      if (advice !== undefined) {
        expect(advice).toBeTypeOf("string");
        expect(advice).not.toContain("\n");
      }
    }
  });
});
