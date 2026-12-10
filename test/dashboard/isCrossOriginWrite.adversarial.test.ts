import type { IncomingHttpHeaders } from "node:http";
import { describe, expect, it } from "vitest";

import { isCrossOriginWrite } from "../../src/dashboard/routes.js";

/**
 * Oracle: the `isCrossOriginWrite` section of the dashboard spec (TJ-1547)
 * and the security audit remediation spec (TJ-2163, Wave 5).
 *
 * The spec states three independent rejection conditions and one deliberate
 * allowance:
 *
 *   1. `Sec-Fetch-Site` is present and is not `same-origin`  -> reject
 *   2. `Origin` is present and `Host` is missing/empty, or
 *      any `Origin` fails URL parsing or its host != `Host`  -> reject
 *   3. `Content-Type` is one of the three form types         -> reject
 *        application/x-www-form-urlencoded
 *        multipart/form-data
 *        text/plain
 *   4. none of the above signals present (e.g. curl JSON)    -> ALLOW
 *
 * Header *name* lookups are explicitly required to be case-insensitive.
 *
 * This guards mutating routes with no token in front of them by default, so a
 * false negative (returning false for a cross-origin write) means any page
 * the operator visits can trigger mutating actions.
 */

const h = (o: Record<string, string | string[] | undefined>): IncomingHttpHeaders =>
  o as IncomingHttpHeaders;

/** The three content types the spec names as form types. */
const FORM_TYPES = [
  "application/x-www-form-urlencoded",
  "multipart/form-data",
  "text/plain",
] as const;

/** Values a browser can put in Sec-Fetch-Site, per the spec's framing. */
const NON_SAME_ORIGIN_SITE_VALUES = ["same-site", "cross-site", "none"] as const;

describe("isCrossOriginWrite: contract shape", () => {
  it("returns a boolean, not a truthy/falsy stand-in", () => {
    expect(typeof isCrossOriginWrite(h({}))).toBe("boolean");
    expect(typeof isCrossOriginWrite(h({ "sec-fetch-site": "cross-site" }))).toBe("boolean");
    expect(typeof isCrossOriginWrite(h({ "content-type": "text/plain" }))).toBe("boolean");
  });
});

describe("isCrossOriginWrite: the deliberate allowance (neither signal)", () => {
  it("allows an empty headers object", () => {
    // Spec: "A request with neither header ... is allowed."
    expect(isCrossOriginWrite(h({}))).toBe(false);
  });

  it("allows headers made up entirely of unrelated keys", () => {
    expect(
      isCrossOriginWrite(
        h({
          host: "127.0.0.1:5051",
          "user-agent": "curl/8.5.0",
          accept: "*/*",
          "content-length": "42",
          connection: "keep-alive",
        }),
      ),
    ).toBe(false);
  });

  it("allows the canonical curl-with-JSON request the spec calls out by name", () => {
    expect(
      isCrossOriginWrite(
        h({
          host: "127.0.0.1:5051",
          "user-agent": "curl/8.5.0",
          "content-type": "application/json",
          "content-length": "37",
        }),
      ),
    ).toBe(false);
  });

  it("allows a Referer header on its own", () => {
    expect(isCrossOriginWrite(h({ referer: "https://evil.example/form.html" }))).toBe(false);
  });
});

describe("isCrossOriginWrite: Origin header validation (TJ-2163)", () => {
  it("rejects an Origin header when Host is missing", () => {
    expect(isCrossOriginWrite(h({ origin: "http://untrusted.example" }))).toBe(true);
  });

  it("rejects an Origin header when Host is empty or whitespace", () => {
    expect(isCrossOriginWrite(h({ origin: "http://127.0.0.1:5051", host: "" }))).toBe(true);
    expect(isCrossOriginWrite(h({ origin: "http://127.0.0.1:5051", host: "   " }))).toBe(true);
  });

  it("rejects an Origin whose host does not match Host", () => {
    expect(
      isCrossOriginWrite(h({ origin: "http://untrusted.example", host: "127.0.0.1:5051" })),
    ).toBe(true);
  });

  it("rejects a null or unparseable Origin", () => {
    expect(isCrossOriginWrite(h({ origin: "null", host: "127.0.0.1:5051" }))).toBe(true);
    expect(isCrossOriginWrite(h({ origin: "not-a-url", host: "127.0.0.1:5051" }))).toBe(true);
    expect(isCrossOriginWrite(h({ origin: "", host: "127.0.0.1:5051" }))).toBe(true);
  });

  it("allows an Origin whose host matches Host", () => {
    expect(isCrossOriginWrite(h({ origin: "http://127.0.0.1:5051", host: "127.0.0.1:5051" }))).toBe(
      false,
    );
  });

  it("matches Origin and Host case-insensitively on header names and host values", () => {
    expect(isCrossOriginWrite(h({ Origin: "http://LOCALHOST:5051", Host: "localhost:5051" }))).toBe(
      false,
    );
    expect(
      isCrossOriginWrite(h({ ORIGIN: "http://untrusted.example", HOST: "localhost:5051" })),
    ).toBe(true);
  });

  it("rejects repeated Origin headers when any value mismatches Host", () => {
    expect(
      isCrossOriginWrite(
        h({
          origin: ["http://127.0.0.1:5051", "http://untrusted.example"],
          host: "127.0.0.1:5051",
        }),
      ),
    ).toBe(true);
  });
});

describe("isCrossOriginWrite: Sec-Fetch-Site", () => {
  it("allows same-origin", () => {
    expect(isCrossOriginWrite(h({ "sec-fetch-site": "same-origin" }))).toBe(false);
  });

  for (const value of NON_SAME_ORIGIN_SITE_VALUES) {
    it(`rejects ${value}`, () => {
      // Spec: present and not same-origin -> rejected. `none` is included:
      // the spec draws the line at same-origin, with no exception carved out.
      expect(isCrossOriginWrite(h({ "sec-fetch-site": value }))).toBe(true);
    });
  }

  it("rejects an unexpected value the spec never enumerates", () => {
    // The rule is a whitelist of one, not a blacklist of three.
    expect(isCrossOriginWrite(h({ "sec-fetch-site": "not-a-real-value" }))).toBe(true);
  });

  it("rejects a value that merely contains same-origin as a substring", () => {
    expect(isCrossOriginWrite(h({ "sec-fetch-site": "same-origin-ish" }))).toBe(true);
    expect(isCrossOriginWrite(h({ "sec-fetch-site": "xsame-origin" }))).toBe(true);
  });

  it("rejects an empty Sec-Fetch-Site value: present, and not same-origin", () => {
    // Literal reading of the spec's "is present and is not `same-origin`".
    // An implementation that tests the value for truthiness rather than for
    // presence lets this through.
    expect(isCrossOriginWrite(h({ "sec-fetch-site": "" }))).toBe(true);
  });

  it("treats an absent Sec-Fetch-Site as no signal at all, not as a rejection", () => {
    expect(isCrossOriginWrite(h({ "content-type": "application/json" }))).toBe(false);
  });

  it("treats an explicitly undefined Sec-Fetch-Site as absent", () => {
    // IncomingHttpHeaders values are `string | string[] | undefined`, so an
    // explicit undefined is a well-typed way to spell "not present".
    expect(isCrossOriginWrite(h({ "sec-fetch-site": undefined }))).toBe(false);
  });
});

describe("isCrossOriginWrite: form content types", () => {
  for (const type of FORM_TYPES) {
    it(`rejects a bare ${type}`, () => {
      expect(isCrossOriginWrite(h({ "content-type": type }))).toBe(true);
    });
  }

  it("rejects multipart/form-data carrying its boundary parameter", () => {
    // Every real multipart form body carries a boundary. A guard that only
    // matches the bare string is a guard that never fires in practice.
    expect(isCrossOriginWrite(h({ "content-type": "multipart/form-data; boundary=xyz" }))).toBe(
      true,
    );
    expect(
      isCrossOriginWrite(
        h({ "content-type": "multipart/form-data; boundary=----WebKitFormBoundaryAbC123" }),
      ),
    ).toBe(true);
  });

  it("rejects text/plain carrying a charset parameter", () => {
    expect(isCrossOriginWrite(h({ "content-type": "text/plain; charset=utf-8" }))).toBe(true);
  });

  it("rejects application/x-www-form-urlencoded carrying a charset parameter", () => {
    expect(
      isCrossOriginWrite(h({ "content-type": "application/x-www-form-urlencoded; charset=UTF-8" })),
    ).toBe(true);
  });

  it("rejects a form type whose parameter is separated without a space", () => {
    expect(isCrossOriginWrite(h({ "content-type": "text/plain;charset=utf-8" }))).toBe(true);
    expect(isCrossOriginWrite(h({ "content-type": "multipart/form-data;boundary=xyz" }))).toBe(
      true,
    );
  });

  it("rejects a form type with trailing whitespace or padding around the value", () => {
    // HTTP field values are matched after optional-whitespace trimming; a form
    // type that survives by wearing a space is a bypass.
    expect(isCrossOriginWrite(h({ "content-type": " text/plain " }))).toBe(true);
    expect(isCrossOriginWrite(h({ "content-type": "text/plain " }))).toBe(true);
    expect(isCrossOriginWrite(h({ "content-type": " multipart/form-data; boundary=xyz" }))).toBe(
      true,
    );
  });

  it("rejects a form type spelled in upper or mixed case", () => {
    // Media types are case-insensitive in HTTP, so TEXT/PLAIN *is* text/plain.
    // If this fails, the casing is a one-line bypass of the whole guard.
    expect(isCrossOriginWrite(h({ "content-type": "TEXT/PLAIN" }))).toBe(true);
    expect(isCrossOriginWrite(h({ "content-type": "Text/Plain; charset=utf-8" }))).toBe(true);
    expect(isCrossOriginWrite(h({ "content-type": "MULTIPART/FORM-DATA; boundary=xyz" }))).toBe(
      true,
    );
    expect(isCrossOriginWrite(h({ "content-type": "Application/X-WWW-Form-Urlencoded" }))).toBe(
      true,
    );
  });
});

describe("isCrossOriginWrite: non-form content types", () => {
  it("allows application/json", () => {
    expect(isCrossOriginWrite(h({ "content-type": "application/json" }))).toBe(false);
  });

  it("allows application/json with a charset parameter", () => {
    expect(isCrossOriginWrite(h({ "content-type": "application/json; charset=utf-8" }))).toBe(
      false,
    );
  });

  it("allows APPLICATION/JSON: still not one of the three form types", () => {
    expect(isCrossOriginWrite(h({ "content-type": "APPLICATION/JSON" }))).toBe(false);
  });

  it("allows text/json", () => {
    // Adjacent to text/plain in name only; the spec names exactly three types.
    expect(isCrossOriginWrite(h({ "content-type": "text/json" }))).toBe(false);
  });

  it("allows an empty Content-Type value", () => {
    // Empty is not one of the three named form types, and Content-Type is not
    // a presence-based signal the way Sec-Fetch-Site is.
    expect(isCrossOriginWrite(h({ "content-type": "" }))).toBe(false);
  });

  it("allows a made-up content type", () => {
    expect(
      isCrossOriginWrite(h({ "content-type": "application/vnd.ghostrail.made-up+json" })),
    ).toBe(false);
  });

  it("allows content types that only look like form types", () => {
    expect(isCrossOriginWrite(h({ "content-type": "text/plain-ish" }))).toBe(false);
    expect(isCrossOriginWrite(h({ "content-type": "application/x-www-form-urlencoded-v2" }))).toBe(
      false,
    );
    expect(isCrossOriginWrite(h({ "content-type": "multipart/mixed; boundary=xyz" }))).toBe(false);
    expect(isCrossOriginWrite(h({ "content-type": "application/text/plain" }))).toBe(false);
  });

  it("allows a non-form type that merely mentions a form type in a parameter", () => {
    // The media type is what decides, not the parameters trailing it.
    expect(isCrossOriginWrite(h({ "content-type": 'application/json; note="text/plain"' }))).toBe(
      false,
    );
  });

  it("allows text/html and other browser-navigation types", () => {
    expect(isCrossOriginWrite(h({ "content-type": "text/html" }))).toBe(false);
    expect(isCrossOriginWrite(h({ "content-type": "application/octet-stream" }))).toBe(false);
  });
});

describe("isCrossOriginWrite: header name casing", () => {
  const SITE_NAME_CASINGS = [
    "Sec-Fetch-Site",
    "sec-fetch-site",
    "SEC-FETCH-SITE",
    "sec-Fetch-site",
  ];
  const TYPE_NAME_CASINGS = ["Content-Type", "content-type", "CONTENT-TYPE", "cOnTeNt-TyPe"];

  for (const name of SITE_NAME_CASINGS) {
    it(`rejects cross-site under header name "${name}"`, () => {
      expect(isCrossOriginWrite(h({ [name]: "cross-site" }))).toBe(true);
    });

    it(`allows same-origin under header name "${name}"`, () => {
      expect(isCrossOriginWrite(h({ [name]: "same-origin" }))).toBe(false);
    });
  }

  for (const name of TYPE_NAME_CASINGS) {
    it(`rejects a form type under header name "${name}"`, () => {
      expect(isCrossOriginWrite(h({ [name]: "multipart/form-data; boundary=xyz" }))).toBe(true);
    });

    it(`allows JSON under header name "${name}"`, () => {
      expect(isCrossOriginWrite(h({ [name]: "application/json" }))).toBe(false);
    });
  }

  it("finds the signals when both headers are oddly cased at once", () => {
    expect(
      isCrossOriginWrite(h({ "SEC-FETCH-SITE": "same-origin", "Content-Type": "text/plain" })),
    ).toBe(true);
    expect(
      isCrossOriginWrite(
        h({ "Sec-Fetch-Site": "same-origin", "CONTENT-TYPE": "application/json" }),
      ),
    ).toBe(false);
  });
});

describe("isCrossOriginWrite: the two conditions combined", () => {
  it("rejects a safe Sec-Fetch-Site paired with a form content type", () => {
    // The conditions are independent (spec: "rejected when **either**"), so a
    // same-origin claim does not rescue a form body.
    for (const type of FORM_TYPES) {
      expect(isCrossOriginWrite(h({ "sec-fetch-site": "same-origin", "content-type": type }))).toBe(
        true,
      );
    }
  });

  it("rejects a cross-site Sec-Fetch-Site paired with JSON", () => {
    expect(
      isCrossOriginWrite(h({ "sec-fetch-site": "cross-site", "content-type": "application/json" })),
    ).toBe(true);
  });

  it("allows both signals safe at once", () => {
    expect(
      isCrossOriginWrite(
        h({ "sec-fetch-site": "same-origin", "content-type": "application/json" }),
      ),
    ).toBe(false);
  });

  it("rejects both signals unsafe at once", () => {
    expect(
      isCrossOriginWrite(
        h({ "sec-fetch-site": "cross-site", "content-type": "multipart/form-data; boundary=xyz" }),
      ),
    ).toBe(true);
  });

  it("rejects the exact attack the spec was written to stop", () => {
    // A plain <form method="POST" action="http://127.0.0.1:5051/api/watch">
    // on some other website, as Chrome would actually send it.
    expect(
      isCrossOriginWrite(
        h({
          host: "127.0.0.1:5051",
          origin: "https://evil.example",
          referer: "https://evil.example/",
          "content-type": "application/x-www-form-urlencoded",
          "sec-fetch-site": "cross-site",
          "sec-fetch-mode": "navigate",
          "user-agent": "Mozilla/5.0",
        }),
      ),
    ).toBe(true);
  });

  it("rejects the same attack when the browser omits Sec-Fetch-Site entirely", () => {
    // An older or unusual browser leaves only the content-type signal, which
    // is exactly why the spec makes the two conditions independent.
    expect(
      isCrossOriginWrite(
        h({
          host: "127.0.0.1:5051",
          origin: "https://evil.example",
          "content-type": "multipart/form-data; boundary=----WebKitFormBoundaryAbC123",
          "user-agent": "Mozilla/5.0",
        }),
      ),
    ).toBe(true);
  });

  it("allows the dashboard's own fetch() from the page it serves", () => {
    expect(
      isCrossOriginWrite(
        h({
          host: "127.0.0.1:5051",
          origin: "http://127.0.0.1:5051",
          "content-type": "application/json",
          "sec-fetch-site": "same-origin",
          "sec-fetch-mode": "cors",
          accept: "*/*",
        }),
      ),
    ).toBe(false);
  });
});

describe("isCrossOriginWrite: unrelated headers do not change the verdict", () => {
  const NOISE = {
    host: "127.0.0.1:5051",
    accept: "*/*",
    "accept-encoding": "gzip, deflate",
    "content-length": "17",
    cookie: "a=b",
    "x-made-up": "whatever",
  };

  it("still allows an otherwise-allowed request when noise is added", () => {
    expect(isCrossOriginWrite(h({ ...NOISE, "content-type": "application/json" }))).toBe(false);
  });

  it("still rejects an otherwise-rejected request when noise is added", () => {
    expect(isCrossOriginWrite(h({ ...NOISE, "content-type": "text/plain" }))).toBe(true);
    expect(isCrossOriginWrite(h({ ...NOISE, "sec-fetch-site": "cross-site" }))).toBe(true);
  });

  it("is not fooled by a header whose *name* contains a signal name", () => {
    expect(isCrossOriginWrite(h({ "x-sec-fetch-site": "cross-site" }))).toBe(false);
    expect(isCrossOriginWrite(h({ "x-content-type": "text/plain" }))).toBe(false);
    expect(isCrossOriginWrite(h({ "content-type-options": "text/plain" }))).toBe(false);
  });

  it("is not fooled by sibling Sec-Fetch-* headers", () => {
    expect(isCrossOriginWrite(h({ "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" }))).toBe(
      false,
    );
  });
});

describe("isCrossOriginWrite: hostile and off-type header objects", () => {
  it("does not throw on an array-valued header, which Node produces for repeats", () => {
    expect(() => isCrossOriginWrite(h({ "sec-fetch-site": ["cross-site"] }))).not.toThrow();
    expect(() => isCrossOriginWrite(h({ "content-type": ["text/plain"] }))).not.toThrow();
    expect(() =>
      isCrossOriginWrite(h({ "content-type": ["application/json", "text/plain"] })),
    ).not.toThrow();
  });

  // The spec now fixes this: every value of a repeated header counts, not the
  // first, so leading with an innocent spelling cannot walk past the guard.
  it("rejects when any value of a repeated header looks like an attack", () => {
    expect(isCrossOriginWrite(h({ "content-type": ["text/plain"] }))).toBe(true);
    expect(isCrossOriginWrite(h({ "sec-fetch-site": ["cross-site"] }))).toBe(true);
  });

  it("is not fooled by an innocent value listed first", () => {
    expect(isCrossOriginWrite(h({ "content-type": ["application/json", "text/plain"] }))).toBe(
      true,
    );
    expect(isCrossOriginWrite(h({ "sec-fetch-site": ["same-origin", "cross-site"] }))).toBe(true);
  });

  it("still allows a repeated header whose every value is safe", () => {
    expect(
      isCrossOriginWrite(h({ "content-type": ["application/json", "application/json"] })),
    ).toBe(false);
  });

  // The spec now compares the value case-insensitively and trimmed.
  it("accepts a same-origin value whatever its casing or padding", () => {
    expect(isCrossOriginWrite(h({ "sec-fetch-site": "Same-Origin" }))).toBe(false);
    expect(isCrossOriginWrite(h({ "sec-fetch-site": "  same-origin  " }))).toBe(false);
  });

  // The spec now answers this: every value under either spelling counts.
  it("rejects when either spelling of a header carries a form type", () => {
    expect(
      isCrossOriginWrite(h({ "Content-Type": "application/json", "content-type": "text/plain" })),
    ).toBe(true);
    expect(
      isCrossOriginWrite(h({ "Content-Type": "text/plain", "content-type": "application/json" })),
    ).toBe(true);
  });

  it("does not throw on a headers object with no prototype", () => {
    const bare = Object.create(null) as Record<string, string>;
    bare["content-type"] = "application/json";
    expect(() => isCrossOriginWrite(h(bare))).not.toThrow();
  });

  it("is not confused by inherited or built-in property names", () => {
    // `headers.constructor` and friends exist on any plain object; a lookup
    // that reaches the prototype chain would read a function, not a header.
    expect(isCrossOriginWrite(h({}))).toBe(false);
    expect(isCrossOriginWrite(h({ constructor: "text/plain" }))).toBe(false);
    expect(isCrossOriginWrite(h({ toString: "text/plain" }))).toBe(false);
    expect(isCrossOriginWrite(h({ hasOwnProperty: "cross-site" }))).toBe(false);
  });
});

describe("isCrossOriginWrite: determinism and purity", () => {
  it("returns the same answer for repeated calls with the same headers", () => {
    const headers = h({ "sec-fetch-site": "cross-site", "content-type": "application/json" });
    const first = isCrossOriginWrite(headers);
    expect(isCrossOriginWrite(headers)).toBe(first);
    expect(isCrossOriginWrite(headers)).toBe(first);
  });

  it("does not mutate the headers object it is handed", () => {
    const headers: Record<string, string> = {
      "Sec-Fetch-Site": "cross-site",
      "Content-Type": "TEXT/PLAIN",
    };
    const snapshot = JSON.stringify(headers);
    isCrossOriginWrite(h(headers));
    expect(JSON.stringify(headers)).toBe(snapshot);
  });
});
