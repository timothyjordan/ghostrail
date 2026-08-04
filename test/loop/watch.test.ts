import { describe, expect, it, vi } from "vitest";
import { interruptibleSleep, watchLoop } from "../../src/loop/watch.js";

describe("watchLoop", () => {
  it("runs tick exactly maxTicks times and sleeps between ticks", async () => {
    const controller = new AbortController();
    const tick = vi.fn(async () => {});
    const sleepCalls: number[] = [];
    const sleep = vi.fn(async (ms: number, _signal: AbortSignal) => {
      sleepCalls.push(ms);
    });

    const count = await watchLoop({
      tick,
      intervalMs: 500,
      signal: controller.signal,
      maxTicks: 3,
      sleep,
    });

    expect(count).toBe(3);
    expect(tick).toHaveBeenCalledTimes(3);
    // Sleeps between ticks only: after tick 1 and tick 2, not after the last.
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleepCalls).toEqual([500, 500]);
  });

  it("runs 0 ticks when the signal is already aborted before start", async () => {
    const controller = new AbortController();
    controller.abort();
    const tick = vi.fn(async () => {});
    const sleep = vi.fn(async () => {});

    const count = await watchLoop({
      tick,
      intervalMs: 100,
      signal: controller.signal,
      maxTicks: 5,
      sleep,
    });

    expect(count).toBe(0);
    expect(tick).not.toHaveBeenCalled();
  });

  it("stops when the signal aborts partway through the run", async () => {
    const controller = new AbortController();
    const tick = vi.fn(async () => {});
    let sleepInvocations = 0;
    const sleep = vi.fn(async (_ms: number, _signal: AbortSignal) => {
      sleepInvocations += 1;
      // Abort on the 2nd sleep, i.e. after the 2nd tick has run.
      if (sleepInvocations === 2) {
        controller.abort();
      }
    });

    const count = await watchLoop({
      tick,
      intervalMs: 10,
      signal: controller.signal,
      // High cap so the abort, not the cap, ends the loop.
      maxTicks: 100,
      sleep,
    });

    // Two ticks ran; the loop checks the signal before the 3rd tick and stops.
    expect(count).toBe(2);
    expect(tick).toHaveBeenCalledTimes(2);
  });

  it("catches a throwing tick, warns, counts it, and continues", async () => {
    const controller = new AbortController();
    const tick = vi
      .fn()
      .mockImplementationOnce(async () => {
        throw new Error("boom");
      })
      .mockImplementation(async () => {});
    const warn = vi.fn();
    const info = vi.fn();
    const sleep = vi.fn(async () => {});

    const count = await watchLoop({
      tick,
      intervalMs: 10,
      signal: controller.signal,
      maxTicks: 2,
      sleep,
      logger: { info, warn },
    });

    expect(count).toBe(2);
    expect(tick).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalled();
  });
});

describe("interruptibleSleep", () => {
  it("resolves immediately when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    // If it waited the full duration this would hang the test far past a huge ms.
    await interruptibleSleep(1_000_000, controller.signal);
    // Reaching here without timing out is the assertion.
    expect(true).toBe(true);
  });

  it("resolves after the given delay for a non-aborted signal", async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const promise = interruptibleSleep(50, controller.signal);
      let resolved = false;
      void promise.then(() => {
        resolved = true;
      });

      await vi.advanceTimersByTimeAsync(50);
      await promise;
      expect(resolved).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("resolves early when the signal aborts before the delay elapses", async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const promise = interruptibleSleep(1_000_000, controller.signal);
      controller.abort();
      await promise;
      expect(true).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
