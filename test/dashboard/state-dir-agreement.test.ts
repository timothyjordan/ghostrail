import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnCollect } from "../../src/backend/proc.js";
import { defaultStateDir } from "../../src/dashboard/server.js";
import { stateDirFor } from "../../src/factory/state.js";
import type { Ghostrail } from "../../src/global/registry.js";

const ORIGIN = "https://github.com/acme/widgets";

async function git(dir: string, ...args: string[]): Promise<void> {
  const result = await spawnCollect(["git", "-C", dir, ...args]);
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/**
 * TJ-1639. The dashboard derived the state directory from the registry while a
 * run derived it from the repo. For an entry written before repo identities the
 * two disagreed, so the dashboard read an empty directory and showed no runs
 * while the watcher was filling a different one.
 *
 * TJ-1585 tested that two checkouts agree with each other. It never tested that
 * the two *callers* agree, which is the pair that broke.
 */
describe("the dashboard and a run agree on where state lives", () => {
  let root: string;
  let repo: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "ghostrail-agree-"));
    repo = join(root, "checkout");
    await mkdir(repo, { recursive: true });
    await git(repo, "init", "-q", "-b", "main");
    await git(repo, "remote", "add", "origin", ORIGIN);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const entry = (over: Partial<Ghostrail> = {}): Ghostrail => ({
    name: "widgets",
    path: repo,
    added: "2026-08-23",
    watch: true,
    ...over,
  });

  it("agrees for an entry written before repo identities existed", async () => {
    // No `repo` field. This is the case that broke: the registry has nothing to
    // key on, so anything deriving the directory from it picks the wrong one.
    const fromRun = (await stateDirFor(repo)).dir;
    const fromDashboard = await defaultStateDir(entry());

    expect(fromDashboard).toBe(fromRun);
  });

  it("agrees for an entry that already carries its identity", async () => {
    const fromRun = (await stateDirFor(repo)).dir;
    const fromDashboard = await defaultStateDir(entry({ repo: "github.com/acme/widgets" }));

    expect(fromDashboard).toBe(fromRun);
  });

  it("agrees for a repo with no remote at all", async () => {
    const lonely = join(root, "lonely");
    await mkdir(lonely, { recursive: true });
    await git(lonely, "init", "-q", "-b", "main");

    const fromRun = (await stateDirFor(lonely)).dir;
    const fromDashboard = await defaultStateDir(entry({ path: lonely }));

    expect(fromDashboard).toBe(fromRun);
  });

  it("keeps two different repos in different directories", async () => {
    const other = join(root, "other");
    await mkdir(other, { recursive: true });
    await git(other, "init", "-q", "-b", "main");
    await git(other, "remote", "add", "origin", "https://github.com/acme/other");

    expect(await defaultStateDir(entry({ path: other }))).not.toBe(await defaultStateDir(entry()));
  });
});
