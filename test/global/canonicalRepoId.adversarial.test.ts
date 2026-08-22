import { describe, expect, it } from "vitest";

import { canonicalRepoId, localRepoId, repoKey } from "../../src/global/repo-id.js";

/**
 * Adversarial tests for `canonicalRepoId` (TJ-1584).
 *
 * The oracle is the spec: "a ghostrail is keyed on its repo, not its
 * directory". Every assertion below traces to a line of that spec, not to the
 * implementation.
 *
 * Canonical form: `host[:port]/path/to/repo`, lowercased, userinfo dropped,
 * scheme-default port dropped, one trailing `.git` and any trailing slashes
 * stripped, undefined for anything that is not a remote.
 */

const CANONICAL = "github.com/timothyjordan/ghostrail";

/** The four spellings the spec draws as collapsing to one string. */
const ONE_REPO_SPELLINGS = [
  "git@github.com:timothyjordan/ghostrail.git",
  "https://github.com/timothyjordan/ghostrail",
  "https://github.com/timothyjordan/ghostrail.git",
  "ssh://git@github.com:22/timothyjordan/ghostrail",
];

describe("canonicalRepoId: every spelling of one repo is one string", () => {
  for (const remote of ONE_REPO_SPELLINGS) {
    it(`canonicalizes ${remote}`, () => {
      expect(canonicalRepoId(remote)).toBe(CANONICAL);
    });
  }

  it("collapses all four spellings to a single distinct value", () => {
    const results = ONE_REPO_SPELLINGS.map((r) => canonicalRepoId(r));
    expect(new Set(results).size).toBe(1);
  });

  it("reads the scp-like form without .git", () => {
    expect(canonicalRepoId("git@github.com:timothyjordan/ghostrail")).toBe(CANONICAL);
  });

  it("reads the git:// URL form", () => {
    expect(canonicalRepoId("git://github.com/timothyjordan/ghostrail.git")).toBe(CANONICAL);
  });

  it("reads the http URL form", () => {
    expect(canonicalRepoId("http://github.com/timothyjordan/ghostrail")).toBe(CANONICAL);
  });
});

describe("canonicalRepoId: userinfo is a credential, not identity", () => {
  it("drops a bare username", () => {
    expect(canonicalRepoId("https://timothyjordan@github.com/timothyjordan/ghostrail")).toBe(
      CANONICAL,
    );
  });

  it("drops user:password", () => {
    expect(canonicalRepoId("https://user:hunter2@github.com/timothyjordan/ghostrail.git")).toBe(
      CANONICAL,
    );
  });

  it("drops a token-style credential", () => {
    expect(
      canonicalRepoId("https://x-access-token:ghp_AAAA1234@github.com/timothyjordan/ghostrail"),
    ).toBe(CANONICAL);
  });

  it("drops the ssh user", () => {
    expect(canonicalRepoId("ssh://git@github.com/timothyjordan/ghostrail")).toBe(CANONICAL);
  });

  it("gives the same identity with and without a credential", () => {
    expect(canonicalRepoId("https://user:tok@github.com/a/b")).toBe(
      canonicalRepoId("https://github.com/a/b"),
    );
  });
});

describe("canonicalRepoId: default ports drop, other ports stay", () => {
  it("drops :22 for ssh", () => {
    expect(canonicalRepoId("ssh://git@github.com:22/a/b")).toBe("github.com/a/b");
  });

  it("drops :443 for https", () => {
    expect(canonicalRepoId("https://github.com:443/a/b")).toBe("github.com/a/b");
  });

  it("drops :80 for http", () => {
    expect(canonicalRepoId("http://github.com:80/a/b")).toBe("github.com/a/b");
  });

  it("drops :9418 for git", () => {
    expect(canonicalRepoId("git://github.com:9418/a/b")).toBe("github.com/a/b");
  });

  it("keeps a non-default ssh port", () => {
    expect(canonicalRepoId("ssh://git@git.example.com:2222/a/b")).toBe("git.example.com:2222/a/b");
  });

  it("keeps a non-default https port", () => {
    expect(canonicalRepoId("https://git.example.com:8443/a/b")).toBe("git.example.com:8443/a/b");
  });

  it("drops only the port that is default for THIS scheme (443 is not ssh default)", () => {
    expect(canonicalRepoId("ssh://git@github.com:443/a/b")).toBe("github.com:443/a/b");
  });

  it("drops only the port that is default for THIS scheme (22 is not https default)", () => {
    expect(canonicalRepoId("https://github.com:22/a/b")).toBe("github.com:22/a/b");
  });

  it("drops only the port that is default for THIS scheme (80 is not https default)", () => {
    expect(canonicalRepoId("https://github.com:80/a/b")).toBe("github.com:80/a/b");
  });

  it("keeps two different non-default ports distinct", () => {
    const a = canonicalRepoId("ssh://git@git.example.com:2222/a/b");
    const b = canonicalRepoId("ssh://git@git.example.com:2223/a/b");
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(a).not.toBe(b);
  });

  it("keeps a non-default port distinct from no port", () => {
    const withPort = canonicalRepoId("https://git.example.com:8443/a/b");
    const withoutPort = canonicalRepoId("https://git.example.com/a/b");
    expect(withPort).toBeDefined();
    expect(withoutPort).toBeDefined();
    expect(withPort).not.toBe(withoutPort);
  });
});

describe("canonicalRepoId: trailing .git and slashes", () => {
  it("strips a trailing .git", () => {
    expect(canonicalRepoId("https://github.com/a/b.git")).toBe("github.com/a/b");
  });

  it("strips a single trailing slash", () => {
    expect(canonicalRepoId("https://github.com/a/b/")).toBe("github.com/a/b");
  });

  it("strips several trailing slashes", () => {
    expect(canonicalRepoId("https://github.com/a/b///")).toBe("github.com/a/b");
  });

  it("strips a trailing .git followed by a slash", () => {
    expect(canonicalRepoId("https://github.com/a/b.git/")).toBe("github.com/a/b");
  });

  it("strips only ONE trailing .git", () => {
    expect(canonicalRepoId("https://github.com/a/b.git.git")).toBe("github.com/a/b.git");
  });

  it("does not strip .git from the middle of a path segment", () => {
    expect(canonicalRepoId("https://github.com/a/b.github")).toBe("github.com/a/b.github");
  });

  it("does not strip a repo whose whole name is not a .git suffix of something", () => {
    // `.gitignore` is not a `.git` suffix; nothing should be removed.
    expect(canonicalRepoId("https://github.com/a/.gitignore")).toBe("github.com/a/.gitignore");
  });

  it("strips .git from the scp form too", () => {
    expect(canonicalRepoId("git@github.com:a/b.git")).toBe("github.com/a/b");
  });
});

describe("canonicalRepoId: the whole result is lowercased", () => {
  it("lowercases the host", () => {
    expect(canonicalRepoId("https://GitHub.COM/timothyjordan/ghostrail")).toBe(CANONICAL);
  });

  it("lowercases the path", () => {
    expect(canonicalRepoId("https://github.com/TimothyJordan/GhostRail")).toBe(CANONICAL);
  });

  it("lowercases the scheme without changing the result", () => {
    expect(canonicalRepoId("HTTPS://github.com/timothyjordan/ghostrail")).toBe(CANONICAL);
  });

  it("treats an uppercase .GIT suffix as the same spelling", () => {
    expect(canonicalRepoId("HTTPS://GitHub.COM/TimothyJordan/GhostRail.GIT")).toBe(CANONICAL);
  });

  it("lowercases the scp form as well", () => {
    expect(canonicalRepoId("GIT@GitHub.com:TimothyJordan/GhostRail.git")).toBe(CANONICAL);
  });

  it("never returns a character in A-Z", () => {
    const remotes = [
      "https://GITHUB.com/OWNER/REPO",
      "git@GitLab.com:Group/Sub/Repo.git",
      "ssh://Git@Example.COM:2222/A/B",
      "HTTP://Example.com/X",
    ];
    for (const remote of remotes) {
      const id = canonicalRepoId(remote);
      expect(id).toBeDefined();
      if (id !== undefined) {
        expect(id).toBe(id.toLowerCase());
        expect(/[A-Z]/.test(id)).toBe(false);
      }
    }
  });
});

describe("canonicalRepoId: path segments are kept, all of them", () => {
  it("keeps a three-segment GitLab subgroup path", () => {
    expect(canonicalRepoId("https://gitlab.com/group/sub/repo.git")).toBe(
      "gitlab.com/group/sub/repo",
    );
  });

  it("keeps a deep subgroup path", () => {
    expect(canonicalRepoId("https://gitlab.com/a/b/c/d/e.git")).toBe("gitlab.com/a/b/c/d/e");
  });

  it("keeps a subgroup path in the scp form", () => {
    expect(canonicalRepoId("git@gitlab.com:group/sub/repo.git")).toBe("gitlab.com/group/sub/repo");
  });

  it("keeps a three-segment path distinct from a two-segment one", () => {
    const three = canonicalRepoId("https://gitlab.com/group/sub/repo");
    const two = canonicalRepoId("https://gitlab.com/group/repo");
    expect(three).toBeDefined();
    expect(two).toBeDefined();
    expect(three).not.toBe(two);
  });

  it("accepts a single path segment", () => {
    expect(canonicalRepoId("https://git.example.com/repo.git")).toBe("git.example.com/repo");
  });
});

describe("canonicalRepoId: undefined for anything that is not a remote", () => {
  const notRemotes: ReadonlyArray<readonly [string, string]> = [
    ["empty string", ""],
    ["single space", " "],
    ["spaces only", "     "],
    ["tab and newline only", "\t\n"],
    ["absolute posix path", "/home/timothy/Development/Projects/ghostrail"],
    ["absolute posix path with trailing slash", "/home/timothy/ghostrail/"],
    ["relative path", "./ghostrail"],
    ["parent-relative path", "../ghostrail"],
    ["home-relative path", "~/Development/ghostrail"],
    ["bare relative name", "ghostrail"],
    ["windows path", "C:\\Users\\timothy\\ghostrail"],
    ["file URL", "file:///home/timothy/Development/Projects/ghostrail"],
    ["file URL with host", "file://localhost/home/timothy/ghostrail"],
    ["file URL with .git", "file:///home/timothy/ghostrail.git"],
    ["a local: identity fed back in", "local:/home/timothy/ghostrail"],
  ];

  for (const entry of notRemotes) {
    const label = entry[0];
    const input = entry[1];
    it(`returns undefined for ${label}`, () => {
      expect(canonicalRepoId(input)).toBeUndefined();
    });
  }
});

describe("canonicalRepoId: a bare host identifies no repo", () => {
  const bareHosts: ReadonlyArray<readonly [string, string]> = [
    ["https host only", "https://github.com"],
    ["https host with trailing slash", "https://github.com/"],
    ["https host with several trailing slashes", "https://github.com///"],
    ["ssh host only", "ssh://git@github.com"],
    ["ssh host with default port", "ssh://git@github.com:22"],
    ["ssh host with default port and slash", "ssh://git@github.com:22/"],
    ["https host with non-default port", "https://git.example.com:8443"],
    ["https host with non-default port and slash", "https://git.example.com:8443/"],
    ["scp form with empty path", "git@github.com:"],
    ["scp form with only slashes as path", "git@github.com:/"],
    ["scp form with no colon at all", "git@github.com"],
    ["git URL host only", "git://github.com"],
  ];

  for (const entry of bareHosts) {
    const label = entry[0];
    const input = entry[1];
    it(`returns undefined for ${label}`, () => {
      expect(canonicalRepoId(input)).toBeUndefined();
    });
  }
});

describe("canonicalRepoId: must not merge two different repos", () => {
  it("keeps differing hosts distinct", () => {
    const a = canonicalRepoId("https://github.com/owner/repo");
    const b = canonicalRepoId("https://gitlab.com/owner/repo");
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(a).not.toBe(b);
  });

  it("keeps differing owners distinct", () => {
    const a = canonicalRepoId("https://github.com/owner-one/repo");
    const b = canonicalRepoId("https://github.com/owner-two/repo");
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(a).not.toBe(b);
  });

  it("keeps differing repo names distinct", () => {
    const a = canonicalRepoId("git@github.com:owner/repo-one.git");
    const b = canonicalRepoId("git@github.com:owner/repo-two.git");
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(a).not.toBe(b);
  });

  it("keeps a subdomain distinct from its parent host", () => {
    const a = canonicalRepoId("https://git.example.com/owner/repo");
    const b = canonicalRepoId("https://example.com/owner/repo");
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(a).not.toBe(b);
  });

  it("produces a distinct value for each of a battery of distinct repos", () => {
    const remotes = [
      "https://github.com/owner/repo",
      "https://github.com/owner/repo2",
      "https://github.com/owner2/repo",
      "https://gitlab.com/owner/repo",
      "https://gitlab.com/owner/sub/repo",
      "ssh://git@github.com:2222/owner/repo",
      "ssh://git@github.com:2223/owner/repo",
      "https://git.example.com/owner/repo",
    ];
    const ids = remotes.map((r) => canonicalRepoId(r));
    for (const id of ids) {
      expect(id).toBeDefined();
    }
    expect(new Set(ids).size).toBe(remotes.length);
  });
});

describe("canonicalRepoId: shape of a returned identity", () => {
  const goodRemotes = [
    "git@github.com:timothyjordan/ghostrail.git",
    "https://github.com/timothyjordan/ghostrail",
    "ssh://git@github.com:22/timothyjordan/ghostrail",
    "https://gitlab.com/group/sub/repo.git",
    "ssh://git@git.example.com:2222/a/b",
    "git://github.com/a/b",
    "http://example.com/a/b/",
  ];

  it("never starts with the local: prefix", () => {
    for (const remote of goodRemotes) {
      const id = canonicalRepoId(remote);
      expect(id).toBeDefined();
      if (id !== undefined) {
        expect(id.startsWith("local:")).toBe(false);
      }
    }
  });

  it("is host[:port]/path with no scheme, no userinfo, no whitespace", () => {
    for (const remote of goodRemotes) {
      const id = canonicalRepoId(remote);
      expect(id).toBeDefined();
      if (id !== undefined) {
        expect(id).not.toContain("://");
        expect(id).not.toContain("@");
        expect(/\s/.test(id)).toBe(false);
        expect(id.startsWith("/")).toBe(false);
        expect(id.endsWith("/")).toBe(false);
        expect(id.endsWith(".git")).toBe(false);
        expect(id).toContain("/");
      }
    }
  });
});

describe("canonicalRepoId: never throws, for any string", () => {
  const hostile = [
    "",
    " ",
    "\n",
    "\t\t",
    ":",
    "::",
    ":::",
    "/",
    "//",
    "///",
    "://",
    "http://",
    "https://",
    "ssh://",
    "git@",
    "git@:",
    "@",
    "@@@",
    "https://@/",
    "https://:@:/",
    "https://github.com:notaport/a/b",
    "https://github.com:-1/a/b",
    "https://github.com:99999999999999/a/b",
    "https://github.com:/a/b",
    "ssh://git@[::1]:22/a/b",
    "https://[::1]/a/b",
    "https://127.0.0.1:8443/a/b",
    "weird-scheme://github.com/a/b",
    "HTTPS://GITHUB.COM/A/B",
    "\u0000",
    "https://github.com/a/\u0000b",
    "https://gîthub.com/ünïcode/répo.git",
    "https://github.com/\uD800/b",
    "💥",
    "https://github.com/💥/💥.git",
    "a".repeat(10000),
    `https://github.com/${"a".repeat(5000)}/${"b".repeat(5000)}.git`,
    "https://github.com/a/b?query=1",
    "https://github.com/a/b#fragment",
    "https://github.com/a/b b",
    "local:/home/x",
    "local:",
    "../../../etc/passwd",
    "C:/Users/timothy/repo",
    "\\\\server\\share\\repo",
  ];

  for (const input of hostile) {
    it(`does not throw for ${JSON.stringify(input).slice(0, 60)}`, () => {
      expect(() => canonicalRepoId(input)).not.toThrow();
    });
  }

  it("returns either a string or undefined for every hostile input, never local:", () => {
    for (const input of hostile) {
      const id = canonicalRepoId(input);
      if (id !== undefined) {
        expect(typeof id).toBe("string");
        expect(id.startsWith("local:")).toBe(false);
      }
    }
  });
});

describe("canonicalRepoId: pure", () => {
  it("returns the same output for the same input, repeatedly", () => {
    for (const remote of [...ONE_REPO_SPELLINGS, "https://gitlab.com/a/b/c", "/not/a/remote", ""]) {
      const first = canonicalRepoId(remote);
      const second = canonicalRepoId(remote);
      const third = canonicalRepoId(remote);
      expect(second).toBe(first);
      expect(third).toBe(first);
    }
  });

  it("does not modify the input string", () => {
    const remote = "https://User@GitHub.com/Owner/Repo.git/";
    const copy = `${remote}`;
    canonicalRepoId(remote);
    expect(remote).toBe(copy);
  });

  it("is order-independent: interleaving other calls changes nothing", () => {
    const first = canonicalRepoId("https://github.com/a/b");
    canonicalRepoId("ssh://git@other.example.com:2222/x/y");
    canonicalRepoId("");
    const again = canonicalRepoId("https://github.com/a/b");
    expect(again).toBe(first);
  });
});

describe("localRepoId", () => {
  it("returns local: followed by the path unchanged", () => {
    expect(localRepoId("/home/timothy/Development/Projects/ghostrail")).toBe(
      "local:/home/timothy/Development/Projects/ghostrail",
    );
  });

  it("does not case-fold the path", () => {
    expect(localRepoId("/Users/Timothy/GhostRail")).toBe("local:/Users/Timothy/GhostRail");
  });

  it("keeps a trailing slash verbatim", () => {
    expect(localRepoId("/home/timothy/ghostrail/")).toBe("local:/home/timothy/ghostrail/");
  });

  it("keeps spaces and dots verbatim", () => {
    expect(localRepoId("/home/timothy/my repo.git")).toBe("local:/home/timothy/my repo.git");
  });

  it("always starts with the local: prefix", () => {
    for (const p of ["/a", "/a/b", "/Users/T/X", "/home/timothy/ghostrail-2"]) {
      expect(localRepoId(p).startsWith("local:")).toBe(true);
    }
  });

  it("never collides with a canonical host identity", () => {
    const canonical = canonicalRepoId("git@github.com:timothyjordan/ghostrail.git");
    const local = localRepoId("/home/timothy/Development/Projects/ghostrail");
    expect(canonical).toBeDefined();
    expect(local).not.toBe(canonical);
  });

  it("keeps two different checkouts of one repo distinct as local ids", () => {
    expect(localRepoId("/home/timothy/one")).not.toBe(localRepoId("/home/timothy/two"));
  });
});

describe("repoKey", () => {
  const identities = [
    "github.com/timothyjordan/ghostrail",
    "gitlab.com/group/sub/repo",
    "git.example.com:2222/a/b",
    "local:/home/timothy/Development/Projects/ghostrail",
    "local:/Users/Timothy/My Repo (copy)",
    `github.com/${"a".repeat(400)}/${"b".repeat(400)}`,
    "////",
    "---",
    "💥",
    " ",
  ];

  it("uses only a-z, 0-9, dot, underscore and hyphen", () => {
    for (const id of identities) {
      expect(repoKey(id)).toMatch(/^[a-z0-9._-]+$/);
    }
  });

  it("is never empty, even for an identity that folds away to nothing", () => {
    for (const id of ["", " ", "////", "---", "\u0000", "💥"]) {
      expect(repoKey(id).length).toBeGreaterThan(0);
    }
  });

  it("contains no slash, backslash or space", () => {
    for (const id of identities) {
      const key = repoKey(id);
      expect(key).not.toContain("/");
      expect(key).not.toContain("\\");
      expect(key).not.toContain(" ");
    }
  });

  it("has no leading or trailing hyphen", () => {
    for (const id of [...identities, "-github.com/a/b-", "///a///", "- - -"]) {
      const key = repoKey(id);
      expect(key.startsWith("-")).toBe(false);
      expect(key.endsWith("-")).toBe(false);
    }
  });

  it("collapses runs of hyphens to one", () => {
    for (const id of identities) {
      expect(repoKey(id)).not.toContain("--");
    }
  });

  it("is bounded in length", () => {
    for (const id of [...identities, `github.com/${"x".repeat(50000)}`]) {
      expect(repoKey(id).length).toBeLessThanOrEqual(255);
    }
  });

  it("is deterministic", () => {
    for (const id of identities) {
      expect(repoKey(id)).toBe(repoKey(id));
    }
  });

  it("distinguishes two identities that fold to the same readable stem", () => {
    // Both fold to `github.com-owner-repo` once `/` becomes `-`.
    expect(repoKey("github.com/owner/repo")).not.toBe(repoKey("github.com-owner-repo"));
  });

  it("distinguishes two long identities that differ only past the truncation point", () => {
    const stem = `github.com/owner/${"a".repeat(600)}`;
    expect(repoKey(`${stem}-one`)).not.toBe(repoKey(`${stem}-two`));
  });

  it("distinguishes a canonical identity from the local identity of its checkout", () => {
    expect(repoKey("github.com/timothyjordan/ghostrail")).not.toBe(
      repoKey("local:/home/timothy/github.com/timothyjordan/ghostrail"),
    );
  });

  it("gives distinct keys to a battery of distinct identities", () => {
    const keys = identities.map((id) => repoKey(id));
    expect(new Set(keys).size).toBe(identities.length);
  });

  it("does not throw for any string", () => {
    for (const id of [...identities, "", "\u0000", "\uD800", "a".repeat(100000)]) {
      expect(() => repoKey(id)).not.toThrow();
    }
  });
});
