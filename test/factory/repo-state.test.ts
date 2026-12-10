import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnCollect } from "../../src/backend/proc.js";
import {
  LEGACY_STORE_DIR,
  describeMigration,
  migrateLegacyStore,
  repoIdFor,
  resolveStateDir,
  stateDirFor,
} from "../../src/factory/state.js";

const ORIGIN = "https://github.com/acme/widgets";

async function git(dir: string, ...args: string[]): Promise<void> {
  const result = await spawnCollect(["git", "-C", dir, ...args]);
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/** A checkout of ORIGIN, with an optional `.factory` left inside it. */
async function checkout(root: string, name: string, legacyRun?: string): Promise<string> {
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  await git(dir, "init", "-q", "-b", "main");
  await git(dir, "remote", "add", "origin", ORIGIN);
  if (legacyRun !== undefined) {
    await mkdir(join(dir, LEGACY_STORE_DIR, "runs"), { recursive: true });
    await writeFile(join(dir, LEGACY_STORE_DIR, "runs", "r1.json"), legacyRun, "utf8");
  }
  return dir;
}

describe("a repo's state lives outside its checkouts", () => {
  let root: string;
  let home: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "ghostrail-state-"));
    home = join(root, "home");
    await mkdir(home, { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const env = (): Record<string, string> => ({ XDG_STATE_HOME: join(home, "state") });

  it("gives two checkouts of one repo the same state directory", async () => {
    const a = await checkout(root, "a");
    const b = await checkout(root, "b");

    const first = await stateDirFor(a, undefined, env(), home);
    const second = await stateDirFor(b, undefined, env(), home);

    expect(first.repoId).toBe("github.com/acme/widgets");
    expect(second.dir).toBe(first.dir);
    // And it is nowhere near either checkout, which is the whole point.
    expect(first.dir.startsWith(a)).toBe(false);
    expect(first.dir.startsWith(b)).toBe(false);
  });

  it("gives two different repos different state directories", async () => {
    const a = await checkout(root, "a");
    const other = join(root, "other");
    await mkdir(other, { recursive: true });
    await git(other, "init", "-q", "-b", "main");
    await git(other, "remote", "add", "origin", "https://github.com/acme/other");

    const first = await stateDirFor(a, undefined, env(), home);
    const second = await stateDirFor(other, undefined, env(), home);
    expect(second.dir).not.toBe(first.dir);
  });

  it("keys a repo with no remote on its own path, so it is not pooled with others", async () => {
    const lonely = join(root, "lonely");
    await mkdir(lonely, { recursive: true });
    await git(lonely, "init", "-q", "-b", "main");

    expect(await repoIdFor(lonely)).toBe(`local:${lonely}`);
  });

  it("follows .ghostrail-config greenroom pointer in resolveStateDir", async () => {
    const repo = join(root, "greenroom-repo");
    const greenroom = join(root, "greenroom-cfg");
    await mkdir(repo, { recursive: true });
    await mkdir(greenroom, { recursive: true });
    await git(repo, "init", "-q", "-b", "main");
    await writeFile(join(repo, ".ghostrail-config"), `${greenroom}\n`, "utf8");
    await writeFile(
      join(greenroom, "ghostrail.toml"),
      `
[factory]
name = "greenroom"
source = "https://github.com/acme/greenroom-widgets.git"
[source]
kind = "linear"
team = "TJ"
eligible = { state = "Todo", label = "x", unassigned = true }
[agent]
kind = "claude-code"
prompt = "prompts/agent.md"
`,
      "utf8",
    );

    const stateEnv = { XDG_STATE_HOME: join(home, "state"), GHOSTRAIL_HOME: join(home, "cfg") };
    const resolved = await resolveStateDir(repo, stateEnv, home);
    const expected = await stateDirFor(
      repo,
      {
        factory: {
          name: "greenroom",
          baseBranch: "main",
          source: "https://github.com/acme/greenroom-widgets.git",
        },
      } as never,
      stateEnv,
      home,
    );
    expect(resolved).toBe(expected.dir);
  });
});

describe("carrying a .factory over from inside a checkout", () => {
  let root: string;
  let home: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "ghostrail-migrate-"));
    home = join(root, "home");
    await mkdir(home, { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const env = (): Record<string, string> => ({ XDG_STATE_HOME: join(home, "state") });

  it("copies the history out, and leaves the original where the operator can see it", async () => {
    const a = await checkout(root, "a", '{"runId":"r1"}');
    const state = await stateDirFor(a, undefined, env(), home);

    const outcome = await migrateLegacyStore(state.legacy, state.dir);

    expect(outcome.kind).toBe("migrated");
    expect(await readFile(join(state.dir, "runs", "r1.json"), "utf8")).toBe('{"runId":"r1"}');
    // Never deleted: a move that half succeeds loses a history that exists
    // nowhere else, and a stale directory costs one line of output.
    expect(await readFile(join(a, LEGACY_STORE_DIR, "runs", "r1.json"), "utf8")).toBe(
      '{"runId":"r1"}',
    );
    expect(describeMigration(outcome)).toContain("safe to delete");
  });

  it("is idempotent", async () => {
    const a = await checkout(root, "a", '{"runId":"r1"}');
    const state = await stateDirFor(a, undefined, env(), home);

    await migrateLegacyStore(state.legacy, state.dir);
    const again = await migrateLegacyStore(state.legacy, state.dir);

    expect(again.kind).toBe("already-populated");
  });

  it("says nothing when there is no .factory to carry over", async () => {
    const a = await checkout(root, "a");
    const state = await stateDirFor(a, undefined, env(), home);

    const outcome = await migrateLegacyStore(state.legacy, state.dir);
    expect(outcome.kind).toBe("nothing-to-do");
    expect(describeMigration(outcome)).toBeUndefined();
  });

  it("refuses to choose between two checkouts that each have a history", async () => {
    // The situation TJ-1579 was filed from. Merging two event logs is possible;
    // deciding which history is the real one is not a call to make for someone.
    const a = await checkout(root, "a", '{"runId":"from-a"}');
    const b = await checkout(root, "b", '{"runId":"from-b"}');
    const state = await stateDirFor(a, undefined, env(), home);

    await migrateLegacyStore(state.legacy, state.dir);
    const second = await migrateLegacyStore(
      (await stateDirFor(b, undefined, env(), home)).legacy,
      state.dir,
    );

    expect(second.kind).toBe("already-populated");
    // The first checkout's history is intact, not overwritten by the second's.
    expect(await readFile(join(state.dir, "runs", "r1.json"), "utf8")).toBe('{"runId":"from-a"}');
    expect(describeMigration(second)).toContain("not a choice to make for you");
  });

  it("migrates atomically via a staging directory and leaves no .migrating-* directories behind", async () => {
    const a = await checkout(root, "a", '{"runId":"atomic-1"}');
    const state = await stateDirFor(a, undefined, env(), home);

    const outcome = await migrateLegacyStore(state.legacy, state.dir);
    expect(outcome.kind).toBe("migrated");
    const siblings = await readdir(dirname(state.dir));
    expect(siblings.filter((name) => name.includes(".migrating-"))).toEqual([]);
  });
});
