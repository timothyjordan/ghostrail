import { describe, expect, it } from "vitest";

import { LINEAR_ENDPOINT, createFetchRequester } from "../../src/source/linear.js";

/**
 * Oracle: specs for TJ-1660/TJ-1661, "Failures" section.
 *
 *   - a non-ok status throws an error carrying BOTH the status and what the
 *     server said (status alone cannot tell a bad key from a bad query)
 *   - the body is truncated so an HTML error page cannot flood a log that
 *     repeats every five minutes
 *   - a body that cannot be read is not itself the error: the status still
 *     gets reported
 *   - a 200 with GraphQL `errors` still raises; a 200 still returns `data`
 *
 * Plus the contract stated on the declaration itself: the Linear personal API
 * key is sent verbatim in the Authorization header, and the endpoint is
 * overridable (defaulting to LINEAR_ENDPOINT).
 */

/** A fetch stub that records every call and answers with `responses` in order. */
function recordingFetch(
  responses: Array<Response | Promise<Response>>,
): typeof fetch & { calls: Array<{ url: string; init: RequestInit }> } {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  let i = 0;
  const impl = (async (input: unknown, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    const next = responses[Math.min(i, responses.length - 1)];
    i += 1;
    return await next;
  }) as unknown as typeof fetch & {
    calls: Array<{ url: string; init: RequestInit }>;
  };
  impl.calls = calls;
  return impl;
}

/** Always answers with one response, whatever is asked. */
function fetchReturning(response: Response | Promise<Response>): typeof fetch {
  return recordingFetch([response]);
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** The rejection message, or a marker so a resolve is reported as a failure. */
async function messageOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "<<resolved instead of throwing>>";
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

const QUERY = "query Q { viewer { id } }";

describe("createFetchRequester: non-ok responses", () => {
  it("reports the HTTP status when the server rejects the request", async () => {
    const request = createFetchRequester(
      "lin_api_key",
      undefined,
      fetchReturning(new Response("Bad Request", { status: 400 })),
    );

    const message = await messageOf(request(QUERY, {}));

    expect(message).toContain("400");
  });

  it("carries what the server said, not just the status", async () => {
    // The distinguishing detail: this 400 is a schema validation failure, not
    // a bad key. Dropping the body erases the whole diagnosis (TJ-1660).
    const explanation = 'Unknown argument "filter" on field "Issue.inverseRelations".';
    const request = createFetchRequester(
      "lin_api_key",
      undefined,
      fetchReturning(jsonResponse({ errors: [{ message: explanation }] }, 400)),
    );

    const message = await messageOf(request(QUERY, {}));

    expect(message).toContain("400");
    expect(message).toContain('Unknown argument "filter"');
  });

  it("distinguishes an auth failure from a query failure by including the body", async () => {
    const request = createFetchRequester(
      "wrong-key",
      undefined,
      fetchReturning(jsonResponse({ errors: [{ message: "Authentication required" }] }, 401)),
    );

    const message = await messageOf(request(QUERY, {}));

    expect(message).toContain("401");
    expect(message).toContain("Authentication required");
  });

  it("throws on a non-ok status even when the body holds a usable data payload", async () => {
    const request = createFetchRequester(
      "lin_api_key",
      undefined,
      fetchReturning(jsonResponse({ data: { viewer: { id: "u1" } } }, 500)),
    );

    await expect(request(QUERY, {})).rejects.toThrow();
  });

  it("rejects with an Error instance rather than a bare value", async () => {
    const request = createFetchRequester(
      "lin_api_key",
      undefined,
      fetchReturning(new Response("nope", { status: 503 })),
    );

    await expect(request(QUERY, {})).rejects.toBeInstanceOf(Error);
  });
});

describe("createFetchRequester: body truncation", () => {
  it("truncates a huge HTML error page instead of putting all of it in the message", async () => {
    // A Cloudflare-style interstitial. This message is logged every five
    // minutes, so the whole page must not end up in it.
    const page = `<!doctype html><html><body>${"x".repeat(20000)}</body></html>`;
    const request = createFetchRequester(
      "lin_api_key",
      undefined,
      fetchReturning(new Response(page, { status: 502 })),
    );

    const message = await messageOf(request(QUERY, {}));

    expect(message).toContain("502");
    expect(message.length).toBeLessThan(page.length);
    // Truncated, not merely "shorter by the odd character".
    expect(message.length).toBeLessThan(2000);
  });

  it("keeps the start of an over-long body so the explanation survives truncation", async () => {
    const head = "GraphQL validation failed: unknown argument";
    const body = `${head} ${"y".repeat(20000)}`;
    const request = createFetchRequester(
      "lin_api_key",
      undefined,
      fetchReturning(new Response(body, { status: 400 })),
    );

    const message = await messageOf(request(QUERY, {}));

    expect(message).toContain(head);
  });

  it("does not truncate a short body", async () => {
    const request = createFetchRequester(
      "lin_api_key",
      undefined,
      fetchReturning(new Response("rate limit exceeded", { status: 429 })),
    );

    const message = await messageOf(request(QUERY, {}));

    expect(message).toContain("429");
    expect(message).toContain("rate limit exceeded");
  });
});

describe("createFetchRequester: unreadable and empty bodies", () => {
  it("still reports the status when reading the body rejects", async () => {
    const unreadable = {
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
      text: () => Promise.reject(new Error("network reset while reading body")),
      json: () => Promise.reject(new Error("network reset while reading body")),
    } as unknown as Response;
    const request = createFetchRequester("lin_api_key", undefined, fetchReturning(unreadable));

    const message = await messageOf(request(QUERY, {}));

    expect(message).toContain("500");
  });

  it("does not let the body-read failure replace the status error", async () => {
    const unreadable = {
      ok: false,
      status: 418,
      statusText: "I'm a teapot",
      text: () => Promise.reject(new Error("network reset while reading body")),
      json: () => Promise.reject(new Error("network reset while reading body")),
    } as unknown as Response;
    const request = createFetchRequester("lin_api_key", undefined, fetchReturning(unreadable));

    const message = await messageOf(request(QUERY, {}));

    expect(message).not.toContain("network reset while reading body");
    expect(message).toContain("418");
  });

  it("leaves no dangling separator when the body is empty", async () => {
    const request = createFetchRequester(
      "lin_api_key",
      undefined,
      fetchReturning(new Response("", { status: 500 })),
    );

    const message = await messageOf(request(QUERY, {}));

    expect(message).toContain("500");
    expect(message.trimEnd()).not.toMatch(/[:;,\-|]$/);
    expect(message).toBe(message.trim());
  });

  it("leaves no dangling separator when the body is only whitespace", async () => {
    const request = createFetchRequester(
      "lin_api_key",
      undefined,
      fetchReturning(new Response("  \n\t  \n ", { status: 503 })),
    );

    const message = await messageOf(request(QUERY, {}));

    expect(message).toContain("503");
    expect(message.trimEnd()).not.toMatch(/[:;,\-|]$/);
    expect(message).toBe(message.trim());
  });
});

describe("createFetchRequester: successful responses", () => {
  it("resolves the data payload on a 200", async () => {
    const request = createFetchRequester(
      "lin_api_key",
      undefined,
      fetchReturning(jsonResponse({ data: { viewer: { id: "u1", email: "a@b.c" } } })),
    );

    await expect(request(QUERY, {})).resolves.toEqual({
      viewer: { id: "u1", email: "a@b.c" },
    });
  });

  it("raises GraphQL errors that arrive with a 200 status", async () => {
    const request = createFetchRequester(
      "lin_api_key",
      undefined,
      fetchReturning(
        jsonResponse({
          errors: [{ message: "Entity not found: Issue" }],
        }),
      ),
    );

    const message = await messageOf(request(QUERY, {}));

    expect(message).toContain("Entity not found: Issue");
  });

  it("raises GraphQL errors even when a partial data payload is present", async () => {
    // A careless implementation returns `data` whenever it is truthy and never
    // looks at `errors`; the partial result then reads as a complete one.
    const request = createFetchRequester(
      "lin_api_key",
      undefined,
      fetchReturning(
        jsonResponse({
          data: { issues: null },
          errors: [{ message: "Access denied" }],
        }),
      ),
    );

    await expect(request(QUERY, {})).rejects.toThrow(/Access denied/);
  });

  it("propagates a transport-level fetch rejection", async () => {
    const request = createFetchRequester("lin_api_key", undefined, (async () => {
      throw new Error("getaddrinfo ENOTFOUND api.linear.app");
    }) as unknown as typeof fetch);

    await expect(request(QUERY, {})).rejects.toThrow(/ENOTFOUND/);
  });
});

describe("createFetchRequester: request shape", () => {
  it("sends the api key verbatim in the Authorization header", async () => {
    const impl = recordingFetch([jsonResponse({ data: {} })]);
    const request = createFetchRequester("lin_api_abc123", undefined, impl);

    await request(QUERY, {});

    const headers = new Headers(impl.calls[0]?.init.headers as Record<string, string>);
    expect(headers.get("authorization")).toBe("lin_api_abc123");
  });

  it("posts to LINEAR_ENDPOINT when no endpoint is given", async () => {
    const impl = recordingFetch([jsonResponse({ data: {} })]);
    const request = createFetchRequester("lin_api_key", undefined, impl);

    await request(QUERY, {});

    expect(LINEAR_ENDPOINT).toBe("https://api.linear.app/graphql");
    expect(impl.calls[0]?.url).toBe(LINEAR_ENDPOINT);
    expect(impl.calls[0]?.init.method?.toUpperCase()).toBe("POST");
  });

  it("posts to an overridden endpoint when one is given", async () => {
    const impl = recordingFetch([jsonResponse({ data: {} })]);
    const request = createFetchRequester("lin_api_key", "https://proxy.internal/graphql", impl);

    await request(QUERY, {});

    expect(impl.calls[0]?.url).toBe("https://proxy.internal/graphql");
  });

  it("sends the query and variables it was handed", async () => {
    const impl = recordingFetch([jsonResponse({ data: {} })]);
    const request = createFetchRequester("lin_api_key", undefined, impl);

    await request(QUERY, { first: 25, filter: { team: { key: "TJ" } } });

    const body = JSON.parse(String(impl.calls[0]?.init.body)) as {
      query: string;
      variables: Record<string, unknown>;
    };
    expect(body.query).toBe(QUERY);
    expect(body.variables).toEqual({
      first: 25,
      filter: { team: { key: "TJ" } },
    });
  });
});
