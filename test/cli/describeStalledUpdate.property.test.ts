import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { describeStalledUpdate, diagnoseStalledUpdate } from "../../src/cli/update-diagnosis.js";

const RUN = { seed: 42, numRuns: 100 } as const;

const SEG_CHAR = fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789".split(""));

/** A plausible install prefix, e.g. `/usr/local` or `/home/tj/.nvm/v24`. */
const prefixArb: fc.Arbitrary<string> = fc
  .array(fc.string({ unit: SEG_CHAR, minLength: 1, maxLength: 8 }), {
    minLength: 1,
    maxLength: 4,
  })
  .map((segments) => `/${segments.join("/")}`);

/** npm's global root and the resolved binary are siblings under one prefix. */
const rootOf = (prefix: string): string => `${prefix}/lib/node_modules`;
const binOf = (prefix: string): string => `${prefix}/bin/ghostrail`;

const versionArb: fc.Arbitrary<string> = fc
  .tuple(
    fc.integer({ min: 0, max: 40 }),
    fc.integer({ min: 0, max: 40 }),
    fc.integer({ min: 0, max: 40 }),
  )
  .map(([major, minor, patch]) => `${major}.${minor}.${patch}`);

/** Two versions that are distinct and neither a substring of the other. */
const versionPairArb: fc.Arbitrary<{ current: string; wanted: string }> = fc
  .tuple(versionArb, versionArb)
  .filter(
    ([current, wanted]) =>
      current !== wanted && !current.includes(wanted) && !wanted.includes(current),
  )
  .map(([current, wanted]) => ({ current, wanted }));

/** Anything at all, including empty strings and strings that are not paths. */
const wildStringArb: fc.Arbitrary<string> = fc.oneof(
  fc.string(),
  fc.constantFrom("", " ", "/", "..", "ghostrail", "C:\\npm", "~/bin", "\n"),
  prefixArb,
  prefixArb.map(rootOf),
  prefixArb.map(binOf),
);

const optionalWild = fc.option(wildStringArb, { nil: undefined });

const wildOptionsArb = fc.record({
  current: wildStringArb,
  wanted: optionalWild,
  locations: fc.record({
    npmRoot: optionalWild,
    which: optionalWild,
  }),
});

const escapeRe = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const joinLines = (lines: readonly string[]): string => lines.join("\n");

const SUCCESS_RE = /succe(ss|eded|essful)/i;
const SECOND_NODE_RE =
  /(more than one|multiple|two|second|another|other)\s+\S*\s*node|node\s+versions/i;
const DISAGREE_RE = /disagree|do not (?:match|agree)|don't (?:match|agree)|differ/i;
const UNDETERMINED_RE =
  /could\s*n[o']?t|can\s*n[o']?t|unable|unknown|undetermined|not (?:be )?determine|failed to/i;

describe("describeStalledUpdate (property)", () => {
  it("never throws, for any strings, including ones that are not paths", () => {
    fc.assert(
      fc.property(wildOptionsArb, (options) => {
        expect(() => describeStalledUpdate(options)).not.toThrow();
      }),
      RUN,
    );
  });

  it("diagnoseStalledUpdate never throws, for any strings", () => {
    fc.assert(
      fc.property(fc.record({ npmRoot: optionalWild, which: optionalWild }), (locations) => {
        expect(() => diagnoseStalledUpdate(locations)).not.toThrow();
      }),
      RUN,
    );
  });

  it("always returns at least one line", () => {
    fc.assert(
      fc.property(wildOptionsArb, (options) => {
        expect(describeStalledUpdate(options).length).toBeGreaterThanOrEqual(1);
      }),
      RUN,
    );
  });

  it("never emits a line containing a newline", () => {
    fc.assert(
      fc.property(wildOptionsArb, (options) => {
        for (const line of describeStalledUpdate(options)) {
          expect(line).not.toMatch(/[\r\n]/);
        }
      }),
      RUN,
    );
  });

  it("is pure: the same input always yields the same output", () => {
    fc.assert(
      fc.property(wildOptionsArb, (options) => {
        const first = describeStalledUpdate(options);
        const second = describeStalledUpdate(options);
        const third = describeStalledUpdate({
          current: options.current,
          wanted: options.wanted,
          locations: { ...options.locations },
        });
        expect(second).toEqual(first);
        expect(third).toEqual(first);
      }),
      RUN,
    );
  });

  it("never reads as a success, whatever the case", () => {
    fc.assert(
      fc.property(wildOptionsArb, (options) => {
        expect(joinLines(describeStalledUpdate(options))).not.toMatch(SUCCESS_RE);
      }),
      RUN,
    );
  });

  it("mentions `current` in every description", () => {
    fc.assert(
      fc.property(
        versionPairArb,
        fc.option(prefixArb, { nil: undefined }),
        fc.option(prefixArb, { nil: undefined }),
        fc.boolean(),
        ({ current, wanted }, rootPrefix, binPrefix, withWanted) => {
          const lines = describeStalledUpdate({
            current,
            wanted: withWanted ? wanted : undefined,
            locations: {
              npmRoot: rootPrefix === undefined ? undefined : rootOf(rootPrefix),
              which: binPrefix === undefined ? undefined : binOf(binPrefix),
            },
          });
          expect(joinLines(lines)).toContain(current);
        },
      ),
      RUN,
    );
  });

  it("mentions `wanted` in every description that has one", () => {
    fc.assert(
      fc.property(
        versionPairArb,
        fc.option(prefixArb, { nil: undefined }),
        fc.option(prefixArb, { nil: undefined }),
        ({ current, wanted }, rootPrefix, binPrefix) => {
          const lines = describeStalledUpdate({
            current,
            wanted,
            locations: {
              npmRoot: rootPrefix === undefined ? undefined : rootOf(rootPrefix),
              which: binPrefix === undefined ? undefined : binOf(binPrefix),
            },
          });
          expect(joinLines(lines)).toContain(wanted);
        },
      ),
      RUN,
    );
  });

  it("treats `<p>/lib/node_modules` and `<p>/bin/ghostrail` as one prefix, for any `<p>`", () => {
    fc.assert(
      fc.property(prefixArb, (prefix) => {
        expect(
          diagnoseStalledUpdate({
            npmRoot: rootOf(prefix),
            which: binOf(prefix),
          }),
        ).toEqual({ kind: "stale-registry" });
      }),
      RUN,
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
      RUN,
    );
  });

  it("diagnoses split-install when the two are under different prefixes", () => {
    fc.assert(
      fc.property(prefixArb, prefixArb, (rootPrefix, binPrefix) => {
        fc.pre(rootPrefix !== binPrefix);
        expect(
          diagnoseStalledUpdate({
            npmRoot: rootOf(rootPrefix),
            which: binOf(binPrefix),
          }),
        ).toEqual({ kind: "split-install" });
      }),
      RUN,
    );
  });

  it("diagnoses unknown whenever either location is missing", () => {
    fc.assert(
      fc.property(
        fc.option(prefixArb, { nil: undefined }),
        fc.option(prefixArb, { nil: undefined }),
        (rootPrefix, binPrefix) => {
          fc.pre(rootPrefix === undefined || binPrefix === undefined);
          expect(
            diagnoseStalledUpdate({
              npmRoot: rootPrefix === undefined ? undefined : rootOf(rootPrefix),
              which: binPrefix === undefined ? undefined : binOf(binPrefix),
            }),
          ).toEqual({ kind: "unknown" });
        },
      ),
      RUN,
    );
  });

  it("names both versions and an exact-version install command for stale-registry", () => {
    fc.assert(
      fc.property(prefixArb, versionPairArb, (prefix, { current, wanted }) => {
        const text = joinLines(
          describeStalledUpdate({
            current,
            wanted,
            locations: { npmRoot: rootOf(prefix), which: binOf(prefix) },
          }),
        );
        expect(text).toContain(current);
        expect(text).toContain(wanted);
        expect(text).toMatch(/npm/i);
        expect(text).toMatch(/install|\bi\b|add/i);
        expect(text).toMatch(new RegExp(`@${escapeRe(wanted)}(?![.\\d])`));
      }),
      RUN,
    );
  });

  it("prints neither location for stale-registry", () => {
    fc.assert(
      fc.property(prefixArb, versionPairArb, (prefix, { current, wanted }) => {
        const npmRoot = rootOf(prefix);
        const which = binOf(prefix);
        const text = joinLines(
          describeStalledUpdate({
            current,
            wanted,
            locations: { npmRoot, which },
          }),
        );
        expect(text).not.toContain(npmRoot);
        expect(text).not.toContain(which);
      }),
      RUN,
    );
  });

  it("says npm resolved the tag from its cache for stale-registry", () => {
    fc.assert(
      fc.property(prefixArb, versionPairArb, (prefix, { current, wanted }) => {
        const text = joinLines(
          describeStalledUpdate({
            current,
            wanted,
            locations: { npmRoot: rootOf(prefix), which: binOf(prefix) },
          }),
        );
        expect(text).toMatch(/cach/i);
      }),
      RUN,
    );
  });

  it("never mentions more than one node version for stale-registry", () => {
    fc.assert(
      fc.property(prefixArb, versionPairArb, (prefix, { current, wanted }) => {
        const text = joinLines(
          describeStalledUpdate({
            current,
            wanted,
            locations: { npmRoot: rootOf(prefix), which: binOf(prefix) },
          }),
        );
        expect(text).not.toMatch(SECOND_NODE_RE);
      }),
      RUN,
    );
  });

  it("gives both locations and states plainly that they disagree for split-install", () => {
    fc.assert(
      fc.property(
        prefixArb,
        prefixArb,
        versionPairArb,
        (rootPrefix, binPrefix, { current, wanted }) => {
          fc.pre(rootPrefix !== binPrefix);
          const npmRoot = rootOf(rootPrefix);
          const which = binOf(binPrefix);
          const text = joinLines(
            describeStalledUpdate({
              current,
              wanted,
              locations: { npmRoot, which },
            }),
          );
          expect(text).toContain(npmRoot);
          expect(text).toContain(which);
          expect(text).toMatch(DISAGREE_RE);
        },
      ),
      RUN,
    );
  });

  it("concludes nothing when `wanted` is absent: undetermined latest, the locations, and a hedge", () => {
    fc.assert(
      fc.property(prefixArb, prefixArb, versionArb, (rootPrefix, binPrefix, current) => {
        const npmRoot = rootOf(rootPrefix);
        const which = binOf(binPrefix);
        const text = joinLines(
          describeStalledUpdate({
            current,
            locations: { npmRoot, which },
          }),
        );
        expect(text).toContain(current);
        expect(text).toMatch(/latest/i);
        expect(text).toMatch(UNDETERMINED_RE);
        expect(text).toContain(npmRoot);
        expect(text).toContain(which);
        expect(text).toMatch(/\bif\b/i);
        expect(text).toMatch(DISAGREE_RE);
      }),
      RUN,
    );
  });

  it("gives whichever location exists, with the conditional wording, for unknown with a known `wanted`", () => {
    fc.assert(
      fc.property(
        prefixArb,
        versionPairArb,
        fc.boolean(),
        (prefix, { current, wanted }, haveRoot) => {
          const known = haveRoot ? rootOf(prefix) : binOf(prefix);
          const text = joinLines(
            describeStalledUpdate({
              current,
              wanted,
              locations: haveRoot ? { npmRoot: known } : { which: known },
            }),
          );
          expect(text).toContain(known);
          expect(text).toMatch(/\bif\b/i);
          expect(text).toMatch(DISAGREE_RE);
        },
      ),
      RUN,
    );
  });
});
