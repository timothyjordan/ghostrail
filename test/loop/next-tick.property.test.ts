/**
 * Property-based tests for the watch loop's cycle state.
 *
 * The oracle here comes only from `specs/tbp/next-tick.spec.md` and the public
 * signatures in the generation request. The module body was never read.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  type TickState,
  clearTickStarted,
  markTickStarted,
  nextTickPath,
  readNextTickAt,
  readTickState,
  writeNextTickAt,
  writeTickState,
} from "../../src/loop/next-tick.js";

/** These properties touch the real filesystem, so keep the run count modest. */
// A fixed seed keeps a failure reproducible: without one, a counterexample
// found in CI cannot be re-run locally.
const RUNS = { numRuns: 30, seed: 0x9e3779b9 } as const;

/** Finite integer epoch millis, within the range JS dates can express exactly. */
const ts = fc.integer({ min: -8_640_000_000_000_000, max: 8_640_000_000_000_000 });

/** A tick state with either field optionally present, never present-and-undefined. */
const stateArb: fc.Arbitrary<TickState> = fc.record(
  { nextTickAt: ts, tickStartedAt: ts },
  { requiredKeys: [] },
);

/** Junk that still serialises to valid JSON. */
const jsonJunkArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.string(),
  fc.boolean(),
  fc.constant(null),
  fc.object({ maxDepth: 1 }),
  fc.array(fc.integer(), { maxLength: 3 }),
);

/** Junk of any kind the spec calls out, including the non-finite numbers. */
const junkArb: fc.Arbitrary<unknown> = fc.oneof(
  jsonJunkArb,
  fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
);

type FieldName = "nextTickAt" | "tickStartedAt";

function hasField(state: TickState, key: FieldName): boolean {
  return Object.prototype.hasOwnProperty.call(state, key);
}

/**
 * The spec: a field the state does not carry is omitted from the record, not
 * present-and-undefined.
 */
function expectAbsent(state: TickState, key: FieldName): void {
  expect(hasField(state, key)).toBe(false);
}

/** Serialise one value as a JSON token, keeping NaN/Infinity literal. */
function jsonToken(value: unknown): string {
  if (typeof value === "number" && !Number.isFinite(value)) return String(value);
  const text = JSON.stringify(value);
  return text === undefined ? "null" : text;
}

/** Write the next-tick file directly, bypassing the writers under test. */
async function writeRawState(dir: string, fields: Record<string, unknown>): Promise<void> {
  await mkdir(dir, { recursive: true });
  const body = Object.entries(fields)
    .map(([key, value]) => `${JSON.stringify(key)}:${jsonToken(value)}`)
    .join(",");
  await writeFile(nextTickPath(dir), `{${body}}`, "utf8");
}

/**
 * Run one property body against a store directory that does not exist yet, so
 * every run also exercises "all four writers create `dir`".
 */
async function withTempStore<T>(body: (dir: string) => Promise<T>): Promise<T> {
  const root = await mkdtemp(path.join(tmpdir(), "tbp-next-tick-"));
  try {
    return await body(path.join(root, "store"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Optional prior contents of the file: `undefined` means "no file at all". */
const priorArb = fc.option(stateArb, { nil: undefined });

async function seed(dir: string, prior: TickState | undefined): Promise<void> {
  if (prior !== undefined) await writeTickState(dir, prior);
}

describe("next-tick cycle state (properties)", () => {
  it("round-trips any pair of finite integer timestamps", async () => {
    await fc.assert(
      fc.asyncProperty(ts, ts, async (next, started) => {
        await withTempStore(async (dir) => {
          await writeTickState(dir, { nextTickAt: next, tickStartedAt: started });

          const back = await readTickState(dir);
          expect(back.nextTickAt).toBe(next);
          expect(back.tickStartedAt).toBe(started);
          expect(await readNextTickAt(dir)).toBe(next);
        });
      }),
      RUNS,
    );
  });

  it("markTickStarted records the marker and preserves whatever nextTickAt was there", async () => {
    await fc.assert(
      fc.asyncProperty(priorArb, ts, async (prior, at) => {
        await withTempStore(async (dir) => {
          await seed(dir, prior);
          await markTickStarted(dir, at);

          const after = await readTickState(dir);
          expect(after.tickStartedAt).toBe(at);
          if (prior?.nextTickAt !== undefined) {
            expect(after.nextTickAt).toBe(prior.nextTickAt);
          } else {
            expectAbsent(after, "nextTickAt");
          }
        });
      }),
      RUNS,
    );
  });

  it("writeNextTickAt leaves no tickStartedAt behind, whatever was there before", async () => {
    await fc.assert(
      fc.asyncProperty(priorArb, ts, async (prior, at) => {
        await withTempStore(async (dir) => {
          await seed(dir, prior);
          await writeNextTickAt(dir, at);

          const after = await readTickState(dir);
          expect(after.nextTickAt).toBe(at);
          expectAbsent(after, "tickStartedAt");
        });
      }),
      RUNS,
    );
  });

  it("clearTickStarted always removes the marker and preserves nextTickAt", async () => {
    await fc.assert(
      fc.asyncProperty(priorArb, async (prior) => {
        await withTempStore(async (dir) => {
          await seed(dir, prior);
          await clearTickStarted(dir);

          const after = await readTickState(dir);
          expectAbsent(after, "tickStartedAt");
          if (prior?.nextTickAt !== undefined) {
            expect(after.nextTickAt).toBe(prior.nextTickAt);
          } else {
            expectAbsent(after, "nextTickAt");
          }
        });
      }),
      RUNS,
    );
  });

  it("markTickStarted is last-write-wins for the marker", async () => {
    await fc.assert(
      fc.asyncProperty(priorArb, ts, ts, async (prior, first, second) => {
        await withTempStore(async (dir) => {
          await seed(dir, prior);
          await markTickStarted(dir, first);
          await markTickStarted(dir, second);

          const after = await readTickState(dir);
          expect(after.tickStartedAt).toBe(second);
          if (prior?.nextTickAt !== undefined) {
            expect(after.nextTickAt).toBe(prior.nextTickAt);
          } else {
            expectAbsent(after, "nextTickAt");
          }
        });
      }),
      RUNS,
    );
  });

  it("reads any non-finite or non-numeric field as absent", async () => {
    await fc.assert(
      fc.asyncProperty(junkArb, junkArb, async (nextJunk, startedJunk) => {
        await withTempStore(async (dir) => {
          await writeRawState(dir, { nextTickAt: nextJunk, tickStartedAt: startedJunk });

          const state = await readTickState(dir);
          expectAbsent(state, "nextTickAt");
          expectAbsent(state, "tickStartedAt");
          expect(await readNextTickAt(dir)).toBeUndefined();
        });
      }),
      RUNS,
    );
  });

  it("reads the two fields independently: one good field survives a junk sibling", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), ts, jsonJunkArb, async (goodIsNext, good, junk) => {
        await withTempStore(async (dir) => {
          const goodKey: FieldName = goodIsNext ? "nextTickAt" : "tickStartedAt";
          const junkKey: FieldName = goodIsNext ? "tickStartedAt" : "nextTickAt";
          await writeRawState(dir, { [goodKey]: good, [junkKey]: junk });

          const state = await readTickState(dir);
          expect(state[goodKey]).toBe(good);
          expectAbsent(state, junkKey);
        });
      }),
      RUNS,
    );
  });

  it("readNextTickAt always agrees with readTickState().nextTickAt", async () => {
    type Setup =
      | { kind: "missing" }
      | { kind: "text"; text: string }
      | { kind: "fields"; fields: Record<string, unknown> };

    const setupArb: fc.Arbitrary<Setup> = fc.oneof(
      fc.constant<Setup>({ kind: "missing" }),
      fc.string().map((text): Setup => ({ kind: "text", text })),
      fc
        .record(
          {
            nextTickAt: fc.oneof(ts, junkArb),
            tickStartedAt: fc.oneof(ts, junkArb),
            note: fc.string(),
          },
          { requiredKeys: [] },
        )
        .map((fields): Setup => ({ kind: "fields", fields })),
    );

    await fc.assert(
      fc.asyncProperty(setupArb, async (setup) => {
        await withTempStore(async (dir) => {
          if (setup.kind === "text") {
            await mkdir(dir, { recursive: true });
            await writeFile(nextTickPath(dir), setup.text, "utf8");
          } else if (setup.kind === "fields") {
            await writeRawState(dir, setup.fields);
          }

          const state = await readTickState(dir);
          const only = await readNextTickAt(dir);
          expect(only).toBe(state.nextTickAt);
          // Extra fields the file happens to carry are ignored, not surfaced.
          expect(Object.keys(state).sort()).toEqual(
            ["nextTickAt", "tickStartedAt"].filter((key) => hasField(state, key as FieldName)),
          );
        });
      }),
      RUNS,
    );
  });

  it("survives any sequence of the four writers and still reads back the modelled state", async () => {
    type Op =
      | { op: "writeTickState"; state: TickState }
      | { op: "writeNextTickAt"; at: number }
      | { op: "markTickStarted"; at: number }
      | { op: "clearTickStarted" };

    const opArb: fc.Arbitrary<Op> = fc.oneof(
      stateArb.map((state): Op => ({ op: "writeTickState", state })),
      ts.map((at): Op => ({ op: "writeNextTickAt", at })),
      ts.map((at): Op => ({ op: "markTickStarted", at })),
      fc.constant<Op>({ op: "clearTickStarted" }),
    );

    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 8 }), async (ops) => {
        await withTempStore(async (dir) => {
          let model: TickState = {};

          for (const op of ops) {
            switch (op.op) {
              case "writeTickState":
                await writeTickState(dir, op.state);
                model = { ...op.state };
                break;
              case "writeNextTickAt":
                await writeNextTickAt(dir, op.at);
                model = { nextTickAt: op.at };
                break;
              case "markTickStarted": {
                await markTickStarted(dir, op.at);
                const kept = model.nextTickAt;
                model =
                  kept === undefined
                    ? { tickStartedAt: op.at }
                    : { nextTickAt: kept, tickStartedAt: op.at };
                break;
              }
              case "clearTickStarted": {
                await clearTickStarted(dir);
                const kept = model.nextTickAt;
                model = kept === undefined ? {} : { nextTickAt: kept };
                break;
              }
            }
          }

          const state = await readTickState(dir);
          // Never a throw, and never a key that is present-and-undefined.
          expect(state).toStrictEqual(model);
          expect(await readNextTickAt(dir)).toBe(model.nextTickAt);
        });
      }),
      RUNS,
    );
  });
});
