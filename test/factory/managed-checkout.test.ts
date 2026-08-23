import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnCollect } from "../../src/backend/proc.js";
import { ensureManagedCheckout, managedCheckoutPath } from "../../src/factory/checkout.js";

async function git(dir: string, ...args: string[]): Promise<string> {
  const result = await spawnCollect(["git", "-C", dir, ...args]);
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/**
 * TJ-1586. `local-worktree` borrowed the operator's checkout, so deleting it
 * broke the ghostrail and their own git work shared an object store with every
 * run in flight.
 */
describe("the clone ghostrail owns", () => {
  let root: string;
  let upstream: string;
  let stateDir: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "ghostrail-checkout-"));
    upstream = join(root, "upstream");
    stateDir = join(root, "state");
    await mkdir(upstream, { recursive: true });
    await mkdir(stateDir, { recursive: true });
    await git(upstream, "init", "-q", "-b", "main");
    await writeFile(join(upstream, "MARKER.txt"), "one", "utf8");
    await git(upstream, "add", "-A");
    await git(upstream, "-c", "user.email=t@e", "-c", "user.name=T", "commit", "-q", "-m", "one");
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const ensure = () => ensureManagedCheckout({ stateDir, source: upstream, baseBranch: "main" });

  it("clones on first use, bare, where the state lives", async () => {
    const result = await ensure();

    expect(result.kind).toBe("ready");
    if (result.kind !== "ready") return;
    expect(result.path).toBe(managedCheckoutPath(stateDir));
    // Bare: nothing is ever checked out here, worktrees are.
    expect(await git(result.path, "rev-parse", "--is-bare-repository")).toBe("true");
  });

  it("is idempotent, and fetches instead of re-cloning", async () => {
    const first = await ensure();
    const second = await ensure();
    expect(second.kind).toBe("ready");
    if (first.kind !== "ready" || second.kind !== "ready") return;
    expect(second.path).toBe(first.path);
    expect(second.fetched).toBe(true);
  });

  it("moves the base branch up to what origin says", async () => {
    const first = await ensure();
    if (first.kind !== "ready") return;
    const before = await git(first.path, "rev-parse", "refs/heads/main");

    await writeFile(join(upstream, "MARKER.txt"), "two", "utf8");
    await git(upstream, "add", "-A");
    await git(upstream, "-c", "user.email=t@e", "-c", "user.name=T", "commit", "-q", "-m", "two");

    await ensure();
    const after = await git(first.path, "rev-parse", "refs/heads/main");
    expect(after).not.toBe(before);
    expect(after).toBe(await git(upstream, "rev-parse", "refs/heads/main"));
  });

  it("fetches even while worktrees are live, and does not disturb them", async () => {
    const first = await ensure();
    if (first.kind !== "ready") return;
    const wt = join(root, "wt");
    await git(first.path, "worktree", "add", "-q", "-B", "ghostrail/x", wt, "main");
    const pinned = await git(wt, "rev-parse", "HEAD");

    await writeFile(join(upstream, "MARKER.txt"), "two", "utf8");
    await git(upstream, "add", "-A");
    await git(upstream, "-c", "user.email=t@e", "-c", "user.name=T", "commit", "-q", "-m", "two");
    const again = await ensure();

    expect(again.kind).toBe("ready");
    // The in-flight run keeps the commit it was working from.
    expect(await git(wt, "rev-parse", "HEAD")).toBe(pinned);
  });

  it("survives the operator deleting every checkout of the repo", async () => {
    const first = await ensure();
    if (first.kind !== "ready") return;
    // `upstream` here stands in for the remote; a personal clone of it is what
    // local-worktree used to depend on, and there is not one anywhere.
    const wt = join(root, "wt");
    await git(first.path, "worktree", "add", "-q", "-B", "ghostrail/y", wt, "main");
    expect(await git(wt, "rev-parse", "--abbrev-ref", "HEAD")).toBe("ghostrail/y");
  });

  it("reports a source it cannot clone instead of throwing", async () => {
    const result = await ensureManagedCheckout({
      stateDir: join(root, "elsewhere"),
      source: join(root, "does-not-exist"),
      baseBranch: "main",
    });
    expect(result.kind).toBe("unavailable");
    if (result.kind !== "unavailable") return;
    expect(result.reason).toContain("clone failed");
  });
});
