import { describe, expect, it } from "vitest";

import { describeStalledUpdate, diagnoseStalledUpdate } from "../../src/cli/update-diagnosis.js";

/**
 * Tests written from the TJ-1633 spec only.
 *
 * The spec deliberately does not pin wording, so every assertion here is about
 * the concepts it names: which versions appear, whether an install command
 * appears, whether the locations appear, and whether the "more than one node
 * version" claim appears. Nothing below asserts a verbatim sentence.
 */

const CURRENT = "1.2.3";
const WANTED = "2.0.0";

const SAME_PREFIX = {
  npmRoot: "/usr/local/lib/node_modules",
  which: "/usr/local/bin/ghostrail",
};

const NVM_SAME_PREFIX = {
  npmRoot: "/home/timothy/.nvm/versions/node/v24.16.0/lib/node_modules",
  which: "/home/timothy/.nvm/versions/node/v24.16.0/bin/ghostrail",
};

const DIFFERENT_PREFIX = {
  npmRoot: "/usr/local/lib/node_modules",
  which: "/home/timothy/.nvm/versions/node/v24.16.0/bin/ghostrail",
};

function join(lines: string[]): string {
  return lines.join("\n");
}

function mentionsAnotherNodeVersion(text: string): boolean {
  return (
    /more than one node/i.test(text) ||
    /multiple node/i.test(text) ||
    /(another|second|other) node/i.test(text) ||
    /two node/i.test(text) ||
    /node version/i.test(text)
  );
}

function readsAsSuccess(text: string): boolean {
  return /\bsucce(ss|ssful|ssfully|eded)\b/i.test(text) || /\bup[\s-]?to[\s-]?date\b/i.test(text);
}

describe("diagnoseStalledUpdate", () => {
  it("calls two paths under one prefix stale-registry, not split-install", () => {
    expect(diagnoseStalledUpdate(SAME_PREFIX)).toEqual({ kind: "stale-registry" });
  });

  it("calls the nvm layout from the bug report stale-registry", () => {
    expect(diagnoseStalledUpdate(NVM_SAME_PREFIX)).toEqual({ kind: "stale-registry" });
  });

  it("treats <p>/lib/node_modules and <p>/bin/ghostrail as one prefix for any <p>", () => {
    const prefixes = [
      "",
      "/usr",
      "/usr/local",
      "/opt/homebrew",
      "/home/timothy/.nvm/versions/node/v24.16.0",
      "/a/b/c/d/e/f/g",
      "/prefix with spaces",
      "relative/prefix",
    ];
    for (const prefix of prefixes) {
      const result = diagnoseStalledUpdate({
        npmRoot: `${prefix}/lib/node_modules`,
        which: `${prefix}/bin/ghostrail`,
      });
      expect(result, `prefix ${JSON.stringify(prefix)}`).toEqual({
        kind: "stale-registry",
      });
    }
  });

  it("calls two paths under different prefixes split-install", () => {
    expect(diagnoseStalledUpdate(DIFFERENT_PREFIX)).toEqual({ kind: "split-install" });
    expect(
      diagnoseStalledUpdate({
        npmRoot: "/opt/homebrew/lib/node_modules",
        which: "/usr/local/bin/ghostrail",
      }),
    ).toEqual({ kind: "split-install" });
  });

  it("returns unknown when npmRoot is missing", () => {
    expect(diagnoseStalledUpdate({ which: "/usr/local/bin/ghostrail" })).toEqual({
      kind: "unknown",
    });
  });

  it("returns unknown when which is missing", () => {
    expect(diagnoseStalledUpdate({ npmRoot: "/usr/local/lib/node_modules" })).toEqual({
      kind: "unknown",
    });
  });

  it("returns unknown when both locations are missing", () => {
    expect(diagnoseStalledUpdate({})).toEqual({ kind: "unknown" });
  });

  it("never throws, for any strings, including ones that are not paths", () => {
    const oddities = [
      "",
      " ",
      "/",
      "//",
      ".",
      "..",
      "ghostrail",
      "not a path at all",
      "C:\\Program Files\\nodejs\\node_modules",
      "\u0000",
      "a".repeat(5000),
      "/lib/node_modules/",
      "🙂/lib/node_modules",
    ];
    for (const npmRoot of oddities) {
      for (const which of oddities) {
        expect(() => diagnoseStalledUpdate({ npmRoot, which })).not.toThrow();
        const kind = diagnoseStalledUpdate({ npmRoot, which }).kind;
        expect(["split-install", "stale-registry", "unknown"]).toContain(kind);
      }
    }
  });

  it("is pure: same input, same output, and the input is not mutated", () => {
    const input = { ...SAME_PREFIX };
    const first = diagnoseStalledUpdate(input);
    const second = diagnoseStalledUpdate(input);
    expect(second).toEqual(first);
    expect(input).toEqual(SAME_PREFIX);
  });
});

describe("describeStalledUpdate: invariants for every case", () => {
  const cases: Array<{ name: string; options: Parameters<typeof describeStalledUpdate>[0] }> = [
    {
      name: "stale-registry with wanted",
      options: { current: CURRENT, wanted: WANTED, locations: SAME_PREFIX },
    },
    {
      name: "split-install with wanted",
      options: { current: CURRENT, wanted: WANTED, locations: DIFFERENT_PREFIX },
    },
    {
      name: "unknown with wanted, npmRoot only",
      options: {
        current: CURRENT,
        wanted: WANTED,
        locations: { npmRoot: SAME_PREFIX.npmRoot },
      },
    },
    {
      name: "unknown with wanted, which only",
      options: { current: CURRENT, wanted: WANTED, locations: { which: SAME_PREFIX.which } },
    },
    {
      name: "unknown with wanted, no locations",
      options: { current: CURRENT, wanted: WANTED, locations: {} },
    },
    {
      name: "no wanted, both locations",
      options: { current: CURRENT, locations: SAME_PREFIX },
    },
    {
      name: "no wanted, no locations",
      options: { current: CURRENT, locations: {} },
    },
  ];

  for (const testCase of cases) {
    describe(testCase.name, () => {
      it("returns at least one line, and every line is a string", () => {
        const lines = describeStalledUpdate(testCase.options);
        expect(Array.isArray(lines)).toBe(true);
        expect(lines.length).toBeGreaterThan(0);
        for (const line of lines) {
          expect(typeof line).toBe("string");
        }
      });

      it("emits no line containing a newline", () => {
        for (const line of describeStalledUpdate(testCase.options)) {
          expect(line).not.toMatch(/[\r\n]/);
        }
      });

      it("mentions current", () => {
        expect(join(describeStalledUpdate(testCase.options))).toContain(testCase.options.current);
      });

      it("mentions wanted when there is one", () => {
        const wanted = testCase.options.wanted;
        if (wanted === undefined) return;
        expect(join(describeStalledUpdate(testCase.options))).toContain(wanted);
      });

      it("never reads as a success", () => {
        expect(readsAsSuccess(join(describeStalledUpdate(testCase.options)))).toBe(false);
      });

      it("is pure: same input, same output, input not mutated", () => {
        const snapshot = JSON.stringify(testCase.options);
        const first = describeStalledUpdate(testCase.options);
        const second = describeStalledUpdate(testCase.options);
        expect(second).toEqual(first);
        expect(JSON.stringify(testCase.options)).toBe(snapshot);
      });
    });
  }
});

describe("describeStalledUpdate: stale-registry", () => {
  const options = { current: CURRENT, wanted: WANTED, locations: SAME_PREFIX };

  it("names the installed version and the one that should be", () => {
    const text = join(describeStalledUpdate(options));
    expect(text).toContain(CURRENT);
    expect(text).toContain(WANTED);
  });

  it("says npm resolved the tag from its cache", () => {
    const text = join(describeStalledUpdate(options));
    expect(text).toMatch(/cach/i);
  });

  it("gives an install command pinned to the exact wanted version", () => {
    const lines = describeStalledUpdate(options);
    const command = lines.find((line) => /npm/i.test(line) && line.includes(`@${WANTED}`));
    expect(command, `no pinned install command in:\n${join(lines)}`).toBeDefined();
    if (command === undefined) return;
    expect(command).toMatch(/\b(install|i|add)\b/);
  });

  it("makes that install command a global one", () => {
    const lines = describeStalledUpdate(options);
    const command = lines.find((line) => /npm/i.test(line) && line.includes(`@${WANTED}`));
    expect(command, `no pinned install command in:\n${join(lines)}`).toBeDefined();
    if (command === undefined) return;
    expect(command).toMatch(/(^|\s)(-g|--global|--location=global)(\s|$)/);
  });

  it("prints neither location", () => {
    const text = join(describeStalledUpdate(options));
    expect(text).not.toContain(SAME_PREFIX.npmRoot);
    expect(text).not.toContain(SAME_PREFIX.which);
    expect(text).not.toContain("/lib/node_modules");
    expect(text).not.toContain("/bin/ghostrail");
  });

  it("prints neither location for the nvm layout from the bug report", () => {
    const text = join(
      describeStalledUpdate({ current: CURRENT, wanted: WANTED, locations: NVM_SAME_PREFIX }),
    );
    expect(text).not.toContain(NVM_SAME_PREFIX.npmRoot);
    expect(text).not.toContain(NVM_SAME_PREFIX.which);
  });

  it("does not mention more than one node version", () => {
    expect(mentionsAnotherNodeVersion(join(describeStalledUpdate(options)))).toBe(false);
  });

  it("does not claim the two locations disagree", () => {
    const text = join(describeStalledUpdate(options));
    expect(text).not.toMatch(/disagree/i);
    expect(text).not.toMatch(/went somewhere else/i);
  });

  it("holds for a root prefix, where the prefix is empty", () => {
    const lines = describeStalledUpdate({
      current: CURRENT,
      wanted: WANTED,
      locations: { npmRoot: "/lib/node_modules", which: "/bin/ghostrail" },
    });
    const text = join(lines);
    expect(text).toContain(CURRENT);
    expect(text).toContain(WANTED);
    expect(text).not.toContain("/lib/node_modules");
    expect(text).not.toContain("/bin/ghostrail");
    expect(mentionsAnotherNodeVersion(text)).toBe(false);
  });
});

describe("describeStalledUpdate: split-install", () => {
  const options = { current: CURRENT, wanted: WANTED, locations: DIFFERENT_PREFIX };

  it("includes both locations", () => {
    const text = join(describeStalledUpdate(options));
    expect(text).toContain(DIFFERENT_PREFIX.npmRoot);
    expect(text).toContain(DIFFERENT_PREFIX.which);
  });

  it("states plainly that they disagree, without hedging on the condition", () => {
    const text = join(describeStalledUpdate(options));
    expect(text).toMatch(/disagree|different|do not match|don't match|elsewhere|somewhere else/i);
    expect(text).not.toMatch(/if those disagree/i);
  });

  it("mentions both versions", () => {
    const text = join(describeStalledUpdate(options));
    expect(text).toContain(CURRENT);
    expect(text).toContain(WANTED);
  });
});

describe("describeStalledUpdate: unknown with a known wanted", () => {
  it("gives the npmRoot when only that is known, and keeps the conditional wording", () => {
    const text = join(
      describeStalledUpdate({
        current: CURRENT,
        wanted: WANTED,
        locations: { npmRoot: SAME_PREFIX.npmRoot },
      }),
    );
    expect(text).toContain(SAME_PREFIX.npmRoot);
    expect(text).toMatch(/\bif\b[^\n]*disagree/i);
  });

  it("gives the which path when only that is known, and keeps the conditional wording", () => {
    const text = join(
      describeStalledUpdate({
        current: CURRENT,
        wanted: WANTED,
        locations: { which: SAME_PREFIX.which },
      }),
    );
    expect(text).toContain(SAME_PREFIX.which);
    expect(text).toMatch(/\bif\b[^\n]*disagree/i);
  });

  it("still names both versions when no location is known", () => {
    const text = join(describeStalledUpdate({ current: CURRENT, wanted: WANTED, locations: {} }));
    expect(text).toContain(CURRENT);
    expect(text).toContain(WANTED);
  });
});

describe("describeStalledUpdate: wanted is absent", () => {
  const options = { current: CURRENT, locations: SAME_PREFIX };

  it("says the latest version could not be determined", () => {
    const text = join(describeStalledUpdate(options));
    expect(text).toMatch(/latest/i);
    expect(text).toMatch(/could\s?n[o']t|could not|unable|unknown|failed to (determine|resolve)/i);
  });

  it("gives the locations even though they agree", () => {
    const text = join(describeStalledUpdate(options));
    expect(text).toContain(SAME_PREFIX.npmRoot);
    expect(text).toContain(SAME_PREFIX.which);
  });

  it("hedges with the conditional wording rather than asserting a split install", () => {
    const text = join(describeStalledUpdate(options));
    expect(text).toMatch(/\bif\b[^\n]*disagree/i);
  });

  it("mentions current", () => {
    expect(join(describeStalledUpdate(options))).toContain(CURRENT);
  });
});

describe("describeStalledUpdate: never throws", () => {
  it("survives empty strings, non-path strings, and empty versions", () => {
    const versions = ["", "1.2.3", "0.0.0-alpha.1+build.7", "not a version", " "];
    const locationSets: Array<{ npmRoot?: string; which?: string }> = [
      {},
      { npmRoot: "" },
      { which: "" },
      { npmRoot: "", which: "" },
      { npmRoot: "/", which: "/" },
      { npmRoot: ".", which: ".." },
      { npmRoot: "ghostrail", which: "ghostrail" },
      { npmRoot: "C:\\nodejs\\node_modules", which: "C:\\nodejs\\ghostrail.cmd" },
      { npmRoot: "a".repeat(3000), which: "b".repeat(3000) },
    ];
    for (const current of versions) {
      for (const wanted of [undefined, ...versions]) {
        for (const locations of locationSets) {
          expect(() => describeStalledUpdate({ current, wanted, locations })).not.toThrow();
          const lines = describeStalledUpdate({ current, wanted, locations });
          expect(lines.length).toBeGreaterThan(0);
          for (const line of lines) {
            expect(line).not.toMatch(/[\r\n]/);
          }
        }
      }
    }
  });

  it("returns lines with no trailing newline characters", () => {
    const lines = describeStalledUpdate({
      current: CURRENT,
      wanted: WANTED,
      locations: DIFFERENT_PREFIX,
    });
    const first = lines[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    expect(first.endsWith("\n")).toBe(false);
  });
});
