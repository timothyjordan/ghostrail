import { describe, expect, it } from "vitest";

import { worktreeAddArgs } from "../../src/backend/local-worktree.js";

/**
 * Tests written from the TJ-1564 spec only.
 *
 * The contract under test:
 *   create mode -> ["worktree", "add", "-B", branch, dir, baseBranch]
 *   attach mode -> ["worktree", "add", dir, branch]
 *   an omitted mode behaves as create
 *
 * Values are argv elements, never a shell string: nothing is quoted, escaped,
 * trimmed, rewritten, or concatenated.
 */

const DIR = "/tmp/ghostrail/work/tj-1564";
const BRANCH = "ghostrail/tj-1564-provisioning-past-a-stale-branch";
const BASE = "main";

/** Values that a shell would mangle but argv must carry verbatim. */
const HOSTILE_VALUES: readonly string[] = [
  "a directory with spaces",
  'has"a double quote',
  "has'a single quote",
  "has$DOLLAR and ${BRACES}",
  "has`backticks`",
  "has\nnewline",
  "  leading and trailing whitespace  ",
  "\ttab\t",
  "has;semicolon && and | pipe",
  "has*glob?chars[]",
  "has\\backslash",
  "-B",
  "--force",
  "",
];

describe("worktreeAddArgs: create mode", () => {
  it("returns exactly the documented create argv", () => {
    expect(worktreeAddArgs(DIR, BRANCH, BASE, "create")).toEqual([
      "worktree",
      "add",
      "-B",
      BRANCH,
      DIR,
      BASE,
    ]);
  });

  it("treats an omitted mode as create mode", () => {
    expect(worktreeAddArgs(DIR, BRANCH, BASE)).toEqual([
      "worktree",
      "add",
      "-B",
      BRANCH,
      DIR,
      BASE,
    ]);
  });

  it("treats an explicitly undefined mode as create mode", () => {
    expect(worktreeAddArgs(DIR, BRANCH, BASE, undefined)).toEqual(
      worktreeAddArgs(DIR, BRANCH, BASE, "create"),
    );
  });

  it("is 6 elements", () => {
    expect(worktreeAddArgs(DIR, BRANCH, BASE, "create")).toHaveLength(6);
  });

  it("starts at the `worktree` subcommand, not at `git`", () => {
    const argv = worktreeAddArgs(DIR, BRANCH, BASE, "create");
    expect(argv[0]).toBe("worktree");
    expect(argv[1]).toBe("add");
    expect(argv).not.toContain("git");
    expect(argv).not.toContain("-C");
  });

  it("uses -B, and never -b", () => {
    const argv = worktreeAddArgs(DIR, BRANCH, BASE, "create");
    expect(argv).toContain("-B");
    expect(argv).not.toContain("-b");
  });

  it("never uses --force (git must keep refusing a branch owned by another worktree)", () => {
    const argv = worktreeAddArgs(DIR, BRANCH, BASE, "create");
    expect(argv).not.toContain("--force");
    expect(argv).not.toContain("-f");
    expect(argv.some((a) => a.startsWith("--force"))).toBe(false);
  });

  it("orders flags, then the path, then the commit-ish", () => {
    const argv = worktreeAddArgs(DIR, BRANCH, BASE, "create");
    const flagIndex = argv.indexOf("-B");
    const pathIndex = argv.indexOf(DIR);
    const baseIndex = argv.indexOf(BASE);
    expect(flagIndex).toBeLessThan(pathIndex);
    expect(pathIndex).toBeLessThan(baseIndex);
    // The branch is the argument to -B, so it sits immediately after it.
    expect(argv[flagIndex + 1]).toBe(BRANCH);
  });

  it("does not swap the path and the commit-ish", () => {
    const argv = worktreeAddArgs(DIR, BRANCH, BASE, "create");
    expect(argv[4]).toBe(DIR);
    expect(argv[5]).toBe(BASE);
  });

  it("emits no element that is neither a documented literal nor a given value", () => {
    const allowed = new Set(["worktree", "add", "-B", BRANCH, DIR, BASE]);
    for (const element of worktreeAddArgs(DIR, BRANCH, BASE, "create")) {
      expect(allowed.has(element)).toBe(true);
    }
  });

  it("carries the base branch through when it is not `main`", () => {
    expect(worktreeAddArgs(DIR, BRANCH, "origin/release-1.2", "create")).toEqual([
      "worktree",
      "add",
      "-B",
      BRANCH,
      DIR,
      "origin/release-1.2",
    ]);
  });

  it("carries a commit sha as the commit-ish unchanged", () => {
    const sha = "9f1c0a0b2d3e4f5061728394a5b6c7d8e9f00112";
    expect(worktreeAddArgs(DIR, BRANCH, sha, "create")[5]).toBe(sha);
  });
});

describe("worktreeAddArgs: attach mode", () => {
  it("returns exactly the documented attach argv", () => {
    expect(worktreeAddArgs(DIR, BRANCH, BASE, "attach")).toEqual(["worktree", "add", DIR, BRANCH]);
  });

  it("is 4 elements", () => {
    expect(worktreeAddArgs(DIR, BRANCH, BASE, "attach")).toHaveLength(4);
  });

  it("does not include the base branch anywhere", () => {
    const argv = worktreeAddArgs(DIR, BRANCH, "some-unmistakable-base-ref", "attach");
    expect(argv).not.toContain("some-unmistakable-base-ref");
    expect(argv.join(" ")).not.toContain("some-unmistakable-base-ref");
  });

  it("ignores the base branch entirely: any base yields the same argv", () => {
    const a = worktreeAddArgs(DIR, BRANCH, "main", "attach");
    const b = worktreeAddArgs(DIR, BRANCH, "develop", "attach");
    const c = worktreeAddArgs(DIR, BRANCH, "", "attach");
    expect(a).toEqual(b);
    expect(b).toEqual(c);
  });

  it("includes no flags at all", () => {
    const argv = worktreeAddArgs(DIR, BRANCH, BASE, "attach");
    expect(argv).not.toContain("-B");
    expect(argv).not.toContain("-b");
    expect(argv).not.toContain("--force");
    expect(argv).not.toContain("--detach");
    const flags = argv.filter((a) => a.startsWith("-"));
    expect(flags).toEqual([]);
  });

  it("puts the path before the branch", () => {
    const argv = worktreeAddArgs(DIR, BRANCH, BASE, "attach");
    expect(argv[2]).toBe(DIR);
    expect(argv[3]).toBe(BRANCH);
  });

  it("emits no element that is neither a documented literal nor a given value", () => {
    const allowed = new Set(["worktree", "add", BRANCH, DIR]);
    for (const element of worktreeAddArgs(DIR, BRANCH, BASE, "attach")) {
      expect(allowed.has(element)).toBe(true);
    }
  });

  it("differs from create mode", () => {
    expect(worktreeAddArgs(DIR, BRANCH, BASE, "attach")).not.toEqual(
      worktreeAddArgs(DIR, BRANCH, BASE, "create"),
    );
  });
});

describe("worktreeAddArgs: values are argv elements, never a shell string", () => {
  for (const value of HOSTILE_VALUES) {
    it(`passes a directory ${JSON.stringify(value)} through verbatim as one element`, () => {
      const created = worktreeAddArgs(value, BRANCH, BASE, "create");
      expect(created).toEqual(["worktree", "add", "-B", BRANCH, value, BASE]);
      expect(created[4]).toBe(value);

      const attached = worktreeAddArgs(value, BRANCH, BASE, "attach");
      expect(attached).toEqual(["worktree", "add", value, BRANCH]);
      expect(attached[2]).toBe(value);
    });

    it(`passes a branch ${JSON.stringify(value)} through verbatim as one element`, () => {
      const created = worktreeAddArgs(DIR, value, BASE, "create");
      expect(created).toEqual(["worktree", "add", "-B", value, DIR, BASE]);
      expect(created[3]).toBe(value);

      const attached = worktreeAddArgs(DIR, value, BASE, "attach");
      expect(attached).toEqual(["worktree", "add", DIR, value]);
      expect(attached[3]).toBe(value);
    });

    it(`passes a base branch ${JSON.stringify(value)} through verbatim as one element`, () => {
      const created = worktreeAddArgs(DIR, BRANCH, value, "create");
      expect(created).toEqual(["worktree", "add", "-B", BRANCH, DIR, value]);
      expect(created[5]).toBe(value);
    });
  }

  it("does not quote a value containing spaces", () => {
    const spaced = "/tmp/my work/tree";
    const argv = worktreeAddArgs(spaced, BRANCH, BASE, "create");
    expect(argv[4]).toBe(spaced);
    expect(argv[4]).not.toBe(`"${spaced}"`);
    expect(argv[4]).not.toBe(`'${spaced}'`);
  });

  it("does not escape a value containing a dollar sign or a backslash", () => {
    const tricky = "feature/$USER\\thing";
    const argv = worktreeAddArgs(DIR, tricky, BASE, "create");
    expect(argv[3]).toBe(tricky);
    expect(argv[3]).not.toContain("\\$");
  });

  it("does not trim leading or trailing whitespace off any value", () => {
    const padded = "  padded  ";
    const argv = worktreeAddArgs(padded, padded, padded, "create");
    expect(argv[3]).toBe(padded);
    expect(argv[4]).toBe(padded);
    expect(argv[5]).toBe(padded);
  });

  it("keeps an empty string as its own element rather than dropping it", () => {
    const created = worktreeAddArgs("", "", "", "create");
    expect(created).toEqual(["worktree", "add", "-B", "", "", ""]);
    expect(created).toHaveLength(6);

    const attached = worktreeAddArgs("", "", "", "attach");
    expect(attached).toEqual(["worktree", "add", "", ""]);
    expect(attached).toHaveLength(4);
  });

  it("never concatenates two values into one element", () => {
    const argv = worktreeAddArgs("DIRVAL", "BRANCHVAL", "BASEVAL", "create");
    expect(argv).not.toContain("DIRVAL BASEVAL");
    expect(argv).not.toContain("BRANCHVAL DIRVAL");
    expect(argv).not.toContain("-B BRANCHVAL");
    for (const element of argv) {
      const hits = ["DIRVAL", "BRANCHVAL", "BASEVAL"].filter((v) => element.includes(v));
      expect(hits.length).toBeLessThanOrEqual(1);
    }
  });

  it("keeps a value that happens to look like a flag as a plain value", () => {
    const argv = worktreeAddArgs("--force", "-b", "--detach", "create");
    expect(argv).toEqual(["worktree", "add", "-B", "-b", "--force", "--detach"]);
    expect(argv).toHaveLength(6);
  });
});

describe("worktreeAddArgs: purity", () => {
  it("returns a fresh array on every call", () => {
    const first = worktreeAddArgs(DIR, BRANCH, BASE, "create");
    const second = worktreeAddArgs(DIR, BRANCH, BASE, "create");
    expect(first).not.toBe(second);
    expect(first).toEqual(second);
  });

  it("returns a fresh array in attach mode too", () => {
    const first = worktreeAddArgs(DIR, BRANCH, BASE, "attach");
    const second = worktreeAddArgs(DIR, BRANCH, BASE, "attach");
    expect(first).not.toBe(second);
    expect(first).toEqual(second);
  });

  it("is not affected by mutating a previously returned array", () => {
    const first = worktreeAddArgs(DIR, BRANCH, BASE, "create");
    first[2] = "-b";
    first.push("--force");
    expect(worktreeAddArgs(DIR, BRANCH, BASE, "create")).toEqual([
      "worktree",
      "add",
      "-B",
      BRANCH,
      DIR,
      BASE,
    ]);
  });

  it("returns the same argv for the same arguments, every time", () => {
    const expected = ["worktree", "add", "-B", BRANCH, DIR, BASE];
    for (let i = 0; i < 25; i += 1) {
      expect(worktreeAddArgs(DIR, BRANCH, BASE, "create")).toEqual(expected);
    }
  });

  it("does not depend on call order between the two modes", () => {
    const createFirst = worktreeAddArgs(DIR, BRANCH, BASE, "create");
    const attach = worktreeAddArgs(DIR, BRANCH, BASE, "attach");
    const createAgain = worktreeAddArgs(DIR, BRANCH, BASE, "create");
    const attachAgain = worktreeAddArgs(DIR, BRANCH, BASE, "attach");
    expect(createAgain).toEqual(createFirst);
    expect(attachAgain).toEqual(attach);
  });

  it("leaves the caller's strings untouched", () => {
    const dir = `${DIR}`;
    const branch = `${BRANCH}`;
    const base = `${BASE}`;
    worktreeAddArgs(dir, branch, base, "create");
    worktreeAddArgs(dir, branch, base, "attach");
    expect(dir).toBe(DIR);
    expect(branch).toBe(BRANCH);
    expect(base).toBe(BASE);
  });

  it("produces argv whose elements are all strings", () => {
    for (const mode of ["create", "attach"] as const) {
      const argv = worktreeAddArgs(DIR, BRANCH, BASE, mode);
      expect(Array.isArray(argv)).toBe(true);
      for (const element of argv) {
        expect(typeof element).toBe("string");
      }
    }
  });
});
