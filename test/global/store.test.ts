import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalWorktreeBackend } from "../../src/backend/local-worktree.js";
import { stageArtifacts } from "../../src/global/stage.js";
import { GlobalStore } from "../../src/global/store.js";
import { makeTestRepo } from "../support/repo.js";

describe("GlobalStore", () => {
  let dir: string;
  let store: GlobalStore;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ghostrail-global-"));
    store = new GlobalStore(dir);
    await mkdir(join(dir, "artifacts"), { recursive: true });
    await writeFile(join(dir, "artifacts", "voice-and-style-profile.md"), "# Voice\nBe plain.");
    await writeFile(join(dir, "settings.toml"), '[backend]\nkind = "container"\n');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("lists and reads artifacts by name with or without .md", async () => {
    expect(await store.listArtifacts()).toEqual(["voice-and-style-profile.md"]);
    expect(await store.readArtifact("voice-and-style-profile")).toContain("Be plain.");
    expect(await store.readArtifact("voice-and-style-profile.md")).toContain("Be plain.");
    expect(await store.readArtifact("missing")).toBeUndefined();
  });

  it("reads account settings", async () => {
    expect(await store.readSettings()).toContain("container");
  });

  it("returns empty when there is no store", async () => {
    const empty = new GlobalStore(join(dir, "nope"));
    expect(await empty.listArtifacts()).toEqual([]);
    expect(await empty.readSettings()).toBeUndefined();
    expect(await empty.readRegistry()).toEqual([]);
  });

  it("returns undefined (not []) when reading registry fails with a non-ENOENT error", async () => {
    // Make registry.toml a directory so readFile fails with EISDIR.
    await mkdir(store.registryPath(), { recursive: true });
    expect(await store.readRegistry()).toBeUndefined();
  });

  it("writes registry atomically without leaving temp files behind", async () => {
    await store.writeRegistry([
      { name: "alpha", path: "/repos/alpha", added: "2026-01-01", watch: true },
    ]);
    const entries = await store.readRegistry();
    expect(entries).toHaveLength(1);
    expect(entries?.[0]?.name).toBe("alpha");
    const files = await readdir(dir);
    expect(files.filter((name) => name.includes(".tmp-"))).toEqual([]);
  });
});

describe("stageArtifacts", () => {
  let repoPath: string;
  let globalDir: string;
  const backend = new LocalWorktreeBackend();

  beforeEach(async () => {
    repoPath = await makeTestRepo();
    globalDir = await mkdtemp(join(tmpdir(), "ghostrail-global-"));
    await mkdir(join(globalDir, "artifacts"), { recursive: true });
    await writeFile(join(globalDir, "artifacts", "guide.md"), "STYLE GUIDE");
  });

  afterEach(async () => {
    await rm(repoPath, { recursive: true, force: true });
    await rm(globalDir, { recursive: true, force: true });
  });

  it("stages present artifacts into the workspace and skips missing ones", async () => {
    const ws = await backend.provision({ repoPath, baseBranch: "main", branch: "fix/x" });
    try {
      const staged = await stageArtifacts(backend, ws, new GlobalStore(globalDir), [
        "guide",
        "nope",
      ]);
      expect(staged).toEqual(["guide"]);
      const read = await backend.exec(ws, ["cat", ".ghostrail/artifacts/guide.md"]);
      expect(read.stdout).toBe("STYLE GUIDE");
    } finally {
      await backend.teardown(ws);
    }
  });
});
