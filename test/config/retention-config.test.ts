import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pruneStoreAfterTick } from "../../src/cli/commands.js";
import { parseConfig } from "../../src/config/index.js";
import { FileStore } from "../../src/store/file-store.js";

const BASE = `
[factory]
name = "demo"

[source]
kind = "linear"
team = "TJ"

[agent]
kind = "claude-code"
prompt = "prompts/fix.md"
`;

describe("[retention] config", () => {
  it("omits retention when the section is absent", () => {
    const parsed = parseConfig(BASE);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.retention).toBeUndefined();
  });

  it("parses enabled = false and custom windows including off/unlimited", () => {
    const parsed = parseConfig(`
${BASE}
[retention]
enabled = false
runs = "90d"
events = "off"
artifacts = "unlimited"
max_artifact_bytes = 0
`);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.retention).toEqual({
        enabled: false,
        retainRunsMs: 90 * 86_400_000,
      });
    }
  });

  it("rejects invalid retention duration and max_artifact_bytes values", () => {
    const parsed = parseConfig(`
${BASE}
[retention]
runs = "0d"
max_artifact_bytes = -1
`);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.errors.some((e) => e.path === "retention.runs")).toBe(true);
      expect(parsed.errors.some((e) => e.path === "retention.max_artifact_bytes")).toBe(true);
    }
  });

  it("pruneStoreAfterTick skips pruning when config.retention.enabled is false", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ghostrail-retention-"));
    try {
      const store = new FileStore(dir);
      await store.append({ type: "claimed", runId: "old", ts: 1000, itemId: "A" });
      await pruneStoreAfterTick(
        {
          stateDir: dir,
          logger: { info: () => {}, warn: () => {} },
          config: { retention: { enabled: false, retainRunsMs: 1 } },
        },
        { now: 9_000_000_000_000 },
      );
      expect((await store.listRuns()).map((r) => r.runId)).toEqual(["old"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
