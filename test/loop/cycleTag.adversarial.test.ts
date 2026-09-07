import { describe, expect, it } from "vitest";
import { cycleTag } from "../../src/loop/recurrence.js";

/**
 * Tests for `cycleTag` written strictly from the spec:
 *
 *  - Formats the given Date as `YYYYMMDD-HHMM`, read in UTC.
 *  - Stable: the same instant always produces the same tag.
 *  - Two instants an hour or more apart always produce different tags.
 *  - Reads the date in UTC, so the tag does not shift with the host timezone.
 *  - Must return exactly 13 characters: eight digits, a hyphen, four digits.
 *  - Must use only characters legal in a git branch name.
 *  - Must not include seconds, milliseconds, colons, or the ISO "T"/"Z" markers.
 */

const SHAPE = /^\d{8}-\d{4}$/;

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

/** Independent UTC formatter derived from the spec, not from the implementation. */
function expected(date: Date): string {
  const pad = (n: number, width: number) => String(n).padStart(width, "0");
  const day = `${pad(date.getUTCFullYear(), 4)}${pad(date.getUTCMonth() + 1, 2)}${pad(date.getUTCDate(), 2)}`;
  return `${day}-${pad(date.getUTCHours(), 2)}${pad(date.getUTCMinutes(), 2)}`;
}

/** Deterministic PRNG so randomized cases are reproducible. */
function makeRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const SAMPLE_INSTANTS: ReadonlyArray<readonly [string, string]> = [
  ["1970-01-01T00:00:00.000Z", "19700101-0000"],
  ["1999-12-31T23:59:59.999Z", "19991231-2359"],
  ["2000-01-01T00:00:00.000Z", "20000101-0000"],
  ["2000-02-29T12:34:00.000Z", "20000229-1234"],
  ["2024-02-29T23:00:00.000Z", "20240229-2300"],
  ["2026-01-02T03:04:05.678Z", "20260102-0304"],
  ["2026-03-01T00:30:00.000Z", "20260301-0030"],
  ["2026-08-28T09:05:00.000Z", "20260828-0905"],
  ["2026-12-31T23:59:00.000Z", "20261231-2359"],
  ["2100-11-09T19:07:00.000Z", "21001109-1907"],
];

describe("cycleTag: format", () => {
  it("formats a known instant as YYYYMMDD-HHMM in UTC", () => {
    expect(cycleTag(new Date("2026-03-01T00:30:00.000Z"))).toBe("20260301-0030");
  });

  it.each(SAMPLE_INSTANTS)("formats %s as %s", (iso, tag) => {
    expect(cycleTag(new Date(iso))).toBe(tag);
  });

  it("returns exactly 13 characters for every sampled instant", () => {
    for (const [iso] of SAMPLE_INSTANTS) {
      expect(cycleTag(new Date(iso))).toHaveLength(13);
    }
  });

  it("returns eight digits, a hyphen, then four digits", () => {
    for (const [iso] of SAMPLE_INSTANTS) {
      expect(cycleTag(new Date(iso))).toMatch(SHAPE);
    }
  });

  it("zero-pads single-digit month, day, hour, and minute", () => {
    expect(cycleTag(new Date("2026-01-02T03:04:00.000Z"))).toBe("20260102-0304");
    expect(cycleTag(new Date("2026-09-09T09:09:00.000Z"))).toBe("20260909-0909");
  });

  it("zero-pads a year shorter than four digits to keep eight leading digits", () => {
    const early = new Date(0);
    early.setUTCFullYear(999, 0, 5);
    early.setUTCHours(6, 7, 8, 9);
    const tag = cycleTag(early);
    expect(tag).toMatch(SHAPE);
    expect(tag).toHaveLength(13);
    expect(tag).toBe("09990105-0607");
  });
});

describe("cycleTag: must-not clauses", () => {
  const NOISY_INSTANTS = [
    "2026-03-01T00:30:45.123Z",
    "1970-01-01T00:00:00.000Z",
    "2024-02-29T23:59:59.999Z",
    "2026-12-31T13:07:07.007Z",
  ];

  it("never contains a colon", () => {
    for (const iso of NOISY_INSTANTS) {
      expect(cycleTag(new Date(iso))).not.toContain(":");
    }
  });

  it('never contains the ISO 8601 "T" or "Z" markers', () => {
    for (const iso of NOISY_INSTANTS) {
      const tag = cycleTag(new Date(iso));
      expect(tag).not.toMatch(/[TZtz]/);
    }
  });

  it("never contains a dot, so no milliseconds fragment survives", () => {
    for (const iso of NOISY_INSTANTS) {
      expect(cycleTag(new Date(iso))).not.toContain(".");
    }
  });

  it("ignores seconds: instants in the same minute share a tag", () => {
    const base = new Date("2026-03-01T00:30:00.000Z");
    const withSeconds = new Date("2026-03-01T00:30:59.000Z");
    expect(cycleTag(withSeconds)).toBe(cycleTag(base));
  });

  it("ignores milliseconds: instants in the same second share a tag", () => {
    const base = new Date("2026-03-01T00:30:12.000Z");
    const withMillis = new Date("2026-03-01T00:30:12.999Z");
    expect(cycleTag(withMillis)).toBe(cycleTag(base));
  });

  it("does not carry a seconds field into the tag", () => {
    // 20260301-003045 or similar would be a seconds leak.
    expect(cycleTag(new Date("2026-03-01T00:30:45.000Z"))).toBe("20260301-0030");
  });
});

describe("cycleTag: git branch legality", () => {
  const ILLEGAL = [" ", "~", "^", ":", "?", "*", "[", "\\", "..", "@{", "//"];

  it("uses only characters legal in a git branch name", () => {
    for (const [iso] of SAMPLE_INSTANTS) {
      const tag = cycleTag(new Date(iso));
      for (const bad of ILLEGAL) {
        expect(tag).not.toContain(bad);
      }
      expect(tag).toMatch(/^[0-9-]+$/);
      expect(tag.endsWith(".lock")).toBe(false);
      expect(tag.startsWith("-")).toBe(false);
      expect(tag.endsWith("-")).toBe(false);
      // No control characters, space, or DEL.
      const codes = [...tag].map((ch) => ch.codePointAt(0) ?? 0);
      expect(codes.some((code) => code <= 0x20 || code === 0x7f)).toBe(false);
    }
  });
});

describe("cycleTag: stability", () => {
  it("returns the same tag for repeated calls with the same Date object", () => {
    const date = new Date("2026-05-17T11:45:33.412Z");
    const first = cycleTag(date);
    for (let i = 0; i < 25; i += 1) {
      expect(cycleTag(date)).toBe(first);
    }
  });

  it("returns the same tag for distinct Date objects at the same instant", () => {
    const instant = Date.UTC(2026, 6, 4, 16, 20, 5, 250);
    expect(cycleTag(new Date(instant))).toBe(cycleTag(new Date(instant)));
    expect(cycleTag(new Date(instant))).toBe(cycleTag(new Date(new Date(instant).toISOString())));
  });

  it("does not mutate the Date it is given", () => {
    const date = new Date("2026-05-17T11:45:33.412Z");
    const before = date.getTime();
    cycleTag(date);
    expect(date.getTime()).toBe(before);
  });

  it("is stable across many randomized instants", () => {
    const random = makeRandom(20260828);
    for (let i = 0; i < 200; i += 1) {
      const ms = Math.floor(random() * 4_000_000_000_000);
      const date = new Date(ms);
      expect(cycleTag(date)).toBe(cycleTag(new Date(ms)));
    }
  });
});

describe("cycleTag: separates cycles an hour or more apart", () => {
  it("gives different tags to instants exactly one hour apart", () => {
    const base = new Date("2026-03-01T00:30:00.000Z");
    const later = new Date(base.getTime() + HOUR_MS);
    expect(cycleTag(later)).not.toBe(cycleTag(base));
  });

  it("gives different tags to instants one hour apart across a day boundary", () => {
    const base = new Date("2026-03-01T23:30:00.000Z");
    const later = new Date(base.getTime() + HOUR_MS);
    expect(cycleTag(later)).not.toBe(cycleTag(base));
  });

  it("gives different tags to instants one hour apart across a year boundary", () => {
    const base = new Date("2026-12-31T23:30:00.000Z");
    const later = new Date(base.getTime() + HOUR_MS);
    expect(cycleTag(later)).not.toBe(cycleTag(base));
  });

  it("gives different tags to instants a full day, week, and year apart", () => {
    const base = new Date("2026-03-01T00:30:00.000Z");
    for (const gap of [24 * HOUR_MS, 7 * 24 * HOUR_MS, 365 * 24 * HOUR_MS]) {
      expect(cycleTag(new Date(base.getTime() + gap))).not.toBe(cycleTag(base));
    }
  });

  it("gives different tags to instants a single minute apart", () => {
    const base = new Date("2026-03-01T00:30:00.000Z");
    expect(cycleTag(new Date(base.getTime() + MINUTE_MS))).not.toBe(cycleTag(base));
  });

  it("never repeats a tag across 48 consecutive hourly cycles", () => {
    const start = Date.UTC(2026, 1, 27, 22, 15, 0, 0);
    const seen = new Set<string>();
    for (let i = 0; i < 48; i += 1) {
      seen.add(cycleTag(new Date(start + i * HOUR_MS)));
    }
    expect(seen.size).toBe(48);
  });

  it("never repeats a tag for randomized pairs at least an hour apart", () => {
    const random = makeRandom(1689);
    for (let i = 0; i < 200; i += 1) {
      const base = Math.floor(random() * 4_000_000_000_000);
      const gap = HOUR_MS + Math.floor(random() * 400 * HOUR_MS);
      expect(cycleTag(new Date(base + gap))).not.toBe(cycleTag(new Date(base)));
    }
  });
});

describe("cycleTag: UTC, not local time", () => {
  it("matches the UTC fields of the Date, whatever the host timezone is", () => {
    const random = makeRandom(4242);
    for (let i = 0; i < 300; i += 1) {
      const date = new Date(Math.floor(random() * 4_000_000_000_000));
      expect(cycleTag(date)).toBe(expected(date));
    }
  });

  it("uses UTC fields for a Date built from local-time components", () => {
    const local = new Date(2026, 0, 1, 0, 0, 0, 0);
    expect(cycleTag(local)).toBe(expected(local));
  });

  it("does not shift by the host timezone offset", () => {
    const date = new Date("2026-06-15T02:10:00.000Z");
    const offsetMinutes = date.getTimezoneOffset();
    const tag = cycleTag(date);
    expect(tag).toBe("20260615-0210");
    if (offsetMinutes !== 0) {
      const localShifted = new Date(date.getTime() - offsetMinutes * MINUTE_MS);
      expect(tag).not.toBe(expected(localShifted));
    }
  });

  it("keeps the UTC calendar day at instants that fall on a different local day", () => {
    // 23:30 UTC and 00:30 UTC bracket the UTC day boundary regardless of host zone.
    expect(cycleTag(new Date("2026-07-04T23:30:00.000Z"))).toBe("20260704-2330");
    expect(cycleTag(new Date("2026-07-05T00:30:00.000Z"))).toBe("20260705-0030");
  });

  it("is unaffected by daylight saving transitions in local time", () => {
    // Instants around the US and EU DST switches, all read in UTC.
    expect(cycleTag(new Date("2026-03-08T07:00:00.000Z"))).toBe("20260308-0700");
    expect(cycleTag(new Date("2026-11-01T06:00:00.000Z"))).toBe("20261101-0600");
    expect(cycleTag(new Date("2026-03-29T01:00:00.000Z"))).toBe("20260329-0100");
    expect(cycleTag(new Date("2026-10-25T01:00:00.000Z"))).toBe("20261025-0100");
  });
});

describe("cycleTag: shape holds across randomized instants", () => {
  it("always produces 13 characters matching YYYYMMDD-HHMM", () => {
    const random = makeRandom(99991);
    for (let i = 0; i < 500; i += 1) {
      const date = new Date(Math.floor(random() * 4_000_000_000_000));
      const tag = cycleTag(date);
      expect(tag).toHaveLength(13);
      expect(tag).toMatch(SHAPE);
    }
  });

  it("produces month, day, hour, and minute fields within calendar range", () => {
    const random = makeRandom(31337);
    for (let i = 0; i < 300; i += 1) {
      const tag = cycleTag(new Date(Math.floor(random() * 4_000_000_000_000)));
      const month = Number(tag.slice(4, 6));
      const day = Number(tag.slice(6, 8));
      const hour = Number(tag.slice(9, 11));
      const minute = Number(tag.slice(11, 13));
      expect(month).toBeGreaterThanOrEqual(1);
      expect(month).toBeLessThanOrEqual(12);
      expect(day).toBeGreaterThanOrEqual(1);
      expect(day).toBeLessThanOrEqual(31);
      expect(hour).toBeLessThanOrEqual(23);
      expect(minute).toBeLessThanOrEqual(59);
    }
  });
});
