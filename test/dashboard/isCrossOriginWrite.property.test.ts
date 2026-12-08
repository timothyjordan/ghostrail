import type { IncomingHttpHeaders } from "node:http";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { isCrossOriginWrite } from "../../src/dashboard/routes.js";

/**
 * Property tests derived from the `isCrossOriginWrite` section of the dashboard
 * spec (TJ-1547), not from the implementation.
 *
 * Spec rules under test:
 *   - reject when `Sec-Fetch-Site` is present and is not `same-origin`
 *   - reject when `Content-Type` is application/x-www-form-urlencoded,
 *     multipart/form-data, or text/plain
 *   - allow when neither signal is present
 *   - header *name* lookups are case-insensitive
 *
 * The function guards a mutating route, so the invariants that matter most are
 * the ones that say "always rejected". A counterexample to one of those is a
 * CSRF hole, not a style nit.
 */

const h = (o: Record<string, string | string[] | undefined>): IncomingHttpHeaders =>
  o as IncomingHttpHeaders;

const FORM_TYPES = [
  "application/x-www-form-urlencoded",
  "multipart/form-data",
  "text/plain",
] as const;

/** Randomly re-case a header name, since the spec requires name-insensitivity. */
const recased = (name: string) =>
  fc.array(fc.boolean(), { minLength: name.length, maxLength: name.length }).map((flags) =>
    name
      .split("")
      .map((ch, i) => (flags[i] ? ch.toUpperCase() : ch.toLowerCase()))
      .join(""),
  );

const secFetchSiteName = recased("sec-fetch-site");
const contentTypeName = recased("content-type");

/** A form content type, bare or wearing a realistic parameter. */
const formContentType = fc
  .tuple(
    fc.constantFrom(...FORM_TYPES),
    fc.constantFrom(
      "",
      "; charset=utf-8",
      "; charset=UTF-8",
      ";charset=utf-8",
      "; boundary=xyz",
      "; boundary=----WebKitFormBoundaryAbC123",
    ),
  )
  .map(([type, params]) => `${type}${params}`);

/**
 * Any Sec-Fetch-Site value that is not `same-origin`.
 *
 * Deliberately excluded from the generator:
 *   - the empty string, whose "present but empty" status the spec leaves open
 *     (covered as a single documented case in the adversarial file)
 *   - anything that trims/lowercases to `same-origin`, since value casing and
 *     whitespace normalisation are not addressed by the spec
 */
const nonSameOriginSite = fc
  .oneof(
    fc.constantFrom("same-site", "cross-site", "none", "unexpected-value", "SAME-SITE"),
    fc.string(),
  )
  .filter((v) => v.length > 0 && v.trim().toLowerCase() !== "same-origin");

/** Header names that are none of the checked signals, under any casing. */
const unrelatedHeaderName = fc
  .oneof(
    fc.constantFrom(
      "accept",
      "accept-encoding",
      "user-agent",
      "content-length",
      "cookie",
      "referer",
      "sec-fetch-mode",
      "sec-fetch-dest",
      "x-sec-fetch-site",
      "x-content-type",
      "connection",
    ),
    fc.string({ minLength: 1 }),
  )
  .filter((name) => {
    const lower = name.toLowerCase();
    return (
      lower !== "sec-fetch-site" &&
      lower !== "content-type" &&
      lower !== "origin" &&
      lower !== "host"
    );
  });

const unrelatedHeaders = fc.dictionary(unrelatedHeaderName, fc.string(), { maxKeys: 6 });

/** Anything at all that could show up in a headers object. */
const arbitraryHeaders = fc.dictionary(
  fc.oneof(
    fc.constantFrom(
      "sec-fetch-site",
      "Sec-Fetch-Site",
      "content-type",
      "Content-Type",
      "origin",
      "Origin",
      "host",
      "Host",
    ),
    fc.string(),
  ),
  fc.oneof(
    fc.string(),
    fc.constantFrom(
      ...FORM_TYPES,
      "application/json",
      "same-origin",
      "cross-site",
      "none",
      "http://127.0.0.1:5051",
      "http://untrusted.example",
      "127.0.0.1:5051",
      "null",
    ),
    fc.array(fc.string(), { maxLength: 3 }),
    fc.constant(undefined),
  ),
  { maxKeys: 8 },
);

describe("isCrossOriginWrite: totality", () => {
  it("never throws, whatever the headers object holds", () => {
    fc.assert(
      fc.property(arbitraryHeaders, (headers) => {
        expect(() => isCrossOriginWrite(h(headers))).not.toThrow();
      }),
      { numRuns: 300 },
    );
  });

  it("always returns a boolean", () => {
    fc.assert(
      fc.property(arbitraryHeaders, (headers) => {
        expect(typeof isCrossOriginWrite(h(headers))).toBe("boolean");
      }),
      { numRuns: 300 },
    );
  });

  it("is deterministic: the same headers always give the same answer", () => {
    fc.assert(
      fc.property(arbitraryHeaders, (headers) => {
        const first = isCrossOriginWrite(h(headers));
        expect(isCrossOriginWrite(h(headers))).toBe(first);
        expect(isCrossOriginWrite(h({ ...headers }))).toBe(first);
      }),
      { numRuns: 300 },
    );
  });

  it("does not mutate the headers object", () => {
    fc.assert(
      fc.property(arbitraryHeaders, (headers) => {
        const before = JSON.stringify(headers);
        isCrossOriginWrite(h(headers));
        expect(JSON.stringify(headers)).toBe(before);
      }),
    );
  });
});

describe("isCrossOriginWrite: a form content type is always rejected", () => {
  it("rejects any of the three form types, under any header-name casing, with any parameters", () => {
    fc.assert(
      fc.property(contentTypeName, formContentType, (name, value) => {
        expect(isCrossOriginWrite(h({ [name]: value }))).toBe(true);
      }),
      { numRuns: 300 },
    );
  });

  it("rejects a form type no matter what else the request carries", () => {
    // Includes the case where Sec-Fetch-Site claims same-origin: the spec's two
    // conditions are independent, joined by "either".
    fc.assert(
      fc.property(
        contentTypeName,
        formContentType,
        fc.option(fc.constantFrom("same-origin", "same-site", "cross-site", "none"), {
          nil: undefined,
        }),
        unrelatedHeaders,
        (name, value, site, noise) => {
          const headers: Record<string, string | undefined> = { ...noise, [name]: value };
          if (site !== undefined) headers["sec-fetch-site"] = site;
          expect(isCrossOriginWrite(h(headers))).toBe(true);
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("isCrossOriginWrite: a non-same-origin Sec-Fetch-Site is always rejected", () => {
  it("rejects any Sec-Fetch-Site value other than same-origin, under any header-name casing", () => {
    fc.assert(
      fc.property(secFetchSiteName, nonSameOriginSite, (name, value) => {
        expect(isCrossOriginWrite(h({ [name]: value }))).toBe(true);
      }),
      { numRuns: 300 },
    );
  });

  it("rejects it no matter what else the request carries", () => {
    fc.assert(
      fc.property(
        secFetchSiteName,
        nonSameOriginSite,
        fc.constantFrom("application/json", "application/json; charset=utf-8", "text/html", ""),
        unrelatedHeaders,
        (name, value, contentType, noise) => {
          expect(
            isCrossOriginWrite(h({ ...noise, "content-type": contentType, [name]: value })),
          ).toBe(true);
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("isCrossOriginWrite: the deliberate allowance", () => {
  it("always allows an empty headers object", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 20 }), (times) => {
        for (let i = 0; i < times; i += 1) {
          expect(isCrossOriginWrite(h({}))).toBe(false);
        }
      }),
    );
  });

  it("allows any request carrying neither signal", () => {
    fc.assert(
      fc.property(unrelatedHeaders, (headers) => {
        expect(isCrossOriginWrite(h(headers))).toBe(false);
      }),
      { numRuns: 300 },
    );
  });

  it("allows same-origin paired with any non-form content type", () => {
    fc.assert(
      fc.property(
        secFetchSiteName,
        contentTypeName,
        fc.constantFrom(
          "application/json",
          "application/json; charset=utf-8",
          "APPLICATION/JSON",
          "text/json",
          "application/vnd.ghostrail+json",
          "",
        ),
        unrelatedHeaders,
        (siteName, typeName, contentType, noise) => {
          expect(
            isCrossOriginWrite(h({ ...noise, [siteName]: "same-origin", [typeName]: contentType })),
          ).toBe(false);
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("isCrossOriginWrite: unrelated headers are inert", () => {
  it("adding unrelated headers never changes the answer", () => {
    fc.assert(
      fc.property(
        fc.option(fc.constantFrom("same-origin", "same-site", "cross-site", "none"), {
          nil: undefined,
        }),
        fc.option(fc.constantFrom(...FORM_TYPES, "application/json", "text/html"), {
          nil: undefined,
        }),
        unrelatedHeaders,
        (site, contentType, noise) => {
          const base: Record<string, string> = {};
          if (site !== undefined) base["sec-fetch-site"] = site;
          if (contentType !== undefined) base["content-type"] = contentType;

          expect(isCrossOriginWrite(h({ ...base, ...noise }))).toBe(isCrossOriginWrite(h(base)));
          expect(isCrossOriginWrite(h({ ...noise, ...base }))).toBe(isCrossOriginWrite(h(base)));
        },
      ),
      { numRuns: 300 },
    );
  });

  it("the answer depends only on the two named signals", () => {
    // Two requests that agree on Sec-Fetch-Site and Content-Type must agree on
    // the verdict, however different the rest of their headers are.
    fc.assert(
      fc.property(
        fc.option(fc.constantFrom("same-origin", "same-site", "cross-site", "none"), {
          nil: undefined,
        }),
        fc.option(fc.constantFrom(...FORM_TYPES, "application/json"), { nil: undefined }),
        unrelatedHeaders,
        unrelatedHeaders,
        (site, contentType, noiseA, noiseB) => {
          const base: Record<string, string> = {};
          if (site !== undefined) base["sec-fetch-site"] = site;
          if (contentType !== undefined) base["content-type"] = contentType;

          expect(isCrossOriginWrite(h({ ...noiseA, ...base }))).toBe(
            isCrossOriginWrite(h({ ...noiseB, ...base })),
          );
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("isCrossOriginWrite: header-name case-insensitivity", () => {
  it("any casing of a signal's name gives the same verdict as the lowercase one", () => {
    fc.assert(
      fc.property(
        secFetchSiteName,
        contentTypeName,
        fc.constantFrom("same-origin", "cross-site", "same-site", "none"),
        fc.constantFrom(...FORM_TYPES, "application/json", "text/html"),
        (siteName, typeName, site, contentType) => {
          const canonical = isCrossOriginWrite(
            h({ "sec-fetch-site": site, "content-type": contentType }),
          );
          expect(isCrossOriginWrite(h({ [siteName]: site, [typeName]: contentType }))).toBe(
            canonical,
          );
        },
      ),
      { numRuns: 300 },
    );
  });
});
