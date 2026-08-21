import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseDashboardRoute } from "../../src/dashboard/routes.js";

/**
 * Oracle: specs/cross-ghostrail-dashboard.spec.md, section `parseDashboardRoute`.
 *
 *   - `/` or `""` is the page, `/api/ghostrails` the listing, `/api/watch` the
 *     write route, anything else `notfound`.
 *   - "Pure, total, never throws."
 *   - "Leading and repeated slashes are ignored."
 *
 * The properties below are the four claims restated so they hold for every
 * input rather than the handful an example test can name.
 */

const KINDS = ["page", "ghostrails", "watch", "notfound"] as const;

/** Any string, including control characters and astral-plane code points. */
const anyPathname = fc.oneof(
  fc.string(),
  fc.string({ unit: "binary" }),
  fc.string({ unit: "grapheme" }),
  fc.webPath(),
);

/** A single path segment: non-empty and slash-free, so joins stay unambiguous. */
const segment = fc.string({ minLength: 1, maxLength: 12 }).filter((s) => !s.includes("/"));

/** The three pathnames the spec pins to a non-notfound route. */
const KNOWN = new Map<string, (typeof KINDS)[number]>([
  ["", "page"],
  ["/api/ghostrails", "ghostrails"],
  ["/api/watch", "watch"],
]);

describe("parseDashboardRoute: total, never throws", () => {
  it("returns a route for every string instead of throwing", () => {
    fc.assert(
      fc.property(anyPathname, (pathname) => {
        expect(() => parseDashboardRoute(pathname)).not.toThrow();
      }),
      { numRuns: 500 },
    );
  });

  it("always returns one of the four kinds and nothing else", () => {
    fc.assert(
      fc.property(anyPathname, (pathname) => {
        const route = parseDashboardRoute(pathname);
        expect(route).toBeTypeOf("object");
        expect(route).not.toBeNull();
        expect(KINDS).toContain(route.kind);
        expect(Object.keys(route as object)).toEqual(["kind"]);
      }),
      { numRuns: 500 },
    );
  });
});

describe("parseDashboardRoute: pure and deterministic", () => {
  it("returns the same route every time for the same pathname", () => {
    fc.assert(
      fc.property(anyPathname, (pathname) => {
        const first = parseDashboardRoute(pathname);
        const second = parseDashboardRoute(pathname);
        expect(second).toEqual(first);
      }),
      { numRuns: 500 },
    );
  });
});

describe("parseDashboardRoute: leading and repeated slashes are ignored", () => {
  it("gives the same route however many slashes separate the segments", () => {
    fc.assert(
      fc.property(
        fc.array(segment, { minLength: 1, maxLength: 4 }),
        fc.array(fc.integer({ min: 1, max: 4 }), {
          minLength: 5,
          maxLength: 5,
        }),
        (segments, slashCounts) => {
          const canonical = `/${segments.join("/")}`;
          const noisy = segments.map((s, i) => "/".repeat(slashCounts[i] ?? 1) + s).join("");
          expect(parseDashboardRoute(noisy)).toEqual(parseDashboardRoute(canonical));
        },
      ),
      { numRuns: 300 },
    );
  });

  it("resolves the named routes through any amount of slash noise", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("api/watch", "api/ghostrails"),
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 1, max: 6 }),
        (route, lead, middle) => {
          const [head, tail] = route.split("/");
          const pathname = `${"/".repeat(lead)}${head}${"/".repeat(middle)}${tail}`;
          const expected = route === "api/watch" ? "watch" : "ghostrails";
          expect(parseDashboardRoute(pathname)).toEqual({ kind: expected });
        },
      ),
      { numRuns: 200 },
    );
  });

  it("treats a run of nothing but slashes as the page", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 20 }), (count) => {
        expect(parseDashboardRoute("/".repeat(count))).toEqual({ kind: "page" });
      }),
      { numRuns: 21 },
    );
  });
});

describe("parseDashboardRoute: anything else is notfound", () => {
  it("returns notfound for every path that is not one of the three", () => {
    fc.assert(
      fc.property(fc.array(segment, { minLength: 1, maxLength: 4 }), (segments) => {
        const canonical = `/${segments.join("/")}`;
        fc.pre(!KNOWN.has(canonical));
        expect(parseDashboardRoute(canonical)).toEqual({ kind: "notfound" });
      }),
      { numRuns: 500 },
    );
  });

  it("returns notfound for anything appended under a matched route", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("/api/watch", "/api/ghostrails"),
        fc.array(segment, { minLength: 1, maxLength: 3 }),
        (prefix, extra) => {
          const deeper = `${prefix}/${extra.join("/")}`;
          expect(parseDashboardRoute(deeper)).toEqual({ kind: "notfound" });
        },
      ),
      { numRuns: 300 },
    );
  });

  it("only ever answers page, ghostrails or watch for the three named forms", () => {
    fc.assert(
      fc.property(anyPathname, (pathname) => {
        const route = parseDashboardRoute(pathname);
        if (route.kind === "notfound") return;
        // A non-notfound answer must come from a pathname that is one of the
        // three once its slashes are collapsed, since slashes are the only
        // normalization the spec allows.
        const collapsed = `/${pathname.split("/").filter(Boolean).join("/")}`;
        const expected = KNOWN.get(collapsed === "/" ? "" : collapsed);
        expect(expected).toBe(route.kind);
      }),
      { numRuns: 500 },
    );
  });
});
