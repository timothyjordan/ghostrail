import { describe, expect, it, vi } from "vitest";
import { maybeSelfUpdateAndRestart } from "../../src/cli/commands.js";
import { at } from "../support/at.js";

/**
 * Contract: specs/self-update-restart.spec.md. The oracle is that spec, not the
 * implementation: these tests were written without reading src/cli/commands.ts.
 *
 * Nothing here may spawn npm, hit the network, or spawn a real process, so
 * every run injects all three effect deps as spies plus an explicit
 * currentVersion.
 */

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    streams: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    out,
    err,
    all: () => out.join("") + err.join(""),
  };
}

const OLD = "1.2.3";
const NEW = "4.5.6";

function spies(
  over: {
    latestVersion?: string | undefined;
    selfUpdateCode?: number;
  } = {},
) {
  const latestVersion = vi.fn(async () => ("latestVersion" in over ? over.latestVersion : NEW));
  const selfUpdate = vi.fn(async () => over.selfUpdateCode ?? 0);
  const restart = vi.fn();
  return {
    latestVersion,
    selfUpdate,
    restart,
    deps: { currentVersion: OLD, latestVersion, selfUpdate, restart },
  };
}

describe("maybeSelfUpdateAndRestart", () => {
  describe("no newer version", () => {
    it("does nothing and resolves false when latest equals the current version", async () => {
      const c = capture();
      const s = spies({ latestVersion: OLD });

      const restarted = await maybeSelfUpdateAndRestart(["--interval", "5m"], c.streams, s.deps);

      expect(restarted).toBe(false);
      expect(s.selfUpdate).not.toHaveBeenCalled();
      expect(s.restart).not.toHaveBeenCalled();
    });

    it("does nothing and resolves false when the registry is unreachable", async () => {
      const c = capture();
      const s = spies({ latestVersion: undefined });

      const restarted = await maybeSelfUpdateAndRestart([], c.streams, s.deps);

      expect(restarted).toBe(false);
      expect(s.selfUpdate).not.toHaveBeenCalled();
      expect(s.restart).not.toHaveBeenCalled();
    });
  });

  describe("a newer version is available", () => {
    it("runs the update and, on success, restarts with the exact watch argv", async () => {
      const c = capture();
      const s = spies();
      const argv = ["--interval", "5m", "--self-update-restart"];

      const restarted = await maybeSelfUpdateAndRestart(argv, c.streams, s.deps);

      expect(restarted).toBe(true);
      expect(s.selfUpdate).toHaveBeenCalledTimes(1);
      expect(s.restart).toHaveBeenCalledTimes(1);
      expect([...at(s.restart.mock.calls, 0)[0]]).toEqual(argv);
    });

    it("does not restart when the update fails", async () => {
      const c = capture();
      const s = spies({ selfUpdateCode: 1 });

      const restarted = await maybeSelfUpdateAndRestart([], c.streams, s.deps);

      expect(restarted).toBe(false);
      expect(s.selfUpdate).toHaveBeenCalledTimes(1);
      expect(s.restart).not.toHaveBeenCalled();
    });

    it("reports the failure so it is not silent", async () => {
      const c = capture();
      const s = spies({ selfUpdateCode: 1 });

      await maybeSelfUpdateAndRestart([], c.streams, s.deps);

      expect(c.all().trim()).not.toBe("");
    });

    it("mentions both versions when announcing the update", async () => {
      const c = capture();
      const s = spies();

      await maybeSelfUpdateAndRestart([], c.streams, s.deps);

      expect(c.all()).toContain(OLD);
      expect(c.all()).toContain(NEW);
    });
  });
});
