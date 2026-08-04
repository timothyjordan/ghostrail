import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnCollect } from "../../src/backend/proc.js";
import type { GhostrailConfig } from "../../src/config/schema.js";
import { resolveRepoSlug } from "../../src/factory/build.js";

/** A config carrying only the field resolveRepoSlug reads. */
function configWithSource(source?: string): GhostrailConfig {
  const factory =
    source === undefined
      ? { name: "f", baseBranch: "main" }
      : { name: "f", baseBranch: "main", source };
  return { factory } as unknown as GhostrailConfig;
}

/** A throwaway git repo, optionally with an `origin` remote URL. */
async function makeRepo(originUrl?: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ghostrail-slug-"));
  await spawnCollect(["git", "-C", dir, "init", "-q"]);
  if (originUrl !== undefined) {
    await spawnCollect(["git", "-C", dir, "remote", "add", "origin", originUrl]);
  }
  return dir;
}

/**
 * resolveRepoSlug feeds `gh --repo owner/repo`. Its contract: prefer a slug
 * derived from `[factory].source` when that is a real remote URL, otherwise fall
 * back to the local `origin` remote, and return undefined when neither yields one.
 */
describe("resolveRepoSlug", () => {
  let repo: string;

  beforeEach(async () => {
    repo = await makeRepo("https://github.com/local-owner/local-repo.git");
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("derives the slug from a source remote URL, ignoring origin", async () => {
    const slug = await resolveRepoSlug(
      configWithSource("git@github.com:src-owner/src-repo.git"),
      repo,
    );
    expect(slug).toBe("src-owner/src-repo");
  });

  it("falls back to the local origin when source is unset", async () => {
    const slug = await resolveRepoSlug(configWithSource(undefined), repo);
    expect(slug).toBe("local-owner/local-repo");
  });

  it("falls back to origin when source is a non-URL path", async () => {
    const slug = await resolveRepoSlug(configWithSource("../some/local/path"), repo);
    expect(slug).toBe("local-owner/local-repo");
  });

  it("returns undefined when neither source nor origin yields a slug", async () => {
    const bare = await makeRepo();
    try {
      const slug = await resolveRepoSlug(configWithSource(undefined), bare);
      expect(slug).toBeUndefined();
    } finally {
      await rm(bare, { recursive: true, force: true });
    }
  });
});
