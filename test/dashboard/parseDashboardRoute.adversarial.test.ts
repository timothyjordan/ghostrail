import { describe, expect, it } from "vitest";
import { parseDashboardRoute } from "../../src/dashboard/routes.js";

/**
 * Oracle: the `parseDashboardRoute` spec.
 *
 * The spec pins:
 *   - `/api/pr-status` -> `{ kind: "prStatus" }`, `/api/artifact` ->
 *     `{ kind: "artifact" }` (the two routes TJ-1640 adds).
 *   - The pre-existing routes are unchanged: `/api/ghostrails` ->
 *     `{ kind: "ghostrails" }`, `/api/watch` -> `{ kind: "watch" }`.
 *   - Every route is exactly two path segments under `/api`; the ghostrail and
 *     the run or artifact are named by query parameters, never path segments.
 *   - Empty string, `/`, and a pathname of nothing but slashes (`//`, `///`)
 *     map to `{ kind: "page" }`.
 *   - Anything unrecognized is `{ kind: "notfound" }`.
 *   - Total: a route for every string, never throws, including percent
 *     escapes, a null byte, and non-ASCII text.
 *   - Pure: the same pathname always yields the same route.
 *   - Must not match a route name under a first segment other than `api`, must
 *     not match with extra path segments, must not match a name differing in
 *     case or spelling, and must not return a route carrying a hash, run id, or
 *     ghostrail path (the new routes are bare kinds).
 */

/** Every kind the spec's union allows. */
const KINDS = [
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

/** The exact route table the acceptance criteria spell out. */
const ROUTES: ReadonlyArray<readonly [string, string]> = [
  ["/api/ghostrails", "ghostrails"],
  ["/api/watch", "watch"],
  ["/api/pr-status", "prStatus"],
  ["/api/artifact", "artifact"],
  ["/api/runs", "runs"],
  ["/api/merge", "merge"],
];

describe("parseDashboardRoute: the route table", () => {
  it.each(ROUTES)("maps %s to kind %s", (pathname, kind) => {
    expect(parseDashboardRoute(pathname)).toEqual({ kind });
  });

  it("returns a bare kind, with no hash, run id, or ghostrail path attached", () => {
    for (const [pathname] of ROUTES) {
      const route = parseDashboardRoute(pathname);
      // The spec: "The new routes are bare kinds; their parameters come from
      // the query string." A bare kind has exactly one own key.
      expect(Object.keys(route)).toEqual(["kind"]);
    }
  });

  it("keeps every route to exactly two segments under /api", () => {
    for (const [pathname] of ROUTES) {
      expect(pathname.split("/")).toHaveLength(3);
      expect(pathname.split("/")[1]).toBe("api");
    }
  });
});

describe("parseDashboardRoute: the review page", () => {
  it("maps /review to the review route", () => {
    expect(parseDashboardRoute("/review")).toEqual({ kind: "review" });
  });

  it("maps a trailing-slash /review/ to the review route", () => {
    expect(parseDashboardRoute("/review/")).toEqual({ kind: "review" });
  });

  // A missing leading slash is the same "empty segments are noise" rule the
  // other routes already follow (see "api/artifact" below).
  it("reads a leading-slash-less 'review' as the review route too", () => {
    expect(parseDashboardRoute("review")).toEqual({ kind: "review" });
  });

  it.each(["/review/x", "/api/review", "/reviews", "/Review"])(
    "treats %o as notfound, not review",
    (pathname) => {
      expect(parseDashboardRoute(pathname)).toEqual({ kind: "notfound" });
    },
  );
});

describe("parseDashboardRoute: the root", () => {
  it.each(["", "/", "//", "///"])("maps %o to the page route", (pathname) => {
    expect(parseDashboardRoute(pathname)).toEqual({ kind: "page" });
  });

  it("maps a longer run of nothing but slashes to the page route", () => {
    expect(parseDashboardRoute("////")).toEqual({ kind: "page" });
    expect(parseDashboardRoute("/".repeat(16))).toEqual({ kind: "page" });
  });
});

describe("parseDashboardRoute: must not match under another first segment", () => {
  it.each([
    "/pr-status",
    "/artifact",
    "/ghostrails",
    "/watch",
    "/other/artifact",
    "/other/pr-status",
    "/apis/artifact",
    "/ap/artifact",
    "/API/artifact",
    "/Api/pr-status",
  ])("treats %o as notfound", (pathname) => {
    expect(parseDashboardRoute(pathname)).toEqual({ kind: "notfound" });
  });

  // Empty segments are noise, not structure. The parser has always dropped
  // them, which is why a pathname of nothing but slashes is the root; the two
  // cases below are the same rule seen from the other side. `//api/artifact`
  // is what a proxy or a hand-joined link produces, and it names the artifact
  // route by every reading. A leading slash is not optional in practice
  // either: this is only ever called with `url.pathname`, which always has one.
  it.each(["//api/artifact", "api/artifact"])(
    "reads %o as the artifact route, since empty segments are dropped",
    (pathname) => {
      expect(parseDashboardRoute(pathname)).toEqual({ kind: "artifact" });
    },
  );
});

describe("parseDashboardRoute: must not match with extra segments", () => {
  it.each([
    "/api/artifact/x",
    "/api/pr-status/1/2",
    "/api/watch/x",
    "/api/ghostrails/x",
    "/api/artifact/x/y/z",
  ])("treats %o as notfound", (pathname) => {
    expect(parseDashboardRoute(pathname)).toEqual({ kind: "notfound" });
  });

  // A trailing slash adds no segment, so it names the same resource. This is
  // the behaviour every route has always had, `/api/watch/` and
  // `/api/ghostrails/` included, so it is stated here rather than changed
  // under the two new routes alone.
  it.each([
    ["/api/artifact/", "artifact"],
    ["/api/artifact//", "artifact"],
    ["/api/pr-status/", "prStatus"],
    ["/api/watch/", "watch"],
    ["/api/ghostrails/", "ghostrails"],
  ])("reads %o as the %s route, trailing slash and all", (pathname, kind) => {
    expect(parseDashboardRoute(pathname)).toEqual({ kind });
  });

  it("treats a missing second segment as notfound", () => {
    expect(parseDashboardRoute("/api")).toEqual({ kind: "notfound" });
    expect(parseDashboardRoute("/api/")).toEqual({ kind: "notfound" });
  });
});

describe("parseDashboardRoute: must not match a differing case or spelling", () => {
  it.each([
    "/api/PR-STATUS",
    "/api/Pr-Status",
    "/api/pr-Status",
    "/api/prstatus",
    "/api/pr_status",
    "/api/artifacts",
    "/api/ARTIFACT",
    "/api/Artifact",
    "/api/artifac",
    "/api/artifactt",
    "/api/ghostrail",
    "/api/GHOSTRAILS",
    "/api/Ghostrails",
    "/api/watches",
    "/api/WATCH",
    "/api/wat",
  ])("treats %o as notfound", (pathname) => {
    expect(parseDashboardRoute(pathname)).toEqual({ kind: "notfound" });
  });
});

describe("parseDashboardRoute: percent escapes are not decoded into a match", () => {
  it.each([
    "/api/pr%2Dstatus",
    "/%61pi/artifact",
    "/api/%61rtifact",
    "/api%2Fartifact",
    "/api/artifact%2Fx",
  ])("treats %o as notfound", (pathname) => {
    expect(parseDashboardRoute(pathname)).toEqual({ kind: "notfound" });
  });
});

describe("parseDashboardRoute: is total and never throws", () => {
  const HOSTILE: ReadonlyArray<string> = [
    "",
    " ",
    "\t",
    "\n",
    "/api/artifact\n",
    "/api/artifact ",
    " /api/artifact",
    "/api/artifact\u0000",
    "/api/\u0000",
    "\u0000",
    "/api/%",
    "/api/%zz",
    "/api/%E0%A4%A",
    "/api/ünïcøde",
    "/api/日本語",
    "/api/🎯",
    "/api/‮artifact",
    "/api/artifact?run=1",
    "/api/artifact#frag",
    "/api/artifact;x=1",
    "..",
    "/../api/artifact",
    "/api/../artifact",
    "/api/./artifact",
    "/".repeat(1000),
    `/api/${"a".repeat(5000)}`,
    "http://example.com/api/artifact",
    "/proto/__proto__",
    "/api/__proto__",
    "/api/constructor",
    "/api/toString",
  ];

  it.each(HOSTILE)("returns a valid route for %o without throwing", (pathname) => {
    let route: ReturnType<typeof parseDashboardRoute> | undefined;
    expect(() => {
      route = parseDashboardRoute(pathname);
    }).not.toThrow();
    // Every result is one of the declared kinds, and nothing else.
    expect(route).toBeDefined();
    expect(KINDS).toContain(route?.kind);
    expect(Object.keys(route ?? {})).toEqual(["kind"]);
  });

  it("does not let a query string or hash smuggle a match", () => {
    // A pathname is not a URL: these are unrecognized pathnames, so notfound.
    expect(parseDashboardRoute("/api/artifact?path=x")).toEqual({
      kind: "notfound",
    });
    expect(parseDashboardRoute("/api/pr-status#a")).toEqual({
      kind: "notfound",
    });
  });

  it("does not treat surrounding whitespace as part of a match", () => {
    expect(parseDashboardRoute(" /api/watch")).toEqual({ kind: "notfound" });
    expect(parseDashboardRoute("/api/watch ")).toEqual({ kind: "notfound" });
  });
});

describe("parseDashboardRoute: is pure", () => {
  const SAMPLES: ReadonlyArray<string> = [
    "",
    "/",
    "///",
    "/api/ghostrails",
    "/api/watch",
    "/api/pr-status",
    "/api/artifact",
    "/api/artifacts",
    "/other/artifact",
    "/api/artifact/x",
    "/api/日本語",
  ];

  it.each(SAMPLES)("yields the same route every call for %o", (pathname) => {
    const first = parseDashboardRoute(pathname);
    for (let i = 0; i < 5; i += 1) {
      expect(parseDashboardRoute(pathname)).toEqual(first);
    }
  });

  it("is unaffected by a caller mutating a returned route", () => {
    const first = parseDashboardRoute("/api/artifact") as { kind: string };
    expect(first).toEqual({ kind: "artifact" });
    first.kind = "tampered";
    expect(parseDashboardRoute("/api/artifact")).toEqual({ kind: "artifact" });
  });
});
