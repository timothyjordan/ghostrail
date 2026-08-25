import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
});
