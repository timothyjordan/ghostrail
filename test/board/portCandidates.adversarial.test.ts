import { describe, expect, it } from "vitest";

import {
  DEFAULT_BOARD_PORT,
  PORT_FALLBACK_ATTEMPTS,
  portCandidates,
} from "../../src/board/port.js";

/**
 * The top of the port range, stated by the spec: "no entry exceeds 65535".
 */
const MAX_PORT = 65535;

describe("portCandidates (adversarial)", () => {
  describe("the documented example", () => {
    it("returns [DEFAULT_BOARD_PORT, +1, +2] for three attempts from the default", () => {
      expect(portCandidates(DEFAULT_BOARD_PORT, 3)).toEqual([
        DEFAULT_BOARD_PORT,
        DEFAULT_BOARD_PORT + 1,
        DEFAULT_BOARD_PORT + 2,
      ]);
    });

    it("uses 5050 as the default, not the EPMD port 4369", () => {
      // The spec fixes the value at 5050 and names 4369 as the bug being fixed.
      expect(DEFAULT_BOARD_PORT).toBe(5050);
      expect(DEFAULT_BOARD_PORT).not.toBe(4369);
    });
  });

  describe("consecutive increments", () => {
    it("increments by exactly one with no gaps over a long run", () => {
      const start = 8000;
      const attempts = 50;
      const result = portCandidates(start, attempts);

      expect(result).toHaveLength(attempts);
      for (let i = 0; i < result.length; i += 1) {
        expect(result[i]).toBe(start + i);
      }
    });

    it("produces no duplicate entries", () => {
      const result = portCandidates(1024, 32);
      expect(new Set(result).size).toBe(result.length);
    });

    it("returns exactly `attempts` entries when far from the ceiling", () => {
      expect(portCandidates(3000, 7)).toEqual([3000, 3001, 3002, 3003, 3004, 3005, 3006]);
    });
  });

  describe("small and non-positive attempt counts", () => {
    it("returns just the start for one attempt", () => {
      expect(portCandidates(9999, 1)).toEqual([9999]);
      expect(portCandidates(DEFAULT_BOARD_PORT, 1)).toEqual([DEFAULT_BOARD_PORT]);
    });

    it("returns an empty array for zero attempts", () => {
      expect(portCandidates(DEFAULT_BOARD_PORT, 0)).toEqual([]);
      expect(portCandidates(1, 0)).toEqual([]);
      expect(portCandidates(MAX_PORT, 0)).toEqual([]);
    });

    it("returns an empty array for negative attempts", () => {
      expect(portCandidates(DEFAULT_BOARD_PORT, -1)).toEqual([]);
      expect(portCandidates(DEFAULT_BOARD_PORT, -20)).toEqual([]);
      expect(portCandidates(8080, -1_000_000)).toEqual([]);
    });
  });

  describe("a start above the top of the port range", () => {
    it("returns an empty array for 65536", () => {
      expect(portCandidates(MAX_PORT + 1, 1)).toEqual([]);
      expect(portCandidates(MAX_PORT + 1, PORT_FALLBACK_ATTEMPTS)).toEqual([]);
    });

    it("returns an empty array for starts well above the ceiling", () => {
      expect(portCandidates(70_000, 5)).toEqual([]);
      expect(portCandidates(1_000_000, 20)).toEqual([]);
    });
  });

  describe("the ceiling truncates rather than proposing invalid ports", () => {
    it("stops at 65535 when the requested attempts would overshoot", () => {
      expect(portCandidates(MAX_PORT - 1, 10)).toEqual([MAX_PORT - 1, MAX_PORT]);
    });

    it("returns only the ceiling for a start of exactly 65535", () => {
      expect(portCandidates(MAX_PORT, 1)).toEqual([MAX_PORT]);
      expect(portCandidates(MAX_PORT, 5)).toEqual([MAX_PORT]);
      expect(portCandidates(MAX_PORT, PORT_FALLBACK_ATTEMPTS)).toEqual([MAX_PORT]);
    });

    it("never emits an entry above 65535 for a start near the ceiling", () => {
      for (let start = MAX_PORT - 25; start <= MAX_PORT; start += 1) {
        const result = portCandidates(start, PORT_FALLBACK_ATTEMPTS);
        // Room at the ceiling, but never more than the attempts requested.
        const room = MAX_PORT - start + 1;
        expect(result.length).toBe(Math.min(PORT_FALLBACK_ATTEMPTS, room));
        for (const port of result) {
          expect(port).toBeLessThanOrEqual(MAX_PORT);
        }
      }
    });

    it("truncates to the remaining room, not to a padded or wrapped list", () => {
      // Five ports of room, twenty attempts requested.
      const start = MAX_PORT - 4;
      expect(portCandidates(start, PORT_FALLBACK_ATTEMPTS)).toEqual([
        start,
        start + 1,
        start + 2,
        start + 3,
        MAX_PORT,
      ]);
    });
  });

  describe("purity and array freshness", () => {
    it("returns a distinct array instance on every call", () => {
      const first = portCandidates(DEFAULT_BOARD_PORT, 3);
      const second = portCandidates(DEFAULT_BOARD_PORT, 3);

      expect(first).not.toBe(second);
      expect(first).toEqual(second);
    });

    it("is unaffected by mutation of an earlier result", () => {
      const first = portCandidates(DEFAULT_BOARD_PORT, 3);
      first[0] = -1;
      first.push(123_456);
      first.length = 1;

      expect(portCandidates(DEFAULT_BOARD_PORT, 3)).toEqual([
        DEFAULT_BOARD_PORT,
        DEFAULT_BOARD_PORT + 1,
        DEFAULT_BOARD_PORT + 2,
      ]);
    });

    it("returns the same values when called repeatedly with the same inputs", () => {
      const a = portCandidates(4000, 6);
      const b = portCandidates(4000, 6);
      const c = portCandidates(4000, 6);

      expect(a).toEqual(b);
      expect(b).toEqual(c);
    });
  });

  describe("the default fallback sweep", () => {
    it("produces a full-length list of valid ports from the default port", () => {
      const result = portCandidates(DEFAULT_BOARD_PORT, PORT_FALLBACK_ATTEMPTS);

      expect(result).toHaveLength(PORT_FALLBACK_ATTEMPTS);
      expect(result[0]).toBe(DEFAULT_BOARD_PORT);
      expect(result[result.length - 1]).toBe(DEFAULT_BOARD_PORT + PORT_FALLBACK_ATTEMPTS - 1);
      for (const port of result) {
        expect(Number.isInteger(port)).toBe(true);
        expect(port).toBeGreaterThan(0);
        expect(port).toBeLessThanOrEqual(MAX_PORT);
      }
    });

    it("declares a positive fallback attempt count of 20", () => {
      expect(PORT_FALLBACK_ATTEMPTS).toBe(20);
    });
  });
});
