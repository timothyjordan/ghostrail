import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalWorktreeBackend } from "../../src/backend/local-worktree.js";
import { stageArtifacts } from "../../src/global/stage.js";
import { GlobalStore, isSafeArtifactName } from "../../src/global/store.js";
import { makeTestRepo } from "../support/repo.js";

describe("isSafeArtifactName", () => {
  it("accepts single-segment safe artifact names", () => {
    expect(isSafeArtifactName("brand-voice")).toBe(true);
    expect(isSafeArtifactName("style.md")).toBe(true);
    expect(isSafeArtifactName("guide_v2.1.md")).toBe(true);
  });

  it("rejects traversal, separators, NUL bytes, and leading dots", () => {
    for (const unsafe of [
      "../secrets.env",
      "../../outside.txt",
      "/etc/passwd",
      "a/b",
      "a\\b",
      "foo..bar",
      ".hidden",
      "..",
      "",
      "guide\0.md",
    ]) {
      expect(isSafeArtifactName(unsafe)).toBe(false);
    }
  });
});

describe("GlobalStore.readArtifact path confinement", () => {
  let rootDir: string;
  let globalDir: string;
  let store: GlobalStore;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "ghostrail-artifact-traversal-"));
    globalDir = join(rootDir, "global");
    store = new GlobalStore(globalDir);

    await mkdir(join(globalDir, "artifacts", "a"), { recursive: true });
    await writeFile(join(rootDir, "outside.txt"), "OUTSIDE SECRET");
    await writeFile(join(globalDir, "secrets.env"), "API_KEY=super-secret");
    await writeFile(join(globalDir, "artifacts", "a", "b"), "NESTED FILE");
    await writeFile(join(globalDir, "artifacts", "a", "b.md"), "NESTED MD");
    await writeFile(join(globalDir, "artifacts", "brand-voice.md"), "# Brand Voice");
    await writeFile(join(globalDir, "artifacts", "style.md"), "# Style");
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it("blocks traversal, absolute, and nested paths", async () => {
    expect(await store.readArtifact("../secrets.env")).toBeUndefined();
    expect(await store.readArtifact("../../outside.txt")).toBeUndefined();
    expect(await store.readArtifact("/etc/passwd")).toBeUndefined();
    expect(await store.readArtifact("a/b")).toBeUndefined();
  });

  it("reads valid artifact names with or without .md", async () => {
    expect(await store.readArtifact("brand-voice")).toBe("# Brand Voice");
    expect(await store.readArtifact("style.md")).toBe("# Style");
  });
});

describe("stageArtifacts path confinement", () => {
  let rootDir: string;
  let globalDir: string;
  let repoPath: string;
  const backend = new LocalWorktreeBackend();

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "ghostrail-stage-traversal-"));
    globalDir = join(rootDir, "global");
    repoPath = await makeTestRepo();

    await mkdir(join(globalDir, "artifacts", "a"), { recursive: true });
    await writeFile(join(rootDir, "outside.txt"), "OUTSIDE SECRET");
    await writeFile(join(globalDir, "secrets.env"), "API_KEY=super-secret");
    await writeFile(join(globalDir, "artifacts", "a", "b.md"), "NESTED MD");
    await writeFile(join(globalDir, "artifacts", "brand-voice.md"), "# Brand Voice");
    await writeFile(join(globalDir, "artifacts", "style.md"), "# Style");
  });

  afterEach(async () => {
    await rm(repoPath, { recursive: true, force: true });
    await rm(rootDir, { recursive: true, force: true });
  });

  it("skips unsafe artifact names and stages valid ones strictly inside .ghostrail/artifacts", async () => {
    const ws = await backend.provision({ repoPath, baseBranch: "main", branch: "fix/artifacts" });
    try {
      const store = new GlobalStore(globalDir);
      const warnings: string[] = [];
      const logger = {
        info: () => {},
        warn: (msg: string) => warnings.push(msg),
        error: () => {},
      };

      const staged = await stageArtifacts(
        backend,
        ws,
        store,
        ["../secrets.env", "../../outside.txt", "/etc/passwd", "a/b", "brand-voice", "style.md"],
        logger,
      );

      expect(staged).toEqual(["brand-voice", "style.md"]);
      expect(warnings.length).toBe(4);

      const brandVoice = await backend.exec(ws, ["cat", ".ghostrail/artifacts/brand-voice.md"]);
      expect(brandVoice.stdout).toBe("# Brand Voice");
      const style = await backend.exec(ws, ["cat", ".ghostrail/artifacts/style.md"]);
      expect(style.stdout).toBe("# Style");

      expect(
        (await backend.exec(ws, ["test", "-e", ".ghostrail/secrets.env.md"])).exitCode,
      ).not.toBe(0);
      expect((await backend.exec(ws, ["test", "-e", "outside.txt.md"])).exitCode).not.toBe(0);
      expect(
        (await backend.exec(ws, ["test", "-e", ".ghostrail/artifacts/a/b.md"])).exitCode,
      ).not.toBe(0);
    } finally {
      await backend.teardown(ws);
    }
  });

  it("rejects unsafe names before calling store.readArtifact or writing files", async () => {
    const ws = await backend.provision({ repoPath, baseBranch: "main", branch: "fix/artifacts-2" });
    try {
      const readSpy = vi.fn(async () => "SHOULD NOT BE WRITTEN");
      const fakeStore = { readArtifact: readSpy } as unknown as GlobalStore;

      const staged = await stageArtifacts(backend, ws, fakeStore, [
        "../secrets.env",
        "../../outside.txt",
        "/etc/passwd",
        "a/b",
      ]);

      expect(staged).toEqual([]);
      expect(readSpy).not.toHaveBeenCalled();
    } finally {
      await backend.teardown(ws);
    }
  });
});
