import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { controlPath, readControl, writeControl } from "../../src/loop/control.js";

describe("control", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ghostrail-control-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("defaults to enabled when no control file exists", async () => {
    expect(await readControl(dir)).toEqual({ enabled: true });
  });

  it("round-trips a written state", async () => {
    await writeControl(dir, { enabled: false });
    expect(await readControl(dir)).toEqual({ enabled: false });

    await writeControl(dir, { enabled: true });
    expect(await readControl(dir)).toEqual({ enabled: true });
  });

  it("creates the directory if it does not exist yet", async () => {
    const nested = join(dir, "nested", "deeper");
    await writeControl(nested, { enabled: false });
    expect(await readControl(nested)).toEqual({ enabled: false });
  });

  it("defaults to enabled for invalid JSON", async () => {
    await writeFile(controlPath(dir), "not json", "utf8");
    expect(await readControl(dir)).toEqual({ enabled: true });
  });

  it("defaults to enabled when enabled is not a boolean", async () => {
    await writeFile(controlPath(dir), JSON.stringify({ enabled: "nope" }), "utf8");
    expect(await readControl(dir)).toEqual({ enabled: true });
  });

  it("defaults to enabled when the file holds an unrelated JSON value", async () => {
    await writeFile(controlPath(dir), JSON.stringify([1, 2, 3]), "utf8");
    expect(await readControl(dir)).toEqual({ enabled: true });
  });
});
