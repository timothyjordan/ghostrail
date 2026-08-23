/**
 * Property tests for the repo-identity helpers, written from the spec
 * (TJ-1584, under TJ-1579) and not from the implementation.
 *
 * Every `fc.assert` is seeded so a failure is reproducible.
 */
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { canonicalRepoId, isLocalRepoId, localRepoId, repoKey } from "../../src/global/repo-id.js";

const RUN = { seed: 42, numRuns: 100 } as const;
const SMALL_RUN = { seed: 42, numRuns: 60 } as const;

/**
 * The spec requires a bound on `repoKey` output but does not name a number.
 * 255 is the limit a single path component has to clear on ext4, APFS and
 * NTFS, which is the failure the bound exists to prevent.
 */
const MAX_KEY_LENGTH = 255;

const KEY_CHARSET = /^[a-z0-9._-]+$/;

const LOWER = "abcdefghijklmnopqrstuvwxyz".split("");
const ALNUM = "abcdefghijklmnopqrstuvwxyz0123456789".split("");

/** A lowercase DNS-ish label: a letter followed by alphanumerics. */
const label = fc
  .tuple(fc.constantFrom(...LOWER), fc.string({ unit: fc.constantFrom(...ALNUM), maxLength: 6 }))
  .map(([head, rest]) => `${head}${rest}`);

/** A lowercase host such as `example.com`. */
const host = fc
  .tuple(label, fc.constantFrom("com", "org", "net", "dev", "io"))
  .map(([name, tld]) => `${name}.${tld}`);

/** One to three path segments, joined, e.g. `group/sub/repo`. */
const repoPath = fc
  .array(label, { minLength: 1, maxLength: 3 })
  .map((segments) => segments.join("/"));

const twoSegmentPath = fc.tuple(label, label).map(([a, b]) => `${a}/${b}`);

/** Any port that is not a default for any of the four schemes in the spec. */
const nonDefaultPort = fc
  .integer({ min: 1, max: 65535 })
  .filter((port) => port !== 22 && port !== 80 && port !== 443 && port !== 9418);

const caseFlags = fc.array(fc.boolean(), { minLength: 1, maxLength: 16 });

/** Re-spell `value` with an arbitrary mix of upper and lower case. */
function recase(value: string, flags: readonly boolean[]): string {
  let out = "";
  for (let index = 0; index < value.length; index += 1) {
    const char = value.charAt(index);
    const flag = flags.length === 0 ? undefined : flags[index % flags.length];
    out += flag === true ? char.toUpperCase() : char;
  }
  return out;
}

/** Arbitrary text, including non-ASCII, for the "never throws" properties. */
const anyText = fc.oneof(
  fc.string(),
  fc.string({ unit: "grapheme", maxLength: 24 }),
  fc.constantFrom("", " ", "\t", "\n", "   \t  ", "/", "://", "git@", "@:"),
);

describe("canonicalRepoId (property)", () => {
  it("collapses every spelling of one repo to one identity", () => {
    fc.assert(
      fc.property(host, repoPath, (h, p) => {
        const expected = `${h}/${p}`;
        const spellings = [
          `git@${h}:${p}`,
          `git@${h}:${p}.git`,
          `https://${h}/${p}`,
          `https://${h}/${p}.git`,
          `https://${h}/${p}/`,
          `https://${h}:443/${p}`,
          `http://${h}:80/${p}`,
          `git://${h}:9418/${p}`,
          `ssh://${h}/${p}`,
          `ssh://git@${h}/${p}`,
          `ssh://git@${h}:22/${p}`,
          `ssh://git@${h}:22/${p}.git`,
        ];
        for (const spelling of spellings) {
          expect(canonicalRepoId(spelling)).toBe(expected);
        }
      }),
      RUN,
    );
  });

  it("lowercases the whole identity, so letter case never splits a repo", () => {
    fc.assert(
      fc.property(host, repoPath, caseFlags, caseFlags, (h, p, hostFlags, pathFlags) => {
        const expected = `${h}/${p}`;
        const shoutyHost = recase(h, hostFlags);
        const shoutyPath = recase(p, pathFlags);
        expect(canonicalRepoId(`https://${shoutyHost}/${shoutyPath}`)).toBe(expected);
        expect(canonicalRepoId(`git@${shoutyHost}:${shoutyPath}.git`)).toBe(expected);
        expect(canonicalRepoId(`ssh://git@${shoutyHost}:22/${shoutyPath}`)).toBe(expected);
      }),
      RUN,
    );
  });

  it("drops each scheme's own default port", () => {
    fc.assert(
      fc.property(
        host,
        repoPath,
        fc.constantFrom(
          ["ssh", 22] as const,
          ["https", 443] as const,
          ["http", 80] as const,
          ["git", 9418] as const,
        ),
        (h, p, [scheme, port]) => {
          expect(canonicalRepoId(`${scheme}://${h}:${port}/${p}`)).toBe(`${h}/${p}`);
        },
      ),
      RUN,
    );
  });

  it("keeps a non-default port, and it separates two servers", () => {
    fc.assert(
      fc.property(host, repoPath, nonDefaultPort, (h, p, port) => {
        const withPort = canonicalRepoId(`https://${h}:${port}/${p}`);
        expect(withPort).toBe(`${h}:${port}/${p}`);
        expect(withPort).not.toBe(canonicalRepoId(`https://${h}/${p}`));
      }),
      RUN,
    );
  });

  it("keeps a port that is another scheme's default", () => {
    fc.assert(
      fc.property(
        host,
        repoPath,
        fc.constantFrom(
          ["ssh", 443] as const,
          ["ssh", 80] as const,
          ["https", 22] as const,
          ["https", 9418] as const,
          ["http", 443] as const,
          ["git", 22] as const,
        ),
        (h, p, [scheme, port]) => {
          expect(canonicalRepoId(`${scheme}://${h}:${port}/${p}`)).toBe(`${h}:${port}/${p}`);
        },
      ),
      RUN,
    );
  });

  it("drops userinfo, so a credential never changes the identity", () => {
    fc.assert(
      fc.property(host, repoPath, label, label, (h, p, user, secret) => {
        const expected = `${h}/${p}`;
        expect(canonicalRepoId(`https://${user}@${h}/${p}`)).toBe(expected);
        expect(canonicalRepoId(`https://${user}:${secret}@${h}/${p}`)).toBe(expected);
        expect(canonicalRepoId(`ssh://${user}@${h}:22/${p}.git`)).toBe(expected);
      }),
      RUN,
    );
  });

  it("strips one trailing .git and any trailing slashes", () => {
    fc.assert(
      fc.property(host, repoPath, fc.integer({ min: 1, max: 4 }), (h, p, slashCount) => {
        const slashes = "/".repeat(slashCount);
        const expected = `${h}/${p}`;
        expect(canonicalRepoId(`https://${h}/${p}${slashes}`)).toBe(expected);
        expect(canonicalRepoId(`https://${h}/${p}.git${slashes}`)).toBe(expected);
      }),
      RUN,
    );
  });

  it("keeps every path segment, so a subgroup stays distinct", () => {
    fc.assert(
      fc.property(host, label, label, label, (h, group, sub, repo) => {
        const deep = canonicalRepoId(`https://${h}/${group}/${sub}/${repo}.git`);
        const shallow = canonicalRepoId(`https://${h}/${group}/${sub}`);
        expect(deep).toBe(`${h}/${group}/${sub}/${repo}`);
        expect(shallow).toBe(`${h}/${group}/${sub}`);
        expect(deep).not.toBe(shallow);
      }),
      RUN,
    );
  });

  it("keeps two different repos apart", () => {
    fc.assert(
      fc.property(
        fc.tuple(host, host).filter(([a, b]) => a !== b),
        fc.tuple(label, label).filter(([a, b]) => a !== b),
        fc.tuple(label, label).filter(([a, b]) => a !== b),
        fc.tuple(nonDefaultPort, nonDefaultPort).filter(([a, b]) => a !== b),
        ([hostA, hostB], [ownerA, ownerB], [nameA, nameB], [portA, portB]) => {
          const base = canonicalRepoId(`https://${hostA}/${ownerA}/${nameA}`);
          expect(base).toBeDefined();
          expect(canonicalRepoId(`https://${hostB}/${ownerA}/${nameA}`)).not.toBe(base);
          expect(canonicalRepoId(`https://${hostA}/${ownerB}/${nameA}`)).not.toBe(base);
          expect(canonicalRepoId(`https://${hostA}/${ownerA}/${nameB}`)).not.toBe(base);
          expect(canonicalRepoId(`https://${hostA}:${portA}/${ownerA}/${nameA}`)).not.toBe(
            canonicalRepoId(`https://${hostA}:${portB}/${ownerA}/${nameA}`),
          );
        },
      ),
      RUN,
    );
  });

  it("returns undefined for a local filesystem path", () => {
    fc.assert(
      fc.property(
        fc.array(label, { minLength: 1, maxLength: 4 }),
        fc.constantFrom("/", "./", "../", "~/", ""),
        (segments, prefix) => {
          const p = `${prefix}${segments.join("/")}`;
          expect(canonicalRepoId(p)).toBeUndefined();
          expect(canonicalRepoId(`${p}.git`)).toBeUndefined();
        },
      ),
      RUN,
    );
  });

  it("returns undefined for a file:// URL", () => {
    fc.assert(
      fc.property(
        fc.array(label, { minLength: 1, maxLength: 4 }),
        fc.constantFrom("file://", "file:///", "FILE:///"),
        (segments, scheme) => {
          expect(canonicalRepoId(`${scheme}${segments.join("/")}`)).toBeUndefined();
          expect(canonicalRepoId(`${scheme}${segments.join("/")}.git`)).toBeUndefined();
        },
      ),
      RUN,
    );
  });

  it("returns undefined for a bare host with no path segment", () => {
    fc.assert(
      fc.property(host, nonDefaultPort, (h, port) => {
        expect(canonicalRepoId(h)).toBeUndefined();
        expect(canonicalRepoId(`https://${h}`)).toBeUndefined();
        expect(canonicalRepoId(`https://${h}/`)).toBeUndefined();
        expect(canonicalRepoId(`https://${h}///`)).toBeUndefined();
        expect(canonicalRepoId(`https://${h}:${port}`)).toBeUndefined();
        expect(canonicalRepoId(`ssh://git@${h}:22/`)).toBeUndefined();
        expect(canonicalRepoId(`git@${h}:`)).toBeUndefined();
      }),
      RUN,
    );
  });

  it("returns undefined for empty or whitespace-only input", () => {
    fc.assert(
      fc.property(
        fc.string({ unit: fc.constantFrom(" ", "\t", "\n", "\r", "\f", "\v"), maxLength: 10 }),
        (blank) => {
          expect(canonicalRepoId(blank)).toBeUndefined();
        },
      ),
      RUN,
    );
  });

  it("never throws, for any input string", () => {
    fc.assert(
      fc.property(anyText, (text) => {
        expect(() => canonicalRepoId(text)).not.toThrow();
      }),
      RUN,
    );
  });

  it("is pure: repeated calls agree and the input is untouched", () => {
    fc.assert(
      fc.property(anyText, host, repoPath, (noise, h, p) => {
        const input = `https://${h}/${p}`;
        const copy = `${input}`;
        const first = canonicalRepoId(input);
        canonicalRepoId(noise);
        const second = canonicalRepoId(input);
        expect(second).toBe(first);
        expect(input).toBe(copy);
      }),
      RUN,
    );
  });

  it("never returns an identity a local one could be mistaken for", () => {
    const localish = fc.oneof(
      anyText,
      fc
        .tuple(
          fc.constantFrom("local", "localhost", "local.dev", "LOCAL"),
          fc.constantFrom("", ":22", ":443", ":8080", ":2222"),
          twoSegmentPath,
          fc.constantFrom("https", "ssh", "git", "http"),
        )
        .map(([h, port, p, scheme]) => `${scheme}://${h}${port}/${p}`),
    );
    fc.assert(
      fc.property(localish, (remote) => {
        const id = canonicalRepoId(remote);
        if (id !== undefined) {
          // `local:/` is the marker, not `local:`. A host genuinely named
          // `local` on a non-default port gives `local:8080/a/b`, an ordinary
          // identity. The invariant that matters is that the two namespaces
          // cannot overlap.
          expect(isLocalRepoId(id)).toBe(false);
          expect(id).not.toBe(localRepoId("/any/absolute/path"));
        }
      }),
      RUN,
    );
  });
});

describe("localRepoId (property)", () => {
  it('returns "local:" followed by the path, unchanged', () => {
    fc.assert(
      fc.property(fc.array(label, { minLength: 1, maxLength: 5 }), (segments) => {
        const p = `/${segments.join("/")}`;
        const id = localRepoId(p);
        expect(id).toBe(`local:${p}`);
        expect(id.slice("local:".length)).toBe(p);
      }),
      RUN,
    );
  });

  it("keeps the path verbatim, including case and odd characters", () => {
    fc.assert(
      fc.property(anyText, (text) => {
        const p = `/${text}`;
        expect(localRepoId(p)).toBe(`local:${p}`);
      }),
      RUN,
    );
  });

  it("never collides with a canonical remote identity", () => {
    fc.assert(
      fc.property(
        host,
        repoPath,
        fc.array(label, { minLength: 1, maxLength: 4 }),
        (h, p, segments) => {
          const remoteId = canonicalRepoId(`https://${h}/${p}`);
          const pathId = localRepoId(`/${segments.join("/")}`);
          expect(remoteId).toBeDefined();
          expect(remoteId).not.toBe(pathId);
        },
      ),
      RUN,
    );
  });
});

describe("repoKey (property)", () => {
  const identity = fc.oneof(
    anyText,
    fc.tuple(host, repoPath).map(([h, p]) => `${h}/${p}`),
    fc.array(label, { minLength: 1, maxLength: 6 }).map((s) => `local:/${s.join("/")}`),
  );

  it("uses only a-z, 0-9, dot, underscore and hyphen", () => {
    fc.assert(
      fc.property(identity, (id) => {
        expect(repoKey(id)).toMatch(KEY_CHARSET);
      }),
      RUN,
    );
  });

  it("contains no separator, backslash or space, and no edge hyphen", () => {
    fc.assert(
      fc.property(identity, (id) => {
        const key = repoKey(id);
        expect(key).not.toContain("/");
        expect(key).not.toContain("\\");
        expect(key).not.toContain(" ");
        expect(key.startsWith("-")).toBe(false);
        expect(key.endsWith("-")).toBe(false);
      }),
      RUN,
    );
  });

  it("is never empty, even when the readable part folds away to nothing", () => {
    const unfoldable = fc.oneof(
      fc.string({ unit: fc.constantFrom("/", " ", "!", "@", ":", "#", "%", "\\"), maxLength: 12 }),
      fc.constantFrom("", "   ", "///", "!!!", ":", "éè", "你好"),
    );
    fc.assert(
      fc.property(unfoldable, (id) => {
        const key = repoKey(id);
        expect(key.length).toBeGreaterThan(0);
        expect(key).toMatch(KEY_CHARSET);
      }),
      RUN,
    );
  });

  it("is deterministic for one identity", () => {
    fc.assert(
      fc.property(identity, identity, (id, other) => {
        const first = repoKey(id);
        repoKey(other);
        expect(repoKey(id)).toBe(first);
      }),
      RUN,
    );
  });

  it("stays within a bounded length, however long the identity", () => {
    const longIdentity = fc.oneof(
      identity,
      fc
        .tuple(host, fc.array(label, { minLength: 20, maxLength: 60 }))
        .map(([h, segments]) => `${h}/${segments.join("/")}`),
      fc
        .string({ unit: fc.constantFrom(...ALNUM), minLength: 500, maxLength: 4000 })
        .map((s) => `local:/${s}`),
    );
    fc.assert(
      fc.property(longIdentity, (id) => {
        const key = repoKey(id);
        expect(key.length).toBeLessThanOrEqual(MAX_KEY_LENGTH);
        expect(key).toMatch(KEY_CHARSET);
      }),
      SMALL_RUN,
    );
  });

  it("separates identities that fold to the same readable stem", () => {
    fc.assert(
      fc.property(label, label, (a, b) => {
        const variants = [`${a}/${b}`, `${a} ${b}`, `${a}:${b}`, `${a}//${b}`, `${a}!${b}`];
        const keys = variants.map((id) => repoKey(id));
        expect(new Set(keys).size).toBe(variants.length);
      }),
      RUN,
    );
  });

  it("separates identities that differ only past the truncation point", () => {
    fc.assert(
      fc.property(
        host,
        fc.array(label, { minLength: 40, maxLength: 80 }),
        fc.tuple(label, label).filter(([a, b]) => a !== b),
        (h, segments, [tailA, tailB]) => {
          const stem = `${h}/${segments.join("/")}`;
          expect(repoKey(`${stem}/${tailA}`)).not.toBe(repoKey(`${stem}/${tailB}`));
        },
      ),
      SMALL_RUN,
    );
  });

  it("gives distinct keys to distinct repo identities", () => {
    fc.assert(
      fc.property(
        fc.tuple(host, host).filter(([a, b]) => a !== b),
        twoSegmentPath,
        (hosts, p) => {
          const [hostA, hostB] = hosts;
          if (hostA === undefined || hostB === undefined) {
            return;
          }
          const idA = canonicalRepoId(`https://${hostA}/${p}`);
          const idB = canonicalRepoId(`https://${hostB}/${p}`);
          expect(idA).toBeDefined();
          expect(idB).toBeDefined();
          if (idA === undefined || idB === undefined) {
            return;
          }
          expect(repoKey(idA)).not.toBe(repoKey(idB));
          expect(repoKey(idA)).not.toBe(repoKey(localRepoId(`/${p}`)));
        },
      ),
      RUN,
    );
  });
});
