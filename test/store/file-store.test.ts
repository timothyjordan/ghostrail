import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { atomicWriteFile } from "../../src/store/atomic-write.js";
import { FileStore } from "../../src/store/file-store.js";

describe("FileStore", () => {
  let dir: string;
  let store: FileStore;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ghostrail-store-"));
    store = new FileStore(dir);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("folds appended events into a run row", async () => {
    await store.append({ type: "claimed", runId: "r1", ts: 1000, itemId: "TJ-1", title: "Bug" });
    await store.append({
      type: "gate_step",
      runId: "r1",
      ts: 1100,
      name: "test",
      exitCode: 0,
      durationMs: 5,
    });
    await store.append({ type: "outcome", runId: "r1", ts: 1200, state: "done" });

    const row = await store.getRun("r1");
    expect(row?.itemId).toBe("TJ-1");
    expect(row?.state).toBe("done");
    expect(row?.gate).toEqual([{ name: "test", exitCode: 0, durationMs: 5 }]);
    expect(row?.startedAt).toBe(1000);
    expect(row?.finishedAt).toBe(1200);
    expect(row?.events).toBe(3);
  });

  it("returns a run's events in order and lists rows newest-first", async () => {
    await store.append({ type: "claimed", runId: "old", ts: 100, itemId: "TJ-1" });
    await store.append({ type: "outcome", runId: "old", ts: 200, state: "done" });
    await store.append({ type: "claimed", runId: "new", ts: 5000, itemId: "TJ-2" });

    expect((await store.getEvents("old")).map((e) => e.ts)).toEqual([100, 200]);
    const rows = await store.listRuns();
    expect(rows.map((r) => r.runId)).toEqual(["new", "old"]);
    expect((await store.listRuns({ state: "done" })).map((r) => r.runId)).toEqual(["old"]);
  });

  it("stores and reads artifacts by content hash", async () => {
    const hash = await store.putArtifact("hello transcript");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect((await store.getArtifact(hash))?.toString("utf8")).toBe("hello transcript");
    // identical content yields the same hash
    expect(await store.putArtifact("hello transcript")).toBe(hash);
    expect(await store.getArtifact("deadbeef")).toBeUndefined();
  });

  it("refuses to read outside the artifacts dir (TJ-1641)", async () => {
    // A real file, in the store root, one level above where artifacts live.
    // Reachable by `..` from the artifacts dir and by nothing legitimate.
    await writeFile(join(dir, "secrets.env"), "GH_TOKEN=hunter2");
    expect(await store.getArtifact("../secrets.env")).toBeUndefined();
    expect(await store.getArtifact("..%2Fsecrets.env")).toBeUndefined();
    expect(await store.getArtifact("/etc/passwd")).toBeUndefined();
    // Not merely absent from the store: still refused once it exists there.
    expect(await store.getArtifact("../../../../../../etc/passwd")).toBeUndefined();
  });

  it("prunes rows older than the retention window", async () => {
    await store.append({ type: "claimed", runId: "old", ts: 1000, itemId: "A" });
    await store.append({ type: "claimed", runId: "recent", ts: 9_000_000_000_000, itemId: "B" });
    // now just after the recent row; retain only the last 1000ms of rows.
    await store.prune({ retainRunsMs: 1000 }, 9_000_000_000_500);
    const rows = await store.listRuns();
    expect(rows.map((r) => r.runId)).toEqual(["recent"]);
  });

  it("prunes artifacts over the size cap, oldest first", async () => {
    const a = await store.putArtifact("a".repeat(100));
    const b = await store.putArtifact("b".repeat(100));
    // make `a` older than `b`.
    await utimes(join(dir, "artifacts", a), new Date(1000), new Date(1000));
    await utimes(join(dir, "artifacts", b), new Date(2000), new Date(2000));
    await store.prune({ maxArtifactBytes: 150 }, Date.now());
    expect(await store.getArtifact(a)).toBeUndefined();
    expect(await store.getArtifact(b)).toBeDefined();
  });

  it("serializes concurrent appends for the same runId without losing events", async () => {
    await store.append({ type: "claimed", runId: "r-concurrent", ts: 1000, itemId: "TJ-99" });
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        store.append({
          type: "gate_step",
          runId: "r-concurrent",
          ts: 1001 + i,
          name: `step-${i}`,
          exitCode: 0,
          durationMs: 1,
        }),
      ),
    );
    const row = await store.getRun("r-concurrent");
    expect(row?.events).toBe(13);
    expect(row?.gate).toHaveLength(12);
    const runFiles = await readdir(join(dir, "runs"));
    expect(runFiles.filter((name) => name.includes(".tmp-"))).toEqual([]);
  });

  it("rebuilds a corrupt row from events.ndjson instead of resetting to emptyRow", async () => {
    await store.append({ type: "claimed", runId: "r-corrupt", ts: 1000, itemId: "TJ-42" });
    await store.append({
      type: "gate_step",
      runId: "r-corrupt",
      ts: 1100,
      name: "lint",
      exitCode: 0,
      durationMs: 10,
    });
    // Corrupt the folded row file on disk.
    await writeFile(join(dir, "runs", "r-corrupt.json"), "{not-valid-json", "utf8");

    const rebuilt = await store.getRun("r-corrupt");
    expect(rebuilt?.itemId).toBe("TJ-42");
    expect(rebuilt?.events).toBe(2);
    expect(rebuilt?.gate).toHaveLength(1);

    // Appending a new event repairs the row without double-applying prior events.
    await store.append({ type: "outcome", runId: "r-corrupt", ts: 1200, state: "done" });
    const after = await store.getRun("r-corrupt");
    expect(after?.itemId).toBe("TJ-42");
    expect(after?.state).toBe("done");
    expect(after?.events).toBe(3);
    expect(after?.gate).toHaveLength(1);
  });

  it("prunes old events atomically without leaving temp files", async () => {
    await store.append({ type: "claimed", runId: "old", ts: 1000, itemId: "A" });
    await store.append({ type: "claimed", runId: "new", ts: 5000, itemId: "B" });

    await store.prune({ retainEventsMs: 2000 }, 6000);
    expect(await store.getEvents("old")).toEqual([]);
    expect(await store.getEvents("new")).toHaveLength(1);
    const entries = await readdir(dir);
    expect(entries.filter((name) => name.includes(".tmp-"))).toEqual([]);
  });

  it("atomicWriteFile cleans up its temp file when rename fails", async () => {
    const targetDir = join(dir, "existing-dir");
    await mkdir(targetDir);
    await expect(atomicWriteFile(targetDir, "content")).rejects.toThrow();
    const entries = await readdir(dir);
    expect(entries.filter((name) => name.includes(".tmp-"))).toEqual([]);
  });

  it("serializes pruneEvents and append across separate FileStore instances without losing events", async () => {
    const storeA = new FileStore(dir);
    const storeB = new FileStore(dir);
    await storeA.append({ type: "claimed", runId: "old", ts: 1000, itemId: "OLD" });

    // Concurrently prune old events from storeA while storeB appends new events.
    await Promise.all([
      storeA.prune({ retainEventsMs: 2000 }, 6000),
      ...Array.from({ length: 10 }, (_, i) =>
        storeB.append({
          type: "claimed",
          runId: `live-${i}`,
          ts: 5500 + i,
          itemId: `TJ-${i}`,
        }),
      ),
    ]);

    expect(await storeA.getEvents("old")).toEqual([]);
    for (let i = 0; i < 10; i++) {
      expect(await storeA.getEvents(`live-${i}`)).toHaveLength(1);
    }
  });

  it("bases row retention on last activity (finishedAt), keeping recently updated old rows", async () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const now = 100 * dayMs;
    const fortyDaysAgo = now - 40 * dayMs;
    const oneDayAgo = now - 1 * dayMs;

    // Active PR row: claimed 40 days ago, updated with a respond outcome 1 day ago.
    await store.append({ type: "claimed", runId: "active-pr", ts: fortyDaysAgo, itemId: "TJ-1" });
    await store.append({
      type: "outcome",
      runId: "active-pr",
      ts: oneDayAgo,
      state: "responded",
    });

    // Stale completed row: claimed and finished 40 days ago.
    await store.append({ type: "claimed", runId: "stale-pr", ts: fortyDaysAgo, itemId: "TJ-2" });
    await store.append({ type: "outcome", runId: "stale-pr", ts: fortyDaysAgo, state: "done" });

    await store.prune({ retainRunsMs: 30 * dayMs }, now);
    const remaining = await store.listRuns();
    expect(remaining.map((r) => r.runId)).toEqual(["active-pr"]);
  });

  it("preserves old artifacts still referenced by a surviving run row", async () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const now = 100 * dayMs;
    const fortyDaysAgo = now - 40 * dayMs;
    const oneDayAgo = now - 1 * dayMs;

    const keptHash = await store.putArtifact("kept-artifact-body");
    const orphanHash = await store.putArtifact("orphan-artifact-body");
    await utimes(join(dir, "artifacts", keptHash), new Date(fortyDaysAgo), new Date(fortyDaysAgo));
    await utimes(
      join(dir, "artifacts", orphanHash),
      new Date(fortyDaysAgo),
      new Date(fortyDaysAgo),
    );

    await store.append({ type: "claimed", runId: "active-pr", ts: fortyDaysAgo, itemId: "TJ-1" });
    await store.append({
      type: "artifact",
      runId: "active-pr",
      ts: fortyDaysAgo,
      name: "transcript.txt",
      hash: keptHash,
    });
    await store.append({
      type: "outcome",
      runId: "active-pr",
      ts: oneDayAgo,
      state: "responded",
    });

    await store.prune(
      { retainRunsMs: 30 * dayMs, retainArtifactsMs: 30 * dayMs, maxArtifactBytes: 1 },
      now,
    );
    expect(await store.getArtifact(keptHash)).toBeDefined();
    expect(await store.getArtifact(orphanHash)).toBeUndefined();
  });
});
