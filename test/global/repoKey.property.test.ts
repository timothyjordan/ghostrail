import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { localRepoId, repoKey } from "../../src/global/repo-id.js";

/**
 * Property tests for `repoKey`, derived only from the spec:
 *
 * - Every character outside `a-z`, `0-9`, `.`, `_`, `-` becomes `-`, runs of
 *   `-` collapse to one, leading/trailing `-` trimmed.
 * - The readable stem is truncated to a bounded length.
 * - A short hash of the *full* identity is always appended, so two identities
 *   that fold to the same stem still get different keys.
 * - Never empty. Deterministic. Never contains `/`, `\`, or a space.
 */

const SEED = 42;
const NUM_RUNS = 100;

const ALLOWED = /^[a-z0-9._-]+$/;

/** A generous bound: no key may approach a filesystem name limit. */
const FS_NAME_LIMIT = 255;

const segmentUnit = fc.constantFrom(
  "a",
  "b",
  "z",
  "Q",
  "W",
  "0",
  "7",
  "9",
  "-",
  "_",
  ".",
  "~",
  "+",
  " ",
  "é",
  "中",
);

const segment = fc.string({ unit: segmentUnit, minLength: 1, maxLength: 12 });

const hostArb = fc.constantFrom(
  "github.com",
  "gitlab.com",
  "bitbucket.org",
  "git.example.org:2222",
  "GitHub.com",
);

/** Identities shaped like `host[:port]/path/to/repo`. */
const remoteIdArb = fc
  .tuple(hostArb, fc.array(segment, { minLength: 1, maxLength: 4 }))
  .map(([host, segments]) => `${host}/${segments.join("/")}`);

/** Identities shaped like `local:<absolute path>`. */
const localIdArb = fc
  .array(segment, { minLength: 1, maxLength: 6 })
  .map((segments) => localRepoId(`/${segments.join("/")}`));

/** Anything at all, including hostile strings. */
const arbitraryIdArb = fc.oneof(
  remoteIdArb,
  localIdArb,
  fc.string({ minLength: 1, maxLength: 120 }),
  fc.string({ unit: "grapheme", minLength: 1, maxLength: 60 }),
  fc.string({ unit: "binary", minLength: 1, maxLength: 60 }),
);

/** Strings made only of characters that must fold away to `-`. */
const foldsToNothingArb = fc.string({
  unit: fc.constantFrom("/", "\\", " ", ":", "@", "#", "%", "?", "*", "|", "\t", "\n"),
  minLength: 1,
  maxLength: 40,
});

/** Very long identities, the case truncation exists for. */
const longIdArb = fc
  .tuple(
    fc.constantFrom("gitlab.com/", "local:/home/", "github.com/"),
    fc.array(segment, { minLength: 60, maxLength: 200 }),
  )
  .map(([prefix, segments]) => `${prefix}${segments.join("/")}`);

describe("repoKey (property)", () => {
  it("uses only characters from a-z, 0-9, ., _ and -", () => {
    fc.assert(
      fc.property(arbitraryIdArb, (id) => {
        expect(repoKey(id)).toMatch(ALLOWED);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("never contains a slash, a backslash, or a space", () => {
    fc.assert(
      fc.property(arbitraryIdArb, (id) => {
        const key = repoKey(id);
        expect(key.includes("/")).toBe(false);
        expect(key.includes("\\")).toBe(false);
        expect(key.includes(" ")).toBe(false);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("is never empty, even for an identity that folds away to nothing", () => {
    fc.assert(
      fc.property(fc.oneof(arbitraryIdArb, foldsToNothingArb), (id) => {
        expect(repoKey(id).length).toBeGreaterThan(0);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("never starts or ends with -", () => {
    fc.assert(
      fc.property(fc.oneof(arbitraryIdArb, foldsToNothingArb), (id) => {
        const key = repoKey(id);
        const first = key[0];
        const last = key[key.length - 1];
        expect(first).not.toBeUndefined();
        expect(last).not.toBeUndefined();
        if (first !== undefined) {
          expect(first).not.toBe("-");
        }
        if (last !== undefined) {
          expect(last).not.toBe("-");
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("collapses runs of - to a single -", () => {
    fc.assert(
      fc.property(fc.oneof(arbitraryIdArb, foldsToNothingArb), (id) => {
        expect(repoKey(id).includes("--")).toBe(false);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("is deterministic: the same identity always yields the same key", () => {
    fc.assert(
      fc.property(fc.oneof(arbitraryIdArb, foldsToNothingArb, longIdArb), (id) => {
        const first = repoKey(id);
        expect(repoKey(id)).toBe(first);
        expect(repoKey(`${id}`)).toBe(first);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("stays bounded well below a filesystem name limit, for any identity", () => {
    fc.assert(
      fc.property(fc.oneof(arbitraryIdArb, foldsToNothingArb, longIdArb), (id) => {
        expect(repoKey(id).length).toBeLessThan(FS_NAME_LIMIT);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("truncates the stem: a long identity yields a much shorter key", () => {
    fc.assert(
      fc.property(longIdArb, (id) => {
        const key = repoKey(id);
        expect(id.length).toBeGreaterThan(100);
        expect(key.length).toBeLessThan(id.length);
        expect(key.length).toBeLessThan(FS_NAME_LIMIT);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("gives two different identities two different keys", () => {
    fc.assert(
      fc.property(arbitraryIdArb, arbitraryIdArb, (a, b) => {
        fc.pre(a !== b);
        expect(repoKey(a)).not.toBe(repoKey(b));
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("separates identities that fold to the same readable stem", () => {
    // `github.com/Owner/Repo` and `github.com/owner/repo` fold identically;
    // the hash of the full identity is what must keep them apart.
    const casePairArb = fc
      .array(fc.constantFrom("Owner", "Repo", "Ghost", "Rail"), {
        minLength: 1,
        maxLength: 4,
      })
      .map((segments) => {
        const mixed = `github.com/${segments.join("/")}`;
        return [mixed, mixed.toLowerCase()] as const;
      });

    fc.assert(
      fc.property(casePairArb, ([mixed, lower]) => {
        fc.pre(mixed !== lower);
        expect(repoKey(mixed)).not.toBe(repoKey(lower));
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("separates long identities that share a truncated prefix", () => {
    const prefixArb = fc
      .array(segment, { minLength: 80, maxLength: 150 })
      .map((segments) => `gitlab.com/${segments.join("/")}`);

    fc.assert(
      fc.property(prefixArb, fc.integer({ min: 0, max: 999 }), (prefix, n) => {
        const a = `${prefix}/repo-${n}`;
        const b = `${prefix}/repo-${n + 1}`;
        expect(repoKey(a)).not.toBe(repoKey(b));
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("separates identities that fold away to nothing from each other", () => {
    fc.assert(
      fc.property(foldsToNothingArb, foldsToNothingArb, (a, b) => {
        fc.pre(a !== b);
        const keyA = repoKey(a);
        const keyB = repoKey(b);
        expect(keyA.length).toBeGreaterThan(0);
        expect(keyB.length).toBeGreaterThan(0);
        expect(keyA).not.toBe(keyB);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("never collides a local: identity with a host/owner/name identity", () => {
    const hostIdArb = fc
      .array(segment, { minLength: 2, maxLength: 3 })
      .map((segments) => `github.com/${segments.join("/")}`);

    fc.assert(
      fc.property(hostIdArb, localIdArb, (hostId, localId) => {
        fc.pre(hostId !== localId);
        expect(repoKey(hostId)).not.toBe(repoKey(localId));
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it("does not modify the identity it is given", () => {
    fc.assert(
      fc.property(fc.oneof(arbitraryIdArb, longIdArb), (id) => {
        const before = `${id}`;
        repoKey(id);
        expect(id).toBe(before);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });
});
