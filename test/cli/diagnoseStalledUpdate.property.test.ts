import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type InstallLocations,
  describeStalledUpdate,
  diagnoseStalledUpdate,
} from "../../src/cli/update-diagnosis.js";

/**
 * Property tests derived only from the spec for TJ-1633:
 * "an update that changed nothing explains itself from the evidence".
 *
 * The prefix of a path is its GRANDPARENT: `<p>/lib/node_modules` and
 * `<p>/bin/ghostrail` are one prefix `<p>`.
 */

const RUNS = { seed: 42, numRuns: 100 } as const;

/** Path-safe, non-empty segment. */
const segment = fc.string({
  unit: fc.constantFrom("a", "b", "c", "d", "e", "l", "o", "u", "s", "r", "1", "2"),
  minLength: 1,
  maxLength: 6,
});

/** An install prefix such as `/usr/local`. */
const prefixArb: fc.Arbitrary<string> = fc
  .array(segment, { minLength: 1, maxLength: 3 })
  .map((parts) => `/${parts.join("/")}`);

const twoDifferentPrefixes: fc.Arbitrary<[string, string]> = fc
  .tuple(prefixArb, prefixArb)
  .filter(([a, b]) => a !== b);

const rootOf = (prefix: string): string => `${prefix}/lib/node_modules`;
const binOf = (prefix: string): string => `${prefix}/bin/ghostrail`;

/** Distinct, non-substring-overlapping version strings. */
const versionArb: fc.Arbitrary<string> = fc
  .tuple(
    fc.integer({ min: 0, max: 40 }),
    fc.integer({ min: 0, max: 40 }),
    fc.integer({ min: 0, max: 40 }),
  )
  .map(([major, minor, patch]) => `${major}.${minor}.${patch}`);

const twoVersions: fc.Arbitrary<[string, string]> = fc
  .tuple(versionArb, versionArb)
  .filter(
    ([current, wanted]) =>
      current !== wanted && !current.includes(wanted) && !wanted.includes(current),
  );

/** Any string at all, including empty strings and things that are not paths. */
const wildString: fc.Arbitrary<string> = fc.oneof(
  fc.constant(""),
  fc.string({ maxLength: 30 }),
  prefixArb,
  prefixArb.map(rootOf),
  prefixArb.map(binOf),
  fc.constantFrom("   ", "/", "//", "..", "relative/path", "C:\\npm", "\n", "\t"),
);

const wildLocations: fc.Arbitrary<InstallLocations> = fc
  .tuple(fc.option(wildString, { nil: undefined }), fc.option(wildString, { nil: undefined }))
  .map(([npmRoot, which]) => {
    const locations: InstallLocations = {};
    if (npmRoot !== undefined) locations.npmRoot = npmRoot;
    if (which !== undefined) locations.which = which;
    return locations;
  });

describe("diagnoseStalledUpdate", () => {
  it("returns unknown whenever either location is missing", () => {
    fc.assert(
      fc.property(fc.option(wildString, { nil: undefined }), fc.boolean(), (present, dropWhich) => {
        const locations: InstallLocations = dropWhich ? { npmRoot: present } : { which: present };
        expect(diagnoseStalledUpdate(locations)).toEqual({ kind: "unknown" });
      }),
      RUNS,
    );
  });

  it("returns unknown when both locations are missing", () => {
    fc.assert(
      fc.property(fc.constant(undefined), () => {
        expect(diagnoseStalledUpdate({})).toEqual({ kind: "unknown" });
      }),
      RUNS,
    );
  });

  it("diagnoses stale-registry for the healthy sibling layout under one prefix", () => {
    fc.assert(
      fc.property(prefixArb, (prefix) => {
        expect(diagnoseStalledUpdate({ npmRoot: rootOf(prefix), which: binOf(prefix) })).toEqual({
          kind: "stale-registry",
        });
      }),
      RUNS,
    );
  });

  it("never diagnoses split-install when the two prefixes match", () => {
    fc.assert(
      fc.property(prefixArb, (prefix) => {
        const diagnosis = diagnoseStalledUpdate({
          npmRoot: rootOf(prefix),
          which: binOf(prefix),
        });
        expect(diagnosis.kind).not.toBe("split-install");
      }),
      RUNS,
    );
  });

  it("diagnoses split-install when the prefixes differ", () => {
    fc.assert(
      fc.property(twoDifferentPrefixes, ([left, right]) => {
        expect(diagnoseStalledUpdate({ npmRoot: rootOf(left), which: binOf(right) })).toEqual({
          kind: "split-install",
        });
      }),
      RUNS,
    );
  });

  it("never throws and always returns one of the three kinds, for any strings", () => {
    fc.assert(
      fc.property(wildLocations, (locations) => {
        const diagnosis = diagnoseStalledUpdate(locations);
        expect(["split-install", "stale-registry", "unknown"]).toContain(diagnosis.kind);
      }),
      RUNS,
    );
  });

  it("is pure: the same input always yields the same diagnosis", () => {
    fc.assert(
      fc.property(wildLocations, (locations) => {
        const first = diagnoseStalledUpdate({ ...locations });
        const second = diagnoseStalledUpdate({ ...locations });
        expect(second).toEqual(first);
      }),
      RUNS,
    );
  });
});

describe("describeStalledUpdate", () => {
  it("always returns at least one line and never a line containing a newline", () => {
    fc.assert(
      fc.property(
        wildString,
        fc.option(wildString, { nil: undefined }),
        wildLocations,
        (current, wanted, locations) => {
          const lines = describeStalledUpdate({ current, wanted, locations });
          expect(lines.length).toBeGreaterThanOrEqual(1);
          for (const line of lines) {
            expect(line).not.toMatch(/\n|\r/);
          }
        },
      ),
      RUNS,
    );
  });

  it("mentions current in every description, and wanted whenever one is given", () => {
    fc.assert(
      fc.property(
        twoVersions,
        fc.boolean(),
        fc.option(prefixArb, { nil: undefined }),
        fc.option(prefixArb, { nil: undefined }),
        ([current, wanted], withWanted, rootPrefix, whichPrefix) => {
          const locations: InstallLocations = {};
          if (rootPrefix !== undefined) locations.npmRoot = rootOf(rootPrefix);
          if (whichPrefix !== undefined) locations.which = binOf(whichPrefix);
          const lines = describeStalledUpdate({
            current,
            wanted: withWanted ? wanted : undefined,
            locations,
          });
          const text = lines.join("\n");
          expect(text).toContain(current);
          if (withWanted) {
            expect(text).toContain(wanted);
          }
        },
      ),
      RUNS,
    );
  });

  it("never reads as a success", () => {
    fc.assert(
      fc.property(
        twoVersions,
        fc.boolean(),
        wildLocations,
        ([current, wanted], withWanted, locations) => {
          const text = describeStalledUpdate({
            current,
            wanted: withWanted ? wanted : undefined,
            locations,
          }).join("\n");
          expect(text).not.toMatch(/succe(ss|eded|ssful|ssfully)/i);
          expect(text).not.toMatch(/\bup to date\b/i);
        },
      ),
      RUNS,
    );
  });

  it("stale-registry: names both versions and an exact-version install command", () => {
    fc.assert(
      fc.property(prefixArb, twoVersions, (prefix, [current, wanted]) => {
        const text = describeStalledUpdate({
          current,
          wanted,
          locations: { npmRoot: rootOf(prefix), which: binOf(prefix) },
        }).join("\n");
        expect(text).toContain(current);
        expect(text).toContain(wanted);
        expect(text).toMatch(/npm\s+(install|i)\b/);
        expect(text).toContain(`@${wanted}`);
      }),
      RUNS,
    );
  });

  it("stale-registry: prints neither location", () => {
    fc.assert(
      fc.property(prefixArb, twoVersions, (prefix, [current, wanted]) => {
        const npmRoot = rootOf(prefix);
        const which = binOf(prefix);
        const text = describeStalledUpdate({
          current,
          wanted,
          locations: { npmRoot, which },
        }).join("\n");
        expect(text).not.toContain(npmRoot);
        expect(text).not.toContain(which);
      }),
      RUNS,
    );
  });

  it("stale-registry: never mentions more than one node version", () => {
    fc.assert(
      fc.property(prefixArb, twoVersions, (prefix, [current, wanted]) => {
        const text = describeStalledUpdate({
          current,
          wanted,
          locations: { npmRoot: rootOf(prefix), which: binOf(prefix) },
        }).join("\n");
        expect(text).not.toMatch(/more than one node/i);
      }),
      RUNS,
    );
  });

  it("split-install: includes both locations and says plainly that they disagree", () => {
    fc.assert(
      fc.property(twoDifferentPrefixes, twoVersions, ([left, right], [current, wanted]) => {
        const npmRoot = rootOf(left);
        const which = binOf(right);
        const text = describeStalledUpdate({
          current,
          wanted,
          locations: { npmRoot, which },
        }).join("\n");
        expect(text).toContain(npmRoot);
        expect(text).toContain(which);
        expect(text).toMatch(/disagree/i);
        expect(text).not.toMatch(/if those disagree/i);
      }),
      RUNS,
    );
  });

  it("absent wanted: says the latest version could not be determined, gives the locations, and hedges", () => {
    fc.assert(
      fc.property(prefixArb, versionArb, (prefix, current) => {
        const npmRoot = rootOf(prefix);
        const which = binOf(prefix);
        const text = describeStalledUpdate({
          current,
          wanted: undefined,
          locations: { npmRoot, which },
        }).join("\n");
        expect(text).toContain(current);
        expect(text).toMatch(/latest.*(could not|couldn't|unable|not).*determin|determin.*latest/i);
        expect(text).toContain(npmRoot);
        expect(text).toContain(which);
        expect(text).toMatch(/if those disagree/i);
      }),
      RUNS,
    );
  });

  it("unknown with a known wanted: gives whichever location exists and keeps the conditional wording", () => {
    fc.assert(
      fc.property(prefixArb, twoVersions, fc.boolean(), (prefix, [current, wanted], haveRoot) => {
        const location = haveRoot ? rootOf(prefix) : binOf(prefix);
        const locations: InstallLocations = haveRoot ? { npmRoot: location } : { which: location };
        const text = describeStalledUpdate({ current, wanted, locations }).join("\n");
        expect(text).toContain(location);
        expect(text).toMatch(/if those disagree/i);
      }),
      RUNS,
    );
  });

  it("is pure: the same input always yields the same lines", () => {
    fc.assert(
      fc.property(
        wildString,
        fc.option(wildString, { nil: undefined }),
        wildLocations,
        (current, wanted, locations) => {
          const first = describeStalledUpdate({ current, wanted, locations: { ...locations } });
          const second = describeStalledUpdate({ current, wanted, locations: { ...locations } });
          expect(second).toEqual(first);
        },
      ),
      RUNS,
    );
  });

  it("never throws, for any input including empty and non-path strings", () => {
    fc.assert(
      fc.property(
        wildString,
        fc.option(wildString, { nil: undefined }),
        wildLocations,
        (current, wanted, locations) => {
          expect(() => describeStalledUpdate({ current, wanted, locations })).not.toThrow();
        },
      ),
      RUNS,
    );
  });
});
