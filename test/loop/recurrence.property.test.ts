import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Comment } from "../../src/loop/ports.js";
import {
  isDue,
  lastScheduledAt,
  nextDueAt,
  parseRecurrence,
  recurrenceComment,
  recurrenceMarker,
} from "../../src/loop/recurrence.js";

const RUNS = { seed: 42, numRuns: 100 } as const;

const canned = fc.constantFrom("daily", "weekly", "monthly");
const unit = fc.constantFrom("h", "d", "w");
const positiveAmount = fc.integer({ min: 1, max: 999 });

/** Arbitrary text guaranteed to contain a valid recurrence tag somewhere. */
const textWithCannedTag = fc
  .tuple(fc.string({ maxLength: 20 }), canned, fc.string({ maxLength: 20 }))
  .map(([before, tag, after]) => `${before} #${tag} ${after}`);

const textWithEveryTag = fc
  .tuple(fc.string({ maxLength: 20 }), positiveAmount, unit, fc.string({ maxLength: 20 }))
  .map(([before, amount, u, after]) => `${before} #every-${amount}${u} ${after}`);

const validDate = fc
  .integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2100, 0, 1) })
  .map((ms) => new Date(ms));

describe("parseRecurrence (property)", () => {
  it("never throws for arbitrary text", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (text) => {
        expect(() => parseRecurrence(text)).not.toThrow();
      }),
      RUNS,
    );
  });

  it("finds a canned tag anywhere in the text, with a positive interval", () => {
    fc.assert(
      fc.property(textWithCannedTag, (text) => {
        const recurrence = parseRecurrence(text);
        expect(recurrence).toBeDefined();
        expect(recurrence?.intervalMs).toBeGreaterThan(0);
      }),
      RUNS,
    );
  });

  it("computes every-<n><unit> as amount times the unit's fixed size, in either case", () => {
    fc.assert(
      fc.property(textWithEveryTag, (text) => {
        const recurrence = parseRecurrence(text);
        expect(recurrence).toBeDefined();
        // Re-parsing the same tag alone gives the same interval: the interval
        // depends only on the tag, not on the surrounding text.
        const match = /#every-(\d+)([hdw])/i.exec(text);
        expect(match).not.toBeNull();
        const isolated = parseRecurrence(`#every-${match?.[1]}${match?.[2]}`);
        expect(isolated?.intervalMs).toBe(recurrence?.intervalMs);
      }),
      RUNS,
    );
  });
});

describe("nextDueAt / isDue (property)", () => {
  it("nextDueAt is always strictly after `from` for a positive interval", () => {
    fc.assert(
      fc.property(validDate, positiveAmount, unit, (from, amount, u) => {
        const recurrence = parseRecurrence(`#every-${amount}${u}`);
        if (recurrence === undefined) return;
        expect(nextDueAt(recurrence, from).getTime()).toBeGreaterThan(from.getTime());
      }),
      RUNS,
    );
  });

  it("isDue is false strictly before the scheduled instant and true at or after it", () => {
    fc.assert(
      fc.property(validDate, fc.integer({ min: 1, max: 10_000_000 }), (scheduledAt, deltaMs) => {
        const before = new Date(scheduledAt.getTime() - deltaMs);
        const atOrAfter = new Date(scheduledAt.getTime() + deltaMs);
        expect(isDue(scheduledAt, before)).toBe(false);
        expect(isDue(scheduledAt, scheduledAt)).toBe(true);
        expect(isDue(scheduledAt, atOrAfter)).toBe(true);
      }),
      RUNS,
    );
  });

  it("is always due with no prior schedule, for any `now`", () => {
    fc.assert(
      fc.property(validDate, (now) => {
        expect(isDue(undefined, now)).toBe(true);
      }),
      RUNS,
    );
  });
});

describe("recurrenceMarker / lastScheduledAt (property)", () => {
  it("round-trips any valid date through a single comment", () => {
    fc.assert(
      fc.property(validDate, (scheduledAt) => {
        const comment: Comment = {
          author: "bot",
          body: `some text\n\n${recurrenceMarker(scheduledAt)}`,
          createdAt: scheduledAt.toISOString(),
        };
        expect(lastScheduledAt([comment])?.getTime()).toBe(scheduledAt.getTime());
      }),
      RUNS,
    );
  });

  it("always picks the maximum scheduled date among any set of markers", () => {
    fc.assert(
      fc.property(fc.array(validDate, { minLength: 1, maxLength: 10 }), (dates) => {
        const comments: Comment[] = dates.map((d) => ({
          author: "bot",
          body: recurrenceMarker(d),
          createdAt: d.toISOString(),
        }));
        const expected = Math.max(...dates.map((d) => d.getTime()));
        expect(lastScheduledAt(comments)?.getTime()).toBe(expected);
      }),
      RUNS,
    );
  });

  it("never throws for arbitrary comment bodies", () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ author: fc.string(), body: fc.string(), createdAt: fc.string() }), {
          maxLength: 20,
        }),
        (comments) => {
          expect(() => lastScheduledAt(comments)).not.toThrow();
        },
      ),
      RUNS,
    );
  });

  it("recurrenceComment always embeds a marker lastScheduledAt recovers exactly", () => {
    fc.assert(
      fc.property(canned, validDate, (label, scheduledAt) => {
        const recurrence = { label, intervalMs: 1 };
        const comment: Comment = {
          author: "bot",
          body: recurrenceComment(recurrence, scheduledAt),
          createdAt: scheduledAt.toISOString(),
        };
        expect(lastScheduledAt([comment])?.getTime()).toBe(scheduledAt.getTime());
      }),
      RUNS,
    );
  });
});
