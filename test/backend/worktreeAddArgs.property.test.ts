import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { worktreeAddArgs } from "../../src/backend/local-worktree.js";

const RUNS = { seed: 42, numRuns: 100 } as const;

/**
 * Characters the spec calls out explicitly: a value containing a space, a
 * quote, a dollar sign, or a newline must survive verbatim as one argv element.
 */
const nastyChar = fc.constantFrom(
  " ",
  '"',
  "'",
  "$",
  "\n",
  "\t",
  "\\",
  "`",
  ";",
  "|",
  "&",
  "*",
  "-",
  "/",
  "a",
  "Z",
  "0",
  "é",
  "🙂",
);

/** Arbitrary string values, biased towards shell-hostile content. */
const value = fc.oneof(
  fc.string({ unit: nastyChar, maxLength: 12 }),
  fc.string({ maxLength: 20 }),
  fc.constantFrom(
    "",
    " ",
    "main",
    "ghostrail/tj-1516-make-the-cli-self-update-more-clear",
    "/tmp/work dir/with space",
    'quote"inside',
    "dollar$sign",
    "line\nbreak",
    "-B",
    "-b",
    "--force",
    "worktree",
    "add",
  ),
);

const nonEmptyValue = value.filter((s) => s.length > 0);

const mode = fc.constantFrom<"create" | "attach" | undefined>("create", "attach", undefined);

describe("worktreeAddArgs (property)", () => {
  it("create mode returns exactly [worktree, add, -B, branch, dir, baseBranch]", () => {
    fc.assert(
      fc.property(value, value, value, (dir, branch, baseBranch) => {
        expect(worktreeAddArgs(dir, branch, baseBranch, "create")).toEqual([
          "worktree",
          "add",
          "-B",
          branch,
          dir,
          baseBranch,
        ]);
      }),
      RUNS,
    );
  });

  it("an omitted mode behaves exactly as create mode", () => {
    fc.assert(
      fc.property(value, value, value, (dir, branch, baseBranch) => {
        expect(worktreeAddArgs(dir, branch, baseBranch)).toEqual(
          worktreeAddArgs(dir, branch, baseBranch, "create"),
        );
      }),
      RUNS,
    );
  });

  it("an explicitly undefined mode behaves exactly as create mode", () => {
    fc.assert(
      fc.property(value, value, value, (dir, branch, baseBranch) => {
        expect(worktreeAddArgs(dir, branch, baseBranch, undefined)).toEqual([
          "worktree",
          "add",
          "-B",
          branch,
          dir,
          baseBranch,
        ]);
      }),
      RUNS,
    );
  });

  it("attach mode returns exactly [worktree, add, dir, branch]", () => {
    fc.assert(
      fc.property(value, value, value, (dir, branch, baseBranch) => {
        expect(worktreeAddArgs(dir, branch, baseBranch, "attach")).toEqual([
          "worktree",
          "add",
          dir,
          branch,
        ]);
      }),
      RUNS,
    );
  });

  it("create mode's argv is 6 elements and attach mode's is 4", () => {
    fc.assert(
      fc.property(value, value, value, (dir, branch, baseBranch) => {
        expect(worktreeAddArgs(dir, branch, baseBranch, "create")).toHaveLength(6);
        expect(worktreeAddArgs(dir, branch, baseBranch)).toHaveLength(6);
        expect(worktreeAddArgs(dir, branch, baseBranch, "attach")).toHaveLength(4);
      }),
      RUNS,
    );
  });

  it("every argv starts at the `worktree` subcommand followed by `add`", () => {
    fc.assert(
      fc.property(value, value, value, mode, (dir, branch, baseBranch, m) => {
        const argv = worktreeAddArgs(dir, branch, baseBranch, m);
        const first = argv[0];
        const second = argv[1];
        expect(first).toBe("worktree");
        expect(second).toBe("add");
        expect(argv).not.toContain("git");
      }),
      RUNS,
    );
  });

  it("create mode uses -B and never -b", () => {
    fc.assert(
      fc.property(nonEmptyValue, nonEmptyValue, nonEmptyValue, (dir, branch, baseBranch) => {
        fc.pre(dir !== "-b" && branch !== "-b" && baseBranch !== "-b");
        const argv = worktreeAddArgs(dir, branch, baseBranch, "create");
        const flag = argv[2];
        expect(flag).toBe("-B");
        expect(argv).not.toContain("-b");
      }),
      RUNS,
    );
  });

  it("create mode places the flag first, then the branch, then the path, then the commit-ish", () => {
    fc.assert(
      fc.property(fc.uniqueArray(nonEmptyValue, { minLength: 3, maxLength: 3 }), (values) => {
        const dir = values[0];
        const branch = values[1];
        const baseBranch = values[2];
        if (dir === undefined || branch === undefined || baseBranch === undefined) {
          throw new Error("unreachable: uniqueArray of length 3");
        }
        const argv = worktreeAddArgs(dir, branch, baseBranch, "create");
        // By index, not by searching for the value: pass-through is verbatim,
        // so a dir of "add" or a branch of "worktree" equals a literal the
        // argv already carries, and indexOf would find that one instead.
        expect(argv[2]).toBe("-B");
        expect(argv[3]).toBe(branch);
        expect(argv[4]).toBe(dir);
        expect(argv[5]).toBe(baseBranch);
      }),
      RUNS,
    );
  });

  it("attach mode places the path before the commit-ish", () => {
    fc.assert(
      fc.property(fc.uniqueArray(nonEmptyValue, { minLength: 3, maxLength: 3 }), (values) => {
        const dir = values[0];
        const branch = values[1];
        const baseBranch = values[2];
        if (dir === undefined || branch === undefined || baseBranch === undefined) {
          throw new Error("unreachable: uniqueArray of length 3");
        }
        const argv = worktreeAddArgs(dir, branch, baseBranch, "attach");
        // By index, for the same reason as the create-mode ordering property.
        expect(argv[2]).toBe(dir);
        expect(argv[3]).toBe(branch);
      }),
      RUNS,
    );
  });

  it("attach mode never includes baseBranch", () => {
    fc.assert(
      fc.property(fc.uniqueArray(nonEmptyValue, { minLength: 3, maxLength: 3 }), (values) => {
        const dir = values[0];
        const branch = values[1];
        const baseBranch = values[2];
        if (dir === undefined || branch === undefined || baseBranch === undefined) {
          throw new Error("unreachable: uniqueArray of length 3");
        }
        fc.pre(baseBranch !== "worktree" && baseBranch !== "add");
        expect(worktreeAddArgs(dir, branch, baseBranch, "attach")).not.toContain(baseBranch);
      }),
      RUNS,
    );
  });

  it("attach mode's argv is independent of baseBranch entirely", () => {
    fc.assert(
      fc.property(value, value, value, value, (dir, branch, baseA, baseB) => {
        expect(worktreeAddArgs(dir, branch, baseA, "attach")).toEqual(
          worktreeAddArgs(dir, branch, baseB, "attach"),
        );
      }),
      RUNS,
    );
  });

  it("attach mode includes no flags at all", () => {
    fc.assert(
      fc.property(nonEmptyValue, nonEmptyValue, nonEmptyValue, (dir, branch, baseBranch) => {
        const argv = worktreeAddArgs(dir, branch, baseBranch, "attach");
        // "adds no flags of its own", not "contains no flag-shaped string":
        // pass-through is verbatim, so a caller who names a branch "--force"
        // must get it back. Only the elements the function itself contributes
        // are in scope, which is what the filter below isolates.
        const flagsThatAreNotGivenValues = argv.filter(
          (el) => el.startsWith("-") && el !== dir && el !== branch && el !== baseBranch,
        );
        expect(flagsThatAreNotGivenValues).toEqual([]);
      }),
      RUNS,
    );
  });

  it("no mode ever uses --force (git's refusal on a checked-out branch is wanted)", () => {
    fc.assert(
      fc.property(
        nonEmptyValue,
        nonEmptyValue,
        nonEmptyValue,
        mode,
        (dir, branch, baseBranch, m) => {
          fc.pre(![dir, branch, baseBranch].some((v) => v === "--force" || v === "-f"));
          const argv = worktreeAddArgs(dir, branch, baseBranch, m);
          expect(argv).not.toContain("--force");
          expect(argv).not.toContain("-f");
        },
      ),
      RUNS,
    );
  });

  it("passes every value through verbatim, without quoting, escaping, or trimming", () => {
    fc.assert(
      fc.property(value, value, value, (dir, branch, baseBranch) => {
        const created = worktreeAddArgs(dir, branch, baseBranch, "create");
        expect(created).toContain(dir);
        expect(created).toContain(branch);
        expect(created).toContain(baseBranch);
        const attached = worktreeAddArgs(dir, branch, baseBranch, "attach");
        expect(attached).toContain(dir);
        expect(attached).toContain(branch);
      }),
      RUNS,
    );
  });

  it("emits only literals or the given values, never a concatenation of two", () => {
    fc.assert(
      fc.property(value, value, value, mode, (dir, branch, baseBranch, m) => {
        const allowed = new Set(["worktree", "add", "-B", dir, branch, baseBranch]);
        const argv = worktreeAddArgs(dir, branch, baseBranch, m);
        for (const el of argv) {
          expect(allowed.has(el)).toBe(true);
        }
      }),
      RUNS,
    );
  });

  it("keeps a value containing whitespace as exactly one element", () => {
    fc.assert(
      fc.property(
        fc.string({ unit: nastyChar, maxLength: 8 }).filter((s) => s.includes(" ")),
        nonEmptyValue,
        nonEmptyValue,
        mode,
        (spaced, branch, baseBranch, m) => {
          const argv = worktreeAddArgs(spaced, branch, baseBranch, m);
          expect(argv.filter((el) => el === spaced).length).toBeGreaterThanOrEqual(1);
          expect(argv.some((el) => el !== spaced && el.includes(spaced))).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it("returns a fresh array on every call", () => {
    fc.assert(
      fc.property(value, value, value, mode, (dir, branch, baseBranch, m) => {
        const a = worktreeAddArgs(dir, branch, baseBranch, m);
        const b = worktreeAddArgs(dir, branch, baseBranch, m);
        expect(a).not.toBe(b);
        expect(a).toEqual(b);
      }),
      RUNS,
    );
  });

  it("is unaffected by a caller mutating a previously returned array", () => {
    fc.assert(
      fc.property(value, value, value, mode, (dir, branch, baseBranch, m) => {
        const first = worktreeAddArgs(dir, branch, baseBranch, m);
        const snapshot = [...first];
        first.push("mutated");
        first[0] = "clobbered";
        expect(worktreeAddArgs(dir, branch, baseBranch, m)).toEqual(snapshot);
      }),
      RUNS,
    );
  });

  it("leaves the caller's strings untouched", () => {
    fc.assert(
      fc.property(value, value, value, mode, (dir, branch, baseBranch, m) => {
        const dirBefore = `${dir}`;
        const branchBefore = `${branch}`;
        const baseBefore = `${baseBranch}`;
        worktreeAddArgs(dir, branch, baseBranch, m);
        expect(dir).toBe(dirBefore);
        expect(branch).toBe(branchBefore);
        expect(baseBranch).toBe(baseBefore);
      }),
      RUNS,
    );
  });

  it("returns the same argv for the same arguments, every time", () => {
    fc.assert(
      fc.property(
        value,
        value,
        value,
        mode,
        fc.integer({ min: 2, max: 5 }),
        (dir, branch, baseBranch, m, times) => {
          const expected = worktreeAddArgs(dir, branch, baseBranch, m);
          for (let i = 0; i < times; i += 1) {
            expect(worktreeAddArgs(dir, branch, baseBranch, m)).toEqual(expected);
          }
        },
      ),
      RUNS,
    );
  });

  it("create and attach argvs differ whenever the values are distinct", () => {
    fc.assert(
      fc.property(fc.uniqueArray(nonEmptyValue, { minLength: 3, maxLength: 3 }), (values) => {
        const dir = values[0];
        const branch = values[1];
        const baseBranch = values[2];
        if (dir === undefined || branch === undefined || baseBranch === undefined) {
          throw new Error("unreachable: uniqueArray of length 3");
        }
        expect(worktreeAddArgs(dir, branch, baseBranch, "create")).not.toEqual(
          worktreeAddArgs(dir, branch, baseBranch, "attach"),
        );
      }),
      RUNS,
    );
  });
});
