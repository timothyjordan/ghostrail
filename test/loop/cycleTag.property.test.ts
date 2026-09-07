import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { cycleTag } from "../../src/loop/recurrence.js";

const RUN = { seed: 42, numRuns: 100 } as const;

/** 1970-01-01T00:00:00Z .. 2100-01-01T00:00:00Z: every instant has a 4-digit UTC year. */
const MIN_MS = 0;
const MAX_MS = 4_102_444_800_000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

const instantMs = fc.integer({ min: MIN_MS, max: MAX_MS });

const TAG_SHAPE = /^\d{8}-\d{4}$/;

const pad = (n: number, width: number) => String(n).padStart(width, "0");

/** The tag the spec asks for, computed straight from the UTC field getters. */
const expectedTag = (d: Date) =>
  `${pad(d.getUTCFullYear(), 4)}${pad(d.getUTCMonth() + 1, 2)}${pad(d.getUTCDate(), 2)}` +
  `-${pad(d.getUTCHours(), 2)}${pad(d.getUTCMinutes(), 2)}`;

describe("cycleTag (property)", () => {
  it("returns exactly 13 characters: eight digits, a hyphen, then four digits", () => {
    fc.assert(
      fc.property(instantMs, (ms) => {
        const tag = cycleTag(new Date(ms));
        expect(tag).toMatch(TAG_SHAPE);
        expect(tag).toHaveLength(13);
        expect(tag.slice(0, 8)).toMatch(/^\d{8}$/);
        expect(tag[8]).toBe("-");
        expect(tag.slice(9)).toMatch(/^\d{4}$/);
      }),
      RUN,
    );
  });

  it("uses only characters legal in a git branch name (digits and one hyphen)", () => {
    fc.assert(
      fc.property(instantMs, (ms) => {
        const tag = cycleTag(new Date(ms));
        // Charset: nothing outside [0-9-].
        expect(tag).toMatch(/^[0-9-]+$/);
        // Explicitly none of git's forbidden branch-name characters.
        for (const bad of [" ", "~", "^", ":", "?", "*", "[", "\\"]) {
          expect(tag.includes(bad)).toBe(false);
        }
        for (const ch of tag) {
          expect(ch.charCodeAt(0)).toBeGreaterThan(0x1f);
          expect(ch.charCodeAt(0)).toBeLessThan(0x7f);
        }
        expect(tag.includes("..")).toBe(false);
        expect(tag.includes("@{")).toBe(false);
        expect(tag.includes("//")).toBe(false);
        expect(tag.startsWith("-")).toBe(false);
        expect(tag.startsWith("/")).toBe(false);
        expect(tag.startsWith(".")).toBe(false);
        expect(tag.endsWith("/")).toBe(false);
        expect(tag.endsWith(".")).toBe(false);
        expect(tag.endsWith(".lock")).toBe(false);
      }),
      RUN,
    );
  });

  it('never includes seconds, milliseconds, colons, or the ISO "T"/"Z" markers', () => {
    fc.assert(
      fc.property(instantMs, (ms) => {
        const date = new Date(ms);
        const tag = cycleTag(date);
        expect(tag.includes(":")).toBe(false);
        expect(tag.includes("T")).toBe(false);
        expect(tag.includes("Z")).toBe(false);
        expect(tag.includes("t")).toBe(false);
        expect(tag.includes("z")).toBe(false);
        expect(tag.includes(".")).toBe(false);
        // No room for a seconds or millisecond field: the tag is minute-resolution only.
        expect(tag).toHaveLength(13);
        expect(tag.slice(9)).toBe(`${pad(date.getUTCHours(), 2)}${pad(date.getUTCMinutes(), 2)}`);
      }),
      RUN,
    );
  });

  it("formats the instant as YYYYMMDD-HHMM read in UTC", () => {
    fc.assert(
      fc.property(instantMs, (ms) => {
        const date = new Date(ms);
        expect(cycleTag(date)).toBe(expectedTag(date));
      }),
      RUN,
    );
  });

  it("agrees with the UTC ISO-8601 rendering of the same instant", () => {
    fc.assert(
      fc.property(instantMs, (ms) => {
        const iso = new Date(ms).toISOString(); // YYYY-MM-DDTHH:MM:SS.sssZ, always UTC
        const fromIso =
          `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}` +
          `-${iso.slice(11, 13)}${iso.slice(14, 16)}`;
        expect(cycleTag(new Date(ms))).toBe(fromIso);
      }),
      RUN,
    );
  });

  it("is stable: the same instant always produces the same tag", () => {
    fc.assert(
      fc.property(instantMs, (ms) => {
        const first = cycleTag(new Date(ms));
        const second = cycleTag(new Date(ms));
        const third = cycleTag(new Date(new Date(ms).getTime()));
        expect(second).toBe(first);
        expect(third).toBe(first);
      }),
      RUN,
    );
  });

  it("does not shift with the host timezone: the tag depends only on the epoch instant", () => {
    fc.assert(
      fc.property(instantMs, fc.integer({ min: -14 * 60, max: 14 * 60 }), (ms, offsetMinutes) => {
        // A local-time spelling carrying an explicit offset names the same instant;
        // a UTC-read tag must be identical for both spellings.
        const sign = offsetMinutes < 0 ? "-" : "+";
        const abs = Math.abs(offsetMinutes);
        const shifted = new Date(ms + offsetMinutes * MINUTE_MS);
        const offsetIso =
          `${pad(shifted.getUTCFullYear(), 4)}-${pad(shifted.getUTCMonth() + 1, 2)}-` +
          `${pad(shifted.getUTCDate(), 2)}T${pad(shifted.getUTCHours(), 2)}:` +
          `${pad(shifted.getUTCMinutes(), 2)}:${pad(shifted.getUTCSeconds(), 2)}.` +
          `${pad(shifted.getUTCMilliseconds(), 3)}${sign}` +
          `${pad(Math.floor(abs / 60), 2)}:${pad(abs % 60, 2)}`;
        expect(cycleTag(new Date(offsetIso))).toBe(cycleTag(new Date(ms)));
      }),
      RUN,
    );
  });

  it("two instants an hour or more apart always produce different tags", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: MIN_MS, max: MAX_MS - HOUR_MS }),
        fc.integer({ min: 0, max: MAX_MS - MIN_MS - HOUR_MS }),
        (base, extra) => {
          const later = Math.min(MAX_MS, base + HOUR_MS + extra);
          expect(cycleTag(new Date(later))).not.toBe(cycleTag(new Date(base)));
        },
      ),
      RUN,
    );
  });

  it("exactly one hour apart is already enough to separate two cycles (boundary)", () => {
    fc.assert(
      fc.property(fc.integer({ min: MIN_MS, max: MAX_MS - HOUR_MS }), (base) => {
        expect(cycleTag(new Date(base + HOUR_MS))).not.toBe(cycleTag(new Date(base)));
      }),
      RUN,
    );
  });

  it("distinguishes instants a single minute apart (minute resolution)", () => {
    fc.assert(
      fc.property(fc.integer({ min: MIN_MS, max: MAX_MS - MINUTE_MS }), (base) => {
        const start = base - (base % MINUTE_MS);
        expect(cycleTag(new Date(start + MINUTE_MS))).not.toBe(cycleTag(new Date(start)));
      }),
      RUN,
    );
  });

  it("ignores seconds and milliseconds: instants inside one UTC minute share a tag", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: MIN_MS, max: MAX_MS - MINUTE_MS }),
        fc.integer({ min: 0, max: MINUTE_MS - 1 }),
        fc.integer({ min: 0, max: MINUTE_MS - 1 }),
        (base, a, b) => {
          const start = base - (base % MINUTE_MS);
          expect(cycleTag(new Date(start + a))).toBe(cycleTag(new Date(start + b)));
        },
      ),
      RUN,
    );
  });

  it("orders lexicographically the way the instants order in time", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: MIN_MS, max: MAX_MS - HOUR_MS }),
        fc.integer({ min: 0, max: MAX_MS - MIN_MS - HOUR_MS }),
        (base, extra) => {
          const later = Math.min(MAX_MS, base + HOUR_MS + extra);
          expect(cycleTag(new Date(base)) < cycleTag(new Date(later))).toBe(true);
        },
      ),
      RUN,
    );
  });

  it("round-trips: the tag parses back to the instant truncated to the UTC minute", () => {
    fc.assert(
      fc.property(instantMs, (ms) => {
        const tag = cycleTag(new Date(ms));
        const parsed = Date.parse(
          `${tag.slice(0, 4)}-${tag.slice(4, 6)}-${tag.slice(6, 8)}T` +
            `${tag.slice(9, 11)}:${tag.slice(11, 13)}:00.000Z`,
        );
        expect(parsed).toBe(ms - (ms % MINUTE_MS));
      }),
      RUN,
    );
  });

  it("embeds calendar fields inside their legal ranges", () => {
    fc.assert(
      fc.property(instantMs, (ms) => {
        const tag = cycleTag(new Date(ms));
        const month = Number(tag.slice(4, 6));
        const day = Number(tag.slice(6, 8));
        const hours = Number(tag.slice(9, 11));
        const minutes = Number(tag.slice(11, 13));
        expect(month).toBeGreaterThanOrEqual(1);
        expect(month).toBeLessThanOrEqual(12);
        expect(day).toBeGreaterThanOrEqual(1);
        expect(day).toBeLessThanOrEqual(31);
        expect(hours).toBeGreaterThanOrEqual(0);
        expect(hours).toBeLessThanOrEqual(23);
        expect(minutes).toBeGreaterThanOrEqual(0);
        expect(minutes).toBeLessThanOrEqual(59);
      }),
      RUN,
    );
  });
});
