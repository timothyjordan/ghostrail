import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendLog, logPath, readLog } from "../../src/loop/tick-log.js";

describe("tick-log", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ghostrail-tick-log-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("is empty when no log file exists yet", async () => {
    expect(await readLog(dir, 100)).toEqual({ lines: [], total: 0 });
  });

  it("creates the directory if it does not exist yet", async () => {
    const nested = join(dir, "nested", "deeper");
    await appendLog(nested, "hello");
    const page = await readLog(nested, 100);
    expect(page.total).toBe(1);
    expect(page.lines[0]).toContain("hello");
  });

  it("appends a timestamped line", async () => {
    await appendLog(dir, "tick started", 1_700_000_000_000);
    const page = await readLog(dir, 100);
    expect(page.total).toBe(1);
    expect(page.lines).toEqual([`${new Date(1_700_000_000_000).toISOString()} tick started`]);
  });

  it("keeps oldest-first order across multiple appends", async () => {
    await appendLog(dir, "first", 1_700_000_000_000);
    await appendLog(dir, "second", 1_700_000_001_000);
    await appendLog(dir, "third", 1_700_000_002_000);
    const page = await readLog(dir, 100);
    expect(page.lines.map((l) => l.split(" ").slice(1).join(" "))).toEqual([
      "first",
      "second",
      "third",
    ]);
  });

  it("collapses embedded newlines in a message onto one line", async () => {
    await appendLog(dir, "boom\nwith a stack\ntrace", 1_700_000_000_000);
    const page = await readLog(dir, 100);
    expect(page.total).toBe(1);
    expect(page.lines[0]).toBe(
      `${new Date(1_700_000_000_000).toISOString()} boom with a stack trace`,
    );
  });

  it("returns only the most recent `limit` lines, oldest of those first, but reports the full total", async () => {
    for (let i = 0; i < 10; i++) {
      await appendLog(dir, `line-${i}`, 1_700_000_000_000 + i);
    }
    const page = await readLog(dir, 3);
    expect(page.total).toBe(10);
    expect(page.lines.map((l) => l.split(" ")[1])).toEqual(["line-7", "line-8", "line-9"]);
  });

  it("limit 0 returns no lines but still reports the total", async () => {
    await appendLog(dir, "one");
    await appendLog(dir, "two");
    const page = await readLog(dir, 0);
    expect(page).toEqual({ lines: [], total: 2 });
  });

  it("returns every line when limit exceeds the total", async () => {
    await appendLog(dir, "one", 1);
    await appendLog(dir, "two", 2);
    const page = await readLog(dir, 1000);
    expect(page.total).toBe(2);
    expect(page.lines).toHaveLength(2);
  });

  it("trims the file once it grows past the cap, keeping only the most recent lines", async () => {
    // Write a file already well past the trim threshold, bypassing the normal
    // one-line-at-a-time append: 6000 short lines, each padded so the file is
    // comfortably over the 512KB trim-check size.
    const padded = "x".repeat(100);
    const lines = Array.from({ length: 6000 }, (_, i) => `line-${i}-${padded}`);
    await writeFile(logPath(dir), `${lines.join("\n")}\n`, "utf8");

    // One more append should trigger a trim back down.
    await appendLog(dir, "trigger", 1_700_000_000_000);

    const raw = await readFile(logPath(dir), "utf8");
    const onDisk = raw.split("\n").filter((l) => l.length > 0);
    // Trimmed to the most recent TRIM_TO_LINES (2000) lines, trigger included.
    expect(onDisk.length).toBe(2000);
    // The oldest lines are the ones dropped; the newest (including the
    // trigger) survive.
    expect(onDisk[onDisk.length - 1]).toContain("trigger");
    expect(onDisk.some((l) => l.startsWith("line-0-"))).toBe(false);
    expect(onDisk.some((l) => l.startsWith("line-5999-"))).toBe(true);
    const entries = await readdir(dir);
    expect(entries.filter((name) => name.includes(".tmp-"))).toEqual([]);
  });

  it("serializes concurrent appends without dropping lines", async () => {
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => appendLog(dir, `msg-${i}`, 1_700_000_000_000 + i)),
    );
    const page = await readLog(dir, 100);
    expect(page.total).toBe(20);
    for (let i = 0; i < 20; i++) {
      expect(page.lines.some((line) => line.endsWith(` msg-${i}`))).toBe(true);
    }
  });
});
