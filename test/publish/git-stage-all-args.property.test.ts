import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import * as fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";

import { SCRATCH_DIR, gitStageAllArgs } from "../../src/publish/githost.js";

/* -------------------------------------------------------------------------- *
 * Spec (gitStageAllArgs):
 *  - returns git argument vectors, WITHOUT a leading `git`, to be run in order
 *    in the workspace root;
 *  - every invocation exits 0, including in a repo that gitignores the scratch
 *    dir, a repo with no scratch dir, and a repo with an unborn HEAD;
 *  - after running them the agent's created/modified/deleted files are staged;
 *  - after running them no path under `.ghostrail/` is staged, not even the
 *    deletion of a tracked one;
 *  - the function is pure: two calls return equal values;
 *  - no `:(exclude)` / `:!` magic pathspec, no `rm --cached`, no `-f`/`--force`,
 *    no literal `git` argument;
 *  - the scratch dir name comes from SCRATCH_DIR.
 * All assertions below come from that text only.
 * -------------------------------------------------------------------------- */

const SCRATCH_PREFIX = `${SCRATCH_DIR}/`;

/** A path the spec calls "under the scratch dir". */
function isScratchPath(p: string): boolean {
  const normalized = p.replace(/\\/g, "/").replace(/^\.\//, "");
  return normalized === SCRATCH_DIR || normalized.startsWith(SCRATCH_PREFIX);
}

/* ----------------------------- git plumbing ------------------------------- */

const tempRoots: string[] = [];

function gitEnv(home: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "testbot",
    GIT_AUTHOR_EMAIL: "testbot@example.invalid",
    GIT_COMMITTER_NAME: "testbot",
    GIT_COMMITTER_EMAIL: "testbot@example.invalid",
    GIT_AUTHOR_DATE: "2020-01-01T00:00:00 +0000",
    GIT_COMMITTER_DATE: "2020-01-01T00:00:00 +0000",
  };
}

/** Run git for test setup/inspection; throws if git fails. */
function git(repo: string, args: readonly string[]): string {
  return execFileSync("git", args as string[], {
    cwd: repo,
    env: gitEnv(repo),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

interface RunResult {
  args: string[];
  status: number;
  output: string;
}

/** Run one returned invocation, capturing its exit status instead of throwing. */
function runInvocation(repo: string, args: readonly string[]): RunResult {
  try {
    const stdout = execFileSync("git", args as string[], {
      cwd: repo,
      env: gitEnv(repo),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { args: [...args], status: 0, output: stdout };
  } catch (err) {
    const e = err as { status?: number; stderr?: string | Buffer; message?: string };
    return {
      args: [...args],
      status: typeof e.status === "number" ? e.status : 1,
      output: String(e.stderr ?? e.message ?? ""),
    };
  }
}

/** Run every returned invocation in the order given, in the workspace root. */
function runAll(repo: string, vectors: readonly (readonly string[])[]): RunResult[] {
  return vectors.map((v) => runInvocation(repo, v));
}

function expectAllExitedZero(results: readonly RunResult[]): void {
  for (const r of results) {
    expect(r.status, `invocation \`git ${r.args.join(" ")}\` exited ${r.status}: ${r.output}`).toBe(
      0,
    );
  }
}

/**
 * Paths with a staged (index-side) change, via porcelain status so it works with
 * an unborn HEAD too. Deletions staged in the index appear here as well.
 */
function stagedPaths(repo: string): string[] {
  const raw = git(repo, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  const fields = raw.split("\0").filter((f) => f.length > 0);
  const staged: string[] = [];
  for (let i = 0; i < fields.length; i += 1) {
    const record = fields[i] as string;
    const index = record[0];
    const target = record.slice(3);
    if (index === "R" || index === "C") i += 1; // skip the origin path field
    if (index !== " " && index !== "?" && index !== "!") staged.push(target);
  }
  return staged;
}

function writeFileAt(repo: string, rel: string, contents: string): void {
  const abs = path.join(repo, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, contents);
}

function makeRepo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gitstageall-"));
  tempRoots.push(root);
  git(root, ["init", "-b", "main"]);
  return root;
}

function withRepo<T>(fn: (repo: string) => T): T {
  const repo = makeRepo();
  try {
    return fn(repo);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

afterAll(() => {
  for (const root of tempRoots) fs.rmSync(root, { recursive: true, force: true });
});

/* ------------------------------ arbitraries ------------------------------- */

const segment = fc
  .array(fc.constantFrom(..."abcdefghijklmnop".split("")), { minLength: 1, maxLength: 6 })
  .map((cs) => cs.join(""));

/** Ordinary workspace-relative paths; never under the scratch dir. */
const relPath = fc.array(segment, { minLength: 1, maxLength: 3 }).map((p) => p.join("/"));

/** Drop paths that collide as file-vs-directory so they can coexist on disk. */
function prunePaths(paths: readonly string[]): string[] {
  const kept: string[] = [];
  for (const p of paths) {
    const clash = kept.some((q) => q === p || p.startsWith(`${q}/`) || q.startsWith(`${p}/`));
    if (!clash) kept.push(p);
  }
  return kept;
}

type Role = "created" | "modified" | "deleted";

interface Plan {
  created: string[];
  modified: string[];
  deleted: string[];
  scratch: string[];
}

const entryArb = fc.record({
  path: relPath,
  role: fc.constantFrom<Role>("created", "modified", "deleted"),
});

/** Arbitrary workspace change sets: some paths ordinary, some under `.ghostrail/`. */
const planArb: fc.Arbitrary<Plan> = fc
  .record({
    entries: fc.array(entryArb, { maxLength: 6 }),
    scratch: fc.array(relPath, { maxLength: 3 }),
  })
  .map(({ entries, scratch }) => {
    const seen = new Map<string, Role>();
    for (const e of entries) if (!seen.has(e.path)) seen.set(e.path, e.role);
    const kept = new Set(prunePaths([...seen.keys()]));
    const plan: Plan = { created: [], modified: [], deleted: [], scratch: [] };
    for (const [p, role] of seen) if (kept.has(p)) plan[role].push(p);
    plan.scratch = prunePaths(scratch).map((p) => `${SCRATCH_PREFIX}${p}`);
    return plan;
  });

/** All the ordinary (non-scratch) changes the spec says must end up staged. */
function agentWork(plan: Plan): string[] {
  return [...plan.created, ...plan.modified, ...plan.deleted];
}

/** Commit the pre-existing state a plan needs (files it modifies and deletes). */
function seedBaseline(repo: string, plan: Plan, gitignore: string | null): void {
  if (gitignore !== null) writeFileAt(repo, ".gitignore", gitignore);
  for (const p of [...plan.modified, ...plan.deleted]) writeFileAt(repo, p, "baseline\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "baseline", "--allow-empty"]);
}

/** Apply the agent's edits plus whatever the factory left in the scratch dir. */
function applyPlan(repo: string, plan: Plan): void {
  for (const p of plan.created) writeFileAt(repo, p, "created by the agent\n");
  for (const p of plan.modified) writeFileAt(repo, p, "modified by the agent\n");
  for (const p of plan.deleted) fs.rmSync(path.join(repo, p), { force: true });
  for (const p of plan.scratch) writeFileAt(repo, p, "factory scratch\n");
}

function expectWorkStaged(repo: string, plan: Plan): void {
  const staged = new Set(stagedPaths(repo));
  for (const p of agentWork(plan)) {
    expect(staged.has(p), `expected ${p} to be staged; staged = ${[...staged].join(", ")}`).toBe(
      true,
    );
  }
}

function expectNoScratchStaged(repo: string): void {
  const scratchStaged = stagedPaths(repo).filter(isScratchPath);
  expect(scratchStaged, `no ${SCRATCH_DIR} path may be staged`).toEqual([]);
}

/* ------------------------------ pure/shape -------------------------------- */

describe("gitStageAllArgs — purity and shape", () => {
  it("is pure: repeated calls return equal, independent values", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 6 }), (calls) => {
        const baseline = JSON.parse(JSON.stringify(gitStageAllArgs())) as string[][];
        for (let i = 1; i < calls; i += 1) {
          const next = gitStageAllArgs();
          expect(next).toEqual(baseline);
          // Mutating one call's result must not leak into the next one.
          next.push(["mutated"]);
          next[0]?.push("--mutated");
        }
        expect(gitStageAllArgs()).toEqual(baseline);
      }),
      { seed: 42, numRuns: 100 },
    );
  });

  it("returns non-empty vectors of strings with no literal `git` argument", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5 }), (calls) => {
        for (let i = 0; i < calls; i += 1) {
          const vectors = gitStageAllArgs();
          expect(Array.isArray(vectors)).toBe(true);
          expect(vectors.length).toBeGreaterThan(0);
          for (const vector of vectors) {
            expect(Array.isArray(vector)).toBe(true);
            expect(vector.length).toBeGreaterThan(0);
            for (const arg of vector) expect(typeof arg).toBe("string");
            expect(vector, "no vector may contain the literal `git`").not.toContain("git");
          }
        }
      }),
      { seed: 42, numRuns: 100 },
    );
  });

  it("never uses an `:(exclude)` or `:!` magic pathspec", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5 }), (calls) => {
        for (let i = 0; i < calls; i += 1) {
          for (const vector of gitStageAllArgs()) {
            for (const arg of vector) {
              expect(arg.includes(":(exclude)"), `magic pathspec in ${arg}`).toBe(false);
              expect(arg.includes(":!"), `magic pathspec in ${arg}`).toBe(false);
            }
          }
        }
      }),
      { seed: 42, numRuns: 100 },
    );
  });

  it("never force-adds (no -f / --force in any vector)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5 }), (calls) => {
        for (let i = 0; i < calls; i += 1) {
          for (const vector of gitStageAllArgs()) {
            for (const arg of vector) {
              expect(arg.startsWith("--force"), `force flag: ${arg}`).toBe(false);
              expect(/^-[A-Za-z]*f[A-Za-z]*$/.test(arg), `short force flag: ${arg}`).toBe(false);
            }
          }
        }
      }),
      { seed: 42, numRuns: 100 },
    );
  });

  it("never stages a scratch deletion via `rm --cached`", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5 }), (calls) => {
        for (let i = 0; i < calls; i += 1) {
          for (const vector of gitStageAllArgs()) {
            expect(vector[0], "no vector may be a `git rm`").not.toBe("rm");
            expect(vector.includes("rm") && vector.includes("--cached")).toBe(false);
          }
        }
      }),
      { seed: 42, numRuns: 100 },
    );
  });

  it("refers to the scratch dir by SCRATCH_DIR, never another name", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5 }), (calls) => {
        for (let i = 0; i < calls; i += 1) {
          const vectors = gitStageAllArgs();
          const args = vectors.flat();
          expect(
            args.some((a) => a.includes(SCRATCH_DIR)),
            `expected some argument to name ${SCRATCH_DIR}`,
          ).toBe(true);
          for (const arg of args) {
            if (arg.toLowerCase().includes("ghostrail")) {
              expect(arg.includes(SCRATCH_DIR), `hard-coded scratch name: ${arg}`).toBe(true);
            }
          }
        }
      }),
      { seed: 42, numRuns: 100 },
    );
  });
});

/* ------------------------------- behavior --------------------------------- */

describe("gitStageAllArgs — behavior in a real repo", () => {
  it("exits 0 and stages the work but never the scratch dir, ignored or not", () => {
    fc.assert(
      fc.property(planArb, fc.boolean(), (plan, ignoreScratch) => {
        withRepo((repo) => {
          seedBaseline(repo, plan, ignoreScratch ? `${SCRATCH_DIR}/\n` : "");
          applyPlan(repo, plan);
          expectAllExitedZero(runAll(repo, gitStageAllArgs()));
          expectWorkStaged(repo, plan);
          expectNoScratchStaged(repo);
        });
      }),
      { seed: 42, numRuns: 15 },
    );
  }, 180_000);

  it("exits 0 and stages the work in a repo with no scratch dir at all", () => {
    fc.assert(
      fc.property(planArb, (plan) => {
        const noScratch: Plan = { ...plan, scratch: [] };
        withRepo((repo) => {
          seedBaseline(repo, noScratch, null);
          applyPlan(repo, noScratch);
          expectAllExitedZero(runAll(repo, gitStageAllArgs()));
          expect(fs.existsSync(path.join(repo, SCRATCH_DIR))).toBe(false);
          expectWorkStaged(repo, noScratch);
          expectNoScratchStaged(repo);
        });
      }),
      { seed: 42, numRuns: 12 },
    );
  }, 180_000);

  it("exits 0 and stages the work with an unborn HEAD (no commits yet)", () => {
    fc.assert(
      fc.property(planArb, fc.boolean(), (plan, ignoreScratch) => {
        // Nothing is tracked yet, so every ordinary path is a creation.
        const fresh: Plan = {
          created: [...plan.created, ...plan.modified, ...plan.deleted],
          modified: [],
          deleted: [],
          scratch: plan.scratch,
        };
        withRepo((repo) => {
          if (ignoreScratch) writeFileAt(repo, ".gitignore", `${SCRATCH_DIR}/\n`);
          applyPlan(repo, fresh);
          expectAllExitedZero(runAll(repo, gitStageAllArgs()));
          expectWorkStaged(repo, fresh);
          expectNoScratchStaged(repo);
        });
      }),
      { seed: 42, numRuns: 12 },
    );
  }, 180_000);

  it("stages neither the modification nor the deletion of a tracked scratch path", () => {
    fc.assert(
      fc.property(
        planArb,
        fc.array(relPath, { minLength: 1, maxLength: 3 }),
        fc.boolean(),
        (plan, trackedScratchRaw, ignoreScratch) => {
          const trackedScratch = prunePaths(trackedScratchRaw).map((p) => `${SCRATCH_PREFIX}${p}`);
          const scratch = prunePaths([...trackedScratch, ...plan.scratch]);
          withRepo((repo) => {
            if (ignoreScratch) writeFileAt(repo, ".gitignore", `${SCRATCH_DIR}/\n`);
            for (const p of trackedScratch) writeFileAt(repo, p, "tracked scratch\n");
            for (const p of [...plan.modified, ...plan.deleted]) {
              writeFileAt(repo, p, "baseline\n");
            }
            git(repo, ["add", "--force", "--", "."]);
            git(repo, ["commit", "-m", "baseline with tracked scratch", "--allow-empty"]);

            applyPlan(repo, { ...plan, scratch });
            for (const p of trackedScratch) writeFileAt(repo, p, "scratch churn\n");

            expectAllExitedZero(runAll(repo, gitStageAllArgs()));
            expectWorkStaged(repo, plan);
            expectNoScratchStaged(repo);
            // The tracked scratch content must survive untouched in the index.
            for (const p of trackedScratch) {
              const inIndex = git(repo, ["show", `:${p}`]);
              expect(inIndex).toBe("tracked scratch\n");
            }
          });
        },
      ),
      { seed: 42, numRuns: 12 },
    );
  }, 180_000);
});
