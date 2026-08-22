import type { Logger } from "./ports.js";

/** A sleep that resolves early if the signal aborts. Injected so tests stay fast. */
export type Sleep = (ms: number, signal: AbortSignal) => Promise<void>;

export interface WatchOptions {
  /** Run one tick. Rejections are caught and logged so the daemon survives them. */
  tick: () => Promise<void>;
  /** Delay between the end of one tick and the start of the next. */
  intervalMs: number;
  /** Abort to stop the loop (e.g. on SIGINT); checked before each tick and sleep. */
  signal: AbortSignal;
  /** Optional cap on ticks (mainly for tests / bounded runs). Unbounded when absent. */
  maxTicks?: number;
  sleep?: Sleep;
  logger?: Logger;
  /**
   * Checked before each tick. `false` pauses the loop: no new tick starts (an
   * in-flight one always finishes), and the loop polls again every
   * `intervalMs` until this returns `true` or `signal` aborts. Omitted, the
   * loop is always enabled.
   */
  isEnabled?: () => Promise<boolean> | boolean;
}

const nullLogger: Logger = { info: () => {}, warn: () => {} };

/** Wait `ms`, or resolve immediately when `signal` aborts, whichever comes first. */
export function interruptibleSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Run `tick` repeatedly on an interval until the signal aborts (or `maxTicks` is
 * reached), the built-in alternative to an external cron. A tick that throws is
 * caught and logged, not fatal: a transient failure must not kill the daemon.
 * Returns the number of ticks that ran.
 */
export async function watchLoop(options: WatchOptions): Promise<number> {
  const { tick, intervalMs, signal, maxTicks } = options;
  const logger = options.logger ?? nullLogger;
  const sleep = options.sleep ?? interruptibleSleep;
  const isEnabled = options.isEnabled ?? (() => true);

  let count = 0;
  let paused = false;
  while (!signal.aborted) {
    if (!(await isEnabled())) {
      if (!paused) {
        logger.info("paused: finishing in-flight work, not picking up new ticks");
        paused = true;
      }
      await sleep(intervalMs, signal);
      continue;
    }
    if (paused) {
      logger.info("resumed");
      paused = false;
    }
    try {
      await tick();
    } catch (error) {
      logger.warn(`watch tick failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    count++;
    if (maxTicks !== undefined && count >= maxTicks) break;
    if (signal.aborted) break;
    await sleep(intervalMs, signal);
  }
  return count;
}
