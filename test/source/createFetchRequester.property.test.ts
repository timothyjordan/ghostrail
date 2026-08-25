import * as fc from "fast-check";
/**
 * Property tests for `createFetchRequester`.
 *
 * Oracle: the "Failures" section of the spec plus the public type façade.
 *
 *   - a non-ok status throws an error carrying BOTH the status and what the
 *     server said;
 *   - the server's body is truncated, so a huge HTML error page cannot flood a
 *     log that repeats every five minutes;
 *   - a body that cannot be read is not itself the error: the status is still
 *     reported;
 *   - a successful response is unaffected: `data` comes back, and GraphQL-level
 *     `errors` in a 200 are still raised.
 *
 * "ok" is HTTP 200-299; every other status is a failure.
 */
import { describe, expect, it } from "vitest";

import { LINEAR_ENDPOINT, createFetchRequester } from "../../src/source/linear.js";

const RUNS = 100;

/**
 * A generous upper bound on the length of a thrown message. Bodies in the
 * truncation tests are at least 20_000 characters, so any implementation that
 * truncates at a sane limit passes with room to spare, and one that pastes the
 * whole body into the message fails.
 */
const MAX_MESSAGE_LENGTH = 4096;

/** How much of the server's explanation must survive into the message. */
const MIN_EXPLANATION_PREFIX = 32;

interface FakeResponseSpec {
  status: number;
  /** Text body. Ignored when `readError` is set. */
  body?: string;
  /** When set, both `text()` and `json()` reject with this. */
  readError?: unknown;
}

function fakeResponse(spec: FakeResponseSpec): Response {
  const { status, body = "", readError } = spec;
  const ok = status >= 200 && status < 300;
  const read = <T>(value: () => T): Promise<T> =>
    readError === undefined ? Promise.resolve(value()) : Promise.reject(readError);
  return {
    ok,
    status,
    statusText: "Server Response",
    url: LINEAR_ENDPOINT,
    redirected: false,
    type: "default",
    headers: new Headers(),
    bodyUsed: false,
    clone() {
      return fakeResponse(spec);
    },
    text: () => read(() => body),
    json: () => read(() => JSON.parse(body) as unknown),
  } as unknown as Response;
}

/** A `typeof fetch` that always answers with the same response. */
function respondWith(spec: FakeResponseSpec): typeof fetch {
  return (async () => fakeResponse(spec)) as unknown as typeof fetch;
}

function jsonBody(payload: unknown): string {
  return JSON.stringify(payload);
}

/** Run the requester and return the rejection, failing if it resolves. */
async function rejection(
  run: () => Promise<unknown>,
): Promise<{ error: unknown; message: string }> {
  let resolved = false;
  try {
    await run();
    resolved = true;
  } catch (error) {
    return { error, message: error instanceof Error ? error.message : String(error) };
  }
  if (resolved) throw new Error("expected the requester to reject, but it resolved");
  throw new Error("unreachable");
}

// --- arbitraries -----------------------------------------------------------

const nonOkStatus = fc.integer({ min: 300, max: 599 });
const okStatus = fc.integer({ min: 200, max: 299 });

/** Non-digit body text, so a status match in the message cannot come from the body. */
const digitFreeBody = fc
  .array(
    fc.constantFrom(
      ..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ <>/=\"'{}[]:;,.!?-_\n\t".split(""),
      "é",
      "→",
    ),
    { maxLength: 400 },
  )
  .map((chars) => chars.join(""));

/**
 * A body whose visible content contains no whitespace at all, wrapped in
 * arbitrary leading/trailing whitespace. Avoids depending on whether the
 * implementation collapses interior whitespace (the spec does not say).
 */
const paddedExplanation = fc.record({
  lead: fc.stringMatching(/^[ \t\r\n]{0,8}$/),
  core: fc
    .array(
      fc.constantFrom(
        ..."abcdefghijklmnopqrstuvwxyz0123456789<>/=\"'{}[]:;,.!?-_@#$%&*()".split(""),
      ),
      { minLength: 1, maxLength: 200 },
    )
    .map((chars) => chars.join("")),
  trail: fc.stringMatching(/^[ \t\r\n]{0,8}$/),
});

const whitespaceOnlyBody = fc
  .array(fc.constantFrom(" ", "\t", "\n", "\r", "\f", "\v"), { minLength: 1, maxLength: 40 })
  .map((chars) => chars.join(""));

/** A very large body, built by repeating a short unit. */
const hugeBody = fc
  .tuple(
    fc.array(fc.constantFrom(...'abcdefghij <div>="x"</div>'.split("")), {
      minLength: 1,
      maxLength: 24,
    }),
    fc.integer({ min: 20_000, max: 120_000 }),
  )
  .map(([unit, length]) =>
    unit
      .join("")
      .repeat(Math.ceil(length / unit.length))
      .slice(0, length),
  );

const jsonKey = fc.string({ minLength: 1, maxLength: 8 }).filter((k) => k !== "__proto__");

const jsonValue: fc.Arbitrary<unknown> = fc.letrec((tie) => ({
  value: fc.oneof(
    { maxDepth: 3 },
    fc.string(),
    fc.integer(),
    fc.boolean(),
    fc.constant(null),
    fc.array(tie("value"), { maxLength: 4 }),
    fc.dictionary(jsonKey, tie("value"), { maxKeys: 4 }),
  ),
})).value;

const dataPayload = fc.dictionary(jsonKey, jsonValue, { maxKeys: 6 });

const variables = fc.dictionary(jsonKey, jsonValue, { maxKeys: 4 });
const queryText = fc.string({ minLength: 1, maxLength: 200 });
const apiKeyText = fc.string({ minLength: 1, maxLength: 60 });

// --- helpers ---------------------------------------------------------------

function headerValue(init: RequestInit | undefined, name: string): string | undefined {
  const headers = init?.headers;
  if (!headers) return undefined;
  const wanted = name.toLowerCase();
  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    return headers.get(name) ?? undefined;
  }
  if (Array.isArray(headers)) {
    const hit = headers.find(([key]) => String(key).toLowerCase() === wanted);
    return hit ? String(hit[1]) : undefined;
  }
  const entry = Object.entries(headers as Record<string, string>).find(
    ([key]) => key.toLowerCase() === wanted,
  );
  return entry ? String(entry[1]) : undefined;
}

// --- failures --------------------------------------------------------------

describe("createFetchRequester: non-ok responses report the status", () => {
  it("puts the status in the thrown message for any non-ok status and any body", async () => {
    await fc.assert(
      fc.asyncProperty(nonOkStatus, digitFreeBody, queryText, async (status, body, query) => {
        const request = createFetchRequester("key", LINEAR_ENDPOINT, respondWith({ status, body }));
        const { message } = await rejection(() => request(query, {}));
        expect(message).toContain(String(status));
      }),
      { numRuns: RUNS },
    );
  });

  it("still reports the status when the body cannot be read", async () => {
    await fc.assert(
      fc.asyncProperty(
        nonOkStatus,
        fc.string({ minLength: 1, maxLength: 40 }),
        async (status, reason) => {
          const readError = new Error(`body read failed: ${reason}`);
          const request = createFetchRequester(
            "key",
            LINEAR_ENDPOINT,
            respondWith({ status, readError }),
          );
          const { error, message } = await rejection(() =>
            request("query Q { viewer { id } }", {}),
          );
          // The failure to read the explanation must not become the failure.
          expect(error).not.toBe(readError);
          expect(message).toContain(String(status));
        },
      ),
      { numRuns: RUNS },
    );
  });
});

describe("createFetchRequester: non-ok responses carry what the server said", () => {
  it("keeps a prefix of the server's explanation in the message", async () => {
    await fc.assert(
      fc.asyncProperty(nonOkStatus, paddedExplanation, async (status, { lead, core, trail }) => {
        const body = `${lead}${core}${trail}`;
        const request = createFetchRequester("key", LINEAR_ENDPOINT, respondWith({ status, body }));
        const { message } = await rejection(() => request("query Q { viewer { id } }", {}));
        const expected = core.slice(0, Math.min(core.length, MIN_EXPLANATION_PREFIX));
        expect(message).toContain(expected);
      }),
      { numRuns: RUNS },
    );
  });

  it("distinguishes two different explanations under the same status", async () => {
    await fc.assert(
      fc.asyncProperty(nonOkStatus, paddedExplanation, paddedExplanation, async (status, a, b) => {
        fc.pre(a.core.slice(0, MIN_EXPLANATION_PREFIX) !== b.core.slice(0, MIN_EXPLANATION_PREFIX));
        const messageFor = async (spec: { lead: string; core: string; trail: string }) => {
          const request = createFetchRequester(
            "key",
            LINEAR_ENDPOINT,
            respondWith({ status, body: `${spec.lead}${spec.core}${spec.trail}` }),
          );
          const { message } = await rejection(() => request("query Q { viewer { id } }", {}));
          return message;
        };
        // The status alone does not tell a bad key from a malformed query.
        expect(await messageFor(a)).not.toBe(await messageFor(b));
      }),
      { numRuns: 60 },
    );
  });

  it("says nothing ragged when the body is only whitespace", async () => {
    await fc.assert(
      fc.asyncProperty(nonOkStatus, whitespaceOnlyBody, async (status, body) => {
        const request = createFetchRequester("key", LINEAR_ENDPOINT, respondWith({ status, body }));
        const { message } = await rejection(() => request("query Q { viewer { id } }", {}));
        expect(message).toContain(String(status));
        // No trailing whitespace, and no dangling separator left where the
        // explanation would have gone.
        expect(message).toBe(message.trimEnd());
        expect(message).not.toMatch(/[\s:;,\-–([{<]$/);
        expect(message).not.toMatch(/(""|''|\(\)|\[\]|\{\})$/);
      }),
      { numRuns: RUNS },
    );
  });

  it("does not leak raw body whitespace runs into the message tail", async () => {
    await fc.assert(
      fc.asyncProperty(nonOkStatus, paddedExplanation, async (status, { core, lead }) => {
        const body = `${lead}${core}\n\n\n   \n\t`;
        const request = createFetchRequester("key", LINEAR_ENDPOINT, respondWith({ status, body }));
        const { message } = await rejection(() => request("query Q { viewer { id } }", {}));
        expect(message).toBe(message.trimEnd());
      }),
      { numRuns: RUNS },
    );
  });
});

describe("createFetchRequester: the body is truncated", () => {
  it("bounds the message length no matter how large the body is", async () => {
    await fc.assert(
      fc.asyncProperty(nonOkStatus, hugeBody, async (status, body) => {
        const request = createFetchRequester("key", LINEAR_ENDPOINT, respondWith({ status, body }));
        const { message } = await rejection(() => request("query Q { viewer { id } }", {}));
        expect(message.length).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
        expect(message.length).toBeLessThan(body.length);
        // Truncation must not push the status out of the message.
        expect(message).toContain(String(status));
      }),
      { numRuns: 25 },
    );
  });

  it("bounds the message the same way for a single-line body with no break to cut on", async () => {
    await fc.assert(
      fc.asyncProperty(
        nonOkStatus,
        fc.integer({ min: 20_000, max: 80_000 }),
        async (status, length) => {
          const body = "x".repeat(length);
          const request = createFetchRequester(
            "key",
            LINEAR_ENDPOINT,
            respondWith({ status, body }),
          );
          const { message } = await rejection(() => request("query Q { viewer { id } }", {}));
          expect(message.length).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
          expect(message).toContain(String(status));
        },
      ),
      { numRuns: 25 },
    );
  });

  it("does not grow the message as the body grows past the truncation point", async () => {
    await fc.assert(
      fc.asyncProperty(
        nonOkStatus,
        fc.integer({ min: 20_000, max: 40_000 }),
        fc.integer({ min: 1, max: 10 }),
        async (status, length, factor) => {
          const short = "y".repeat(length);
          const long = "y".repeat(length * (factor + 1));
          const messageFor = async (body: string) => {
            const request = createFetchRequester(
              "key",
              LINEAR_ENDPOINT,
              respondWith({ status, body }),
            );
            const { message } = await rejection(() => request("query Q { viewer { id } }", {}));
            return message;
          };
          const shortMessage = await messageFor(short);
          const longMessage = await messageFor(long);
          // Both bodies are far past any sane truncation point, so a body that
          // is 2x-11x larger must not produce a message that grows with it.
          expect(longMessage.length).toBeLessThanOrEqual(shortMessage.length + 64);
        },
      ),
      { numRuns: 20 },
    );
  });
});

// --- successes -------------------------------------------------------------

describe("createFetchRequester: successful responses are unaffected", () => {
  it("round-trips the data payload for any ok status", async () => {
    await fc.assert(
      fc.asyncProperty(
        okStatus,
        dataPayload,
        queryText,
        variables,
        async (status, data, query, vars) => {
          const request = createFetchRequester(
            "key",
            LINEAR_ENDPOINT,
            respondWith({ status, body: jsonBody({ data }) }),
          );
          await expect(request(query, vars)).resolves.toEqual(data);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it("raises GraphQL errors in an ok response", async () => {
    await fc.assert(
      fc.asyncProperty(
        okStatus,
        fc.array(fc.record({ message: fc.string({ minLength: 1, maxLength: 80 }) }), {
          minLength: 1,
          maxLength: 4,
        }),
        dataPayload,
        async (status, errors, data) => {
          const request = createFetchRequester(
            "key",
            LINEAR_ENDPOINT,
            respondWith({ status, body: jsonBody({ data, errors }) }),
          );
          const { error } = await rejection(() => request("query Q { viewer { id } }", {}));
          expect(error).toBeInstanceOf(Error);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it("treats an empty GraphQL errors array as no error", async () => {
    await fc.assert(
      fc.asyncProperty(okStatus, dataPayload, async (status, data) => {
        const request = createFetchRequester(
          "key",
          LINEAR_ENDPOINT,
          respondWith({ status, body: jsonBody({ data, errors: [] }) }),
        );
        await expect(request("query Q { viewer { id } }", {})).resolves.toEqual(data);
      }),
      { numRuns: RUNS },
    );
  });
});

// --- the request itself ----------------------------------------------------

describe("createFetchRequester: the request it issues", () => {
  it("posts the query and variables to the endpoint with the key sent verbatim", async () => {
    await fc.assert(
      fc.asyncProperty(apiKeyText, queryText, variables, async (apiKey, query, vars) => {
        const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
        const fetchImpl = (async (url: unknown, init?: RequestInit) => {
          calls.push({ url: String(url), init });
          return fakeResponse({ status: 200, body: jsonBody({ data: {} }) });
        }) as unknown as typeof fetch;

        const request = createFetchRequester(apiKey, LINEAR_ENDPOINT, fetchImpl);
        await request(query, vars);

        expect(calls).toHaveLength(1);
        const [call] = calls;
        const init = call?.init;
        expect(call?.url).toBe(LINEAR_ENDPOINT);
        expect(String(init?.method ?? "").toUpperCase()).toBe("POST");
        expect(headerValue(init, "authorization")).toBe(apiKey);
        const sent = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        expect(sent.query).toBe(query);
        expect(sent.variables).toEqual(vars);
      }),
      { numRuns: RUNS },
    );
  });

  it("uses the given endpoint, and the Linear endpoint when none is given", async () => {
    await fc.assert(
      fc.asyncProperty(fc.webUrl(), fc.boolean(), async (endpoint, useDefault) => {
        const calls: string[] = [];
        const fetchImpl = (async (url: unknown) => {
          calls.push(String(url));
          return fakeResponse({ status: 200, body: jsonBody({ data: {} }) });
        }) as unknown as typeof fetch;

        const request = useDefault
          ? createFetchRequester("key", undefined, fetchImpl)
          : createFetchRequester("key", endpoint, fetchImpl);
        await request("query Q { viewer { id } }", {});

        expect(calls).toEqual([useDefault ? LINEAR_ENDPOINT : endpoint]);
      }),
      { numRuns: RUNS },
    );
  });
});
