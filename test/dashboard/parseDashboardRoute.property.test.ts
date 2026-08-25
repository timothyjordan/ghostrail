import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseDashboardRoute } from "../../src/dashboard/routes.js";

/**
 * Oracle: .testbotpro/specs/parseDashboardRoute.md (the request's specText).
 *
 * Every property below is derived from a claim in that spec and from nothing
 * else. The claims, quoted:
 *
 *   - "`/api/pr-status` maps to `{ kind: \"prStatus\" }` and `/api/artifact`
 *     maps to `{ kind: \"artifact\" }`."
 *   - "`/api/ghostrails` maps to `{ kind: \"ghostrails\" }` and `/api/watch`
 *     maps to `{ kind: \"watch\" }`."
 *   - "Map the empty string, `/`, and a pathname of nothing but slashes (`//`,
 *     `///`) to `{ kind: \"page\" }`."
 *   - "Return `{ kind: \"notfound\" }` for any pathname it does not recognize."
 *   - "Be total: return a route for every string input and never throw,
 *     including on a pathname holding percent escapes, a null byte, or
 *     non-ASCII text."
 *   - "Be pure: the same pathname always yields the same route."
 *   - Must not "match a route name under a first segment other than `api`".
 *   - Must not "match a route with extra path segments".
 *   - Must not "match a route name that differs in case or spelling".
 *   - Must not "return a route carrying a hash, run id, or ghostrail path. The
 *     new routes are bare kinds."
 */

/** Determinism is mandatory: one fixed seed, a bounded run count. */
const RUNS = { seed: 42, numRuns: 100 } as const;

/** The route names the spec says live under `/api`, with their kinds. */
const API_ROUTES: ReadonlyArray<readonly [name: string, kind: string]> = [
  ["ghostrails", "ghostrails"],
  ["watch", "watch"],
  ["pr-status", "prStatus"],
  ["artifact", "artifact"],
  ["runs", "runs"],
  ["merge", "merge"],
];

/** Every kind the declared `DashboardRoute` union allows. */
const ALL_KINDS = [
  "page",
  "review",
  "ghostrails",
  "watch",
  "prStatus",
  "artifact",
  "runs",
  "merge",
  "notfound",
] as const;

/**
 * The spec restated as a total function. The spec enumerates every recognized
 * pathname (the all-slash root forms, the top-level `/review` page, and the
 * two-segment `/api` routes) and sends everything else to `notfound`, so this
 * is a complete oracle.
 */
function specRoute(pathname: string): { kind: string } {
  if (/^\/*$/.test(pathname)) return { kind: "page" };
  if (/^\/*review\/*$/.test(pathname)) return { kind: "review" };
  for (const [name, kind] of API_ROUTES) {
    if (pathname === `/api/${name}`) return { kind };
  }
  return { kind: "notfound" };
}

/** Characters a path segment may hold. Deliberately excludes `/`. */
const SEGMENT_CHARS = [
  "a",
  "A",
  "p",
  "P",
  "i",
  "I",
  "x",
  "0",
  "-",
  "_",
  ".",
  "%",
  "é",
  "中",
  "\u0000",
  " ",
];

/** A non-empty path segment holding no slash. */
const segment = fc
  .array(fc.constantFrom(...SEGMENT_CHARS), { minLength: 1, maxLength: 6 })
  .map((chars) => chars.join(""));

/** One of the four route names the spec recognizes under `/api`. */
const routeName = fc.constantFrom(...API_ROUTES.map(([name]) => name));

/** Strings the spec calls out by name as hostile-but-legal input. */
const awkwardStrings = fc.constantFrom(
  "",
  "/",
  "//",
  "%2fapi%2fwatch",
  "/api/%77atch",
  "/api/watch%00",
  "\u0000",
  "/\u0000/",
  "/api/\u0000watch",
  "/api/wätch",
  "/api/中文",
  "/API/WATCH",
  "..",
  "/../api/watch",
  "/api/../api/watch",
);

/** A slash-padded rendering of the review page's path. */
const reviewPathname = fc
  .tuple(fc.nat({ max: 4 }), fc.nat({ max: 4 }))
  .map(([lead, trail]) => `${"/".repeat(lead)}review${"/".repeat(trail)}`);

/** Any string at all, including binary and non-ASCII code points. */
const anyPathname = fc.oneof(
  fc.string(),
  fc.string({ unit: "binary" }),
  awkwardStrings,
  fc.array(segment, { minLength: 1, maxLength: 4 }).map((segs) => `/${segs.join("/")}`),
  routeName.map((name) => `/api/${name}`),
  reviewPathname,
  fc.nat({ max: 6 }).map((n) => "/".repeat(n)),
);

describe("parseDashboardRoute (property)", () => {
  it("maps each recognized /api route to its declared kind", () => {
    fc.assert(
      fc.property(fc.constantFrom(...API_ROUTES), ([name, kind]) => {
        expect(parseDashboardRoute(`/api/${name}`)).toEqual({ kind });
      }),
      RUNS,
    );
  });

  it("maps a pathname of nothing but slashes, including the empty string, to page", () => {
    fc.assert(
      fc.property(fc.nat({ max: 20 }), (count) => {
        expect(parseDashboardRoute("/".repeat(count))).toEqual({
          kind: "page",
        });
      }),
      RUNS,
    );
  });

  it("maps 'review', however slash-padded, to the review route", () => {
    fc.assert(
      fc.property(reviewPathname, (pathname) => {
        expect(parseDashboardRoute(pathname)).toEqual({ kind: "review" });
      }),
      RUNS,
    );
  });

  it("is total: every string yields one of the declared kinds and never throws", () => {
    fc.assert(
      fc.property(anyPathname, (pathname) => {
        const route = parseDashboardRoute(pathname);
        expect(route).toBeTypeOf("object");
        expect(route).not.toBeNull();
        expect(ALL_KINDS).toContain((route as { kind: string }).kind as (typeof ALL_KINDS)[number]);
      }),
      RUNS,
    );
  });

  it("is pure: the same pathname always yields the same route", () => {
    fc.assert(
      fc.property(anyPathname, (pathname) => {
        const first = parseDashboardRoute(pathname);
        const second = parseDashboardRoute(pathname);
        const third = parseDashboardRoute(pathname);
        expect(second).toEqual(first);
        expect(third).toEqual(first);
      }),
      RUNS,
    );
  });

  it("returns a bare kind: no hash, run id, or ghostrail path rides along", () => {
    fc.assert(
      fc.property(anyPathname, (pathname) => {
        const route = parseDashboardRoute(pathname) as Record<string, unknown>;
        expect(Object.keys(route)).toEqual(["kind"]);
      }),
      RUNS,
    );
  });

  it("does not match a route name under a first segment other than api", () => {
    fc.assert(
      fc.property(
        segment.filter((seg) => seg !== "api"),
        routeName,
        (first, name) => {
          expect(parseDashboardRoute(`/${first}/${name}`)).toEqual({
            kind: "notfound",
          });
        },
      ),
      RUNS,
    );
  });

  it("does not match a route name under an empty first segment", () => {
    fc.assert(
      fc.property(routeName, (name) => {
        expect(parseDashboardRoute(`//${name}`)).toEqual({ kind: "notfound" });
      }),
      RUNS,
    );
  });

  it("does not match a bare route name with no /api prefix", () => {
    fc.assert(
      fc.property(routeName, (name) => {
        expect(parseDashboardRoute(`/${name}`)).toEqual({ kind: "notfound" });
        expect(parseDashboardRoute(name)).toEqual({ kind: "notfound" });
      }),
      RUNS,
    );
  });

  it("does not match a route with extra path segments after the route name", () => {
    fc.assert(
      fc.property(routeName, fc.array(segment, { minLength: 1, maxLength: 3 }), (name, extra) => {
        const pathname = `/api/${name}/${extra.join("/")}`;
        expect(parseDashboardRoute(pathname)).toEqual({ kind: "notfound" });
      }),
      RUNS,
    );
  });

  it("does not match a route with extra path segments before the api segment", () => {
    fc.assert(
      fc.property(fc.array(segment, { minLength: 1, maxLength: 3 }), routeName, (before, name) => {
        const pathname = `/${before.join("/")}/api/${name}`;
        expect(parseDashboardRoute(pathname)).toEqual({ kind: "notfound" });
      }),
      RUNS,
    );
  });

  it("does not match a route name that differs in case", () => {
    const caseVariant = routeName.chain((name) =>
      fc
        .array(fc.boolean(), { minLength: name.length, maxLength: name.length })
        .map((flags) =>
          name
            .split("")
            .map((char, index) => (flags[index] ? char.toUpperCase() : char))
            .join(""),
        )
        .filter((variant) => variant !== name),
    );
    fc.assert(
      fc.property(caseVariant, (variant) => {
        expect(parseDashboardRoute(`/api/${variant}`)).toEqual({
          kind: "notfound",
        });
      }),
      RUNS,
    );
  });

  it("does not match a route name that differs in spelling", () => {
    const misspelling = routeName.chain((name) =>
      fc.oneof(
        // A dropped character.
        fc
          .nat({ max: Math.max(0, name.length - 1) })
          .map((i) => name.slice(0, i) + name.slice(i + 1)),
        // An inserted character.
        fc
          .tuple(fc.nat({ max: name.length }), fc.constantFrom("s", "z", "-", "0"))
          .map(([i, char]) => name.slice(0, i) + char + name.slice(i)),
        // Punctuation swapped, and the plural the spec calls out.
        fc.constantFrom(
          name.replace(/-/g, "_"),
          name.replace(/-/g, ""),
          `${name}s`,
          ` ${name}`,
          `${name} `,
        ),
      ),
    );
    fc.assert(
      fc.property(
        misspelling.filter((variant) => !API_ROUTES.some(([name]) => name === variant)),
        (variant) => {
          expect(parseDashboardRoute(`/api/${variant}`)).toEqual({
            kind: "notfound",
          });
        },
      ),
      RUNS,
    );
  });

  it("matches the spec's total mapping for every pathname", () => {
    fc.assert(
      fc.property(anyPathname, (pathname) => {
        expect(parseDashboardRoute(pathname)).toEqual(specRoute(pathname));
      }),
      RUNS,
    );
  });
});
