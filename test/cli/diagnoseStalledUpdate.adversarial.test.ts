import { describe, expect, it } from "vitest";

import {
  type InstallLocations,
  type StalledUpdate,
  describeStalledUpdate,
  diagnoseStalledUpdate,
} from "../../src/cli/update-diagnosis.js";

/**
 * Tests written against the spec for TJ-1633 only.
 *
 * The spec's core claim: an unchanged version after a "successful" update has
 * more than one explanation, and the two install locations decide which. The
 * prefix is the GRANDPARENT of each path, because `<prefix>/lib/node_modules`
 * and `<prefix>/bin/ghostrail` are siblings.
 */

const KINDS: ReadonlyArray<StalledUpdate["kind"]> = ["split-install", "stale-registry", "unknown"];

function isValidDiagnosis(value: unknown): value is StalledUpdate {
  if (typeof value !== "object" || value === null) return false;
  const kind = (value as { kind?: unknown }).kind;
  return typeof kind === "string" && KINDS.includes(kind as StalledUpdate["kind"]);
}

function joinLines(lines: readonly string[]): string {
  return lines.join("\n");
}

/** Phrasings that would read as "the update worked", which is never true here. */
const SUCCESS_CLAIMS: readonly RegExp[] = [
  /\bsuccessfully\s+(updated|installed|upgraded)\b/i,
  /\bupdate\s+(succeeded|was\s+successful|successful|completed?)\b/i,
  /\byou\s+are\s+now\s+(on|running)\b/i,
  /\bupgraded\s+to\b/i,
];

function expectNeverReadsAsSuccess(lines: readonly string[]): void {
  const text = joinLines(lines);
  for (const claim of SUCCESS_CLAIMS) {
    expect(text).not.toMatch(claim);
  }
}

function expectWellFormedLines(lines: unknown): asserts lines is string[] {
  expect(Array.isArray(lines)).toBe(true);
  const arr = lines as unknown[];
  expect(arr.length).toBeGreaterThanOrEqual(1);
  for (let i = 0; i < arr.length; i += 1) {
    const line = arr[i];
    expect(typeof line).toBe("string");
    if (typeof line !== "string") continue;
    // "as lines without their trailing newlines" / must not emit a line
    // containing a newline.
    expect(line).not.toContain("\n");
    expect(line).not.toContain("\r");
  }
}

const CURRENT = "0.15.0";
const WANTED = "0.15.1";

const SAME_PREFIX: InstallLocations = {
  npmRoot: "/usr/local/lib/node_modules",
  which: "/usr/local/bin/ghostrail",
};

const NVM_SAME_PREFIX: InstallLocations = {
  npmRoot: "/home/timothy/.nvm/versions/node/v24.16.0/lib/node_modules",
  which: "/home/timothy/.nvm/versions/node/v24.16.0/bin/ghostrail",
};

const DIFFERENT_PREFIX: InstallLocations = {
  npmRoot: "/usr/local/lib/node_modules",
  which: "/opt/homebrew/bin/ghostrail",
};

describe("diagnoseStalledUpdate", () => {
  describe("unknown when either location is missing", () => {
    it("returns unknown when both locations are absent", () => {
      expect(diagnoseStalledUpdate({})).toEqual({ kind: "unknown" });
    });

    it("returns unknown when only npmRoot is known", () => {
      expect(diagnoseStalledUpdate({ npmRoot: "/usr/local/lib/node_modules" })).toEqual({
        kind: "unknown",
      });
    });

    it("returns unknown when only which is known", () => {
      expect(diagnoseStalledUpdate({ which: "/usr/local/bin/ghostrail" })).toEqual({
        kind: "unknown",
      });
    });

    it("returns unknown when a location is explicitly undefined", () => {
      expect(
        diagnoseStalledUpdate({
          npmRoot: "/usr/local/lib/node_modules",
          which: undefined,
        }),
      ).toEqual({ kind: "unknown" });
      expect(
        diagnoseStalledUpdate({
          npmRoot: undefined,
          which: "/usr/local/bin/ghostrail",
        }),
      ).toEqual({ kind: "unknown" });
    });
  });

  describe("stale-registry when the two share a prefix", () => {
    it("does not call a healthy /usr/local install a split one", () => {
      expect(diagnoseStalledUpdate(SAME_PREFIX)).toEqual({
        kind: "stale-registry",
      });
    });

    it("diagnoses the reported nvm layout from TJ-1633 as stale-registry", () => {
      expect(diagnoseStalledUpdate(NVM_SAME_PREFIX)).toEqual({
        kind: "stale-registry",
      });
    });

    it("treats <p>/lib/node_modules and <p>/bin/ghostrail as one prefix for any <p>", () => {
      const prefixes = [
        "/usr",
        "/usr/local",
        "/opt/homebrew",
        "/home/timothy/.nvm/versions/node/v24.16.0",
        "/a/b/c/d/e/f/g",
        "relative",
        "./rel",
        "../up",
        "/spaced dir/with space",
        "/weird!@#$%^&*()",
        "/trailing.dots...",
        "",
      ];
      for (const prefix of prefixes) {
        const locations: InstallLocations = {
          npmRoot: `${prefix}/lib/node_modules`,
          which: `${prefix}/bin/ghostrail`,
        };
        expect(diagnoseStalledUpdate(locations)).toEqual({
          kind: "stale-registry",
        });
      }
    });

    it("must not diagnose split-install when the two prefixes match", () => {
      for (const locations of [SAME_PREFIX, NVM_SAME_PREFIX]) {
        expect(diagnoseStalledUpdate(locations).kind).not.toBe("split-install");
      }
    });
  });

  describe("split-install when the prefixes differ", () => {
    it("diagnoses npm root and binary under different prefixes", () => {
      expect(diagnoseStalledUpdate(DIFFERENT_PREFIX)).toEqual({
        kind: "split-install",
      });
    });

    it("diagnoses two different node versions as a split install", () => {
      expect(
        diagnoseStalledUpdate({
          npmRoot: "/home/timothy/.nvm/versions/node/v20.11.0/lib/node_modules",
          which: "/home/timothy/.nvm/versions/node/v24.16.0/bin/ghostrail",
        }),
      ).toEqual({ kind: "split-install" });
    });

    it("diagnoses a system npm against a homebrew binary as a split install", () => {
      expect(
        diagnoseStalledUpdate({
          npmRoot: "/usr/lib/node_modules",
          which: "/usr/local/bin/ghostrail",
        }),
      ).toEqual({ kind: "split-install" });
    });
  });

  describe("total and pure", () => {
    const oddInputs: InstallLocations[] = [
      {},
      { npmRoot: "", which: "" },
      { npmRoot: "", which: "/usr/local/bin/ghostrail" },
      { npmRoot: "/usr/local/lib/node_modules", which: "" },
      { npmRoot: "hello", which: "world" },
      { npmRoot: "/", which: "/" },
      { npmRoot: "//", which: "//" },
      { npmRoot: "///a///b///c", which: "///a///b///d" },
      { npmRoot: "node_modules", which: "ghostrail" },
      { npmRoot: "   ", which: "\t" },
      { npmRoot: "C:\\Users\\t\\node_modules", which: "C:\\Users\\t\\ghostrail" },
      { npmRoot: "a".repeat(5000), which: "b".repeat(5000) },
      { npmRoot: "🙂/lib/node_modules", which: "🙂/bin/ghostrail" },
      { npmRoot: "/usr/local/lib/node_modules/", which: "/usr/local/bin/ghostrail" },
    ];

    it("never throws, for any strings, including ones that are not paths", () => {
      for (const locations of oddInputs) {
        expect(() => diagnoseStalledUpdate(locations)).not.toThrow();
      }
    });

    it("always returns one of the three declared kinds", () => {
      for (const locations of oddInputs) {
        expect(isValidDiagnosis(diagnoseStalledUpdate(locations))).toBe(true);
      }
    });

    it("is deterministic: the same input always yields the same output", () => {
      const all = [...oddInputs, SAME_PREFIX, NVM_SAME_PREFIX, DIFFERENT_PREFIX];
      for (const locations of all) {
        const first = diagnoseStalledUpdate(locations);
        const second = diagnoseStalledUpdate({ ...locations });
        expect(second).toEqual(first);
      }
    });

    it("does not mutate the locations it is given", () => {
      const locations: InstallLocations = { ...SAME_PREFIX };
      diagnoseStalledUpdate(locations);
      expect(locations).toEqual(SAME_PREFIX);
    });
  });
});

describe("describeStalledUpdate", () => {
  describe("always", () => {
    const cases: Array<{
      current: string;
      wanted?: string;
      locations: InstallLocations;
    }> = [
      { current: CURRENT, wanted: WANTED, locations: SAME_PREFIX },
      { current: CURRENT, wanted: WANTED, locations: NVM_SAME_PREFIX },
      { current: CURRENT, wanted: WANTED, locations: DIFFERENT_PREFIX },
      { current: CURRENT, wanted: WANTED, locations: {} },
      {
        current: CURRENT,
        wanted: WANTED,
        locations: { npmRoot: "/usr/local/lib/node_modules" },
      },
      {
        current: CURRENT,
        wanted: WANTED,
        locations: { which: "/usr/local/bin/ghostrail" },
      },
      { current: CURRENT, locations: SAME_PREFIX },
      { current: CURRENT, locations: DIFFERENT_PREFIX },
      { current: CURRENT, locations: {} },
      { current: CURRENT, wanted: CURRENT, locations: SAME_PREFIX },
      { current: "", wanted: "", locations: { npmRoot: "", which: "" } },
      { current: "not-a-version", locations: { npmRoot: "x", which: "y" } },
    ];

    it("returns at least one line, always", () => {
      for (const options of cases) {
        const lines = describeStalledUpdate(options);
        expectWellFormedLines(lines);
      }
    });

    it("never emits a line containing a newline", () => {
      for (const options of cases) {
        for (const line of describeStalledUpdate(options)) {
          expect(line).not.toContain("\n");
        }
      }
    });

    it("never reads as a success", () => {
      for (const options of cases) {
        expectNeverReadsAsSuccess(describeStalledUpdate(options));
      }
    });

    it("mentions current in every description", () => {
      for (const options of cases) {
        if (options.current === "") continue;
        const text = joinLines(describeStalledUpdate(options));
        expect(text).toContain(options.current);
      }
    });

    it("mentions wanted in every description that has one", () => {
      for (const options of cases) {
        const wanted = options.wanted;
        if (wanted === undefined || wanted === "") continue;
        const text = joinLines(describeStalledUpdate(options));
        expect(text).toContain(wanted);
      }
    });

    it("never throws, including for empty and non-path strings", () => {
      const hostile: Array<{
        current: string;
        wanted?: string;
        locations: InstallLocations;
      }> = [
        ...cases,
        { current: "", locations: {} },
        { current: "", wanted: "", locations: {} },
        { current: "0", wanted: "0", locations: { npmRoot: "/", which: "/" } },
        {
          current: "1.0.0",
          wanted: "1.0.1",
          locations: { npmRoot: "a".repeat(2000), which: "b".repeat(2000) },
        },
      ];
      for (const options of hostile) {
        expect(() => describeStalledUpdate(options)).not.toThrow();
      }
    });

    it("is pure: the same input always yields the same lines", () => {
      for (const options of cases) {
        const first = describeStalledUpdate(options);
        const second = describeStalledUpdate({
          ...options,
          locations: { ...options.locations },
        });
        expect(second).toEqual(first);
      }
    });
  });

  describe("when wanted is absent", () => {
    it("says the latest version could not be determined", () => {
      const text = joinLines(
        describeStalledUpdate({ current: CURRENT, locations: SAME_PREFIX }),
      ).toLowerCase();
      expect(text).toContain("latest");
      expect(text).toMatch(/(could\s*n[o']?t|cannot|can't|unable\s+to|failed\s+to)/);
      expect(text).toMatch(/determin|resolv|find|learn|know/);
    });

    it("gives the locations even though the prefixes agree", () => {
      const text = joinLines(describeStalledUpdate({ current: CURRENT, locations: SAME_PREFIX }));
      const npmRoot = SAME_PREFIX.npmRoot;
      const which = SAME_PREFIX.which;
      expect(npmRoot).toBeDefined();
      expect(which).toBeDefined();
      if (npmRoot !== undefined) expect(text).toContain(npmRoot);
      if (which !== undefined) expect(text).toContain(which);
    });

    it('hedges with the conditional "if those disagree" wording', () => {
      const text = joinLines(describeStalledUpdate({ current: CURRENT, locations: SAME_PREFIX }));
      expect(text.toLowerCase()).toContain("if those disagree");
    });

    it("still mentions current and never claims success", () => {
      const lines = describeStalledUpdate({
        current: CURRENT,
        locations: DIFFERENT_PREFIX,
      });
      expectWellFormedLines(lines);
      expect(joinLines(lines)).toContain(CURRENT);
      expectNeverReadsAsSuccess(lines);
    });
  });

  describe("for stale-registry (same prefix, wanted known)", () => {
    const lines = describeStalledUpdate({
      current: CURRENT,
      wanted: WANTED,
      locations: SAME_PREFIX,
    });
    const text = joinLines(lines);

    it("is the case the locations select", () => {
      expect(diagnoseStalledUpdate(SAME_PREFIX)).toEqual({
        kind: "stale-registry",
      });
    });

    it("names the version that is installed and the one that should be", () => {
      expect(text).toContain(CURRENT);
      expect(text).toContain(WANTED);
    });

    it("says npm resolved the tag from its cache", () => {
      expect(text.toLowerCase()).toContain("cach");
      expect(text.toLowerCase()).toContain("npm");
    });

    it("gives the exact-version install command", () => {
      const command = lines.find(
        (line) =>
          /\bnpm\b/.test(line) &&
          /\b(install|i)\b/.test(line) &&
          line.includes(`ghostrail@${WANTED}`),
      );
      expect(command, `no exact-version install command in: ${text}`).toBeDefined();
      if (command !== undefined) {
        expect(command).toMatch(/(^|\s)-g(\s|$)|--global/);
      }
    });

    it("must not print a location", () => {
      const npmRoot = SAME_PREFIX.npmRoot;
      const which = SAME_PREFIX.which;
      if (npmRoot !== undefined) expect(text).not.toContain(npmRoot);
      if (which !== undefined) expect(text).not.toContain(which);
      expect(text).not.toContain("/usr/local/lib");
      expect(text).not.toContain("/usr/local/bin");
      expect(text).not.toContain("node_modules");
    });

    it("must not mention more than one node version", () => {
      const lower = text.toLowerCase();
      expect(lower).not.toContain("node version");
      expect(lower).not.toContain("more than one node");
      expect(lower).not.toContain("two node");
      expect(lower).not.toContain("second node");
      expect(lower).not.toContain("another node");
    });

    it("does not hedge with the conditional that made the original message wrong", () => {
      expect(text.toLowerCase()).not.toContain("if those disagree");
    });

    it("holds for the nvm layout from the bug report too", () => {
      const nvmLines = describeStalledUpdate({
        current: CURRENT,
        wanted: WANTED,
        locations: NVM_SAME_PREFIX,
      });
      const nvmText = joinLines(nvmLines);
      expectWellFormedLines(nvmLines);
      expect(nvmText).toContain(CURRENT);
      expect(nvmText).toContain(WANTED);
      const npmRoot = NVM_SAME_PREFIX.npmRoot;
      const which = NVM_SAME_PREFIX.which;
      if (npmRoot !== undefined) expect(nvmText).not.toContain(npmRoot);
      if (which !== undefined) expect(nvmText).not.toContain(which);
      expect(nvmText.toLowerCase()).not.toContain("node version");
    });

    it("never reads as a success", () => {
      expectNeverReadsAsSuccess(lines);
    });
  });

  describe("for split-install (different prefixes, wanted known)", () => {
    const lines = describeStalledUpdate({
      current: CURRENT,
      wanted: WANTED,
      locations: DIFFERENT_PREFIX,
    });
    const text = joinLines(lines);

    it("is the case the locations select", () => {
      expect(diagnoseStalledUpdate(DIFFERENT_PREFIX)).toEqual({
        kind: "split-install",
      });
    });

    it("includes both locations", () => {
      const npmRoot = DIFFERENT_PREFIX.npmRoot;
      const which = DIFFERENT_PREFIX.which;
      expect(npmRoot).toBeDefined();
      expect(which).toBeDefined();
      if (npmRoot !== undefined) expect(text).toContain(npmRoot);
      if (which !== undefined) expect(text).toContain(which);
    });

    it("states plainly that they disagree, not conditionally", () => {
      expect(text.toLowerCase()).toContain("disagree");
      expect(text.toLowerCase()).not.toContain("if those disagree");
    });

    it("mentions both versions", () => {
      expect(text).toContain(CURRENT);
      expect(text).toContain(WANTED);
    });

    it("never reads as a success", () => {
      expectNeverReadsAsSuccess(lines);
    });
  });

  describe("for unknown with a known wanted", () => {
    it("gives npmRoot when that is the only location known", () => {
      const locations: InstallLocations = {
        npmRoot: "/usr/local/lib/node_modules",
      };
      expect(diagnoseStalledUpdate(locations)).toEqual({ kind: "unknown" });
      const lines = describeStalledUpdate({
        current: CURRENT,
        wanted: WANTED,
        locations,
      });
      expectWellFormedLines(lines);
      const text = joinLines(lines);
      const npmRoot = locations.npmRoot;
      if (npmRoot !== undefined) expect(text).toContain(npmRoot);
      expect(text.toLowerCase()).toContain("if those disagree");
      expect(text).toContain(CURRENT);
      expect(text).toContain(WANTED);
    });

    it("gives which when that is the only location known", () => {
      const locations: InstallLocations = { which: "/usr/local/bin/ghostrail" };
      expect(diagnoseStalledUpdate(locations)).toEqual({ kind: "unknown" });
      const lines = describeStalledUpdate({
        current: CURRENT,
        wanted: WANTED,
        locations,
      });
      expectWellFormedLines(lines);
      const text = joinLines(lines);
      const which = locations.which;
      if (which !== undefined) expect(text).toContain(which);
      expect(text.toLowerCase()).toContain("if those disagree");
      expect(text).toContain(CURRENT);
      expect(text).toContain(WANTED);
    });

    it("still says something useful when neither location is known", () => {
      const lines = describeStalledUpdate({
        current: CURRENT,
        wanted: WANTED,
        locations: {},
      });
      expectWellFormedLines(lines);
      const text = joinLines(lines);
      expect(text).toContain(CURRENT);
      expect(text).toContain(WANTED);
      expectNeverReadsAsSuccess(lines);
    });
  });

  describe("the regression from TJ-1633", () => {
    it("does not send the operator hunting for a second node install when the paths agree", () => {
      const text = joinLines(
        describeStalledUpdate({
          current: "0.15.0",
          wanted: "0.15.1",
          locations: NVM_SAME_PREFIX,
        }),
      ).toLowerCase();
      expect(text).not.toContain("more than one node");
      expect(text).not.toContain("node version");
      expect(text).not.toContain("went somewhere else");
    });
  });
});
