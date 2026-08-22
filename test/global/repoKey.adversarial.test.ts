import { describe, expect, it } from "vitest";

import { canonicalRepoId, isLocalRepoId, localRepoId, repoKey } from "../../src/global/repo-id.js";

/**
 * Adversarial suite for the repo-identity unit (TJ-1584).
 *
 * Every assertion below comes from the spec, not from the implementation:
 * `canonicalRepoId` collapses every spelling of one repo to one string and is
 * otherwise strict, `localRepoId` is a verbatim prefixed path, and `repoKey` is
 * a bounded, filesystem-safe, hash-suffixed, deterministic directory name.
 */

/** The only characters a `repoKey` may contain, per the spec's "Must" list. */
const KEY_CHARSET = /^[a-z0-9._-]+$/;

/**
 * The spec only says the key is bounded; NAME_MAX on the filesystems ghostrail
 * targets is 255 bytes, so a key longer than that is not filesystem-safe by any
 * reading of "bounded length".
 */
const MAX_KEY_LENGTH = 255;

function expectFilesystemSafeKey(key: string): void {
  expect(typeof key).toBe("string");
  // Never empty, even for an identity that folds away to nothing.
  expect(key.length).toBeGreaterThan(0);
  // Must not exceed a bounded length.
  expect(key.length).toBeLessThanOrEqual(MAX_KEY_LENGTH);
  // Only a-z, 0-9, '.', '_', '-'.
  expect(key).toMatch(KEY_CHARSET);
  // Must not contain '/', '\', or a space.
  expect(key.includes("/")).toBe(false);
  expect(key.includes("\\")).toBe(false);
  expect(key.includes(" ")).toBe(false);
  // Must not have a leading or trailing '-'.
  expect(key.startsWith("-")).toBe(false);
  expect(key.endsWith("-")).toBe(false);
  // Runs of '-' collapse to one.
  expect(key.includes("--")).toBe(false);
}

/** Inputs no reasonable caller should be able to crash the unit with. */
const HOSTILE_INPUTS: readonly string[] = [
  "",
  " ",
  "\t",
  "\n",
  "   \t\n  ",
  ":",
  "::",
  ":::",
  "://",
  "/",
  "//",
  "///",
  "@",
  "@@",
  "git@",
  "git@:",
  "git@:/",
  "http://",
  "https://",
  "ssh://",
  "git://",
  "file://",
  "file:///",
  "https://:443/",
  "https://@/",
  "https://host:/o/r",
  "https://host:notaport/o/r",
  "https://host:-1/o/r",
  "https://host:99999999999999999999/o/r",
  "-",
  "--",
  "...",
  "..",
  ".",
  "%%%",
  "%zz",
  "\u0000",
  "\u0000\u0001\u0002",
  "\uD800",
  "\uDFFF",
  "\uD83D\uDE80",
  "héllo.example/ünicode/repö",
  "github.com",
  "github.com/",
  "local:/home/tim/dev/ghostrail",
  "C:\\Users\\tim\\dev\\ghostrail",
  "\\\\server\\share\\repo",
  "/home/tim/dev/ghostrail",
  "./ghostrail",
  "../ghostrail",
  "~/ghostrail",
  "https://github.com/o/r?query=1#frag",
  "https://github.com/o/r\n",
  "a".repeat(100000),
  "/".repeat(10000),
  `git@github.com:${"sub/".repeat(5000)}repo.git`,
];

describe("canonicalRepoId", () => {
  it("collapses every spelling of one repo to one string", () => {
    const spellings = [
      "git@github.com:timothyjordan/ghostrail.git",
      "git@github.com:timothyjordan/ghostrail",
      "https://github.com/timothyjordan/ghostrail",
      "https://github.com/timothyjordan/ghostrail.git",
      "https://github.com/timothyjordan/ghostrail/",
      "ssh://git@github.com:22/timothyjordan/ghostrail",
      "ssh://git@github.com/timothyjordan/ghostrail.git",
      "https://github.com:443/timothyjordan/ghostrail",
      "HTTPS://GitHub.com/TimothyJordan/Ghostrail.git",
      "git@GITHUB.COM:TimothyJordan/GhostRail.git",
    ];

    for (const spelling of spellings) {
      expect(canonicalRepoId(spelling)).toBe("github.com/timothyjordan/ghostrail");
    }

    const collapsed = new Set(spellings.map((spelling) => canonicalRepoId(spelling)));
    expect(collapsed.size).toBe(1);
  });

  it("reads the scp-like form", () => {
    expect(canonicalRepoId("git@github.com:owner/repo.git")).toBe("github.com/owner/repo");
    expect(canonicalRepoId("git@gitlab.com:group/sub/repo.git")).toBe("gitlab.com/group/sub/repo");
    // Userinfo other than "git" is still userinfo, and still dropped.
    expect(canonicalRepoId("deploy@git.example.org:team/service.git")).toBe(
      "git.example.org/team/service",
    );
  });

  it("reads the URL form for every git scheme", () => {
    expect(canonicalRepoId("https://github.com/owner/repo")).toBe("github.com/owner/repo");
    expect(canonicalRepoId("http://github.com/owner/repo")).toBe("github.com/owner/repo");
    expect(canonicalRepoId("ssh://git@github.com/owner/repo")).toBe("github.com/owner/repo");
    expect(canonicalRepoId("git://github.com/owner/repo")).toBe("github.com/owner/repo");
  });

  it("drops userinfo, so a credential never changes the identity", () => {
    const withCredential = canonicalRepoId(
      "https://x-access-token:ghp_supersecret@github.com/owner/repo.git",
    );
    expect(withCredential).toBe("github.com/owner/repo");

    const alsoWithCredential = canonicalRepoId("https://alice:hunter2@github.com/owner/repo");
    expect(alsoWithCredential).toBe("github.com/owner/repo");

    for (const id of [withCredential, alsoWithCredential]) {
      expect(id).toBeDefined();
      if (id === undefined) continue;
      expect(id.includes("@")).toBe(false);
      expect(id.includes("ghp_supersecret")).toBe(false);
      expect(id.includes("hunter2")).toBe(false);
      expect(id.includes("alice")).toBe(false);
    }
  });

  it("drops the scheme's default port", () => {
    expect(canonicalRepoId("ssh://git@github.com:22/owner/repo")).toBe("github.com/owner/repo");
    expect(canonicalRepoId("https://github.com:443/owner/repo")).toBe("github.com/owner/repo");
    expect(canonicalRepoId("http://github.com:80/owner/repo")).toBe("github.com/owner/repo");
    expect(canonicalRepoId("git://github.com:9418/owner/repo")).toBe("github.com/owner/repo");
  });

  it("keeps a non-default port, because it can be a different server", () => {
    expect(canonicalRepoId("ssh://git@git.example.org:2222/owner/repo")).toBe(
      "git.example.org:2222/owner/repo",
    );
    expect(canonicalRepoId("https://git.example.org:8443/owner/repo")).toBe(
      "git.example.org:8443/owner/repo",
    );
    expect(canonicalRepoId("http://git.example.org:8080/owner/repo")).toBe(
      "git.example.org:8080/owner/repo",
    );
    expect(canonicalRepoId("git://git.example.org:9419/owner/repo")).toBe(
      "git.example.org:9419/owner/repo",
    );
  });

  it("drops only the port that is default for that scheme", () => {
    // 80 is http's default, not https's, so it is a real distinguishing port.
    expect(canonicalRepoId("https://git.example.org:80/owner/repo")).toBe(
      "git.example.org:80/owner/repo",
    );
    // 443 is https's default, not ssh's.
    expect(canonicalRepoId("ssh://git@git.example.org:443/owner/repo")).toBe(
      "git.example.org:443/owner/repo",
    );
    // 22 is ssh's default, not https's.
    expect(canonicalRepoId("https://git.example.org:22/owner/repo")).toBe(
      "git.example.org:22/owner/repo",
    );
    // 9418 is git's default, not http's.
    expect(canonicalRepoId("http://git.example.org:9418/owner/repo")).toBe(
      "git.example.org:9418/owner/repo",
    );
  });

  it("strips exactly one trailing .git", () => {
    expect(canonicalRepoId("https://github.com/owner/repo.git")).toBe("github.com/owner/repo");
    // Only one is stripped; the repo really is named "repo.git".
    expect(canonicalRepoId("https://github.com/owner/repo.git.git")).toBe(
      "github.com/owner/repo.git",
    );
    // ".git" is only stripped at the end, never mid-path.
    expect(canonicalRepoId("https://github.com/owner.git/repo")).toBe("github.com/owner.git/repo");
    // "gitlab" is not a trailing ".git".
    expect(canonicalRepoId("https://github.com/owner/mygit")).toBe("github.com/owner/mygit");
    expect(canonicalRepoId("https://github.com/owner/digit")).toBe("github.com/owner/digit");
  });

  it("strips trailing slashes, alone or after .git", () => {
    expect(canonicalRepoId("https://github.com/owner/repo/")).toBe("github.com/owner/repo");
    expect(canonicalRepoId("https://github.com/owner/repo///")).toBe("github.com/owner/repo");
    expect(canonicalRepoId("https://github.com/owner/repo.git/")).toBe("github.com/owner/repo");
    expect(canonicalRepoId("git@github.com:owner/repo.git/")).toBe("github.com/owner/repo");
  });

  it("lowercases the whole result", () => {
    const id = canonicalRepoId("git@GitHub.COM:TimothyJordan/GhostRail.GIT");
    expect(id).toBe("github.com/timothyjordan/ghostrail");
    expect(id).toBeDefined();
    if (id !== undefined) {
      expect(id).toBe(id.toLowerCase());
    }

    // Owner/Repo and owner/repo are one repo, and must not become two.
    expect(canonicalRepoId("https://github.com/Owner/Repo")).toBe(
      canonicalRepoId("https://github.com/owner/repo"),
    );
  });

  it("keeps every path segment, so a subgroup stays distinct", () => {
    expect(canonicalRepoId("https://gitlab.com/group/sub/repo.git")).toBe(
      "gitlab.com/group/sub/repo",
    );
    expect(canonicalRepoId("https://gitlab.com/a/b/c/d/e/repo.git")).toBe(
      "gitlab.com/a/b/c/d/e/repo",
    );

    const three = canonicalRepoId("https://gitlab.com/group/sub/repo");
    const twoOuter = canonicalRepoId("https://gitlab.com/group/repo");
    const twoInner = canonicalRepoId("https://gitlab.com/sub/repo");
    expect(three).toBeDefined();
    expect(new Set([three, twoOuter, twoInner]).size).toBe(3);
  });

  it("requires at least one path segment", () => {
    const noSegment = [
      "https://github.com",
      "https://github.com/",
      "https://github.com///",
      "https://github.com:8443",
      "https://github.com:8443/",
      "ssh://git@github.com",
      "ssh://git@github.com:22",
      "ssh://git@github.com:22/",
      "git://github.com",
      "http://github.com",
      "git@github.com:",
      "git@github.com",
      "github.com",
      "github.com/",
    ];
    for (const remote of noSegment) {
      expect(canonicalRepoId(remote)).toBeUndefined();
    }
  });

  it("returns undefined for a local path", () => {
    const localish = [
      "/home/timothy/Development/Projects/ghostrail/ghostrail-2",
      "/home/timothy/dev/ghostrail.git",
      "/",
      "./ghostrail",
      "../ghostrail",
      "~/dev/ghostrail",
      "C:\\Users\\timothy\\dev\\ghostrail",
    ];
    for (const path of localish) {
      expect(canonicalRepoId(path)).toBeUndefined();
    }
  });

  it("returns undefined for a file:// URL", () => {
    const fileUrls = [
      "file:///home/timothy/dev/ghostrail",
      "file:///home/timothy/dev/ghostrail.git",
      "file://localhost/home/timothy/dev/ghostrail",
      "FILE:///home/timothy/dev/ghostrail",
      "file://",
      "file:///",
    ];
    for (const url of fileUrls) {
      expect(canonicalRepoId(url)).toBeUndefined();
    }
  });

  it("returns undefined for empty or whitespace-only input", () => {
    for (const blank of ["", " ", "  ", "\t", "\n", "\r\n", " \t \n "]) {
      expect(canonicalRepoId(blank)).toBeUndefined();
    }
  });

  it("never returns an identity a local one could be mistaken for", () => {
    const probes = [
      ...HOSTILE_INPUTS,
      localRepoId("/home/timothy/dev/ghostrail"),
      localRepoId("/"),
      "local:/home/timothy/dev/ghostrail",
      "local://home/timothy/dev/ghostrail",
      "https://local:443/owner/repo",
      "git@local:owner/repo.git",
      "ssh://local:/owner/repo",
    ];
    for (const probe of probes) {
      const id = canonicalRepoId(probe);
      if (id === undefined) continue;
      // `local:/`, not `local:`. A host genuinely named `local` on a
      // non-default port canonicalizes to `local:22/owner/repo`, which is a
      // legitimate identity, so the shorter prefix is not the marker. What must
      // hold is that the two namespaces cannot overlap.
      expect(isLocalRepoId(id)).toBe(false);
      expect(id).not.toBe(localRepoId("/home/timothy/dev/ghostrail"));
      expect(id).not.toBe(localRepoId("/"));
    }
  });

  it("never treats two different repos as one", () => {
    const distinct = [
      "https://github.com/owner/repo",
      "https://gitlab.com/owner/repo",
      "https://git.example.org/owner/repo",
      "https://github.com/other/repo",
      "https://github.com/owner/other",
      "ssh://git@github.com:2222/owner/repo",
      "ssh://git@github.com:2223/owner/repo",
      "https://gitlab.com/group/sub/repo",
    ];

    const ids: string[] = [];
    for (const remote of distinct) {
      const id = canonicalRepoId(remote);
      expect(id).toBeDefined();
      if (id === undefined) continue;
      ids.push(id);
    }
    expect(ids).toHaveLength(distinct.length);
    expect(new Set(ids).size).toBe(distinct.length);
  });

  it("never throws, for any string", () => {
    for (const input of HOSTILE_INPUTS) {
      expect(() => canonicalRepoId(input)).not.toThrow();
      const id = canonicalRepoId(input);
      expect(id === undefined || typeof id === "string").toBe(true);
    }
  });

  it("is pure: the same input always gives the same output", () => {
    const inputs = [
      "git@github.com:timothyjordan/ghostrail.git",
      "https://github.com/Owner/Repo/",
      "ssh://git@git.example.org:2222/group/sub/repo.git",
      ...HOSTILE_INPUTS,
    ];
    for (const input of inputs) {
      const original = String(input);
      const first = canonicalRepoId(input);
      const second = canonicalRepoId(input);
      const third = canonicalRepoId(original);
      expect(second).toBe(first);
      expect(third).toBe(first);
      // The input string itself is not modified.
      expect(input).toBe(original);
    }
  });

  it("produces an identity shaped host[:port]/path with no scheme or userinfo", () => {
    const shaped = [
      "git@github.com:owner/repo.git",
      "https://user:pass@github.com/owner/repo.git",
      "ssh://git@git.example.org:2222/group/sub/repo",
      "git://github.com/owner/repo",
    ];
    for (const remote of shaped) {
      const id = canonicalRepoId(remote);
      expect(id).toBeDefined();
      if (id === undefined) continue;
      expect(id.includes("://")).toBe(false);
      expect(id.includes("@")).toBe(false);
      expect(id.startsWith("/")).toBe(false);
      expect(id.endsWith("/")).toBe(false);
      expect(id.endsWith(".git")).toBe(false);
      expect(id.includes("/")).toBe(true);
    }
  });
});

describe("localRepoId", () => {
  it("returns local: followed by the path unchanged", () => {
    expect(localRepoId("/home/timothy/dev/ghostrail")).toBe("local:/home/timothy/dev/ghostrail");
    expect(localRepoId("/")).toBe("local:/");
  });

  it("keeps the path verbatim, including case", () => {
    const path = "/Users/Timothy/Development/GhostRail";
    expect(localRepoId(path)).toBe(`local:${path}`);
    expect(localRepoId(path)).not.toBe(localRepoId(path.toLowerCase()));
  });

  it("keeps the path verbatim, including trailing slashes, spaces, and dots", () => {
    const paths = [
      "/home/timothy/dev/ghostrail/",
      "/home/timothy/dev/ghost rail",
      "/home/timothy/dev/.ghostrail",
      "/home/timothy/dev/ghostrail.git",
      "/home/timothy/dev//ghostrail",
      "/home/timothy/dev/ghostrail-2",
      "",
    ];
    for (const path of paths) {
      // The leading slash is guaranteed rather than assumed, so the `local:/`
      // marker holds even for a caller that passes a non-absolute path.
      const expected = path.startsWith("/") ? `local:${path}` : `local:/${path}`;
      expect(localRepoId(path)).toBe(expected);
      expect(isLocalRepoId(localRepoId(path))).toBe(true);
    }
  });

  it("always produces an identity that a canonical one can never equal", () => {
    const paths = ["/home/timothy/dev/ghostrail", "/github.com/owner/repo", "/", ""];
    for (const path of paths) {
      const id = localRepoId(path);
      expect(id.startsWith("local:")).toBe(true);
      expect(canonicalRepoId("https://github.com/owner/repo")).not.toBe(id);
      expect(canonicalRepoId("git@github.com:owner/repo.git")).not.toBe(id);
    }
  });

  it("is deterministic and never throws", () => {
    for (const input of HOSTILE_INPUTS) {
      expect(() => localRepoId(input)).not.toThrow();
      expect(localRepoId(input)).toBe(localRepoId(input));
    }
  });
});

describe("repoKey", () => {
  it("is filesystem-safe for canonical identities", () => {
    const identities = [
      "github.com/timothyjordan/ghostrail",
      "gitlab.com/group/sub/repo",
      "git.example.org:2222/owner/repo",
      "github.com/owner/repo.git",
      "github.com/owner/my_repo",
      "github.com/owner/my-repo",
      "github.com/owner/repo.name.with.dots",
    ];
    for (const id of identities) {
      expectFilesystemSafeKey(repoKey(id));
    }
  });

  it("is filesystem-safe for local identities", () => {
    const identities = [
      localRepoId("/home/timothy/dev/ghostrail"),
      localRepoId("/Users/Timothy/Development/Projects/Ghost Rail"),
      localRepoId("/mnt/c/Users/tim/dev/ghostrail"),
      localRepoId("/"),
      localRepoId(`/tmp/${"deep/".repeat(300)}repo`),
    ];
    for (const id of identities) {
      expectFilesystemSafeKey(repoKey(id));
    }
  });

  it("is never empty, even for an identity that folds away to nothing", () => {
    for (const id of ["", "/", "///", "---", "-", "   ", "!!!", "@@@", ":::", "\u0000"]) {
      expectFilesystemSafeKey(repoKey(id));
    }
  });

  it("is deterministic", () => {
    const identities = [
      "github.com/timothyjordan/ghostrail",
      localRepoId("/home/timothy/dev/ghostrail"),
      "",
      "gitlab.com/a/b/c/d",
    ];
    for (const id of identities) {
      const first = repoKey(id);
      expect(repoKey(id)).toBe(first);
      expect(repoKey(String(id))).toBe(first);
    }
  });

  it("appends a hash of the full identity, so identities that fold to the same stem still differ", () => {
    const collidingStems: ReadonlyArray<readonly [string, string]> = [
      // '/' and '-' both fold to '-'.
      ["github.com/owner/repo", "github.com/owner-repo"],
      // Runs collapse, so a doubled separator folds identically.
      ["github.com/owner/repo", "github.com//owner//repo"],
      // ':' folds to '-' just like '/'.
      ["github.com:2222/owner/repo", "github.com/2222/owner/repo"],
      // Everything outside the safe set folds to the same '-'.
      ["a!b", "a?b"],
      ["a b", "a+b"],
      // Leading and trailing junk is trimmed away entirely.
      ["-github.com/owner/repo", "github.com/owner/repo-"],
      // Case is part of a local identity but not of the safe charset.
      [localRepoId("/home/Tim/Dev"), localRepoId("/home/tim/dev")],
    ];

    for (const pair of collidingStems) {
      const left = pair[0];
      const right = pair[1];
      expect(left).not.toBe(right);
      const leftKey = repoKey(left);
      const rightKey = repoKey(right);
      expectFilesystemSafeKey(leftKey);
      expectFilesystemSafeKey(rightKey);
      expect(leftKey).not.toBe(rightKey);
    }
  });

  it("distinguishes identities that share a long common prefix past any truncation", () => {
    const prefix = `gitlab.com/${"verylongsubgroupsegment/".repeat(40)}`;
    const a = `${prefix}repo-a`;
    const b = `${prefix}repo-b`;
    const keyA = repoKey(a);
    const keyB = repoKey(b);
    expectFilesystemSafeKey(keyA);
    expectFilesystemSafeKey(keyB);
    expect(keyA).not.toBe(keyB);
  });

  it("stays bounded no matter how long the identity is", () => {
    const lengths = [0, 1, 64, 255, 256, 1024, 10000, 100000];
    for (const length of lengths) {
      const id = `github.com/owner/${"x".repeat(length)}`;
      const key = repoKey(id);
      expectFilesystemSafeKey(key);
    }

    const monstrous = localRepoId(`/${"segment/".repeat(20000)}repo`);
    expectFilesystemSafeKey(repoKey(monstrous));
  });

  it("never leaks a path separator, a space, or a colon into the key", () => {
    const identities = [
      "github.com:2222/owner/repo",
      localRepoId("/home/timothy/My Projects/ghost rail"),
      localRepoId("C:\\Users\\timothy\\dev\\ghostrail"),
      "gitlab.com/group/sub/repo",
    ];
    for (const id of identities) {
      const key = repoKey(id);
      expectFilesystemSafeKey(key);
      expect(key.includes(":")).toBe(false);
    }
  });

  it("gives distinct keys to distinct identities across a realistic set", () => {
    const identities = [
      "github.com/timothyjordan/ghostrail",
      "github.com/timothyjordan/ghostrail-2",
      "github.com/timothyjordan/Ghostrail",
      "gitlab.com/timothyjordan/ghostrail",
      "git.example.org:2222/timothyjordan/ghostrail",
      "git.example.org:2223/timothyjordan/ghostrail",
      "gitlab.com/group/sub/ghostrail",
      "gitlab.com/group/ghostrail",
      localRepoId("/home/timothy/dev/ghostrail"),
      localRepoId("/home/timothy/dev/ghostrail-2"),
      localRepoId("/Users/timothy/dev/ghostrail"),
    ];
    const keys = identities.map((id) => repoKey(id));
    for (const key of keys) {
      expectFilesystemSafeKey(key);
    }
    expect(new Set(keys).size).toBe(identities.length);
  });

  it("never throws, for any string", () => {
    for (const input of HOSTILE_INPUTS) {
      expect(() => repoKey(input)).not.toThrow();
      expectFilesystemSafeKey(repoKey(input));
    }
  });
});

describe("the three functions together", () => {
  it("keys one repo the same from any checkout, and two repos differently", () => {
    const checkoutA = canonicalRepoId("git@github.com:timothyjordan/ghostrail.git");
    const checkoutB = canonicalRepoId("https://github.com/TimothyJordan/Ghostrail");
    expect(checkoutA).toBeDefined();
    expect(checkoutB).toBe(checkoutA);
    if (checkoutA === undefined || checkoutB === undefined) return;
    expect(repoKey(checkoutA)).toBe(repoKey(checkoutB));

    const otherRepo = canonicalRepoId("https://github.com/timothyjordan/other");
    expect(otherRepo).toBeDefined();
    if (otherRepo === undefined) return;
    expect(repoKey(otherRepo)).not.toBe(repoKey(checkoutA));
  });

  it("falls back to a local identity that never collides with a canonical one", () => {
    const remoteless = "/home/timothy/dev/ghostrail";
    expect(canonicalRepoId(remoteless)).toBeUndefined();

    const localId = localRepoId(remoteless);
    const canonicalId = canonicalRepoId("git@github.com:owner/repo.git");
    expect(canonicalId).toBeDefined();
    if (canonicalId === undefined) return;

    expect(localId).not.toBe(canonicalId);
    expect(repoKey(localId)).not.toBe(repoKey(canonicalId));
  });
});
